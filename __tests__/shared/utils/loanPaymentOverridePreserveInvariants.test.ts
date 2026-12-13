/** @jest-environment node */
// Task B oracle suite — the persisted custom installment X re-applied by later loan actions
// (spec Task B B-A..B-E, AC-B-4..B-7, AC-B-9/10, AC-B-12).
//
// The independent reference is a hand loop that shares no code with loanPaymentMath:
//   interest = round2(b · r(month)); a row pays X unless b + i <= X (then it pays b + i and the schedule
//   closes) or it is the last slot (then it trues up to b + i). `user_set` rejects X >= payoff at the
//   first re-applied row; `preserve` closes there instead (D-1).
// Grid: price × months {2, 6, 12, 60, 360} × rate {0, 2.5, 6, 15.99} × X factor {0.6, 0.9, 1.0, 1.1, 1.7}
// × paid prefix {0, 1, 3}.
// round2 is the shared money-rounding primitive (half-up with an epsilon); the oracle must round the same way
import { addMonths, round2 } from '../../../src/shared/utils/creditCardBasics';
import { buildSchedule, reviseEffectiveScheduleTail } from '../../../src/shared/utils/creditCardAmortization';
import {
  applyLoanMonthlyPaymentOverride,
  correctLoanPayment,
  editFutureLoanInstallment,
  recordLoanPayment,
  type LoanMathPlan,
  type LoanScheduleRow
} from '../../../src/shared/utils/loanPaymentMath';
import {
  clearLoanPaymentOverride,
  correctLoanPaymentWithOverride,
  editFutureLoanInstallmentWithOverride,
  reviseLoanRateWithOverride,
  setLoanPaymentOverride
} from '../../../src/shared/utils/loanPaymentOverride';

const PRICES = [120000, 994000];
const MONTHS = [2, 6, 12, 60, 360];
const RATES = [0, 2.5, 6, 15.99];
const FACTORS = [0.6, 0.9, 1.0, 1.1, 1.7];
const PAID = [0, 1, 3];
const START = '2027-01';
const NOW = '2027-01-05T00:00:00.000Z';

type Plan = Omit<LoanMathPlan, 'schedule'> & { totalPrice: number; months: number; startMonth: string; annualRate: number; schedule: LoanScheduleRow[] };
type Revision = { effectiveMonth: string; previousRate: number; newRate: number };
type OracleRow = { no: number; dueMonth: string; payment: number; principal: number; interest: number };

function annualRateAt(baseRate: number, revisions: Revision[], dueMonth: string): number {
  let rate = revisions[0]?.previousRate ?? baseRate;
  for (const revision of revisions) if (revision.effectiveMonth <= dueMonth) rate = revision.newRate;
  return rate;
}

/** Balance before row `fromNo`, replaying the stored payments of rows 1..fromNo-1. */
function balanceBefore(totalPrice: number, rows: readonly OracleRow[], fromNo: number, baseRate: number, revisions: Revision[]): number {
  let balance = totalPrice;
  for (const row of rows.slice(0, fromNo - 1)) {
    const interest = round2(balance * annualRateAt(baseRate, revisions, row.dueMonth) / 1200);
    balance = Math.max(0, round2(balance + interest - row.payment));
  }
  return balance;
}

/** The hand loop. Returns the rows fromNo..end, or the row-1 rejection for user_set. */
function oracle(
  opts: { totalPrice: number; startMonth: string; baseRate: number; revisions: Revision[]; prefix: readonly OracleRow[] },
  fromNo: number,
  lastSlot: number,
  x: number,
  mode: 'user_set' | 'preserve'
): OracleRow[] | 'amount_exceeds_payoff' | 'payment_closes_before_term' {
  let balance = balanceBefore(opts.totalPrice, opts.prefix, fromNo, opts.baseRate, opts.revisions);
  const out: OracleRow[] = [];
  for (let no = fromNo; no <= lastSlot; no += 1) {
    const dueMonth = addMonths(opts.startMonth, no - 1);
    const interest = round2(balance * annualRateAt(opts.baseRate, opts.revisions, dueMonth) / 1200);
    const payoff = round2(balance + interest);
    if (no === lastSlot || x >= payoff) {
      if (no < lastSlot && mode === 'user_set' && no === fromNo) {
        return x > payoff ? 'amount_exceeds_payoff' : 'payment_closes_before_term';
      }
      out.push({ no, dueMonth, payment: payoff, principal: balance, interest });
      break;
    }
    out.push({ no, dueMonth, payment: x, principal: round2(x - interest), interest });
    balance = Math.max(0, round2(payoff - x));
  }
  return out;
}

