// spec PP-3 (AC-PP-7..11, AC-PP-26 via the chain, AC-PP-27, H-10 cascade): buildRevolvingCycles daily branch.
import {
  buildRevolvingCycles,
  resolveCardNextDueDate,
  summariseRevolving,
  isValidPaymentAction
} from '../../../src/shared/utils/creditCardUtils';
import { PAYMENT_ACTIONS } from '../../../src/shared/utils/creditCardUtils';

const card = { id: 'cc_a', annualRate: 16, minPaymentPercent: 10, statementDay: 25, dueDay: 10 };
const M = '2027-01';
const NEXT = '2027-02';

const LEGACY_ROW_KEYS = [
  'id', 'cardId', 'month', 'newSpend', 'cashbackAmount', 'carriedBalance', 'totalDue', 'minPaymentDue',
  'paymentAction', 'amountDue', 'paidAmount', 'interest', 'closingBalance', 'creditBalance', 'paidAt',
  'paidSource', 'minimumPreview', 'stored', 'isImplicit'
];

function item(amount: number, purchaseDate: string | undefined, month = M, id = `si_${amount}`) {
  return { id, cardId: 'cc_a', month, amount, ...(purchaseDate ? { purchaseDate } : {}) };
}

function partialCycle(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rc_m',
    cardId: 'cc_a',
    month: M,
    paymentAction: 'partial',
    paymentAmount: 5000,
    paymentDate: '2027-02-05',
    interestMethod: 'daily',
    paidAt: '2027-02-05T03:00:00.000Z',
    paidSource: 'credit_card',
    ...overrides
  };
}

function rowOf(chain: Array<{ month: string }>, month: string) {
  const row = chain.find(cycle => cycle.month === month);
  if (!row) throw new Error(`no row for ${month}`);
  return row as ReturnType<typeof buildRevolvingCycles>[number];
}

describe('PP-1 actions', () => {
  it('PAYMENT_ACTIONS includes partial and isValidPaymentAction accepts it (re-export surface unchanged)', () => {
    expect(PAYMENT_ACTIONS).toEqual(['full', 'minimum', 'partial']);
    expect(isValidPaymentAction('partial')).toBe(true);
    expect(isValidPaymentAction('bogus')).toBe(false);
  });
});

