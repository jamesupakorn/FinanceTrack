import { addMonths, MONTH_KEY_RE, round2, toAmount } from './creditCardBasics';

export type LoanPaymentEvent =
  | {
    id: string;
    kind: 'payment';
    installmentNo: number;
    dueMonth: string;
    amount: number;
    recordedAt: string;
    legacyBaseline?: true;
  }
  | {
    id: string;
    kind: 'correction';
    paymentEventId: string;
    delta: number;
    recordedAt: string;
  };

export type LoanScheduleRow = {
  no: number;
  dueMonth: string;
  payment: number;
  principal: number;
  interest: number;
  paid?: boolean;
  paidAt?: string | null;
  paidSource?: string | null;
  [key: string]: unknown;
};

type RateRevision = {
  effectiveMonth: string;
  previousRate: number;
  newRate: number;
};

export type LoanMathPlan = {
  totalPrice?: unknown;
  months?: unknown;
  startMonth?: unknown;
  annualRate?: unknown;
  schedule?: readonly unknown[];
  rateRevisions?: unknown;
  loanPaymentEvents?: unknown;
  [key: string]: unknown;
};

export type LoanMathFailure =
  | 'invalid_plan'
  | 'invalid_schedule'
  | 'invalid_history'
  | 'installment_not_found'
  | 'no_unpaid_installment'
  | 'target_not_next'
  | 'installment_not_paid'
  | 'amount_invalid'
  | 'amount_below_scheduled'
  | 'amount_exceeds_payoff'
  | 'correction_invalid'
  | 'payment_would_exceed_payoff'
  | 'paid_after_target'
  | 'payment_closes_before_term'
  | 'last_installment_must_payoff';

export type LoanMathSuccess = {
  schedule: LoanScheduleRow[];
  loanPaymentEvents: LoanPaymentEvent[];
  monthlyPayment: number;
  totalInterest: number;
  totalPayable: number;
  payoffAmount: number;
  changedPayment?: number;
};

export type LoanMathResult =
  | { ok: true; value: LoanMathSuccess }
  | { ok: false; reason: LoanMathFailure };

type NormalizedPlan = {
  source: LoanMathPlan;
  totalPrice: number;
  months: number;
  startMonth: string;
  annualRate: number;
  schedule: LoanScheduleRow[];
  revisions: RateRevision[];
  events: LoanPaymentEvent[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readScheduleRow(value: unknown): LoanScheduleRow | null {
  if (!isRecord(value)) return null;
  const no = Number(value.no);
  const dueMonth = typeof value.dueMonth === 'string' ? value.dueMonth : '';
  const payment = typeof value.payment === 'number' || typeof value.payment === 'string' ? toAmount(value.payment) : NaN;
  const principal = typeof value.principal === 'number' || typeof value.principal === 'string' ? toAmount(value.principal) : NaN;
  const interest = typeof value.interest === 'number' || typeof value.interest === 'string' ? toAmount(value.interest) : NaN;
  if (!Number.isInteger(no) || no < 1 || !MONTH_KEY_RE.test(dueMonth)) return null;
  if (![payment, principal, interest].every(Number.isFinite)) return null;
  return { ...value, no, dueMonth, payment: round2(payment), principal: round2(principal), interest: round2(interest) };
}

function readEvents(value: unknown): LoanPaymentEvent[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const events: LoanPaymentEvent[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.recordedAt !== 'string') return null;
    if (raw.kind === 'payment') {
      const installmentNo = Number(raw.installmentNo);
      const amount = typeof raw.amount === 'number' || typeof raw.amount === 'string' ? toAmount(raw.amount) : NaN;
      if (!Number.isInteger(installmentNo) || installmentNo < 1 || typeof raw.dueMonth !== 'string'
        || !MONTH_KEY_RE.test(raw.dueMonth) || !Number.isFinite(amount) || amount <= 0) return null;
      events.push({
        id: raw.id,
        kind: 'payment',
        installmentNo,
        dueMonth: raw.dueMonth,
        amount: round2(amount),
        recordedAt: raw.recordedAt,
        ...(raw.legacyBaseline === true ? { legacyBaseline: true } : {})
      });
    } else if (raw.kind === 'correction') {
      const delta = typeof raw.delta === 'number' || typeof raw.delta === 'string' ? toAmount(raw.delta) : NaN;
      if (typeof raw.paymentEventId !== 'string' || !raw.paymentEventId || !Number.isFinite(delta) || delta === 0) return null;
      events.push({ id: raw.id, kind: 'correction', paymentEventId: raw.paymentEventId, delta: round2(delta), recordedAt: raw.recordedAt });
    } else {
      return null;
    }
  }
  return events;
}

function readRevisions(value: unknown): RateRevision[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const revisions: RateRevision[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.effectiveMonth !== 'string' || !MONTH_KEY_RE.test(raw.effectiveMonth)) return null;
    const previousRate = Number(raw.previousRate);
    const newRate = Number(raw.newRate);
    if (![previousRate, newRate].every(rate => Number.isFinite(rate) && rate >= 0 && rate <= 100)) return null;
    revisions.push({ effectiveMonth: raw.effectiveMonth, previousRate, newRate });
  }
  return revisions;
}

