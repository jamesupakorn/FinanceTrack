/** @jest-environment node */
// Task B — persisted custom loan installment (BR-CC-044 / ADR-038): read / verified legacy inference /
// resolve, the null-override passthrough identity of every `...WithOverride` composition, and set/clear.
import { buildSchedule, reviseEffectiveScheduleTail } from '../../../src/shared/utils/creditCardAmortization';
import { addMonths } from '../../../src/shared/utils/creditCardBasics';
import {
  applyLoanMonthlyPaymentOverride,
  correctLoanPayment,
  editFutureLoanInstallment,
  getLoanPayoffAmount,
  recordLoanPayment,
  relevelLoanTail,
  type LoanMathPlan
} from '../../../src/shared/utils/loanPaymentMath';
import {
  clearLoanPaymentOverride,
  correctLoanPaymentWithOverride,
  editFutureLoanInstallmentWithOverride,
  getLoanOverrideTermEnd,
  inferLegacyLoanPaymentOverride,
  readPlanMonthlyPaymentOverride,
  resolveLoanPaymentOverride,
  reviseLoanRateWithOverride,
  setLoanPaymentOverride
} from '../../../src/shared/utils/loanPaymentOverride';

// fixtures are plain stored-document shapes, accepted by both PlanLike and LoanMathPlan parameters
type TestPlan = Record<string, any>;
type Row = { no: number; dueMonth: string; payment: number; principal: number; interest: number; paid?: boolean };

const INPUT = {
  cardId: 'cc_loan',
  itemName: 'บ้าน',
  totalPrice: 120000,
  months: 12,
  startMonth: '2027-01',
  purchaseDate: '2026-12-01',
  interestMode: 'calculated',
  manualFeePerMonth: 0,
  annualRate: 6,
  calcMethod: 'effective'
};

function levelPlan(input = INPUT): TestPlan {
  return { ...input, schedule: buildSchedule(input).schedule, loanPaymentEvents: [] };
}

function overriddenPlan(x: number, input = INPUT): TestPlan {
  const result = applyLoanMonthlyPaymentOverride(levelPlan(input), x);
  if (!result.ok) throw new Error(result.reason);
  return { ...levelPlan(input), schedule: result.value.schedule };
}

