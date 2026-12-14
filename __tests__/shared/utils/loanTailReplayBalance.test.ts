/** @jest-environment node */
// P-1 (spec.md R-1..R-12): loan unpaid rows are always priced from the replayed balance. Pure-function level:
// AC-P1-1/2/3/4/5/7/14/15/16/18. Route-level ACs live in __tests__/api/credit-cards/loanTailReplayBalance.test.ts.

// passthrough spy: counts X-inference work (AC-P1-16); behaviour is the real validatePlanInput
jest.setTimeout(120000);

jest.mock('../../../src/shared/utils/creditCardRevolving', () => {
  const actual = jest.requireActual('../../../src/shared/utils/creditCardRevolving');
  return { ...actual, validatePlanInput: jest.fn(actual.validatePlanInput) };
});

import { addMonths } from '../../../src/shared/utils/creditCardBasics';
import { validatePlanInput } from '../../../src/shared/utils/creditCardRevolving';
import { reviseEffectiveScheduleTail } from '../../../src/shared/utils/creditCardAmortization';
import {
  correctLoanPayment,
  getLoanPayoffAmount,
  getLoanReplayBalanceBefore,
  getLoanUnpaidTailDrift,
  recordLoanPayment,
  restoreLoanRowsFromPaymentEvents,
  type LoanScheduleRow
} from '../../../src/shared/utils/loanPaymentMath';
import {
  clearLoanPaymentOverride,
  correctLoanPaymentWithOverride,
  editFutureLoanInstallmentWithOverride,
  projectCreditDataForRead,
  projectLoanPlanForRead,
  readPlanMonthlyPaymentOverride,
  reconcileLoanUnpaidTail,
  resolveLoanPaymentOverride,
  reviseLoanRateWithOverride,
  setLoanPaymentOverride,
  withReconciledLoanTail
} from '../../../src/shared/utils/loanPaymentOverride';
import * as develop from '../../helpers/p1Develop/loanPaymentMath';
import * as developOverride from '../../helpers/p1Develop/loanPaymentOverride';
import {
  P1_CASES,
  P1_PAID_AT,
  applyValue,
  correctRow,
  correctedPlan,
  damageRow,
  firstUnpaidNo,
  freshLoanPlan,
  legacyMispricedPlan,
  legacyRevise,
  payRows,
  payThrough,
  round2,
  unpaidPrincipal,
  type StoredPlan
} from '../../helpers/p1LoanFixtures';

type Row = LoanScheduleRow;
const LOAN = 'home_loan';

function rowsOf(plan: StoredPlan): Row[] {
  return plan.schedule as Row[];
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value as Record<string, unknown>).forEach(deepFreeze);
  }
  return value;
}

/** Stores a revision result the way rate-revisions.ts does. */
function storeRevision(plan: StoredPlan, k: number, newRate: number, x: number | null): StoredPlan {
  const rows = rowsOf(plan);
  const revised = reviseLoanRateWithOverride(
    { ...plan, totalPrice: plan.totalPrice, schedule: rows },
    { fromInstallmentNo: k, effectiveMonth: rows[k - 1].dueMonth, previousRate: plan.annualRate, newRate },
    x
  );
  if (!revised.ok) throw new Error(`revise: ${revised.reason}`);
  const revisions = Array.isArray(plan.rateRevisions) ? plan.rateRevisions : [];
  return {
    ...plan,
    annualRate: newRate,
    schedule: revised.schedule,
    monthlyPayment: revised.monthlyPayment,
    totalInterest: revised.totalInterest,
    totalPayable: revised.totalPayable,
    rateRevisions: [...revisions, {
      id: `rr_${revisions.length + 1}`, effectiveMonth: rows[k - 1].dueMonth, fromInstallmentNo: k,
      previousRate: plan.annualRate, newRate, revisedAt: '2027-09-01T00:00:00.000Z'
    }]
  };
}

