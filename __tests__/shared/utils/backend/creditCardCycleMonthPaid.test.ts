/** @jest-environment node */
// spec-credit-card-cycle-month-placement CM-5 (mandatory tests 1-6): the ccr_ paid paths target cycle `month` for every
// card (`expected = month`), the client cycleMonth is only a staleness guard, and the in-updater offset re-check is gone.
// The store is mocked so the tests can (a) assert updateUserCreditData call counts and (b) hand the updater a different
// card than the snapshot (config change / deletion between snapshot and write).
import { buildInstallmentRowKey, buildRevolvingRowKey, getPayableCycleMonth } from '../../../../src/shared/utils/creditCardUtils';
import {
  applyCreditCardPaidForKey,
  applyCreditCardPaidFromExpensePayload,
  buildCardMonthDueMap,
  buildCardTotalExpenseRows
} from '../../../../src/shared/utils/backend/creditCardSync';
import { getUserCreditData, updateUserCreditData } from '../../../../src/shared/utils/backend/creditCardStore';
import { getAccountBreakdown } from '../../../../src/shared/utils/commonUtils';

jest.mock('../../../../src/shared/utils/backend/creditCardStore', () => ({
  getUserCreditData: jest.fn(),
  updateUserCreditData: jest.fn()
}));

type Row = { no: number; dueMonth: string; payment: number; paid: boolean; paidAt: string | null; paidSource: string | null };
type Data = { cards: Record<string, unknown>[]; plans: { id: string; cardId: string; schedule: Row[]; [k: string]: unknown }[]; cycles: Record<string, unknown>[]; spendItems: unknown[]; updatedAt: string | null };

const USER = 'u001';
const T1_ID = 'cc_e11f636c2aa0';
const T1_KEY = buildRevolvingRowKey(T1_ID);
const T1 = { id: T1_ID, name: 'Krungsri T1', annualRate: 0, minPaymentPercent: 10, statementDay: 15, dueDay: 4 };

const row = (no: number, dueMonth: string, paid = false): Row => ({
  no, dueMonth, payment: 4129.6, paid, paidAt: paid ? '2026-11-30T00:00:00.000Z' : null, paidSource: paid ? 'expense_table' : null
});

function t1Data(paidNos: number[] = [1], card: Record<string, unknown> = T1): Data {
  return {
    cards: [card],
    plans: [{
      id: 'ip_5389d632ea70', cardId: T1_ID, itemName: 'iPhone', months: 10, status: 'ongoing',
      schedule: ['2026-11', '2026-12', '2027-01'].map((dueMonth, i) => row(i + 1, dueMonth, paidNos.includes(i + 1)))
    }],
    cycles: [],
    spendItems: [],
    updatedAt: null
  };
}

/** Wire the mocked store: the snapshot read returns `snapshot`, the updater receives `stored` (defaults to snapshot). */
function wireStore(snapshot: Data, stored: Data = snapshot) {
  const writes: Data[] = [];
  jest.mocked(getUserCreditData).mockResolvedValue(snapshot as never);
  jest.mocked(updateUserCreditData).mockImplementation(async (_userId, updater) => {
    const next = updater(structuredClone(stored) as never) as unknown as Data;
    writes.push(next);
    return next as never;
  });
  return writes;
}

const paidMonths = (data: Data) => data.plans[0].schedule.filter(r => r.paid).map(r => r.dueMonth);

beforeEach(() => {
  jest.mocked(getUserCreditData).mockReset();
  jest.mocked(updateUserCreditData).mockReset();
});

