// PR 3-0 of the ExpenseTable split: characterization of the desktop (<tr>) and mobile (<div>) tiers rendered side by side.
// Spec: .pipeline/spec-expense-table-pr3.md §Tests "PR 3-0" (AC-ETS-20..26, local note).
// Test-only: every assertion describes the CURRENT behaviour of unmodified code, intentional copy differences included.
// jsdom applies no CSS, so both tiers are always in the DOM: desktop <tr data-expense-key> first, mobile <div data-expense-key> second.
// Later split PRs (3a/3b/3c) must keep this file byte-identical.
import { afterEach, beforeEach, describe, expect, it, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ExpenseTable from '../../src/frontend/components/ExpenseTable';
import { expenseAPI, creditCardAPI, savingsLedgerAPI } from '../../src/shared/utils/frontend/apiUtils';
import { formatCurrency } from '../../src/shared/utils/frontend/numberUtils';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  expenseAPI: { getByMonth: jest.fn(), setPaid: jest.fn() },
  creditCardAPI: {
    getMonthInstallments: jest.fn(), getRevolving: jest.fn(), getLoanPayoff: jest.fn(),
    getRevolvingPaymentBasis: jest.fn(async () => null)
  },
  savingsLedgerAPI: { getLoans: jest.fn() },
  withCsrfHeaders: (h: unknown) => h,
}));
jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/frontend/contexts/SessionContext', () => {
  const session = { currentUser: { id: 'u1', bankAccounts: ['กรุงศรี', 'กสิกร'] } };
  return { useSession: () => session };
});

const api = jest.mocked(expenseAPI);
const cards = jest.mocked(creditCardAPI);
const loans = jest.mocked(savingsLedgerAPI);

const OCT = '2026-10';
const ACCOUNT = 'กรุงศรี';
const OTHER_ACCOUNT = 'กสิกร';
const SLR_KEY = 'slr_aaaaaaaaaaaaaaaaaaaaaaaa';
const CCR_KEY = 'ccr_000000000001';
const CCI_KEY = 'cci_000000000001_01';
const LOAN_A = 'cci_000000000002_01';
const LOAN_B = 'cci_000000000002_02';
const fc = formatCurrency;

const CARD_GROUP = 'บัตรเครดิต (ซิงก์อัตโนมัติ)';
const REPAYMENT_GROUP = 'คืนเงินกู้ (เงินออม) · แก้ไข/ลบไม่ได้';

// Guard: if TZ is requested but silently ignored (Windows shells), fail loudly instead of running in one zone twice.
describe('timezone guard', () => {
  const EXPECTED_OFFSET: Record<string, number> = { UTC: 0, 'Asia/Bangkok': -420 };
  const requested = process.env.TZ;
  test(`getTimezoneOffset matches TZ=${requested ?? '(unset)'}`, () => {
    if (!requested) return;
    expect(EXPECTED_OFFSET).toHaveProperty([requested]);
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(EXPECTED_OFFSET[requested]);
  });
});

const breakdown = {
  installments: [{ key: CCI_KEY, name: 'สินค้า งวด 1', amount: 300, paid: false }],
  installmentTotal: 300,
  revolving: { newSpend: 1000, carriedBalance: 0, cashbackAmount: 0, totalDue: 1000, minPaymentDue: 100, amountDue: 1000, paymentAction: null }
};

type ApiRow = Record<string, unknown>;
type ApiMonth = Record<string, ApiRow>;
/** One API row. Defaults: unpaid, end-of-month due day, the first session account. */
const row = (name: string, actual: number | string, extra: ApiRow = {}): ApiRow =>
  ({ name, actual, account: ACCOUNT, paid: false, dueDay: 'EOM', ...extra });

/** Rows used by most topics. Sorted order: coffee, tea, slr, ccr, cci. Unpaid = 100+50+1300+300; total = unpaid + 500. */
const standardRows = (): ApiMonth => ({
  coffee: row('กาแฟ', 100, { dueDay: 20 }),
  tea: row('ชา', 50, { dueDay: 25 }),
  [SLR_KEY]: row('คืนเงินกู้', 500, { paid: true, dueDay: 5 }),
  [CCR_KEY]: row('บัตร A', 1300, { cycleMonth: OCT, breakdown, dueDay: 10 }),
  [CCI_KEY]: row('ผ่อน A', 300, { dueDay: 10 }),
});
const STANDARD_ORDER = ['coffee', 'tea', SLR_KEY, CCR_KEY, CCI_KEY];
const STANDARD_UNPAID = 100 + 50 + 1300 + 300;
const STANDARD_TOTAL = STANDARD_UNPAID + 500;
const CARD_META = { key: CCI_KEY, cardId: '000000000001', cardName: 'บัตร A' };
const loanMeta = (key: string, no: number) => ({
  key, planId: 'ip_000000000002', cardId: '000000000002', cardName: 'ธนาคาร', cardType: 'home_loan',
  itemName: 'สัญญาบ้าน', no, dueMonth: OCT, payment: 300
});

/**
 * (Re)installs every mock implementation. Called from each render so nothing relies on state left by an earlier test
 * (jest.clearAllMocks() in afterEach keeps implementations).
 */