function normalisePlan(plan: LoanMathPlan): NormalizedPlan | LoanMathFailure {
  const totalPrice = typeof plan.totalPrice === 'number' || typeof plan.totalPrice === 'string' ? toAmount(plan.totalPrice) : NaN;
  const months = Number(plan.months);
  const startMonth = typeof plan.startMonth === 'string' ? plan.startMonth : '';
  const annualRate = typeof plan.annualRate === 'number' || typeof plan.annualRate === 'string' ? toAmount(plan.annualRate) : NaN;
  if (!Number.isFinite(totalPrice) || totalPrice <= 0 || !Number.isInteger(months) || months < 1
    || !MONTH_KEY_RE.test(startMonth) || !Number.isFinite(annualRate) || annualRate < 0 || annualRate > 100) {
    return 'invalid_plan';
  }
  if (!Array.isArray(plan.schedule)) return 'invalid_schedule';
  const schedule = plan.schedule.map(readScheduleRow);
  if (schedule.some(row => row === null) || schedule.some((row, index) => row?.no !== index + 1)) return 'invalid_schedule';
  const events = readEvents(plan.loanPaymentEvents);
  const revisions = readRevisions(plan.rateRevisions);
  if (!events || !revisions) return 'invalid_history';
  return {
    source: plan,
    totalPrice: round2(totalPrice),
    months,
    startMonth,
    annualRate,
    schedule: schedule as LoanScheduleRow[],
    revisions,
    events
  };
}

function annualRateAt(plan: NormalizedPlan, dueMonth: string): number {
  let rate = plan.revisions[0]?.previousRate ?? plan.annualRate;
  for (const revision of plan.revisions) {
    if (revision.effectiveMonth <= dueMonth) rate = revision.newRate;
  }
  return rate;
}

function monthlyRateAt(plan: NormalizedPlan, dueMonth: string): number {
  return annualRateAt(plan, dueMonth) / 100 / 12;
}

function paymentForRow(plan: NormalizedPlan, row: LoanScheduleRow): number | null {
  const payments = plan.events.filter(event => event.kind === 'payment' && event.installmentNo === row.no);
  if (payments.length > 1) return null;
  if (!payments.length) return row.payment;
  const payment = payments[0];
  if (payment.kind !== 'payment') return null;
  let amount = payment.amount;
  for (const event of plan.events) {
    if (event.kind === 'correction' && event.paymentEventId === payment.id) amount = round2(amount + event.delta);
  }
  return amount > 0 ? round2(amount) : null;
}

function replayThrough(
  plan: NormalizedPlan,
  throughIndex: number,
  assumeUnpaidScheduled: boolean
): { balance: number; paidRows: Map<number, LoanScheduleRow> } | LoanMathFailure {
  let balance = plan.totalPrice;
  const paidRows = new Map<number, LoanScheduleRow>();
  for (let index = 0; index <= throughIndex; index += 1) {
    const row = plan.schedule[index];
    if (!row) return 'invalid_schedule';
    const interest = round2(balance * monthlyRateAt(plan, row.dueMonth));
    const payment = row.paid === true
      ? paymentForRow(plan, row)
      : assumeUnpaidScheduled ? row.payment : 0;
    if (payment === null) return 'invalid_history';
    const payoff = round2(balance + interest);
    if (payment > payoff) return 'payment_would_exceed_payoff';
    balance = Math.max(0, round2(payoff - payment));
    if (row.paid === true) {
      paidRows.set(row.no, {
        ...row,
        payment,
        interest,
        principal: round2(payment - interest)
      });
    }
  }
  return { balance: round2(balance), paidRows };
}

function scheduleTotals(schedule: LoanScheduleRow[], events: LoanPaymentEvent[]): LoanMathSuccess {
  const unpaid = schedule.find(row => row.paid !== true);
  const remainingPrincipal = round2(schedule
    .filter(row => row.paid !== true)
    .reduce((sum, row) => sum + row.principal, 0));
  const payoffAmount = unpaid ? round2(remainingPrincipal + unpaid.interest) : 0;
  return {
    schedule,
    loanPaymentEvents: events,
    monthlyPayment: unpaid?.payment ?? schedule[schedule.length - 1]?.payment ?? 0,
    totalInterest: round2(schedule.reduce((sum, row) => sum + row.interest, 0)),
    totalPayable: round2(schedule.reduce((sum, row) => sum + row.payment, 0)),
    payoffAmount
  };
}

