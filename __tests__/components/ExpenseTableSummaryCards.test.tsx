// PR 0 of the ExpenseTable split: component-level characterization of the summary cards, due badges,
// due-day option count and account filter options. Spec: .pipeline/spec-expense-table-pr0.md (local note).
// Test-only: every assertion describes the CURRENT behaviour of unmodified code, quirks included.
// Later split PRs must keep this file byte-identical (it is the component-level oracle).
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ExpenseTable from '../../src/frontend/components/ExpenseTable';
import { expenseAPI, creditCardAPI, savingsLedgerAPI } from '../../src/shared/utils/frontend/apiUtils';
import { formatCurrency } from '../../src/shared/utils/frontend/numberUtils';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  expenseAPI: { getByMonth: jest.fn(), setPaid: jest.fn() },
  creditCardAPI: { getMonthInstallments: jest.fn(), getRevolving: jest.fn() },
  savingsLedgerAPI: { getLoans: jest.fn() },
  withCsrfHeaders: (h: unknown) => h,
}));
jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/frontend/contexts/SessionContext', () => {
  const session = { currentUser: { id: 'u1', bankAccounts: ['กรุงศรี'] } };
  return { useSession: () => session };
});

const api = jest.mocked(expenseAPI);
const cards = jest.mocked(creditCardAPI);
const loans = jest.mocked(savingsLedgerAPI);

const AUG = '2026-08';
const PREV_OF_AUG = '2026-07';
const OCT = '2026-10';
const FEB26 = '2026-02';
const FEB28 = '2028-02';
const ACCOUNT = 'กรุงศรี';
const SLR_KEY = 'slr_aaaaaaaaaaaaaaaaaaaaaaaa';
const CCR_KEY = 'ccr_000000000001';
const CCI_KEY = 'cci_000000000001_01';
const fc = formatCurrency;

const emptyBreakdown = {
  installments: [],
  installmentTotal: 0,
  revolving: { newSpend: 0, carriedBalance: 0, cashbackAmount: 0, totalDue: 0, minPaymentDue: 0, amountDue: 0, paymentAction: null }
};

type ApiRow = Record<string, unknown>;
type ApiMonth = Record<string, ApiRow>;
/** One API row. Defaults: unpaid, end-of-month due day, the session account. */
const row = (name: string, actual: number | string, extra: ApiRow = {}): ApiRow =>
  ({ name, actual, account: ACCOUNT, paid: false, dueDay: 'EOM', ...extra });

/**
 * (Re)installs every mock implementation. Called from each test's render helper because
 * jest.clearAllMocks() in afterEach keeps implementations (they would leak between tests otherwise).
 * byMonth value: an object (resolves), an Error (rejects); a month that is absent resolves `fallback` ({} by default).
 */
function installMocks(byMonth: Record<string, ApiMonth | Error>, fallback: ApiMonth | Error = {}) {
  api.getByMonth.mockImplementation(((month: string) => {
    const value = month in byMonth ? byMonth[month] : fallback;
    return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  }) as never);
  cards.getMonthInstallments.mockResolvedValue([] as never);
  cards.getRevolving.mockResolvedValue({ cycles: [] } as never);
  loans.getLoans.mockResolvedValue({ loans: [] } as never);
}

const rowNode = (key: string) => document.querySelector(`tr[data-expense-key="${key}"]`) as HTMLElement | null;
const waitForRow = (key: string) => waitFor(() => expect(rowNode(key)).not.toBeNull());

/** Renders the real table and waits for its first row. */
async function renderTable(month: string, byMonth: Record<string, ApiMonth | Error>, firstKey: string, fallback?: ApiMonth | Error) {
  installMocks(byMonth, fallback);
  const view = render(<ExpenseTable selectedMonth={month} />);
  await waitForRow(firstKey);
  return view;
}

// Only Date is faked (same doNotFake list as ExpenseTablePaidToggle.test.tsx) so RTL waitFor keeps real timers.
const fakeToday = (now: Date) => jest.useFakeTimers({
  now,
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
    'setTimeout', 'clearTimeout']
});
const NOON_OCT_20 = () => new Date(2026, 9, 20, 12, 0, 0);