function installMocks(rows: ApiMonth, month: string, installments: unknown[]) {
  api.getByMonth.mockImplementation(((requested: string) => Promise.resolve(requested === month ? rows : {})) as never);
  api.setPaid.mockResolvedValue({ success: true, paid: true, initialized: false } as never);
  cards.getMonthInstallments.mockResolvedValue(installments as never);
  cards.getRevolving.mockResolvedValue({ cycles: [] } as never);
  cards.getRevolvingPaymentBasis.mockResolvedValue(null as never);
  cards.getLoanPayoff.mockResolvedValue({ payoffAmount: 300 } as never);
  loans.getLoans.mockResolvedValue({ loans: [] } as never);
}

interface RenderOptions {
  month?: string;
  installments?: unknown[];
  markDirty?: () => void;
  focusKey?: string | null;
  focusMonth?: string | null;
}

/** Renders the real table and waits for its first row. */
async function renderTable(rows: ApiMonth, options: RenderOptions = {}) {
  const month = options.month ?? OCT;
  installMocks(rows, month, options.installments ?? []);
  const view = render(
    <ExpenseTable selectedMonth={month} markDirty={options.markDirty} focusKey={options.focusKey ?? null} focusMonth={options.focusMonth ?? null} />
  );
  await waitFor(() => expect(document.querySelector('[data-expense-key]')).not.toBeNull());
  return view;
}

