import { formatDueDayText, getValidResolvedDueDate, formatRowDueText, rowDueDate, describeDueTiming, DAY_IN_MS, DUE_SOON_THRESHOLD_DAYS } from '../../../../src/shared/utils/frontend/expenseDueText';

describe('expenseDueText', () => {
  test('formatDueDayText: day number, end-of-month, empty', () => {
    expect(formatDueDayText(5)).toBe('วันที่ 5');
    expect(formatDueDayText('EOM')).toBe('วันสิ้นเดือน');
    expect(formatDueDayText(undefined)).toBe('');
    expect(formatDueDayText('')).toBe('');
  });

  test('getValidResolvedDueDate rejects impossible/malformed dates', () => {
    expect(getValidResolvedDueDate('2026-11-10')).toBe('2026-11-10');
    expect(getValidResolvedDueDate('2026-02-30')).toBeNull();
    expect(getValidResolvedDueDate('nope')).toBeNull();
    expect(getValidResolvedDueDate(undefined)).toBeNull();
  });

  test('formatRowDueText: same month uses dueDay text, cross month uses full Thai date, invalid date falls back', () => {
    expect(formatRowDueText({ dueDay: 20, resolvedDueDate: '2026-11-20' }, '2026-11')).toBe('วันที่ 20');
    expect(formatRowDueText({ dueDay: 10, resolvedDueDate: '2026-11-10' }, '2026-10')).toBe('10 พ.ย. 2569');
    expect(formatRowDueText({ dueDay: 'EOM' }, '2026-11')).toBe('วันสิ้นเดือน');
    expect(formatRowDueText({ dueDay: 7, resolvedDueDate: '2026-02-30' }, '2026-03')).toBe('วันที่ 7');
    expect(formatRowDueText({}, '2026-11')).toBe('');
  });
});

// ── moved from ExpenseTable.tsx (expense-table split PR 1): rowDueDate / describeDueTiming ──
const FAKE_DATE_ONLY = {
  doNotFake: [
    'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval',
    'clearInterval', 'setTimeout', 'clearTimeout'
  ]
} as const;

const setNow = (now: Date) => jest.useFakeTimers({ ...FAKE_DATE_ONLY, now } as any);
const ymd = (d: Date | null) => (d ? [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours()] : null);

describe('rowDueDate', () => {
  beforeEach(() => setNow(new Date(2026, 9, 15, 12, 0, 0)));
  afterEach(() => jest.useRealTimers());

  test('valid cross-month resolvedDueDate is local midnight', () => {
    expect(ymd(rowDueDate({ dueDay: 3, resolvedDueDate: '2026-11-10' }, '2026-10'))).toEqual([2026, 11, 10, 0]);
  });

  test('invalid resolvedDueDate falls back to dueDay of the selected month', () => {
    expect(ymd(rowDueDate({ dueDay: 7, resolvedDueDate: '2026-02-30' }, '2026-03'))).toEqual([2026, 3, 7, 0]);
  });

  test('end-of-month resolves to the last day (28 in 2026-02, 29 in 2028-02)', () => {
    expect(ymd(rowDueDate({ dueDay: 'EOM' }, '2026-02'))).toEqual([2026, 2, 28, 0]);
    expect(ymd(rowDueDate({ dueDay: 'EOM' }, '2028-02'))).toEqual([2028, 2, 29, 0]);
  });

  test('dueDay 31 in a 30-day month clamps to the 30th', () => {
    expect(ymd(rowDueDate({ dueDay: 31 }, '2026-09'))).toEqual([2026, 9, 30, 0]);
  });

  test('empty dueDay gives null', () => {
    expect(rowDueDate({ dueDay: '' }, '2026-10')).toBeNull();
  });

  test('null monthKey uses the current month', () => {
    expect(ymd(rowDueDate({ dueDay: 20 }, null))).toEqual([2026, 10, 20, 0]);
  });
});

describe('describeDueTiming', () => {
  afterEach(() => jest.useRealTimers());
  const at = (h = 12, m = 0, s = 0) => setNow(new Date(2026, 9, 15, h, m, s));
  const run = (dueDay: unknown, paid = false, amount = 100) => describeDueTiming({ dueDay }, paid, '2026-10', amount);

  test('constants', () => {
    expect(DAY_IN_MS).toBe(86400000);
    expect(DUE_SOON_THRESHOLD_DAYS).toBe(5);
  });

  test('paid is done even with amount 0', () => {
    at();
    const r = run(20, true, 0);
    expect(r).toMatchObject({ status: 'done', badge: 'ชำระแล้ว', helper: 'ครบกำหนดทุกวันที่ 20', diffDays: null });
    expect(ymd(r.date)).toEqual([2026, 10, 20, 0]);
  });

  test('no amount is none / ยังไม่กรอกยอด', () => {
    at();
    expect(run(20, false, 0)).toMatchObject({ status: 'none', badge: 'ยังไม่กรอกยอด', helper: 'ครบกำหนดทุกวันที่ 20', diffDays: null });
    expect(run(20, false, -5).status).toBe('none');
  });

  test('no resolvable date is none / ยังไม่กำหนด', () => {
    at();
    expect(run('')).toEqual({ status: 'none', badge: 'ยังไม่กำหนด', helper: '', date: null, diffDays: null });
  });

  test('overdue (3 days and singular 1 day)', () => {
    at();
    expect(run(12)).toMatchObject({ status: 'overdue', badge: 'เกินกำหนด 3 วัน', helper: 'ทุกวันที่ 12', diffDays: -3 });
    expect(run(14)).toMatchObject({ status: 'overdue', badge: 'เกินกำหนด 1 วัน', diffDays: -1 });
  });

  test('due today', () => {
    at();
    expect(run(15)).toMatchObject({ status: 'dueToday', badge: 'ครบกำหนดวันนี้', helper: '', diffDays: 0 });
  });

  test('due soon at 1 and 5 days', () => {
    at();
    expect(run(16)).toMatchObject({ status: 'dueSoon', badge: 'อีก 1 วัน', helper: 'ทุกวันที่ 16', diffDays: 1 });
    expect(run(20)).toMatchObject({ status: 'dueSoon', badge: 'อีก 5 วัน', diffDays: 5 });
  });

  test('future at 6 days', () => {
    at();
    expect(run(21)).toMatchObject({ status: 'future', badge: 'ทุกวันที่ 21', helper: 'ครบกำหนด', diffDays: 6 });
  });

  test('helper text for EOM vs numeric vs missing dueDay', () => {
    at();
    expect(run('EOM')).toMatchObject({ status: 'future', badge: 'ทุกวันสิ้นเดือน', helper: 'ครบกำหนด' });
    expect(describeDueTiming({ dueDay: 'EOM' }, true, '2026-10', 0).helper).toBe('ครบกำหนดทุกวันสิ้นเดือน');
    expect(describeDueTiming({ dueDay: undefined, resolvedDueDate: '2026-10-30' }, false, '2026-10', 10))
      .toMatchObject({ status: 'future', badge: 'ครบกำหนด', helper: 'ครบกำหนด' });
  });

  test.each([[0, 0, 1], [23, 59, 59]])('same results with the clock at %i:%i:%i', (h, m, s) => {
    at(h, m, s);
    expect(run(12).badge).toBe('เกินกำหนด 3 วัน');
    expect(run(15).status).toBe('dueToday');
    expect(run(20).badge).toBe('อีก 5 วัน');
    expect(run(21).status).toBe('future');
  });
});
