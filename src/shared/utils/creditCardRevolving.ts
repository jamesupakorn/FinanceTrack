// creditCardRevolving.ts
// ยอดใช้จ่ายหมุนเวียน (section 5) · สรุปข้อมูล (section 6) · validation (section 7)
//
// ย้ายออกมาจาก creditCardUtils.js (TD-H02 sub-slice 3/3, FINAL) — creditCardUtils.js ยังคง
// re-export สัญลักษณ์ทั้ง 14 ตัวที่ export จากไฟล์นี้ (ตัวที่ 14 isValidCashbackAmount เพิ่มในรอบ credit-card-cashback) ไม่มีการเปลี่ยนพฤติกรรมใด ๆ ในไฟล์นี้ —
// เฉพาะการเพิ่ม type annotation เท่านั้น (ยกเว้นจุดที่ TypeScript's strict mode บังคับให้เปลี่ยน
// .includes() บน readonly const-tuple เป็น .some() เพื่อเลี่ยงการเพิ่ม `as` cast อีกจุด — ผลลัพธ์
// รันไทม์เหมือนเดิมทุกกรณี ดูรายละเอียดใน changes-td-h02-creditcard-revolving.md)

import {
  CARD_COLORS,
  MAX_INSTALLMENTS_PER_PLAN,
  MAX_LOAN_INSTALLMENTS_PER_PLAN,
  MAX_REVOLVING_CYCLES_PER_CARD,
  MAX_SPEND_ITEM_NAME_LENGTH,
  MAX_SPEND_ITEM_AMOUNT,
  SPEND_ITEM_ID_RE,
  PLAN_STATUS,
  INTEREST_MODES,
  CALC_METHODS,
  PAYMENT_ACTIONS,
  DEFAULT_ANNUAL_RATE,
  DEFAULT_MIN_PAYMENT_PERCENT,
  MONTH_KEY_RE,
  SPEND_MONTH_KEY_RE,
  round2,
  toAmount,
  addMonths,
  getCurrentMonthKey,
  resolveCardDueDate,
  getPayableCycleMonth,
  normaliseDayValue,
  isValidPurchaseDate,
  DEFAULT_CARD_TYPE,
  isCardType,
  isLoanCardType,
  type CardType
} from './creditCardBasics';
import { END_OF_MONTH_DUE_DAY } from './dateUtils';
import {
  computeRevolvingDailyInterest,
  daysBetweenDateKeys,
  resolveRevolvingStatementWindow,
  toRevolvingPurchase,
  type RevolvingPurchase
} from './revolvingDailyInterest';
import { isBankIssuerKey, type BankIssuerKey } from './creditCardBankCatalog';

// ---------------------------------------------------------------------------
// Local structural types — narrow shapes reflecting only the fields this file
// actually reads/returns, not full domain types (same precedent as
// creditCardAmortization.ts's ScheduleRow/ScheduleSummary)
// ---------------------------------------------------------------------------

/** การตัดสินใจชำระของยอดหมุนเวียน — null = ยังไม่ตัดสินใจ (BR-CC-014) · 'partial' = ชำระบางส่วน (PP-1) */
export type PaymentAction = 'full' | 'minimum' | 'partial' | null;

/** บัตร — เฉพาะฟิลด์ที่ฟังก์ชันในไฟล์นี้อ่านจริง */
export type CardLike = {
  id?: string;
  statementDay?: number | string | null;
  bankAccountId?: string;
  annualRate?: number | string;
  minPaymentPercent?: number | string;
  dueDay?: number | string;
  creditLimit?: number | string;
  [key: string]: unknown;
};

/** cycle ยอดหมุนเวียนที่เก็บจริง (input ของ buildRevolvingCycles) */
export type StoredRevolvingCycle = {
  id?: string;
  cardId?: string;
  month?: string;
  newSpend?: number | string;
  /** แคชแบคของรอบบิล — ไม่มี key = 0 (BR-CC-028) เขียนผ่าน PATCH เท่านั้น */
  cashbackAmount?: number | string;
  paymentAction?: string | null;
  paidAt?: string | null;
  paidSource?: string | null;
  /**
   * PP-1 (ไม่บังคับ): ยอดที่ผู้ใช้ชำระจริง (round2) — minimum = snapshot ของ m ตอนบันทึก, partial = ยอดที่กรอก
   * ชื่อนี้ตายตัว ห้ามใช้ paidAmount (นั่นคือค่าที่ derive)
   */
  paymentAmount?: number | string;
  /** PP-1 (ไม่บังคับ): วันที่ชำระที่ผู้ใช้กรอก 'YYYY-MM-DD' (ต่างจาก paidAt ซึ่งเป็นเวลาที่เขียน) */
  paymentDate?: string;
  /** PP-1 (ไม่บังคับ): 'daily' = คิดดอกเบี้ยรายวัน · ไม่มี key = วิธีรายเดือนเดิมทุกไบต์ */
  interestMethod?: string;
  createdAt?: string;
  updatedAt?: string;
};

/** ฐานแสดงผลของแถวรายวัน (minimum/partial) — derive เสมอ ไม่เก็บ (PP-3) */
export type RevolvingDailyInterestDisplay = {
  remaining: number;
  interest: number;
  days: { carried: number; remainder: number };
  statementDate: string | null;
  nextStatementDate: string | null;
};

/**
 * รายการใช้จ่ายไม่ผ่อน (spend item) ที่เก็บจริง — ไม่มี paid ต่อรายการ (SPEND-1)
 * newSpend ของ (card, month) = round2(ผลรวม amount) เมื่อมีอย่างน้อย 1 รายการ (SPEND-2)
 */
export type StoredSpendItem = {
  id?: string;
  cardId?: string;
  month?: string;
  purchaseDate?: string;
  name?: string;
  amount?: number | string;
  source?: string;
  createdAt?: string;
  updatedAt?: string;
};

/** cycle ที่ derive แล้ว — ผลลัพธ์ของ buildRevolvingCycles ใช้ต่อโดย summariseRevolving/resolveCardNextDueDate/summariseCard */
export type RevolvingCycleRow = {
  id: string | null;
  cardId: string;
  month: string;
  newSpend: number;
  /** echo ของแคชแบคที่เก็บไว้ อ่านแบบ defensive (≥ 0 เสมอ) */
  cashbackAmount: number;
  /** ติดลบได้ = เครดิตยกมาจากเดือนก่อน (BR-CC-029) */
  carriedBalance: number;
  /** ติดลบได้ = เดือนเครดิต (BR-CC-029/030) */
  totalDue: number;
  minPaymentDue: number;
  paymentAction: PaymentAction;
  amountDue: number;
  paidAmount: number;
  interest: number;
  /** ติดลบได้ = เครดิตยกไปเดือนหน้า */
  closingBalance: number;
  /** เครดิตที่ยกไปเดือนหน้า = max(0, −closingBalance) ไม่ติดลบเสมอ */
  creditBalance: number;
  paidAt: string | null;
  paidSource: string | null;
  minimumPreview: {
    remaining: number;
    interest: number;
    closingBalance: number;
  };
  stored: boolean;
  isImplicit: boolean;
  /** PP-3: มีเฉพาะเมื่อ cycle ที่เก็บไว้มี key นี้ (แถวเดิมคงชุด key เดิมทุกประการ) */
  paymentAmount?: number | null;
  paymentDate?: string | null;
  interestMethod?: string;
  dailyInterest?: RevolvingDailyInterestDisplay;
};

/** ผลสรุปยอดหมุนเวียน ณ เดือนหนึ่ง (ผลลัพธ์ของ summariseRevolving) */
type RevolvingSummary = {
  totalDue: number;
  minDue: number;
  due: number;
  outstanding: number;
  carryForward: number;
  /** เครดิตที่ยกไปเดือนหน้า (≥ 0) — รายงานแยกจากตัวเลขหนี้ซึ่งไม่ติดลบเสมอ (BR-CC-031) */
  credit: number;
  paymentAction: PaymentAction;
  cycle: RevolvingCycleRow | null;
};

/** แถวเดียวในตารางผ่อน — เฉพาะฟิลด์ที่ section 6 อ่านจริง */
type PlanScheduleRowLike = {
  no?: number;
  dueMonth?: string;
  payment?: number | string;
  principal?: number | string;
  paid?: boolean;
  paidAt?: string | null;
  paidSource?: string | null;
};

