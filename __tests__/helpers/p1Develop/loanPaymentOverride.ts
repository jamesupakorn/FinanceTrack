// FROZEN copy of develop d4fe924 src/shared/utils/loanPaymentOverride.ts — the P-1 AC-P1-3 byte-identity oracle.
// Test-only reference; never import from src. Only the import paths were changed.
// loanPaymentOverride.ts
// ค่างวดที่ผู้ใช้กำหนดเอง (X, `monthlyPaymentOverride`) ที่เก็บไว้กับแผนสินเชื่อ (BR-CC-044 / ADR-038)
//
// โมดูลเดียวที่ประกอบ X เข้ากับตัวเขียนตารางสินเชื่อ (loan-adjustments / rate-revisions และ preview ใน dialog)
// ทุกฟังก์ชันเมื่อ override = null คืนผลเหมือนฟังก์ชันเดิมทุก byte — แผนที่ไม่มี X พฤติกรรมไม่เปลี่ยน
// ไม่มีสูตร amortization ใหม่ (ADR-038 §1): ใช้ editFutureLoanInstallment / amortizeTail ผ่าน loanPaymentMath เท่านั้น
//
// ต้อง client-safe (ไม่มี crypto / backend import) เพราะ LoanRateRevisionDialog และฟอร์มเรียกใช้ด้วย

import { isLoanCardType, round2, toAmount } from '../../../src/shared/utils/creditCardBasics';
import {
  buildSchedule,
  reviseEffectiveScheduleTail,
  type RevisableScheduleRow,
  type ReviseTailResult
} from '../../../src/shared/utils/creditCardAmortization';
import { validatePlanInput, type PlanLike } from '../../../src/shared/utils/creditCardRevolving';
import {
  applyLoanMonthlyPaymentOverride,
  correctLoanPayment,
  editFutureLoanInstallment,
  reapplyLoanMonthlyPaymentOverride,
  relevelLoanTail,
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

/**
 * B-A: ปรับอัตราตั้งแต่งวด k — ขั้นแรกเป็น level เดิม (reviseEffectiveScheduleTail) แล้วใช้ X ซ้ำกับงวด k..N
 * ภายในจำนวนแถวเดิม (ปิดเร็วขึ้น หรืองวดสุดท้ายเป็นก้อนใหญ่) · ปฏิเสธเฉพาะเมื่อ X <= ดอกเบี้ยงวด k
 * k = N (ปรับเฉพาะงวดสุดท้าย) คืนผล level เดิม ไม่ใช้ X และไม่ตรวจดอกเบี้ย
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
  const k = revision.fromInstallmentNo;
  const level = reviseEffectiveScheduleTail(
    { totalPrice: plan.totalPrice, schedule: plan.schedule },
    { fromInstallmentNo: k, annualRate: revision.newRate }
  );
  if (!level.ok || override === null) return level;
  if (k === level.schedule.length) return level;

  const storedRevisions = Array.isArray(plan.rateRevisions) ? plan.rateRevisions : [];
  const candidate: LoanMathPlan = {
    ...plan,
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