const need = <T extends Element>(node: T | null, label: string): T => {
  if (!node) throw new Error(`missing ${label}`);
  return node;
};
const desktopNode = (key: string) => document.querySelector<HTMLElement>(`tr[data-expense-key="${key}"]`);
const mobileNode = (key: string) => document.querySelector<HTMLElement>(`div[data-expense-key="${key}"]`);
const desktopRow = (key: string) => need(desktopNode(key), `desktop row ${key}`);
const mobileRow = (key: string) => need(mobileNode(key), `mobile row ${key}`);
const allKeyNodes = () => Array.from(document.querySelectorAll<HTMLElement>('[data-expense-key]'));
const nodesOf = (key: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-expense-key="${key}"]`));
const mobileWrapper = () => need(desktopRow('coffee').closest('table')?.parentElement?.nextElementSibling as HTMLElement | null, 'mobile wrapper');

const amountInput = (node: HTMLElement) => need(node.querySelector<HTMLInputElement>('input[inputmode="decimal"]'), 'amount input');
const nameInput = (node: HTMLElement) => need(node.querySelector<HTMLInputElement>('input[placeholder="ชื่อรายการ"]'), 'name input');
const selects = (node: HTMLElement) => Array.from(node.querySelectorAll<HTMLSelectElement>('select'));
const accountSelect = (node: HTMLElement) => selects(node)[0];
const dueDaySelect = (node: HTMLElement) => selects(node)[1];
/** Status button: aria-pressed on ordinary/card rows, the only button on loan rows. */
const statusButton = (node: HTMLElement) =>
  need(node.querySelector<HTMLButtonElement>('button[aria-pressed]') ?? node.querySelector<HTMLButtonElement>('button'), 'status button');
// whole trimmed text: icons add a leading space and the short labels are substrings of longer ones
const statusText = (node: HTMLElement) => (statusButton(node).textContent ?? '').trim();
const labelValue = (label: string) => need(screen.getByText(label).nextElementSibling as HTMLElement | null, `value of ${label}`).textContent;

const nextDueName = () => need(screen.getByText('กำหนดชำระถัดไป').nextElementSibling?.nextElementSibling as HTMLElement | null, 'next due name').textContent;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { promise, resolve };
}

// Only Date is faked (same doNotFake list as ExpenseTablePaidToggle.test.tsx) so RTL waitFor keeps real timers.
const fakeToday = (now: Date) => jest.useFakeTimers({
  now,
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
    'setTimeout', 'clearTimeout']
});

afterEach(() => {
  jest.clearAllMocks();
  jest.useRealTimers();
});

const TIERS = ['desktop', 'mobile'] as const;
type Tier = typeof TIERS[number];
const tierNode = (tier: Tier, key: string) => (tier === 'desktop' ? desktopRow(key) : mobileRow(key));
const otherTierNode = (tier: Tier, key: string) => (tier === 'desktop' ? mobileRow(key) : desktopRow(key));

const waitForCardMeta = () => waitFor(() => expect(screen.getAllByRole('button', { name: 'ดูรายละเอียด' })).toHaveLength(2));

// ---------------------------------------------------------------------------------------------
describe('topic 1: DOM structure', () => {
  it('1a every key has exactly 2 nodes (TR then DIV) and every TR precedes every DIV', async () => {
    await renderTable(standardRows());
    STANDARD_ORDER.forEach(key => {
      const nodes = nodesOf(key);
      expect(nodes.map(node => node.tagName)).toEqual(['TR', 'DIV']);
    });
    const all = allKeyNodes();
    expect(all.map(node => node.tagName)).toEqual([...STANDARD_ORDER.map(() => 'TR'), ...STANDARD_ORDER.map(() => 'DIV')]);
    const keys = all.map(node => node.getAttribute('data-expense-key'));
    expect(keys).toEqual([...STANDARD_ORDER, ...STANDARD_ORDER]);
  });

  it('1b desktop wrapper (hidden md:block) is directly followed by the mobile wrapper (md:hidden)', async () => {
    await renderTable(standardRows());
    const desktopWrapper = need(desktopRow('coffee').closest('table')?.parentElement as HTMLElement | null, 'desktop wrapper');
    expect(desktopWrapper).toHaveClass('hidden', 'md:block');
    expect(desktopWrapper).not.toHaveClass('md:hidden');
    const mobile = need(desktopWrapper.nextElementSibling as HTMLElement | null, 'mobile wrapper');
    expect(mobile).toHaveClass('md:hidden', 'flex', 'flex-col');
    expect(mobile).not.toHaveClass('hidden');
    expect(mobileRow('coffee').parentElement).toBe(mobile);
    expect(desktopRow('coffee').closest('tbody')?.parentElement?.parentElement).toBe(desktopWrapper);
  });

  it('1c each group header sits directly before the first row of its group, once per tier; desktop header spans 5 columns', async () => {
    await renderTable(standardRows(), { installments: [CARD_META] });

    // desktop
    const cardHeader = need(desktopRow(CCR_KEY).previousElementSibling as HTMLElement | null, 'desktop card header');
    expect(cardHeader.tagName).toBe('TR');
    expect(cardHeader).not.toHaveAttribute('data-expense-key');
    expect(cardHeader.children).toHaveLength(1);
    expect((cardHeader.firstElementChild as HTMLTableCellElement).colSpan).toBe(5);
    expect(cardHeader.textContent).toBe(CARD_GROUP);
    const repaymentHeader = need(desktopRow(SLR_KEY).previousElementSibling as HTMLElement | null, 'desktop repayment header');
    expect(repaymentHeader.tagName).toBe('TR');
    expect(repaymentHeader).not.toHaveAttribute('data-expense-key');
    expect((repaymentHeader.firstElementChild as HTMLTableCellElement).colSpan).toBe(5);
    expect(repaymentHeader.textContent).toBe(REPAYMENT_GROUP);
    expect(repaymentHeader.previousElementSibling).toBe(desktopRow('tea'));
    // the second card row has no header of its own
    expect(desktopRow(CCI_KEY).previousElementSibling).toBe(desktopRow(CCR_KEY));

    // mobile
    const mobileCardHeader = need(mobileRow(CCR_KEY).previousElementSibling as HTMLElement | null, 'mobile card header');
    expect(mobileCardHeader.tagName).toBe('P');
    expect(mobileCardHeader.textContent).toBe(CARD_GROUP);
    const mobileRepaymentHeader = need(mobileRow(SLR_KEY).previousElementSibling as HTMLElement | null, 'mobile repayment header');
    expect(mobileRepaymentHeader.tagName).toBe('P');
    expect(mobileRepaymentHeader.textContent).toBe(REPAYMENT_GROUP);
    expect(mobileRepaymentHeader.previousElementSibling).toBe(mobileRow('tea'));
    expect(mobileRow(CCI_KEY).previousElementSibling).toBe(mobileRow(CCR_KEY));

    // exactly once per tier (one <td>, one <p>)
    expect(screen.getAllByText(CARD_GROUP).map(node => node.tagName)).toEqual(['TD', 'P']);
    expect(screen.getAllByText(REPAYMENT_GROUP).map(node => node.tagName)).toEqual(['TD', 'P']);
  });

  it('1d the last child of each tier is its total row, scoped to that tier', async () => {
    await renderTable(standardRows());

    const tbody = need(desktopRow('coffee').closest('tbody'), 'tbody');
    const desktopFooter = need(tbody.lastElementChild as HTMLElement | null, 'desktop footer');
    expect(desktopFooter).not.toHaveAttribute('data-expense-key');
    expect(within(desktopFooter).getByText('ยอดรวม').nextElementSibling?.textContent).toBe(fc(STANDARD_TOTAL));
    expect(within(desktopFooter).getByText('รวมค้างชำระ').nextElementSibling?.textContent).toBe(fc(STANDARD_UNPAID));
    expect(desktopFooter.previousElementSibling).toBe(desktopRow(CCI_KEY));

    // the desktop <th> 'ยอดค่าใช้จ่าย' has the same text as the mobile label, so query inside the mobile wrapper only
    const mobile = mobileWrapper();
    const mobileFooter = need(mobile.lastElementChild as HTMLElement | null, 'mobile footer');
    expect(mobileFooter).not.toHaveAttribute('data-expense-key');
    expect(within(mobile).getAllByText('ยอดค่าใช้จ่าย')).toHaveLength(1);
    const label = within(mobileFooter).getByText('ยอดค่าใช้จ่าย');
    expect(label.nextElementSibling?.textContent).toBe(fc(STANDARD_TOTAL));
    expect(within(mobileFooter).getByText('ยอดค้างชำระ').nextElementSibling?.textContent).toBe(fc(STANDARD_UNPAID));
    expect(mobileFooter.previousElementSibling).toBe(mobileRow(CCI_KEY));
  });

  it('1e a search that matches nothing removes both tiers including totals while the summary cards stay', async () => {
    await renderTable(standardRows());
    expect(allKeyNodes()).toHaveLength(10);
    expect(screen.getByRole('columnheader', { name: 'รายการค่าใช้จ่าย' })).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('ค้นหารายการค่าใช้จ่าย…'), { target: { value: 'zzzไม่มีรายการนี้' } });

    expect(allKeyNodes()).toHaveLength(0);
    // the expense table's own header is gone (the bank-account table below is a different table and stays)
    expect(screen.queryByRole('columnheader', { name: 'รายการค่าใช้จ่าย' })).toBeNull();
    expect(screen.queryByText('ยอดรวม')).toBeNull();
    expect(screen.queryByText('รวมค้างชำระ')).toBeNull();
    expect(screen.queryByText('ยอดค้างชำระ')).toBeNull();
    // summary cards (hasExpenseRows is still true) and no empty-state notice
    expect(screen.getByText('ยอดค่าใช้จ่ายรวม')).toBeInTheDocument();
    expect(screen.getByText('กำหนดชำระถัดไป')).toBeInTheDocument();
    expect(screen.queryByText(/ยังไม่มีรายการค่าใช้จ่ายในเดือนนี้/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
describe.each(TIERS)('topic 2: editing from the %s tier', tier => {
  const here = (key: string) => tierNode(tier, key);
  const there = (key: string) => otherTierNode(tier, key);
  const bothTiers = (key: string) => [desktopRow(key), mobileRow(key)];

  it('2a amount change shows on both tiers; blur formats 1234.5 as 1,234.50', async () => {
    await renderTable(standardRows());
    expect(bothTiers('coffee').map(node => amountInput(node).value)).toEqual(['100.00', '100.00']);

    fireEvent.change(amountInput(here('coffee')), { target: { value: '1234.5' } });
    expect(bothTiers('coffee').map(node => amountInput(node).value)).toEqual(['1234.5', '1234.5']);

    fireEvent.blur(amountInput(here('coffee')));
    expect(bothTiers('coffee').map(node => amountInput(node).value)).toEqual(['1,234.50', '1,234.50']);
  });

  it('2b name change shows on both tiers; blur trims "  ชาเย็น " to "ชาเย็น"', async () => {
    await renderTable(standardRows());
    fireEvent.change(nameInput(here('tea')), { target: { value: '  ชาเย็น ' } });
    expect(bothTiers('tea').map(node => nameInput(node).value)).toEqual(['  ชาเย็น ', '  ชาเย็น ']);

    fireEvent.blur(nameInput(here('tea')));
    expect(bothTiers('tea').map(node => nameInput(node).value)).toEqual(['ชาเย็น', 'ชาเย็น']);
    // the delete button label follows the stored name on both tiers
    bothTiers('tea').forEach(node => expect(within(node).getByRole('button', { name: 'ลบ ชาเย็น' })).toBeInTheDocument());
  });

  it('2c account and due-day changes show on both tiers', async () => {
    await renderTable(standardRows());
    expect(bothTiers('coffee').map(node => accountSelect(node).value)).toEqual([ACCOUNT, ACCOUNT]);
    expect(bothTiers('coffee').map(node => dueDaySelect(node).value)).toEqual(['20', '20']);

    fireEvent.change(accountSelect(here('coffee')), { target: { value: OTHER_ACCOUNT } });
    expect(bothTiers('coffee').map(node => accountSelect(node).value)).toEqual([OTHER_ACCOUNT, OTHER_ACCOUNT]);

    fireEvent.change(dueDaySelect(here('coffee')), { target: { value: '17' } });
    expect(bothTiers('coffee').map(node => dueDaySelect(node).value)).toEqual(['17', '17']);
    // the other row keeps its own values
    expect(bothTiers('tea').map(node => accountSelect(node).value)).toEqual([ACCOUNT, ACCOUNT]);
    expect(bothTiers('tea').map(node => dueDaySelect(node).value)).toEqual(['25', '25']);
  });

  it('2d focusing the amount input selects all of its text', async () => {
    await renderTable(standardRows());
    const input = amountInput(here('coffee'));
    const select = jest.spyOn(input, 'select');
    input.setSelectionRange(2, 2);
    expect(input.selectionStart).toBe(2);

    fireEvent.focus(input);

    expect(select).toHaveBeenCalledTimes(1);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  it('2e a change keeps the same DOM nodes (no remount) on both tiers', async () => {
    await renderTable(standardRows());
    const rowsBefore = [here('coffee'), there('coffee')];
    const inputBefore = amountInput(here('coffee'));
    const otherInputBefore = amountInput(there('coffee'));
    const nameBefore = nameInput(here('coffee'));
    inputBefore.focus();

    fireEvent.change(inputBefore, { target: { value: '12' } });

    expect(here('coffee')).toBe(rowsBefore[0]);
    expect(there('coffee')).toBe(rowsBefore[1]);
    expect(amountInput(here('coffee'))).toBe(inputBefore);
    expect(amountInput(there('coffee'))).toBe(otherInputBefore);
    expect(nameInput(here('coffee'))).toBe(nameBefore);
    expect(inputBefore).toHaveFocus();
  });

  it('2f the edited row shows the draft chip and dashed rule on both tiers', async () => {
    await renderTable(standardRows());
    const dashedHost = (key: string) => [need(desktopRow(key).querySelector('td'), 'first td'), mobileRow(key)];
    bothTiers('coffee').forEach(node => expect(within(node).queryByText('ยังไม่ได้บันทึก')).toBeNull());
    dashedHost('coffee').forEach(host => expect(host.style.borderLeftStyle).toBe(''));

    fireEvent.change(amountInput(here('coffee')), { target: { value: '150' } });

    bothTiers('coffee').forEach(node => expect(within(node).getByText('ยังไม่ได้บันทึก')).toBeInTheDocument());
    dashedHost('coffee').forEach(host => {
      expect(host.style.borderLeftStyle).toBe('dashed');
      expect(host.style.borderLeftWidth).toBe('2px');
    });
    // the dashed rule is on the desktop first <td>, not on the <tr>
    expect(desktopRow('coffee').style.borderLeftStyle).toBe('');
  });

  it('2g a change to one row leaves the other row unchanged on both tiers', async () => {
    await renderTable(standardRows());
    fireEvent.change(amountInput(here('coffee')), { target: { value: '999' } });
    fireEvent.change(nameInput(here('coffee')), { target: { value: 'กาแฟดำ' } });

    bothTiers('tea').forEach(node => {
      expect(amountInput(node).value).toBe('50.00');
      expect(nameInput(node).value).toBe('ชา');
      expect(within(node).queryByText('ยังไม่ได้บันทึก')).toBeNull();
    });
    expect(need(desktopRow('tea').querySelector('td'), 'first td').style.borderLeftStyle).toBe('');
    expect(mobileRow('tea').style.borderLeftStyle).toBe('');
  });
});

// ---------------------------------------------------------------------------------------------
describe.each(TIERS)('topic 3: delete from the %s tier', tier => {
  it('3a "ลบ กาแฟ" removes both nodes of that row only, marks dirty once, never calls setPaid and lowers the unpaid total', async () => {
    const markDirty = jest.fn();
    await renderTable(standardRows(), { markDirty });
    expect(labelValue('รวมค้างชำระ')).toBe(fc(STANDARD_UNPAID));
    expect(labelValue('ยอดค้างชำระ')).toBe(fc(STANDARD_UNPAID));

    fireEvent.click(within(tierNode(tier, 'coffee')).getByRole('button', { name: 'ลบ กาแฟ' }));

    expect(nodesOf('coffee')).toHaveLength(0);
    expect(nodesOf('tea').map(node => node.tagName)).toEqual(['TR', 'DIV']);
    expect(allKeyNodes()).toHaveLength(8);
    expect(markDirty).toHaveBeenCalledTimes(1);
    expect(api.setPaid).not.toHaveBeenCalled();
    expect(labelValue('รวมค้างชำระ')).toBe(fc(STANDARD_UNPAID - 100));
    expect(labelValue('ยอดค้างชำระ')).toBe(fc(STANDARD_UNPAID - 100));
  });

  it('3b deleting the only row shows the empty-state text and removes both tiers', async () => {
    await renderTable({ coffee: row('กาแฟ', 100) });
    expect(allKeyNodes()).toHaveLength(2);

    fireEvent.click(within(tierNode(tier, 'coffee')).getByRole('button', { name: 'ลบ กาแฟ' }));

    expect(allKeyNodes()).toHaveLength(0);
    expect(document.querySelector('table')).toBeNull();
    expect(screen.queryByText('ยอดรวม')).toBeNull();
    expect(screen.queryByText('ยอดค้างชำระ')).toBeNull();
    expect(screen.getByText(/ยังไม่มีรายการค่าใช้จ่ายในเดือนนี้/)).toBeInTheDocument();
  });

  it('3c ccr_, cci_ and slr_ rows have no delete button on this tier (ordinary rows do)', async () => {
    await renderTable(standardRows(), { installments: [CARD_META] });
    expect(within(tierNode(tier, 'coffee')).getAllByRole('button', { name: /^ลบ / })).toHaveLength(1);
    [CCR_KEY, CCI_KEY, SLR_KEY].forEach(key => {
      const node = tierNode(tier, key);
      expect(within(node).queryByRole('button', { name: /^ลบ / })).toBeNull();
      expect(node.querySelector('[aria-label^="ลบ"]')).toBeNull();
      expect(node.querySelector('input')).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe.each(TIERS)('topic 4: paid toggle and dialogs from the %s tier', tier => {
  const bothButtons = (key: string) => [statusButton(desktopRow(key)), statusButton(mobileRow(key))];

  it('4a ordinary row: setPaid(month, key, true, undefined); both buttons disabled and aria-busy while pending, then both pressed', async () => {
    await renderTable(standardRows());
    const pending = deferred<{ success: boolean; paid: boolean; initialized: boolean }>();
    api.setPaid.mockReturnValue(pending.promise as never);
    bothButtons('coffee').forEach(button => expect(button).toHaveAttribute('aria-pressed', 'false'));

    fireEvent.click(statusButton(tierNode(tier, 'coffee')));

    expect(api.setPaid).toHaveBeenCalledTimes(1);
    expect(api.setPaid).toHaveBeenCalledWith(OCT, 'coffee', true, undefined);
    bothButtons('coffee').forEach(button => {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-busy', 'true');
    });
    // other rows are not busy
    bothButtons('tea').forEach(button => expect(button).not.toBeDisabled());

    await act(async () => { pending.resolve({ success: true, paid: true, initialized: false }); });

    await waitFor(() => bothButtons('coffee').forEach(button => expect(button).not.toBeDisabled()));
    bothButtons('coffee').forEach(button => {
      expect(button).toHaveAttribute('aria-pressed', 'true');
      expect(button).toHaveAttribute('aria-busy', 'false');
    });
  });

  it('4b cci_ row (not a loan): setPaid with its key and no row payload', async () => {
    await renderTable(standardRows(), { installments: [CARD_META] });
    await waitForCardMeta();

    fireEvent.click(statusButton(tierNode(tier, CCI_KEY)));

    expect(api.setPaid).toHaveBeenCalledTimes(1);
    expect(api.setPaid).toHaveBeenCalledWith(OCT, CCI_KEY, true, undefined);
    await waitFor(() => bothButtons(CCI_KEY).forEach(button => expect(button).toHaveAttribute('aria-pressed', 'true')));
  });

  it('4c ccr_ row with a breakdown opens the payment dialog and does not call setPaid', async () => {
    await renderTable(standardRows(), { installments: [CARD_META] });
    await waitForCardMeta();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(statusButton(tierNode(tier, CCR_KEY)));

    expect(await screen.findByRole('dialog', { name: 'ชำระ บัตร A' })).toBeInTheDocument();
    expect(api.setPaid).not.toHaveBeenCalled();
    bothButtons(CCR_KEY).forEach(button => expect(button).toHaveAttribute('aria-pressed', 'false'));
  });

  describe('4d loan rows', () => {
    const unpaidLabel = tier === 'desktop' ? 'บันทึกยอดชำระ' : 'บันทึกยอดชำระสินเชื่อ';
    const paidLabel = tier === 'desktop' ? 'จ่ายแล้ว · แก้ยอด' : 'ชำระแล้ว — แก้ยอด';
    const loanRows = (paid: boolean): ApiMonth => ({
      coffee: row('กาแฟ', 100),
      [LOAN_A]: row('ค่างวดบ้าน', 300, { dueDay: 5, paid })
    });

    it('unpaid loan row opens "บันทึกการชำระสินเชื่อ"; the button has no aria-pressed and setPaid is not called', async () => {
      await renderTable(loanRows(false), { installments: [loanMeta(LOAN_A, 1)] });
      const button = await within(tierNode(tier, LOAN_A)).findByRole('button', { name: unpaidLabel });
      expect(button).not.toHaveAttribute('aria-pressed');

      fireEvent.click(button);

      expect(await screen.findByRole('dialog', { name: 'บันทึกการชำระสินเชื่อ' })).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'แก้ไขยอดชำระย้อนหลัง' })).toBeNull();
      expect(api.setPaid).not.toHaveBeenCalled();
    });

    it('paid loan row opens "แก้ไขยอดชำระย้อนหลัง"', async () => {
      await renderTable(loanRows(true), { installments: [loanMeta(LOAN_A, 1)] });
      const button = await within(tierNode(tier, LOAN_A)).findByRole('button', { name: paidLabel });
      expect(button).not.toHaveAttribute('aria-pressed');

      fireEvent.click(button);

      expect(await screen.findByRole('dialog', { name: 'แก้ไขยอดชำระย้อนหลัง' })).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'บันทึกการชำระสินเชื่อ' })).toBeNull();
      expect(api.setPaid).not.toHaveBeenCalled();
    });
  });

  it('4e "ดูรายละเอียด" opens the card dialog; closing returns focus to the button of the same tier', async () => {
    const markDirty = jest.fn();
    await renderTable(standardRows(), { installments: [CARD_META], markDirty });
    await waitForCardMeta();
    const opener = within(tierNode(tier, CCR_KEY)).getByRole('button', { name: 'ดูรายละเอียด' });
    const sibling = within(otherTierNode(tier, CCR_KEY)).getByRole('button', { name: 'ดูรายละเอียด' });
    expect(opener).not.toBe(sibling);

    fireEvent.click(opener);

    const dialog = screen.getByRole('dialog', { name: 'บัตร A' });
    expect(api.setPaid).not.toHaveBeenCalled();
    expect(markDirty).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'ปิดรายละเอียดบัตร' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
    expect(sibling).not.toHaveFocus();
  });
});

// ---------------------------------------------------------------------------------------------
describe('topic 5: copy that differs between the tiers on purpose (today = 2026-10-20, month 2026-10)', () => {
  beforeEach(() => { fakeToday(new Date(2026, 9, 20, 12, 0, 0)); });

  const copyRows = (): ApiMonth => ({
    coffee: row('กาแฟ', 100, { dueDay: 17 }), // 3 days overdue
    tea: row('ชา', 50, { dueDay: 20, paid: true }),
    milk: row('นม', 30, { dueDay: 20 }), // due today
    [SLR_KEY]: row('คืนเงินกู้', 500, { paid: true, dueDay: 5 }),
    [CCR_KEY]: row('บัตร A', 1300, { cycleMonth: OCT, breakdown, dueDay: 10 }),
    [CCI_KEY]: row('ผ่อน A', 300, { dueDay: 10, paid: true }),
    [LOAN_A]: row('ค่างวดบ้าน 1', 300, { dueDay: 5 }),
    [LOAN_B]: row('ค่างวดบ้าน 2', 300, { dueDay: 5, paid: true }),
  });

  async function renderCopy() {
    await renderTable(copyRows(), { installments: [CARD_META, loanMeta(LOAN_A, 1), loanMeta(LOAN_B, 2)] });
    await waitForCardMeta();
    await waitFor(() => expect(statusText(mobileRow(LOAN_A))).toBe('บันทึกยอดชำระสินเชื่อ'));
  }

  it('5a ordinary row status: desktop จ่ายแล้ว / ยังไม่จ่าย, mobile ชำระแล้ว / ยังไม่ชำระ — แตะเพื่อยืนยัน', async () => {
    await renderCopy();
    // only the status button text is compared: a paid desktop row also carries a 'ชำระแล้ว' due badge elsewhere in the row
    expect(statusText(desktopRow('tea'))).toBe('จ่ายแล้ว');
    expect(statusText(desktopRow('coffee'))).toBe('ยังไม่จ่าย');
    expect(statusText(mobileRow('tea'))).toBe('ชำระแล้ว');
    expect(statusText(mobileRow('coffee'))).toBe('ยังไม่ชำระ — แตะเพื่อยืนยัน');
  });

  it('5b card row status: same wording split as ordinary rows', async () => {
    await renderCopy();
    expect(statusText(desktopRow(CCI_KEY))).toBe('จ่ายแล้ว');
    expect(statusText(desktopRow(CCR_KEY))).toBe('ยังไม่จ่าย');
    expect(statusText(mobileRow(CCI_KEY))).toBe('ชำระแล้ว');
    expect(statusText(mobileRow(CCR_KEY))).toBe('ยังไม่ชำระ — แตะเพื่อยืนยัน');
  });

  it('5c loan row status: desktop จ่ายแล้ว · แก้ยอด / บันทึกยอดชำระ, mobile ชำระแล้ว — แก้ยอด / บันทึกยอดชำระสินเชื่อ', async () => {
    await renderCopy();
    expect(statusText(desktopRow(LOAN_B))).toBe('จ่ายแล้ว · แก้ยอด');
    expect(statusText(desktopRow(LOAN_A))).toBe('บันทึกยอดชำระ');
    expect(statusText(mobileRow(LOAN_B))).toBe('ชำระแล้ว — แก้ยอด');
    expect(statusText(mobileRow(LOAN_A))).toBe('บันทึกยอดชำระสินเชื่อ');
  });

  it('5d repayment row says จ่ายแล้ว on both tiers (same on purpose) with aria-label "จ่ายแล้ว (แก้ไขไม่ได้)"', async () => {
    await renderCopy();
    [desktopRow(SLR_KEY), mobileRow(SLR_KEY)].forEach(node => {
      const status = need(node.querySelector('[aria-label="จ่ายแล้ว (แก้ไขไม่ได้)"]'), 'repayment status');
      expect((status.textContent ?? '').trim()).toBe('จ่ายแล้ว');
      expect(node.querySelector('button')).toBeNull();
      expect(node).not.toHaveTextContent('ชำระแล้ว');
    });
  });

  it('5e end-of-month and day option labels: desktop วันสิ้นเดือน / 17, mobile สิ้นเดือน / วันที่ 17', async () => {
    await renderCopy();
    const optionTexts = (node: HTMLElement) => Array.from(dueDaySelect(node).options).map(option => option.textContent);
    const desktop = optionTexts(desktopRow('coffee'));
    const mobile = optionTexts(mobileRow('coffee'));
    expect(desktop).toHaveLength(32); // EOM + 31 days of October
    expect(mobile).toHaveLength(32);
    expect(desktop[0]).toBe('วันสิ้นเดือน');
    expect(desktop[17]).toBe('17');
    expect(desktop[31]).toBe('31');
    expect(mobile[0]).toBe('สิ้นเดือน');
    expect(mobile[17]).toBe('วันที่ 17');
    expect(mobile[31]).toBe('วันที่ 31');
    // the stored values are identical on both tiers
    expect(Array.from(dueDaySelect(desktopRow('coffee')).options).map(option => option.value))
      .toEqual(Array.from(dueDaySelect(mobileRow('coffee')).options).map(option => option.value));
  });

  it('5f overdue row: desktop badge and helper, mobile helper only; due-today row: desktop badge, mobile nothing', async () => {
    await renderCopy();
    // 'ทุกวันที่ 17' also appears in the next-due card, so every query stays inside the row node
    const overdueDesktop = desktopRow('coffee');
    expect(within(overdueDesktop).getByText('เกินกำหนด 3 วัน')).toBeInTheDocument();
    expect(within(overdueDesktop).getByText('ทุกวันที่ 17')).toBeInTheDocument();
    const overdueMobile = mobileRow('coffee');
    expect(within(overdueMobile).queryByText('เกินกำหนด 3 วัน')).toBeNull();
    expect(within(overdueMobile).getByText('ทุกวันที่ 17')).toBeInTheDocument();
    expect(overdueMobile.querySelectorAll('p')).toHaveLength(1);

    expect(within(desktopRow('milk')).getByText('ครบกำหนดวันนี้')).toBeInTheDocument();
    const todayMobile = mobileRow('milk');
    expect(within(todayMobile).queryByText('ครบกำหนดวันนี้')).toBeNull();
    expect(todayMobile.querySelectorAll('p')).toHaveLength(0);
  });

  it('5g card row: type chip only on mobile; due text in its own desktop cell vs "ครบกำหนด … · account" on mobile', async () => {
    await renderCopy();
    const desktopCard = desktopRow(CCR_KEY);
    const mobileCard = mobileRow(CCR_KEY);
    // the group header 'บัตรเครดิต (ซิงก์อัตโนมัติ)' is a different node; match the chip text exactly inside the row
    expect(within(desktopCard).queryByText('บัตรเครดิต')).toBeNull();
    expect(within(mobileCard).getByText('บัตรเครดิต')).toBeInTheDocument();

    const cells = Array.from(desktopCard.querySelectorAll('td'));
    expect(cells).toHaveLength(5);
    expect(cells[3].textContent).toBe('วันที่ 10');
    expect(within(mobileCard).getByText('ครบกำหนด วันที่ 10 · กรุงศรี')).toBeInTheDocument();
    expect(within(desktopCard).queryByText(/^ครบกำหนด/)).toBeNull();
  });

  it('5h amount placeholder is mobile only; opacity-70 on paid ordinary and card rows is mobile only', async () => {
    await renderCopy();
    expect(amountInput(desktopRow('coffee'))).not.toHaveAttribute('placeholder');
    expect(amountInput(mobileRow('coffee'))).toHaveAttribute('placeholder', '0.00');

    expect(desktopRow('tea')).not.toHaveClass('opacity-70');
    expect(mobileRow('tea')).toHaveClass('opacity-70');
    expect(mobileRow('coffee')).not.toHaveClass('opacity-70');
    // card rows
    expect(desktopRow(CCI_KEY)).not.toHaveClass('opacity-70');
    expect(mobileRow(CCI_KEY)).toHaveClass('opacity-70');
    expect(mobileRow(CCR_KEY)).not.toHaveClass('opacity-70');
    // repayment rows are always dimmed on mobile
    expect(mobileRow(SLR_KEY)).toHaveClass('opacity-70');
    expect(desktopRow(SLR_KEY)).not.toHaveClass('opacity-70');
  });
});

// ---------------------------------------------------------------------------------------------
describe('topic 6: arrival focus', () => {
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  const originalOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');

  beforeEach(() => {
    // jsdom has no scrollIntoView
    Element.prototype.scrollIntoView = jest.fn();
  });
  afterEach(() => {
    if (originalScrollIntoView) Element.prototype.scrollIntoView = originalScrollIntoView;
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    if (originalOffsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', originalOffsetParent);
    else delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
  });

  const arrivalRows = (): ApiMonth => ({ coffee: row('กาแฟ', 50), tea: row('ชา', 20) });

  it('6a both nodes get tabindex -1 and the highlight; the TR uses -outline-offset-2, the DIV outline-offset-2', async () => {
    await renderTable(arrivalRows(), { focusKey: 'coffee', focusMonth: OCT });
    // the highlight clears after a real 4000 ms timer, so assert right after the load
    await waitFor(() => expect(desktopRow('coffee')).toHaveAttribute('tabindex', '-1'));

    const desktop = desktopRow('coffee');
    const mobile = mobileRow('coffee');
    expect(mobile).toHaveAttribute('tabindex', '-1');
    expect(desktop).toHaveClass('outline', 'outline-2', 'outline-accent', '-outline-offset-2');
    expect(desktop).not.toHaveClass('outline-offset-2');
    expect(mobile).toHaveClass('outline', 'outline-2', 'outline-accent', 'outline-offset-2');
    expect(mobile).not.toHaveClass('-outline-offset-2');
    // the other row is untouched on both tiers
    expect(desktopRow('tea')).not.toHaveAttribute('tabindex');
    expect(mobileRow('tea')).not.toHaveAttribute('tabindex');
    expect(desktopRow('tea').className).not.toMatch(/outline-accent/);
    expect(mobileRow('tea').className).not.toMatch(/outline-accent/);
  });

  it('6b with the desktop node hidden (offsetParent null) the mobile node receives focus and the scroll', async () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get(this: HTMLElement) { return this.tagName === 'TR' ? null : document.body; }
    });
    await renderTable(arrivalRows(), { focusKey: 'coffee', focusMonth: OCT });

    await waitFor(() => expect(document.activeElement).toBe(mobileRow('coffee')));
    const scrolled = (Element.prototype.scrollIntoView as jest.Mock).mock.instances;
    expect(scrolled).toContain(mobileRow('coffee'));
    expect(scrolled).not.toContain(desktopRow('coffee'));
    expect(document.activeElement).not.toBe(desktopRow('coffee'));
  });
});

// ---------------------------------------------------------------------------------------------
describe('topic 7: key-list guards (L1) for totalUnpaidValue and dueInsights', () => {
  it('7a unpaid total sums in sorted order on both tiers (insertion order would give 0.00)', async () => {
    // insertion order minus, one, house sums to 0.00; the sorted order house, minus, one sums to 1.00
    await renderTable({
      minus: row('ติดลบ', -1e16),
      one: row('หนึ่ง', 1),
      house: row('บ้าน', 1e16),
    });

    // the total cells use insertion order and show 0.00 here, so only the unpaid cells are asserted
    expect(labelValue('รวมค้างชำระ')).toBe('1.00');
    expect(labelValue('ยอดค้างชำระ')).toBe('1.00');
    expect(within(need(desktopRow('house').closest('tbody'), 'tbody')).getByText('รวมค้างชำระ').nextElementSibling).toHaveClass('text-neg');
  });

  it('7b next due follows sorted order: equal dates name บ้าน (house) not ทีหลัง (inserted first)', async () => {
    await renderTable({
      late: row('ทีหลัง', 100, { dueDay: 15 }),
      house: row('บ้าน', 100, { dueDay: 15 }),
    });

    expect(nextDueName()).toBe('บ้าน');
    expect(screen.getByText('กำหนดชำระถัดไป').nextElementSibling?.textContent).toBe('ทุกวันที่ 15');
  });

  it('7c a filtered list is not used: total stays 1,450.00 and the next due stays the hidden card', async () => {
    await renderTable({
      coffee: row('กาแฟ', 100, { dueDay: 20 }),
      [CCR_KEY]: row('บัตร A', 1300, { cycleMonth: OCT, breakdown, dueDay: 5 }),
    });
    expect(nodesOf(CCR_KEY)).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'ตัวกรอง' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'ประเภท' }));
    fireEvent.click(screen.getByRole('option', { name: 'รายการทั่วไป' }));
    expect(nodesOf(CCR_KEY)).toHaveLength(0);
    expect(nodesOf('coffee')).toHaveLength(2);

    // the edit makes the memos run again with the filtered list on screen
    fireEvent.change(amountInput(desktopRow('coffee')), { target: { value: '150' } });

    expect(nodesOf(CCR_KEY)).toHaveLength(0);
    expect(labelValue('รวมค้างชำระ')).toBe('1,450.00');
    expect(labelValue('ยอดค้างชำระ')).toBe('1,450.00');
    expect(nextDueName()).toBe('บัตร A');
  });
});