/** แผนผ่อน — เฉพาะฟิลด์ที่ section 6 อ่านจริง */
export type PlanLike = {
  id?: string;
  cardId?: string;
  status?: string;
  schedule?: PlanScheduleRowLike[];
  /**
   * สินเชื่อ: ค่างวดที่ผู้ใช้กำหนดเอง (BR-CC-044 / ADR-038) — user input ที่เก็บไว้ ไม่ใช่ค่าที่ derive
   * อ่านผ่าน readPlanMonthlyPaymentOverride (loanPaymentOverride.ts) เท่านั้น ค่าเสีย/ไม่มี = ไม่มี override
   */
  monthlyPaymentOverride?: number;
  [key: string]: unknown;
};

/** ค่าที่เป็นไปได้ของสถานะแผน */
type PlanStatusValue = (typeof PLAN_STATUS)[keyof typeof PLAN_STATUS];

// ---------------------------------------------------------------------------
// ยอดใช้จ่ายหมุนเวียน (ADR-011 · BR-CC-013/014/015)
//
// ⚠ ห้ามเก็บ carriedBalance / totalDue / interest / closingBalance / amountDue ลง storage
//   ทั้งสายเงินถูก derive ใหม่ทุกครั้งที่อ่านด้วยฟังก์ชันบริสุทธิ์ตัวเดียวนี้
//   แก้ newSpend ของเดือนเก่า หรือแก้ annualRate/minPaymentPercent ของบัตร
//   เดือนถัด ๆ ไปจึงถูกคำนวณใหม่ให้ถูกต้องทันที ไม่มีสำเนาค้างให้ผิด
// ---------------------------------------------------------------------------

