/** @jest-environment node */
import { buildEffectiveSchedule } from '../../../src/shared/utils/creditCardAmortization';
import {
  applyLoanMonthlyPaymentOverride,
  correctLoanPayment,
  editFutureLoanInstallment,
  getLoanPayoffAmount,
  reapplyLoanMonthlyPaymentOverride,
  recordLoanPayment,
  relevelLoanTail,
  type LoanMathPlan
} from '../../../src/shared/utils/loanPaymentMath';

function makePlan(months = 6, annualRate = 0): LoanMathPlan {
  const { schedule } = buildEffectiveSchedule({
    totalPrice: 1200,
    months,
    startMonth: '2026-01',
    annualRate
  });
  return {
    totalPrice: 1200,
    months,
    startMonth: '2026-01',
    annualRate,
    schedule,
    loanPaymentEvents: []
  };
}

describe('recordLoanPayment', () => {
  test('applies overpayment to principal and shortens the remaining schedule', () => {
    const result = recordLoanPayment(makePlan(), 1, 900, 'pay-1', '2026-01-05T00:00:00.000Z');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule).toHaveLength(3);
    expect(result.value.schedule[0]).toMatchObject({ payment: 900, principal: 900, paid: true });
    expect(result.value.schedule.slice(1).map(row => row.payment)).toEqual([200, 100]);
    expect(result.value.loanPaymentEvents).toHaveLength(1);
  });

  test('allows the exact remaining payoff below the scheduled installment and rejects overpay', () => {
    const first = recordLoanPayment(makePlan(), 1, 1100, 'pay-1', '2026-01-05T00:00:00.000Z');
    if (!first.ok) throw new Error('expected initial payment');
    const payoff = getLoanPayoffAmount({ ...makePlan(), ...first.value });
    expect(payoff).toBe(100);
    const final = recordLoanPayment({ ...makePlan(), ...first.value }, 2, payoff, 'pay-2', '2026-02-05T00:00:00.000Z');
    expect(final.ok).toBe(true);
    if (final.ok) expect(final.value.schedule).toHaveLength(2);
    expect(recordLoanPayment({ ...makePlan(), ...first.value }, 2, payoff + 0.01, 'pay-x', 'now'))
      .toEqual({ ok: false, reason: 'amount_exceeds_payoff' });
  });

  // fix1 §(c): an overpayment's rebuilt tail must keep applying a rate revision from its effective
  // month onward (mirrors editFutureLoanInstallment's existing rate-revision test, which only covered
  // that one function). Uses a non-zero base rate so the revision's effect (an interest *increase*
  // despite a declining balance) is visible — makePlan()'s default 0% would hide it.
  test('an overpayment\'s shortened tail still applies an active rate revision from its effective month', () => {
    const plan = makePlan(6, 6);
    plan.rateRevisions = [{ effectiveMonth: '2026-04', previousRate: 6, newRate: 12 }];
    const result = recordLoanPayment(plan, 1, 500, 'pay-1', '2026-01-05T00:00:00.000Z');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const tail = result.value.schedule.slice(1); // rows 2…N, unpaid
    expect(tail.every(row => row.paid === false)).toBe(true);
    const row4 = tail.find(row => row.dueMonth === '2026-04');
    const row3 = tail.find(row => row.dueMonth === '2026-03');
    expect(row4).toBeDefined();
    expect(row3).toBeDefined();
    // Interest normally falls every row as the balance shrinks; a rise at the effective month proves
    // the revised (higher) rate took hold instead of the original one continuing.
    expect((row4 as { interest: number }).interest).toBeGreaterThan((row3 as { interest: number }).interest);
  });
});