function makeTailSlots(plan: NormalizedPlan, fromNo: number, toNo: number): LoanScheduleRow[] {
  const existing = new Map(plan.schedule.map(row => [row.no, row]));
  const slots: LoanScheduleRow[] = [];
  for (let no = fromNo; no <= toNo; no += 1) {
    slots.push(existing.get(no) ?? {
      no,
      dueMonth: addMonths(plan.startMonth, no - 1),
      payment: 0,
      principal: 0,
      interest: 0,
      paid: false,
      paidAt: null,
      paidSource: null
    });
  }
  return slots;
}

function amortizeTail(plan: NormalizedPlan, slots: LoanScheduleRow[], initialBalance: number): LoanScheduleRow[] {
  if (!slots.length || initialBalance <= 0) return [];
  const rates = slots.map(row => monthlyRateAt(plan, row.dueMonth));
  let cumulative = 1;
  let presentValueFactor = 0;
  for (const rate of rates) {
    cumulative *= 1 + rate;
    presentValueFactor += 1 / cumulative;
  }
  const nominalPayment = initialBalance / presentValueFactor;
  let balance = round2(initialBalance);
  return slots.map((slot, index) => {
    const interest = round2(balance * rates[index]);
    const principal = index === slots.length - 1
      ? balance
      : round2(nominalPayment - interest);
    const payment = round2(principal + interest);
    balance = Math.max(0, round2(balance - principal));
    return {
      ...slot,
      payment,
      principal,
      interest,
      paid: false,
      paidAt: null,
      paidSource: null
    };
  });
}

function withPlanProjection(
  plan: NormalizedPlan,
  schedule: LoanScheduleRow[],
  events: LoanPaymentEvent[],
  paidRows?: Map<number, LoanScheduleRow>
): LoanMathSuccess {
  const projected = schedule.map(row => paidRows?.get(row.no) ?? row);
  return scheduleTotals(projected, events);
}

/**
 * P-1 R-8: payoff of the no-X reconciled view — the R-12 restore first, then (when the unpaid tail drifts from
 * the replayed balance) the payoff of the re-levelled tail, i.e. B(f) + its interest, the same limit
 * recordLoanPayment enforces. Otherwise the stored formula, unchanged. Same figure for a stored, a projected
 * and a working plan. Never persisted.
 */
export function getLoanPayoffAmount(input: LoanMathPlan): number {
  const restored = restoreLoanRowsFromPaymentEvents(input);
  const plan: LoanMathPlan = restored.restored ? { ...input, schedule: restored.value.schedule } : input;
  const level = relevelDriftingLoanTail(plan);
  if (level && getLoanUnpaidTailDrift({ ...plan, schedule: level.value.schedule }) === 0) {
    return level.value.payoffAmount;
  }
  const normalized = normalisePlan(plan);
  if (typeof normalized === 'string') return 0;
  return scheduleTotals(normalized.schedule, normalized.events).payoffAmount;
}

/**
 * P-1 R-1: balance before row `installmentNo` replayed from the actual payment history (paid rows at their net
 * paid amount, unpaid rows before it at their stored payment — the editFutureLoanInstallment / closeScheduleAtRow
 * convention). `installmentNo` may be N+1 (balance after the last row). No new math.
 */
export function getLoanReplayBalanceBefore(
  input: LoanMathPlan,
  installmentNo: number
): { ok: true; balance: number } | { ok: false; reason: LoanMathFailure } {
  const plan = normalisePlan(input);
  if (typeof plan === 'string') return { ok: false, reason: plan };
  if (!Number.isInteger(installmentNo) || installmentNo < 1 || installmentNo > plan.schedule.length + 1) {
    return { ok: false, reason: 'installment_not_found' };
  }
  const replayed = replayThrough(plan, installmentNo - 2, true);
  if (typeof replayed === 'string') return { ok: false, reason: replayed };
  return { ok: true, balance: replayed.balance };
}

type UnpaidTailState = { firstIndex: number; balance: number; drift: number };