function clampPercent(value: number | string, min: number, max: number, fallback: number): number {
  const numeric = toAmount(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
}

/**
 * เติมค่าเริ่มต้นของฟิลด์ยอดหมุนเวียนให้บัตร — ทำตอน "อ่าน" เสมอ
 * บัตรที่สร้างก่อนฟีเจอร์นี้จึงใช้งานได้ทันทีโดยไม่ต้อง migrate (BR-CC-017)
 * @param {object} card
 * @returns {object}
 */
export function normaliseCardDefaults(
  card: CardLike = {}
): CardLike & { annualRate: number; minPaymentPercent: number; cardType: CardType } {
  return {
    ...card,
    annualRate: clampPercent(card.annualRate ?? '', 0, 100, DEFAULT_ANNUAL_RATE),
    minPaymentPercent: clampPercent(card.minPaymentPercent ?? '', 1, 100, DEFAULT_MIN_PAYMENT_PERCENT),
    // บัตรก่อนมีฟิลด์นี้ / ค่าเสีย → บัตรเครดิต (BR-CC-033)
    cardType: isCardType(card.cardType) ? card.cardType : DEFAULT_CARD_TYPE
  };
}

/** true เมื่อค่านี้เป็นการตัดสินใจชำระที่ถูกต้อง ('full' | 'minimum' | 'partial' | null) */
export function isValidPaymentAction(value: unknown): value is PaymentAction {
  if (value === null) return true;
  return typeof value === 'string' && PAYMENT_ACTIONS.some(action => action === value);
}

/**
 * true เมื่อเป็นยอดแคชแบคที่ถูกต้อง: ตัวเลข (หรือข้อความตัวเลข มี comma ได้) ที่ไม่ติดลบ
 * ค่าว่าง ('' / null / undefined) ไม่ใช่ค่าที่ถูกต้อง: ผู้เรียกต้องตัดสินเองว่า "ไม่ได้ส่งมา" (BR-CC-032)
 */
export function isValidCashbackAmount(value: unknown): boolean {
  if (typeof value !== 'number' && typeof value !== 'string') return false;
  const amount = toAmount(value);
  return Number.isFinite(amount) && amount >= 0;
}

/** month key ที่เก่ากว่าในสองค่า (รูปแบบ YYYY-MM เทียบแบบ lexicographic ได้ตรงตามลำดับเวลา) */
function minMonthKey(a: string, b: string): string {
  return a.localeCompare(b) <= 0 ? a : b;
}

/**
 * ติดธง truncated ไว้กับสายที่ derive แล้ว แบบ non-enumerable
 * ไม่กระทบ JSON.stringify / การ iterate / การ spread ของ array และคงลายเซ็นเดิมของ
 * buildRevolvingCycles() ไว้ (ทุก call site ยังใช้ผลลัพธ์เป็น array ตามเดิม)
 */
function withTruncationFlag<T extends unknown[]>(cycles: T, truncated: boolean): T & { truncated: boolean } {
  // Object.defineProperty's own type signature returns the original object type (T), not the
  // intersection it actually produces at runtime — TypeScript cannot narrow this on its own,
  // so this one documented cast expresses the shape the call already guarantees at runtime.
  return Object.defineProperty(cycles, 'truncated', {
    value: truncated === true,
    enumerable: false,
    configurable: true
  }) as T & { truncated: boolean };
}

/**
 * สายเงินของยอดหมุนเวียน — แหล่งความจริงเดียวของ carriedBalance/totalDue/interest/closing
 * บทบาทเดียวกับ buildSchedule() ของแผนผ่อน (ADR-010): ทั้งพรีวิว, API, แถวใน ExpenseTable,
 * ยอดรวมบนแดชบอร์ด และข้อความ LINE เรียกฟังก์ชันนี้ตัวเดียวกัน จึงไม่มีทางไม่ตรงกัน
 *
 * @param {object} card - บัตร (ใช้ annualRate / minPaymentPercent)
 * @param {array} storedCycles - cycle ที่เก็บจริง (ทุกบัตร — จะถูกกรองด้วย card.id ให้เอง)
 * @param {{throughMonth?: string}} options - เดือนสุดท้ายที่ต้องการให้ materialise ถึง
 * @returns {array} cycle ที่ derive แล้ว เรียงตามเดือนจากเก่าไปใหม่
 *   พร้อมธง `truncated` (non-enumerable) — อ่านผ่าน isRevolvingChainTruncated() เท่านั้น
 */
export function buildRevolvingCycles(
  card: CardLike = {},
  storedCycles: StoredRevolvingCycle[] = [],
  options: { throughMonth?: string; spendItems?: unknown } = {}
): RevolvingCycleRow[] & { truncated: boolean } {
  const cardId = card?.id;
  if (!cardId) return withTruncationFlag<RevolvingCycleRow[]>([], false);

  const realCycles = (Array.isArray(storedCycles) ? storedCycles : [])
    .filter((cycle): cycle is StoredRevolvingCycle & { month: string } =>
      cycle?.cardId === cardId && typeof cycle?.month === 'string' && MONTH_KEY_RE.test(cycle?.month ?? ''))
    .sort((a, b) => a.month.localeCompare(b.month));

  const storedByMonth = new Map<string, StoredRevolvingCycle & { month: string }>();
  realCycles.forEach(cycle => storedByMonth.set(cycle.month, cycle));

  // SPEND-2: ผลรวมรายการไม่ผ่อนต่อเดือนของบัตรนี้ (อ่านแบบ defensive: ค่าเสีย/ติดลบ = 0)
  // ตัวอ่านเดียวกันให้ทั้งผลรวม (T) และรายการซื้อ (ดอกเบี้ยรายวัน PP-2) — ห้ามมีตัว parse ที่สอง (R4 item 11)
  const itemsByMonth = groupSpendItemsByMonth(cardId, options.spendItems);
  const itemSumByMonth = new Map<string, number>();
  itemsByMonth.forEach((group, month) => itemSumByMonth.set(month, group.sum));

  // spec-credit-card-spend §3.1: เดือนที่มีแต่รายการ (ไม่มี cycle เก็บไว้) ต้องเข้าชุดเดือนที่กำหนด
  // lastStored / start / truncated ด้วย — ใช้ "cycle เสมือน" {month, paymentAction: null, cashbackAmount: 0}
  // ไม่มีรายการ = ชุดเดือนเท่ากับ realCycles ทุกประการ ผลลัพธ์จึงเหมือนเดิมทุกไบต์ (invariant 7)
  const virtualByMonth = new Map<string, StoredRevolvingCycle & { month: string }>();
  itemSumByMonth.forEach((_sum, month) => {
    if (!storedByMonth.has(month)) virtualByMonth.set(month, { month, paymentAction: null, cashbackAmount: 0 });
  });
  const cycles = virtualByMonth.size
    ? [...realCycles, ...virtualByMonth.values()].sort((a, b) => a.month.localeCompare(b.month))
    : realCycles;
  if (!cycles.length) return withTruncationFlag<RevolvingCycleRow[]>([], false);

  const lastStored = cycles[cycles.length - 1].month;
  const requested = typeof options.throughMonth === 'string' && MONTH_KEY_RE.test(options.throughMonth)
    ? options.throughMonth
    : getCurrentMonthKey();

  // หน้าต่าง materialise ยึดกับ "ข้อมูลที่ผู้ใช้ยังต้องเห็น" ไม่ใช่ cycle แรกสุดของบัตร
  //
  // ⚠ ถ้ายึดกับ cycle แรกสุด: บัตรที่มี cycle ปี 2020 แล้วทิ้งร้างไปกลับมาบันทึกยอดปี 2030
  //   จะถูกเพดาน 60 เดือนตัดจนยอดปี 2030 ไม่โผล่ที่ไหนเลย ทั้งที่เงินก้อนนั้นถูกบันทึกไว้จริง
  //   จึงเลื่อนจุดเริ่มมาที่ cycle ที่เก็บไว้ตัวแรกซึ่งยังอยู่ในระยะ 60 เดือนจาก lastStored
  //   หรือจาก throughMonth (เลือกขอบที่กว้างกว่า เพื่อไม่ให้การเปิดดูเดือนเก่าพัง)
  //   cycle เก่าที่หลุดหน้าต่างมักจ่ายปิดไปแล้ว (ยกไป 0) การเริ่มสายใหม่จึงไม่ทำให้ตัวเลขใดเพี้ยน
  //   และไม่ว่ากรณีใดก็ตาม การหลุดหน้าต่างจะถูกรายงานผ่าน truncated เสมอ (BR-CC-018)
  const windowFloor = minMonthKey(
    addMonths(lastStored, -(MAX_REVOLVING_CYCLES_PER_CARD - 1)),
    addMonths(requested, -(MAX_REVOLVING_CYCLES_PER_CARD - 1))
  );
  const start = (cycles.find(cycle => cycle.month.localeCompare(windowFloor) >= 0) || cycles[cycles.length - 1]).month;
  const hardStop = addMonths(start, MAX_REVOLVING_CYCLES_PER_CARD - 1);

  let end = lastStored.localeCompare(requested) >= 0 ? lastStored : requested;
  let truncated = false;
  if (end.localeCompare(hardStop) > 0) {
    end = hardStop;
    truncated = true;
  }

  // truncated ต้องเป็น "ข้อเท็จจริง" ไม่ใช่การเดาจากความยาวสาย: cycle ที่เก็บไว้จริงตัวใดหลุด
  // ช่วง [start, end] แปลว่าถูกตัดแน่นอน — สายอาจสั้นกว่า 60 แถวได้เพราะเดือนยอด 0 ถูกข้าม
  if (!truncated) {
    truncated = cycles.some(cycle => cycle.month.localeCompare(start) < 0 || cycle.month.localeCompare(end) > 0);
  }

  const normalised = normaliseCardDefaults(card);
  const monthlyRate = normalised.annualRate / 100 / 12;
  const minPct = normalised.minPaymentPercent;

  const derived: RevolvingCycleRow[] = [];
  let carried = 0;

  for (let month = start; month.localeCompare(end) <= 0; month = addMonths(month, 1)) {
    const realStored = storedByMonth.get(month) || null;
    const stored = realStored || virtualByMonth.get(month) || null;

    // เดือนที่ไม่มีการบันทึกและไม่มียอดค้าง = ไม่มีอะไรจะแสดง → ข้ามไป ไม่ปล่อยแถวผีออกมา
    // จ่ายเต็มแล้วหยุดใช้บัตร จึงไม่เกิดแถวว่างยาวเป็นหางว่าว (BR-CC-014)
    //
    // ⚠ ต้อง "ข้าม" ไม่ใช่ "break": ผู้ใช้ที่จ่ายเต็มเดือน ส.ค. เว้นว่าง ก.ย.–ก.พ.
    //   แล้วกลับมาบันทึกยอดเดือน มี.ค. ต้องยังเห็นยอดเดือน มี.ค.
    //   ถ้า break ตรงนี้ ยอดที่บันทึกไว้จริงของทุกเดือนหลังช่องว่างจะหายไปทั้งหมด
    if (!stored && carried === 0) continue;

    // SPEND-2: มีรายการ = ผลรวมรายการ (ทับ newSpend เดิม) · ไม่มี = newSpend ที่เก็บไว้ (fallback ก่อน migrate)
    const itemSum = itemSumByMonth.get(month);
    const newSpend = itemSum !== undefined
      ? itemSum
      : round2(Math.max(0, toAmount(stored?.newSpend ?? '') || 0));
    // แคชแบคเป็นค่าไม่ติดลบเสมอ — อ่านแบบ defensive แบบเดียวกับ newSpend (ค่าเสีย/ติดลบในข้อมูล = 0)
    const cashbackAmount = round2(Math.max(0, toAmount(stored?.cashbackAmount ?? '') || 0));
    const carriedBalance = carried;
    // ⚠ ห้าม Math.max(0, …) ตรงนี้ — แคชแบคที่เกินยอดต้องกลายเป็นเครดิตยกไปเดือนหน้า (BR-CC-029, ADR-026)
    const totalDue = round2(carriedBalance + newSpend - cashbackAmount);
    // เดือนเครดิต: ไม่มีอะไรต้องจ่าย ไม่มีดอกเบี้ย และเครดิตต้องไม่หายไม่ว่า paymentAction จะเป็นอะไร (BR-CC-030)
    const isCreditCycle = totalDue < 0;
    // gate ที่ totalDue > 0: Math.min(totalDue, …) บนยอดติดลบจะได้ขั้นต่ำติดลบ (V-2)
    const minPaymentDue = totalDue > 0 ? Math.min(totalDue, round2(totalDue * minPct / 100)) : 0;
    const action: PaymentAction = isValidPaymentAction(stored?.paymentAction) ? (stored?.paymentAction ?? null) : null;

    // ผลลัพธ์ถ้าเลือก "จ่ายขั้นต่ำ" — ใช้แสดงในกล่องยืนยันเท่านั้น ไม่ใช่ดอกเบี้ยที่เกิดขึ้นจริง
    // มีไว้เพื่อให้ UI ไม่ต้องคำนวณเงินเอง (ดอกเบี้ยเกิดจากการกดยืนยันเท่านั้น — BR-CC-015)
    const minimumRemaining = round2(totalDue - minPaymentDue);
    // floor ที่ 0: ไม่มีดอกเบี้ยบนเครดิต (V-3)
    const minimumInterest = round2(Math.max(0, minimumRemaining) * monthlyRate);

    let paidAmount = 0;
    let interest = 0;
    let closingBalance = totalDue;
    let amountDue = isCreditCycle ? 0 : (action === 'minimum' ? minPaymentDue : totalDue);
    let dailyInterest: RevolvingDailyInterestDisplay | undefined;

    // PP-3: แถวรายวันเลือกด้วย interestMethod === 'daily' ที่เก็บไว้ + action ที่ตัดสินแล้ว
    // แถวที่ไม่มี key นี้ (ข้อมูลเดิมทั้งหมด) วิ่ง branch รายเดือนเดิมทุกบรรทัด · 'full' รายวัน = เหมือนเดิม (I-1)
    const isDailyPayment = realStored?.interestMethod === 'daily' && (action === 'minimum' || action === 'partial');

    if (isDailyPayment && realStored) {
      const amount = readStoredPaymentAmount(realStored.paymentAmount);
      const date = isValidPurchaseDate(realStored.paymentDate) ? realStored.paymentDate : null;
      const window = resolveRevolvingStatementWindow(card?.statementDay, month);
      const paid = amount ?? 0;
      paidAmount = paid;
      if (totalDue > 0 && paid < totalDue && amount !== null && date !== null
        && window.statementDate && window.nextStatementDate) {
        const result = computeRevolvingDailyInterest({
          annualRate: normalised.annualRate,
          statementDate: window.statementDate,
          nextStatementDate: window.nextStatementDate,
          paymentDate: date,
          purchases: itemsByMonth.get(month)?.purchases ?? [],
          newSpend,
          cashbackAmount,
          carriedBalance,
          totalDue,
          paymentAmount: amount
        });
        interest = result.interest;
        closingBalance = result.closingBalance;
        amountDue = amount;
        dailyInterest = {
          remaining: result.remaining,
          interest: result.interest,
          days: result.days,
          statementDate: window.statementDate,
          nextStatementDate: window.nextStatementDate
        };
      } else {
        // OQ-PP-3 / OQ-PP-9: A ≥ T (หลังแก้รายการ), T = 0 หรือ T < 0 (เดือนเครดิต) → ดอกเบี้ย 0
        // ส่วนเกินเป็นเครดิตยกไป · paidAmount = A เสมอ
        // A/P ที่เก็บไว้เสีย (แก้มือ ไม่มีทางมาจาก route): ดอกเบี้ย 0 · ปิดยอด T − A_หรือ_0 · ไม่ throw ตอนอ่าน
        const valid = amount !== null && date !== null;
        interest = 0;
        closingBalance = round2(totalDue - paid);
        amountDue = !valid && totalDue > 0 && paid < totalDue ? paid : 0;
        dailyInterest = {
          remaining: round2(totalDue - paid),
          interest: 0,
          days: {
            carried: date && window.statementDate ? daysBetweenDateKeys(window.statementDate, date) : 0,
            remainder: date && window.nextStatementDate ? daysBetweenDateKeys(date, window.nextStatementDate) : 0
          },
          statementDate: window.statementDate,
          nextStatementDate: window.nextStatementDate
        };
      }
    } else if (!isCreditCycle) {
      // เดือนเครดิตข้ามทั้งสอง branch: 'full' จะตั้ง closingBalance = 0 ซึ่งลบเครดิตทิ้ง (V-4)
      // จึงคง paidAmount 0 · interest 0 · closingBalance = totalDue (เครดิต) ไม่ว่า action จะเป็นอะไร
      if (action === 'full') {
        paidAmount = totalDue;
        interest = 0;
        closingBalance = 0;
      } else if (action === 'minimum') {
        paidAmount = minPaymentDue;
        interest = minimumInterest;
        closingBalance = round2(minimumRemaining + minimumInterest);
      }
    }

    derived.push({
      id: stored?.id || null,
      cardId,
      month,
      newSpend,
      cashbackAmount,
      carriedBalance,
      totalDue,
      minPaymentDue,
      // รายงานตามที่เก็บไว้ แม้เป็นเดือนเครดิต (N-2)
      paymentAction: action,
      // ยังไม่ตัดสินใจ = เป็นหนี้ทั้งใบแจ้งหนี้ ไม่ใช่แค่ขั้นต่ำ (BR-CC-014)
      // เดือนเครดิต = 0 ที่ต้นทาง ผู้ใช้ปลายทางทุกตัว gate ที่ amountDue > 0 (BR-CC-030)
      // แถวรายวัน minimum/partial = ยอดที่ชำระจริง A (PP-3)
      amountDue,
      paidAmount,
      interest,
      closingBalance,
      creditBalance: round2(Math.max(0, -closingBalance)),
      paidAt: stored?.paidAt || null,
      paidSource: stored?.paidSource || null,
      minimumPreview: {
        remaining: minimumRemaining,
        interest: minimumInterest,
        closingBalance: round2(minimumRemaining + minimumInterest)
      },
      // เดือนที่มีแต่รายการ: ไม่มี cycle เก็บจริง (stored false) แต่ไม่ใช่แถวยอดยกมาเปล่า (isImplicit false)
      stored: Boolean(realStored),
      isImplicit: !stored,
      // PP-3: key ใหม่เฉพาะเมื่อ cycle ที่เก็บไว้มี key นั้น — แถวเดิมคงชุด key เดิม (AC-PP-7)
      ...(realStored && 'paymentAmount' in realStored
        ? { paymentAmount: readStoredPaymentAmount(realStored.paymentAmount) }
        : {}),
      ...(realStored && 'paymentDate' in realStored
        ? { paymentDate: isValidPurchaseDate(realStored.paymentDate) ? realStored.paymentDate : null }
        : {}),
      ...(realStored && typeof realStored.interestMethod === 'string'
        ? { interestMethod: realStored.interestMethod }
        : {}),
      ...(dailyInterest ? { dailyInterest } : {})
    });

    carried = closingBalance;
  }

  // F4 / AC-S11: จำเดือนสุดท้ายที่สายครอบคลุมเมื่อเพดานตัดก่อนถึงเดือนที่ขอ
  // (non-enumerable — ไม่กระทบตัวเลข / JSON / การ iterate ใด ๆ)
  const flagged = withTruncationFlag(derived, truncated);
  Object.defineProperty(flagged, 'capEndMonth', {
    value: end.localeCompare(requested) < 0 ? end : null,
    enumerable: false,
    configurable: true
  });
  return flagged;
}

/** paymentAmount ที่เก็บไว้ (อ่านแบบ defensive) — ค่าเสีย/ติดลบ/ไม่มี = null */
function readStoredPaymentAmount(value: unknown): number | null {
  const numeric = typeof value === 'number' || typeof value === 'string' ? toAmount(value) : NaN;
  return Number.isFinite(numeric) && numeric >= 0 ? round2(numeric) : null;
}

/**
 * รายการไม่ผ่อนของบัตรต่อเดือน: ผลรวม (SPEND-2) + รายการซื้อ (ดอกเบี้ยรายวัน PP-2) — Map ว่างเมื่อไม่มีรายการ
 * ตัวกรองและการอ่าน amount เดียวกันทั้งสองค่า จึง Σ รายการซื้อ = newSpend เสมอ (ฟังก์ชันล้วน)
 */
function groupSpendItemsByMonth(
  cardId: string,
  spendItems: unknown
): Map<string, { sum: number; purchases: RevolvingPurchase[] }> {
  const groups = new Map<string, { sum: number; purchases: RevolvingPurchase[] }>();
  if (!Array.isArray(spendItems)) return groups;
  (spendItems as Array<StoredSpendItem | null | undefined>).forEach(item => {
    if (!item || typeof item !== 'object' || item.cardId !== cardId) return;
    if (typeof item.month !== 'string' || !SPEND_MONTH_KEY_RE.test(item.month)) return;
    const purchase = toRevolvingPurchase(item.amount ?? '', item.purchaseDate);
    const group = groups.get(item.month) || { sum: 0, purchases: [] };
    group.sum += purchase.amount;
    group.purchases.push(purchase);
    groups.set(item.month, group);
  });
  groups.forEach(group => { group.sum = round2(group.sum); });
  return groups;
}

/** รายการซื้อของบัตร/รอบบิลหนึ่ง สำหรับ preview basis (PP-9) — ตัวอ่านเดียวกับ buildRevolvingCycles */
export function collectRevolvingPurchases(cardId: string, spendItems: unknown, month: string): RevolvingPurchase[] {
  return groupSpendItemsByMonth(cardId, spendItems).get(month)?.purchases ?? [];
}

/**
 * ทางเข้าที่ call site ฝั่ง server ทุกจุดต้องใช้ (spec-credit-card-spend §5.2)
 * บังคับที่ระดับ type ให้ส่งทั้ง cycles และ spendItems มาด้วยกัน จึงลืมส่งรายการไม่ได้
 */
export function buildRevolvingCyclesForData(
  card: CardLike,
  data: { cycles: unknown; spendItems: unknown },
  options: { throughMonth?: string } = {}
): RevolvingCycleRow[] & { truncated: boolean } {
  const cycles = (Array.isArray(data?.cycles) ? data.cycles : []) as StoredRevolvingCycle[];
  return buildRevolvingCycles(card, cycles, { ...options, spendItems: data?.spendItems });
}

/**
 * true เมื่อสายถูกตัดเพราะเพดาน MAX_REVOLVING_CYCLES_PER_CARD (BR-CC-018)
 *
 * อ่านธงที่ buildRevolvingCycles() ติดมากับผลลัพธ์โดยตรง ไม่เดาจากความยาวสายอีกต่อไป
 * (สายอาจสั้นกว่า 60 แถวทั้งที่ถูกตัดจริง เพราะเดือนยอด 0 ถูกข้าม และสาย 60 แถวพอดี
 *  ที่ไม่ได้ถูกตัดก็ไม่ควรถูกรายงานว่าถูกตัด)
 *
 * ⚠ ต้องส่ง array ที่ได้จาก buildRevolvingCycles() ตรง ๆ — การ map/filter จะทำให้ธงหาย
 * @param {array} derivedCycles
 * @returns {boolean}
 */
/**
 * true เมื่อเพดาน MAX_REVOLVING_CYCLES_PER_CARD ตัดสายก่อนถึง `month` (สายไม่ derive เดือนนั้นเลย)
 * ต่างจาก isRevolvingChainTruncated ตรงที่ไม่นับการหลุดของ cycle เก่าก่อนจุดเริ่มสาย
 * ⚠ ต้องส่ง array ที่ได้จาก buildRevolvingCycles() ตรง ๆ ที่สร้างด้วย throughMonth = month
 */
export function isMonthBeyondRevolvingCap(derivedCycles: unknown[], month: string): boolean {
  const capEnd = Array.isArray(derivedCycles) ? (derivedCycles as unknown[] & { capEndMonth?: unknown }).capEndMonth : null;
  if (!(typeof capEnd === 'string' && typeof month === 'string' && capEnd.localeCompare(month) < 0)) return false;
  // R1: นับเป็นเพดานตัดเฉพาะเมื่อ cycle สุดท้ายยังมีเงินค้าง/เครดิต — ถ้าจ่ายหมดแล้ว เดือนหลังจากนั้นไม่มียอดยกมา
  const last = derivedCycles[derivedCycles.length - 1] as { closingBalance?: unknown; creditBalance?: unknown } | undefined;
  if (!last || typeof last !== 'object') return false;
  const closing = Number(last.closingBalance) || 0;
  const credit = Number(last.creditBalance) || 0;
  return closing !== 0 || credit !== 0;
}

export function isRevolvingChainTruncated(derivedCycles: unknown[] & { truncated?: boolean } = []): boolean {
  return Array.isArray(derivedCycles) && derivedCycles.truncated === true;
}

/**
 * สรุปยอดหมุนเวียนของบัตร ณ เดือนหนึ่ง
 * @param {array} derivedCycles - ผลจาก buildRevolvingCycles
 * @param {{asOfMonth?: string}} options
 * @returns {{totalDue, minDue, due, outstanding, carryForward, credit, paymentAction, cycle}}
 */
export function summariseRevolving(derivedCycles: RevolvingCycleRow[] = [], options: { asOfMonth?: string } = {}): RevolvingSummary {
  const asOfMonth = typeof options.asOfMonth === 'string' && MONTH_KEY_RE.test(options.asOfMonth)
    ? options.asOfMonth
    : getCurrentMonthKey();
  const cycle = (Array.isArray(derivedCycles) ? derivedCycles : [])
    .find(item => item?.month === asOfMonth) || null;

  if (!cycle) {
    return {
      totalDue: 0,
      minDue: 0,
      due: 0,
      outstanding: 0,
      carryForward: 0,
      credit: 0,
      paymentAction: null,
      cycle: null
    };
  }

  // ขอบเขตสรุป: ตัวเลข "หนี้" ไม่ติดลบเสมอ เครดิตรายงานแยก (BR-CC-031)
  // มิฉะนั้นเครดิตจะไปหักหนี้ผ่อนชำระ/หนี้บัตรใบอื่น และทำให้ availableCredit เกินวงเงิน
  // ⚠ นี่คือจุดเดียวที่ floor — ห้ามย้ายเข้าไปใน buildRevolvingCycles (เครดิตต้องยกไปเดือนหน้าได้, BR-CC-029)
  const balance = cycle.paymentAction === null ? cycle.totalDue : cycle.closingBalance;
  return {
    totalDue: Math.max(0, cycle.totalDue),
    minDue: cycle.minPaymentDue, // ≥ 0 อยู่แล้วจาก buildRevolvingCycles
    // ยังต้อง "จ่ายออก" อีกเท่าไรในเดือนนี้
    due: cycle.paymentAction === null ? Math.max(0, cycle.totalDue) : 0,
    // ยอดหนี้ที่ยังกินวงเงินอยู่จริง ๆ ตอนนี้
    outstanding: Math.max(0, balance),
    carryForward: Math.max(0, cycle.closingBalance),
    credit: cycle.creditBalance,
    paymentAction: cycle.paymentAction,
    cycle
  };
}

// ---------------------------------------------------------------------------
// สรุปข้อมูล (คำนวณตอน GET เท่านั้น ไม่เก็บลงฐานข้อมูล — BR-006)
// ---------------------------------------------------------------------------

/** สถานะแผนตามตารางผ่อน — cancelled_early เป็นสถานะสุดท้าย (BR-CC-009) */
export function resolvePlanStatus(plan: PlanLike = {}): PlanStatusValue {
  if (plan.status === PLAN_STATUS.CANCELLED) return PLAN_STATUS.CANCELLED;
  const schedule = Array.isArray(plan.schedule) ? plan.schedule : [];
  if (schedule.length > 0 && schedule.every(row => row?.paid === true)) {
    return PLAN_STATUS.COMPLETED;
  }
  return PLAN_STATUS.ONGOING;
}

/** เพิ่มฟิลด์คำนวณให้แผนผ่อน */
export function summarisePlan(plan: PlanLike = {}): PlanLike & {
  installmentsPaid: number;
  installmentsRemaining: number;
  progressPercent: number;
  nextUnpaid: { no?: number; dueMonth?: string; payment?: number | string } | null;
  remainingPayable: number;
  remainingPrincipal: number;
  currentRate: unknown;
  rateRevisionCount: number;
} {
  const schedule = Array.isArray(plan.schedule) ? plan.schedule : [];
  // /api/credit-cards/rate-revisions เขียน rateRevisions แล้ว (ตั้งแต่ S4) — การอ่านแบบ
  // defensive ด้านล่างยังจำเป็นอยู่ เพื่อรองรับ plan เก่า/malformed ที่ยังไม่มีฟิลด์นี้
  const rateRevisions = (plan as { rateRevisions?: unknown }).rateRevisions;
  const total = schedule.length;
  const installmentsPaid = schedule.filter(row => row?.paid === true).length;
  const installmentsRemaining = Math.max(0, total - installmentsPaid);
  const isCancelled = plan.status === PLAN_STATUS.CANCELLED;
  const unpaidRows = isCancelled ? [] : schedule.filter(row => row?.paid !== true);
  const nextUnpaidRow = unpaidRows[0] || null;

  return {
    ...plan,
    installmentsPaid,
    installmentsRemaining,
    progressPercent: total > 0 ? round2((installmentsPaid / total) * 100) : 0,
    nextUnpaid: nextUnpaidRow
      ? { no: nextUnpaidRow.no, dueMonth: nextUnpaidRow.dueMonth, payment: nextUnpaidRow.payment }
      : null,
    remainingPayable: round2(unpaidRows.reduce((sum, row) => sum + (Number(row?.payment) || 0), 0)),
    remainingPrincipal: round2(unpaidRows.reduce((sum, row) => sum + (Number(row?.principal) || 0), 0)),
    // annualRate ที่เก็บไว้คืออัตราปัจจุบันเสมอ — echo เพื่อให้ UI อ่านชื่อเดียว (derived ไม่เก็บ)
    currentRate: plan.annualRate,
    rateRevisionCount: Array.isArray(rateRevisions) ? rateRevisions.length : 0
  };
}

/**
 * วันครบกำหนดถัดไปของบัตร — เดือนที่เร็วที่สุดจากงวดผ่อนที่ยังไม่ชำระ (แผน ongoing)
 * รวมกับเดือนของ cycle หมุนเวียนที่ยังไม่ตัดสินใจชำระ (BR-CC-014) เฉพาะ "หางที่ยังไม่ตัดสินใจ"
 *
 * กฎ (spec-credit-card-stale-overdue-due-date.md DD-1): cycle ที่ยังไม่ตัดสินใจ
 * (paymentAction null และ amountDue > 0) นับเป็นผู้สมัครก็ต่อเมื่อเดือนของมัน "ใหม่กว่า"
 * cycle ที่ตัดสินใจแล้ว ('full' / 'minimum' / 'partial') ล่าสุดในสาย — เพราะยอดยกมาถูกรวมใน totalDue
 * ของ cycle ที่ตัดสินใจทีหลังไปแล้ว (full = จ่ายหมด · minimum = ยอดที่เหลือยกไปเป็นแถวถัดไป)
 * ถ้าไม่มี cycle ที่ตัดสินใจเลย ทุก cycle ที่ยังไม่ตัดสินใจนับเหมือนเดิม
 * - cycle ที่ amountDue <= 0 ไม่เป็นผู้สมัครเสมอ และจะตัดหางก็ต่อเมื่อมี action ที่เก็บไว้
 * - เทียบเดือนด้วยค่า (YYYY-MM กว้างคงที่) ไม่ใช้ตำแหน่งใน array · ไม่แก้ input · ไม่อ่านธง truncated
 * - ผลลัพธ์ใหม่ไม่เคยเร็วกว่าเดิม (เท่าเดิม / ช้ากว่า / null) · แสดงผลอย่างเดียว ไม่แตะตัวเลขเงิน
 * - cycle ที่ตัดสินใจแล้วที่ลงเดือนหลัง asOfMonth ก็ตัดหางด้วย (OQ-2 ที่ผู้ใช้ยอมรับแล้ว)
 */
export function resolveCardNextDueDate(card: CardLike = {}, plans: PlanLike[] = [], derivedCycles: RevolvingCycleRow[] = []): string | null {
  const dueMonths: string[] = [];
  plans.forEach(plan => {
    if (plan?.status !== PLAN_STATUS.ONGOING) return;
    (Array.isArray(plan.schedule) ? plan.schedule : []).forEach(row => {
      if (row?.paid === true) return;
      if (typeof row?.dueMonth === 'string') dueMonths.push(row.dueMonth);
    });
  });
  const cycleRows = Array.isArray(derivedCycles) ? derivedCycles : [];
  // เดือนล่าสุดที่ตัดสินใจแล้ว (เทียบด้วยค่า ไม่ใช่ตำแหน่ง)
  let lastDecidedMonth: string | null = null;
  cycleRows.forEach(cycle => {
    // ตัดสินใจแล้ว = action ที่ถูกต้องและไม่ใช่ null ('full' | 'minimum' | 'partial') — undefined ไม่นับ (H-8)
    const decided = cycle?.paymentAction;
    if (!isValidPaymentAction(decided) || decided === null) return;
    const month = cycle?.month;
    if (typeof month !== 'string' || !MONTH_KEY_RE.test(month)) return;
    if (lastDecidedMonth === null || month.localeCompare(lastDecidedMonth) > 0) lastDecidedMonth = month;
  });
  cycleRows.forEach(cycle => {
    if (cycle?.paymentAction !== null) return;
    if (!(Number(cycle?.amountDue) > 0)) return;
    if (typeof cycle?.month !== 'string') return;
    if (lastDecidedMonth !== null && cycle.month.localeCompare(lastDecidedMonth) <= 0) return;
    dueMonths.push(cycle.month);
  });
  if (!dueMonths.length) return null;
  dueMonths.sort();
  // offset ข้ามเดือนคงที่ต่อบัตร (XM-3) รอบบิลที่เร็วที่สุดจึงได้วันครบกำหนดที่เร็วที่สุดเสมอ
  return resolveCardDueDate(card, dueMonths[0]);
}

/**
 * เพิ่มฟิลด์คำนวณให้บัตร
 * @param {object} card
 * @param {array} plans - แผนผ่อนทั้งหมดของผู้ใช้
 * @param {array} cycles - cycle หมุนเวียนที่เก็บจริงทั้งหมดของผู้ใช้ (ค่าเริ่มต้น [] เพื่อความเข้ากันได้)
 * @param {{asOfMonth?: string}} options
 */
export function summariseCard(
  card: CardLike = {},
  plans: PlanLike[] = [],
  cycles: StoredRevolvingCycle[] = [],
  options: { asOfMonth?: string; spendItems?: unknown } = {}
): CardLike & {
  annualRate: number;
  minPaymentPercent: number;
  remainingPayable: number;
  remainingPrincipal: number;
  installmentPayable: number;
  installmentPrincipal: number;
  revolvingTotalDue: number;
  revolvingMinDue: number;
  revolvingDue: number;
  revolvingDueMonth: string | null;
  revolvingOutstanding: number;
  revolvingCarryForward: number;
  revolvingAction: PaymentAction;
  revolvingCredit: number;
  payableRevolvingDue: number;
  payableRevolvingMonth: string | null;
  availableCredit: number;
  ongoingPlanCount: number;
  nextDueDate: string | null;
} {
  const cardPlans = plans.filter(plan => plan?.cardId === card.id);
  const ongoingPlans = cardPlans.filter(plan => plan?.status === PLAN_STATUS.ONGOING);

  let remainingPayable = 0;
  let remainingPrincipal = 0;
  ongoingPlans.forEach(plan => {
    (Array.isArray(plan.schedule) ? plan.schedule : []).forEach(row => {
      if (row?.paid === true) return;
      remainingPayable += Number(row?.payment) || 0;
      remainingPrincipal += Number(row?.principal) || 0;
    });
  });

  const asOfMonth = typeof options.asOfMonth === 'string' && MONTH_KEY_RE.test(options.asOfMonth)
    ? options.asOfMonth
    : getCurrentMonthKey();
  const normalisedCard = normaliseCardDefaults(card);
  const derivedCycles = buildRevolvingCyclesForData(
    normalisedCard,
    { cycles, spendItems: options.spendItems },
    { throughMonth: asOfMonth }
  );
  const revolving = summariseRevolving(derivedCycles, { asOfMonth });
  // รอบบิลที่ครบกำหนดชำระในเดือน asOfMonth (XM-6 · RR-2) — บัตรข้ามเดือนคือรอบ asOfMonth - 1
  // ซึ่งมีอยู่ใน derivedCycles แล้ว (throughMonth: asOfMonth) derive ตอน GET เท่านั้น ไม่เก็บ (XM-8)
  // ใช้แทน (ไม่ใช่บวกเพิ่ม) ยอดรอบปัจจุบันใน upcoming groups — ห้ามนำไปรวมใน totals (XM-9)
  const payableMonth = getPayableCycleMonth(card, asOfMonth);
  const payable = payableMonth === asOfMonth
    ? revolving
    : summariseRevolving(derivedCycles, { asOfMonth: payableMonth });

  // จ่ายขั้นต่ำแล้ว = ไม่ต้องจ่ายอะไรอีกเดือนนี้ (revolvingDue = 0)
  // แต่ยอดคงค้างยังกินวงเงินอยู่ (revolvingOutstanding) — บัตรจริงทำงานแบบนี้
  const installmentPayable = round2(remainingPayable);
  const installmentPrincipal = round2(remainingPrincipal);
  remainingPayable = round2(installmentPayable + revolving.due);
  remainingPrincipal = round2(installmentPrincipal + revolving.outstanding);

  const creditLimit = Number(card.creditLimit) || 0;
  return {
    ...normalisedCard,
    remainingPayable,
    remainingPrincipal,
    installmentPayable,
    installmentPrincipal,
    revolvingTotalDue: revolving.totalDue,
    revolvingMinDue: revolving.minDue,
    revolvingDue: revolving.due,
    revolvingDueMonth: revolving.cycle?.month ?? null,
    revolvingOutstanding: revolving.outstanding,
    revolvingCarryForward: revolving.carryForward,
    revolvingAction: revolving.paymentAction,
    // เครดิตแคชแบคแสดงแยกเท่านั้น ไม่หักหนี้ผ่อน/ไม่เพิ่ม availableCredit (N-1, BR-CC-031)
    revolvingCredit: revolving.credit,
    payableRevolvingDue: payable.due,
    payableRevolvingMonth: payable.cycle?.month ?? null,
    availableCredit: round2(Math.max(0, creditLimit - remainingPrincipal)),
    ongoingPlanCount: ongoingPlans.length,
    nextDueDate: resolveCardNextDueDate(card, ongoingPlans, derivedCycles)
  };
}

/** ยอดรวมทุกบัตรสำหรับ summary strip */
export function summariseTotals(summarisedCards: Array<Record<string, unknown>> = []): {
  remainingPayable: number;
  remainingPrincipal: number;
  creditLimit: number;
  availableCredit: number;
  revolvingDue: number;
  revolvingOutstanding: number;
  cardCount: number;
  ongoingPlanCount: number;
} {
  const totals = summarisedCards.reduce<{
    remainingPayable: number;
    remainingPrincipal: number;
    creditLimit: number;
    availableCredit: number;
    ongoingPlanCount: number;
    revolvingDue: number;
    revolvingOutstanding: number;
  }>((acc, card) => {
    acc.remainingPayable += Number(card.remainingPayable) || 0;
    acc.remainingPrincipal += Number(card.remainingPrincipal) || 0;
    acc.creditLimit += Number(card.creditLimit) || 0;
    acc.availableCredit += Number(card.availableCredit) || 0;
    acc.ongoingPlanCount += Number(card.ongoingPlanCount) || 0;
    acc.revolvingDue += Number(card.revolvingDue) || 0;
    acc.revolvingOutstanding += Number(card.revolvingOutstanding) || 0;
    return acc;
  }, {
    remainingPayable: 0,
    remainingPrincipal: 0,
    creditLimit: 0,
    availableCredit: 0,
    ongoingPlanCount: 0,
    revolvingDue: 0,
    revolvingOutstanding: 0
  });

  return {
    remainingPayable: round2(totals.remainingPayable),
    remainingPrincipal: round2(totals.remainingPrincipal),
    creditLimit: round2(totals.creditLimit),
    availableCredit: round2(totals.availableCredit),
    revolvingDue: round2(totals.revolvingDue),
    revolvingOutstanding: round2(totals.revolvingOutstanding),
    cardCount: summarisedCards.length,
    ongoingPlanCount: totals.ongoingPlanCount
  };
}

// ---------------------------------------------------------------------------
// Validation (ใช้ทั้งฝั่ง form และ API — API เป็นผู้ตัดสินเสมอ)
// ---------------------------------------------------------------------------

type CardInputLike = {
  name?: unknown;
  bankName?: unknown;
  bankAccountId?: unknown;
  last4?: unknown;
  creditLimit?: number | string | null;
  annualRate?: number | string | null;
  minPaymentPercent?: number | string | null;
  statementDay?: number | string | null;
  dueDay?: number | string | null;
  color?: unknown;
  bankIssuer?: unknown;
  cardType?: unknown;
};

/**
 * ตรวจข้อมูลบัตร
 * @param options.mode 'create' (ค่าเริ่มต้น): cardType ว่าง → 'credit_card', ค่าเสีย → errors.cardType,
 *   สินเชื่อบังคับ creditLimit = 0 · 'edit': value ไม่มีคีย์ cardType เลย เพื่อไม่ให้ merge ทับค่าที่เก็บไว้
 *   (การเทียบกับค่าเดิมและ 409 อยู่ที่ API เพราะฟังก์ชันนี้ไม่รู้จักบัตรที่เก็บไว้ — BR-CC-033)
 * @returns {{valid: boolean, errors: object, value: object}}
 */
export function validateCardInput(
  input: CardInputLike = {},
  { mode = 'create' }: { mode?: 'create' | 'edit' } = {}
): {
  valid: boolean;
  errors: Record<string, string>;
  value: {
    name: string;
    bankName: string;
    bankAccountId: string;
    last4: string;
    color: string;
    bankIssuer?: BankIssuerKey;
    cardType?: CardType;
    creditLimit: number;
    annualRate: number;
    minPaymentPercent: number;
    statementDay: number | typeof END_OF_MONTH_DUE_DAY;
    dueDay: number | typeof END_OF_MONTH_DUE_DAY;
  };
} {
  const errors: Record<string, string> = {};

  const name = String(input.name ?? '').trim();
  if (!name) errors.name = 'กรุณาระบุชื่อบัตร';
  else if (name.length > 40) errors.name = 'ชื่อบัตรยาวได้ไม่เกิน 40 ตัวอักษร';

  const bankName = String(input.bankName ?? '').trim();
  if (bankName.length > 40) errors.bankName = 'ชื่อธนาคารยาวได้ไม่เกิน 40 ตัวอักษร';

  const bankAccountId = typeof input.bankAccountId === 'string' ? input.bankAccountId.trim() : '';
  if (bankAccountId.length > 80) errors.bankAccountId = 'บัญชีที่เลือกไม่ถูกต้อง';

  const last4 = String(input.last4 ?? '').trim();
  if (last4 && !/^\d{4}$/.test(last4)) errors.last4 = 'ต้องเป็นตัวเลข 4 หลัก';

  const rawLimit = input.creditLimit === undefined || input.creditLimit === null || input.creditLimit === ''
    ? 0
    : toAmount(input.creditLimit);
  if (!Number.isFinite(rawLimit) || rawLimit < 0) errors.creditLimit = 'วงเงินต้องเป็นตัวเลขไม่ติดลบ';

  // ยอดใช้จ่ายหมุนเวียน — ว่าง = ใช้ค่าเริ่มต้น (BR-CC-017)
  const rawAnnualRate = input.annualRate === undefined || input.annualRate === null || input.annualRate === ''
    ? DEFAULT_ANNUAL_RATE
    : toAmount(input.annualRate);
  if (!Number.isFinite(rawAnnualRate) || rawAnnualRate < 0 || rawAnnualRate > 100) {
    errors.annualRate = 'ดอกเบี้ยต่อปีต้องอยู่ระหว่าง 0–100%';
  }

  // พื้นขั้นต่ำคือ 1 ไม่ใช่ 0 — ที่ 0 ยอดจะไม่มีวันลดแต่ UI จะบอกว่า "ชำระแล้ว"
  const rawMinPercent = input.minPaymentPercent === undefined || input.minPaymentPercent === null || input.minPaymentPercent === ''
    ? DEFAULT_MIN_PAYMENT_PERCENT
    : toAmount(input.minPaymentPercent);
  if (!Number.isFinite(rawMinPercent) || rawMinPercent < 1 || rawMinPercent > 100) {
    errors.minPaymentPercent = 'ขั้นต่ำต้องอยู่ระหว่าง 1–100%';
  }

  const statementDay = normaliseDayValue(input.statementDay, { fallbackToEom: true });
  if (statementDay === null) errors.statementDay = 'วันสรุปยอดต้องอยู่ระหว่าง 1–31 หรือสิ้นเดือน';

  const dueDay = normaliseDayValue(input.dueDay, { fallbackToEom: true });
  if (dueDay === null) errors.dueDay = 'วันครบกำหนดต้องอยู่ระหว่าง 1–31 หรือสิ้นเดือน';

  const color = typeof input.color === 'string' && CARD_COLORS.includes(input.color) ? input.color : CARD_COLORS[0];

  const isCreate = mode !== 'edit';
  const hasCardType = input.cardType !== undefined && input.cardType !== null && input.cardType !== '';
  if (isCreate && hasCardType && !isCardType(input.cardType)) errors.cardType = 'ประเภทไม่ถูกต้อง';
  const cardType: CardType = isCardType(input.cardType) ? input.cardType : DEFAULT_CARD_TYPE;
  const creditLimit = Number.isFinite(rawLimit) && rawLimit >= 0 ? round2(rawLimit) : 0;

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    value: {
      name,
      bankName,
      bankAccountId,
      last4,
      color,
      ...(isBankIssuerKey(input.bankIssuer) ? { bankIssuer: input.bankIssuer } : {}),
      ...(isCreate ? { cardType } : {}),
      // สินเชื่อไม่มีวงเงิน — ไม่เชื่อค่าที่ client ส่งมา (BR-CC-033)
      creditLimit: isCreate && isLoanCardType(cardType) ? 0 : creditLimit,
      annualRate: Number.isFinite(rawAnnualRate) ? round2(rawAnnualRate) : DEFAULT_ANNUAL_RATE,
      minPaymentPercent: Number.isFinite(rawMinPercent) ? round2(rawMinPercent) : DEFAULT_MIN_PAYMENT_PERCENT,
      statementDay: statementDay === null ? END_OF_MONTH_DUE_DAY : statementDay,
      dueDay: dueDay === null ? END_OF_MONTH_DUE_DAY : dueDay
    }
  };
}

