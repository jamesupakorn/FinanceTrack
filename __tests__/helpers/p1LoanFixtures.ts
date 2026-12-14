// P-1 shared fixtures (spec AC-P1-1/4/18): stored loan plan documents built with develop's own math, and the
// "pay through" oracle. Every builder returns a new stored-document-shaped object.
import { buildSchedule, reviseEffectiveScheduleTail } from '../../src/shared/utils/creditCardAmortization';
import { resolvePlanStatus } from '../../src/shared/utils/creditCardRevolving';
import {
  applyLoanMonthlyPaymentOverride,
  getLoanPayoffAmount,
  getLoanReplayBalanceBefore,
  recordLoanPayment,
  type LoanScheduleRow
} from '../../src/shared/utils/loanPaymentMath';
import { correctLoanPaymentWithOverride, withReconciledLoanTail } from '../../src/shared/utils/loanPaymentOverride';

export type StoredPlan = Record<string, any>;

export const P1_PAID_AT = '2027-01-05T00:00:00.000Z';
export const P1_LOAN_ID = 'cc_10a010a010a0';
export const P1_PLAN_ID = 'ip_00000000f001';

export const P1_LOAN_CARD = {
  id: P1_LOAN_ID, name: 'บ้านหลังแรก', creditLimit: 0, annualRate: 16, minPaymentPercent: 10,
  statementDay: 'EOM', dueDay: 5, color: '#5d5bff', bankName: '', last4: '', cardType: 'home_loan'
};

export const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function loanInput(totalPrice: number, months: number, annualRate: number) {
  return {
    cardId: P1_LOAN_ID,
    itemName: 'สินเชื่อ',
    totalPrice,
    months,
    startMonth: '2027-01',
    purchaseDate: '2026-12-01',
    interestMode: 'calculated',
    manualFeePerMonth: 0,
    annualRate,
    calcMethod: 'effective'
  };
}

/** A freshly stored loan plan (as POST /plans stores it), optionally with a stored custom installment X. */
export function freshLoanPlan(totalPrice: number, months: number, annualRate: number, x: number | null = null): StoredPlan {
  const input = loanInput(totalPrice, months, annualRate);
  const level = buildSchedule(input);
  let schedule = level.schedule as LoanScheduleRow[];
  let totals = { monthlyPayment: level.monthlyPayment, totalInterest: level.totalInterest, totalPayable: level.totalPayable };
  if (x !== null) {
    const applied = applyLoanMonthlyPaymentOverride({ ...input, schedule }, x);
    if (!applied.ok) throw new Error(applied.reason);
    schedule = applied.value.schedule;
    totals = {
      monthlyPayment: applied.value.monthlyPayment,
      totalInterest: applied.value.totalInterest,
      totalPayable: applied.value.totalPayable
    };
  }
  return {
    id: P1_PLAN_ID,
    ...input,
    ...totals,
    schedule,
    loanPaymentEvents: [],
    status: 'ongoing',
    cancelledAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...(x !== null ? { monthlyPaymentOverride: x } : {})
  };
}

/** Applies a successful loan-math value the way the loan-adjustments route spreads it (status recomputed). */
export function applyValue(plan: StoredPlan, value: Record<string, unknown>): StoredPlan {
  const next = { ...plan, ...value };
  return { ...next, status: resolvePlanStatus(next) };
}

/** Pays the next `count` rows at their stored payment with develop's pay path (no reconcile). */
export function payRows(plan: StoredPlan, count: number): StoredPlan {
  let current = plan;
  for (let i = 0; i < count; i += 1) {
    const row = (current.schedule as LoanScheduleRow[]).find(item => item.paid !== true);
    if (!row) throw new Error('no unpaid row');
    const result = recordLoanPayment(current, row.no, row.payment, `lpe_${row.no}`, P1_PAID_AT);
    if (!result.ok) throw new Error(`pay ${row.no}: ${result.reason}`);
    current = applyValue(current, result.value);
  }
  return current;
}

export function correctRow(plan: StoredPlan, no: number, delta: number, x: number | null = null): StoredPlan {
  const result = correctLoanPaymentWithOverride(plan, no, delta, `lpc_${no}`, '2027-08-01T00:00:00.000Z', `lpe_legacy_${no}`, x);
  if (!result.ok) throw new Error(`correct ${no}: ${result.reason}`);
  return applyValue(plan, result.value);
}