describe('R-1 getLoanReplayBalanceBefore / R-2 getLoanUnpaidTailDrift', () => {
  const fresh = freshLoanPlan(120000, 12, 6);

  test('B(1) is totalPrice, B(N+1) is 0 on a fresh plan; out-of-range numbers are installment_not_found', () => {
    expect(getLoanReplayBalanceBefore(fresh, 1)).toEqual({ ok: true, balance: 120000 });
    expect(getLoanReplayBalanceBefore(fresh, 13)).toEqual({ ok: true, balance: 0 });
    expect(getLoanReplayBalanceBefore(fresh, 0)).toEqual({ ok: false, reason: 'installment_not_found' });
    expect(getLoanReplayBalanceBefore(fresh, 14)).toEqual({ ok: false, reason: 'installment_not_found' });
    expect(getLoanReplayBalanceBefore(fresh, 1.5)).toEqual({ ok: false, reason: 'installment_not_found' });
    expect(getLoanReplayBalanceBefore({ ...fresh, months: 0 }, 1)).toEqual({ ok: false, reason: 'invalid_plan' });
  });

  test('drift is exactly 0 on fresh and paid plans, non-zero on the legacy mispriced plan', () => {
    expect(getLoanUnpaidTailDrift(fresh)).toBe(0);
    expect(getLoanUnpaidTailDrift(payRows(fresh, 5))).toBe(0);
    expect(getLoanUnpaidTailDrift(legacyMispricedPlan(P1_CASES[0]))).toBe(-20.14);
    expect(getLoanUnpaidTailDrift(legacyMispricedPlan(P1_CASES[4]))).toBe(20.16);
  });

  test('null for: invalid plan, explicit non-effective loan, no unpaid row, paid row after f', () => {
    expect(getLoanUnpaidTailDrift({ ...fresh, totalPrice: 'x' })).toBeNull();
    expect(getLoanUnpaidTailDrift({ ...fresh, calcMethod: 'flat' })).toBeNull();
    expect(getLoanUnpaidTailDrift({ ...fresh, interestMode: 'manual' })).toBeNull();
    expect(getLoanUnpaidTailDrift(payRows(fresh, 12))).toBeNull();
    const gap = { ...fresh, schedule: rowsOf(fresh).map(row => row.no === 3 ? { ...row, paid: true } : row) };
    expect(getLoanUnpaidTailDrift(gap)).toBeNull();
    // absent fields count as effective
    const { calcMethod: _c, interestMode: _i, ...bare } = fresh;
    void _c; void _i;
    expect(getLoanUnpaidTailDrift(bare)).toBe(0);
  });
});

describe('AC-P1-1 measured cases: rate revision at k = f right after the correction (no X)', () => {
  test.each(P1_CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const corrected = correctedPlan(c);
    const k = firstUnpaidNo(corrected);
    const opening = getLoanReplayBalanceBefore(corrected, k);
    expect(opening.ok).toBe(true);
    if (!opening.ok) return;
    const revised = storeRevision(corrected, k, c.newRate, null);
    expect(rowsOf(revised)).toHaveLength(c.months);
    expect(rowsOf(revised).slice(k - 1)).toHaveLength(c.months - (k - 1));
    expect(unpaidPrincipal(revised, k)).toBe(opening.balance);
    expect(getLoanUnpaidTailDrift(revised)).toBe(0);
    // develop's math on the same plan drifts (that is the bug)
    expect(getLoanUnpaidTailDrift(legacyMispricedPlan(c))).not.toBe(0);
    const done = payThrough(revised, null);
    expect(rowsOf(done)).toHaveLength(c.months);
  });
});

describe('AC-P1-2 the same five cases with a stored X below the level installment', () => {
  test.each(P1_CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const corrected = correctedPlan(c, c.x);
    const k = firstUnpaidNo(corrected);
    const revised = storeRevision(corrected, k, c.newRate, c.x);
    expect(getLoanUnpaidTailDrift(revised)).toBe(0);
    expect(rowsOf(revised)).toHaveLength(c.months);
    rowsOf(revised).slice(k - 1, -1).forEach(row => expect(row.payment).toBe(c.x));
    payThrough(revised, c.x);
  });
});

