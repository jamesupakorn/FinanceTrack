import {
  getCardCycleMonthsKey,
  sortExpenseKeys,
  buildAccountOptions,
  getDaysInSelectedMonth,
  computeDueInsights,
  getMonthDiffValue,
  getMonthDiffPercent,
  getMonthDiffStatus,
  formatMonthDiffLabel,
  formatMonthDiffPercent,
  computeTotalUnpaid,
  computePrevMonthUnpaid,
  buildRowContextMap,
  type DueInsights
} from '../../../../src/shared/utils/frontend/expenseTableSummary';
import {
  DEFAULT_EXPENSE_KEY_ORDER,
  DEFAULT_EXPENSE_LABEL_MAP,
  getPreviousMonthKey,
  getRowCycleMonth,
  type ExpenseValues
} from '../../../../src/shared/utils/frontend/expenseTableRows';
import { getValidResolvedDueDate, rowDueDate, DAY_IN_MS, DUE_SOON_THRESHOLD_DAYS, type DueRowLike } from '../../../../src/shared/utils/frontend/expenseDueText';
import { parseToNumber, formatCurrency } from '../../../../src/shared/utils/frontend/numberUtils';
import { buildRowContexts } from '../../../../src/shared/utils/frontend/fieldLabels';
import { getAccountBreakdown } from '../../../../src/shared/utils/commonUtils';
import { calculateExpenseTotal } from '../../../../src/shared/utils/expenseUtils';
import {
  resolveDueDayForMonth,
  isEndOfMonthDueDay,
  formatDueDateLabel,
  getDaysInMonth,
  getStartOfToday,
  END_OF_MONTH_DUE_DAY
} from '../../../../src/shared/utils/dateUtils';
import { formatIsoDateTH, isRevolvingRowKey, isCreditCardRowKey } from '../../../../src/shared/utils/creditCardUtils';
import { isSavingsLoanRepaymentRowKey } from '../../../../src/shared/utils/savingsLedger';

const asValues = (rows: Record<string, unknown>): ExpenseValues => rows as unknown as ExpenseValues;
const SLR_A = 'slr_aaaaaaaaaaaaaaaaaaaaaaaa';
const SLR_B = 'slr_bbbbbbbbbbbbbbbbbbbbbbbb';
const CCR = 'ccr_000000000001';
const CCR_2 = 'ccr_000000000002';
const CCR_3 = 'ccr_000000000003';
const CCI = 'cci_000000000001_01';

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

describe('getCardCycleMonthsKey', () => {
  test('no ccr_ rows -> selectedMonth', () => {
    expect(getCardCycleMonthsKey(asValues({ house: { name: 'a' } }), '2026-10')).toBe('2026-10');
  });
  test('ccr_ cycleMonth = current -> current', () => {
    expect(getCardCycleMonthsKey(asValues({ [CCR]: { cycleMonth: '2026-10' } }), '2026-10')).toBe('2026-10');
  });
  test('current + previous are sorted and joined', () => {
    expect(getCardCycleMonthsKey(asValues({ [CCR]: { cycleMonth: '2026-10' }, [CCR_2]: { cycleMonth: '2026-09' } }), '2026-10')).toBe('2026-09,2026-10');
  });
  test('out-of-window cycleMonth is dropped', () => {
    expect(getCardCycleMonthsKey(asValues({ [CCR]: { cycleMonth: '2026-07' } }), '2026-10')).toBe('2026-10');
  });
  test('malformed cycleMonth falls back to current', () => {
    expect(getCardCycleMonthsKey(asValues({ [CCR]: { cycleMonth: '2026-1' }, [CCR_2]: { cycleMonth: 202610 } }), '2026-10')).toBe('2026-10');
  });
  test('cci_ rows are ignored', () => {
    expect(getCardCycleMonthsKey(asValues({ [CCI]: { cycleMonth: '2026-09' } }), '2026-10')).toBe('2026-10');
  });
  test('January allows previous December', () => {
    expect(getCardCycleMonthsKey(asValues({ [CCR]: { cycleMonth: '2025-12' } }), '2026-01')).toBe('2025-12');
  });
  test('null selectedMonth with a valid-cycle ccr_ row -> empty string', () => {
    expect(getCardCycleMonthsKey(asValues({ [CCR]: { cycleMonth: '2026-10' } }), null)).toBe('');
  });
  test('invalid selectedMonth 2026-13 is returned as-is', () => {
    expect(getCardCycleMonthsKey(asValues({}), '2026-13')).toBe('2026-13');
  });
});

describe('sortExpenseKeys', () => {
  test('empty -> []', () => {
    expect(sortExpenseKeys(asValues({}))).toEqual([]);
  });
  test('defaults, custom (insertion), slr_, ccr_, cci_', () => {
    const values = asValues({
      [CCI]: {}, [CCR]: {}, [SLR_A]: {}, zeta: {}, mobile: {}, house: {}, alpha: {}, water: {}
    });
    expect(sortExpenseKeys(values)).toEqual(['house', 'water', 'mobile', 'zeta', 'alpha', SLR_A, CCR, CCI]);
    expect(DEFAULT_EXPENSE_KEY_ORDER.indexOf('house')).toBeLessThan(DEFAULT_EXPENSE_KEY_ORDER.indexOf('mobile'));
  });
  test('slr_ key never appears among the custom keys', () => {
    const sorted = sortExpenseKeys(asValues({ zeta: {}, [SLR_A]: {}, alpha: {}, [SLR_B]: {} }));
    expect(sorted).toEqual(['zeta', 'alpha', SLR_A, SLR_B]);
    expect(sorted.slice(0, 2).some(k => isSavingsLoanRepaymentRowKey(k))).toBe(false);
  });
});