type RevolvingCycleInputLike = {
  cardId?: unknown;
  month?: unknown;
  newSpend?: number | string | null;
};

/**
 * ตรวจข้อมูลยอดใช้จ่ายหมุนเวียนที่ผู้ใช้กรอก
 * รับเฉพาะ cardId / month / newSpend — ฟิลด์การเงินอื่นทั้งหมด server คำนวณเอง (BR-CC-013)
 * @returns {{valid: boolean, errors: object, value: {cardId: string, month: string, newSpend: number}}}
 */
export function validateRevolvingCycleInput(input: RevolvingCycleInputLike = {}): {
  valid: boolean;
  errors: Record<string, string>;
  value: { cardId: string; month: string; newSpend: number };
} {
  const errors: Record<string, string> = {};

  const cardId = String(input.cardId ?? '').trim();
  if (!cardId) errors.cardId = 'กรุณาเลือกบัตร';

  const month = String(input.month ?? '').trim();
  if (!MONTH_KEY_RE.test(month)) errors.month = 'เดือนต้องอยู่ในรูปแบบ YYYY-MM';

  const rawSpend = input.newSpend === undefined || input.newSpend === null || input.newSpend === ''
    ? 0
    : toAmount(input.newSpend);
  // การคืนเงิน/เครดิตยังไม่ถูกโมเดลในรอบนี้ ค่าติดลบจึงเป็น 400
  if (!Number.isFinite(rawSpend) || rawSpend < 0) {
    errors.newSpend = 'ยอดใช้จ่ายต้องเป็นตัวเลขไม่ติดลบ';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    value: {
      cardId,
      month,
      newSpend: Number.isFinite(rawSpend) && rawSpend >= 0 ? round2(rawSpend) : 0
    }
  };
}

