/** @jest-environment node */
// Loan monthly-payment override above the calculated installment closes the loan early
// (spec.md §1/§2/§3/§6, BR-CC-044 / ADR-038 amendment). Math-level coverage of the early-close
// branch of applyLoanMonthlyPaymentOverride plus downstream loan actions on a shortened schedule.
import { buildEffectiveSchedule, reviseEffectiveScheduleTail } from '../../../src/shared/utils/creditCardAmortization';
import { addMonths, round2 } from '../../../src/shared/utils/creditCardBasics';
import { resolvePlanStatus } from '../../../src/shared/utils/creditCardRevolving';
import { PLAN_STATUS } from '../../../src/shared/utils/creditCardUtils';
import {
  applyLoanMonthlyPaymentOverride,
  correctLoanPayment,
  editFutureLoanInstallment,
  recordLoanPayment,
  type LoanMathPlan,
  type LoanScheduleRow
} from '../../../src/shared/utils/loanPaymentMath';

function makePlan(totalPrice: number, months: number, annualRate: number): LoanMathPlan {
  const { schedule } = buildEffectiveSchedule({ totalPrice, months, startMonth: '2026-01', annualRate });
  return { totalPrice, months, startMonth: '2026-01', annualRate, schedule, loanPaymentEvents: [] };
}

function closeEarly(plan: LoanMathPlan, x: number): LoanMathPlan {
  const result = applyLoanMonthlyPaymentOverride(plan, x);
  if (!result.ok) throw new Error(result.reason);
  return { ...plan, schedule: result.value.schedule, loanPaymentEvents: result.value.loanPaymentEvents };
}

function expectWellFormedClose(plan: LoanMathPlan, schedule: LoanScheduleRow[], x: number) {
  const k = schedule.length;
  const totalPrice = Number(plan.totalPrice);
  expect(k).toBeGreaterThanOrEqual(2);
  expect(k).toBeLessThan(Number(plan.months));
  expect(schedule.map(row => row.no)).toEqual(Array.from({ length: k }, (_, i) => i + 1));
  expect(schedule.map(row => row.dueMonth)).toEqual(Array.from({ length: k }, (_, i) => addMonths('2026-01', i)));
  schedule.slice(0, k - 1).forEach(row => expect(row.payment).toBe(round2(x)));
  expect(schedule[k - 1].payment).toBeLessThanOrEqual(round2(x));
  schedule.forEach(row => {
    expect(round2(row.principal + row.interest)).toBe(row.payment);
    expect(row).toMatchObject({ paid: false, paidAt: null, paidSource: null });
  });
  const principalBeforeLast = round2(schedule.slice(0, -1).reduce((sum, row) => sum + row.principal, 0));
  expect(schedule[k - 1].principal).toBe(round2(totalPrice - principalBeforeLast));
  expect(round2(schedule.reduce((sum, row) => sum + row.principal, 0))).toBe(round2(totalPrice));
}

describe('applyLoanMonthlyPaymentOverride — early close (AC-EC-1/2/3/4)', () => {
  test('X above calc on 1200/6mo/6%: rows == X until the balance clears, last row pays the payoff', () => {
    const plan = makePlan(1200, 6, 6);
    const result = applyLoanMonthlyPaymentOverride(plan, 400);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { schedule } = result.value;
    expect(schedule).toHaveLength(4);
    expectWellFormedClose(plan, schedule, 400);
    expect(schedule[3]).toMatchObject({ payment: 12.14, principal: 12.08, interest: 0.06 });
    expect(result.value.monthlyPayment).toBe(400);
    expect(result.value.changedPayment).toBe(400);
    expect(result.value.totalPayable).toBe(round2(schedule.reduce((sum, row) => sum + row.payment, 0)));
    expect(result.value.totalInterest).toBe(round2(schedule.reduce((sum, row) => sum + row.interest, 0)));
    expect(result.value.totalPayable).toBe(round2(1200 + result.value.totalInterest));
  });

  test('exact clear at row k >= 2 (P_k == X) is accepted and the last row equals X', () => {
    const plan = makePlan(1200, 6, 0);
    const result = applyLoanMonthlyPaymentOverride(plan, 600);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule.map(row => row.payment)).toEqual([600, 600]);
    expectWellFormedClose(plan, result.value.schedule, 600);
  });

  test('close at k = N-1 (last loop iteration)', () => {
    const plan = makePlan(1200, 6, 0);
    const exact = applyLoanMonthlyPaymentOverride(plan, 240);
    const under = applyLoanMonthlyPaymentOverride(plan, 245);
    if (!exact.ok || !under.ok) throw new Error('expected ok');
    expect(exact.value.schedule.map(row => row.payment)).toEqual([240, 240, 240, 240, 240]);
    expect(under.value.schedule.map(row => row.payment)).toEqual([245, 245, 245, 245, 220]);
    expectWellFormedClose(plan, under.value.schedule, 245);
  });

  test('AC-EC-4: an X that does not clear before row N keeps N rows with the true-up last row', () => {
    const plan = makePlan(1200, 6, 0);
    const result = applyLoanMonthlyPaymentOverride(plan, 230);
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.schedule.map(row => row.payment)).toEqual([230, 230, 230, 230, 230, 50]);
  });

  test('AC-EC-3: row-1 payoff and above stay rejected', () => {
    const plan = makePlan(1200, 6, 6);
    const payoffAtRow1 = round2(1200 * (1 + 0.005));
    expect(applyLoanMonthlyPaymentOverride(plan, payoffAtRow1)).toEqual({ ok: false, reason: 'payment_closes_before_term' });
    expect(applyLoanMonthlyPaymentOverride(plan, payoffAtRow1 + 0.01)).toEqual({ ok: false, reason: 'amount_exceeds_payoff' });
  });

  test('a paid row still fails at row 1 before any early-close interception', () => {
    const plan = makePlan(1200, 6, 6);
    const schedule = (plan.schedule as LoanScheduleRow[]).map(row => row.no === 3 ? { ...row, paid: true } : row);
    expect(applyLoanMonthlyPaymentOverride({ ...plan, schedule }, 400)).toEqual({ ok: false, reason: 'paid_after_target' });
  });

  test('does not mutate its input plan', () => {
    const plan = makePlan(1200, 6, 6);
    const snapshot = JSON.parse(JSON.stringify(plan));
    applyLoanMonthlyPaymentOverride(plan, 400);
    expect(plan).toEqual(snapshot);
  });

  test('repro: home loan 994,000 / 360 mo / 2.5% with X = 4,120 closes early (336 rows)', () => {
    const plan = makePlan(994000, 360, 2.5);
    expect((plan.schedule as LoanScheduleRow[])[0].payment).toBeCloseTo(3927.5, 0);
    const result = applyLoanMonthlyPaymentOverride(plan, 4120);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // closed form: n = -ln(1 - P·r / X) / ln(1 + r) ≈ 335.6 → 336 rows (spec's "~311" was an estimate)
    expect(result.value.schedule).toHaveLength(336);
    expectWellFormedClose(plan, result.value.schedule, 4120);
    expect(result.value.monthlyPayment).toBe(4120);
  });
});

