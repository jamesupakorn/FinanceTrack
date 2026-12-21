// loanPaymentOverride.ts
// ค่างวดที่ผู้ใช้กำหนดเอง (X, `monthlyPaymentOverride`) ที่เก็บไว้กับแผนสินเชื่อ (BR-CC-044 / ADR-038)
//
// โมดูลเดียวที่ประกอบ X เข้ากับตัวเขียนตารางสินเชื่อ (loan-adjustments / rate-revisions และ preview ใน dialog)
// ทุกฟังก์ชันเมื่อ override = null และ drift = 0 (และไม่มีงวดที่ถูกยกเลิกชำระโดย O-3) คืนผลเหมือนฟังก์ชันเดิมทุก byte
// — แผนที่ไม่มี X พฤติกรรมไม่เปลี่ยน
// P-1: งวดที่ยังไม่ชำระตั้งราคาจากยอดที่ replay จากประวัติการชำระจริงเสมอ (working plan = restore R-12 → reconcile R-3)
// ทั้งตอนเขียน (loan-adjustments / rate-revisions) และตอนอ่าน (projectCreditDataForRead ใน creditCardStore) — ไม่ persist ตอนอ่าน
// ไม่มีสูตร amortization ใหม่ (ADR-038 §1): ใช้ editFutureLoanInstallment / amortizeTail ผ่าน loanPaymentMath เท่านั้น
//
// ต้อง client-safe (ไม่มี crypto / backend import) เพราะ LoanRateRevisionDialog และฟอร์มเรียกใช้ด้วย

import { isLoanCardType, PLAN_STATUS, round2, toAmount } from './creditCardBasics';
import {
  buildSchedule,
  reviseEffectiveScheduleTail,
  type RevisableScheduleRow,
  type ReviseTailResult
} from './creditCardAmortization';
import { resolvePlanStatus, validatePlanInput, type CardLike, type PlanLike } from './creditCardRevolving';
import {
  applyLoanMonthlyPaymentOverride,
  correctLoanPayment,
  editFutureLoanInstallment,
  getLoanReplayBalanceBefore,
  getLoanUnpaidTailDrift,
  reapplyLoanMonthlyPaymentOverride,
  relevelDriftingLoanTail,
  relevelLoanTail,
  restoreLoanRowsFromPaymentEvents,
  type LoanMathFailure,
  type LoanMathPlan,
  type LoanMathResult,
  type LoanMathSuccess
} from './loanPaymentMath';

export type LoanPaymentOverrideSource = 'stored' | 'inferred';

/** typeof number && finite && > 0 → round2(value); อย่างอื่นทั้งหมด (undefined, null, string, NaN, <= 0) → null */
export function readPlanMonthlyPaymentOverride(
  plan: { monthlyPaymentOverride?: unknown } | null | undefined
): number | null {
  const value = plan?.monthlyPaymentOverride;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return round2(value);
}