type SpendItemInputLike = {
  id?: unknown;
  cardId?: unknown;
  purchaseDate?: unknown;
  name?: unknown;
  amount?: unknown;
  [key: string]: unknown;
};

/**
 * ตรวจรายการใช้จ่ายไม่ผ่อน (SPEND-3) — ไม่รับ month จาก client; server derive จาก purchaseDate
 * ฟิลด์อื่นทั้งหมด (newSpend, source, totalDue, …) ไม่ถูกอ่านเลย จึงไม่มีทางถูกเก็บ
 * mode 'create': ต้องมี cardId / purchaseDate / name / amount
 * mode 'update': ต้องมี id และอย่างน้อยหนึ่งใน name / amount / purchaseDate
 *   (cardId แก้ไม่ได้; month คำนวณจาก purchaseDate)
 * error shape เดียวกับ validateRevolvingCycleInput
 */
export function validateSpendItemInput(
  input: SpendItemInputLike = {},
  { mode = 'create' }: { mode?: 'create' | 'update' } = {}
): {
  valid: boolean;
  errors: Record<string, string>;
  value: { id: string; cardId: string; purchaseDate?: string; name?: string; amount?: number };
} {
  const errors: Record<string, string> = {};
  const source: SpendItemInputLike = input && typeof input === 'object' ? input : {};
  const isUpdate = mode === 'update';

  const id = typeof source.id === 'string' ? source.id.trim() : '';
  if (isUpdate && !SPEND_ITEM_ID_RE.test(id)) errors.id = 'รหัสรายการไม่ถูกต้อง';

  const cardId = isUpdate ? '' : String(source.cardId ?? '').trim();
  if (!isUpdate && !cardId) errors.cardId = 'กรุณาเลือกบัตร';

  const hasPurchaseDate = source.purchaseDate !== undefined && source.purchaseDate !== null;
  let purchaseDate: string | undefined;
  if (!isUpdate || hasPurchaseDate) {
    if (isValidPurchaseDate(source.purchaseDate)) purchaseDate = source.purchaseDate;
    else errors.purchaseDate = hasPurchaseDate ? 'วันที่ซื้อไม่ถูกต้อง' : 'กรุณาเลือกวันที่ซื้อ';
  }

  const hasName = source.name !== undefined && source.name !== null;
  const hasAmount = source.amount !== undefined && source.amount !== null && source.amount !== '';

  let name: string | undefined;
  if (hasName || !isUpdate) {
    const trimmed = typeof source.name === 'string' ? source.name.trim() : '';
    if (!trimmed) errors.name = 'กรุณาระบุชื่อรายการ';
    else if (trimmed.length > MAX_SPEND_ITEM_NAME_LENGTH) {
      errors.name = `ชื่อรายการยาวได้ไม่เกิน ${MAX_SPEND_ITEM_NAME_LENGTH} ตัวอักษร`;
    } else {
      name = trimmed;
    }
  }

  let amount: number | undefined;
  if (hasAmount || !isUpdate) {
    const raw = typeof source.amount === 'number' || typeof source.amount === 'string'
      ? toAmount(source.amount)
      : NaN;
    if (!Number.isFinite(raw) || raw < 0 || raw > MAX_SPEND_ITEM_AMOUNT) {
      errors.amount = 'ยอดเงินต้องเป็นตัวเลขไม่ติดลบ';
    } else {
      amount = round2(raw);
    }
  }

  if (isUpdate && !hasName && !hasAmount && !hasPurchaseDate) errors.item = 'ไม่มีข้อมูลให้แก้ไข';

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    value: {
      id,
      cardId,
      ...(purchaseDate !== undefined ? { purchaseDate } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(amount !== undefined ? { amount } : {})
    }
  };
}