afterEach(() => {
  jest.clearAllMocks();
  jest.useRealTimers();
});

const TONE = {
  neutral: ['border-border-default', 'bg-surface-2', 'text-secondary'],
  negative: ['border-neg/40', 'bg-neg/10', 'text-neg'],
  positive: ['border-pos/40', 'bg-pos/10', 'text-pos'],
};

// ---------------------------------------------------------------------------------------------
describe('topic 1: month diff (total card caption + chip)', () => {
  const prevPaid = (actual: number | string, key = 'coffee') => ({ [key]: row('กาแฟ', actual, { paid: true }) });

  /** Waits for the chip text (previous fetch settles asynchronously) and checks caption + tone. */
  async function expectDiff(caption: string, chipText: string, tone: string[]) {
    const chip = await screen.findByText(chipText);
    expect(screen.getByText(caption)).toBeInTheDocument();
    expect(chip).toHaveClass(...tone);
    // the other two tones must be absent
    Object.values(TONE).filter(t => t !== tone).forEach(other => {
      const unique = other.filter(c => !tone.includes(c));
      unique.forEach(c => expect(chip).not.toHaveClass(c));
    });
  }

  it('1a missing previous month (fetch rejects): neutral caption and chip "เปรียบเทียบไม่ได้"', async () => {
    await renderTable(AUG, { [AUG]: { coffee: row('กาแฟ', 150) }, [PREV_OF_AUG]: new Error('boom') }, 'coffee');
    // the initial null state renders the same text, so wait until the previous fetch was made and has rejected
    await waitFor(() => expect(api.getByMonth).toHaveBeenCalledWith(PREV_OF_AUG));
    await act(async () => {});
    expect(screen.getByText('สรุปยอดค่าใช้จ่ายทั้งหมดในเดือนนี้')).toBeInTheDocument();
    const chip = screen.getByText('เปลี่ยนแปลง เปรียบเทียบไม่ได้');
    expect(chip).toHaveClass(...TONE.neutral);
    expect(screen.queryByText(/^เทียบเดือนก่อน/)).toBeNull();
  });

  it('1b increase: "เพิ่มขึ้น 50.00", +50.0%, negative tone', async () => {
    await renderTable(AUG, { [AUG]: { coffee: row('กาแฟ', 150) }, [PREV_OF_AUG]: prevPaid(100) }, 'coffee');
    await expectDiff(`เทียบเดือนก่อน เพิ่มขึ้น ${fc(50)} (เดือนก่อน ${fc(100)})`, 'เปลี่ยนแปลง +50.0%', TONE.negative);
  });

  it('1c decrease: "ลดลง 50.00", -25.0%, positive tone', async () => {
    await renderTable(AUG, { [AUG]: { coffee: row('กาแฟ', 150) }, [PREV_OF_AUG]: prevPaid(200) }, 'coffee');
    await expectDiff(`เทียบเดือนก่อน ลดลง ${fc(50)} (เดือนก่อน ${fc(200)})`, 'เปลี่ยนแปลง -25.0%', TONE.positive);
  });

  it('1d equal (100 + 50 vs 150): "เท่ากับเดือนก่อน", 0.0%, neutral tone', async () => {
    await renderTable(AUG, { [AUG]: { coffee: row('กาแฟ', 100), tea: row('ชา', 50) }, [PREV_OF_AUG]: prevPaid(150) }, 'coffee');
    await expectDiff(`เทียบเดือนก่อน เท่ากับเดือนก่อน (เดือนก่อน ${fc(150)})`, 'เปลี่ยนแปลง 0.0%', TONE.neutral);
  });

  it('1e previous 0, current > 0: percent is +100.0% (negative tone)', async () => {
    await renderTable(AUG, { [AUG]: { coffee: row('กาแฟ', 150) }, [PREV_OF_AUG]: { coffee: row('กาแฟ', 0) } }, 'coffee');
    await expectDiff(`เทียบเดือนก่อน เพิ่มขึ้น ${fc(150)} (เดือนก่อน ${fc(0)})`, 'เปลี่ยนแปลง +100.0%', TONE.negative);
  });

  it('1f quirk: previous 0, current < 0 still shows +100.0% while the value says "ลดลง" (positive tone)', async () => {
    await renderTable(AUG, { [AUG]: { coffee: row('กาแฟ', -40) }, [PREV_OF_AUG]: { coffee: row('กาแฟ', 0) } }, 'coffee');
    await expectDiff(`เทียบเดือนก่อน ลดลง ${fc(40)} (เดือนก่อน ${fc(0)})`, 'เปลี่ยนแปลง +100.0%', TONE.positive);
  });

  it('1g previous 0, current 0: "เท่ากับเดือนก่อน" and 0.0% (neutral)', async () => {
    await renderTable(AUG, { [AUG]: { coffee: row('กาแฟ', 0) }, [PREV_OF_AUG]: { coffee: row('กาแฟ', 0) } }, 'coffee');
    await expectDiff(`เทียบเดือนก่อน เท่ากับเดือนก่อน (เดือนก่อน ${fc(0)})`, 'เปลี่ยนแปลง 0.0%', TONE.neutral);
  });

  it('1h quirk: tiny negative diff renders "-0.0%" (no plus sign, positive tone)', async () => {
    await renderTable(AUG, { [AUG]: { coffee: row('กาแฟ', '99,999.99') }, [PREV_OF_AUG]: prevPaid(100000) }, 'coffee');
    await expectDiff(`เทียบเดือนก่อน ลดลง ${fc(0.01)} (เดือนก่อน ${fc(100000)})`, 'เปลี่ยนแปลง -0.0%', TONE.positive);
  });

  it('1i quirk: 0.1 + 0.2 vs 0.3 is not exactly equal, so "เพิ่มขึ้น 0.00" and +0.0% (no rounding)', async () => {
    await renderTable(AUG, { [AUG]: { coffee: row('กาแฟ', 0.1), tea: row('ชา', 0.2) }, [PREV_OF_AUG]: prevPaid(0.3) }, 'coffee');
    await expectDiff(`เทียบเดือนก่อน เพิ่มขึ้น ${fc(0)} (เดือนก่อน ${fc(0.3)})`, 'เปลี่ยนแปลง +0.0%', TONE.negative);
  });
});