/** R-2 core on an already-normalised plan — null for every "not applicable" case listed in R-2 */
function unpaidTailState(input: LoanMathPlan, plan: NormalizedPlan): UnpaidTailState | null {
  // absent fields count as effective (today's loan math treats them so); an explicit other method is not reconciled
  if (typeof input.interestMode === 'string' && input.interestMode !== 'calculated') return null;
  if (typeof input.calcMethod === 'string' && input.calcMethod !== 'effective') return null;
  const firstIndex = plan.schedule.findIndex(row => row.paid !== true);
  if (firstIndex === -1) return null;
  if (plan.schedule.slice(firstIndex + 1).some(row => row.paid === true)) return null;
  const replayed = replayThrough(plan, firstIndex - 1, true);
  if (typeof replayed === 'string') return null;
  const unpaidPrincipal = plan.schedule.slice(firstIndex).reduce((sum, row) => sum + row.principal, 0);
  const drift = round2(unpaidPrincipal - replayed.balance);
  // `|| 0` only folds -0 into 0 (Object.is-stable for callers); every other value is returned as is
  return { firstIndex, balance: replayed.balance, drift: drift || 0 };
}

/**
 * P-1 R-2: round2(Σ principal of the unpaid rows f..N − B(f)). A plan "needs reconcile" iff the result is
 * neither null nor 0 — compare with `!== 0`, never with a tolerance (round-2 decision 1). A plan with no
 * correction event is expected to return exactly 0.
 */
export function getLoanUnpaidTailDrift(input: LoanMathPlan): number | null {
  const plan = normalisePlan(input);
  if (typeof plan === 'string') return null;
  return unpaidTailState(input, plan)?.drift ?? null;
}

/**
 * The no-X core of the P-1 reconcile (R-3 steps 1-2), shared by reconcileLoanUnpaidTail (loanPaymentOverride.ts)
 * and getLoanPayoffAmount so there is one copy (N-2): null unless the tail drifts and B(f) > 0, else the level
 * re-amortization of rows f..N from B(f) (relevelLoanTail, same row count, rows < f as stored). The R-3 step 4a
 * post-check is the caller's, because it applies to the final (X re-applied) result.
 */
export function relevelDriftingLoanTail(input: LoanMathPlan): { fromNo: number; value: LoanMathSuccess } | null {
  const plan = normalisePlan(input);
  if (typeof plan === 'string') return null;
  const state = unpaidTailState(input, plan);
  if (!state || state.drift === 0 || state.balance <= 0) return null;
  const fromNo = state.firstIndex + 1;
  const base = relevelLoanTail(input, fromNo, plan.schedule.length);
  return base.ok ? { fromNo, value: base.value } : null;
}

/**
 * P-1 R-12: restores loan rows un-paid by the O-3 card-total bug (a row with `paid !== true` that has exactly one
 * `kind: 'payment'` event for its number). Restored row: paid, `paidAt` = the event's recordedAt, paidSource
 * 'loan_payment'; its stored split is kept when its stored payment equals the net paid amount, otherwise the split
 * comes from one replay over the restored plan. All-or-nothing per plan — `{ restored: false }` (plan left as
 * stored) when: no damaged row (O(N+E) fast path before any normalise), normalise fails, a damaged row has more
 * than one payment event, a non-positive net amount or an event dueMonth that differs from the row, an unpaid row
 * remains before the last restored row, or the replay fails. `status` is composed by the callers. No changedPayment.
 */
export function restoreLoanRowsFromPaymentEvents(
  input: LoanMathPlan
): { restored: false } | { restored: true; value: LoanMathSuccess } {
  const notRestored = { restored: false } as const;
  const rawEvents = input.loanPaymentEvents;
  const rawSchedule = input.schedule;
  if (!Array.isArray(rawEvents) || !rawEvents.length || !Array.isArray(rawSchedule)) return notRestored;
  const eventRows = new Set<number>();
  for (const raw of rawEvents) {
    if (isRecord(raw) && raw.kind === 'payment') eventRows.add(Number(raw.installmentNo));
  }
  if (!eventRows.size) return notRestored;
  const damaged = rawSchedule.some(row => isRecord(row) && row.paid !== true && eventRows.has(Number(row.no)));
  if (!damaged) return notRestored;

  const plan = normalisePlan(input);
  if (typeof plan === 'string') return notRestored;
  const schedule: LoanScheduleRow[] = [];
  const replaySplitRows = new Set<number>();
  let lastRestoredIndex = -1;
  for (let index = 0; index < plan.schedule.length; index += 1) {
    const row = plan.schedule[index];
    const payments = row.paid === true
      ? []
      : plan.events.filter(event => event.kind === 'payment' && event.installmentNo === row.no);
    if (!payments.length) {
      schedule.push(row);
      continue;
    }
    const payment = payments[0];
    if (payments.length > 1 || payment.kind !== 'payment' || payment.dueMonth !== row.dueMonth) return notRestored;
    const net = paymentForRow(plan, row);
    if (net === null) return notRestored;
    if (round2(row.payment) !== net) replaySplitRows.add(row.no);
    schedule.push({ ...row, paid: true, paidAt: payment.recordedAt, paidSource: 'loan_payment' });
    lastRestoredIndex = index;
  }
  if (lastRestoredIndex === -1) return notRestored;
  // a no-event unpaid row before a restored row would be replayed as 0 paid — leave the plan as stored
  if (schedule.slice(0, lastRestoredIndex).some(row => row.paid !== true)) return notRestored;

  const restoredPlan: NormalizedPlan = { ...plan, schedule };
  const lastPaidIndex = schedule.reduce((last, row, rowIndex) => row.paid === true ? rowIndex : last, -1);
  const replayed = replayThrough(restoredPlan, lastPaidIndex, false);
  if (typeof replayed === 'string') return notRestored;
  const restoredSchedule = schedule.map(row => (
    replaySplitRows.has(row.no) ? (replayed.paidRows.get(row.no) ?? row) : row
  ));
  return { restored: true, value: withPlanProjection(restoredPlan, restoredSchedule, plan.events) };
}