describe('correctLoanPayment', () => {
  test('appends a signed correction and recalculates the unpaid tail without changing the original event', () => {
    const paid = recordLoanPayment(makePlan(), 1, 250, 'payment-original', '2026-01-05T00:00:00.000Z');
    if (!paid.ok) throw new Error('expected payment');
    const original = paid.value.loanPaymentEvents[0];
    const corrected = correctLoanPayment(
      { ...makePlan(), ...paid.value },
      1,
      50,
      'correction-1',
      '2026-01-06T00:00:00.000Z',
      'baseline-1'
    );
    expect(corrected.ok).toBe(true);
    if (!corrected.ok) return;
    expect(corrected.value.loanPaymentEvents[0]).toEqual(original);
    expect(corrected.value.loanPaymentEvents[1]).toMatchObject({
      kind: 'correction',
      paymentEventId: 'payment-original',
      delta: 50
    });
    expect(corrected.value.schedule[0].payment).toBe(300);
    expect(corrected.value.schedule.slice(1).map(row => row.payment)).toEqual([180, 180, 180, 180, 180]);
  });

  test('uses the scheduled amount as the legacy baseline when the paid row has no event', () => {
    const plan = makePlan();
    const row = plan.schedule?.[0] as Record<string, unknown>;
    plan.schedule = [{ ...row, paid: true, paidAt: '2026-01-05T00:00:00.000Z' }, ...(plan.schedule ?? []).slice(1)];
    const result = correctLoanPayment(plan, 1, -10, 'correction-legacy', '2026-01-06T00:00:00.000Z', 'baseline-legacy');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loanPaymentEvents[0]).toMatchObject({
      id: 'baseline-legacy',
      kind: 'payment',
      amount: 200,
      legacyBaseline: true
    });
    expect(result.value.loanPaymentEvents[1]).toMatchObject({ kind: 'correction', delta: -10 });
  });

  // fix1 §(a) (architecture-review-loan-payment-corrections.md risk list): correcting an earlier
  // installment used to re-derive every already-paid row's interest/principal split from a fresh
  // balance replay, silently rewriting history for rows that happened after the correction and were
  // already settled. A later paid row's split must stay exactly as recorded; only the unpaid tail
  // re-amortizes from the corrected balance. Uses a non-zero rate (unlike makePlan()'s default 0%) —
  // a 0% rate makes every row's interest 0 regardless, which would hide this bug.
  test('a correction to an earlier installment leaves later paid rows untouched and re-amortizes only the unpaid tail', () => {
    const plan = makePlan(6, 6);
    const scheduledBeforeCorrection = (plan.schedule ?? []).map(row => (row as { payment: number }).payment);

    const paid1 = recordLoanPayment(plan, 1, (plan.schedule as any)[0].payment, 'payment-1', '2026-01-05T00:00:00.000Z');
    if (!paid1.ok) throw new Error('expected payment 1');
    const afterPaid1 = { ...plan, ...paid1.value };
    const paid2 = recordLoanPayment(afterPaid1, 2, (afterPaid1.schedule as any)[1].payment, 'payment-2', '2026-02-05T00:00:00.000Z');
    if (!paid2.ok) throw new Error('expected payment 2');
    const afterPaid2 = { ...afterPaid1, ...paid2.value };
    const row2BeforeCorrection = (afterPaid2.schedule as any)[1];
    expect(row2BeforeCorrection).toMatchObject({ no: 2, paid: true, payment: 203.51, principal: 198.5, interest: 5.01 });

    const corrected = correctLoanPayment(afterPaid2, 1, 50, 'correction-1', '2026-01-06T00:00:00.000Z', 'baseline-1');
    expect(corrected.ok).toBe(true);
    if (!corrected.ok) return;

    // Row 1 (the target): payment grows by the delta; its own interest is unaffected (depends only on the
    // balance *before* row 1, which no correction changes) — only its principal absorbs the +50.
    expect(corrected.value.schedule[0]).toMatchObject({ no: 1, paid: true, payment: 253.51, interest: 6, principal: 247.51 });
    // Row 2: already paid, after the target — historical, byte-identical to before the correction.
    expect(corrected.value.schedule[1]).toEqual(row2BeforeCorrection);
    // Unpaid tail (3…6): re-amortized from the corrected (lower) balance — different from the original
    // schedule's payments, not just a copy of what was there before the correction.
    const tail = corrected.value.schedule.slice(2);
    expect(tail.every(row => row.paid === false)).toBe(true);
    expect(tail.map(row => row.payment)).toEqual([190.8, 190.8, 190.8, 190.78]);
    expect(tail.map(row => row.payment)).not.toEqual(scheduledBeforeCorrection.slice(2));
  });

  // fix1 §(c): same invariant as recordLoanPayment's — correctLoanPayment's rebuilt tail must also keep
  // applying an active rate revision from its effective month onward.
  test('a correction\'s re-amortized tail still applies an active rate revision from its effective month', () => {
    const plan = makePlan(6, 6);
    const paid = recordLoanPayment(plan, 1, (plan.schedule as any)[0].payment, 'payment-1', '2026-01-05T00:00:00.000Z');
    if (!paid.ok) throw new Error('expected payment 1');
    const afterPaid = { ...plan, ...paid.value, rateRevisions: [{ effectiveMonth: '2026-04', previousRate: 6, newRate: 12 }] };

    const corrected = correctLoanPayment(afterPaid, 1, 300, 'correction-1', '2026-01-06T00:00:00.000Z', 'baseline-1');
    expect(corrected.ok).toBe(true);
    if (!corrected.ok) return;
    const tail = corrected.value.schedule.slice(1); // rows 2…N, unpaid
    expect(tail.every(row => row.paid === false)).toBe(true);
    const row4 = tail.find(row => row.dueMonth === '2026-04');
    const row3 = tail.find(row => row.dueMonth === '2026-03');
    expect(row4).toBeDefined();
    expect(row3).toBeDefined();
    expect((row4 as { interest: number }).interest).toBeGreaterThan((row3 as { interest: number }).interest);
  });

  // A loan fully paid at its contract term: a downward correction reopens a balance that has no
  // unpaid row to land on. It must go on one extra row after the term, not be silently dropped.
  test('a correction that reopens a fully paid full-term loan adds one row after the term', () => {
    let current: LoanMathPlan = makePlan(6, 6);
    for (let no = 1; no <= 6; no += 1) {
      const row = (current.schedule as any)[no - 1];
      const paid = recordLoanPayment(current, no, row.payment, `payment-${no}`, `2026-0${no}-05T00:00:00.000Z`);
      if (!paid.ok) throw new Error(`expected payment ${no}`);
      current = { ...current, ...paid.value };
    }
    expect(current.schedule).toHaveLength(6);

    const corrected = correctLoanPayment(current, 6, -120, 'correction-1', '2026-06-06T00:00:00.000Z', 'baseline-1');
    expect(corrected.ok).toBe(true);
    if (!corrected.ok) return;
    const schedule = corrected.value.schedule;
    expect(schedule).toHaveLength(7);
    expect(schedule.slice(0, 6).every(row => row.paid === true)).toBe(true);
    // Remaining 120 plus one month's interest at 6%/12 = 0.60.
    expect(schedule[6]).toMatchObject({ no: 7, dueMonth: '2026-07', paid: false, principal: 120, interest: 0.6, payment: 120.6 });
    expect(corrected.value).not.toHaveProperty('months'); // the contract term is never rewritten
    expect(getLoanPayoffAmount({ ...current, ...corrected.value })).toBe(120.6);
  });
});