function isAbsentOrEmptyList(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

const COMPARED_ROW_KEYS = ['no', 'dueMonth', 'payment', 'principal', 'interest'] as const;

/**
 * แผนเก่าที่บันทึกก่อนมี field นี้: อนุมาน X จากตารางที่เก็บไว้ เฉพาะกรณีที่พิสูจน์ได้ (verified) เท่านั้น
 * เงื่อนไข: สินเชื่อ · N > 1 · ไม่มี field · ไม่มีงวดที่ชำระ · ไม่มี rateRevisions · ไม่มี loanPaymentEvents
 * แล้วสร้างตารางใหม่จากค่าที่เก็บไว้ + X' (= งวดที่ 1) ต้องได้ตารางเดิมทุกแถว ไม่งั้นถือว่าไม่มี override
 */
export function inferLegacyLoanPaymentOverride(plan: PlanLike, cardType: unknown): number | null {
  if (!plan || !isLoanCardType(cardType)) return null;
  const stored = Array.isArray(plan.schedule) ? plan.schedule : [];
  if (stored.length <= 1) return null;
  if (plan.monthlyPaymentOverride !== undefined) return null;
  if (stored.some(row => row?.paid === true)) return null;
  if (!isAbsentOrEmptyList(plan.rateRevisions) || !isAbsentOrEmptyList(plan.loanPaymentEvents)) return null;

  const firstPayment = stored[0]?.payment;
  const candidate = typeof firstPayment === 'number' || typeof firstPayment === 'string'
    ? round2(toAmount(firstPayment))
    : NaN;
  if (!Number.isFinite(candidate) || candidate <= 0) return null;

  const validated = validatePlanInput(plan as Parameters<typeof validatePlanInput>[0], { cardType });
  if (!validated.valid) return null;
  const fresh = buildSchedule({ ...validated.value, calcMethod: validated.value.calcMethod ?? undefined });
  if (candidate === fresh.schedule[0]?.payment) return null;

  const rebuilt = applyLoanMonthlyPaymentOverride({ ...validated.value, schedule: fresh.schedule }, candidate);
  if (!rebuilt.ok || rebuilt.value.schedule.length !== stored.length) return null;
  const reproduces = rebuilt.value.schedule.every((row, index) => {
    const original = stored[index] as Record<string, unknown> | undefined;
    return Boolean(original) && COMPARED_ROW_KEYS.every(key => original?.[key] === row[key]);
  });
  return reproduces ? candidate : null;
}

/** field ที่เก็บไว้ก่อน ไม่มีจึงใช้การอนุมานแบบ verified — null = แผนนี้ไม่มี override */
export function resolveLoanPaymentOverride(
  plan: PlanLike,
  cardType: unknown
): { amount: number; source: LoanPaymentOverrideSource } | null {
  const stored = readPlanMonthlyPaymentOverride(plan);
  if (stored !== null) return { amount: stored, source: 'stored' };
  const inferred = inferLegacyLoanPaymentOverride(plan, cardType);
  return inferred === null ? null : { amount: inferred, source: 'inferred' };
}

/** = max(schedule.length, months): ปลายระยะที่ set/clear ใช้ (OQ-B1 = option B) — correctLoanPayment ตอนไม่มีงวดค้างใช้ max(length, months, lastPaidIndex + 2) ซึ่งต่างจากนี้เฉพาะเมื่อชำระครบทุกแถวแล้ว (set/clear ปฏิเสธกรณีนั้นอยู่แล้ว) */
export function getLoanOverrideTermEnd(plan: LoanMathPlan): number {
  const length = Array.isArray(plan.schedule) ? plan.schedule.length : 0;
  const months = Number(plan.months);
  return Math.max(length, Number.isInteger(months) ? months : 0);
}

/** เลขงวดของแถวแรกที่ยังไม่ชำระ (1-based ตามตำแหน่ง) — null เมื่อชำระครบทุกแถว */
function firstUnpaidNo(schedule: readonly unknown[] | undefined): number | null {
  const rows = Array.isArray(schedule) ? schedule : [];
  const index = rows.findIndex(row => (row as { paid?: unknown } | null)?.paid !== true);
  return index === -1 ? null : index + 1;
}

/** B-B: งวด j = Y พอดี แล้วงวดหลัง j กลับไปใช้ X (ปิดเร็วหรือปรับงวดสุดท้ายตามปกติ) — X ที่เก็บไว้ไม่เปลี่ยน */
export function editFutureLoanInstallmentWithOverride(
  plan: LoanMathPlan,
  installmentNo: number,
  paymentInput: unknown,
  override: number | null
): LoanMathResult {
  const edited = editFutureLoanInstallment(plan, installmentNo, paymentInput);
  if (!edited.ok || override === null) return edited;
  if (installmentNo + 1 > edited.value.schedule.length) return edited;
  const reapplied = reapplyLoanMonthlyPaymentOverride(
    { ...plan, schedule: edited.value.schedule },
    installmentNo + 1,
    override,
    'preserve'
  );
  if (!reapplied.ok) return reapplied;
  return { ok: true, value: { ...reapplied.value, changedPayment: edited.value.changedPayment } };
}

/**
 * B-D: หลังแก้ยอดชำระ งวดที่ยังไม่ชำระกลับไปใช้ X ตั้งแต่งวดแรกที่ยังไม่ชำระ
 * ผลลัพธ์ไม่มี changedPayment (key set เดียวกับ correctLoanPayment) เพื่อไม่ให้ spread ของ route เขียน key ใหม่
 */
export function correctLoanPaymentWithOverride(
  plan: LoanMathPlan,
  installmentNo: number,
  deltaInput: unknown,
  correctionEventId: string,
  recordedAt: string,
  legacyPaymentEventId: string,
  override: number | null
): LoanMathResult {
  const corrected = correctLoanPayment(plan, installmentNo, deltaInput, correctionEventId, recordedAt, legacyPaymentEventId);
  if (!corrected.ok || override === null) return corrected;
  const fromNo = firstUnpaidNo(corrected.value.schedule);
  if (fromNo === null) return corrected;
  const reapplied = reapplyLoanMonthlyPaymentOverride(
    { ...plan, schedule: corrected.value.schedule, loanPaymentEvents: corrected.value.loanPaymentEvents },
    fromNo,
    override,
    'preserve'
  );
  if (!reapplied.ok) return reapplied;
  const value: LoanMathSuccess = { ...reapplied.value };
  delete value.changedPayment;
  return { ok: true, value };
}

/** ตรวจร่วมของ set/clear: ต้องมีงวดค้างอย่างน้อย 2 งวด (งวดสุดท้ายงวดเดียวต้องเป็นยอดปิดอยู่แล้ว) */
function overrideTailStart(plan: LoanMathPlan): { ok: true; fromNo: number } | { ok: false; reason: LoanMathFailure } {
  const rows = Array.isArray(plan.schedule) ? plan.schedule : [];
  const unpaidCount = rows.filter(row => (row as { paid?: unknown } | null)?.paid !== true).length;
  if (unpaidCount === 0) return { ok: false, reason: 'no_unpaid_installment' };
  if (unpaidCount === 1) return { ok: false, reason: 'last_installment_must_payoff' };
  const fromNo = firstUnpaidNo(rows);
  return fromNo === null ? { ok: false, reason: 'no_unpaid_installment' } : { ok: true, fromNo };
}

/** B-E set: ปรับงวดที่ค้างให้เท่ากันตามระยะสัญญา (ถึง max(N, months)) แล้วใช้ X ใหม่ — ปิดเร็วตรงงวดที่ X ปิดยอดได้ */
export function setLoanPaymentOverride(plan: LoanMathPlan, paymentInput: unknown): LoanMathResult {
  const start = overrideTailStart(plan);
  if (!start.ok) return start;
  const amount = typeof paymentInput === 'number' || typeof paymentInput === 'string' ? toAmount(paymentInput) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: 'amount_invalid' };
  const base = relevelLoanTail(plan, start.fromNo, getLoanOverrideTermEnd(plan));
  if (!base.ok) return base;
  return reapplyLoanMonthlyPaymentOverride({ ...plan, schedule: base.value.schedule }, start.fromNo, paymentInput, 'user_set');
}