export function recordLoanPayment(
  input: LoanMathPlan,
  installmentNo: number,
  amountInput: unknown,
  paymentEventId: string,
  recordedAt: string
): LoanMathResult {
  const plan = normalisePlan(input);
  if (typeof plan === 'string') return { ok: false, reason: plan };
  const index = plan.schedule.findIndex(row => row.no === installmentNo);
  if (index === -1) return { ok: false, reason: 'installment_not_found' };
  const target = plan.schedule[index];
  const nextUnpaid = plan.schedule.find(row => row.paid !== true);
  if (!nextUnpaid) return { ok: false, reason: 'no_unpaid_installment' };
  if (target.no !== nextUnpaid.no) return { ok: false, reason: 'target_not_next' };
  if (plan.schedule.slice(index + 1).some(row => row.paid === true)) return { ok: false, reason: 'paid_after_target' };
  const amount = typeof amountInput === 'number' || typeof amountInput === 'string' ? toAmount(amountInput) : NaN;
  if (!Number.isFinite(amount) || amount <= 0 || !paymentEventId || !recordedAt) return { ok: false, reason: 'amount_invalid' };

  const before = replayThrough(plan, index - 1, false);
  if (typeof before === 'string') return { ok: false, reason: before };
  const interest = round2(before.balance * monthlyRateAt(plan, target.dueMonth));
  const payoff = round2(before.balance + interest);
  const scheduled = round2(target.payment);
  const actual = round2(amount);
  if (actual > payoff) return { ok: false, reason: 'amount_exceeds_payoff' };
  if (actual < scheduled && actual !== payoff) return { ok: false, reason: 'amount_below_scheduled' };

  const paymentRow: LoanScheduleRow = {
    ...target,
    payment: actual,
    principal: round2(actual - interest),
    interest,
    paid: true,
    paidAt: recordedAt,
    paidSource: 'loan_payment'
  };
  const event: LoanPaymentEvent = {
    id: paymentEventId,
    kind: 'payment',
    installmentNo,
    dueMonth: target.dueMonth,
    amount: actual,
    recordedAt
  };
  const events = [...plan.events, event];
  const interim = [...plan.schedule.slice(0, index), paymentRow, ...plan.schedule.slice(index + 1)];
  const nextPlan = normalisePlan({ ...input, schedule: interim, loanPaymentEvents: events });
  if (typeof nextPlan === 'string') return { ok: false, reason: nextPlan };
  const lastPaidIndex = nextPlan.schedule.reduce((last, row, rowIndex) => row.paid === true ? rowIndex : last, -1);
  const replayed = replayThrough(nextPlan, lastPaidIndex, false);
  if (typeof replayed === 'string') return { ok: false, reason: replayed };
  const balance = round2(before.balance + interest - actual);

  let schedule: LoanScheduleRow[];
  if (balance <= 0) {
    schedule = interim.slice(0, index + 1);
  } else {
    const prefix = interim.slice(0, lastPaidIndex + 1);
    const oldTail = interim.slice(lastPaidIndex + 1);
    if (actual === scheduled) {
      schedule = [...prefix, ...oldTail];
    } else {
      let remaining = balance;
      const tail: LoanScheduleRow[] = [];
      for (const row of oldTail) {
        const rowInterest = round2(remaining * monthlyRateAt(nextPlan, row.dueMonth));
        const payoffAtRow = round2(remaining + rowInterest);
        const payment = Math.min(round2(row.payment), payoffAtRow);
        const principal = round2(payment - rowInterest);
        remaining = Math.max(0, round2(remaining - principal));
        tail.push({ ...row, payment, principal, interest: rowInterest, paid: false, paidAt: null, paidSource: null });
        if (remaining === 0) break;
      }
      schedule = [...prefix, ...tail];
    }
  }
  // P-1 R-6: the paid row was the last row but the replay still owes a balance — never drop it silently.
  // Exactly one extra row N+1 (same shape as the S-3 reopen row in correctLoanPayment); `months` is not changed.
  if (balance > 0 && !schedule.some(row => row.paid !== true)) {
    const totalRows = nextPlan.schedule.length;
    schedule = [...schedule, ...amortizeTail(nextPlan, makeTailSlots(nextPlan, totalRows + 1, totalRows + 1), balance)];
  }
  // P-1 R-7 (O-1): rows paid before this payment are returned exactly as stored — only the newly paid row
  // carries the replay split (`paymentRow`, equal to replayed.paidRows.get(target.no) since every earlier
  // row is paid). `replayed` above still validates the history exactly as before.
  return { ok: true, value: { ...withPlanProjection(nextPlan, schedule, events), changedPayment: actual } };
}

