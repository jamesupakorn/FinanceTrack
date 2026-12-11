/** @jest-environment node */
// Stage 4 tester supplement — loan-installment-payment-override (BR-CC-044, ADR-038, I-1).
// Closes the AC-LPO-02/03 gap flagged by the implementer: the original tests check one X on one
// 1200/6mo/6% plan, and AC-LPO-02's Σpayment check is tautological (totalPayable *is* Σpayment).
// Here every result is compared against an independently written reference amortisation (row k
// pays round2(X), interest on the running balance, row N pays the remaining balance + interest)
// over a grid of principals, terms, rates and amounts, plus the hand-called FR-7 loop (AC-LPO-03).
// Early close (spec.md §1, AC-EC-1/2): an X that clears the balance at some row 2 <= k <= N-1 ends
// the schedule at row k, which pays the remaining payoff (<= X). Row-1 failures are unchanged.
import { buildEffectiveSchedule } from '../../../src/shared/utils/creditCardAmortization';
import { round2 } from '../../../src/shared/utils/creditCardBasics';
import {
  applyLoanMonthlyPaymentOverride,
  editFutureLoanInstallment,
  type LoanMathPlan,
  type LoanMathResult
} from '../../../src/shared/utils/loanPaymentMath';

function makePlan(totalPrice: number, months: number, annualRate: number): LoanMathPlan {
  const { schedule } = buildEffectiveSchedule({ totalPrice, months, startMonth: '2026-01', annualRate });
  return { totalPrice, months, startMonth: '2026-01', annualRate, schedule, loanPaymentEvents: [] };
}

type Oracle =
  | { ok: true; rows: Array<{ payment: number; principal: number; interest: number }> }
  | { ok: false; reason: 'amount_exceeds_payoff' | 'payment_closes_before_term' };

/** Independent reference: the BR-CC-044 schedule specified directly, not via editFutureLoanInstallment. */
function reference(totalPrice: number, months: number, annualRate: number, x: number): Oracle {
  const rate = annualRate / 100 / 12;
  const amount = round2(x);
  let balance = round2(totalPrice);
  const rows: Array<{ payment: number; principal: number; interest: number }> = [];
  for (let no = 1; no < months; no += 1) {
    const interest = round2(balance * rate);
    const payoff = round2(balance + interest);
    if (amount >= payoff) {
      if (no === 1) {
        return { ok: false, reason: amount > payoff ? 'amount_exceeds_payoff' : 'payment_closes_before_term' };
      }
      // early close: row `no` pays the remaining payoff and the schedule ends here
      rows.push({ payment: payoff, principal: balance, interest });
      return { ok: true, rows };
    }
    const next = round2(payoff - amount);
    rows.push({ payment: amount, principal: round2(amount - interest), interest });
    balance = next;
  }
  const interest = round2(balance * rate);
  rows.push({ payment: round2(balance + interest), principal: balance, interest });
  return { ok: true, rows };
}

function handLoop(plan: LoanMathPlan, x: unknown): LoanMathResult | null {
  const n = (plan.schedule as unknown[]).length;
  let current = plan;
  let last: LoanMathResult | null = null;
  for (let no = 1; no <= n - 1; no += 1) {
    const step = editFutureLoanInstallment(current, no, x);
    if (!step.ok) return step;
    last = step;
    current = { ...current, schedule: step.value.schedule };
  }
  return last;
}

const PRINCIPALS = [1200, 100000, 3000000];
const TERMS = [2, 3, 12, 60];
const RATES = [0, 6, 24];
const FACTORS = [0.3, 0.9, 1, 1.1, 1.7];