/** B-E clear: งวดที่ค้างกลับเป็นค่างวดเท่ากันตามระยะสัญญา (ถึง max(N, months)) */
export function clearLoanPaymentOverride(plan: LoanMathPlan): LoanMathResult {
  const start = overrideTailStart(plan);
  if (!start.ok) return start;
  return relevelLoanTail(plan, start.fromNo, getLoanOverrideTermEnd(plan));
}

export type LoanRateRevisionInput = {
  fromInstallmentNo: number;
  effectiveMonth: string;
  previousRate: number;
  newRate: number;
};

export type ReviseLoanRateWithOverrideResult<Row extends RevisableScheduleRow> =
  | ReviseTailResult<Row>
  | { ok: false; reason: 'override_below_interest' | LoanMathFailure };

export type ReconcileLoanUnpaidTailResult = { reconciled: false } | { reconciled: true; value: LoanMathSuccess };

/**
 * P-1 R-3: เมื่อ Σ principal ของงวดที่ยังไม่ชำระ ≠ ยอดที่ replay ได้ B(f) (getLoanUnpaidTailDrift !== 0, ไม่มี tolerance)
 * ปรับงวด f..N ใหม่แบบเท่ากันจาก B(f) (relevelLoanTail, จำนวนแถวเดิม) แล้วใช้ X ซ้ำ ('preserve') เมื่อมีและ f < N
 * ไม่ทำ (reconciled: false) เมื่อไม่ drift · B(f) <= 0 · ขั้นใดล้มเหลว · หรือผลลัพธ์ยัง drift อยู่ (step 4a — idempotent)
 * งวดก่อน f คงค่าเดิม · ไม่มี changedPayment · pure ไม่มี Date ไม่แก้ input · ไม่มีสูตรใหม่ (ADR-038 §1)
 * ไม่ทำ restore (R-12) เอง — ใช้ withReconciledLoanTail เพื่อได้ working plan
 */