describe('AC-P1-3 byte-identity sweep against develop (no correction events)', () => {
  type Finding = { inputs: string; step: string; drift: number | null };

  function sweep(months: number, rate: number, initialX: number | null): Finding[] {
    const inputs = `${months}m/${rate}%/X=${initialX}`;
    const findings: Finding[] = [];
    let plan = freshLoanPlan(120000, months, rate, initialX);
    let x = initialX;

    const check = (step: string) => {
      const drift = getLoanUnpaidTailDrift(plan);
      if (drift !== null && drift !== 0) findings.push({ inputs, step, drift });
      expect(withReconciledLoanTail(plan, x)).toBe(plan);
      expect(projectLoanPlanForRead(plan, LOAN)).toBe(plan);
      expect(getLoanPayoffAmount(plan)).toEqual(develop.getLoanPayoffAmount(plan));
    };

    const pay = (step: string, extra: number) => {
      const working = withReconciledLoanTail(plan, x);
      const row = rowsOf(working).find(item => item.paid !== true);
      if (!row) return;
      const amount = round2(row.payment + extra);
      const next = recordLoanPayment(working, row.no, amount, `lpe_${row.no}`, P1_PAID_AT);
      expect(next).toEqual(develop.recordLoanPayment(plan, row.no, amount, `lpe_${row.no}`, P1_PAID_AT));
      if (!next.ok) return;
      // R-7: rows paid before this payment are returned as stored
      rowsOf(plan).filter(item => item.paid === true).forEach(item => expect(next.value.schedule[item.no - 1]).toEqual(item));
      plan = applyValue(plan, next.value);
      check(step);
    };

    const revise = (step: string, offset: number, newRate: number) => {
      const f = firstUnpaidNo(plan);
      const k = f + offset;
      if (f === 0 || k > rowsOf(plan).length) return;
      const rows = rowsOf(plan);
      const revision = { fromInstallmentNo: k, effectiveMonth: rows[k - 1].dueMonth, previousRate: plan.annualRate, newRate };
      const input = { ...plan, totalPrice: plan.totalPrice, schedule: rows };
      const next = reviseLoanRateWithOverride(input, revision, x);
      expect(next).toEqual(developOverride.reviseLoanRateWithOverride(input, revision, x));
      if (!next.ok) return;
      plan = storeRevision(plan, k, newRate, x);
      check(step);
    };

    check('fresh');
    pay('pay 1', 0);
    pay('pay 2', 0);
    pay('overpay', 500);

    const f = firstUnpaidNo(plan);
    if (f > 0 && f + 2 < rowsOf(plan).length) {
      const j = f + 2;
      const y = round2(rowsOf(plan)[j - 1].payment + 100);
      const working = withReconciledLoanTail(plan, x);
      const next = editFutureLoanInstallmentWithOverride(working, j, y, x);
      expect(next).toEqual(developOverride.editFutureLoanInstallmentWithOverride(plan, j, y, x));
      if (next.ok) {
        plan = applyValue(plan, next.value);
        check('future edit');
      }
    }

    revise('revise k = f', 0, rate + 1);
    pay('pay after revise', 0);
    revise('revise k > f', 2, rate + 2);

    const setRow = rowsOf(plan).find(row => row.paid !== true);
    if (setRow) {
      const xNew = round2(setRow.payment - 50);
      const working = withReconciledLoanTail(plan, x);
      const next = setLoanPaymentOverride(working, xNew);
      expect(next).toEqual(developOverride.setLoanPaymentOverride(plan, xNew));
      if (next.ok) {
        plan = { ...applyValue(plan, next.value), monthlyPaymentOverride: xNew };
        x = xNew;
        check('override set');
      }
    }
    pay('pay after set', 0);

    if (x !== null) {
      const working = withReconciledLoanTail(plan, x);
      const next = clearLoanPaymentOverride(working);
      expect(next).toEqual(developOverride.clearLoanPaymentOverride(plan));
      if (next.ok) {
        const { monthlyPaymentOverride: _drop, ...rest } = applyValue(plan, next.value);
        void _drop;
        plan = rest;
        x = null;
        check('override clear');
      }
    }
    pay('pay after clear', 0);
    expect(readPlanMonthlyPaymentOverride(plan)).toBe(x);
    return findings;
  }

  const grid: Array<[number, number, number | null]> = [];
  for (const months of [12, 60, 360]) {
    for (const rate of [0, 2.5, 6]) {
      grid.push([months, rate, null]);
      // X below the level installment (term runs full with a final true-up)
      grid.push([months, rate, round2(Math.floor(120000 / months) * (rate === 0 ? 0.95 : 1))]);
    }
  }

  test.each(grid)('%i months, %p%%, X = %p: drift exactly 0 after every step and every result equals develop', (months, rate, x) => {
    // any non-zero drift is a finding to report with the plan inputs — never toleranced
    expect(sweep(months, rate, x)).toEqual([]);
  });
});