describe('downstream loan actions on an early-closed schedule (AC-EC-8)', () => {
  const base = makePlan(1200, 6, 6);
  const closed = closeEarly(base, 400); // 4 rows: 400, 400, 400, 12.14

  test('recordLoanPayment of rows 1..k at the scheduled amounts completes the loan with k rows', () => {
    let plan: LoanMathPlan = closed;
    const rows = closed.schedule as LoanScheduleRow[];
    rows.forEach((row, index) => {
      const result = recordLoanPayment(plan, row.no, row.payment, `pay-${index + 1}`, '2026-01-05T00:00:00.000Z');
      if (!result.ok) throw new Error(result.reason);
      plan = { ...plan, schedule: result.value.schedule, loanPaymentEvents: result.value.loanPaymentEvents };
    });
    const schedule = plan.schedule as LoanScheduleRow[];
    expect(schedule).toHaveLength(4);
    expect(schedule.every(row => row.paid === true)).toBe(true);
    expect(resolvePlanStatus({ schedule })).toBe(PLAN_STATUS.COMPLETED);
  });

  test('editFutureLoanInstallment on row 2 never re-expands; the tail is re-levelled', () => {
    const result = editFutureLoanInstallment(closed, 2, 300);
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.schedule.length).toBeLessThanOrEqual(4);
    // OQ-2 pin (current behaviour): X (400) is replaced by the level tail payment, not preserved.
    // Task B ("persist & preserve custom installment") will change this.
    const tail = result.value.schedule.slice(2);
    expect(tail.every(row => row.payment !== 400)).toBe(true);
    expect(round2(result.value.schedule.reduce((sum, row) => sum + row.principal, 0))).toBe(1200);
  });

  test('reviseEffectiveScheduleTail from row 2 keeps k rows', () => {
    const result = reviseEffectiveScheduleTail(
      { totalPrice: 1200, schedule: closed.schedule as LoanScheduleRow[] },
      { fromInstallmentNo: 2, annualRate: 12 }
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.schedule).toHaveLength(4);
  });

  test('OQ-1 pin: correcting the last paid row downward with no unpaid tail pads back to `months` slots', () => {
    let plan: LoanMathPlan = closed;
    (closed.schedule as LoanScheduleRow[]).forEach((row, index) => {
      const result = recordLoanPayment(plan, row.no, row.payment, `pay-${index + 1}`, '2026-01-05T00:00:00.000Z');
      if (!result.ok) throw new Error(result.reason);
      plan = { ...plan, schedule: result.value.schedule, loanPaymentEvents: result.value.loanPaymentEvents };
    });
    const corrected = correctLoanPayment(plan, 4, -5, 'corr-1', '2026-05-06T00:00:00.000Z', 'legacy-1');
    if (!corrected.ok) throw new Error(corrected.reason);
    // Current behaviour (user-confirmed keep, OQ-1): re-expands to max(schedule.length, months) = 6.
    // Changing this is a separate task.
    expect(corrected.value.schedule).toHaveLength(6);
    expect(corrected.value.schedule.slice(4).every(row => row.paid !== true)).toBe(true);
  });
});