describe('buildAccountOptions', () => {
  test('first entry is the unassigned option', () => {
    expect(buildAccountOptions(asValues({}), [])[0]).toEqual({ value: '__unassigned', label: 'ไม่ระบุบัญชี' });
    expect(buildAccountOptions(asValues({}), [])).toHaveLength(1);
  });
  test('trims, distincts and skips blank accounts', () => {
    const values = asValues({
      a: { account: '  กสิกร  ' }, b: { account: 'กสิกร' }, c: { account: '' }, d: {}, e: { account: '   ' }, f: { account: 'ttb' }
    });
    expect(buildAccountOptions(values, ['a', 'b', 'c', 'd', 'e', 'f'])).toEqual([
      { value: '__unassigned', label: 'ไม่ระบุบัญชี' },
      { value: 'กสิกร', label: 'กสิกร' },
      { value: 'ttb', label: 'ttb' }
    ]);
  });
  test('order follows the sortedExpenseKeys argument, not Object.keys', () => {
    const values = asValues({ a: { account: 'A' }, b: { account: 'B' } });
    expect(Object.keys(values)).toEqual(['a', 'b']);
    expect(buildAccountOptions(values, ['b', 'a']).map(o => o.value)).toEqual(['__unassigned', 'B', 'A']);
  });
  test('a key absent from editExpense is skipped', () => {
    expect(buildAccountOptions(asValues({ a: { account: 'A' } }), ['ghost', 'a']).map(o => o.value)).toEqual(['__unassigned', 'A']);
  });
});

describe('getDaysInSelectedMonth', () => {
  test.each([
    ['2026-02', 28], ['2028-02', 29], ['2100-02', 28], ['2026-09', 30], ['2026-10', 31]
  ])('%s -> %i', (month, days) => {
    expect(getDaysInSelectedMonth(month)).toBe(days);
  });
  test.each([[null], [''], ['2026-1'], ['abcd'], ['2026-13'], ['2026-00']])('fallback %p uses nowOverride month (April = 30)', month => {
    expect(getDaysInSelectedMonth(month as string | null, new Date(2026, 3, 15))).toBe(30);
  });
  describe('with a faked clock', () => {
    beforeEach(() => { jest.useFakeTimers({ now: new Date(2028, 1, 10, 12), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'clearImmediate'] }); });
    afterEach(() => { jest.useRealTimers(); });
    test('fallback without nowOverride reads the clock (Feb 2028 = 29)', () => {
      expect(getDaysInSelectedMonth(null)).toBe(29);
      expect(getDaysInSelectedMonth('2026-13')).toBe(29);
    });
    test('a valid month is independent of the clock', () => {
      const first = getDaysInSelectedMonth('2026-10');
      jest.setSystemTime(new Date(2026, 3, 15, 12));
      expect(getDaysInSelectedMonth('2026-10')).toBe(first);
      expect(first).toBe(31);
    });
  });
});