type PlanInputLike = {
  cardId?: unknown;
  itemName?: unknown;
  totalPrice?: number | string;
  months?: number | string;
  startMonth?: unknown;
  purchaseDate?: unknown;
  interestMode?: unknown;
  manualFeePerMonth?: number | string | null;
  annualRate?: number | string;
  calcMethod?: unknown;
};

/**
 * ตรวจข้อมูลแผนผ่อน
 * @param options.requirePurchaseDate บังคับให้ต้องมี purchaseDate หรือไม่ (ค่าเริ่มต้น false —
 *   caller-scoped per D-1: plan ใหม่ (POST) บังคับ, plan เก่า (legacy PUT) ไม่บังคับ)
 * @param options.cardType ประเภทของบัตรที่ resolve แล้วโดย caller (ค่าเริ่มต้น 'credit_card') —
 *   สินเชื่อ: เพดาน 480 งวด และต้องเป็น calculated + effective เท่านั้น (BR-CC-035)
 * @returns {{valid: boolean, errors: object, value: object}}
 */
export function validatePlanInput(
  input: PlanInputLike = {},
  { requirePurchaseDate = false, cardType = DEFAULT_CARD_TYPE }: { requirePurchaseDate?: boolean; cardType?: unknown } = {}
): {
  valid: boolean;
  errors: Record<string, string>;
  value: {
    cardId: string;
    itemName: string;
    totalPrice: number;
    months: number;
    startMonth: string;
    purchaseDate: string;
    interestMode: string;
    manualFeePerMonth: number;
    annualRate: number;
    calcMethod: string | null;
  };
} {
  const errors: Record<string, string> = {};
  const isLoan = isLoanCardType(cardType);

  const cardId = String(input.cardId ?? '').trim();
  if (!cardId) errors.cardId = 'กรุณาเลือกบัตร';

  const itemName = String(input.itemName ?? '').trim();
  if (!itemName) errors.itemName = 'กรุณาระบุชื่อสินค้า';
  else if (itemName.length > 60) errors.itemName = 'ชื่อสินค้ายาวได้ไม่เกิน 60 ตัวอักษร';

  const totalPrice = toAmount(input.totalPrice ?? '');
  if (!Number.isFinite(totalPrice) || totalPrice <= 0) errors.totalPrice = 'ราคาต้องมากกว่า 0';

  const monthsValue = Number(input.months);
  const months = Number.isFinite(monthsValue) ? Math.floor(monthsValue) : NaN;
  const maxMonths = isLoan ? MAX_LOAN_INSTALLMENTS_PER_PLAN : MAX_INSTALLMENTS_PER_PLAN;
  if (!Number.isFinite(months) || months < 1 || months > maxMonths) {
    errors.months = `จำนวนงวดต้องอยู่ระหว่าง 1–${maxMonths}`;
  }

  const startMonth = String(input.startMonth ?? '').trim();
  if (!MONTH_KEY_RE.test(startMonth)) errors.startMonth = 'กรุณาเลือกเดือนเริ่มผ่อน';

  // purchaseDate ไม่ผูกกับ startMonth — ไม่เคยใช้คำนวณหรือตรวจ startMonth (BR-CC-026, ผู้ใช้ override ได้)
  // requirePurchaseDate เป็น caller-scoped (D-1): ค่าเริ่มต้น false ทำให้ caller เดิมทุกจุดพฤติกรรมเหมือนเดิม
  const hasPurchaseDate = input.purchaseDate !== undefined
    && input.purchaseDate !== null
    && input.purchaseDate !== '';
  const purchaseDateText = hasPurchaseDate ? String(input.purchaseDate).trim() : '';
  if (!hasPurchaseDate) {
    if (requirePurchaseDate) errors.purchaseDate = 'กรุณาเลือกวันที่ซื้อ';
  } else if (!isValidPurchaseDate(purchaseDateText)) {
    errors.purchaseDate = 'วันที่ซื้อไม่ถูกต้อง';
  }
  // ไม่เขียน '' เข้า value เมื่อไม่ผ่าน/ไม่มีค่า — ให้ composePlan (ขั้นตอนถัดไป) omit คีย์นี้เอง
  const purchaseDate = errors.purchaseDate ? '' : purchaseDateText;

  const interestMode = typeof input.interestMode === 'string' && INTEREST_MODES.some(mode => mode === input.interestMode)
    ? input.interestMode
    : 'manual';

  let manualFeePerMonth = 0;
  let annualRate = 0;
  let calcMethod: string | null = null;

  if (interestMode === 'manual') {
    const fee = input.manualFeePerMonth === undefined
      || input.manualFeePerMonth === null
      || input.manualFeePerMonth === ''
      ? 0
      : toAmount(input.manualFeePerMonth);
    if (!Number.isFinite(fee) || fee < 0) errors.manualFeePerMonth = 'ต้องเป็นตัวเลขไม่ติดลบ';
    else manualFeePerMonth = round2(fee);
  } else {
    const rate = toAmount(input.annualRate ?? '');
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      errors.annualRate = 'อัตราดอกเบี้ยต้องอยู่ระหว่าง 0–100';
    } else {
      annualRate = rate;
    }
    if (typeof input.calcMethod === 'string' && CALC_METHODS.some(method => method === input.calcMethod)) {
      calcMethod = input.calcMethod;
    } else {
      errors.calcMethod = 'กรุณาเลือกวิธีคำนวณ';
    }
  }

  // ตรวจเพิ่มบนผลของบล็อกด้านบน ไม่ coerce ค่า — สินเชื่อคำนวณแบบลดต้นลดดอกเท่านั้น (BR-CC-035)
  if (isLoan) {
    const loanOnlyMessage = 'สินเชื่อคำนวณแบบลดต้นลดดอกเท่านั้น';
    if (interestMode !== 'calculated') errors.interestMode = loanOnlyMessage;
    if (calcMethod !== 'effective') errors.calcMethod = loanOnlyMessage;
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    value: {
      cardId,
      itemName,
      totalPrice: Number.isFinite(totalPrice) ? round2(totalPrice) : 0,
      months: Number.isFinite(months) ? months : 0,
      startMonth,
      purchaseDate,
      interestMode,
      manualFeePerMonth,
      annualRate,
      calcMethod
    }
  };
}
