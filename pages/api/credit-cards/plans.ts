/**
 * API: /api/credit-cards/plans
 * จัดการแผนผ่อนชำระ (per-user, ไม่ผูกกับเดือน)
 * - GET    : รายการแผน กรองด้วย cardId / month / status ได้ (รวมกันได้)
 * - POST   : สร้างแผน + สร้างตารางผ่อนฝั่ง server
 * - PUT    : แก้ไขแผน (ตัวเลขแก้ได้เมื่อยังไม่มีงวดที่ชำระแล้วและไม่เคยปรับอัตราดอกเบี้ยเท่านั้น)
 * - PATCH  : ติ๊กสถานะชำระของงวด
 * - DELETE : ยกเลิกแผน (cancel) หรือลบถาวร (delete)
 *
 * ทุก handler: assertUserId → store (BR-CC-001)
 * cardId ของแผนต้องเป็นบัตรในเอกสารของผู้ใช้คนเดียวกัน มิฉะนั้น 404 — ห้าม fallback ไป lookup แบบ global
 * ห้ามเชื่อการคำนวณเงินจาก client: schedule / monthlyPayment / totalInterest / totalPayable
 * ที่ client ส่งมาถูกทิ้งทั้งหมด แล้วคำนวณใหม่ด้วย buildSchedule() เสมอ
 */

import crypto from 'crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { assertUserId } from '../../../src/shared/utils/backend/userRequest';
import { validateApiRequest } from '../../../src/shared/utils/backend/apiRequestValidation';
import { getUserCreditData, updateUserCreditData, type CreditData, type CreditPlan } from '../../../src/shared/utils/backend/creditCardStore';
import {
  validatePlanInput,
  buildSchedule,
  summarisePlan,
  resolvePlanStatus,
  buildInstallmentRowKey,
  MAX_ACTIVE_PLANS_PER_USER,
  PLAN_STATUS,
  isLoanCardType,
  getCurrentMonthKey,
  getPlanInstallmentTotal,
  round2,
  toAmount
} from '../../../src/shared/utils/creditCardUtils';
import { createLoanPlan } from '../../../src/shared/utils/backend/loanPlanFactory';
import { withAudit } from '../../../lib/auditedMutation';
import { rethrowIfTransientTransactionError } from '../../../src/shared/utils/backend/mongoTransactionErrors';
import {
  applyLoanMonthlyPaymentOverride,
  restoreLoanRowsFromPaymentEvents,
  type LoanMathPlan
} from '../../../src/shared/utils/loanPaymentMath';
import { projectLoanPlanForRead } from '../../../src/shared/utils/loanPaymentOverride';
import { loanMathFailureStatus } from '../../../src/shared/utils/backend/loanMathFailureStatus';

const FINANCIAL_PATCH_FIELDS = [
  'totalPrice',
  'months',
  'startMonth',
  'purchaseDate',
  'interestMode',
  'manualFeePerMonth',
  'annualRate',
  'calcMethod'
];

function generatePlanId() {
  return `ip_${crypto.randomBytes(6).toString('hex')}`;
}

function countPaidInstallments(plan: CreditPlan) {
  const schedule = Array.isArray(plan?.schedule) ? plan.schedule : [];
  return schedule.filter(row => row?.paid === true).length;
}

/**
 * P-1 R-12: paid-row write guards (PUT financial, DELETE mode 'delete') count rows un-paid by the O-3 bug as paid,
 * so a plan whose payment history the read view restores can't be rebuilt (composePlan drops loanPaymentEvents) or
 * hard-deleted. Plans without payment events are a no-op.
 */
function countPaidInstallmentsRestored(plan: CreditPlan) {
  const restored = restoreLoanRowsFromPaymentEvents(plan as LoanMathPlan);
  return countPaidInstallments(restored.restored ? { ...plan, schedule: restored.value.schedule } : plan);
}

function countRateRevisions(plan: CreditPlan) {
  return Array.isArray(plan?.rateRevisions) ? plan.rateRevisions.length : 0;
}

function countActivePlans(plans: CreditData['plans']) {
  return plans.filter(plan => plan?.status !== PLAN_STATUS.COMPLETED).length;
}