function pay(plan: TestPlan, count: number) {
  let current = plan;
  for (let no = 1; no <= count; no += 1) {
    const row = (current.schedule as Row[])[no - 1];
    const result = recordLoanPayment(current, no, row.payment, `lpe_${no}`, '2027-01-05T00:00:00.000Z');
    if (!result.ok) throw new Error(result.reason);
    current = { ...current, schedule: result.value.schedule, loanPaymentEvents: result.value.loanPaymentEvents };
  }
  return current;
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

describe('readPlanMonthlyPaymentOverride (E-11)', () => {
  test.each([
    [{ monthlyPaymentOverride: 4120 }, 4120],
    [{ monthlyPaymentOverride: 4120.005 }, round2(4120.005)],
    [{ monthlyPaymentOverride: '4120' }, null],
    [{ monthlyPaymentOverride: null }, null],
    [{ monthlyPaymentOverride: 0 }, null],
    [{ monthlyPaymentOverride: -5 }, null],
    [{ monthlyPaymentOverride: Number.NaN }, null],
    [{ monthlyPaymentOverride: Number.POSITIVE_INFINITY }, null],
    [{}, null],
    [null, null],
    [undefined, null]
  ])('%p -> %p', (plan, expected) => {
    expect(readPlanMonthlyPaymentOverride(plan as { monthlyPaymentOverride?: unknown } | null)).toBe(expected);
  });
});

describe('inferLegacyLoanPaymentOverride / resolveLoanPaymentOverride (B-F)', () => {
  test('a legacy all-unpaid plan created with X is inferred and resolves as inferred', () => {
    const plan = overriddenPlan(9000);
    expect(inferLegacyLoanPaymentOverride(plan, 'home_loan')).toBe(9000);
    expect(resolveLoanPaymentOverride(plan, 'home_loan')).toEqual({ amount: 9000, source: 'inferred' });
  });

  test('an early-closed legacy plan (X above the calculated installment) is inferred', () => {
    expect(inferLegacyLoanPaymentOverride(overriddenPlan(20000), 'home_loan')).toBe(20000);
  });

  test('the stored field wins and is reported as stored', () => {
    const plan = { ...overriddenPlan(9000), monthlyPaymentOverride: 9500 };
    expect(resolveLoanPaymentOverride(plan, 'home_loan')).toEqual({ amount: 9500, source: 'stored' });
  });

  test('a level (calculated) plan has no override', () => {
    expect(resolveLoanPaymentOverride(levelPlan(), 'home_loan')).toBeNull();
  });

  test('E-8: a row-1 one-off future edit is not inferred (full reproduction fails)', () => {
    const edited = editFutureLoanInstallment(levelPlan(), 1, 12000);
    if (!edited.ok) throw new Error(edited.reason);
    const plan = { ...levelPlan(), schedule: edited.value.schedule };
    expect(inferLegacyLoanPaymentOverride(plan, 'home_loan')).toBeNull();
  });

  test('a rounding-cent row 1 on a level plan is not inferred', () => {
    const plan = levelPlan();
    const schedule = (plan.schedule as Row[]).map((row, index) => (index === 0 ? { ...row, payment: round2(row.payment + 0.01) } : row));
    expect(inferLegacyLoanPaymentOverride({ ...plan, schedule }, 'home_loan')).toBeNull();
  });

  test('not inferred with a paid row, rate revisions, payment events, a non-loan card, one row, or a present (corrupt) field', () => {
    const base = overriddenPlan(9000);
    expect(inferLegacyLoanPaymentOverride(pay(base, 1), 'home_loan')).toBeNull();
    expect(inferLegacyLoanPaymentOverride({ ...base, rateRevisions: [{ effectiveMonth: '2027-06', previousRate: 6, newRate: 7 }] }, 'home_loan')).toBeNull();
    expect(inferLegacyLoanPaymentOverride({ ...base, loanPaymentEvents: [{ id: 'x' }] }, 'home_loan')).toBeNull();
    expect(inferLegacyLoanPaymentOverride(base, 'credit_card')).toBeNull();
    expect(inferLegacyLoanPaymentOverride({ ...base, schedule: (base.schedule as Row[]).slice(0, 1) }, 'home_loan')).toBeNull();
    expect(inferLegacyLoanPaymentOverride({ ...base, monthlyPaymentOverride: '9000' } as TestPlan, 'home_loan')).toBeNull();
    expect(resolveLoanPaymentOverride({ ...base, monthlyPaymentOverride: null } as TestPlan, 'home_loan')).toBeNull();
    // empty history arrays are the same as absent
    expect(inferLegacyLoanPaymentOverride({ ...base, rateRevisions: [], loanPaymentEvents: [] }, 'home_loan')).toBe(9000);
  });

  test('an invalid stored input (validation fails) is not inferred', () => {
    expect(inferLegacyLoanPaymentOverride({ ...overriddenPlan(9000), itemName: '' }, 'home_loan')).toBeNull();
  });
});

describe('getLoanOverrideTermEnd', () => {
  test('= max(schedule.length, months)', () => {
    expect(getLoanOverrideTermEnd(levelPlan())).toBe(12);
    expect(getLoanOverrideTermEnd(overriddenPlan(20000))).toBe(12);
    expect(getLoanOverrideTermEnd({ ...levelPlan(), months: 6 })).toBe(12);
  });
});

describe('null override passthrough identity (E-1, AC-B-3)', () => {
  const paid = pay(levelPlan(), 3);

  test('editFutureLoanInstallmentWithOverride(null) === editFutureLoanInstallment', () => {
    expect(editFutureLoanInstallmentWithOverride(paid, 5, 11000, null)).toEqual(editFutureLoanInstallment(paid, 5, 11000));
    expect(editFutureLoanInstallmentWithOverride(paid, 5, 999999, null)).toEqual(editFutureLoanInstallment(paid, 5, 999999));
  });

  test('correctLoanPaymentWithOverride(null) === correctLoanPayment', () => {
    const args = [2, -50, 'lpc_1', '2027-03-01T00:00:00.000Z', 'lpe_legacy'] as const;
    expect(correctLoanPaymentWithOverride(paid, ...args, null)).toEqual(correctLoanPayment(paid, ...args));
    const allPaid = pay(levelPlan(), 12);
    const noTail = [12, -100, 'lpc_2', '2027-03-01T00:00:00.000Z', 'lpe_legacy'] as const;
    expect(correctLoanPaymentWithOverride(allPaid, ...noTail, null)).toEqual(correctLoanPayment(allPaid, ...noTail));
  });

  test('reviseLoanRateWithOverride(null) === reviseEffectiveScheduleTail', () => {
    const rows = paid.schedule as Row[];
    const revision = { fromInstallmentNo: 4, effectiveMonth: rows[3].dueMonth, previousRate: 6, newRate: 9 };
    expect(reviseLoanRateWithOverride({ ...paid, totalPrice: 120000, schedule: rows }, revision, null))
      .toEqual(reviseEffectiveScheduleTail({ totalPrice: 120000, schedule: rows }, { fromInstallmentNo: 4, annualRate: 9 }));
  });
});

describe('...WithOverride compositions', () => {
  const X = 9000;
  const plan = pay({ ...overriddenPlan(X), monthlyPaymentOverride: X }, 2);

  test('B-B: future edit row j = Y, rows after j re-applied at X, changedPayment is Y', () => {
    const result = editFutureLoanInstallmentWithOverride(plan, 3, 7000, X);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const rows = result.value.schedule;
    expect(rows[2].payment).toBe(7000);
    rows.slice(3, -1).forEach(row => expect(row.payment).toBe(X));
    // X is below the calculated installment, so within the existing slots the final row is the true-up (a balloon)
    expect(rows).toHaveLength(12);
    expect(rows[rows.length - 1].payment).toBeGreaterThan(X);
    expect(result.value.changedPayment).toBe(7000);
    expect(round2(rows.reduce((sum, row) => sum + row.principal, 0))).toBe(120000);
  });

  test('B-B: editing the second-to-last row with j+1 = N re-applies nothing beyond the true-up', () => {
    const rows = plan.schedule as Row[];
    const j = rows.length - 1;
    const result = editFutureLoanInstallmentWithOverride(plan, j, rows[j - 1].payment, X);
    const plain = editFutureLoanInstallment(plan, j, rows[j - 1].payment);
    expect(result).toEqual(plain);
  });

  test('B-D: correction re-applies X from the first unpaid row and never adds changedPayment', () => {
    const result = correctLoanPaymentWithOverride(plan, 2, -100, 'lpc_1', '2027-03-01T00:00:00.000Z', 'lpe_legacy', X);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).not.toHaveProperty('changedPayment');
    result.value.schedule.slice(2, -1).forEach(row => expect(row.payment).toBe(X));
  });

  test('B-D no tail: a reopening correction closes where X clears instead of padding to months with tiny rows', () => {
    // early-closed plan (X above the calculated installment): N < months leaves padding room up to months
    const highX = 20000;
    const created: TestPlan = { ...overriddenPlan(highX), monthlyPaymentOverride: highX };
    const n = (created.schedule as Row[]).length;
    expect(n).toBeLessThan(12);
    const allPaid = pay(created, n);
    const plain = correctLoanPayment(allPaid, n - 1, -3000, 'lpc_1', '2027-03-01T00:00:00.000Z', 'lpe_legacy');
    const result = correctLoanPaymentWithOverride(allPaid, n - 1, -3000, 'lpc_1', '2027-03-01T00:00:00.000Z', 'lpe_legacy', highX);
    expect(plain.ok && result.ok).toBe(true);
    if (!plain.ok || !result.ok) return;
    expect(result.value.schedule.length).toBeLessThanOrEqual(Math.max(n, 12));
    const tail = result.value.schedule.filter(row => row.paid !== true);
    expect(tail.length).toBeGreaterThan(0);
    expect(tail[tail.length - 1].payment).toBeLessThanOrEqual(highX);
    // without X the reopened balance is padded to months with level rows (OQ-1 behaviour kept for no-X loans)
    expect(plain.value.schedule).toHaveLength(12);
    expect(result.value.schedule.length).toBeLessThan(plain.value.schedule.length);
    expect(result.value).not.toHaveProperty('changedPayment');
  });

  test('B-D full term, all paid: a reopening correction puts the balance on one row after the term (with X too)', () => {
    const lowX = 9000; // below the calculated installment: schedule runs the full 12-row term
    const created: TestPlan = { ...overriddenPlan(lowX), monthlyPaymentOverride: lowX };
    expect(created.schedule).toHaveLength(12);
    const allPaid = pay(created, 12);
    const plain = correctLoanPayment(allPaid, 12, -500, 'lpc_1', '2027-12-06T00:00:00.000Z', 'lpe_legacy');
    const result = correctLoanPaymentWithOverride(allPaid, 12, -500, 'lpc_1', '2027-12-06T00:00:00.000Z', 'lpe_legacy', lowX);
    expect(plain.ok && result.ok).toBe(true);
    if (!plain.ok || !result.ok) return;
    for (const schedule of [plain.value.schedule, result.value.schedule]) {
      expect(schedule).toHaveLength(13);
      const extra = schedule[12];
      expect(extra).toMatchObject({ no: 13, dueMonth: '2028-01', paid: false, principal: 500, interest: 2.5, payment: 502.5 });
    }
    expect(result.value).not.toHaveProperty('changedPayment');
  });

  test('B-E set: paid rows byte-identical, rows f..last-1 == new X; X == P_f / X > P_f rejected', () => {
    const result = setLoanPaymentOverride(plan, 8000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule.slice(0, 2)).toEqual((plan.schedule as Row[]).slice(0, 2));
    result.value.schedule.slice(2, -1).forEach(row => expect(row.payment).toBe(8000));
    expect(setLoanPaymentOverride(plan, 999999)).toEqual({ ok: false, reason: 'amount_exceeds_payoff' });
    expect(setLoanPaymentOverride(plan, 'abc')).toEqual({ ok: false, reason: 'amount_invalid' });
    expect(setLoanPaymentOverride(plan, 0)).toEqual({ ok: false, reason: 'amount_invalid' });
    const payoffAtF = (() => {
      const releveled = relevelLoanTail(plan, 3, 12);
      if (!releveled.ok) throw new Error(releveled.reason);
      const row = releveled.value.schedule[2];
      return round2(row.principal + releveled.value.schedule.slice(3).reduce((sum, r) => sum + r.principal, 0) + row.interest);
    })();
    expect(setLoanPaymentOverride(plan, payoffAtF)).toEqual({ ok: false, reason: 'payment_closes_before_term' });
  });

  test('B-E set/clear: one unpaid row -> last_installment_must_payoff; none -> no_unpaid_installment (checked before the amount)', () => {
    const lastOnly = pay(levelPlan(), 11);
    expect(setLoanPaymentOverride(lastOnly, 'abc')).toEqual({ ok: false, reason: 'last_installment_must_payoff' });
    expect(clearLoanPaymentOverride(lastOnly)).toEqual({ ok: false, reason: 'last_installment_must_payoff' });
    const done = pay(levelPlan(), 12);
    expect(setLoanPaymentOverride(done, 1000)).toEqual({ ok: false, reason: 'no_unpaid_installment' });
    expect(clearLoanPaymentOverride(done)).toEqual({ ok: false, reason: 'no_unpaid_installment' });
  });

  test('AC-B-10: 994,000 / 360 / 2.5% / X = 4,120 after 12 payments — clear relevels to 360 rows, set stays <= 360', () => {
    const input = { ...INPUT, totalPrice: 994000, months: 360, annualRate: 2.5 };
    const created: TestPlan = { ...overriddenPlan(4120, input), monthlyPaymentOverride: 4120 };
    expect((created.schedule as Row[]).length).toBe(336);
    const paid12 = pay(created, 12);

    const cleared = clearLoanPaymentOverride(paid12);
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) return;
    expect(cleared.value.schedule).toHaveLength(360);
    expect(cleared.value.schedule.slice(0, 12)).toEqual((paid12.schedule as Row[]).slice(0, 12));
    // row 13 = level payment of the replayed balance over 348 slots
    let balance = 994000;
    for (const row of (paid12.schedule as Row[]).slice(0, 12)) {
      balance = round2(balance + round2(balance * 2.5 / 1200) - row.payment);
    }
    const i = 2.5 / 1200;
    const level = balance * i / (1 - Math.pow(1 + i, -348));
    expect(Math.abs(cleared.value.schedule[12].payment - level)).toBeLessThanOrEqual(0.01);
    const tail = cleared.value.schedule.slice(12, -1).map(row => row.payment);
    expect(Math.max(...tail) - Math.min(...tail)).toBeLessThanOrEqual(0.01);
    expect(round2(cleared.value.schedule.reduce((sum, row) => sum + row.principal, 0))).toBe(994000);

    const set = setLoanPaymentOverride(paid12, 4500);
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    expect(set.value.schedule.length).toBeLessThanOrEqual(360);
    set.value.schedule.slice(12, -1).forEach(row => expect(row.payment).toBe(4500));
    // lowering X below the original 4,120 now uses the full contract term instead of a balloon
    const lower = setLoanPaymentOverride(paid12, 4000);
    expect(lower.ok).toBe(true);
    if (lower.ok) {
      expect(lower.value.schedule.length).toBeLessThanOrEqual(360);
      expect(lower.value.schedule[lower.value.schedule.length - 1].payment).toBeLessThanOrEqual(4000 * 1.5);
    }
  });
});

