/**
 * API: /api/credit-cards/revolving
 * จัดการยอดใช้จ่ายหมุนเวียนของบัตร (per-card per-month, เก็บแบบ sparse)
 * - GET    : cycle ที่ derive แล้ว กรองด้วย cardId / month ได้
 *            `basis=1` (+ cardId + month): เพิ่ม paymentBasis (derive) ให้แถวของเดือนนั้นเท่านั้น สำหรับพรีวิว
 *            ดอกเบี้ยรายวันของ dialog (spec PP-9) · ไม่ส่ง basis = response เหมือนเดิมทุกไบต์
 * - POST   : ถูกถอดแล้ว — คืน 400 `newSpend_removed` เสมอ (spec-credit-card-spend §4.2 / Q1)
 *            ยอดใช้จ่ายของเดือนมาจากรายการไม่ผ่อน /api/credit-cards/spend-items (SPEND-2)
 * - PATCH  : บันทึกการตัดสินใจชำระ ('full' | 'minimum' | 'partial' | null) และ/หรือแคชแบคของเดือน (cashbackAmount)
 *            แบบ partial-merge: เขียนเฉพาะ key ที่ส่งมา — PATCH แคชแบคอย่างเดียวไม่แตะ paymentAction /
 *            paidAt / paidSource / newSpend / paymentAmount / paymentDate / interestMethod; คำขอที่ไม่มีทั้งสอง key
 *            = ล้าง paymentAction แบบเดิม; cashbackAmount ว่าง ('' / null) = ไม่เปลี่ยนค่าที่เก็บไว้ (BR-CC-032)
 *            แคชแบคเข้าได้ทาง PATCH เท่านั้น · cycle ที่ PATCH สร้างใหม่ไม่มี newSpend แล้ว (อ่านเป็น 0)
 *            spec PP-4/PP-5: minimum/partial ต้องมี paymentDate (partial ต้องมี paymentAmount ด้วย) ตรวจด้วย
 *            validateRevolvingPayment บนสายที่ rebuild จากข้อมูลที่เก็บไว้ (หลังใช้แคชแบคของคำขอเดียวกัน, OQ-PP-10)
 *            มี action เดิมแล้ว + ขอ action/ยอด/วันที่ที่ต่าง = 409 undo_required · คำขอเดิมซ้ำ = 200 ไม่เขียน
 *            ตรวจกับ snapshot ก่อนเรียก updateUserCreditData (ไม่ bump updatedAt เมื่อปฏิเสธ/no-op, H-1)
 *            ยกเลิก (null) = ลบ key paymentAmount/paymentDate/interestMethod (ไม่เขียน null, H-2)
 * - DELETE : ลบ cycle ที่เก็บไว้ของเดือนนั้น (เดือนถัด ๆ ไป derive ใหม่เอง)
 *
 * ทุก handler: assertUserId → store เท่านั้น ไม่มีข้อยกเว้น (BR-CC-001)
 * การค้นหา cardId ทำภายในเอกสารของผู้ใช้คนนั้นเสมอ บัตรของผู้ใช้อื่นจึงได้ 404
 * ห้ามลอกแบบ fallback { userId: { $exists: false } } จาก monthly_expense.js มาใช้ที่นี่
 *
 * ⚠ server เป็นเจ้าของการคำนวณเงินทั้งหมด (BR-CC-013 / ADR-011)
 *   client ส่ง carriedBalance / totalDue / minPaymentDue / interest / closingBalance /
 *   amountDue / paidAmount มาก็ไม่มีผล — โค้ดนี้ไม่เคยอ่านฟิลด์เหล่านั้นเลย
 *   ที่เก็บจริงมีแค่ { id, cardId, month, newSpend, cashbackAmount, paymentAction, paidAt, paidSource,
 *   paymentAmount?, paymentDate?, interestMethod?, createdAt, updatedAt } — cashbackAmount ไม่มีในแถวที่ POST
 *   สร้าง/แถวเก่า (อ่านเป็น 0, BR-CC-028) · paymentAmount ของ minimum = m ของ server เสมอ (ไม่อ่านจาก client)
 */