describe('applyCreditCardPaidForKey (ccr_ PATCH) — CM-5', () => {
  it('fixture sanity: T1 is an offset-1 card (the old payable cycle of 2026-12 is 2026-11)', () => {
    expect(getPayableCycleMonth(T1, '2026-12')).toBe('2026-11');
  });

  it('mandatory 1: offset-1 PATCH {month 2026-12, cycleMonth 2026-12} is ok, writes once and changes only cycle 2026-12', async () => {
    const before = t1Data();
    const writes = wireStore(before);
    const result = await applyCreditCardPaidForKey(USER, T1_KEY, true, '2026-12', undefined, '2026-12');
    expect(result).toEqual({ status: 'ok', paid: true });
    expect(updateUserCreditData).toHaveBeenCalledTimes(1);
    expect(paidMonths(writes[0])).toEqual(['2026-11', '2026-12']);
    expect(writes[0].plans[0].schedule[0]).toEqual(before.plans[0].schedule[0]);
    expect(writes[0].plans[0].schedule[2]).toEqual(before.plans[0].schedule[2]);
    expect(writes[0].plans[0].schedule[1]).toMatchObject({ paid: true, paidSource: 'card_total' });
  });

  it('untick reverses cycle 2026-12 only', async () => {
    const writes = wireStore(t1Data([1, 2, 3]));
    expect(await applyCreditCardPaidForKey(USER, T1_KEY, false, '2026-12', undefined, '2026-12')).toEqual({ status: 'ok', paid: false });
    expect(paidMonths(writes[0])).toEqual(['2026-11', '2027-01']);
  });

  it.each([
    ['2026-12', '2026-11'],
    ['2027-01', '2026-12']
  ])('mandatory 2: stale tab {month %s, cycleMonth %s} → cycle_mismatch and updateUserCreditData is NOT called', async (month, cycleMonth) => {
    wireStore(t1Data());
    expect(await applyCreditCardPaidForKey(USER, T1_KEY, true, month, undefined, cycleMonth)).toEqual({ status: 'cycle_mismatch', paid: true });
    expect(updateUserCreditData).not.toHaveBeenCalled();
  });

  it.each([
    ['offset 1 → 0', T1, { ...T1, statementDay: 2, dueDay: 20 }],
    ['offset 0 → 1', { ...T1, statementDay: 2, dueDay: 20 }, T1]
  ])('mandatory 3: card config change between snapshot and write (%s) still writes cycle `month`, no cycle_mismatch', async (_label, snapshotCard, storedCard) => {
    const writes = wireStore(t1Data([1], snapshotCard), t1Data([1], storedCard));
    const result = await applyCreditCardPaidForKey(USER, T1_KEY, true, '2026-12', undefined, '2026-12');
    expect(result).toEqual({ status: 'ok', paid: true });
    expect(updateUserCreditData).toHaveBeenCalledTimes(1);
    expect(paidMonths(writes[0])).toEqual(['2026-11', '2026-12']);
  });

  it('mandatory 4: card deleted between snapshot and write → not_found and the updater returns the data unchanged', async () => {
    const stored = { ...t1Data(), cards: [] };
    const writes = wireStore(t1Data(), stored);
    expect(await applyCreditCardPaidForKey(USER, T1_KEY, true, '2026-12', undefined, '2026-12')).toEqual({ status: 'not_found', paid: true });
    expect(writes[0]).toEqual(stored);
  });

  it('mandatory 5: an idempotent replay is ok, does not write, and keeps the stored paymentAction', async () => {
    const data = t1Data([1, 2]);
    data.cycles = [{ id: 'rc_1', cardId: T1_ID, month: '2026-12', newSpend: 500, paymentAction: 'minimum', paidAt: 'x', paidSource: 'card_total' }];
    const writes = wireStore(data);
    // identical replay of the tick (no new action): ok, no write
    const result = await applyCreditCardPaidForKey(USER, T1_KEY, true, '2026-12', undefined, '2026-12');
    expect(result.status).toBe('ok');
    expect(writes).toEqual([]);
    expect(updateUserCreditData).not.toHaveBeenCalled();
    expect(data.cycles[0].paymentAction).toBe('minimum');
    // a replay with a different action is refused since PP-4 ("undo first"), still on cycle `month` and still without a write
    const differing = await applyCreditCardPaidForKey(USER, T1_KEY, true, '2026-12', 'full', '2026-12');
    expect(differing.status).toBe('undo_required');
    expect(updateUserCreditData).not.toHaveBeenCalled();
    expect(data.cycles[0].paymentAction).toBe('minimum');
  });

  it('cci_ PATCH keeps month = schedule dueMonth (CM-AC-7)', async () => {
    const writes = wireStore(t1Data());
    expect(await applyCreditCardPaidForKey(USER, buildInstallmentRowKey('ip_5389d632ea70', 2), true, '2026-12')).toEqual({ status: 'ok', paid: true });
    expect(paidMonths(writes[0])).toEqual(['2026-11', '2026-12']);
  });
});