const pick = (row: OracleRow | LoanScheduleRow) => [row.no, row.dueMonth, row.payment, row.principal, row.interest];

/** AC-B-12 invariants. `sigmaPrincipal` overrides the Σprincipal == totalPrice check (AR-10). */
function expectInvariants(
  rows: readonly LoanScheduleRow[],
  before: readonly LoanScheduleRow[],
  plan: Plan,
  opts: { sigmaPrincipal?: number; changedPaidNo?: number; maxLength?: number } = {}
) {
  rows.forEach((row, index) => {
    expect(row.no).toBe(index + 1);
    expect(row.dueMonth).toBe(addMonths(plan.startMonth, index));
    expect(row.payment).toBe(round2(row.principal + row.interest));
  });
  expect(rows.length).toBeLessThanOrEqual(opts.maxLength ?? Math.max(before.length, plan.months));
  const sigma = round2(rows.reduce((sum, row) => sum + row.principal, 0));
  expect(sigma).toBe(opts.sigmaPrincipal ?? plan.totalPrice);
  before.forEach((row, index) => {
    if (row.paid === true && row.no !== opts.changedPaidNo) expect(rows[index]).toEqual(row);
  });
}

function payRows(plan: Plan, count: number): Plan {
  let current = plan;
  for (let no = 1; no <= count; no += 1) {
    const result = recordLoanPayment(current, no, current.schedule[no - 1].payment, `lpe_${no}`, NOW);
    if (!result.ok) throw new Error(`pay ${no}: ${result.reason}`);
    current = { ...current, schedule: result.value.schedule, loanPaymentEvents: result.value.loanPaymentEvents };
  }
  return current;
}

function makeOverriddenPlan(totalPrice: number, months: number, annualRate: number, factor: number): { plan: Plan; x: number } | null {
  const input = { totalPrice, months, startMonth: START, interestMode: 'calculated', calcMethod: 'effective', annualRate };
  const level = buildSchedule(input);
  const x = round2(level.monthlyPayment * factor);
  const created = applyLoanMonthlyPaymentOverride({ ...input, schedule: level.schedule }, x);
  if (!created.ok) return null;
  return {
    x,
    plan: { ...input, schedule: created.value.schedule, loanPaymentEvents: [], monthlyPaymentOverride: x } as Plan
  };
}

// A 360-row case costs ~5 s (each preserve re-apply is the same O(rows²) loop as plan creation, E-14), so the
// 360-month slice runs a fixed sample that still covers every rate, every X factor and every paid prefix;
// months 2/6/12/60 run the full price × rate × factor × paid grid.
const SAMPLE_360: Array<[number, number, number]> = [
  [0, 1.1, 3], [2.5, 0.6, 3], [2.5, 1.7, 1], [6, 1.0, 0], [6, 0.9, 1], [15.99, 0.6, 0], [15.99, 1.7, 3]
];
const cases: Array<[number, number, number, number, number]> = [];
for (const price of PRICES) for (const months of MONTHS) for (const rate of RATES) for (const factor of FACTORS) for (const paid of PAID) {
  if (paid >= months) continue;
  if (months === 360 && (price !== 994000 || !SAMPLE_360.some(([r, x, p]) => r === rate && x === factor && p === paid))) continue;
  cases.push([price, months, rate, factor, paid]);
}

jest.setTimeout(60000);