function validationFailure(errors: Record<string, string>) {
  return { status: 400, body: { error: 'ข้อมูลแผนผ่อนไม่ถูกต้อง', errors } };
}

/**
 * Applies `monthlyPaymentOverride` (BR-CC-044, I-3) to an in-flight loan plan before the single
 * existing write. On success, only `schedule` / `monthlyPayment` / `totalInterest` / `totalPayable`
 * are overwritten — `payoffAmount`, `changedPayment` and `loanPaymentEvents` from the helper's
 * result are not persisted. The validated user input X itself is stored as `monthlyPaymentOverride`
 * so later loan actions re-apply it — only when the plan has more than one row, because a one-row
 * plan is accepted without validating the amount (E-LPO-1), so its value must never be persisted.
 */
function applyMonthlyPaymentOverride(
  plan: CreditPlan,
  override: unknown
): { plan: CreditPlan } | { status: number; body: Record<string, unknown> } {
  const result = applyLoanMonthlyPaymentOverride(plan, override);
  if (!result.ok) {
    return { status: loanMathFailureStatus(result.reason), body: { error: result.reason } };
  }
  const eligible = Array.isArray(plan.schedule) && plan.schedule.length > 1;
  return {
    plan: {
      ...plan,
      schedule: result.value.schedule,
      monthlyPayment: result.value.monthlyPayment,
      totalInterest: result.value.totalInterest,
      totalPayable: result.value.totalPayable,
      ...(eligible ? { monthlyPaymentOverride: round2(toAmount(override as number | string)) } : {})
    }
  };
}

/** สร้างเอกสารแผนจากค่าที่ผ่าน validation แล้ว — ตารางผ่อนคำนวณที่ server เท่านั้น */
function composePlan(base: CreditPlan | null, value: ReturnType<typeof validatePlanInput>['value']): CreditPlan {
  const computed = buildSchedule({ ...value, calcMethod: value.calcMethod ?? undefined });
  const now = new Date().toISOString();
  return {
    id: base?.id || generatePlanId(),
    cardId: value.cardId,
    itemName: value.itemName,
    totalPrice: value.totalPrice,
    months: value.months,
    startMonth: value.startMonth,
    // purchaseDate ไม่บังคับย้อนหลังกับแผนเก่า — ใส่ key นี้เฉพาะตอนมีค่าจริง (ห้ามเขียน '' ทับ, F-5/AC-PD-23)
    ...(value.purchaseDate ? { purchaseDate: value.purchaseDate } : {}),
    interestMode: value.interestMode,
    manualFeePerMonth: value.manualFeePerMonth,
    annualRate: value.annualRate,
    calcMethod: value.calcMethod,
    monthlyPayment: computed.monthlyPayment,
    totalInterest: computed.totalInterest,
    totalPayable: computed.totalPayable,
    schedule: computed.schedule,
    // ป้องกันไว้: PUT ที่แก้ตัวเลขถูกบล็อกเมื่อมี rateRevisions แล้ว แต่ห้ามทิ้งประวัติเงียบ ๆ ถ้าถูกเรียกพร้อมค่านี้
    ...(Array.isArray(base?.rateRevisions) ? { rateRevisions: base.rateRevisions } : {}),
    status: PLAN_STATUS.ONGOING,
    cancelledAt: null,
    createdAt: base?.createdAt || now,
    updatedAt: now
  };
}

/** metadata ที่ ExpenseTable ใช้ตกแต่งแถว cci_ ของเดือนนั้น */
function buildMonthInstallmentItems(data: CreditData, month: string) {
  const cardById = new Map(data.cards.map(card => [card?.id, card]));
  const items: Array<Record<string, unknown>> = [];
  data.plans.forEach(plan => {
    const card = cardById.get(plan?.cardId);
    if (!card) return;
    (Array.isArray(plan.schedule) ? plan.schedule : []).forEach(row => {
      if (row?.dueMonth !== month) return;
      // แผนที่ยกเลิกแล้วเหลือเฉพาะงวดที่ชำระไปแล้ว (BR-CC-010)
      if (plan.status === PLAN_STATUS.CANCELLED && row.paid !== true) return;
      items.push({
        key: buildInstallmentRowKey(plan.id ?? '', row.no as number),
        planId: plan.id,
        cardId: card.id,
        cardName: card.name,
        cardColor: card.color,
        cardType: card.cardType,
        itemName: plan.itemName,
        no: row.no,
        dueMonth: row.dueMonth,
        months: getPlanInstallmentTotal(plan),
        payment: row.payment,
        paid: row.paid === true
      });
    });
  });
  return items;
}