export function reconcileLoanUnpaidTail(plan: LoanMathPlan, override: number | null): ReconcileLoanUnpaidTailResult {
  const base = relevelDriftingLoanTail(plan);
  if (!base) return { reconciled: false };
  let value: LoanMathSuccess = base.value;
  if (override !== null && base.fromNo < base.value.schedule.length) {
    const reapplied = reapplyLoanMonthlyPaymentOverride(
      { ...plan, schedule: base.value.schedule },
      base.fromNo,
      override,
      'preserve'
    );
    if (!reapplied.ok) return { reconciled: false };
    value = reapplied.value;
  }
  if (getLoanUnpaidTailDrift({ ...plan, schedule: value.schedule }) !== 0) return { reconciled: false };
  const result: LoanMathSuccess = { ...value };
  delete result.changedPayment;
  return { reconciled: true, value: result };
}

/**
 * P-1 "working plan": restore (R-12) แล้ว reconcile (R-3) — คืน `plan` ตัวเดิม (reference เดียวกัน) เมื่อไม่มีอะไรเปลี่ยน
 * เปลี่ยนเฉพาะ `schedule` (totals / status เป็นหน้าที่ของผู้เรียก)
 */
export function withReconciledLoanTail<P extends LoanMathPlan>(plan: P, override: number | null): P {
  const restored = restoreLoanRowsFromPaymentEvents(plan);
  const base: P = restored.restored ? { ...plan, schedule: restored.value.schedule } : plan;
  const reconciled = reconcileLoanUnpaidTail(base, override);
  return reconciled.reconciled ? { ...base, schedule: reconciled.value.schedule } : base;
}

/** key set ที่ action ของ override persist — projection เปลี่ยนเฉพาะ key เหล่านี้ (+ status เมื่อ restore) */
function withProjectedTotals(plan: PlanLike, value: LoanMathSuccess): PlanLike {
  return {
    ...plan,
    schedule: value.schedule as PlanLike['schedule'],
    monthlyPayment: value.monthlyPayment,
    totalInterest: value.totalInterest,
    totalPayable: value.totalPayable
  };
}

/**
 * P-1 R-9: มุมมองตอนอ่านของแผนสินเชื่อ — restore (R-12) แล้ว reconcile (R-3) โดยไม่ persist
 * คืน `plan` ตัวเดิมสำหรับแผนที่ไม่ใช่สินเชื่อ · ยกเลิกแล้ว · ไม่ drift และไม่มีงวดที่ต้อง restore
 * ตรวจ drift ก่อนเสมอ — แผน drift 0 ไม่เคยเรียก resolveLoanPaymentOverride (การอนุมาน X มีต้นทุนสูง)
 * ไม่ throw: ข้อผิดพลาดใด ๆ คืนแผนที่เก็บไว้ · อ่านเฉพาะ field ที่เก็บไว้ ไม่มีค่าจาก client
 */
export function projectLoanPlanForRead(plan: PlanLike, cardType: unknown): PlanLike {
  if (!plan || !isLoanCardType(cardType) || plan.status === PLAN_STATUS.CANCELLED) return plan;
  try {
    const restored = restoreLoanRowsFromPaymentEvents(plan as LoanMathPlan);
    const base: PlanLike = restored.restored ? { ...plan, schedule: restored.value.schedule as PlanLike['schedule'] } : plan;
    const restoredView = (): PlanLike => {
      if (!restored.restored) return plan;
      const view = withProjectedTotals(plan, restored.value);
      return { ...view, status: resolvePlanStatus(view) };
    };
    const drift = getLoanUnpaidTailDrift(base as LoanMathPlan);
    if (drift === null || drift === 0) return restoredView();
    const override = resolveLoanPaymentOverride(base, cardType)?.amount ?? null;
    const reconciled = reconcileLoanUnpaidTail(base as LoanMathPlan, override);
    if (!reconciled.reconciled) return restoredView();
    const view = withProjectedTotals(plan, reconciled.value);
    return restored.restored ? { ...view, status: resolvePlanStatus(view) } : view;
  } catch {
    return plan;
  }
}

/**
 * P-1 R-9: ใช้ projectLoanPlanForRead กับทุกแผน — คืน `data` ตัวเดิมเมื่อไม่มีแผนใดเปลี่ยน
 * (แผนที่ไม่เปลี่ยนคง reference เดิม) · generic เพื่อไม่ต้อง import type CreditData ของ backend
 */