// ---------------------------------------------------------------------------------------------
describe('topic 2: unpaid totals', () => {
  it('desktop "รวมค้างชำระ" and mobile "ยอดค้างชำระ" skip paid rows and subtract negative rows', async () => {
    await renderTable(AUG, {
      [AUG]: {
        coffee: row('กาแฟ', 100),
        tea: row('ชา', 40, { paid: true }),
        juice: row('น้ำผลไม้', 30, { paid: 'true' }), // normalised to boolean true by formatExpenseData
        refund: row('คืนเงิน', -25),
        [CCR_KEY]: row('บัตร A', 1300, { cycleMonth: AUG, breakdown: emptyBreakdown, dueDay: 10 }),
        [CCI_KEY]: row('ผ่อน A', 300, { dueDay: 10 }),
        [SLR_KEY]: row('คืนเงินกู้', 500, { paid: true }),
      },
      [PREV_OF_AUG]: new Error('boom'),
    }, 'coffee');

    const desktop = screen.getByText('รวมค้างชำระ').nextElementSibling as HTMLElement;
    expect(desktop).toHaveTextContent(fc(1675));
    expect(desktop.textContent).toBe(fc(1675));
    expect(desktop).toHaveClass('text-neg');

    const mobile = screen.getByText('ยอดค้างชำระ').nextElementSibling as HTMLElement;
    expect(mobile.textContent).toBe(fc(1675));
    expect(mobile).toHaveClass('text-neg');

    // context: all rows, paid included, differ only by the paid rule
    expect(screen.getByText('ยอดรวม').nextElementSibling?.textContent).toBe(fc(2245));
    expect(screen.getByText('ยอดค่าใช้จ่ายรวม').nextElementSibling?.textContent).toBe(fc(2245));
  });
});