async function handleGet(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const data = await getUserCreditData(userId);
  const cardId = typeof req.query.cardId === 'string' ? req.query.cardId.trim() : '';
  const month = typeof req.query.month === 'string' ? req.query.month.trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';

  let plans = data.plans;
  if (cardId) plans = plans.filter(plan => plan?.cardId === cardId);
  if (status) plans = plans.filter(plan => plan?.status === status);

  let summarised = plans.map(summarisePlan);

  if (month) {
    summarised = summarised
      .map(plan => {
        const row = (Array.isArray(plan.schedule) ? plan.schedule : [])
          .find(entry => entry?.dueMonth === month);
        if (!row) return null;
        return {
          ...plan,
          dueInstallment: {
            no: row.no,
            dueMonth: row.dueMonth,
            payment: row.payment,
            paid: row.paid === true
          }
        };
      })
      .filter((plan): plan is NonNullable<typeof plan> => plan !== null);

    // shape เดียวกับ creditCardAPI.getMonthInstallments() ที่ ExpenseTable ใช้
    return res.status(200).json({
      plans: summarised,
      items: buildMonthInstallmentItems(data, month)
    });
  }

  return res.status(200).json({ plans: summarised });
}

async function handlePost(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const input = req.body?.plan;
  if (!input || typeof input !== 'object') {
    return res.status(400).json({ error: 'plan payload required' });
  }
  const overridePresent = req.body?.monthlyPaymentOverride !== undefined;
  const monthlyPaymentOverride = req.body?.monthlyPaymentOverride;

  let savedPlan: CreditPlan | null = null;
  let failure: { status: number; body: Record<string, unknown> } | null = null;

  await updateUserCreditData(userId, (data) => {
    // หาบัตรก่อน validate เพราะเพดานงวด/วิธีคำนวณขึ้นกับประเภทบัตร (BR-CC-035)
    // ผลข้างเคียงที่ตั้งใจ: payload เสีย + cardId ไม่มีอยู่จริง ได้ 404 แทน 400 (N-1)
    const rawCardId = String(input.cardId ?? '').trim();
    const card = rawCardId ? data.cards.find(item => item?.id === rawCardId) : undefined;
    if (!card) {
      failure = rawCardId
        ? { status: 404, body: { error: 'card not found' } }
        : validationFailure(validatePlanInput(input, { requirePurchaseDate: true }).errors);
      return data;
    }
    // สินเชื่อหนึ่งก้อนมีตารางเดียว ไม่ว่าสถานะใด — ลบถาวรแผนที่ยังไม่ชำระแล้วจึงสร้างใหม่ได้ (BR-CC-034)
    if (isLoanCardType(card.cardType) && data.plans.some(plan => plan?.cardId === card.id)) {
      failure = { status: 409, body: { error: 'loan already has a schedule' } };
      return data;
    }
    // ค่างวดกำหนดเองใช้ได้เฉพาะแผนสินเชื่อ (BR-CC-044, I-3)
    if (overridePresent && !isLoanCardType(card.cardType)) {
      failure = { status: 400, body: { error: 'monthlyPaymentOverride requires a loan card' } };
      return data;
    }

    // แผนใหม่ต้องมีวันที่ซื้อเสมอ (BR-CC-024) — แผนเก่าที่ไม่มีค่านี้แก้ไขได้โดยไม่บังคับ (ดู handlePut)
    const { valid, errors, value } = validatePlanInput(input, { requirePurchaseDate: true, cardType: card.cardType });
    if (!valid) {
      failure = validationFailure(errors);
      return data;
    }
    if (countActivePlans(data.plans) >= MAX_ACTIVE_PLANS_PER_USER) {
      failure = {
        status: 409,
        body: { error: `เพิ่มแผนผ่อนที่ยังไม่จบได้สูงสุด ${MAX_ACTIVE_PLANS_PER_USER} แผน` }
      };
      return data;
    }

    if (isLoanCardType(card.cardType)) {
      const requestedNos = req.body?.paidInstallmentNos;
      if (requestedNos !== undefined
        && (!Array.isArray(requestedNos)
          || requestedNos.some((no: unknown) => !Number.isInteger(no))
          || new Set(requestedNos).size !== requestedNos.length)) {
        failure = { status: 400, body: { error: 'paidInstallmentNos must contain unique installment numbers' } };
        return data;
      }
      const paidNos = (requestedNos ?? []) as number[];
      const computed = buildSchedule({ ...value, calcMethod: value.calcMethod ?? undefined });
      const currentMonth = getCurrentMonthKey();
      const allowedNos = new Set(computed.schedule.filter(row => row.dueMonth <= currentMonth).map(row => row.no));
      if (paidNos.some(no => !allowedNos.has(no))) {
        failure = { status: 400, body: { error: 'paidInstallmentNos contains an installment that is not due' } };
        return data;
      }
      const loanPlan = createLoanPlan(value, paidNos);
      if (overridePresent) {
        const overrideResult = applyMonthlyPaymentOverride(loanPlan, monthlyPaymentOverride);
        if ('status' in overrideResult) {
          failure = overrideResult;
          return data;
        }
        savedPlan = overrideResult.plan;
      } else {
        savedPlan = loanPlan;
      }
    } else {
      savedPlan = composePlan(null, value);
    }
    return { ...data, plans: [...data.plans, savedPlan] };
  });

  const failureResponse = failure as { status: number; body: Record<string, unknown> } | null;
  if (failureResponse) return res.status(failureResponse.status).json(failureResponse.body);
  if (!savedPlan) throw new Error('Plan update completed without a saved plan');
  return res.status(200).json({ success: true, plan: summarisePlan(savedPlan) });
}