export function projectCreditDataForRead<D extends { cards: CardLike[]; plans: PlanLike[] }>(data: D): D {
  const cardTypeById = new Map<unknown, unknown>();
  for (const card of data.cards) {
    if (card && !cardTypeById.has(card.id)) cardTypeById.set(card.id, card.cardType);
  }
  let changed = false;
  const plans = data.plans.map(plan => {
    const projected = projectLoanPlanForRead(plan, plan ? cardTypeById.get(plan.cardId) : undefined);
    if (projected !== plan) changed = true;
    return projected;
  });
  return changed ? { ...data, plans } : data;
}

/**
 * B-A: ปรับอัตราตั้งแต่งวด k — ขั้นแรกเป็น level เดิม (reviseEffectiveScheduleTail) แล้วใช้ X ซ้ำกับงวด k..N
 * ภายในจำนวนแถวเดิม (ปิดเร็วขึ้น หรืองวดสุดท้ายเป็นก้อนใหญ่) · ปฏิเสธเฉพาะเมื่อ X <= ดอกเบี้ยงวด k
 * k = N (ปรับเฉพาะงวดสุดท้าย) คืนผล level เดิม ไม่ใช้ X และไม่ตรวจดอกเบี้ย
 * P-1 R-4: ทำงานบน working plan (withReconciledLoanTail) และตั้งราคาส่วนท้ายจากยอด replay B(k)
 * (openingBalance) แทน totalPrice − Σ principal — reconcile อยู่ในฟังก์ชันนี้เพราะ route และ preview ใน dialog
 * ใช้ร่วมกัน (preview == save) · ต้องมี months / startMonth / annualRate / events ไม่งั้นได้ invalid_plan (N-6)
 */
export function reviseLoanRateWithOverride<Row extends RevisableScheduleRow>(
  plan: {
    totalPrice: number | string;
    schedule: readonly Row[];
    annualRate?: unknown;
    rateRevisions?: unknown;
    loanPaymentEvents?: unknown;
    months?: unknown;
    startMonth?: unknown;
  },
  revision: LoanRateRevisionInput,
  override: number | null
): ReviseLoanRateWithOverrideResult<Row> {
  const working = withReconciledLoanTail(plan, override);
  const rows = working.schedule;
  const k = revision.fromInstallmentNo;
  // checked before any replay (R-4 step 2) — out_of_range is reachable when the reconcile with X closed the
  // schedule before row k; paid_in_tail when the R-12 restore marked row >= k paid again
  if (!Number.isInteger(k) || k < 1 || k > rows.length) return { ok: false, reason: 'out_of_range' };
  if (rows.some(row => row.no >= k && row.paid === true)) return { ok: false, reason: 'paid_in_tail' };
  const opening = getLoanReplayBalanceBefore(working, k);
  if (!opening.ok) return { ok: false, reason: opening.reason };
  const level = reviseEffectiveScheduleTail(
    { totalPrice: plan.totalPrice, schedule: rows },
    { fromInstallmentNo: k, annualRate: revision.newRate, openingBalance: opening.balance }
  );
  if (!level.ok || override === null) return level;
  if (k === level.schedule.length) return level;

  const storedRevisions = Array.isArray(plan.rateRevisions) ? plan.rateRevisions : [];
  const candidate: LoanMathPlan = {
    ...working,
    annualRate: revision.newRate,
    schedule: level.schedule,
    rateRevisions: [
      ...storedRevisions,
      { effectiveMonth: revision.effectiveMonth, previousRate: revision.previousRate, newRate: revision.newRate }
    ]
  };
  const reapplied = reapplyLoanMonthlyPaymentOverride(candidate, k, override, 'preserve');
  if (!reapplied.ok) return { ok: false, reason: reapplied.reason };
  const revisedRow = reapplied.value.schedule[k - 1];
  if (!revisedRow || round2(override) <= revisedRow.interest) return { ok: false, reason: 'override_below_interest' };
  return {
    ok: true,
    schedule: reapplied.value.schedule as Array<Row>,
    monthlyPayment: revisedRow.payment,
    totalInterest: reapplied.value.totalInterest,
    totalPayable: reapplied.value.totalPayable
  };
}