// ---------------------------------------------------------------------------------------------
describe('topic 3: next-due card', () => {
  beforeEach(() => { fakeToday(NOON_OCT_20()); });

  const nextDueLabel = () => screen.getByText('กำหนดชำระถัดไป').nextElementSibling as HTMLElement;
  const nextDueName = () => nextDueLabel().nextElementSibling as HTMLElement;

  it('3a earliest EOM row wins; undated unpaid row only adds to "ยังไม่ถึงกำหนด"', async () => {
    await renderTable(OCT, {
      [OCT]: {
        rent: row('ค่าเช่า', 1000, { dueDay: 'EOM' }),
        gym: row('ฟิตเนส', 200, { dueDay: '' }),
        water2: row('ค่าน้ำ', 80, { paid: true, dueDay: 5 }),
      },
    }, 'rent');
    expect(nextDueLabel().textContent).toBe('ทุกวันสิ้นเดือน');
    expect(nextDueName().textContent).toBe('ค่าเช่า');
    expect(screen.getByText(`ยังไม่ถึงกำหนด ${fc(1200)}`)).toBeInTheDocument();
    expect(screen.getByText(`เลยกำหนด ${fc(0)}`)).toBeInTheDocument();
    expect(screen.getByText('1 รายการยังไม่จ่าย')).toBeInTheDocument();
    expect(screen.queryByText(/^เร่งด่วน/)).toBeNull();
    expect(screen.queryByText(/^เกินกำหนด \d+$/)).toBeNull();
  });

  it('3b quirk: clearing the name without blur makes the card name fall back to "รายการ" (|| vs ??)', async () => {
    await renderTable(OCT, {
      [OCT]: { rent: row('ค่าเช่า', 1000, { dueDay: 'EOM' }), gym: row('ฟิตเนส', 200, { dueDay: '' }) },
    }, 'rent');
    expect(nextDueName().textContent).toBe('ค่าเช่า');
    const input = rowNode('rent')!.querySelector('input[placeholder="ชื่อรายการ"]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    await waitFor(() => expect(nextDueName().textContent).toBe('รายการ'));
    expect((rowNode('rent')!.querySelector('input[placeholder="ชื่อรายการ"]') as HTMLInputElement).value).toBe('');
  });

  it('3c all rows paid: empty-state texts and zero chips', async () => {
    await renderTable(OCT, {
      [OCT]: { a: row('เอ', 100, { paid: true, dueDay: 5 }), b: row('บี', 50, { paid: true, dueDay: 'EOM' }) },
    }, 'a');
    expect(nextDueLabel().textContent).toBe('ยังไม่กำหนด');
    expect(nextDueName().textContent).toBe('ไม่มีรายการ');
    expect(screen.getByText('ยังไม่มีรายการค้างชำระ')).toBeInTheDocument();
    expect(screen.getByText(`เลยกำหนด ${fc(0)}`)).toBeInTheDocument();
    expect(screen.getByText(`ยังไม่ถึงกำหนด ${fc(0)}`)).toBeInTheDocument();
    expect(screen.queryByText(/^เร่งด่วน/)).toBeNull();
    expect(screen.queryByText(/^เกินกำหนด \d+$/)).toBeNull();
  });

  it('3d a row due today counts as urgent and as not-yet-due', async () => {
    await renderTable(OCT, { [OCT]: { bill: row('บิล', 100, { dueDay: 20 }) } }, 'bill');
    expect(screen.getByText('เร่งด่วน 1')).toBeInTheDocument();
    expect(nextDueLabel().textContent).toBe('ทุกวันที่ 20');
    expect(screen.getByText(`ยังไม่ถึงกำหนด ${fc(100)}`)).toBeInTheDocument();
    expect(screen.getByText(`เลยกำหนด ${fc(0)}`)).toBeInTheDocument();
    expect(screen.queryByText(/^เกินกำหนด \d+$/)).toBeNull();
  });

  it('3e quirk (frozen, OQ-ETS-8): after midnight the badge re-reads today but the insights card stays stale', async () => {
    jest.useRealTimers();
    fakeToday(new Date(2026, 9, 20, 23, 59, 0));
    await renderTable(OCT, { [OCT]: { bill: row('บิล', 100, { dueDay: 20 }) } }, 'bill');
    expect(within(rowNode('bill')!).getByText('ครบกำหนดวันนี้')).toBeInTheDocument();
    expect(screen.getByText('เร่งด่วน 1')).toBeInTheDocument();
    expect(screen.getByText(`ยังไม่ถึงกำหนด ${fc(100)}`)).toBeInTheDocument();

    jest.setSystemTime(new Date(2026, 9, 21, 0, 0, 30));
    // re-render without touching any dueInsights dependency (criteria only)
    fireEvent.change(screen.getByRole('combobox', { name: 'เรียงตาม — รายการค่าใช้จ่าย' }), { target: { value: 'name-asc' } });

    await waitFor(() => expect(within(rowNode('bill')!).getByText('เกินกำหนด 1 วัน')).toBeInTheDocument());
    expect(screen.getByText('เร่งด่วน 1')).toBeInTheDocument();
    expect(screen.getByText(`ยังไม่ถึงกำหนด ${fc(100)}`)).toBeInTheDocument();
    expect(screen.getByText(`เลยกำหนด ${fc(0)}`)).toBeInTheDocument();
    expect(screen.queryByText('เกินกำหนด 1')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
describe('topic 4: due badges (desktop rows)', () => {
  beforeEach(() => { fakeToday(NOON_OCT_20()); });

  const cases: Array<{ key: string; extra: ApiRow; amount?: number; badge: string; tone: string[]; helper: string }> = [
    { key: 'late', extra: { dueDay: 17 }, badge: 'เกินกำหนด 3 วัน', tone: ['border-neg/40', 'bg-neg/10', 'text-neg'], helper: 'ทุกวันที่ 17' },
    { key: 'today', extra: { dueDay: 20 }, badge: 'ครบกำหนดวันนี้', tone: ['border-warn/40', 'bg-warn/10', 'text-warn'], helper: '' },
    { key: 'soon', extra: { dueDay: 25 }, badge: 'อีก 5 วัน', tone: ['border-info/40', 'bg-info/10', 'text-info'], helper: 'ทุกวันที่ 25' },
    { key: 'later', extra: { dueDay: 26 }, badge: 'ทุกวันที่ 26', tone: ['border-pos/35', 'bg-pos/10', 'text-pos'], helper: 'ครบกำหนด' },
    { key: 'done', extra: { dueDay: 10, paid: true }, badge: 'ชำระแล้ว', tone: ['border-pos/40', 'bg-pos/10', 'text-pos'], helper: 'ครบกำหนดทุกวันที่ 10' },
    { key: 'zero', extra: { dueDay: 15 }, amount: 0, badge: 'ยังไม่กรอกยอด', tone: ['border-dashed', 'border-border-default', 'text-secondary'], helper: 'ครบกำหนดทุกวันที่ 15' },
    { key: 'nodate', extra: { dueDay: '' }, badge: 'ยังไม่กำหนด', tone: ['border-dashed', 'border-border-default', 'text-secondary'], helper: '' },
  ];

  it.each(cases)('$key row shows badge "$badge" with its tone and helper', async ({ key, badge, tone, helper }) => {
    const month: ApiMonth = {};
    cases.forEach(c => { month[c.key] = row(c.key, c.amount ?? 100, c.extra); });
    await renderTable(OCT, { [OCT]: month }, 'late');
    const badgeEl = within(rowNode(key)!).getByText(badge);
    expect(badgeEl).toHaveClass(...tone);
    // badge and helper are the only content of the wrapper next to the badge
    expect(badgeEl.parentElement?.textContent).toBe(`${badge}${helper}`);
    if (helper) expect(within(rowNode(key)!).getByText(helper)).toBeInTheDocument();
  });

  it('insight chips for the same set: urgent 2 (today, soon), overdue 1 (late)', async () => {
    const month: ApiMonth = {};
    cases.forEach(c => { month[c.key] = row(c.key, c.amount ?? 100, c.extra); });
    await renderTable(OCT, { [OCT]: month }, 'late');
    expect(screen.getByText('เร่งด่วน 2')).toBeInTheDocument();
    expect(screen.getByText('เกินกำหนด 1')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------
describe('topic 5: due-day select option count', () => {
  const dueSelect = (container: 'tr' | 'div') => {
    const node = document.querySelector(`${container}[data-expense-key="k"]`) as HTMLElement;
    return Array.from(node.querySelectorAll('select'))
      .find(s => (s.firstElementChild as HTMLOptionElement | null)?.value === 'EOM') as HTMLSelectElement;
  };
  const labels = (select: HTMLSelectElement) => Array.from(select.options).map(o => o.textContent);

  it('Feb 2026 has 28 day options + EOM; rerender to Feb 2028 gives 29 + EOM', async () => {
    const { rerender } = await renderTable(FEB26, {}, 'k', { k: row('เคย์', 100, { dueDay: 5 }) });

    let options = dueSelect('tr').options;
    expect(options).toHaveLength(29);
    expect(options[0].value).toBe('EOM');
    expect(options[0].textContent).toBe('วันสิ้นเดือน');
    expect(options[1].value).toBe('1');
    expect(options[28].value).toBe('28');
    expect(options[28].textContent).toBe('28');

    // mobile select, same count
    const mobile = labels(dueSelect('div'));
    expect(mobile).toHaveLength(29);
    expect(mobile[0]).toBe('สิ้นเดือน');
    expect(mobile[28]).toBe('วันที่ 28');

    rerender(<ExpenseTable selectedMonth={FEB28} />);
    await waitFor(() => expect(api.getByMonth).toHaveBeenCalledWith(FEB28));
    await waitFor(() => expect(dueSelect('tr').options).toHaveLength(30));
    options = dueSelect('tr').options;
    expect(options[0].value).toBe('EOM');
    expect(options[29].value).toBe('29');
    expect(options[29].textContent).toBe('29');
    expect(dueSelect('div').options).toHaveLength(30);
  });
});

// ---------------------------------------------------------------------------------------------
describe('topic 6: account filter options', () => {
  it('lists "ทั้งหมด", "ไม่ระบุบัญชี", then distinct trimmed accounts in sorted-row-key order', async () => {
    // API insertion order is deliberately not the sorted order; sorted keys are house, coffee, tea, slr_, ccr_
    await renderTable(AUG, {
      [AUG]: {
        [CCR_KEY]: row('บัตร A', 1300, { account: 'UOB', cycleMonth: AUG, breakdown: emptyBreakdown, dueDay: 10 }),
        coffee: row('กาแฟ', 100, { account: '  กสิกร  ' }),
        house: row('บ้าน', 100, { account: 'ttb' }),
        tea: row('ชา', 100, { account: 'กสิกร' }),
        [SLR_KEY]: row('คืนเงินกู้', 500, { account: 'ออมสิน', paid: true }),
      },
      [PREV_OF_AUG]: new Error('boom'),
    }, 'coffee');

    fireEvent.click(screen.getByRole('button', { name: /ตัวกรอง/ }));
    fireEvent.click(screen.getByRole('combobox', { name: 'บัญชี' }));
    const listbox = screen.getByRole('listbox');
    const labels = within(listbox).getAllByRole('option').map(o => o.textContent);
    // Reordering by Object.keys(editExpense) or by API insertion order would yield a different list.
    expect(labels).toEqual(['ทั้งหมด', 'ไม่ระบุบัญชี', 'ttb', 'กสิกร', 'ออมสิน', 'UOB']);
  });
});