describe('computeDueInsights', () => {
  const EMPTY: DueInsights = { upcomingCount: 0, urgentCount: 0, overdueCount: 0, overdueTotal: 0, pendingTotal: 0, nextDueLabel: 'ยังไม่กำหนด', nextDueName: 'ไม่มีรายการ' };
  const OCT20 = new Date(2026, 9, 20);
  const run = (rows: Record<string, unknown>, opts: { month?: string | null; days?: number; today?: Date } = {}) => {
    const values = asValues(rows);
    return computeDueInsights({
      sortedKeys: sortExpenseKeys(values),
      values,
      selectedMonth: opts.month === undefined ? '2026-10' : opts.month,
      daysInSelectedMonth: opts.days ?? 31,
      today: opts.today ?? OCT20
    });
  };
  test('empty -> zeros with fallback labels', () => {
    expect(run({})).toEqual(EMPTY);
  });
  test('paid true and "true" are excluded; "false" string and 1 are counted unpaid', () => {
    const r = run({
      a: { actual: 100, dueDay: 25, paid: true }, b: { actual: 100, dueDay: 25, paid: 'true' },
      c: { actual: 100, dueDay: 25, paid: 'false' }, d: { actual: 100, dueDay: 25, paid: 1 }
    });
    expect(r.upcomingCount).toBe(2);
    expect(r.pendingTotal).toBe(200);
  });
  test('non-positive / missing / non-numeric amounts are excluded', () => {
    const r = run({ a: { actual: 0, dueDay: 25 }, b: { actual: -50, dueDay: 25 }, c: { dueDay: 25 }, d: { actual: 'abc', dueDay: 25 } });
    expect(r).toEqual(EMPTY);
  });
  test('undated unpaid row adds to pendingTotal but not upcomingCount', () => {
    const r = run({ a: { actual: 70 }, b: { actual: 30, dueDay: 25 } });
    expect(r.pendingTotal).toBe(100);
    expect(r.upcomingCount).toBe(1);
  });
  test('diffDays boundaries against today = 2026-10-20', () => {
    const r = run({ a: { actual: 10, dueDay: 19 }, b: { actual: 20, dueDay: 20 }, c: { actual: 30, dueDay: 25 }, d: { actual: 40, dueDay: 26 } });
    expect(r.overdueCount).toBe(1);
    expect(r.overdueTotal).toBe(10);
    expect(r.urgentCount).toBe(2);
    expect(r.pendingTotal).toBe(90);
    expect(r.upcomingCount).toBe(4);
    expect(DUE_SOON_THRESHOLD_DAYS).toBe(5);
    expect(Math.ceil((new Date(2026, 9, 25).getTime() - OCT20.getTime()) / DAY_IN_MS)).toBe(5);
  });
  test('today is the parameter: one day later shifts the counts', () => {
    const rows = { a: { actual: 10, dueDay: 20 }, b: { actual: 20, dueDay: 25 } };
    const r1 = run(rows);
    const r2 = run(rows, { today: new Date(2026, 9, 21) });
    expect(r1).toMatchObject({ overdueCount: 0, urgentCount: 2 });
    expect(r2).toMatchObject({ overdueCount: 1, urgentCount: 1, overdueTotal: 10 });
  });
  test('earliest end-of-month row -> ทุกวันสิ้นเดือน', () => {
    const r = run({ a: { actual: 10, dueDay: END_OF_MONTH_DUE_DAY } });
    expect(r.nextDueLabel).toBe('ทุกวันสิ้นเดือน');
  });
  test('dueDay 31 in a 30-day month -> ทุกวันที่ 30', () => {
    const r = run({ a: { actual: 10, dueDay: 31 } }, { month: '2026-09', days: 30, today: new Date(2026, 8, 1) });
    expect(r.nextDueLabel).toBe('ทุกวันที่ 30');
  });
  test('cross-month ccr_ resolvedDueDate -> full Thai date', () => {
    const r = run({ [CCR]: { actual: 500, dueDay: 10, resolvedDueDate: '2026-11-10' } });
    expect(r.nextDueLabel).toBe(formatIsoDateTH('2026-11-10'));
  });
  test('same-month resolvedDueDate with empty dueDay -> short date label', () => {
    const r = run({ [CCR]: { actual: 500, dueDay: '', resolvedDueDate: '2026-10-25' } });
    expect(r.nextDueLabel).toBe(formatDueDateLabel(new Date(2026, 9, 25), { day: 'numeric', month: 'short' }));
  });
  test('invalid resolvedDueDate 2026-02-30 falls back to dueDay', () => {
    const r = run({ [CCR]: { actual: 500, dueDay: 12, resolvedDueDate: '2026-02-30' } });
    expect(r.nextDueLabel).toBe('ทุกวันที่ 12');
  });
  test('empty name: default key -> its label, custom key -> รายการ (|| fallback)', () => {
    expect(run({ house: { name: '', actual: 10, dueDay: 25 } }).nextDueName).toBe(DEFAULT_EXPENSE_LABEL_MAP.house);
    expect(run({ custom1: { name: '', actual: 10, dueDay: 25 } }).nextDueName).toBe('รายการ');
  });
  test('tie on date: first key in sortedKeys wins nextDueName', () => {
    const r = run({ late: { name: 'X', actual: 10, dueDay: 15 }, house: { name: 'Z', actual: 10, dueDay: 15 } });
    expect(r.nextDueName).toBe('Z');
  });
  test('unpaid slr_ row is counted', () => {
    expect(run({ [SLR_A]: { name: 'loan', actual: 10, dueDay: 25 } }).upcomingCount).toBe(1);
  });
});

describe('getMonthDiffValue', () => {
  test('null previous -> null', () => { expect(getMonthDiffValue(150, null)).toBeNull(); });
  test('difference', () => {
    expect(getMonthDiffValue(150, 100)).toBe(50);
    expect(getMonthDiffValue(150, 150)).toBe(0);
  });
  test('float drift is kept (not rounded to 0)', () => {
    expect(Object.is(getMonthDiffValue(0.1 + 0.2, 0.3), 5.551115123125783e-17)).toBe(true);
  });
});

describe('getMonthDiffPercent', () => {
  test.each([
    [150, null, null], [0, 0, 0], [150, 0, 100], [-40, 0, 100], [150, 200, -25], [150, 100, 50]
  ])('(%p, %p) -> %p', (total, prev, expected) => {
    expect(getMonthDiffPercent(total, prev as number | null)).toBe(expected);
  });
});

describe('getMonthDiffStatus', () => {
  test.each([[null, 'neutral'], [50, 'negative'], [-50, 'positive'], [0, 'neutral'], [-0, 'neutral']])('%p -> %s', (v, expected) => {
    expect(getMonthDiffStatus(v as number | null)).toBe(expected);
  });
});

describe('formatMonthDiffLabel', () => {
  test('null / zero', () => {
    expect(formatMonthDiffLabel(null)).toBe('ยังไม่มีข้อมูลเดือนก่อน');
    expect(formatMonthDiffLabel(0)).toBe('เท่ากับเดือนก่อน');
  });
  test('increase / decrease', () => {
    expect(formatMonthDiffLabel(50)).toBe(`เพิ่มขึ้น ${formatCurrency(50)}`);
    expect(formatMonthDiffLabel(-50)).toBe(`ลดลง ${formatCurrency(50)}`);
  });
  test('tiny float drift is not zero', () => {
    expect(formatMonthDiffLabel(5.55e-17)).toBe(`เพิ่มขึ้น ${formatCurrency(5.55e-17)}`);
  });
});