describe.each(MONTHS)('preserve re-apply oracle — months %i', (monthsUnderTest) => {
  const grid = cases.filter(([, months]) => months === monthsUnderTest);

  test.each(grid)('price %d · months %d · rate %d · X factor %d · paid %d', (price, months, rate, factor, paidCount) => {
    const made = makeOverriddenPlan(price, months, rate, factor);
    if (!made) throw new Error('fixture: X rejected at creation');
    const { x } = made;
    const plan = payRows(made.plan, Math.min(paidCount, made.plan.schedule.length - 1));
    const rows = plan.schedule;
    const n = rows.length;
    const f = rows.findIndex(row => row.paid !== true) + 1;
    const base = { totalPrice: price, startMonth: START, baseRate: rate, revisions: [] as Revision[] };

    // --- B-B future edit at j = f -----------------------------------------------------------------
    if (f < n) {
      const y = round2(Math.min(rows[f - 1].payment, x) * 0.95);
      const plain = editFutureLoanInstallment(plan, f, y);
      const result = editFutureLoanInstallmentWithOverride(plan, f, y, x);
      expect(result.ok).toBe(plain.ok);
      if (plain.ok && result.ok) {
        const out = result.value.schedule;
        expect(out.slice(0, f)).toEqual(plain.value.schedule.slice(0, f));
        expect(out[f - 1].payment).toBe(y);
        expect(result.value.changedPayment).toBe(y);
        const expected = oracle({ ...base, prefix: out }, f + 1, n, x, 'preserve');
        if (typeof expected === 'string') throw new Error(expected);
        expect(out.slice(f).map(pick)).toEqual(expected.map(pick));
        expectInvariants(out, rows, plan);
      }
    }

    // --- B-D correction with an unpaid tail ---------------------------------------------------------
    if (paidCount > 0 && f <= n) {
      const target = f - 1;
      for (const delta of [-round2(Math.min(50, rows[target - 1].payment / 10)), round2(rows[target - 1].payment / 100)]) {
        const plain = correctLoanPayment(plan, target, delta, 'lpc_1', NOW, 'lpe_legacy');
        const result = correctLoanPaymentWithOverride(plan, target, delta, 'lpc_1', NOW, 'lpe_legacy', x);
        expect(result.ok).toBe(plain.ok);
        if (!plain.ok || !result.ok) {
          expect(result).toEqual(plain);
          continue;
        }
        expect(result.value).not.toHaveProperty('changedPayment');
        const out = result.value.schedule;
        const fAfter = out.findIndex(row => row.paid !== true) + 1;
        if (fAfter === 0) {
          expect(result).toEqual(plain);
          continue;
        }
        expect(out.slice(0, fAfter - 1)).toEqual(plain.value.schedule.slice(0, fAfter - 1));
        const plainLength = plain.value.schedule.length;
        const expected = oracle({ ...base, prefix: out }, fAfter, plainLength, x, 'preserve');
        if (typeof expected === 'string') throw new Error(expected);
        expect(out.slice(fAfter - 1).map(pick)).toEqual(expected.map(pick));
        // AR-10: both tails close the same replayed balance, so Σprincipal equals the no-X result's
        const sigmaPlain = round2(plain.value.schedule.reduce((sum, row) => sum + row.principal, 0));
        expectInvariants(out, rows, plan, { sigmaPrincipal: sigmaPlain, changedPaidNo: target });
      }
    }

    // --- B-A rate revision at k = f: up, down, below-interest, k = N; plus mid-tail f < k < N (S-2) --
    const revisionCases: Array<{ k: number; newRate: number }> = [{ k: f, newRate: round2(rate + 3) }, { k: f, newRate: 60 }, { k: n, newRate: round2(rate + 1) }];
    if (rate >= 2) revisionCases.push({ k: f, newRate: round2(rate - 2) });
    const kMid = Math.floor((f + n) / 2);
    if (kMid > f && kMid < n) {
      revisionCases.push({ k: kMid, newRate: round2(rate + 3) });
      if (rate >= 2) revisionCases.push({ k: kMid, newRate: round2(rate - 2) });
    }
    for (const { k, newRate } of revisionCases) {
      const revision = { fromInstallmentNo: k, effectiveMonth: rows[k - 1].dueMonth, previousRate: rate, newRate };
      const level = reviseEffectiveScheduleTail({ totalPrice: price, schedule: rows }, { fromInstallmentNo: k, annualRate: newRate });
      const result = reviseLoanRateWithOverride(plan, revision, x);
      if (k === n) {
        expect(result).toEqual(level);
        continue;
      }
      const revisions = [{ effectiveMonth: revision.effectiveMonth, previousRate: rate, newRate }];
      const prefix = rows.slice(0, k - 1);
      const balance = balanceBefore(price, prefix, k, rate, revisions);
      const interestK = round2(balance * newRate / 1200);
      if (x < round2(balance + interestK) && x <= interestK) {
        expect(result).toEqual({ ok: false, reason: 'override_below_interest' });
        continue;
      }
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const expected = oracle({ ...base, revisions, prefix }, k, n, x, 'preserve');
      if (typeof expected === 'string') throw new Error(expected);
      expect(result.schedule.slice(k - 1).map(row => pick(row as LoanScheduleRow))).toEqual(expected.map(pick));
      expect(result.schedule.length).toBeLessThanOrEqual(n);
      expect(result.monthlyPayment).toBe(result.schedule[k - 1].payment);
      expectInvariants(result.schedule as LoanScheduleRow[], rows, plan);
    }

    // --- B-E set (two new values) and clear, over the contract term max(N, months) --------------------
    const termEnd = Math.max(n, months);
    const unpaid = rows.filter(row => row.paid !== true).length;
    for (const x2 of [round2(x * 0.9), round2(x * 1.2)]) {
      const result = setLoanPaymentOverride(plan, x2);
      if (unpaid < 2) {
        expect(result).toEqual({ ok: false, reason: 'last_installment_must_payoff' });
        continue;
      }
      const expected = oracle({ ...base, prefix: rows }, f, termEnd, x2, 'user_set');
      if (typeof expected === 'string') {
        expect(result).toEqual({ ok: false, reason: expected });
        continue;
      }
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.value.schedule.slice(f - 1).map(pick)).toEqual(expected.map(pick));
      expectInvariants(result.value.schedule, rows, plan);
    }
    const cleared = clearLoanPaymentOverride(plan);
    if (unpaid < 2) {
      expect(cleared).toEqual({ ok: false, reason: 'last_installment_must_payoff' });
    } else {
      expect(cleared.ok).toBe(true);
      if (cleared.ok) {
        expect(cleared.value.schedule).toHaveLength(termEnd);
        expect(cleared.value).not.toHaveProperty('changedPayment');
        const tail = cleared.value.schedule.slice(f - 1, -1).map(row => row.payment);
        if (tail.length > 1) expect(round2(Math.max(...tail) - Math.min(...tail))).toBeLessThanOrEqual(0.01);
        expectInvariants(cleared.value.schedule, rows, plan);
      }
    }
  });
});