import crypto from 'crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { assertUserId } from '../../../src/shared/utils/backend/userRequest';
import { validateApiRequest } from '../../../src/shared/utils/backend/apiRequestValidation';
import { getUserCreditData, updateUserCreditData, type CreditData } from '../../../src/shared/utils/backend/creditCardStore';
import {
  buildRevolvingRowKey,
  summariseRevolving,
  isValidPaymentAction,
  isValidCashbackAmount,
  isRevolvingChainTruncated,
  getCurrentMonthKey,
  round2,
  toAmount,
  isLoanCardType,
  MAX_REVOLVING_CYCLES_PER_CARD
} from '../../../src/shared/utils/creditCardUtils';
import {
  buildRevolvingCyclesForData,
  collectRevolvingPurchases,
  normaliseCardDefaults,
  type CardLike
} from '../../../src/shared/utils/creditCardRevolving';
import {
  buildRevolvingPaymentBasis,
  buildRevolvingPaymentErrorDetail,
  buildRevolvingPaymentFields,
  compareRevolvingPaymentRequest,
  omitRevolvingPaymentKeys,
  validateRevolvingPayment
} from '../../../src/shared/utils/revolvingDailyInterest';
import { toBangkokDateKey } from '../../../src/shared/utils/savingsLedger';
import { withAudit } from '../../../lib/auditedMutation';
import { rethrowIfTransientTransactionError } from '../../../src/shared/utils/backend/mongoTransactionErrors';

const MONTH_KEY_RE = /^\d{4}-\d{2}$/;

