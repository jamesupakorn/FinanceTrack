// spec-credit-card-cycle-month-placement CM-1 / CM-5 / CM-6 (reverses DP-AC-11): ExpenseTable shows every card row in
// its own cycle (table) month, so there is no "รอบบิล ..." caption; the due cell keeps the real (next-month) due date;
// card metadata is loaded for the table month only; pay sends the cycleMonth staleness guard (= table month). A stale
// pre-deploy row (cycleMonth M-1) gets 409 cycle_mismatch, which refetches and toasts the server message.
import { afterEach, describe, expect, it } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ExpenseTable from '../../src/frontend/components/ExpenseTable';
import { expenseAPI, creditCardAPI } from '../../src/shared/utils/frontend/apiUtils';
import { showToast } from '../../src/shared/utils/frontend/toast';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  expenseAPI: { getByMonth: jest.fn(), setPaid: jest.fn() },
  creditCardAPI: { getMonthInstallments: jest.fn(), getRevolving: jest.fn(), getRevolvingPaymentBasis: jest.fn(async () => null) },
  withCsrfHeaders: (h: unknown) => h,
}));
jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/frontend/contexts/SessionContext', () => {
  const session = { currentUser: { id: 'u1', bankAccounts: ['กรุงศรี'] } };
  return { useSession: () => session };
});

const api = jest.mocked(expenseAPI);
const cards = jest.mocked(creditCardAPI);

const NOV = '2026-11';
const SHOPEE_ID = '00000000005e';
const SHOPEE_KEY = `ccr_${SHOPEE_ID}`;
const SAME_ID = '000000000077';
const SAME_KEY = `ccr_${SAME_ID}`;
const breakdown = {
  installments: [{ key: `cci_${SHOPEE_ID}_01`, name: 'สินค้า งวด 1', amount: 500, paid: false }],
  installmentTotal: 500,
  revolving: { newSpend: 1000, carriedBalance: 0, cashbackAmount: 0, totalDue: 1000, minPaymentDue: 100, amountDue: 1000, paymentAction: null }
};
const emptyBreakdown = {
  installments: [],
  installmentTotal: 0,
  revolving: { newSpend: 800, carriedBalance: 0, cashbackAmount: 0, totalDue: 800, minPaymentDue: 80, amountDue: 800, paymentAction: null }
};
// GET-shaped Nov rows (CM-1): Shopee (EOM/10) shows its Nov cycle, due 10 Dec; the 5/25 card shows its Nov cycle
const novRows = {
  coffee: { name: 'กาแฟ', actual: 50, account: 'กรุงศรี', paid: false, dueDay: 12 },
  [SHOPEE_KEY]: {
    name: 'Shopee SPayLater', actual: 1500, paid: false, dueDay: 10, account: 'กรุงศรี', derived: true,
    resolvedDueDate: '2026-12-10', cycleMonth: NOV, breakdown
  },
  [SAME_KEY]: {
    name: 'Same Month Card', actual: 800, paid: false, dueDay: 25, account: 'กรุงศรี', derived: true,
    resolvedDueDate: '2026-11-25', cycleMonth: '2026-11', breakdown: emptyBreakdown
  }
};

function mockMeta() {
  cards.getMonthInstallments.mockImplementation((async (month: string) => (month === NOV
    ? [{ key: `cci_${SHOPEE_ID}_01`, cardId: SHOPEE_ID, cardName: 'Shopee SPayLater' }]
    : [])) as never);
  cards.getRevolving.mockImplementation((async ({ month }: { month: string }) => (month === NOV
    ? { cycles: [{ key: SAME_KEY, cardId: SAME_ID, cardName: 'Same Month Card' }] }
    : { cycles: [] })) as never);
}

async function renderNov(rows: Record<string, unknown> = novRows) {
  api.getByMonth.mockResolvedValue(rows as never);
  mockMeta();
  render(<ExpenseTable selectedMonth={NOV} />);
  await waitFor(() => expect(document.querySelector(`tr[data-expense-key="${SHOPEE_KEY}"]`)).not.toBeNull());
}

const nodesFor = (key: string) => Array.from(document.querySelectorAll(`[data-expense-key="${key}"]`));
const payButton = (key: string) => document.querySelector<HTMLButtonElement>(`tr[data-expense-key="${key}"] button[aria-pressed]`)!;

afterEach(() => { jest.clearAllMocks(); });