describe('editFutureLoanInstallment', () => {
  test('re-amortizes from the selected row while preserving the original final due month and earlier rows', () => {
    const plan = makePlan();
    const original = plan.schedule?.map(row => ({ ...row as object })) ?? [];
    const result = editFutureLoanInstallment(plan, 3, 300);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule.slice(0, 2)).toEqual(original.slice(0, 2));
    expect(result.value.schedule[2].payment).toBe(300);
    expect(result.value.schedule.at(-1)?.dueMonth).toBe('2026-06');
    expect(result.value.schedule).toHaveLength(6);
  });

  test('keeps scheduled interest-rate revisions effective in the rebuilt tail', () => {
    const plan = makePlan(4, 6);
    plan.rateRevisions = [{
      effectiveMonth: '2026-03',
      previousRate: 6,
      newRate: 12
    }];
    const result = editFutureLoanInstallment(plan, 2, 300);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule[0].interest).toBe(6);
    expect(result.value.schedule[1].interest).toBeCloseTo(4.51, 2);
    expect(result.value.schedule[2].interest).toBeGreaterThan(0);
    expect(result.value.schedule[2].interest).toBeGreaterThan(result.value.schedule[1].interest);
  });
});

// BR-CC-044 / ADR-038 / I-1
describe('applyLoanMonthlyPaymentOverride', () => {
  test('AC-LPO-01/02: rows 1..N-2 equal the override, totals balance, row N trues up', () => {
    const plan = makePlan(6, 6);
    const result = applyLoanMonthlyPaymentOverride(plan, 150);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule.slice(0, 5).every(row => row.payment === 150)).toBe(true);
    expect(result.value.monthlyPayment).toBe(150);
    const totalPrincipal = result.value.schedule.reduce((sum, row) => sum + row.principal, 0);
    expect(Math.round(totalPrincipal * 100) / 100).toBe(1200);
    const totalPayment = result.value.schedule.reduce((sum, row) => sum + row.payment, 0);
    expect(Math.round(totalPayment * 100) / 100).toBe(result.value.totalPayable);
  });

  test('AC-LPO-03: equals calling editFutureLoanInstallment for 1..N-1 by hand', () => {
    const plan = makePlan(6, 6);
    let current: LoanMathPlan = plan;
    let manual: ReturnType<typeof editFutureLoanInstallment> = { ok: true, value: { schedule: plan.schedule as never, loanPaymentEvents: [], monthlyPayment: 0, totalInterest: 0, totalPayable: 0, payoffAmount: 0 } };
    for (let no = 1; no <= 5; no += 1) {
      manual = editFutureLoanInstallment(current, no, 150);
      if (!manual.ok) throw new Error(`unexpected failure at row ${no}: ${manual.reason}`);
      current = { ...current, schedule: manual.value.schedule };
    }
    const result = applyLoanMonthlyPaymentOverride(plan, 150);
    expect(result).toEqual(manual);
  });

  test('AC-LPO-04: non-numeric/≤0 amount is amount_invalid', () => {
    const plan = makePlan(6, 6);
    expect(applyLoanMonthlyPaymentOverride(plan, 0)).toEqual({ ok: false, reason: 'amount_invalid' });
    expect(applyLoanMonthlyPaymentOverride(plan, 'abc')).toEqual({ ok: false, reason: 'amount_invalid' });
  });

  test('AC-LPO-04: an amount exceeding a non-final row payoff is amount_exceeds_payoff', () => {
    const plan = makePlan(6, 6);
    const result = applyLoanMonthlyPaymentOverride(plan, 100000);
    expect(result).toEqual({ ok: false, reason: 'amount_exceeds_payoff' });
  });

  test('AC-LPO-04: an amount equal to a non-final row payoff is payment_closes_before_term', () => {
    const plan = makePlan(6, 6);
    const payoffAtRow1 = round2(1200 * (1 + (6 / 100 / 12)));
    const result = applyLoanMonthlyPaymentOverride(plan, payoffAtRow1);
    expect(result).toEqual({ ok: false, reason: 'payment_closes_before_term' });
  });

  test('AC-LPO-05: N=1 is a no-op success', () => {
    const plan = makePlan(1, 6);
    const result = applyLoanMonthlyPaymentOverride(plan, 9999);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule).toEqual(plan.schedule);
  });

  test('AC-LPO-06: an amount below row 1\'s interest is accepted (no interest-floor rejection)', () => {
    const plan = makePlan(6, 6);
    const tinyAmount = 1;
    const result = applyLoanMonthlyPaymentOverride(plan, tinyAmount);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule[0].payment).toBe(1);
    expect(result.value.schedule[0].principal).toBeLessThan(0);
  });

  test('invalid plan input returns a normalisation failure unchanged', () => {
    const result = applyLoanMonthlyPaymentOverride({}, 300);
    expect(result).toEqual({ ok: false, reason: 'invalid_plan' });
  });
});

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