describe('reviseLoanRateWithOverride (B-A)', () => {
  const X = 9000;
  const plan = pay({ ...overriddenPlan(X), monthlyPaymentOverride: X }, 2);
  const rows = plan.schedule as Row[];
  const revise = (newRate: number, k = 3, override: number | null = X) => reviseLoanRateWithOverride(
    { ...plan, totalPrice: 120000, schedule: rows },
    { fromInstallmentNo: k, effectiveMonth: rows[k - 1].dueMonth, previousRate: 6, newRate },
    override
  );

  test('rate down: rows k..last-1 == X, length shrinks or stays', () => {
    const result = revise(3);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.schedule.length).toBeLessThanOrEqual(rows.length);
    result.schedule.slice(2, -1).forEach(row => expect(row.payment).toBe(X));
    expect(result.monthlyPayment).toBe(X);
    expect(result.schedule.slice(0, 2)).toEqual(rows.slice(0, 2));
  });

  test('rate up beyond X capacity: length unchanged, last row is a balloon > X', () => {
    const lowX = 8000;
    const lowPlan = pay({ ...overriddenPlan(lowX), monthlyPaymentOverride: lowX }, 2);
    const lowRows = lowPlan.schedule as Row[];
    const result = reviseLoanRateWithOverride(
      { ...lowPlan, totalPrice: 120000, schedule: lowRows },
      { fromInstallmentNo: 3, effectiveMonth: lowRows[2].dueMonth, previousRate: 6, newRate: 30 },
      lowX
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.schedule).toHaveLength(lowRows.length);
    result.schedule.slice(2, -1).forEach(row => expect(row.payment).toBe(lowX));
    expect(result.schedule[result.schedule.length - 1].payment).toBeGreaterThan(lowX);
  });

  test('X <= interest of row k -> override_below_interest', () => {
    expect(revise(100, 3, 100)).toEqual({ ok: false, reason: 'override_below_interest' });
  });

  test('k = N returns the level result unchanged (no below-interest rejection, AR-2)', () => {
    const n = rows.length;
    const level = reviseEffectiveScheduleTail({ totalPrice: 120000, schedule: rows }, { fromInstallmentNo: n, annualRate: 100 });
    expect(revise(100, n, 1)).toEqual(level);
  });
});