describe('ExpenseTable cycle-month placement (CM-1 / CM-6, reverses DP-AC-11)', () => {
  it('no card row shows a "รอบบิล ..." caption on desktop or mobile (cycle = table month)', async () => {
    await renderNov();
    const shopeeNodes = nodesFor(SHOPEE_KEY);
    // desktop <tr> + mobile card (md:hidden list) both render in jsdom
    expect(shopeeNodes.length).toBe(2);
    shopeeNodes.forEach(node => expect(node.textContent).not.toContain('รอบบิล'));
    nodesFor(SAME_KEY).forEach(node => expect(node.textContent).not.toContain('รอบบิล'));
    expect(nodesFor('coffee').every(node => !(node.textContent || '').includes('รอบบิล'))).toBe(true);
  });

  it('CM-6 / CM-AC-11: the Shopee due cell uses the real next-month due date (10 ธ.ค. 2569), not "วันที่ 10" of November', async () => {
    await renderNov();
    const text = document.querySelector(`tr[data-expense-key="${SHOPEE_KEY}"]`)!.textContent || '';
    expect(text).toContain('ธ.ค.');
    expect(text).not.toContain('วันที่ 10');
  });

  it('fetches card metadata for the table month only and shows the details button', async () => {
    await renderNov();
    await waitFor(() => expect(cards.getMonthInstallments).toHaveBeenCalledWith(NOV));
    expect(cards.getMonthInstallments.mock.calls.every(([month]) => month === NOV)).toBe(true);
    expect(cards.getRevolving).not.toHaveBeenCalledWith({ month: '2026-10' });
    // Shopee's meta comes from the 2026-11 fetch: the card chip and details button must render
    await waitFor(() => expect(within(document.querySelector(`tr[data-expense-key="${SHOPEE_KEY}"]`) as HTMLElement)
      .getByRole('button', { name: 'ดูรายละเอียด' })).toBeInTheDocument());
    expect(within(document.querySelector(`tr[data-expense-key="${SHOPEE_KEY}"]`) as HTMLElement).getAllByText(/Shopee SPayLater/).length).toBeGreaterThan(0);
  });

  it('card details dialog subtitle shows the cycle month "รอบบิล พ.ย. 2569"', async () => {
    await renderNov();
    const shopeeTr = document.querySelector(`tr[data-expense-key="${SHOPEE_KEY}"]`) as HTMLElement;
    await waitFor(() => expect(within(shopeeTr).getByRole('button', { name: 'ดูรายละเอียด' })).toBeInTheDocument());
    fireEvent.click(within(shopeeTr).getByRole('button', { name: 'ดูรายละเอียด' }));
    const dialog = screen.getByRole('dialog', { name: 'Shopee SPayLater' });
    expect(within(dialog).getByText('รอบบิล พ.ย. 2569')).toBeInTheDocument();
  });

  it('only fetches the selected month when every card row is same-month (fetch count unchanged)', async () => {
    api.getByMonth.mockResolvedValue({ [SAME_KEY]: novRows[SAME_KEY] } as never);
    mockMeta();
    render(<ExpenseTable selectedMonth={NOV} />);
    await waitFor(() => expect(document.querySelector(`tr[data-expense-key="${SAME_KEY}"]`)).not.toBeNull());
    await waitFor(() => expect(cards.getMonthInstallments).toHaveBeenCalled());
    expect(cards.getMonthInstallments.mock.calls.every(([month]) => month === NOV)).toBe(true);
  });

  it('paying the Shopee row sends cycleMonth "2026-11" (= the table month) as the 6th setPaid argument', async () => {
    await renderNov();
    api.setPaid.mockResolvedValue({ success: true } as never);
    fireEvent.click(payButton(SHOPEE_KEY));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /จ่ายเต็ม/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'ยืนยัน' }));
    expect(api.setPaid).toHaveBeenCalledWith(NOV, SHOPEE_KEY, true, undefined, 'full', NOV);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('paying the same-month row sends its own cycle (2026-11)', async () => {
    await renderNov();
    api.setPaid.mockResolvedValue({ success: true } as never);
    fireEvent.click(payButton(SAME_KEY));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /จ่ายเต็ม/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'ยืนยัน' }));
    expect(api.setPaid).toHaveBeenCalledWith(NOV, SAME_KEY, true, undefined, 'full', '2026-11');
  });

  it('409 cycle_mismatch (stale pre-deploy row with cycleMonth 2026-10): closes the dialog, toasts and refetches card rows', async () => {
    // a tab loaded before the CM deploy still holds the DP-shaped row (Oct cycle, "รอบบิล ต.ค. 2569" caption)
    const staleRows = { ...novRows, [SHOPEE_KEY]: { ...novRows[SHOPEE_KEY], cycleMonth: '2026-10', resolvedDueDate: '2026-11-10' } };
    await renderNov(staleRows);
    await waitFor(() => nodesFor(SHOPEE_KEY).forEach(node => expect(node.textContent).toContain('รอบบิล ต.ค. 2569')));
    const failure = Object.assign(new Error('ข้อมูลรอบบิลของบัตรเปลี่ยนแล้ว กรุณาโหลดหน้านี้ใหม่'), { status: 409, code: 'cycle_mismatch' });
    api.setPaid.mockRejectedValue(failure as never);
    const callsBefore = api.getByMonth.mock.calls.length;
    // the deployed server shows Shopee's Nov cycle in the Nov table (CM-1)
    api.getByMonth.mockResolvedValue(novRows as never);
    fireEvent.click(payButton(SHOPEE_KEY));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /จ่ายเต็ม/ }));
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'ยืนยัน' })); });
    expect(api.setPaid).toHaveBeenCalledWith(NOV, SHOPEE_KEY, true, undefined, 'full', '2026-10');
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('ข้อมูลรอบบิลของบัตรเปลี่ยนแล้ว กรุณาโหลดหน้านี้ใหม่', 'error'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.getByMonth.mock.calls.length).toBeGreaterThan(callsBefore));
    expect(api.getByMonth).toHaveBeenLastCalledWith(NOV);
    // refreshed row has no caption any more and is still unpaid
    await waitFor(() => nodesFor(SHOPEE_KEY).forEach(node => expect(node.textContent).not.toContain('รอบบิล')));
    expect(payButton(SHOPEE_KEY)).toHaveAttribute('aria-pressed', 'false');
    expect(payButton(SHOPEE_KEY)).not.toBeDisabled();
  });

  it('other errors keep the generic error toast and do not refetch', async () => {
    await renderNov();
    api.setPaid.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }) as never);
    const callsBefore = api.getByMonth.mock.calls.length;
    fireEvent.click(payButton(SHOPEE_KEY));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /จ่ายเต็ม/ }));
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'ยืนยัน' })); });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('boom', 'error'));
    expect(api.getByMonth.mock.calls.length).toBe(callsBefore);
  });
});