async function handlePut(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const planId = typeof req.body?.planId === 'string' ? req.body.planId.trim() : '';
  const patch = req.body?.patch;
  if (!planId || !patch || typeof patch !== 'object') {
    return res.status(400).json({ error: 'planId and patch required' });
  }

  const overridePresent = req.body?.monthlyPaymentOverride !== undefined;
  const monthlyPaymentOverride = req.body?.monthlyPaymentOverride;
  // ค่างวดกำหนดเองนับเป็นการแก้ตัวเลขทางการเงินของแผนเสมอ (BR-CC-044) — ต้องผ่าน guard เดียวกับงวดที่ชำระแล้ว/ปรับอัตราดอกเบี้ย
  const touchesFinancials = FINANCIAL_PATCH_FIELDS.some(field => patch[field] !== undefined) || overridePresent;
  let savedPlan: CreditPlan | null = null;
  let failure: { status: number; body: Record<string, unknown> } | null = null;
  // itemName-only: the response echoes the stored plan captured inside the updater, so it gets the read
  // projection explicitly (P-1 R-9) — only itemName/updatedAt are persisted
  let projectForResponse = false;
  let responseCardType: unknown;

  await updateUserCreditData(userId, (data) => {
    const index = data.plans.findIndex(plan => plan?.id === planId);
    if (index === -1) {
      failure = { status: 404, body: { error: 'plan not found' } };
      return data;
    }
    const existing = data.plans[index];
    const now = new Date().toISOString();

    if (!touchesFinancials) {
      const itemName = String(patch.itemName ?? '').trim();
      if (!itemName || itemName.length > 60) {
        failure = { status: 400, body: { error: 'กรุณาระบุชื่อสินค้า', errors: { itemName: 'กรุณาระบุชื่อสินค้า' } } };
        return data;
      }
      savedPlan = { ...existing, itemName, updatedAt: now };
      projectForResponse = true;
      responseCardType = data.cards.find(item => item?.id === existing.cardId)?.cardType;
      const plans = [...data.plans];
      plans[index] = savedPlan;
      return { ...data, plans };
    }

    // แผนที่เคยปรับอัตราดอกเบี้ยแล้วแก้ตัวเลขไม่ได้ — ตรวจก่อนงวดที่ชำระแล้ว (AC-LN-22, N-1)
    if (countRateRevisions(existing) > 0) {
      failure = { status: 409, body: { error: 'plan has rate revisions' } };
      return data;
    }

    // แผนที่มีงวดชำระแล้วถือว่าแก้ตัวเลขไม่ได้ (BR-CC-006) — นับงวดที่ restore ได้ด้วย (P-1 R-12)
    const installmentsPaid = countPaidInstallmentsRestored(existing);
    if (installmentsPaid > 0) {
      failure = { status: 409, body: { error: 'plan has paid installments', installmentsPaid } };
      return data;
    }

    const merged = { ...existing, ...patch };
    // หาบัตรปลายทาง (patch ย้าย cardId ได้) ก่อน validate เพื่อส่งประเภทบัตรต่อ (BR-CC-035)
    const targetCardId = String(merged.cardId ?? '').trim();
    const card = targetCardId ? data.cards.find(item => item?.id === targetCardId) : undefined;
    if (!card) {
      failure = targetCardId
        ? { status: 404, body: { error: 'card not found' } }
        : validationFailure(validatePlanInput(merged, { requirePurchaseDate: Boolean(existing?.purchaseDate) }).errors);
      return data;
    }
    // ย้ายแผนไปสินเชื่อที่มีตารางอยู่แล้วไม่ได้ — สินเชื่อหนึ่งก้อนมีตารางเดียว (BR-CC-034)
    if (isLoanCardType(card.cardType) && data.plans.some(plan => plan?.cardId === card.id && plan?.id !== existing.id)) {
      failure = { status: 409, body: { error: 'loan already has a schedule' } };
      return data;
    }
    // ค่างวดกำหนดเองใช้ได้เฉพาะแผนสินเชื่อ (BR-CC-044, I-3)
    if (overridePresent && !isLoanCardType(card.cardType)) {
      failure = { status: 400, body: { error: 'monthlyPaymentOverride requires a loan card' } };
      return data;
    }
    // บังคับ purchaseDate เฉพาะแผนที่มีค่านี้อยู่แล้ว — แผนเก่า (legacy, ไม่มี purchaseDate) แก้ไขได้โดยไม่ต้องกรอกย้อนหลัง (D-1, AC-PD-13/23)
    const { valid, errors, value } = validatePlanInput(merged, {
      requirePurchaseDate: Boolean(existing?.purchaseDate),
      cardType: card.cardType
    });
    if (!valid) {
      failure = validationFailure(errors);
      return data;
    }

    const composed = composePlan(existing, value);
    if (overridePresent) {
      const overrideResult = applyMonthlyPaymentOverride(composed, monthlyPaymentOverride);
      if ('status' in overrideResult) {
        failure = overrideResult;
        return data;
      }
      savedPlan = overrideResult.plan;
    } else {
      savedPlan = composed;
    }
    const plans = [...data.plans];
    plans[index] = savedPlan;
    return { ...data, plans };
  });

  const failureResponse = failure as { status: number; body: Record<string, unknown> } | null;
  if (failureResponse) return res.status(failureResponse.status).json(failureResponse.body);
  if (!savedPlan) throw new Error('Plan update completed without a saved plan');
  const responsePlan = projectForResponse ? projectLoanPlanForRead(savedPlan, responseCardType) : savedPlan;
  return res.status(200).json({ success: true, plan: summarisePlan(responsePlan) });
}