describe('AC-P1-4 legacy mispriced plan: each write repairs it through the working plan', () => {
  const c = P1_CASES[0];
  const legacy = legacyMispricedPlan(c);
  const f = firstUnpaidNo(legacy);

  function expectRepaired(next: StoredPlan, x: number | null = null) {
    expect(getLoanUnpaidTailDrift(next)).toBe(0);
    payThrough(next, x);
  }

  test('payment on f at the displayed (reconciled) amount', () => {
    const working = withReconciledLoanTail(legacy, null);
    expect(working).not.toBe(legacy);
    const row = rowsOf(working)[f - 1];
    const result = recordLoanPayment(working, f, row.payment, 'lpe_f', P1_PAID_AT);
    expect(result.ok).toBe(true);
    if (result.ok) expectRepaired(applyValue(legacy, result.value));
  });

  test('future edit of j > f stores row j == Y and a drift-0 tail', () => {
    const working = withReconciledLoanTail(legacy, null);
    const j = f + 2;
    const y = round2(rowsOf(working)[j - 1].payment + 250);
    const result = editFutureLoanInstallmentWithOverride(working, j, y, null);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule[j - 1].payment).toBe(y);
    expectRepaired(applyValue(legacy, result.value));
  });

  test('rate revision at k > f re-prices and saves rows f..k-1 from the working plan', () => {
    const working = withReconciledLoanTail(legacy, null);
    const k = f + 2;
    const revised = storeRevision(legacy, k, 10, null);
    expect(rowsOf(revised).slice(f - 1, k - 1)).toEqual(rowsOf(working).slice(f - 1, k - 1));
    expect(rowsOf(revised).slice(f - 1, k - 1)).not.toEqual(rowsOf(legacy).slice(f - 1, k - 1));
    expectRepaired(revised);
  });

  test('correction, override set, override clear', () => {
    const working = withReconciledLoanTail(legacy, null);
    expectRepaired(correctRow(working, 3, -200));

    const set = setLoanPaymentOverride(working, 9000);
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    const withX = { ...applyValue(legacy, set.value), monthlyPaymentOverride: 9000 };
    expectRepaired(withX, 9000);

    const xLegacy = { ...legacy, monthlyPaymentOverride: 9000 };
    const clear = clearLoanPaymentOverride(withReconciledLoanTail(xLegacy, 9000));
    expect(clear.ok).toBe(true);
    if (clear.ok) expectRepaired(applyValue(legacy, clear.value));
  });

  test('a legacy plan with |drift| == 0.01 is reconciled too (no tolerance)', () => {
    for (const delta of [0.01, -0.01]) {
      const plan = payRows(freshLoanPlan(120000, 12, 6), 3);
      const schedule = rowsOf(plan).map(row => row.no === 12
        ? { ...row, principal: round2(row.principal + delta), payment: round2(row.payment + delta) }
        : row);
      const skewed = { ...plan, schedule };
      expect(getLoanUnpaidTailDrift(skewed)).toBe(delta);
      const r = reconcileLoanUnpaidTail(skewed, null);
      expect(r.reconciled).toBe(true);
      const working = withReconciledLoanTail(skewed, null);
      expect(getLoanUnpaidTailDrift(working)).toBe(0);
      payThrough(skewed, null);
    }
  });
});