/** develop's rate revision math (no openingBalance), stored the way rate-revisions.ts stores it. */
export function legacyRevise(plan: StoredPlan, k: number, newRate: number): StoredPlan {
  const rows = plan.schedule as LoanScheduleRow[];
  const level = reviseEffectiveScheduleTail({ totalPrice: plan.totalPrice, schedule: rows }, { fromInstallmentNo: k, annualRate: newRate });
  if (!level.ok) throw new Error(`revise: ${level.reason}`);
  const revisions = Array.isArray(plan.rateRevisions) ? plan.rateRevisions : [];
  return {
    ...plan,
    annualRate: newRate,
    schedule: level.schedule,
    monthlyPayment: level.monthlyPayment,
    totalInterest: level.totalInterest,
    totalPayable: level.totalPayable,
    rateRevisions: [...revisions, {
      id: `rr_${revisions.length + 1}`,
      effectiveMonth: rows[k - 1].dueMonth,
      fromInstallmentNo: k,
      previousRate: plan.annualRate,
      newRate,
      revisedAt: '2027-09-01T00:00:00.000Z'
    }]
  };
}

export function firstUnpaidNo(plan: StoredPlan): number {
  return (plan.schedule as LoanScheduleRow[]).findIndex(row => row.paid !== true) + 1;
}

export function unpaidPrincipal(plan: StoredPlan, fromNo = firstUnpaidNo(plan)): number {
  return round2((plan.schedule as LoanScheduleRow[]).slice(fromNo - 1).reduce((sum, row) => sum + row.principal, 0));
}

/** What develop's planCardTotalPaid(..., paid=false) did to a loan row (O-3): flags flipped, split and events kept. */
export function damageRow(plan: StoredPlan, no: number): StoredPlan {
  const schedule = (plan.schedule as LoanScheduleRow[]).map(row => (
    row.no === no ? { ...row, paid: false, paidAt: null, paidSource: null } : row
  ));
  const next = { ...plan, schedule, updatedAt: '2027-10-01T00:00:00.000Z' };
  return { ...next, status: resolvePlanStatus(next) };
}

/** AC-P1-1 measured cases: pay `paid`, correct row `corrNo` by `delta`, then revise at k = f. `x` is below the level installment. */
export const P1_CASES = [
  { name: '(a) 120,000/12m/6%, paid 6, #2 -1000, 9%', price: 120000, months: 12, rate: 6, paid: 6, corrNo: 2, delta: -1000, newRate: 9, x: 10000 },
  { name: '(b) 994,000/360m/2.5%, paid 24, #2 -500, 3.5%', price: 994000, months: 360, rate: 2.5, paid: 24, corrNo: 2, delta: -500, newRate: 3.5, x: 3900 },
  { name: '(c) 994,000/360m/2.5%, paid 120, #10 -2000, 3.5%', price: 994000, months: 360, rate: 2.5, paid: 120, corrNo: 10, delta: -2000, newRate: 3.5, x: 3900 },
  { name: '(d) 994,000/360m/6%, paid 120, #10 +5000, 7%', price: 994000, months: 360, rate: 6, paid: 120, corrNo: 10, delta: 5000, newRate: 7, x: 5900 },
  { name: '(e) 120,000/12m/6%, paid 6, #2 +1000, 9%', price: 120000, months: 12, rate: 6, paid: 6, corrNo: 2, delta: 1000, newRate: 9, x: 10000 }
] as const;

export type P1Case = (typeof P1_CASES)[number];

/** Plan right after the correction (before any revision). */
export function correctedPlan(c: P1Case, x: number | null = null): StoredPlan {
  return correctRow(payRows(freshLoanPlan(c.price, c.months, c.rate, x), c.paid), c.corrNo, c.delta, x);
}

/** The legacy mispriced plan: develop's revision at k = f right after the correction (no X). */
export function legacyMispricedPlan(c: P1Case): StoredPlan {
  const corrected = correctedPlan(c);
  return legacyRevise(corrected, firstUnpaidNo(corrected), c.newRate);
}

/**
 * Spec oracle "pay through": repeatedly take the working plan and pay its next unpaid row at its scheduled amount.
 * Returns the final plan; throws on any rejected payment or if a safety-net row appears.
 */
export function payThrough(plan: StoredPlan, x: number | null): StoredPlan {
  let current = plan;
  const startLength = (withReconciledLoanTail(plan, x).schedule as LoanScheduleRow[]).length;
  for (let guard = 0; guard < 1000; guard += 1) {
    const working = withReconciledLoanTail(current, x);
    const row = (working.schedule as LoanScheduleRow[]).find(item => item.paid !== true);
    if (!row) break;
    const result = recordLoanPayment(working, row.no, row.payment, `lpe_pt_${row.no}`, P1_PAID_AT);
    if (!result.ok) throw new Error(`pay-through row ${row.no}: ${result.reason}`);
    current = applyValue(current, result.value);
    if ((current.schedule as LoanScheduleRow[]).length > startLength) throw new Error('safety-net row appeared');
  }
  const rows = current.schedule as LoanScheduleRow[];
  if (rows.some(row => row.paid !== true)) throw new Error('pay-through did not finish');
  if (getLoanPayoffAmount(current) !== 0) throw new Error('payoff not 0');
  const after = getLoanReplayBalanceBefore(current, rows.length + 1);
  if (!after.ok || after.balance !== 0) throw new Error(`replayed balance after last row: ${JSON.stringify(after)}`);
  return current;
}