async function handlePatch(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const planId = typeof req.body?.planId === 'string' ? req.body.planId.trim() : '';
  const installmentNo = Number(req.body?.installmentNo);
  const paid = req.body?.paid === true || req.body?.paid === 'true';
  if (!planId || !Number.isFinite(installmentNo)) {
    return res.status(400).json({ error: 'planId and installmentNo required' });
  }

  let savedPlan: CreditPlan | null = null;
  let failure: { status: number; body: Record<string, unknown> } | null = null;

  await updateUserCreditData(userId, (data) => {
    const index = data.plans.findIndex(plan => plan?.id === planId);
    if (index === -1) {
      failure = { status: 404, body: { error: 'plan not found' } };
      return data;
    }
    const existing = data.plans[index];
    if (existing.status === PLAN_STATUS.CANCELLED) {
      failure = { status: 409, body: { error: 'plan is cancelled' } };
      return data;
    }
    const card = data.cards.find(item => item?.id === existing.cardId);

    const schedule = Array.isArray(existing.schedule) ? [...existing.schedule] : [];
    const rowIndex = schedule.findIndex(row => row?.no === installmentNo);
    if (rowIndex === -1) {
      failure = { status: 404, body: { error: 'installment not found' } };
      return data;
    }
    const loan = isLoanCardType(card?.cardType);
    // สินเชื่อเก็บประวัติการชำระผ่าน /api/credit-cards/loan-adjustments เท่านั้น — PATCH เดิมนี้ห้ามเปลี่ยน
    // paid ทั้ง 2 ทิศทางอีกต่อไป (fix1 §1) ไม่ใช่แค่กันการยกเลิก ไม่มีการสร้าง loanPaymentEvents จากที่นี่เลย
    if (loan) {
      failure = { status: 409, body: { error: 'loan_payment_immutable' } };
      return data;
    }
    if (schedule[rowIndex].paid === paid) {
      savedPlan = existing;
      return data;
    }
    const now = new Date().toISOString();

    schedule[rowIndex] = {
      ...schedule[rowIndex],
      paid,
      paidAt: paid ? now : null,
      paidSource: paid ? 'credit_card' : null
    };
    const nextPlan = {
      ...existing,
      schedule,
      updatedAt: now
    };
    savedPlan = { ...nextPlan, status: resolvePlanStatus(nextPlan) };

    const plans = [...data.plans];
    plans[index] = savedPlan;
    return { ...data, plans };
  });

  const failureResponse = failure as { status: number; body: Record<string, unknown> } | null;
  if (failureResponse) return res.status(failureResponse.status).json(failureResponse.body);
  if (!savedPlan) throw new Error('Plan update completed without a saved plan');
  return res.status(200).json({ success: true, plan: summarisePlan(savedPlan) });
}