const hasOwn = (object: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(object, key);

function generateCycleId() {
  return `rc_${crypto.randomBytes(6).toString('hex')}`;
}

/** จำนวน cycle ที่เก็บจริงของบัตรใบหนึ่ง — ใช้บังคับเพดาน (BR-CC-018) */
function countStoredCycles(cycles: CreditData['cycles'], cardId: string) {
  return cycles.filter(cycle => cycle?.cardId === cardId).length;
}

/** normalise ค่าเดือนเป้าหมาย — ใช้ก่อน buildCardChains() เสมอ (เดิมทำอยู่ใน materialise()) */
function resolveTargetMonth(throughMonth: string | undefined): string {
  return throughMonth && MONTH_KEY_RE.test(throughMonth) ? throughMonth : getCurrentMonthKey();
}

/**
 * สร้างสายยอดหมุนเวียนของ "ทุกบัตร" ในเอกสาร ณ เดือนเป้าหมายเดียว (ไม่กรอง cardId)
 * เรียก buildRevolvingCycles() ครั้งเดียวต่อบัตร แล้วให้ materialise()/summariseAll() ใช้ร่วมกัน
 * แทนที่จะต่างคนต่างเรียกซ้ำด้วย asOfMonth เดียวกัน
 * @returns {Map<string, array>} cardId → chain
 */
function buildCardChains(data: CreditData, asOfMonth: string) {
  const map = new Map<string, ReturnType<typeof buildRevolvingCyclesForData>>();
  data.cards.forEach(card => {
    // ส่ง spendItems ด้วยเสมอ — newSpend ของเดือนที่มีรายการ = ผลรวมรายการ (SPEND-2)
    map.set(card.id ?? '', buildRevolvingCyclesForData(card, data, { throughMonth: asOfMonth }));
  });
  return map;
}

/**
 * materialise สายยอดหมุนเวียนของทุกบัตร (หรือบัตรเดียวเมื่อระบุ cardId)
 * ตกแต่งด้วยชื่อ/สี/คีย์แถวของบัตร เพื่อให้ ExpenseTable ใช้ตกแต่งแถว ccr_ ได้ในคำขอเดียว
 * การตกแต่งทำที่ชั้น API เท่านั้น buildRevolvingCycles() ยังคงเป็น pure function ตามเดิม
 * @param {Map<string, array>} cardChains - จาก buildCardChains(data, asOfMonth)
 * @returns {{cycles: array, truncated: boolean}}
 */
function materialise(
  data: CreditData,
  cardChains: ReturnType<typeof buildCardChains>,
  { cardId = '', month = '' }: { cardId?: string; month?: string } = {}
) {
  const cards = cardId ? data.cards.filter(card => card?.id === cardId) : data.cards;

  let truncated = false;
  const cycles: Array<ReturnType<typeof buildRevolvingCyclesForData>[number] & {
    key: string;
    cardName: string;
    cardColor: string;
    cardDueDay: number | string | undefined;
  }> = [];
  cards.forEach(card => {
    const chain = cardChains.get(card.id ?? '') || [];
    if (isRevolvingChainTruncated(chain)) truncated = true;
    chain.forEach(cycle => {
      if (month && cycle.month !== month) return;
      cycles.push({
        ...cycle,
        key: buildRevolvingRowKey(card.id ?? ''),
        cardName: String(card.name ?? ''),
        cardColor: String(card.color ?? ''),
        cardDueDay: card.dueDay
      });
    });
  });

  return { cycles, truncated };
}

/**
 * ยอดรวมของทุกบัตร ณ เดือนหนึ่ง — คำนวณจากสายที่ materialise แล้วเท่านั้น
 * @param {Map<string, array>} cardChains - จาก buildCardChains(data, asOfMonth), ครอบทุกบัตรเสมอ
 *   (ไม่กรอง cardId — summariseAll ต้องรวมทุกบัตรเสมอ แม้ materialise() จะถูกกรองด้วย cardId ก็ตาม)
 */
function summariseAll(data: CreditData, asOfMonth: string, cardChains: ReturnType<typeof buildCardChains>) {
  const totals = data.cards.reduce<{ outstanding: number; due: number; minDue: number; carryForward: number }>((acc, card) => {
    const chain = cardChains.get(card.id ?? '') || [];
    const summary = summariseRevolving(chain, { asOfMonth });
    acc.outstanding += summary.outstanding;
    acc.due += summary.due;
    acc.minDue += summary.minDue;
    acc.carryForward += summary.carryForward;
    return acc;
  }, { outstanding: 0, due: 0, minDue: 0, carryForward: 0 });

  return {
    outstanding: round2(totals.outstanding),
    due: round2(totals.due),
    minDue: round2(totals.minDue),
    carryForward: round2(totals.carryForward)
  };
}

/**
 * บัตรใบนี้อยู่ในเอกสารของผู้ใช้คนนี้จริงหรือไม่ — ตรวจก่อนเข้า updateUserCreditData
 *
 * updateUserCreditData() bump `updatedAt` ทุกครั้งที่ถูกเรียก แม้ updater จะคืนค่าเดิม
 * การเช็คสิทธิ์ก่อนจึงทำให้ cardId ของผู้ใช้อื่นได้ 404 โดยไม่แตะเอกสารของใครเลย (AC-36)
 * ตัว updater ยังเช็คซ้ำภายใน transaction อยู่ดี ความถูกต้องจึงไม่ได้พึ่งการเช็คนี้เพียงลำพัง
 * คืนบัตรที่พบ (หรือ null) เพื่อให้ผู้เรียกตรวจประเภทบัตรได้โดยไม่ต้องอ่านเอกสารซ้ำ
 */
async function findOwnedCard(userId: string, cardId: string) {
  const data = await getUserCreditData(userId);
  return data.cards.find(card => card?.id === cardId) ?? null;
}

/** สายของบัตรใบเดียวหลังการเขียน — ใช้เป็น response ของ POST/PATCH/DELETE */
async function respondWithCardChain(res: NextApiResponse, data: CreditData, cardId: string, asOfMonth: string) {
  const targetMonth = resolveTargetMonth(asOfMonth);
  const cardChains = buildCardChains(data, targetMonth);
  const { cycles, truncated } = materialise(data, cardChains, { cardId });
  return res.status(200).json({
    success: true,
    cycles,
    truncated,
    summary: summariseAll(data, targetMonth, cardChains)
  });
}

async function handleGet(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const data = await getUserCreditData(userId);
  const cardId = typeof req.query.cardId === 'string' ? req.query.cardId.trim() : '';
  const month = typeof req.query.month === 'string' ? req.query.month.trim() : '';

  // cardId ที่ไม่ใช่ของผู้ใช้คนนี้ → 404 ไม่ตกไป lookup แบบ global เด็ดขาด (BR-CC-001)
  if (cardId && !data.cards.some(card => card?.id === cardId)) {
    return res.status(404).json({ error: 'card not found' });
  }

  const asOfMonth = MONTH_KEY_RE.test(month) ? month : getCurrentMonthKey();
  const cardChains = buildCardChains(data, asOfMonth);
  const { cycles, truncated } = materialise(data, cardChains, { cardId, month });

  // PP-9: opt-in เท่านั้น — สายเดียวกับที่ PATCH ใช้ตรวจ (throughMonth = month, H-11) จึงพรีวิว == ผลบันทึก
  const wantsBasis = req.query.basis === '1' && Boolean(cardId) && MONTH_KEY_RE.test(month);
  const basisCard = wantsBasis ? data.cards.find(card => card?.id === cardId) : undefined;
  const responseCycles = basisCard && !isLoanCardType(basisCard.cardType)
    ? cycles.map(cycle => (cycle.month === month
      ? { ...cycle, paymentBasis: buildPaymentBasisFor(data, basisCard, month, cycle, requestToday()) }
      : cycle))
    : cycles;

  return res.status(200).json({
    cycles: responseCycles,
    truncated,
    summary: summariseAll(data, asOfMonth, cardChains)
  });
}

/** วันที่ Asia/Bangkok ของ request ('YYYY-MM-DD') — เรียกครั้งเดียวต่อ request แล้วส่งต่อ (H-3) */
function requestToday(): string {
  return toBangkokDateKey(new Date()) ?? '';
}

type ChainRow = ReturnType<typeof buildRevolvingCyclesForData>[number];

/** preview basis ของรอบ month จากแถวของสาย (throughMonth = month) และรายการซื้อของรอบนั้น (PP-9) */
function buildPaymentBasisFor(data: CreditData, card: CardLike, month: string, row: ChainRow | null, today: string) {
  return buildRevolvingPaymentBasis({
    annualRate: normaliseCardDefaults(card).annualRate,
    statementDay: card.statementDay,
    month,
    row,
    purchases: collectRevolvingPurchases(card.id ?? '', data.spendItems, month),
    today
  });
}

type PatchIntent = {
  cardId: string;
  month: string;
  applyAction: boolean;
  paymentAction: 'full' | 'minimum' | 'partial' | null;
  applyCashback: boolean;
  cashbackAmount: number | undefined;
  paymentAmount: unknown;
  paymentDate: unknown;
  today: string;
};

type PatchDecision =
  | { kind: 'fail'; status: number; body: Record<string, unknown> }
  | { kind: 'noop' }
  | { kind: 'write'; data: CreditData };

/**
 * ตัดสิน PATCH หนึ่งครั้งบนข้อมูลชุดหนึ่ง (ฟังก์ชันล้วน) — ใช้ทั้งกับ snapshot ก่อนเขียน และซ้ำในตัว updater (H-1)
 * ลำดับ: บัตร → ยกเลิกก่อน (undo_required / คำขอเดิมซ้ำ) → เพดาน cycle → PP-4 → เขียน
 * OQ-PP-10: ตรวจ PP-4 กับยอดหลังใช้แคชแบคของคำขอเดียวกัน · แคชแบคยังถูกเขียนแม้ส่วน action เป็นคำขอเดิมซ้ำ
 */
function decidePatch(data: CreditData, intent: PatchIntent, now: string): PatchDecision {
  const { cardId, month, applyAction, paymentAction, applyCashback, cashbackAmount } = intent;
  const card = data.cards.find(item => item?.id === cardId);
  if (!card) return { kind: 'fail', status: 404, body: { error: 'card not found' } };

  const index = data.cycles.findIndex(cycle => cycle?.cardId === cardId && cycle?.month === month);
  const stored = index === -1 ? null : data.cycles[index];
  const storedAction = stored && isValidPaymentAction(stored.paymentAction) ? (stored.paymentAction ?? null) : null;

  // ยกเลิกก่อน (PP-4): action เดิมที่ไม่ใช่ null + คำขอ action ที่ไม่ใช่ null
  let writeAction = applyAction;
  if (applyAction && paymentAction !== null && stored && storedAction !== null) {
    const comparison = compareRevolvingPaymentRequest(stored, {
      action: paymentAction,
      paymentAmount: intent.paymentAmount,
      paymentDate: intent.paymentDate
    });
    if (comparison === 'differs') {
      return {
        kind: 'fail',
        status: 409,
        body: { error: 'undo_required', message: 'บันทึกการชำระยอดหมุนเวียนของรอบนี้แล้ว — กดยกเลิกการชำระก่อน แล้วบันทึกใหม่' }
      };
    }
    // คำขอเดิมซ้ำ: ไม่เขียนส่วน action (ไม่ bump updatedAt ถ้าไม่มีอะไรอื่นให้เขียน)
    writeAction = false;
  }
  if (!writeAction && !applyCashback) return { kind: 'noop' };

  // เดือนที่มีแต่ยอดยกมา (ยังไม่เคยบันทึก) ต้องกดชำระได้ → สร้าง cycle ใหม่โดยไม่เขียน newSpend (อ่านเป็น 0 · spec-credit-card-spend DATA_MODEL)
  if (index === -1 && countStoredCycles(data.cycles, cardId) >= MAX_REVOLVING_CYCLES_PER_CARD) {
    return {
      kind: 'fail',
      status: 409,
      body: { error: `บันทึกยอดหมุนเวียนได้สูงสุด ${MAX_REVOLVING_CYCLES_PER_CARD} เดือนต่อบัตร` }
    };
  }

  // แคชแบคของคำขอนี้ (ถ้ามี) ก่อน — ตามด้วย action
  const cycles = [...data.cycles];
  if (index === -1) {
    cycles.push({
      id: generateCycleId(),
      cardId,
      month,
      // ทุกแถวที่ PATCH สร้างเริ่มด้วย cashbackAmount (0 เมื่อไม่ได้ส่งมา)
      cashbackAmount: cashbackAmount ?? 0,
      paymentAction: null,
      paidAt: null,
      paidSource: null,
      createdAt: now,
      updatedAt: now
    });
  } else if (applyCashback) {
    cycles[index] = { ...cycles[index], cashbackAmount, updatedAt: now };
  }
  const cycleIndex = index === -1 ? cycles.length - 1 : index;

  if (writeAction) {
    let paymentFields: ReturnType<typeof buildRevolvingPaymentFields> | null = null;
    if (paymentAction !== null) {
      // PP-4 บนสายที่ rebuild จากข้อมูลที่เก็บไว้ + แคชแบคของคำขอนี้ (throughMonth = month, H-11)
      const withCashback = { ...data, cycles };
      const chain = buildRevolvingCyclesForData(card, withCashback, { throughMonth: month });
      const row = chain.find(item => item.month === month) || null;
      const basis = buildPaymentBasisFor(withCashback, card, month, row, intent.today);
      const validation = validateRevolvingPayment(basis, {
        action: paymentAction,
        paymentAmount: intent.paymentAmount,
        paymentDate: intent.paymentDate
      });
      if (!validation.ok) {
        const detail = buildRevolvingPaymentErrorDetail(basis, validation);
        return {
          kind: 'fail',
          status: 400,
          body: {
            error: detail.code,
            message: detail.message,
            ...(detail.field ? { field: detail.field } : {}),
            minPaymentDue: detail.minPaymentDue,
            totalDue: detail.totalDue,
            dateMin: detail.dateMin,
            dateMax: detail.dateMax
          }
        };
      }
      paymentFields = buildRevolvingPaymentFields(paymentAction, validation);
    }
    // merge: เขียนเฉพาะฟิลด์ที่คำขอนี้เกี่ยวข้อง · ตัด key รายวันเดิมออกเสมอ (ยกเลิก = ลบ key, H-2)
    cycles[cycleIndex] = {
      ...omitRevolvingPaymentKeys(cycles[cycleIndex]),
      paymentAction,
      paidAt: paymentAction ? now : null,
      paidSource: paymentAction ? 'credit_card' : null,
      ...(paymentFields ?? {}),
      updatedAt: now
    };
  }
  return { kind: 'write', data: { ...data, cycles } };
}

/**
 * POST ถูกถอด (spec-credit-card-spend §4.2 · Q1): newSpend เป็นค่า derive จากรายการไม่ผ่อนแล้ว (SPEND-2)
 * client เก่าที่ยังส่ง newSpend มาต้องล้มดัง ๆ ด้วย 400 `newSpend_removed` — ไม่แตะเอกสารเลย
 * (POST นี้มีหน้าที่เดียวคือเขียน newSpend จึงคืน 400 ทุกคำขอ ไม่ว่าจะมี newSpend หรือไม่)
 */
async function handlePost(_req: NextApiRequest, res: NextApiResponse) {
  return res.status(400).json({
    error: 'newSpend_removed',
    message: 'ยอดใช้จ่ายหมุนเวียนคำนวณจากรายการไม่ผ่อนแล้ว — ใช้ /api/credit-cards/spend-items แทน'
  });
}

async function handlePatch(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const cardId = typeof body.cardId === 'string' ? body.cardId.trim() : '';
  const month = typeof body.month === 'string' ? body.month.trim() : '';

  // paymentAction ถูกเขียนเฉพาะเมื่อ "ส่ง key มา" หรือเป็นคำขอแบบเดิมที่ไม่มี cashbackAmount เลย
  // คำขอแบบเดิม (ไม่มีทั้งสอง key) = พฤติกรรมเดิมทุกประการ: ไม่ส่ง paymentAction = null (BR-CC-032)
  // ⚠ ถ้าเขียน paymentAction ทุกครั้งเหมือนเดิม PATCH แคชแบคอย่างเดียวจะ "ยกเลิกการชำระ" เงียบ ๆ
  const applyAction = hasOwn(body, 'paymentAction') || !hasOwn(body, 'cashbackAmount');
  const paymentAction = applyAction ? (body.paymentAction ?? null) : null;
  // ค่าว่าง ('' / null / ไม่ส่งมา) = ไม่แตะแคชแบคที่เก็บไว้ — การล้างเป็น 0 ต้องส่ง '0.00' มาเอง
  const rawCashback = body.cashbackAmount;
  const applyCashback = rawCashback !== undefined && rawCashback !== null && rawCashback !== '';

  if (!cardId || !MONTH_KEY_RE.test(month)) {
    return res.status(400).json({ error: 'cardId and month required' });
  }
  if (applyAction && !isValidPaymentAction(paymentAction)) {
    return res.status(400).json({ error: 'paymentAction ต้องเป็น full, minimum, partial หรือ null' });
  }
  if (applyCashback && !isValidCashbackAmount(rawCashback)) {
    const message = 'แคชแบคต้องเป็นตัวเลขไม่ติดลบ';
    return res.status(400).json({ error: message, errors: { cashbackAmount: message } });
  }
  // H-1: อ่าน snapshot ครั้งเดียว — ใช้ตรวจสิทธิ์ ประเภทบัตร และตัดสินคำขอทั้งหมดก่อนเรียก updateUserCreditData
  // (store bump updatedAt ทุกครั้งที่ถูกเรียก แม้ updater คืนค่าเดิม) ตัว updater ตัดสินซ้ำกับข้อมูลล่าสุดอีกครั้ง
  const snapshot = await getUserCreditData(userId);
  const ownedCard = snapshot.cards.find(card => card?.id === cardId) ?? null;
  if (!ownedCard) {
    return res.status(404).json({ error: 'card not found' });
  }
  // สินเชื่อไม่มียอดหมุนเวียน — ประเภทบัตรแก้ไม่ได้ การเช็คก่อนเขียนจึงเพียงพอ (BR-CC-038)
  if (isLoanCardType(ownedCard.cardType)) {
    return res.status(409).json({ error: 'loan cards have no revolving balance' });
  }
  // ไม่มีอะไรให้เขียน (เช่น ส่ง cashbackAmount ว่างมาอย่างเดียว) → ไม่แตะเอกสาร ไม่ bump updatedAt (D-5)
  if (!applyAction && !applyCashback) {
    return respondWithCardChain(res, snapshot, cardId, month);
  }
  const intent: PatchIntent = {
    cardId,
    month,
    applyAction,
    paymentAction: applyAction ? paymentAction : null,
    applyCashback,
    cashbackAmount: applyCashback ? round2(toAmount(rawCashback)) : undefined,
    // อ่านเฉพาะเมื่อ action เป็น minimum (วันที่) / partial (ยอด + วันที่) — ค่าเงินอื่นใน body ไม่ถูกอ่านเลย
    paymentAmount: paymentAction === 'partial' ? body.paymentAmount : undefined,
    paymentDate: paymentAction === 'partial' || paymentAction === 'minimum' ? body.paymentDate : undefined,
    // H-3: วันที่ Asia/Bangkok ครั้งเดียวต่อ request ใช้ทั้ง snapshot และในตัว updater
    today: requestToday()
  };

  const precheck = decidePatch(snapshot, intent, new Date().toISOString());
  if (precheck.kind === 'fail') return res.status(precheck.status).json(precheck.body);
  if (precheck.kind === 'noop') return respondWithCardChain(res, snapshot, cardId, month);

  let failure: { status: number; body: Record<string, unknown> } | null = null;

  const data = await updateUserCreditData(userId, (data) => {
    const decision = decidePatch(data, intent, new Date().toISOString());
    if (decision.kind === 'fail') {
      failure = { status: decision.status, body: decision.body };
      return data;
    }
    // no-op ในตัว updater เกิดได้เฉพาะเมื่อข้อมูลเปลี่ยนระหว่างทาง (ยอมรับการ bump updatedAt ในกรณีนี้)
    return decision.kind === 'write' ? decision.data : data;
  });

  const failureResponse = failure as { status: number; body: Record<string, unknown> } | null;
  if (failureResponse) return res.status(failureResponse.status).json(failureResponse.body);
  return respondWithCardChain(res, data, cardId, month);
}

async function handleDelete(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const cardId = typeof req.body?.cardId === 'string' ? req.body.cardId.trim() : '';
  const month = typeof req.body?.month === 'string' ? req.body.month.trim() : '';

  if (!cardId || !MONTH_KEY_RE.test(month)) {
    return res.status(400).json({ error: 'cardId and month required' });
  }
  if (!(await findOwnedCard(userId, cardId))) {
    return res.status(404).json({ error: 'card not found' });
  }

  let failure: { status: number; body: Record<string, unknown> } | null = null;

  const data = await updateUserCreditData(userId, (data) => {
    const card = data.cards.find(item => item?.id === cardId);
    if (!card) {
      failure = { status: 404, body: { error: 'card not found' } };
      return data;
    }
    return {
      ...data,
      cycles: data.cycles.filter(cycle => !(cycle?.cardId === cardId && cycle?.month === month))
    };
  });

  const failureResponse = failure as { status: number; body: Record<string, unknown> } | null;
  if (failureResponse) return res.status(failureResponse.status).json(failureResponse.body);
  return respondWithCardChain(res, data, cardId, month);
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  const userId = assertUserId(req, res);
  if (!userId) return;
  if (!validateApiRequest(req, res, 'credit-cards/revolving')) return;

  try {
    if (req.method === 'GET') return await handleGet(req, res, userId);
    if (req.method === 'POST') return await handlePost(req, res);
    if (req.method === 'PATCH') return await handlePatch(req, res, userId);
    if (req.method === 'DELETE') return await handleDelete(req, res, userId);
  } catch (error) {
    rethrowIfTransientTransactionError(error); // a credit_cards write conflict retries instead of 500ing (TD-H11)
    console.error('Revolving balance API error:', error);
    return res.status(500).json({ error: 'ไม่สามารถจัดการยอดใช้จ่ายหมุนเวียนได้' });
  }

  res.setHeader('Allow', ['GET', 'POST', 'PATCH', 'DELETE']);
  return res.status(405).json({ error: 'Method not allowed' });
}

export default withAudit(handler, { source: 'credit_card_revolving' });