describe('applyLoanMonthlyPaymentOverride — invariants over a grid (AC-LPO-01/02/03/04/06)', () => {
  for (const totalPrice of PRINCIPALS) {
    for (const months of TERMS) {
      for (const annualRate of RATES) {
        test(`P=${totalPrice} N=${months} r=${annualRate}%`, () => {
          const plan = makePlan(totalPrice, months, annualRate);
          const calculated = (plan.schedule as Array<{ payment: number }>)[0].payment;
          // include a non-cent amount to exercise round2(X)
          const amounts = [...FACTORS.map(f => round2(calculated * f)), calculated * 0.95 + 0.004];
          for (const x of amounts) {
            const result = applyLoanMonthlyPaymentOverride(plan, x);
            const oracle = reference(totalPrice, months, annualRate, x);

            if (!oracle.ok) {
              expect(result).toEqual({ ok: false, reason: oracle.reason });
              continue;
            }
            expect(result.ok).toBe(true);
            if (!result.ok) continue;
            const { schedule } = result.value;

            const rowCount = oracle.rows.length;
            const closesEarly = rowCount < months;

            // AC-LPO-01 / AC-EC-1
            expect(schedule).toHaveLength(rowCount);
            schedule.slice(0, rowCount - 1).forEach(row => expect(row.payment).toBe(round2(x)));
            expect(schedule.map(row => row.no)).toEqual(Array.from({ length: rowCount }, (_, i) => i + 1));
            if (closesEarly) {
              expect(rowCount).toBeGreaterThanOrEqual(2);
              expect(schedule[rowCount - 1].payment).toBeLessThanOrEqual(round2(x));
            }
            expect(result.value.monthlyPayment).toBe(round2(x));
            schedule.forEach(row => expect(row).toMatchObject({ paid: false, paidAt: null, paidSource: null }));

            // Independent reference row-by-row (payment / principal / interest)
            expect(schedule.map(row => ({ payment: row.payment, principal: row.principal, interest: row.interest })))
              .toEqual(oracle.rows);

            // AC-LPO-02: Σprincipal = totalPrice, Σpayment = totalPayable, Σinterest = totalInterest
            expect(round2(schedule.reduce((s, row) => s + row.principal, 0))).toBe(round2(totalPrice));
            expect(round2(schedule.reduce((s, row) => s + row.payment, 0))).toBe(result.value.totalPayable);
            expect(round2(schedule.reduce((s, row) => s + row.interest, 0))).toBe(result.value.totalInterest);
            expect(result.value.totalPayable).toBe(round2(totalPrice + result.value.totalInterest));
            // AC-LPO-02: row N's principal equals the balance remaining before it
            const balanceBeforeLast = round2(totalPrice - schedule.slice(0, -1).reduce((s, row) => s + row.principal, 0));
            expect(schedule[rowCount - 1].principal).toBe(balanceBeforeLast);
            // every row: payment = principal + interest
            schedule.forEach(row => expect(round2(row.principal + row.interest)).toBe(row.payment));

            // AC-LPO-03: deep-equal against the hand-called FR-7 loop (only when there is no early
            // close — the hand loop has no interception, so it still rejects those amounts)
            const manual = handLoop(plan, x);
            expect(manual).not.toBeNull();
            if (!closesEarly) expect(result).toEqual(manual);
            else expect(manual).toMatchObject({ ok: false });
          }
        });
      }
    }
  }

  test('AC-LPO-03 also holds for rejections: same first failure as the hand loop', () => {
    const plan = makePlan(100000, 12, 6);
    for (const x of [0, -5, 'abc', '', null, 200000, round2(100000 * (1 + 0.005))]) {
      expect(applyLoanMonthlyPaymentOverride(plan, x)).toEqual(handLoop(plan, x));
    }
  });

  test('accepts a comma-formatted string amount the same as its number (form sends parsed number; server may get either)', () => {
    const plan = makePlan(100000, 12, 6);
    expect(applyLoanMonthlyPaymentOverride(plan, '9,000.00')).toEqual(applyLoanMonthlyPaymentOverride(plan, 9000));
  });

  test('AC-EC-1/3: an X that clears the balance at a later (not first) row closes the loan early', () => {
    const totalPrice = 1000;
    const plan = makePlan(totalPrice, 6, 0);
    const payments = (x: number) => {
      const result = applyLoanMonthlyPaymentOverride(plan, x);
      return result.ok ? result.value.schedule.map(row => row.payment) : result;
    };
    // at 0% and X = 500, row 2 payoff is exactly 500 → accepted, last row == X
    expect(payments(500)).toEqual([500, 500]);
    // X = 600 → row 2 payoff is 400 < 600 → row 2 pays 400
    expect(payments(600)).toEqual([600, 400]);
    // row-1 payoff (1000): equality and above stay rejected
    expect(applyLoanMonthlyPaymentOverride(plan, 1000)).toEqual({ ok: false, reason: 'payment_closes_before_term' });
    expect(applyLoanMonthlyPaymentOverride(plan, 1200)).toEqual({ ok: false, reason: 'amount_exceeds_payoff' });
  });

  test('E-LPO-4: negative amortisation — balance grows, row N absorbs it', () => {
    const plan = makePlan(100000, 12, 12); // row-1 interest = 1000
    const result = applyLoanMonthlyPaymentOverride(plan, 500);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const last = result.value.schedule[11];
    expect(last.principal).toBeGreaterThan(100000);
    expect(round2(result.value.schedule.reduce((s, row) => s + row.principal, 0))).toBe(100000);
  });

  test('does not mutate its input plan', () => {
    const plan = makePlan(100000, 12, 6);
    const snapshot = JSON.parse(JSON.stringify(plan));
    applyLoanMonthlyPaymentOverride(plan, 5000);
    expect(plan).toEqual(snapshot);
  });

  test('Q1 cost accepted: a 480-month loan completes in reasonable time', () => {
    const plan = makePlan(3000000, 480, 6);
    const calculated = (plan.schedule as Array<{ payment: number }>)[0].payment;
    const started = Date.now();
    const result = applyLoanMonthlyPaymentOverride(plan, round2(calculated * 0.99));
    expect(result).toMatchObject({ ok: true });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