async function handleDelete(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const planId = typeof req.body?.planId === 'string' ? req.body.planId.trim() : '';
  const mode = req.body?.mode === 'delete' ? 'delete' : 'cancel';
  if (!planId) {
    return res.status(400).json({ error: 'planId required' });
  }

  let failure: { status: number; body: Record<string, unknown> } | null = null;

  await updateUserCreditData(userId, (data) => {
    const index = data.plans.findIndex(plan => plan?.id === planId);
    if (index === -1) {
      failure = { status: 404, body: { error: 'plan not found' } };
      return data;
    }
    const existing = data.plans[index];

    if (mode === 'delete') {
      // ลบถาวรได้เฉพาะแผนที่ยังไม่เคยชำระงวดใดเลย (BR-CC-010) — นับงวดที่ restore ได้ด้วย (P-1 R-12)
      const installmentsPaid = countPaidInstallmentsRestored(existing);
      if (installmentsPaid > 0) {
        failure = {
          status: 409,
          body: { error: 'plan has paid installments — cancel it instead', installmentsPaid }
        };
        return data;
      }
      return { ...data, plans: data.plans.filter(plan => plan?.id !== planId) };
    }

    const plans = [...data.plans];
    plans[index] = {
      ...existing,
      status: PLAN_STATUS.CANCELLED,
      cancelledAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return { ...data, plans };
  });

  const failureResponse = failure as { status: number; body: Record<string, unknown> } | null;
  if (failureResponse) return res.status(failureResponse.status).json(failureResponse.body);
  return res.status(200).json({ success: true });
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  const userId = assertUserId(req, res);
  if (!userId) return;
  if (!validateApiRequest(req, res, 'credit-cards/plans')) return;

  try {
    if (req.method === 'GET') return await handleGet(req, res, userId);
    if (req.method === 'POST') return await handlePost(req, res, userId);
    if (req.method === 'PUT') return await handlePut(req, res, userId);
    if (req.method === 'PATCH') return await handlePatch(req, res, userId);
    if (req.method === 'DELETE') return await handleDelete(req, res, userId);
  } catch (error) {
    rethrowIfTransientTransactionError(error); // a credit_cards write conflict retries instead of 500ing (TD-H11)
    console.error('Installment plan API error:', error);
    return res.status(500).json({ error: 'ไม่สามารถจัดการแผนผ่อนชำระได้' });
  }

  res.setHeader('Allow', ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  return res.status(405).json({ error: 'Method not allowed' });
}

export default withAudit(handler, { source: 'credit_card_plans' });