export function correctLoanPayment(
  input: LoanMathPlan,
  installmentNo: number,
  deltaInput: unknown,
  correctionEventId: string,
  recordedAt: string,
  legacyPaymentEventId: string
): LoanMathResult {
  const plan = normalisePlan(input);
  if (typeof plan === 'string') return { ok: false, reason: plan };
  const target = plan.schedule.find(row => row.no === installmentNo);
  if (!target) return { ok: false, reason: 'installment_not_found' };
  if (target.paid !== true) return { ok: false, reason: 'installment_not_paid' };
  const delta = typeof deltaInput === 'number' || typeof deltaInput === 'string' ? toAmount(deltaInput) : NaN;
  if (!Number.isFinite(delta) || round2(delta) === 0 || !correctionEventId || !recordedAt) {
    return { ok: false, reason: 'correction_invalid' };
  }

  let events = [...plan.events];
  let payment = events.find(event => event.kind === 'payment' && event.installmentNo === installmentNo);
  if (!payment) {
    if (!legacyPaymentEventId) return { ok: false, reason: 'invalid_history' };
    payment = {
      id: legacyPaymentEventId,
      kind: 'payment',
      installmentNo,
      dueMonth: target.dueMonth,
      amount: target.payment,
      recordedAt: target.paidAt || recordedAt,
      legacyBaseline: true
    };
    events.push(payment);
  }
  if (payment.kind !== 'payment') return { ok: false, reason: 'invalid_history' };
  const netBefore = paymentForRow({ ...plan, events }, target);
  if (netBefore === null || round2(netBefore + delta) <= 0) return { ok: false, reason: 'correction_invalid' };
  events.push({ id: correctionEventId, kind: 'correction', paymentEventId: payment.id, delta: round2(delta), recordedAt });

  const updatedInput = { ...input, loanPaymentEvents: events };
  const updatedPlan = normalisePlan(updatedInput);
  if (typeof updatedPlan === 'string') return { ok: false, reason: updatedPlan };
  const lastPaidIndex = updatedPlan.schedule.reduce((last, row, index) => row.paid === true ? index : last, -1);
  const replayed = replayThrough(updatedPlan, lastPaidIndex, false);
  if (typeof replayed === 'string') return { ok: false, reason: replayed };

  // fix1 §(a): replayThrough recomputes every paid row's interest/principal from a fresh running
  // balance so it can report the correct balance *after* the correction (needed below to re-amortize
  // the unpaid tail) — but only the corrected row itself should ever change what's displayed/stored.
  // A later already-paid row's split is historical: it actually happened at the amount/interest it was
  // recorded with, and must stay that way regardless of what an earlier correction implies in hindsight.
  const prefix = updatedPlan.schedule.slice(0, lastPaidIndex + 1).map(row => (
    row.no === installmentNo ? (replayed.paidRows.get(row.no) ?? row) : row
  ));
  if (replayed.balance <= 0) {
    const schedule = prefix.filter(row => row.paid === true);
    return { ok: true, value: withPlanProjection(updatedPlan, schedule, events) };
  }
  const hasExistingTail = updatedPlan.schedule.slice(lastPaidIndex + 1).some(row => row.paid !== true);
  // No unpaid tail: pad to the contract term; if every row up to the term is already paid, the
  // reopened balance goes on one extra row after the term (user decision 2026-12-14) instead of
  // being dropped. `months` itself is not changed.
  const finalNo = hasExistingTail
    ? updatedPlan.schedule.length
    : Math.max(updatedPlan.schedule.length, updatedPlan.months, lastPaidIndex + 2);
  const tail = amortizeTail(
    updatedPlan,
    makeTailSlots(updatedPlan, lastPaidIndex + 2, finalNo),
    replayed.balance
  );
  const schedule = [...prefix, ...tail];
  return { ok: true, value: withPlanProjection(updatedPlan, schedule, events) };
}