describe('formatMonthDiffPercent', () => {
  test.each([
    [null, 'เปรียบเทียบไม่ได้'], [50, '+50.0%'], [-25, '-25.0%'], [0, '0.0%'], [100, '+100.0%'], [-1e-5, '-0.0%'], [1e-15, '+0.0%']
  ])('%p -> %s', (v, expected) => {
    expect(formatMonthDiffPercent(v as number | null)).toBe(expected);
  });
});

describe('computeTotalUnpaid', () => {
  const total = (rows: Record<string, unknown>, keys?: string[]) => {
    const values = asValues(rows);
    return computeTotalUnpaid(keys ?? sortExpenseKeys(values), values);
  };
  test('paid true / "true" skipped, "false" counted', () => {
    expect(total({ a: { actual: 10, paid: true }, b: { actual: 20, paid: 'true' }, c: { actual: 40, paid: 'false' } })).toBe(40);
  });
  test('negative amounts subtract', () => {
    expect(total({ a: { actual: 100 }, b: { actual: -30 } })).toBe(70);
  });
  test('ccr_, cci_ and unpaid slr_ rows are counted', () => {
    expect(total({ [CCR]: { actual: 1 }, [CCI]: { actual: 2 }, [SLR_A]: { actual: 4 } })).toBe(7);
  });
  test('a key with no row contributes 0', () => {
    expect(total({ a: { actual: 5 } }, ['ghost', 'a'])).toBe(5);
  });
  test('result follows the argument order (float summation)', () => {
    const rows = { x: { actual: 0.3 }, y: { actual: 0.2 }, z: { actual: 0.1 } };
    expect(total(rows, ['x', 'y', 'z'])).toBe(0.3 + 0.2 + 0.1);
    expect(total(rows, ['z', 'x', 'y'])).toBe(0.1 + 0.3 + 0.2);
    expect(Object.is(total(rows, ['x', 'y', 'z']), total(rows, ['z', 'x', 'y']))).toBe(false);
  });
});

describe('computePrevMonthUnpaid', () => {
  const bucket = (amounts: number[], paid: number[] = []) => ({
    items: amounts.map((amount, i) => ({ key: `k${i}`, name: 'n', amount })),
    paidItems: paid.map((amount, i) => ({ key: `p${i}`, name: 'n', amount })),
    total: 0
  }) as never;
  test('null prevMonthKey -> null', () => {
    expect(computePrevMonthUnpaid({ a: bucket([10]) }, null)).toBeNull();
  });
  test('only positive amounts are counted', () => {
    expect(computePrevMonthUnpaid({ a: bucket([10, 0, -5, 20]) }, '2026-09')).toEqual({ total: 30, count: 2, monthKey: '2026-09' });
  });
  test('total of exactly 0 -> null', () => {
    expect(computePrevMonthUnpaid({ a: bucket([0, -5]) }, '2026-09')).toBeNull();
    expect(computePrevMonthUnpaid({}, '2026-09')).toBeNull();
  });
  test('sums across buckets; paidItems ignored', () => {
    expect(computePrevMonthUnpaid({ a: bucket([10], [99]), b: bucket([5, 5], [1]) }, '2026-09')).toEqual({ total: 20, count: 3, monthKey: '2026-09' });
  });
});