describe('AC-P1-5 last-row safety net (pure recordLoanPayment on an unreconciled plan)', () => {
  // 11 rows paid, row 12 stored 100 below its replay principal
  function understated({ months = 12, revisedRate }: { months?: number; revisedRate?: number } = {}): StoredPlan {
    const paid = payRows(freshLoanPlan(120000, 12, 6), 11);
    const schedule = rowsOf(paid).map(row => row.no === 12
      ? { ...row, principal: round2(row.principal - 100), payment: round2(row.payment - 100) }
      : row);
    return {
      ...paid,
      months,
      schedule,
      ...(revisedRate !== undefined
        ? { rateRevisions: [{ id: 'rr_1', effectiveMonth: addMonths('2027-01', 12), fromInstallmentNo: 13, previousRate: 6, newRate: revisedRate, revisedAt: 'x' }] }
        : {})
    };
  }

  function expectNet(plan: StoredPlan, amount: number, monthlyRate: number) {
    const before = getLoanReplayBalanceBefore(plan, 12);
    if (!before.ok) throw new Error('replay');
    const interest12 = round2(before.balance * 0.06 / 12);
    const payoff = round2(before.balance + interest12);
    expect(amount).toBeLessThan(payoff);
    const result = recordLoanPayment(plan, 12, amount, 'lpe_12', P1_PAID_AT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const rows = result.value.schedule;
    expect(rows).toHaveLength(13);
    expect(rows[11]).toMatchObject({ no: 12, payment: amount, paid: true });
    const balance = round2(payoff - amount);
    const interest = round2(balance * monthlyRate);
    expect(rows[12]).toEqual({
      no: 13, dueMonth: addMonths('2027-01', 12), principal: balance, interest,
      payment: round2(balance + interest), paid: false, paidAt: null, paidSource: null
    });
    expect(result.value.changedPayment).toBe(amount);
    const next = applyValue(plan, result.value);
    expect(next.status).toBe('ongoing');
    expect(next.months).toBe(plan.months);
    expect(getLoanPayoffAmount(next)).toBe(rows[12].payment);
    const last = recordLoanPayment(next, 13, rows[12].payment, 'lpe_13', P1_PAID_AT);
    expect(last.ok).toBe(true);
    if (last.ok) expect(getLoanPayoffAmount(applyValue(next, last.value))).toBe(0);
  }

  test('paid at the scheduled amount', () => {
    const plan = understated();
    expectNet(plan, rowsOf(plan)[11].payment, 0.06 / 12);
  });

  test('paid at scheduled < amount < payoff', () => {
    const plan = understated();
    expectNet(plan, round2(rowsOf(plan)[11].payment + 40), 0.06 / 12);
  });

  test('N < months still adds exactly one row and keeps months', () => {
    const plan = understated({ months: 24 });
    expectNet(plan, rowsOf(plan)[11].payment, 0.06 / 12);
  });

  test('a rate revision effective at row N+1 prices its interest', () => {
    const plan = understated({ revisedRate: 12 });
    expectNet(plan, rowsOf(plan)[11].payment, 0.12 / 12);
  });

  test('amount == payoff adds no row and completes', () => {
    const plan = understated();
    const payoff = getLoanPayoffAmount(plan);
    const result = recordLoanPayment(plan, 12, payoff, 'lpe_12', P1_PAID_AT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule).toHaveLength(12);
    expect(applyValue(plan, result.value).status).toBe('completed');
  });
});

describe('AC-P1-7 rate revision with X', () => {
  test('(a) drift 0: equals develop', () => {
    const plan = payRows(freshLoanPlan(120000, 12, 6, 10000), 4);
    const rows = rowsOf(plan);
    for (const k of [5, 7]) {
      const revision = { fromInstallmentNo: k, effectiveMonth: rows[k - 1].dueMonth, previousRate: 6, newRate: 8 };
      expect(reviseLoanRateWithOverride(plan as never, revision, 10000))
        .toEqual(developOverride.reviseLoanRateWithOverride(plan as never, revision, 10000));
    }
  });

  test('(b) after a correction: tail priced from B(k), X re-applied, drift 0', () => {
    const corrected = correctedPlan(P1_CASES[0], 10000);
    const k = firstUnpaidNo(corrected);
    const opening = getLoanReplayBalanceBefore(corrected, k);
    const revised = storeRevision(corrected, k, 9, 10000);
    expect(opening.ok && unpaidPrincipal(revised, k)).toBe(opening.ok ? opening.balance : NaN);
    rowsOf(revised).slice(k - 1, -1).forEach(row => expect(row.payment).toBe(10000));
    expect(getLoanUnpaidTailDrift(revised)).toBe(0);
  });

  test('(c) the reconcile with X closes the schedule before row k -> out_of_range', () => {
    const plan = { ...legacyMispricedPlan(P1_CASES[0]), monthlyPaymentOverride: 20000 };
    const working = withReconciledLoanTail(plan, 20000);
    expect(rowsOf(working).length).toBeLessThan(12);
    const rows = rowsOf(plan);
    const revision = { fromInstallmentNo: 12, effectiveMonth: rows[11].dueMonth, previousRate: 9, newRate: 10 };
    expect(reviseLoanRateWithOverride(plan as never, revision, 20000)).toEqual({ ok: false, reason: 'out_of_range' });
  });
});

describe('AC-P1-14 purity and idempotence of the read projection', () => {
  const legacy = deepFreeze(legacyMispricedPlan(P1_CASES[0]));

  test('does not mutate a deep-frozen input, equal on repeated calls, idempotent', () => {
    const first = projectLoanPlanForRead(legacy, LOAN);
    expect(first).not.toBe(legacy);
    expect(projectLoanPlanForRead(legacy, LOAN)).toEqual(first);
    expect(projectLoanPlanForRead(first, LOAN)).toBe(first);
    expect(getLoanUnpaidTailDrift(first)).toBe(0);
    // only the four key-set fields change; status stays
    const changed = Object.keys(first).filter(key => first[key] !== legacy[key]).sort();
    expect(changed).toEqual(['monthlyPayment', 'schedule', 'totalInterest', 'totalPayable']);
    // reconcile is idempotent on the working plan
    expect(reconcileLoanUnpaidTail(withReconciledLoanTail(legacy, null), null)).toEqual({ reconciled: false });
  });

  test('returns the input reference for non-loan, cancelled, completed, non-effective and drift-0 plans', () => {
    expect(projectLoanPlanForRead(legacy, 'credit_card')).toBe(legacy);
    expect(projectLoanPlanForRead(legacy, undefined)).toBe(legacy);
    // PLAN_STATUS.CANCELLED is 'cancelled_early'; a cancelled plan with a damaged row stays hidden too (R-12)
    const cancelled = { ...legacy, status: 'cancelled_early' };
    expect(projectLoanPlanForRead(cancelled, LOAN)).toBe(cancelled);
    const cancelledDamaged = { ...damageRow(payRows(freshLoanPlan(120000, 12, 6), 6), 6), status: 'cancelled_early' };
    expect(projectLoanPlanForRead(cancelledDamaged, LOAN)).toBe(cancelledDamaged);
    const completed = payRows(freshLoanPlan(120000, 12, 6), 12);
    expect(projectLoanPlanForRead(completed, LOAN)).toBe(completed);
    const flat = { ...legacy, calcMethod: 'flat' };
    expect(projectLoanPlanForRead(flat, LOAN)).toBe(flat);
    const healthy = payRows(freshLoanPlan(120000, 12, 6), 3);
    expect(projectLoanPlanForRead(healthy, LOAN)).toBe(healthy);
  });

  test('an exception inside returns the stored plan', () => {
    const rows = rowsOf(legacyMispricedPlan(P1_CASES[0])).map(row => ({ ...row }));
    Object.defineProperty(rows[8], 'principal', { get() { throw new Error('boom'); }, enumerable: true });
    const broken = { ...legacyMispricedPlan(P1_CASES[0]), schedule: rows };
    expect(projectLoanPlanForRead(broken, LOAN)).toBe(broken);
  });

  test('projectCreditDataForRead keeps references of unchanged plans and of data itself', () => {
    const healthy = { ...payRows(freshLoanPlan(120000, 12, 6), 3), id: 'ip_healthy' };
    const card = { id: legacy.cardId, cardType: LOAN };
    const clean = deepFreeze({ cards: [card], plans: [healthy], cycles: [] });
    expect(projectCreditDataForRead(clean)).toBe(clean);
    const mixed = deepFreeze({ cards: [card], plans: [healthy, legacy], cycles: [] });
    const projected = projectCreditDataForRead(mixed);
    expect(projected).not.toBe(mixed);
    expect(projected.plans[0]).toBe(healthy);
    expect(projected.plans[1]).toEqual(projectLoanPlanForRead(legacy, LOAN));
    expect(projected.cards).toBe(mixed.cards);
    expect(projectCreditDataForRead(projected).plans[1]).toBe(projected.plans[1]);
  });
});

describe('AC-P1-15 O-1: a payment keeps earlier paid rows as recorded', () => {
  const base = correctRow(payRows(freshLoanPlan(120000, 12, 6), 6), 2, 5000);

  test('rows 1-6 byte-identical, row 7 the replay split, tail drift 0, totals consistent', () => {
    const working = withReconciledLoanTail(base, null);
    const row7 = rowsOf(working)[6];
    const result = recordLoanPayment(working, 7, row7.payment, 'lpe_7', P1_PAID_AT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const rows = result.value.schedule;
    expect(rows.slice(0, 6)).toEqual(rowsOf(base).slice(0, 6));
    const b7 = getLoanReplayBalanceBefore(base, 7);
    if (!b7.ok) throw new Error('replay');
    const interest = round2(b7.balance * 0.06 / 12);
    expect(rows[6]).toMatchObject({ no: 7, payment: row7.payment, interest, principal: round2(row7.payment - interest), paid: true });
    const next = applyValue(base, result.value);
    expect(getLoanUnpaidTailDrift(next)).toBe(0);
    const b8 = getLoanReplayBalanceBefore(next, 8);
    if (!b8.ok) throw new Error('replay');
    expect(result.value.payoffAmount).toBe(round2(b8.balance + round2(b8.balance * 0.06 / 12)));
    expect(result.value.totalInterest).toBe(round2(rows.reduce((sum, row) => sum + row.interest, 0)));

    // develop re-split row 3 (the spec's example: interest 502.48 -> 477.48)
    const old = develop.recordLoanPayment(base, 7, row7.payment, 'lpe_7', P1_PAID_AT);
    expect(old.ok && old.value.schedule[2]).not.toEqual(rowsOf(base)[2]);
    expect(rowsOf(base)[2].interest).toBe(502.48);
    expect(old.ok && old.value.schedule[2].interest).toBe(477.48);
  });
});

describe('AC-P1-16 drift is evaluated before X resolution', () => {
  test('a legacy-inferable unpaid 360-row X plan returns the input reference without inferring', () => {
    const { monthlyPaymentOverride: _x, ...inferable } = freshLoanPlan(994000, 360, 2.5, 3900);
    void _x;
    const validate = validatePlanInput as unknown as jest.Mock;
    validate.mockClear();
    expect(projectLoanPlanForRead(inferable, LOAN)).toBe(inferable);
    // X inference (resolveLoanPaymentOverride -> inferLegacyLoanPaymentOverride) is the only caller of validatePlanInput
    expect(validate).not.toHaveBeenCalled();
    // the plan really is inferable, i.e. the expensive path exists and was skipped
    expect(resolveLoanPaymentOverride(inferable, LOAN)).toEqual({ amount: 3900, source: 'inferred' });
    expect(validate).toHaveBeenCalled();
  });
});

describe('AC-P1-18 R-12 restore of rows un-paid by the O-3 bug', () => {
  const healthy = payRows(freshLoanPlan(120000, 12, 6), 6);

  test('damaged last paid row: projection restores flags, paidAt and split; paying the next row persists it', () => {
    const damaged = deepFreeze(damageRow(healthy, 6));
    // develop blocks the next payment
    expect(develop.recordLoanPayment(damaged, 6, rowsOf(damaged)[5].payment, 'lpe_x', P1_PAID_AT))
      .toEqual({ ok: false, reason: 'invalid_history' });
    const projected = projectLoanPlanForRead(damaged, LOAN);
    expect(rowsOf(projected)[5]).toEqual(rowsOf(healthy)[5]);
    expect(projected.schedule).toEqual(healthy.schedule);
    expect(projected.status).toBe('ongoing');

    const working = withReconciledLoanTail(damaged, null);
    const row7 = rowsOf(working)[6];
    const result = recordLoanPayment(working, 7, row7.payment, 'lpe_7', P1_PAID_AT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = applyValue(damaged, result.value);
    expect(rowsOf(next).slice(0, 6)).toEqual(rowsOf(healthy).slice(0, 6));
    expect(getLoanUnpaidTailDrift(next)).toBe(0);
    payThrough(next, null);
  });

  test('damaged row with a correction event keeps its stored (net) split', () => {
    const corrected = correctRow(healthy, 6, -100);
    const damaged = damageRow(corrected, 6);
    const r = restoreLoanRowsFromPaymentEvents(damaged);
    expect(r.restored).toBe(true);
    if (!r.restored) return;
    expect(r.value.schedule[5]).toEqual({ ...rowsOf(corrected)[5], paidAt: P1_PAID_AT, paidSource: 'loan_payment' });
    expect(r.value.schedule[5].payment).toBe(round2(rowsOf(healthy)[5].payment - 100));
  });

  test('damaged row re-priced by a later develop rate revision takes the replay split', () => {
    const damaged = damageRow(healthy, 6);
    const revised = legacyRevise(damaged, 6, 9);
    expect(rowsOf(revised)[5].payment).not.toBe(rowsOf(healthy)[5].payment);
    const projected = projectLoanPlanForRead(revised, LOAN);
    // the replay prices row 6 at the rate in force for its month — the stored revision made that 9%
    const b6 = getLoanReplayBalanceBefore(healthy, 6);
    if (!b6.ok) throw new Error('replay');
    const interest = round2(b6.balance * 0.09 / 12);
    expect(rowsOf(projected)[5]).toMatchObject({
      paid: true, paidAt: P1_PAID_AT, paidSource: 'loan_payment',
      payment: rowsOf(healthy)[5].payment, interest, principal: round2(rowsOf(healthy)[5].payment - interest)
    });
    expect(getLoanUnpaidTailDrift(projected)).toBe(0);
    payThrough(revised, null);
  });

  test('two damaged rows, a damaged middle row with paid rows after it', () => {
    const two = damageRow(damageRow(healthy, 5), 6);
    expect(projectLoanPlanForRead(two, LOAN).schedule).toEqual(healthy.schedule);
    const middle = damageRow(healthy, 3);
    expect(projectLoanPlanForRead(middle, LOAN).schedule).toEqual(healthy.schedule);
    payThrough(middle, null);
  });

  test('damaged final row of a completed plan: status back to completed on read', () => {
    const done = payRows(freshLoanPlan(120000, 12, 6), 12);
    const damaged = damageRow(done, 12);
    expect(damaged.status).toBe('ongoing');
    const projected = projectLoanPlanForRead(damaged, LOAN);
    expect(projected.status).toBe('completed');
    expect(projected.schedule).toEqual(done.schedule);
    expect(projected.totalInterest).toBe(done.totalInterest);
  });

  test('a damaged row followed by a develop correction on an earlier row is restored then reconciled', () => {
    const damaged = damageRow(healthy, 6);
    const correctedOld = develop.correctLoanPayment(damaged, 2, -300, 'lpc_2', '2027-08-01T00:00:00.000Z', 'lpe_legacy_2');
    expect(correctedOld.ok).toBe(true);
    if (!correctedOld.ok) return;
    const stored = applyValue(damaged, correctedOld.value);
    const restored = restoreLoanRowsFromPaymentEvents(stored);
    expect(restored.restored).toBe(true);
    if (!restored.restored) return;
    expect(getLoanUnpaidTailDrift({ ...stored, schedule: restored.value.schedule })).not.toBe(0);
    const projected = projectLoanPlanForRead(stored, LOAN);
    expect(rowsOf(projected)[5].paid).toBe(true);
    expect(getLoanUnpaidTailDrift(projected)).toBe(0);
    payThrough(stored, null);
  });

  test('left as stored: two payment events, an unpaid no-event row before a damaged row, a dueMonth mismatch', () => {
    const damaged = damageRow(healthy, 6);
    const events = damaged.loanPaymentEvents as Array<Record<string, unknown>>;
    const twice = { ...damaged, loanPaymentEvents: [...events, { ...events[5], id: 'lpe_dup' }] };
    expect(projectLoanPlanForRead(twice, LOAN)).toBe(twice);

    const gap = {
      ...damaged,
      schedule: rowsOf(damaged).map(row => row.no === 5 ? { ...row, paid: false, paidAt: null, paidSource: null } : row),
      loanPaymentEvents: events.filter(event => event.installmentNo !== 5)
    };
    expect(projectLoanPlanForRead(gap, LOAN)).toBe(gap);

    const moved = { ...damaged, loanPaymentEvents: events.map(event => event.installmentNo === 6 ? { ...event, dueMonth: '2030-01' } : event) };
    expect(projectLoanPlanForRead(moved, LOAN)).toBe(moved);

    expect(projectLoanPlanForRead(healthy, LOAN)).toBe(healthy);
  });

  test('projection of a restored projection returns its argument; payoff equal on stored and projected', () => {
    const damaged = damageRow(healthy, 6);
    const projected = projectLoanPlanForRead(damaged, LOAN);
    expect(projected).not.toBe(damaged);
    expect(projectLoanPlanForRead(projected, LOAN)).toBe(projected);
    expect(getLoanPayoffAmount(damaged)).toBe(getLoanPayoffAmount(projected));
    expect(getLoanPayoffAmount(damaged)).toBe(getLoanPayoffAmount(healthy));
  });

  test('rate revision at k = d on the stored damaged plan -> paid_in_tail', () => {
    const damaged = damageRow(healthy, 6);
    const rows = rowsOf(damaged);
    const revision = { fromInstallmentNo: 6, effectiveMonth: rows[5].dueMonth, previousRate: 6, newRate: 9 };
    expect(reviseLoanRateWithOverride(damaged as never, revision, null)).toEqual({ ok: false, reason: 'paid_in_tail' });
  });
});

describe('existing direct callers of reviseEffectiveScheduleTail are unchanged', () => {
  test('openingBalance omitted == develop formula; given == used as is', () => {
    const plan = payRows(freshLoanPlan(120000, 12, 6), 4);
    const rows = rowsOf(plan);
    const omitted = reviseEffectiveScheduleTail({ totalPrice: 120000, schedule: rows }, { fromInstallmentNo: 5, annualRate: 9 });
    const head = round2(120000 - rows.slice(0, 4).reduce((sum, row) => sum + row.principal, 0));
    const given = reviseEffectiveScheduleTail({ totalPrice: 120000, schedule: rows }, { fromInstallmentNo: 5, annualRate: 9, openingBalance: head });
    expect(given).toEqual(omitted);
    const other = reviseEffectiveScheduleTail({ totalPrice: 120000, schedule: rows }, { fromInstallmentNo: 5, annualRate: 9, openingBalance: 50000 });
    expect(other.ok && round2(other.schedule.slice(4).reduce((sum, row) => sum + row.principal, 0))).toBe(50000);
    expect(reviseEffectiveScheduleTail({ totalPrice: 120000, schedule: rows }, { fromInstallmentNo: 5, annualRate: 9, openingBalance: 0 }))
      .toEqual({ ok: false, reason: 'no_balance' });
  });

  test('correctLoanPayment itself is unchanged (fix1 §(a))', () => {
    const plan = payRows(freshLoanPlan(120000, 12, 6), 6);
    const args = [2, 5000, 'lpc_2', '2027-08-01T00:00:00.000Z', 'lpe_legacy'] as const;
    expect(correctLoanPayment(plan, ...args)).toEqual(develop.correctLoanPayment(plan, ...args));
    expect(correctLoanPaymentWithOverride(plan, ...args, null)).toEqual(developOverride.correctLoanPaymentWithOverride(plan, ...args, null));
  });
});