describe('applyCreditCardPaidFromExpensePayload (POST Save All) — CM-5', () => {
  it('{paid:true, cycleMonth:"2026-12"} to 2026-12 pays cycle 2026-12', async () => {
    const writes = wireStore(t1Data());
    await applyCreditCardPaidFromExpensePayload(USER, { [T1_KEY]: { paid: true, cycleMonth: '2026-12' } }, '2026-12');
    expect(paidMonths(writes[0])).toEqual(['2026-11', '2026-12']);
  });

  it.each([
    ['offset-1 T1', T1],
    ['offset-0 card', { ...T1, statementDay: 2, dueDay: 20 }]
  ])('mandatory 6: copy-previous-month shape {paid:false, cycleMonth:M-1} posted to M never unticks the paid cycle M (%s)', async (_label, card) => {
    const before = t1Data([1, 2], card);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const writes = wireStore(before);
      const applied = await applyCreditCardPaidFromExpensePayload(USER, { [T1_KEY]: { paid: false, cycleMonth: '2026-11' } }, '2026-12');
      expect(applied).toBe(0);
      expect(paidMonths(writes[0])).toEqual(['2026-11', '2026-12']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('mismatch cycleMonth, expected 2026-12'));
    } finally {
      warn.mockRestore();
    }
  });
});

// mandatory 7 / CM-AC-4 / CM-3: bank accounts in {id, name} object form so resolveRowAccount maps the card's
// bankAccountId to "กรุงศรี" (otherwise it falls back to bankName / UNASSIGNED_ACCOUNT_LABEL).
describe('bank-account totals (CM-AC-4)', () => {
  const KRUNGSRI_ID = 'bal_98696d99542e8668';
  const accounts = [{ id: KRUNGSRI_ID, name: 'กรุงศรี' }, { id: 'bal_0000000000000ttb', name: 'ttb' }];
  const card = { ...T1, bankAccountId: KRUNGSRI_ID, bankName: '' };
  const plans = (decPaid: boolean) => [
    { id: 'ip_5389d632ea70', cardId: T1_ID, itemName: 'iPhone', months: 10, status: 'ongoing',
      schedule: Array.from({ length: 10 }, (_, i) => ({
        no: i + 1, dueMonth: ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08'][i],
        payment: 4129.6, paid: i === 0 || (decPaid && i === 1)
      })) },
    { id: 'ip_7b1ff1688332', cardId: T1_ID, itemName: 'หมวก/เสื้อ/กระเป๋า', months: 10, status: 'ongoing',
      schedule: Array.from({ length: 10 }, (_, i) => ({
        no: i + 1, dueMonth: ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08', '2027-09'][i],
        payment: 647, paid: decPaid && i === 0
      })) }
  ];
  const tableRows = (month: string, decPaid = false) => ({
    month,
    ...buildCardTotalExpenseRows({ cards: [card], plans: plans(decPaid), cycles: [] }, month, accounts),
    rent: { name: 'ค่าเช่า', actual: 5000, account: 'ttb', paid: false }
  });
  const names = ['กรุงศรี', 'ttb'];

  it('Dec: กรุงศรี total includes T1 4,776.60 (cycle 2026-12), never the remaining plan debt 43,636.40; panel total == items', () => {
    const dec = getAccountBreakdown(tableRows('2026-12'), names);
    expect(dec['กรุงศรี'].total).toBe(4776.6);
    expect(dec['กรุงศรี'].items.map(item => [item.key, item.cycleMonth, item.amount])).toEqual([[T1_KEY, '2026-12', 4776.6]]);
    expect(dec['กรุงศรี'].total).toBe(dec['กรุงศรี'].items.reduce((sum, item) => sum + item.amount, 0));
    expect(JSON.stringify(dec)).not.toContain('43636.4');
    expect(dec.ttb.total).toBe(5000);
  });

  it('ค้างเดือนก่อน (Nov table): T1 Nov row is in paidItems only; after the user-owned tick the Dec row moves to paidItems', () => {
    const nov = getAccountBreakdown(tableRows('2026-11'), names);
    expect(nov['กรุงศรี'].items).toEqual([]);
    expect(nov['กรุงศรี'].paidItems.map(item => [item.key, item.cycleMonth, item.amount])).toEqual([[T1_KEY, '2026-11', 4129.6]]);
    const decTicked = getAccountBreakdown(tableRows('2026-12', true), names);
    expect(decTicked['กรุงศรี'].total).toBe(0);
    expect(decTicked['กรุงศรี'].paidItems.map(item => item.key)).toEqual([T1_KEY]);
  });
});