describe('buildRowContextMap', () => {
  test('keys follow sortedExpenseKeys order and values equal buildRowContexts', () => {
    const values = asValues({ a: { name: 'A' }, b: { name: 'B' }, c: { name: 'A' } });
    const map = buildRowContextMap(['c', 'a', 'b'], values);
    expect(Array.from(map.keys())).toEqual(['c', 'a', 'b']);
    expect(Array.from(map.values())).toEqual(buildRowContexts(['A', 'A', 'B']));
  });
  test('null/undefined name -> default label or รายการใหม่; empty string stays empty', () => {
    const values = asValues({ house: { name: null }, water: {}, c1: { name: null }, c2: { name: '' } });
    const map = buildRowContextMap(['house', 'water', 'c1', 'c2'], values);
    expect(Array.from(map.values())).toEqual(buildRowContexts([DEFAULT_EXPENSE_LABEL_MAP.house, DEFAULT_EXPENSE_LABEL_MAP.water, 'รายการใหม่', '']));
    expect(map.get('c2')).toBe('รายการไม่มีชื่อ (รายการที่ 4)');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Parity oracle (function level). `legacy` holds VERBATIM copies of the memo bodies at commit 84e6e21
// (src/frontend/components/ExpenseTable.tsx lines 385-396, 767-777, 779-785, 891-904, 908-951, 955-975, 979-985,
// 988-991). Only edit: `const today = getStartOfToday();` in dueInsights is replaced by the injected `today`.
// It must import NO value from expenseTableSummary. Delete only by a later decision after PR 4 merges (OQ-ETS-6).
// ---------------------------------------------------------------------------------------------------------------
interface LegacyUpcoming { key: string; name: string; date: Date; diffDays: number; dueDay: unknown; resolvedDueDay: number | null; crossMonthDueDate: string | null }
type AnyMonth = string | null | undefined;
const legacy = {
  cardCycleMonthsKey: (editExpense: ExpenseValues, selectedMonth: AnyMonth): string => {
    const months = new Set<string>();
    const allowed = new Set([String(selectedMonth ?? ''), getPreviousMonthKey(selectedMonth) ?? '']);
    Object.entries(editExpense).forEach(([item, row]) => {
      if (!isRevolvingRowKey(item)) return;
      const cycleMonth = getRowCycleMonth(row) ?? String(selectedMonth ?? '');
      if (allowed.has(cycleMonth)) months.add(cycleMonth);
    });
    const list = Array.from(months).filter(Boolean).sort();
    return list.length > 0 ? list.join(',') : String(selectedMonth ?? '');
  },
  sortedExpenseKeys: (editExpense: ExpenseValues): string[] => {
    const keys = Object.keys(editExpense || {});
    const defaultKeys = DEFAULT_EXPENSE_KEY_ORDER.filter(key => keys.includes(key));
    const revolvingKeys = keys.filter(key => isRevolvingRowKey(key));
    const installmentKeys = keys.filter(key => isCreditCardRowKey(key) && !isRevolvingRowKey(key));
    const repaymentKeys = keys.filter(key => isSavingsLoanRepaymentRowKey(key));
    const customKeys = keys.filter(key => !DEFAULT_EXPENSE_KEY_ORDER.includes(key) && !isCreditCardRowKey(key) && !isSavingsLoanRepaymentRowKey(key));
    return [...defaultKeys, ...customKeys, ...repaymentKeys, ...revolvingKeys, ...installmentKeys];
  },
  accountOptions: (editExpense: ExpenseValues, sortedExpenseKeys: string[]) => {
    const accounts = Array.from(new Set(sortedExpenseKeys.map(key => String(editExpense[key]?.account ?? '').trim()).filter(Boolean)));
    return [
      { value: '__unassigned', label: 'ไม่ระบุบัญชี' },
      ...accounts.map(account => ({ value: account, label: account }))
    ];
  },
  daysInSelectedMonth: (selectedMonth: AnyMonth): number => {
    if (!selectedMonth || !/^\d{4}-\d{2}$/.test(selectedMonth)) {
      const now = new Date();
      return getDaysInMonth(now.getFullYear(), now.getMonth());
    }
    const [yearStr, monthStr] = selectedMonth.split('-');
    const year = Number(yearStr);
    const monthIndex = Number(monthStr) - 1;
    if (!Number.isFinite(year) || !Number.isFinite(monthIndex) || monthIndex < 0 || monthIndex > 11) {
      const now = new Date();
      return getDaysInMonth(now.getFullYear(), now.getMonth());
    }
    return getDaysInMonth(year, monthIndex);
  },
  dueInsights: (sortedExpenseKeys: string[], editExpense: ExpenseValues, selectedMonth: AnyMonth, daysInSelectedMonth: number, today: Date): DueInsights => {
    const upcoming: LegacyUpcoming[] = [];
    let overdueTotal = 0;
    let pendingTotal = 0;
    sortedExpenseKeys.forEach(item => {
      const row = editExpense[item];
      if (!row) return;
      const paid = row.paid === true || row.paid === 'true';
      if (paid) return;
      const amount = parseToNumber(row.actual);
      if (!(amount > 0)) return;
      const parsedDate = rowDueDate(row, selectedMonth);
      if (!parsedDate) {
        pendingTotal += amount;
        return;
      }
      const resolvedDueDay = resolveDueDayForMonth(row.dueDay, daysInSelectedMonth);
      const diffDays = Math.ceil((parsedDate.getTime() - today.getTime()) / DAY_IN_MS);
      if (diffDays < 0) overdueTotal += amount;
      else pendingTotal += amount;
      const resolvedIso = getValidResolvedDueDate((row as DueRowLike).resolvedDueDate);
      const crossMonthDueDate = resolvedIso && resolvedIso.slice(0, 7) !== selectedMonth ? resolvedIso : null;
      upcoming.push({ key: item, name: row.name || DEFAULT_EXPENSE_LABEL_MAP[item] || 'รายการ', date: parsedDate, diffDays, dueDay: row.dueDay, resolvedDueDay, crossMonthDueDate });
    });
    upcoming.sort((a, b) => a.date.getTime() - b.date.getTime());
    const urgentCount = upcoming.filter(item => item.diffDays >= 0 && item.diffDays <= DUE_SOON_THRESHOLD_DAYS).length;
    const overdueCount = upcoming.filter(item => item.diffDays < 0).length;
    const nextDue = upcoming[0];
    return {
      upcomingCount: upcoming.length,
      urgentCount,
      overdueCount,
      overdueTotal,
      pendingTotal,
      nextDueLabel: nextDue
        ? (nextDue.crossMonthDueDate ? formatIsoDateTH(nextDue.crossMonthDueDate) : nextDue.dueDay
          ? (isEndOfMonthDueDay(nextDue.dueDay) ? 'ทุกวันสิ้นเดือน' : `ทุกวันที่ ${nextDue.resolvedDueDay || nextDue.dueDay}`)
          : formatDueDateLabel(nextDue.date, { day: 'numeric', month: 'short' }))
        : 'ยังไม่กำหนด',
      nextDueName: nextDue ? nextDue.name : 'ไม่มีรายการ'
    };
  },
  monthDiffValue: (totalActualValue: number, previousMonthTotal: number | null) => typeof previousMonthTotal !== 'number' ? null : totalActualValue - previousMonthTotal,
  monthDiffPercent: (totalActualValue: number, previousMonthTotal: number | null) => {
    if (typeof previousMonthTotal !== 'number') return null;
    if (previousMonthTotal === 0) return totalActualValue === 0 ? 0 : 100;
    return ((totalActualValue - previousMonthTotal) / previousMonthTotal) * 100;
  },
  monthDiffStatus: (monthDiffValue: number | null) => {
    if (monthDiffValue === null) return 'neutral';
    if (monthDiffValue > 0) return 'negative';
    if (monthDiffValue < 0) return 'positive';
    return 'neutral';
  },
  monthDiffLabel: (monthDiffValue: number | null) => monthDiffValue === null ? 'ยังไม่มีข้อมูลเดือนก่อน' : monthDiffValue === 0 ? 'เท่ากับเดือนก่อน' : `${monthDiffValue > 0 ? 'เพิ่มขึ้น' : 'ลดลง'} ${formatCurrency(Math.abs(monthDiffValue))}`,
  monthDiffPercentText: (monthDiffPercent: number | null) => monthDiffPercent === null ? 'เปรียบเทียบไม่ได้' : `${monthDiffPercent > 0 ? '+' : ''}${monthDiffPercent.toFixed(1)}%`,
  totalUnpaidValue: (sortedExpenseKeys: string[], editExpense: ExpenseValues) => sortedExpenseKeys.reduce((sum, key) => {
    const row = editExpense[key] || {};
    const paid = row.paid === true || row.paid === 'true';
    if (paid) return sum;
    return sum + parseToNumber(row.actual);
  }, 0),
  prevMonthUnpaid: (prevAccountBreakdown: ReturnType<typeof getAccountBreakdown>, prevMonthKey: string | null) => {
    if (!prevMonthKey) return null;
    const unpaidItems = Object.values(prevAccountBreakdown).flatMap(bucket => bucket.items).filter(item => item.amount > 0);
    const unpaidTotal = unpaidItems.reduce((sum, item) => sum + item.amount, 0);
    return unpaidTotal > 0 ? { total: unpaidTotal, count: unpaidItems.length, monthKey: prevMonthKey } : null;
  },
  rowContextByKey: (sortedExpenseKeys: string[], editExpense: ExpenseValues) => {
    const contexts = buildRowContexts(sortedExpenseKeys.map(key => editExpense[key]?.name ?? DEFAULT_EXPENSE_LABEL_MAP[key] ?? 'รายการใหม่'));
    return new Map(sortedExpenseKeys.map((key, index) => [key, contexts[index]]));
  }
};

const DATASETS: Record<string, ExpenseValues> = {
  D1: asValues({}),
  D2: asValues({
    mobile: { name: 'm', actual: 300, dueDay: 10, account: 'กรุงศรี' },
    electricity: { name: 'e', actual: undefined, dueDay: '' },
    internet: { name: 'i', actual: '', dueDay: 31 },
    water: { name: 'w', actual: 0, dueDay: END_OF_MONTH_DUE_DAY },
    house: { name: 'h', actual: '1,234.50', dueDay: 5, account: 'กสิกร' }
  }),
  D3: asValues({
    [CCI]: { name: 'inst', actual: 10, dueDay: 7 },
    [CCR]: { name: 'rev', actual: 20, dueDay: 8, cycleMonth: '2026-10' },
    [SLR_A]: { name: 'loan', actual: 30, dueDay: 9 },
    zeta: { name: 'zeta', actual: 1, dueDay: 3 },
    house: { name: 'house', actual: 2, dueDay: 4 },
    alpha: { name: 'alpha', actual: 3, dueDay: 5 },
    water: { name: 'water', actual: 4, dueDay: 6 }
  }),
  D4: asValues({
    a: { name: 'a', actual: 100, dueDay: 15, paid: true },
    b: { name: 'b', actual: 100, dueDay: 15, paid: 'true' },
    c: { name: 'c', actual: 100, dueDay: 15, paid: false },
    d: { name: 'd', actual: 100, dueDay: 15, paid: 'false' },
    e: { name: 'e', actual: 100, dueDay: 15, paid: undefined },
    f: { name: 'f', actual: 100, dueDay: 15, paid: 1 }
  }),
  D5: asValues({
    a: { name: 'a', actual: '1,234.50', dueDay: 12 },
    b: { name: 'b', actual: 0, dueDay: 12 },
    c: { name: 'c', actual: -50, dueDay: 12 },
    d: { name: 'd', actual: undefined, dueDay: 12 },
    e: { name: 'e', actual: '', dueDay: 12 },
    f: { name: 'f', actual: 'abc', dueDay: 12 },
    g: { name: 'g', actual: '0.1', dueDay: 12 },
    h: { name: 'h', actual: '-0', dueDay: 12 }
  }),
  D6: asValues({ a: { name: 'a', actual: 10 }, b: { name: 'b', actual: 20, dueDay: END_OF_MONTH_DUE_DAY }, c: { name: 'c', actual: 30 } }),
  D7: asValues({
    [CCR]: { name: 'r1', actual: 100, dueDay: 10, resolvedDueDate: '2026-11-10', cycleMonth: '2026-10' },
    [CCR_2]: { name: 'r2', actual: 200, dueDay: '', resolvedDueDate: '2026-10-25', cycleMonth: '2026-09' },
    [CCR_3]: { name: 'r3', actual: 300, dueDay: 12, resolvedDueDate: '2026-02-30', cycleMonth: '2026-07' },
    ccr_000000000004: { name: 'r4', actual: 400, dueDay: 13, cycleMonth: '2026-1' },
    ccr_000000000005: { name: 'r5', actual: 500, dueDay: 14, cycleMonth: 202610 },
    [CCI]: { name: 'i1', actual: 600, dueDay: 15, cycleMonth: '2026-09' }
  }),
  D8: asValues({ [SLR_A]: { name: 'unpaid loan', actual: 700, dueDay: 20 }, [SLR_B]: { name: 'paid loan', actual: 800, dueDay: 21, paid: true } }),
  // undated positive rows with order-sensitive floats: Object.keys order [zz, yy, house] vs sorted [house, zz, yy]
  D9: asValues({
    zz: { name: 'zz', actual: 0.3 },
    [CCR]: { name: 'card', actual: 0.7 },
    yy: { name: 'yy', actual: 0.2 },
    house: { name: 'h', actual: 0.1 },
    [SLR_A]: { name: 'loan', actual: 0.4 }
  }),
  D10: asValues({
    late: { name: 'X', actual: 10, dueDay: 15 },
    water: { name: 'Y', actual: 20, dueDay: 15 },
    house: { name: 'Z', actual: 30, dueDay: 15 },
    [CCR]: { name: 'card', actual: 40, dueDay: 1, resolvedDueDate: '2026-10-15' }
  }),
  D11: asValues({
    house: { name: '', actual: 10, dueDay: 8 },
    c1: { name: '', actual: 10, dueDay: 9 },
    c2: { name: undefined, actual: 10, dueDay: 10 },
    c3: { name: null, actual: 10, dueDay: 11 },
    c4: { name: 'dup', actual: 10, dueDay: 12 },
    c5: { name: 'dup', actual: 10, dueDay: 13 }
  }),
  D12: asValues({ a: { name: 'a', actual: 10, dueDay: 5, paid: true }, b: { name: 'b', actual: 20, dueDay: 6, paid: 'true' } }),
  D13: asValues({ a: { name: 'a', actual: 10, dueDay: 5 }, hole: undefined, b: { name: 'b', actual: 20, dueDay: 6, account: 'กสิกร' } }),
  D14: asValues({
    a: { name: 'a', actual: 100, dueDay: 19 }, b: { name: 'b', actual: 100, dueDay: 20 }, c: { name: 'c', actual: 100, dueDay: 25 },
    d: { name: 'd', actual: 100, dueDay: 26 }, e: { name: 'e', actual: 100, dueDay: END_OF_MONTH_DUE_DAY }
  }),
  D15: asValues({
    a: { name: 'a', actual: 1, dueDay: 5, account: '  กสิกร  ' }, b: { name: 'b', actual: 2, dueDay: 6, account: 'กสิกร' },
    [CCR]: { name: 'c', actual: 3, dueDay: 7, account: '' }, [SLR_A]: { name: 'd', actual: 4, dueDay: 8, account: 'ttb' },
    [CCI]: { name: 'e', actual: 5, dueDay: 9, account: undefined }
  })
};

describe('fixture self-checks (the oracle can discriminate)', () => {
  const sumOver = (keys: string[], values: ExpenseValues, onlyPositive: boolean) => keys.reduce((sum, key) => {
    const amount = parseToNumber(values[key]?.actual);
    return onlyPositive && !(amount > 0) ? sum : sum + amount;
  }, 0);
  test('D9: summation order differs between Object.keys and sorted keys (unpaid total and pending total)', () => {
    const d9 = DATASETS.D9;
    const sorted = sortExpenseKeys(d9);
    expect(sorted).not.toEqual(Object.keys(d9));
    expect(Object.is(sumOver(Object.keys(d9), d9, false), sumOver(sorted, d9, false))).toBe(false);
    expect(Object.is(sumOver(Object.keys(d9), d9, true), sumOver(sorted, d9, true))).toBe(false);
    // all D9 rows are undated, so pendingTotal is exactly the positive-only sum in sorted order
    const insights = computeDueInsights({ sortedKeys: sorted, values: d9, selectedMonth: '2026-10', daysInSelectedMonth: 31, today: new Date(2026, 9, 20) });
    expect(insights.upcomingCount).toBe(0);
    expect(Object.is(insights.pendingTotal, sumOver(sorted, d9, true))).toBe(true);
    expect(Object.is(computeTotalUnpaid(sorted, d9), sumOver(sorted, d9, false))).toBe(true);
  });
  test('D10: the first Object.keys entry is not the expected nextDueName key', () => {
    const d10 = DATASETS.D10;
    const insights = computeDueInsights({ sortedKeys: sortExpenseKeys(d10), values: d10, selectedMonth: '2026-10', daysInSelectedMonth: 31, today: new Date(2026, 9, 20) });
    expect(insights.nextDueName).toBe('Z');
    expect(d10[Object.keys(d10)[0]].name).not.toBe(insights.nextDueName);
  });
});

describe('parity oracle: legacy (84e6e21) vs expenseTableSummary', () => {
  const NO_FAKE = ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
    'setTimeout', 'clearTimeout'] as const;
  const CLOCKS: [string, Date][] = [
    ['T1 2025-11-15', new Date(2025, 10, 15, 12)],
    ['T2 2026-10-20', new Date(2026, 9, 20, 12)],
    ['T3 2028-02-10', new Date(2028, 1, 10, 12)]
  ];
  const MONTHS: AnyMonth[] = ['2026-10', '2026-01', '2028-02', null, '2026-13'];
  const BANKS = ['กรุงศรี', 'กสิกร'];

  const chainLegacy = (ds: ExpenseValues, month: AnyMonth, today: Date) => {
    const cardKey = legacy.cardCycleMonthsKey(ds, month);
    const sorted = legacy.sortedExpenseKeys(ds);
    const options = legacy.accountOptions(ds, sorted);
    const days = legacy.daysInSelectedMonth(month);
    const insights = legacy.dueInsights(sorted, ds, month, days, today);
    const unpaid = legacy.totalUnpaidValue(sorted, ds);
    const prevKey = getPreviousMonthKey(month);
    const prevUnpaid = legacy.prevMonthUnpaid(getAccountBreakdown(ds, BANKS, { parseAmount: parseToNumber }), prevKey);
    const ctx = Array.from(legacy.rowContextByKey(sorted, ds).entries());
    return { cardKey, sorted, options, days, insights, unpaid, prevUnpaid, ctx };
  };
  const chainNew = (ds: ExpenseValues, month: AnyMonth, today: Date) => {
    const cardKey = getCardCycleMonthsKey(ds, month);
    const sorted = sortExpenseKeys(ds);
    const options = buildAccountOptions(ds, sorted);
    const days = getDaysInSelectedMonth(month);
    const insights = computeDueInsights({ sortedKeys: sorted, values: ds, selectedMonth: month, daysInSelectedMonth: days, today });
    const unpaid = computeTotalUnpaid(sorted, ds);
    const prevKey = getPreviousMonthKey(month);
    const prevUnpaid = computePrevMonthUnpaid(getAccountBreakdown(ds, BANKS, { parseAmount: parseToNumber }), prevKey);
    const ctx = Array.from(buildRowContextMap(sorted, ds).entries());
    return { cardKey, sorted, options, days, insights, unpaid, prevUnpaid, ctx };
  };

  describe.each(CLOCKS)('clock %s', (_name, clock) => {
    beforeEach(() => { jest.useFakeTimers({ now: clock, doNotFake: [...NO_FAKE] }); jest.setSystemTime(clock); });
    afterEach(() => { jest.useRealTimers(); });
    describe.each(MONTHS.map(m => [String(m), m] as [string, AnyMonth]))('month %s', (_label, month) => {
      test.each(Object.keys(DATASETS))('dataset %s: whole chain is identical', name => {
        const today = getStartOfToday();
        const a = chainLegacy(DATASETS[name], month, today);
        const b = chainNew(DATASETS[name], month, today);
        expect(b.cardKey).toEqual(a.cardKey);
        expect(b.sorted).toEqual(a.sorted);
        expect(b.options).toEqual(a.options);
        expect(b.days).toEqual(a.days);
        expect(b.insights).toEqual(a.insights);
        expect(Object.is(b.unpaid, a.unpaid)).toBe(true);
        expect(b.prevUnpaid).toEqual(a.prevUnpaid);
        expect(b.ctx).toEqual(a.ctx);
      });
    });
  });

  describe('month diff', () => {
    const pairs: [number, number | null][] = [
      [150, null], [150, 100], [150, 200], [150, 150], [150, 0], [-40, 0], [0, 0], [99999.99, 100000], [0.1 + 0.2, 0.3]
    ];
    Object.entries(DATASETS).forEach(([name, ds]) => {
      const total = calculateExpenseTotal(ds, 'actual', parseToNumber);
      [null, 0, total, total - 50, total + 50].forEach(prev => pairs.push([total, prev]));
      void name;
    });
    test.each(pairs)('(%p, %p)', (total, prev) => {
      const value = getMonthDiffValue(total, prev);
      const percent = getMonthDiffPercent(total, prev);
      expect(Object.is(value, legacy.monthDiffValue(total, prev))).toBe(true);
      expect(Object.is(percent, legacy.monthDiffPercent(total, prev))).toBe(true);
      expect(getMonthDiffStatus(value)).toBe(legacy.monthDiffStatus(legacy.monthDiffValue(total, prev)));
      expect(formatMonthDiffLabel(value)).toBe(legacy.monthDiffLabel(legacy.monthDiffValue(total, prev)));
      expect(formatMonthDiffPercent(percent)).toBe(legacy.monthDiffPercentText(legacy.monthDiffPercent(total, prev)));
    });
    test('fixed pair (99999.99, 100000) keeps the -0.0% quirk', () => {
      expect(formatMonthDiffPercent(getMonthDiffPercent(99999.99, 100000))).toBe('-0.0%');
    });
  });
});