// Task B (persisted custom installment): the re-apply primitive and the level re-amortization helper.
function payRows(plan: LoanMathPlan, count: number): LoanMathPlan {
  let current = plan;
  for (let no = 1; no <= count; no += 1) {
    const row = (current.schedule as Array<{ payment: number }>)[no - 1];
    const paid = recordLoanPayment(current, no, row.payment, `pay-${no}`, `2026-0${no}-05T00:00:00.000Z`);
    if (!paid.ok) throw new Error(paid.reason);
    current = { ...current, schedule: paid.value.schedule, loanPaymentEvents: paid.value.loanPaymentEvents };
  }
  return current;
}

describe('reapplyLoanMonthlyPaymentOverride', () => {
  test('user_set at the first row rejects X >= payoff; preserve closes the schedule at that row', () => {
    const plan = makePlan(6, 6);
    expect(reapplyLoanMonthlyPaymentOverride(plan, 1, 5000, 'user_set')).toEqual({ ok: false, reason: 'amount_exceeds_payoff' });
    const closed = reapplyLoanMonthlyPaymentOverride(plan, 1, 5000, 'preserve');
    expect(closed.ok).toBe(true);
    if (!closed.ok) return;
    // closeScheduleAtRow at row 1 (guard is now index < 0): row 1 pays the payoff and the schedule ends there
    expect(closed.value.schedule).toHaveLength(1);
    expect(closed.value.schedule[0]).toMatchObject({ no: 1, principal: 1200, interest: 6, payment: 1206 });
    expect(closed.value.changedPayment).toBe(5000);
  });

  test('user_set from row 1 is exactly applyLoanMonthlyPaymentOverride', () => {
    const plan = makePlan(12, 6);
    expect(reapplyLoanMonthlyPaymentOverride(plan, 1, 150, 'user_set')).toEqual(applyLoanMonthlyPaymentOverride(plan, 150));
    expect(reapplyLoanMonthlyPaymentOverride(plan, 1, 300, 'user_set')).toEqual(applyLoanMonthlyPaymentOverride(plan, 300));
  });

  test('fromNo with a paid prefix leaves the paid rows byte-identical and drives the tail to X', () => {
    const paid = payRows(makePlan(12, 6), 3);
    const result = reapplyLoanMonthlyPaymentOverride(paid, 4, 120, 'preserve');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule.slice(0, 3)).toEqual((paid.schedule as unknown[]).slice(0, 3));
    result.value.schedule.slice(3, -1).forEach(row => expect(row.payment).toBe(120));
    expect(round2(result.value.schedule.reduce((sum, row) => sum + row.principal, 0))).toBe(1200);
  });

  test('fromNo === N is a no-op that returns the existing projection', () => {
    const plan = makePlan(6, 6);
    const result = reapplyLoanMonthlyPaymentOverride(plan, 6, 300, 'preserve');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule).toEqual(plan.schedule);
    expect(result.value).not.toHaveProperty('changedPayment');
  });

  test('rejects fromNo outside 1..N with installment_not_found', () => {
    const plan = makePlan(6, 6);
    expect(reapplyLoanMonthlyPaymentOverride(plan, 0, 300, 'preserve')).toEqual({ ok: false, reason: 'installment_not_found' });
    expect(reapplyLoanMonthlyPaymentOverride(plan, 7, 300, 'preserve')).toEqual({ ok: false, reason: 'installment_not_found' });
    expect(reapplyLoanMonthlyPaymentOverride(plan, 1.5, 300, 'preserve')).toEqual({ ok: false, reason: 'installment_not_found' });
  });

  test('AR-5: an empty schedule with fromNo = 1 keeps the pre-Task-B result (ok, empty projection)', () => {
    const plan = { ...makePlan(6, 6), schedule: [] };
    const result = reapplyLoanMonthlyPaymentOverride(plan, 1, 300, 'user_set');
    expect(result).toEqual(applyLoanMonthlyPaymentOverride(plan, 300));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.schedule).toEqual([]);
  });

  test('AR-6: rateRevisions and loanPaymentEvents survive the loop (interest follows the revision, events kept)', () => {
    const paid = payRows(makePlan(12, 6), 2);
    const revised: LoanMathPlan = { ...paid, annualRate: 24, rateRevisions: [{ effectiveMonth: '2026-06', previousRate: 6, newRate: 24 }] };
    const result = reapplyLoanMonthlyPaymentOverride(revised, 3, 100, 'preserve');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loanPaymentEvents).toEqual(paid.loanPaymentEvents);
    // independent hand loop over the revised rates
    let balance = 1200;
    const rows = result.value.schedule;
    rows.forEach((row, index) => {
      const rate = (row.dueMonth >= '2026-06' ? 24 : 6) / 1200;
      const interest = round2(balance * rate);
      expect(row.interest).toBe(interest);
      balance = Math.max(0, round2(balance + interest - row.payment));
      if (index === rows.length - 1) expect(balance).toBe(0);
    });
    rows.slice(2, -1).forEach(row => expect(row.payment).toBe(100));
  });
});