// S-3 (user decision 2026-12-14): a correction on a loan whose every row up to the contract term is paid
// puts the reopened balance on ONE row after the term (row N+1 = balance + one month's interest at the rate in
// force that month); `months` is unchanged. Expectations below are computed by hand (independent replay), not
// through loanPaymentMath. AC-S3-1/2 base case, AC-S3-3 rate revision, AC-S3-4 second reopening, AC-S3-6 scope,
// AC-S3-7 earlier-row correction, AC-S3-8 follow-on actions on the reopened row.
describe('S-3 reopened full-term loan: one row after the term', () => {
  type Revision = { effectiveMonth: string; previousRate: number; newRate: number };
  type Value = { schedule: Row[]; loanPaymentEvents: unknown[] };
  const AT = '2028-01-10T00:00:00.000Z';
  const VARIANTS: Array<[string, number | null]> = [['no X', null], ['X = 9000', 9000]];

  function rateAt(base: number, revisions: Revision[], month: string): number {
    let rate = revisions[0]?.previousRate ?? base;
    for (const revision of revisions) if (revision.effectiveMonth <= month) rate = revision.newRate;
    return rate;
  }

  /** Independent replay of net payments: interest = round2(bal * r), bal = round2(bal + interest - net). */
  function replayBalance(rows: Row[], net: Record<number, number>, base = 6, revisions: Revision[] = []): number {
    let balance = 120000;
    for (const row of rows) {
      const interest = round2(balance * (rateAt(base, revisions, row.dueMonth) / 100 / 12));
      balance = Math.max(0, round2(balance + interest - (net[row.no] ?? row.payment)));
    }
    return balance;
  }

  /** Spec item 2: the single reopened row. */
  function reopenRow(no: number, balance: number, annualRate = 6) {
    const interest = round2(balance * (annualRate / 100 / 12));
    return {
      no, dueMonth: addMonths('2027-01', no - 1), payment: round2(balance + interest), principal: balance, interest,
      paid: false, paidAt: null, paidSource: null
    };
  }

  function payRange(plan: TestPlan, from: number, to: number): TestPlan {
    let current = plan;
    for (let no = from; no <= to; no += 1) {
      const row = (current.schedule as Row[])[no - 1];
      const result = recordLoanPayment(current, no, row.payment, `lpe_${no}`, '2027-01-05T00:00:00.000Z');
      if (!result.ok) throw new Error(`pay ${no}: ${result.reason}`);
      current = { ...current, schedule: result.value.schedule, loanPaymentEvents: result.value.loanPaymentEvents };
    }
    return current;
  }

  /** Fully paid 12-row loan: level (no X) or built and paid with X = 9000 (below the calculated installment). */
  function fullyPaid(x: number | null): TestPlan {
    const created: TestPlan = x === null ? levelPlan() : { ...overriddenPlan(x), monthlyPaymentOverride: x };
    expect(created.schedule).toHaveLength(12);
    return payRange(created, 1, 12);
  }

  function correct(plan: TestPlan, no: number, delta: number, x: number | null, id = 'lpc_1') {
    const result = x === null
      ? correctLoanPayment(plan, no, delta, id, AT, `lpe_legacy_${id}`)
      : correctLoanPaymentWithOverride(plan, no, delta, id, AT, `lpe_legacy_${id}`, x);
    if (!result.ok) throw new Error(`correct ${no}: ${result.reason}`);
    return result.value;
  }

  const merge = (plan: TestPlan, value: Value): TestPlan => ({ ...plan, schedule: value.schedule, loanPaymentEvents: value.loanPaymentEvents });
  const sumPrincipal = (rows: Row[]) => round2(rows.reduce((sum, row) => sum + row.principal, 0));

  test.each(VARIANTS)('AC-S3-1/2/6 (%s): correcting row N down adds row N+1 = balance + interest; Σprincipal == totalPrice', (_label, x) => {
    const plan = fullyPaid(x);
    const before = plan.schedule as Row[];
    const value = correct(plan, 12, -500, x);
    const rows = value.schedule as Row[];
    expect(rows).toHaveLength(13);
    expect(rows.slice(0, 11)).toEqual(before.slice(0, 11));
    expect(rows[11]).toMatchObject({ no: 12, paid: true, payment: round2(before[11].payment - 500) });
    const balance = replayBalance(before, { 12: round2(before[11].payment - 500) });
    expect(balance).toBe(500);
    expect(rows[12]).toEqual(reopenRow(13, balance));
    expect(value.payoffAmount).toBe(rows[12].payment);
    expect(getLoanPayoffAmount(merge(plan, value))).toBe(rows[12].payment);
    expect(value).not.toHaveProperty('months');
    expect(value).not.toHaveProperty('changedPayment');
    expect(sumPrincipal(rows)).toBe(120000); // AC-S3-6: j = N
  });

  test.each(VARIANTS)('AC-S3-3 (%s): a revision effective exactly at row N+1\'s month prices row N+1 at the revised rate', (_label, x) => {
    const paid = fullyPaid(x);
    const revisions = [{ effectiveMonth: '2028-01', previousRate: 6, newRate: 12 }];
    const plan: TestPlan = { ...paid, annualRate: 12, rateRevisions: revisions };
    const before = plan.schedule as Row[];
    const rows = correct(plan, 12, -500, x).schedule as Row[];
    expect(rows).toHaveLength(13);
    const balance = replayBalance(before, { 12: round2(before[11].payment - 500) }, 6, revisions);
    expect(rows[12]).toEqual(reopenRow(13, balance, 12));
    expect(rows[12].interest).toBe(5); // 500 * 12% / 12, not the original 6% (2.50)
  });

  test('AC-S3-3: a mid-term revision (row 7 -> 9%) still in force at row N+1 prices it at 9%', () => {
    const head = payRange(levelPlan(), 1, 6);
    const level = reviseEffectiveScheduleTail({ totalPrice: 120000, schedule: head.schedule as Row[] }, { fromInstallmentNo: 7, annualRate: 9 });
    if (!level.ok) throw new Error(level.reason);
    const revisions = [{ effectiveMonth: '2027-07', previousRate: 6, newRate: 9 }];
    const plan = payRange({ ...head, annualRate: 9, rateRevisions: revisions, schedule: level.schedule }, 7, 12);
    const before = plan.schedule as Row[];
    const rows = correct(plan, 12, -500, null).schedule as Row[];
    expect(rows).toHaveLength(13);
    const balance = replayBalance(before, { 12: round2(before[11].payment - 500) }, 6, revisions);
    expect(rows[12]).toEqual(reopenRow(13, balance, 9));
    expect(rows[12].interest).toBe(round2(balance * 0.0075));
  });

  test.each(VARIANTS)('AC-S3-4 (%s): paying row N+1 completes the loan; a second reopening adds row N+2', (_label, x) => {
    const reopened = merge(fullyPaid(x), correct(fullyPaid(x), 12, -500, x));
    const payoff = getLoanPayoffAmount(reopened);
    const paid = recordLoanPayment(reopened, 13, payoff, 'lpe_13', AT);
    if (!paid.ok) throw new Error(paid.reason);
    const completed = merge(reopened, paid.value);
    expect(completed.schedule).toHaveLength(13);
    expect((completed.schedule as Row[]).every(row => row.paid === true)).toBe(true);

    const before = completed.schedule as Row[];
    const value = correct(completed, 13, -100, x, 'lpc_2');
    const rows = value.schedule as Row[];
    expect(rows).toHaveLength(14);
    expect(rows.slice(0, 12)).toEqual(before.slice(0, 12));
    const balance = replayBalance(before, { 13: round2(before[12].payment - 100) });
    expect(rows[13]).toEqual(reopenRow(14, balance));
    expect(value.payoffAmount).toBe(rows[13].payment);
    expect(value).not.toHaveProperty('changedPayment');
    expect(sumPrincipal(rows)).toBe(120000); // AC-S3-6: j = N (the last paid row)
  });

  test.each(VARIANTS)('AC-S3-7 (%s): an earlier-row correction keeps rows j+1..N historical; row N+1 = independent replay', (_label, x) => {
    const plan = fullyPaid(x);
    const before = plan.schedule as Row[];
    const value = correct(plan, 6, -1000, x);
    const rows = value.schedule as Row[];
    expect(rows).toHaveLength(13);
    expect(rows.slice(0, 5)).toEqual(before.slice(0, 5));
    expect(rows[5]).toMatchObject({ no: 6, paid: true, payment: round2(before[5].payment - 1000) });
    expect(rows.slice(6, 12)).toEqual(before.slice(6, 12)); // fix1 §(a): later paid splits stay as recorded
    const balance = replayBalance(before, { 6: round2(before[5].payment - 1000) });
    expect(balance).toBeGreaterThan(1000); // the 1000 plus six months of interest on it
    expect(rows[12]).toEqual(reopenRow(13, balance));
    expect(value.payoffAmount).toBe(rows[12].payment);
    // no Σprincipal assertion: with j < N and rate > 0 it differs from totalPrice by design (AC-S3-6 scope)
  });

  describe.each(VARIANTS)('AC-S3-8 follow-on actions on the reopened row N+1 (%s)', (_label, x) => {
    const reopenedPlan = (): TestPlan => {
      const plan = fullyPaid(x);
      return { ...merge(plan, correct(plan, 12, -500, x)), ...(x === null ? {} : { monthlyPaymentOverride: x }) };
    };

    test('(a) recordLoanPayment accepts only the exact payoff and completes the loan', () => {
      const reopened = reopenedPlan();
      const payoff = getLoanPayoffAmount(reopened);
      expect(payoff).toBe(502.5);
      expect(recordLoanPayment(reopened, 13, round2(payoff - 0.01), 'lpe_13', AT)).toEqual({ ok: false, reason: 'amount_below_scheduled' });
      expect(recordLoanPayment(reopened, 13, round2(payoff + 0.01), 'lpe_13', AT)).toEqual({ ok: false, reason: 'amount_exceeds_payoff' });
      const paid = recordLoanPayment(reopened, 13, payoff, 'lpe_13', AT);
      expect(paid.ok).toBe(true);
      if (!paid.ok) return;
      expect(paid.value.schedule).toHaveLength(13);
      expect(paid.value.schedule.every(row => row.paid === true)).toBe(true);
      expect(paid.value.payoffAmount).toBe(0);
      expect(getLoanPayoffAmount(merge(reopened, paid.value))).toBe(0);
    });

    test('(b) a future edit of row N+1 below the payoff is last_installment_must_payoff', () => {
      const reopened = reopenedPlan();
      const payoff = getLoanPayoffAmount(reopened);
      expect(editFutureLoanInstallment(reopened, 13, payoff - 1)).toEqual({ ok: false, reason: 'last_installment_must_payoff' });
      expect(editFutureLoanInstallmentWithOverride(reopened, 13, payoff - 1, x))
        .toEqual({ ok: false, reason: 'last_installment_must_payoff' });
    });

    test('(c) override set / clear on one unpaid row are last_installment_must_payoff', () => {
      const reopened = reopenedPlan();
      expect(setLoanPaymentOverride(reopened, 8000)).toEqual({ ok: false, reason: 'last_installment_must_payoff' });
      expect(clearLoanPaymentOverride(reopened)).toEqual({ ok: false, reason: 'last_installment_must_payoff' });
    });

    test('(d) a further correction of row N with row N+1 unpaid re-amortizes row N+1 only; no growth', () => {
      const reopened = reopenedPlan();
      const before = reopened.schedule as Row[];
      const value = correct(reopened, 12, -100, x, 'lpc_2');
      const rows = value.schedule as Row[];
      expect(rows).toHaveLength(13);
      expect(rows.slice(0, 11)).toEqual(before.slice(0, 11));
      expect(rows[11]).toMatchObject({ no: 12, paid: true, payment: round2(before[11].payment - 100) });
      const balance = replayBalance(before.slice(0, 12), { 12: round2(before[11].payment - 100) });
      expect(balance).toBe(600);
      expect(rows[12]).toEqual(reopenRow(13, balance));
      expect(value).not.toHaveProperty('changedPayment');
    });

    test('(e) a rate revision from k = N+1 is ok and keeps N+1 rows', () => {
      const reopened = reopenedPlan();
      const before = reopened.schedule as Row[];
      const result = reviseLoanRateWithOverride(
        reopened as TestPlan & { totalPrice: number; schedule: Row[] },
        { fromInstallmentNo: 13, effectiveMonth: '2028-01', previousRate: 6, newRate: 9 },
        x
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.schedule).toHaveLength(13);
      expect(result.schedule.slice(0, 12)).toEqual(before.slice(0, 12));
      expect(result.schedule[12]).toMatchObject({ no: 13, dueMonth: '2028-01', principal: 500, interest: 3.75, payment: 503.75 });
    });
  });
});