describe('buildRevolvingCycles daily branch (PP-3)', () => {
  it('AC-PP-7 rows without interestMethod keep the monthly output and the exact key set', () => {
    const chain = buildRevolvingCycles(card, [
      { id: 'rc_1', cardId: 'cc_a', month: M, paymentAction: 'minimum' },
      { id: 'rc_2', cardId: 'cc_a', month: NEXT, paymentAction: 'full', cashbackAmount: 100 }
    ], { throughMonth: '2027-03', spendItems: [item(10000, '2027-01-05')] });
    const minimum = rowOf(chain, M);
    expect(Object.keys(minimum)).toEqual(LEGACY_ROW_KEYS);
    expect(minimum).toMatchObject({ totalDue: 10000, minPaymentDue: 1000, paidAmount: 1000, amountDue: 1000, interest: 120, closingBalance: 9120 });
    const full = rowOf(chain, NEXT);
    expect(Object.keys(full)).toEqual(LEGACY_ROW_KEYS);
    expect(full).toMatchObject({ totalDue: 9020, paidAmount: 9020, interest: 0, closingBalance: 0 });
  });

  it('AC-PP-8 daily partial: paidAmount = amountDue = A; PP-2 figures; next cycle carries the closing', () => {
    const chain = buildRevolvingCycles(card, [partialCycle()], { throughMonth: NEXT, spendItems: [item(10000, '2027-01-05')] });
    const row = rowOf(chain, M);
    expect(row).toMatchObject({
      paymentAction: 'partial',
      paidAmount: 5000,
      amountDue: 5000,
      interest: 179.73,
      closingBalance: 5179.73,
      creditBalance: 0,
      paymentAmount: 5000,
      paymentDate: '2027-02-05',
      interestMethod: 'daily',
      dailyInterest: {
        remaining: 5000,
        interest: 179.73,
        days: { carried: 11, remainder: 20 },
        statementDate: '2027-01-25',
        nextStatementDate: '2027-02-25'
      }
    });
    // monthly preview kept for old clients (R-7)
    expect(row.minimumPreview).toEqual({ remaining: 9000, interest: 120, closingBalance: 9120 });
    const next = rowOf(chain, NEXT);
    expect(next.carriedBalance).toBe(5179.73);
    expect(next.minPaymentDue).toBe(517.97);
    expect(Object.keys(next)).toEqual(LEGACY_ROW_KEYS);
  });

  it('AC-PP-8 daily minimum (AC-PP-5 figures)', () => {
    const chain = buildRevolvingCycles(card, [partialCycle({ paymentAction: 'minimum', paymentAmount: 1000 })], {
      throughMonth: M, spendItems: [item(10000, '2027-01-05')]
    });
    expect(rowOf(chain, M)).toMatchObject({ paidAmount: 1000, amountDue: 1000, interest: 214.79, closingBalance: 9214.79 });
  });

  it('AC-PP-9 daily full: interest 0, closing 0; adding an item later raises paidAmount (dynamic, I-1)', () => {
    const stored = [{ id: 'rc_m', cardId: 'cc_a', month: M, paymentAction: 'full', interestMethod: 'daily' }];
    const before = rowOf(buildRevolvingCycles(card, stored, { throughMonth: M, spendItems: [item(10000, '2027-01-05')] }), M);
    expect(before).toMatchObject({ paidAmount: 10000, interest: 0, closingBalance: 0, interestMethod: 'daily' });
    expect(before).not.toHaveProperty('dailyInterest');
    expect(before).not.toHaveProperty('paymentAmount');
    const after = rowOf(buildRevolvingCycles(card, stored, {
      throughMonth: M, spendItems: [item(10000, '2027-01-05'), item(1000, '2027-01-10')]
    }), M);
    expect(after).toMatchObject({ paidAmount: 11000, interest: 0, closingBalance: 0 });
  });

  it('AC-PP-10 edit after partial: A unchanged, T/interest/closing recomputed; cashback making T < 0 -> credit', () => {
    const added = rowOf(buildRevolvingCycles(card, [partialCycle()], {
      throughMonth: M, spendItems: [item(10000, '2027-01-05'), item(1000, '2027-01-10')]
    }), M);
    // 10,000·31 + 1,000·26 + 6,000·20 = 456,000 × 0.16 / 365 = 199.89
    expect(added).toMatchObject({ totalDue: 11000, paidAmount: 5000, paymentAmount: 5000, interest: 199.89, closingBalance: 6199.89 });

    const credit = rowOf(buildRevolvingCycles(card, [partialCycle({ cashbackAmount: 12000 })], {
      throughMonth: M, spendItems: [item(10000, '2027-01-05')]
    }), M);
    expect(credit).toMatchObject({ totalDue: -2000, paidAmount: 5000, interest: 0, closingBalance: -7000, creditBalance: 7000, amountDue: 0 });
  });

  it('AC-PP-27 (OQ-PP-3 / OQ-PP-9) A >= T after edits: interest 0, excess credit, paidAmount = A', () => {
    const over = rowOf(buildRevolvingCycles(card, [partialCycle()], { throughMonth: M, spendItems: [item(4000, '2027-01-05')] }), M);
    expect(over).toMatchObject({ totalDue: 4000, paidAmount: 5000, interest: 0, closingBalance: -1000, creditBalance: 1000, amountDue: 0 });
    const equal = rowOf(buildRevolvingCycles(card, [partialCycle()], { throughMonth: M, spendItems: [item(5000, '2027-01-05')] }), M);
    expect(equal).toMatchObject({ totalDue: 5000, paidAmount: 5000, interest: 0, closingBalance: 0, creditBalance: 0, amountDue: 0 });
    const zero = rowOf(buildRevolvingCycles(card, [partialCycle({ cashbackAmount: 5000 })], { throughMonth: M, spendItems: [item(5000, '2027-01-05')] }), M);
    expect(zero).toMatchObject({ totalDue: 0, interest: 0, closingBalance: -5000, amountDue: 0 });
  });

  it('AC-PP-26 through the chain: a credit month before M feeds the pool oldest-first (131.07)', () => {
    const chain = buildRevolvingCycles(card, [
      { id: 'rc_p', cardId: 'cc_a', month: '2026-12', cashbackAmount: 1000, paymentAction: null },
      partialCycle()
    ], { throughMonth: M, spendItems: [item(6000, '2027-01-05'), item(4000, '2027-01-20')] });
    expect(rowOf(chain, '2026-12').closingBalance).toBe(-1000);
    expect(rowOf(chain, M)).toMatchObject({ carriedBalance: -1000, totalDue: 9000, interest: 131.07, closingBalance: 4131.07 });
  });

  it('H-10 cascade: editing M re-prices a later daily row; its stored A/P stay', () => {
    const stored = [
      partialCycle(),
      partialCycle({ id: 'rc_n', month: NEXT, paymentAmount: 2000, paymentDate: '2027-03-05' })
    ];
    const before = rowOf(buildRevolvingCycles(card, stored, { throughMonth: NEXT, spendItems: [item(10000, '2027-01-05')] }), NEXT);
    const after = rowOf(buildRevolvingCycles(card, stored, {
      throughMonth: NEXT, spendItems: [item(10000, '2027-01-05'), item(1000, '2027-01-10')]
    }), NEXT);
    expect(before.carriedBalance).toBe(5179.73);
    expect(after.carriedBalance).toBe(6199.89);
    expect(after.totalDue).not.toBe(before.totalDue);
    expect(after.interest).not.toBe(before.interest);
    expect(after).toMatchObject({ paymentAmount: 2000, paymentDate: '2027-03-05', paidAmount: 2000 });
  });

  it('AC-PP-11 annualRate change recomputes a daily row; partial month is decided; summary due = 0', () => {
    const spendItems = [item(10000, '2027-01-05')];
    const zeroRate = rowOf(buildRevolvingCycles({ ...card, annualRate: 0 }, [partialCycle()], { throughMonth: M, spendItems }), M);
    expect(zeroRate).toMatchObject({ interest: 0, closingBalance: 5000 });

    const chain = buildRevolvingCycles(card, [partialCycle()], { throughMonth: M, spendItems });
    expect(summariseRevolving(chain, { asOfMonth: M })).toMatchObject({ due: 0, outstanding: 5179.73, paymentAction: 'partial' });
    // an undecided older month before the partial month is no longer a due candidate
    const withOlder = buildRevolvingCycles(card, [
      { id: 'rc_o', cardId: 'cc_a', month: '2026-12', newSpend: 100, paymentAction: null },
      partialCycle()
    ], { throughMonth: M, spendItems });
    expect(resolveCardNextDueDate(card, [], withOlder)).toBeNull();
  });

  it('defensive: a daily partial with missing A/P never throws; interest 0, closing T − A_or_0', () => {
    const row = rowOf(buildRevolvingCycles(card, [partialCycle({ paymentAmount: 'abc', paymentDate: '2027-02-30' })], {
      throughMonth: M, spendItems: [item(10000, '2027-01-05')]
    }), M);
    expect(row).toMatchObject({ paidAmount: 0, interest: 0, closingBalance: 10000, paymentAmount: null, paymentDate: null });
  });

  it('H-8 resolveCardNextDueDate ignores a malformed row with undefined action', () => {
    const rows = [
      { month: '2027-01', paymentAction: undefined, amountDue: 0 },
      { month: '2026-12', paymentAction: null, amountDue: 100 }
    ] as unknown as ReturnType<typeof buildRevolvingCycles>;
    expect(resolveCardNextDueDate(card, [], rows)).not.toBeNull();
  });
});