describe('relevelLoanTail', () => {
  test('validation: toNo < N, fromNo out of range, unpaid prefix and paid tail', () => {
    const plan = makePlan(6, 6);
    expect(relevelLoanTail(plan, 1, 5)).toEqual({ ok: false, reason: 'installment_not_found' });
    expect(relevelLoanTail(plan, 0, 6)).toEqual({ ok: false, reason: 'installment_not_found' });
    expect(relevelLoanTail(plan, 7, 8)).toEqual({ ok: false, reason: 'installment_not_found' });
    expect(relevelLoanTail(plan, 2, 6)).toEqual({ ok: false, reason: 'installment_not_paid' });
    const paid = payRows(plan, 2);
    expect(relevelLoanTail(paid, 2, 6)).toEqual({ ok: false, reason: 'paid_after_target' });
  });

  test('keeps stored paid rows byte-identical, levels the tail up to toNo and adds no changedPayment', () => {
    const paid = payRows(makePlan(6, 6), 2);
    const result = relevelLoanTail(paid, 3, 10);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule.slice(0, 2)).toEqual((paid.schedule as unknown[]).slice(0, 2));
    expect(result.value.schedule).toHaveLength(10);
    expect(result.value.schedule.map(row => row.no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(result.value.schedule[9].dueMonth).toBe('2026-10');
    expect(result.value).not.toHaveProperty('changedPayment');
    expect(result.value.loanPaymentEvents).toEqual(paid.loanPaymentEvents);
    expect(round2(result.value.schedule.reduce((sum, row) => sum + row.principal, 0))).toBe(1200);
    const tail = result.value.schedule.slice(2, -1).map(row => row.payment);
    expect(Math.max(...tail) - Math.min(...tail)).toBeLessThanOrEqual(0.01);
  });
});