/**
 * Sets the monthly installment of a loan plan to a user-chosen amount (BR-CC-044, ADR-038).
 * Rows 1…N-1 are driven to `paymentInput` by repeatedly applying the existing
 * `editFutureLoanInstallment` for each row in order; row N trues up to close the balance
 * (the same amortization tail that `editFutureLoanInstallment` already produces) — or, if the
 * amount clears the balance at an earlier row k >= 2, row k pays the remaining payoff and the
 * schedule ends there (k rows; the stored `months` term is not changed). Row-1 failures
 * (amount above / equal to the row-1 payoff) are still rejected. No new amortization math is
 * introduced: the closing row is the same "remaining balance + its interest" final row that
 * `amortizeTail` and `recordLoanPayment` already produce (ADR-038 §1).
 * Defined as `reapplyLoanMonthlyPaymentOverride(input, 1, X, 'user_set')`; output unchanged.
 */
export function applyLoanMonthlyPaymentOverride(
  input: LoanMathPlan,
  paymentInput: unknown
): LoanMathResult {
  return reapplyLoanMonthlyPaymentOverride(input, 1, paymentInput, 'user_set');
}

/**
 * `'user_set'`: the user just entered X, so the first re-applied row keeps the row-1 rejections
 * (`amount_exceeds_payoff` / `payment_closes_before_term`). `'preserve'`: a stored X re-applied by a
 * later loan action, so the first re-applied row may close the loan (BR-CC-044 persisted override).
 */
export type LoanOverrideReapplyMode = 'user_set' | 'preserve';

/**
 * Drives rows fromNo..N-1 to X with `editFutureLoanInstallment`; row N trues up, or
 * `closeScheduleAtRow` ends the schedule at the first row whose payoff <= X. Rows < fromNo are
 * untouched (they may be paid). No new amortization formula (ADR-038 §1).
 */
export function reapplyLoanMonthlyPaymentOverride(
  input: LoanMathPlan,
  fromNo: number,
  paymentInput: unknown,
  mode: LoanOverrideReapplyMode
): LoanMathResult {
  const plan = normalisePlan(input);
  if (typeof plan === 'string') return { ok: false, reason: plan };

  const totalRows = plan.schedule.length;
  // `totalRows > 0` keeps the empty-schedule result (ok, empty projection) identical to the pre-Task-B helper
  if (!Number.isInteger(fromNo) || fromNo < 1 || (totalRows > 0 && fromNo > totalRows)) {
    return { ok: false, reason: 'installment_not_found' };
  }
  // `current` is always the RAW plan spread with the in-progress schedule — never a NormalizedPlan,
  // whose `revisions`/`events` keys would make the next normalise drop rate history and payment events.
  let current: LoanMathPlan = input;
  let last: LoanMathResult = { ok: true, value: withPlanProjection(plan, plan.schedule, plan.events) };

  for (let no = fromNo; no <= totalRows - 1; no += 1) {
    const result = editFutureLoanInstallment(current, no, paymentInput);
    if (!result.ok) {
      if ((no > fromNo || mode === 'preserve')
        && (result.reason === 'amount_exceeds_payoff' || result.reason === 'payment_closes_before_term')) {
        return closeScheduleAtRow(current, no, paymentInput);
      }
      return result;
    }
    last = result;
    current = { ...current, schedule: result.value.schedule };
  }

  return last;
}

/**
 * Level re-amortization of rows fromNo..toNo from the replayed balance — the same
 * `replayThrough` + `makeTailSlots` + `amortizeTail` composition `correctLoanPayment` uses.
 * Rows < fromNo must all be paid ('installment_not_paid') and rows >= fromNo unpaid
 * ('paid_after_target'). Rows < fromNo are returned exactly as stored; `toNo < N` is rejected so
 * existing rows are never dropped; the result carries no `changedPayment`.
 */