// B-D with no unpaid tail: every row paid, then a correction that reopens the balance (down) or one
// that overpays (up). With X the reopened balance closes where X clears it; the length never exceeds
// max(months, N + 1): one row past a full term (S-3). Without X (null) the result equals correctLoanPayment.
describe('correction with no unpaid tail (B-D, AC-B-6)', () => {
  const grid = PRICES.flatMap(price => [6, 12, 60].flatMap(months => RATES.flatMap(rate => [1.1, 1.7].map(factor => [price, months, rate, factor] as const))));

  test.each(grid)('price %d · months %d · rate %d · X factor %d', (price, months, rate, factor) => {
    const made = makeOverriddenPlan(price, months, rate, factor);
    if (!made) throw new Error('fixture');
    const { x } = made;
    const n = made.plan.schedule.length;
    const plan = payRows(made.plan, n);
    const rows = plan.schedule;
    const target = n - 1;
    for (const delta of [-round2(rows[target - 1].payment * 0.3), round2(rows[target - 1].payment * 0.3)]) {
      const plain = correctLoanPayment(plan, target, delta, 'lpc_1', NOW, 'lpe_legacy');
      expect(correctLoanPaymentWithOverride(plan, target, delta, 'lpc_1', NOW, 'lpe_legacy', null)).toEqual(plain);
      const result = correctLoanPaymentWithOverride(plan, target, delta, 'lpc_1', NOW, 'lpe_legacy', x);
      expect(result.ok).toBe(plain.ok);
      if (!plain.ok || !result.ok) {
        expect(result).toEqual(plain);
        continue;
      }
      const out = result.value.schedule;
      const fAfter = out.findIndex(row => row.paid !== true) + 1;
      if (fAfter === 0) {
        expect(result).toEqual(plain);
        continue;
      }
      // every row is paid, so the reopened balance may run one row past a full term (S-3, 2026-12-14)
      const termEnd = Math.max(months, n + 1);
      expect(out.length).toBeLessThanOrEqual(termEnd);
      const expected = oracle({ totalPrice: price, startMonth: START, baseRate: rate, revisions: [], prefix: out }, fAfter, termEnd, x, 'preserve');
      if (typeof expected === 'string') throw new Error(expected);
      expect(out.slice(fAfter - 1).map(pick)).toEqual(expected.map(pick));
      expect(result.value).not.toHaveProperty('changedPayment');
      const sigmaPlain = round2(plain.value.schedule.reduce((sum, row) => sum + row.principal, 0));
      expectInvariants(out, rows, plan, { sigmaPrincipal: sigmaPlain, changedPaidNo: target, maxLength: termEnd });
    }
  });
});