describe('placement (CM-1 / CM-AC-5 / CM-AC-9)', () => {
  // E1-E12 from the spec's placement table: table month → cycle shown (always = table month) and resolvedDueDate.
  it.each([
    ['E1', 15, 4, '2026-11', '2026-12-04'],
    ['E2', 15, 4, '2026-12', '2027-01-04'],
    ['E3', 15, 4, '2027-01', '2027-02-04'],
    ['E4', 29, 21, '2026-12', '2027-01-21'],
    ['E5', 5, 20, '2026-12', '2026-12-20'],
    ['E6', 'EOM', 10, '2026-11', '2026-12-10'],
    ['E7', 'EOM', 'EOM', '2026-02', '2026-03-31'],
    ['E8', 31, 30, '2026-01', '2026-02-28'],
    ['E9', 10, 'EOM', '2026-02', '2026-02-28'],
    ['E10', 'EOM', 10, '2026-12', '2027-01-10'],
    ['E11', undefined, 10, '2026-11', '2026-12-10'],
    ['E12', 20, 'abc', '2026-10', '2026-10-31']
  ])('%s: statement %s / due %s, table %s shows cycle = table month, due %s', (_id, statementDay, dueDay, month, due) => {
    const card = { id: 'cc_0000000000e1', name: 'E', annualRate: 0, minPaymentPercent: 10, statementDay, dueDay };
    const data = {
      cards: [card],
      plans: [{ id: 'ip_0000000000e1', cardId: card.id, itemName: 'x', months: 1, status: 'ongoing', schedule: [{ no: 1, dueMonth: month, payment: 100, paid: false }] }],
      cycles: []
    };
    const rowOut = buildCardTotalExpenseRows(data, month)[buildRevolvingRowKey(card.id)];
    expect(rowOut).toMatchObject({ cycleMonth: month, resolvedDueDate: due, actual: 100 });
  });

  it('CM-AC-9: buildCardMonthDueMap(data, 2026-12) for T1 equals the 2026-12 table row (4,776.60, cycle 2026-12)', () => {
    const data = {
      cards: [T1],
      plans: [
        { id: 'ip_5389d632ea70', cardId: T1_ID, itemName: 'iPhone', months: 10, status: 'ongoing',
          schedule: [{ no: 1, dueMonth: '2026-11', payment: 4129.6, paid: true }, { no: 2, dueMonth: '2026-12', payment: 4129.6, paid: false }] },
        { id: 'ip_7b1ff1688332', cardId: T1_ID, itemName: 'หมวก/เสื้อ/กระเป๋า', months: 10, status: 'ongoing',
          schedule: [{ no: 1, dueMonth: '2026-12', payment: 647, paid: false }] }
      ],
      cycles: []
    };
    const decRow = buildCardTotalExpenseRows(data, '2026-12')[T1_KEY];
    expect(decRow).toMatchObject({ cycleMonth: '2026-12', actual: 4776.6, paid: false, resolvedDueDate: '2027-01-04' });
    expect(buildCardMonthDueMap(data, '2026-12')[T1_ID]).toEqual({
      dueMonth: '2026-12',
      installmentDueThisMonth: 4776.6,
      revolvingDueThisMonth: 0,
      totalDueThisMonth: decRow.actual,
      installmentCount: 2,
      installmentPaidCount: 0
    });
  });
});