export function relevelLoanTail(input: LoanMathPlan, fromNo: number, toNo: number): LoanMathResult {
  const plan = normalisePlan(input);
  if (typeof plan === 'string') return { ok: false, reason: plan };
  const totalRows = plan.schedule.length;
  if (!Number.isInteger(fromNo) || !Number.isInteger(toNo) || fromNo < 1 || fromNo > totalRows
    || toNo < totalRows || toNo < fromNo) {
    return { ok: false, reason: 'installment_not_found' };
  }
  const prefix = plan.schedule.slice(0, fromNo - 1);
  if (prefix.some(row => row.paid !== true)) return { ok: false, reason: 'installment_not_paid' };
  if (plan.schedule.slice(fromNo - 1).some(row => row.paid === true)) return { ok: false, reason: 'paid_after_target' };
  const replayed = replayThrough(plan, fromNo - 2, false);
  if (typeof replayed === 'string') return { ok: false, reason: replayed };
  const tail = amortizeTail(plan, makeTailSlots(plan, fromNo, toNo), replayed.balance);
  return { ok: true, value: withPlanProjection(plan, [...prefix, ...tail], plan.events) };
}

/**
 * Early close for `reapplyLoanMonthlyPaymentOverride`. `input` MUST be the in-progress plan whose
 * rows fromNo..installmentNo-1 already pay the override (not the original plan). Row `installmentNo`
 * pays exactly the remaining payoff — balance before it plus its interest, i.e. the same payoff
 * the failed future-edit just compared against, so it is <= the override — and the schedule is
 * truncated after it. Same final-row form as `amortizeTail` (principal = remaining balance).
 */
function closeScheduleAtRow(input: LoanMathPlan, installmentNo: number, paymentInput: unknown): LoanMathResult {
  const plan = normalisePlan(input);
  if (typeof plan === 'string') return { ok: false, reason: plan };
  const index = plan.schedule.findIndex(row => row.no === installmentNo);
  // index 0 is legal: preserve mode may close at the first re-applied row, including row 1
  if (index < 0) return { ok: false, reason: 'installment_not_found' };
  const before = replayThrough(plan, index - 1, true);
  if (typeof before === 'string') return { ok: false, reason: before };
  const target = plan.schedule[index];
  const interest = round2(before.balance * monthlyRateAt(plan, target.dueMonth));
  const payment = round2(before.balance + interest);
  const closing: LoanScheduleRow = {
    ...target,
    payment,
    principal: before.balance,
    interest,
    paid: false,
    paidAt: null,
    paidSource: null
  };
  const schedule = [...plan.schedule.slice(0, index), closing];
  // Only reached after editFutureLoanInstallment accepted `paymentInput` as a positive amount.
  const changedPayment = round2(toAmount(paymentInput as number | string));
  return { ok: true, value: { ...withPlanProjection(plan, schedule, plan.events), changedPayment } };
}

export function editFutureLoanInstallment(
  input: LoanMathPlan,
  installmentNo: number,
  paymentInput: unknown
): LoanMathResult {
  const plan = normalisePlan(input);
  if (typeof plan === 'string') return { ok: false, reason: plan };
  const index = plan.schedule.findIndex(row => row.no === installmentNo);
  if (index === -1) return { ok: false, reason: 'installment_not_found' };
  if (plan.schedule[index].paid === true) return { ok: false, reason: 'installment_not_paid' };
  if (plan.schedule.slice(index + 1).some(row => row.paid === true)) return { ok: false, reason: 'paid_after_target' };
  const amount = typeof paymentInput === 'number' || typeof paymentInput === 'string' ? toAmount(paymentInput) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: 'amount_invalid' };

  const before = replayThrough(plan, index - 1, true);
  if (typeof before === 'string') return { ok: false, reason: before };
  const target = plan.schedule[index];
  const interest = round2(before.balance * monthlyRateAt(plan, target.dueMonth));
  const payoff = round2(before.balance + interest);
  const actual = round2(amount);
  if (actual > payoff) return { ok: false, reason: 'amount_exceeds_payoff' };
  const tailCount = plan.schedule.length - index - 1;
  if (tailCount === 0 && actual !== payoff) return { ok: false, reason: 'last_installment_must_payoff' };
  const balance = round2(payoff - actual);
  if (balance <= 0 && tailCount > 0) return { ok: false, reason: 'payment_closes_before_term' };

  const edited: LoanScheduleRow = {
    ...target,
    payment: actual,
    principal: round2(actual - interest),
    interest,
    paid: false,
    paidAt: null,
    paidSource: null
  };
  const tail = amortizeTail(plan, plan.schedule.slice(index + 1), balance);
  const schedule = [...plan.schedule.slice(0, index), edited, ...tail];
  return { ok: true, value: { ...withPlanProjection(plan, schedule, plan.events), changedPayment: actual } };
}
