// revolvingDailyInterest.ts
// ดอกเบี้ยรายวันของยอดหมุนเวียน + ตัวตรวจการชำระขั้นต่ำ/บางส่วน (spec PP-2, PP-4, PP-9)
//
// โมดูลบริสุทธิ์ ใช้ได้ทั้ง client และ server (ห้าม import backend) — ใช้ร่วมกันโดย
// buildRevolvingCycles (ตัวเลขจริงตอนอ่าน), ทั้งสอง API route (ตรวจก่อนเขียน) และทั้งสอง dialog
// (พรีวิว) จึง "พรีวิว == ผลหลังบันทึก" เสมอ ⚠ ไม่มีค่าใดในไฟล์นี้ถูกเก็บลงฐานข้อมูล
//
// วันที่ทั้งหมดเป็น 'YYYY-MM-DD' และคำนวณจาก component (Date.UTC) เท่านั้น
// ห้าม new Date('YYYY-MM-DD') (parse เป็น UTC midnight ดู comment ใน isValidPurchaseDate)

import {
  round2,
  toAmount,
  addMonths,
  isValidPurchaseDate,
  resolveStatementCutoffDate
} from './creditCardBasics';

const MS_PER_DAY = 86400000;

/** รายการซื้อหนึ่งรายการของรอบบิล — purchaseDate null = ไม่มีวันที่ (migrate มา / newSpend เดิม) ใช้วันสรุปยอด */
export type RevolvingPurchase = { amount: number; purchaseDate: string | null };

export type RevolvingDailyInterestInput = {
  annualRate: number;
  /** S_M */
  statementDate: string;
  /** S_{M+1} */
  nextStatementDate: string;
  /** P */
  paymentDate: string;
  purchases: RevolvingPurchase[];
  /** ใช้เมื่อรอบไม่มีรายการเลย (cycle เก่าที่มีแต่ newSpend) → รายการเสมือนหนึ่งรายการไม่มีวันที่ */
  newSpend: number;
  cashbackAmount: number;
  /** C — ติดลบได้ (เครดิตยกมา) */
  carriedBalance: number;
  /** T */
  totalDue: number;
  /** A */
  paymentAmount: number;
};

export type RevolvingDailyInterestResult = {
  interest: number;
  remaining: number;
  closingBalance: number;
  days: { carried: number; remainder: number };
  carriedPrincipal: number;
  purchases: Array<RevolvingPurchase & { effectiveDate: string; principal: number; days: number }>;
};

/** คู่ Y/M/D ของ 'YYYY-MM-DD' ที่ถูกต้อง — ไม่ถูกต้อง = null */
function parseDateKey(value: unknown): [number, number, number] | null {
  if (!isValidPurchaseDate(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  return [year, month, day];
}

function dateKeyToUtc(value: unknown): number | null {
  const parts = parseDateKey(value);
  if (!parts) return null;
  return Date.UTC(parts[0], parts[1] - 1, parts[2]);
}

/** จำนวนวันปฏิทิน from → to (ไม่สนเวลา/โซนเวลา) clamp ≥ 0 · วันที่ไม่ถูกต้อง = 0 */
export function daysBetweenDateKeys(from: string, to: string): number {
  const a = dateKeyToUtc(from);
  const b = dateKeyToUtc(to);
  if (a === null || b === null) return 0;
  return Math.max(0, Math.round((b - a) / MS_PER_DAY));
}

/** เลื่อนวันที่ไป n วัน · ไม่ถูกต้อง = null */
export function addDaysToDateKey(value: string, days: number): string | null {
  const base = dateKeyToUtc(value);
  if (base === null) return null;
  const shifted = new Date(base + Math.trunc(days) * MS_PER_DAY);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

/** อ่านรายการซื้อแบบ defensive เหมือน sumSpendItemsByMonth: ค่าเสีย/ติดลบ = 0 · วันที่เสีย = null */
export function toRevolvingPurchase(amount: unknown, purchaseDate: unknown): RevolvingPurchase {
  const numeric = typeof amount === 'number' || typeof amount === 'string' ? toAmount(amount) : NaN;
  return {
    amount: Math.max(0, numeric || 0),
    purchaseDate: isValidPurchaseDate(purchaseDate) ? purchaseDate : null
  };
}

/**
 * ดอกเบี้ยรายวันของรอบบิลหนึ่ง (PP-2 + OQ-PP-1/2 ที่ผู้ใช้ตัดสินแล้ว)
 * pool = แคชแบค + เครดิตยกมา (−C เมื่อ C < 0) หักจากรายการเก่าสุดก่อน (เรียงตามวันที่มีผล, เสถียร)
 * pool ที่เหลือหลังหักทุกรายการ → ลดยอดยกมา C (เมื่อ C > 0) ไม่ติดลบ
 * raw = Σ principal·r·days(eff→P) + C_eff·r·days(S_M→P) + max(0, T−A)·r·days(P→S_{M+1}), r = rate/100/365
 * ปัดครั้งเดียวที่ผลรวมของรอบ — ห้ามปัดทีละเทอม · ไม่แก้ input
 */
export function computeRevolvingDailyInterest(input: RevolvingDailyInterestInput): RevolvingDailyInterestResult {
  const statementDate = input.statementDate;
  const paymentDate = input.paymentDate;
  const rawPurchases: RevolvingPurchase[] = Array.isArray(input.purchases) && input.purchases.length
    ? input.purchases.map(item => toRevolvingPurchase(item?.amount, item?.purchaseDate))
    : [toRevolvingPurchase(input.newSpend, null)];

  const ordered = rawPurchases
    .map((item, index) => ({ ...item, index, effectiveDate: item.purchaseDate ?? statementDate }))
    // เรียงตามวันที่มีผลจากเก่าไปใหม่ · วันเดียวกันคงลำดับเดิม (วันเท่ากันได้จำนวนวันเท่ากัน ผลจึงไม่ขึ้นกับลำดับ)
    .sort((a, b) => (a.effectiveDate === b.effectiveDate ? a.index - b.index : a.effectiveDate.localeCompare(b.effectiveDate)));

  const carried = Number(input.carriedBalance) || 0;
  let pool = Math.max(0, Number(input.cashbackAmount) || 0) + Math.max(0, -carried);

  const allocated = ordered.map(item => {
    const take = Math.min(item.amount, pool);
    pool -= take;
    const principal = item.amount - take;
    return { ...item, principal, days: daysBetweenDateKeys(item.effectiveDate, paymentDate) };
  });
  const carriedPrincipal = carried > 0 ? Math.max(0, carried - pool) : 0;

  const totalDue = Number(input.totalDue) || 0;
  const paymentAmount = Number(input.paymentAmount) || 0;
  const remainderPrincipal = Math.max(0, totalDue - paymentAmount);
  const carriedDays = daysBetweenDateKeys(statementDate, paymentDate);
  const remainderDays = daysBetweenDateKeys(paymentDate, input.nextStatementDate);

  // ผลรวม (ยอด × วัน) ก่อนคูณอัตรา — ลดความคลาดเคลื่อนทศนิยมก่อนปัดครั้งเดียว
  const weighted = allocated.reduce((sum, item) => sum + item.principal * item.days, 0)
    + carriedPrincipal * carriedDays
    + remainderPrincipal * remainderDays;
  const annualRate = Math.max(0, Number(input.annualRate) || 0);
  const interest = round2((weighted * annualRate) / 100 / 365);
  const remaining = round2(totalDue - paymentAmount);

  // ตัด index ภายในออก — ผลลัพธ์ไม่เปิดเผยลำดับภายใน
  const purchases = allocated
    .sort((a, b) => a.index - b.index)
    .map(item => ({
      amount: item.amount,
      purchaseDate: item.purchaseDate,
      effectiveDate: item.effectiveDate,
      principal: item.principal,
      days: item.days
    }));

  return {
    interest,
    remaining,
    closingBalance: round2(totalDue - paymentAmount + interest),
    days: { carried: carriedDays, remainder: remainderDays },
    carriedPrincipal,
    purchases
  };
}

// ---------------------------------------------------------------------------
// Preview basis (PP-9) และตัวตรวจ (PP-4)
// ---------------------------------------------------------------------------

/** ข้อมูลพื้นฐานของรอบบิลสำหรับพรีวิว/ตรวจ — derive เสมอ ไม่เก็บ */
export type RevolvingPaymentBasis = {
  annualRate: number;
  statementDate: string | null;
  nextStatementDate: string | null;
  today: string;
  dateMin: string | null;
  dateMax: string | null;
  carriedBalance: number;
  cashbackAmount: number;
  newSpend: number;
  totalDue: number;
  minPaymentDue: number;
  purchases: RevolvingPurchase[];
};

type BasisRowLike = {
  carriedBalance?: number;
  cashbackAmount?: number;
  newSpend?: number;
  totalDue?: number;
  minPaymentDue?: number;
} | null | undefined;

/** วันสรุปยอดของรอบบิล M และ M+1 (clamp สิ้นเดือน · statementDay ว่าง = สิ้นเดือน) */
export function resolveRevolvingStatementWindow(
  statementDay: unknown,
  month: string
): { statementDate: string | null; nextStatementDate: string | null } {
  const day = typeof statementDay === 'number' || typeof statementDay === 'string' ? statementDay : null;
  return {
    statementDate: resolveStatementCutoffDate(day, month),
    nextStatementDate: resolveStatementCutoffDate(day, addMonths(month, 1))
  };
}

/**
 * basis ของรอบ M จากแถวของสายที่ rebuild แล้ว (row null = เดือนไม่มีแถว → T = 0)
 * annualRate ต้องเป็นค่าหลัง normaliseCardDefaults · today = วันที่ Asia/Bangkok ของ request
 */
export function buildRevolvingPaymentBasis(params: {
  annualRate: number;
  statementDay: unknown;
  month: string;
  row: BasisRowLike;
  purchases: RevolvingPurchase[];
  today: string;
}): RevolvingPaymentBasis {
  const { statementDate, nextStatementDate } = resolveRevolvingStatementWindow(params.statementDay, params.month);
  const row = params.row || {};
  const dateMin = statementDate ? addDaysToDateKey(statementDate, 1) : null;
  const dateMax = nextStatementDate
    ? (params.today && params.today.localeCompare(nextStatementDate) < 0 ? params.today : nextStatementDate)
    : null;
  return {
    annualRate: Math.max(0, Number(params.annualRate) || 0),
    statementDate,
    nextStatementDate,
    today: params.today,
    dateMin,
    dateMax,
    carriedBalance: Number(row.carriedBalance) || 0,
    cashbackAmount: Number(row.cashbackAmount) || 0,
    newSpend: Number(row.newSpend) || 0,
    totalDue: Number(row.totalDue) || 0,
    minPaymentDue: Number(row.minPaymentDue) || 0,
    purchases: (Array.isArray(params.purchases) ? params.purchases : []).map(item => ({
      amount: item.amount,
      purchaseDate: item.purchaseDate
    }))
  };
}

export type RevolvingPaymentErrorCode =
  | 'nothing_due'
  | 'partial_unavailable'
  | 'payment_amount_invalid'
  | 'payment_amount_below_minimum'
  | 'payment_amount_not_below_total'
  | 'payment_date_invalid'
  | 'payment_date_out_of_range'
  | 'payment_date_in_future';

export type RevolvingPaymentValidation =
  | { ok: true; amount: number | null; date: string | null }
  | { ok: false; code: RevolvingPaymentErrorCode; field?: 'paymentAmount' | 'paymentDate' };

type ValidationBasis = Pick<RevolvingPaymentBasis, 'totalDue' | 'minPaymentDue' | 'statementDate' | 'nextStatementDate' | 'today'>;

/** อ่านยอดที่ผู้ใช้กรอก (ตัวเลข หรือข้อความมี comma ได้) → round2 · อ่านไม่ได้ = null */
export function parseRevolvingPaymentAmount(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const numeric = toAmount(value);
  if (!Number.isFinite(numeric)) return null;
  return round2(numeric);
}

/**
 * true เมื่อไม่มียอดทศนิยม 2 ตำแหน่ง A ใดที่ max(m, 0.01) ≤ A < T (R4 item 8)
 */
export function isPartialPaymentUnavailable(totalDue: number, minPaymentDue: number): boolean {
  return Math.max(minPaymentDue, 0.01) >= totalDue;
}

/**
 * ตัวตรวจเดียวของ PP-4 — ใช้ทั้ง server (ผู้ตัดสิน) และ client (ข้อความเท่านั้น)
 * full ผ่านเสมอ (ไม่อ่านยอด/วันที่) · minimum ใช้ยอด = m ของ basis (ไม่อ่านยอดจาก client)
 */
export function validateRevolvingPayment(
  basis: ValidationBasis,
  request: { action: unknown; paymentAmount?: unknown; paymentDate?: unknown }
): RevolvingPaymentValidation {
  const action = request.action;
  if (action !== 'minimum' && action !== 'partial') return { ok: true, amount: null, date: null };

  const totalDue = Number(basis.totalDue) || 0;
  const minPaymentDue = Number(basis.minPaymentDue) || 0;
  if (!(totalDue > 0)) return { ok: false, code: 'nothing_due' };

  let amount: number;
  if (action === 'partial') {
    if (isPartialPaymentUnavailable(totalDue, minPaymentDue)) return { ok: false, code: 'partial_unavailable' };
    const parsed = parseRevolvingPaymentAmount(request.paymentAmount);
    if (parsed === null || parsed <= 0) return { ok: false, code: 'payment_amount_invalid', field: 'paymentAmount' };
    if (parsed < minPaymentDue) return { ok: false, code: 'payment_amount_below_minimum', field: 'paymentAmount' };
    if (parsed >= totalDue) return { ok: false, code: 'payment_amount_not_below_total', field: 'paymentAmount' };
    amount = parsed;
  } else {
    // OQ-PP-11: ขั้นต่ำที่ปัดเป็น 0.00 บันทึกได้ (เหมือนวิธีรายเดือน)
    amount = minPaymentDue;
  }

  const date = request.paymentDate;
  if (!isValidPurchaseDate(date)) return { ok: false, code: 'payment_date_invalid', field: 'paymentDate' };
  const { statementDate, nextStatementDate, today } = basis;
  if (!statementDate || !nextStatementDate
    || date.localeCompare(statementDate) <= 0
    || date.localeCompare(nextStatementDate) > 0) {
    return { ok: false, code: 'payment_date_out_of_range', field: 'paymentDate' };
  }
  if (typeof today !== 'string' || date.localeCompare(today) > 0) {
    return { ok: false, code: 'payment_date_in_future', field: 'paymentDate' };
  }
  return { ok: true, amount, date };
}

/** รายละเอียดข้อผิดพลาดที่ส่งกลับ client — ค่าขอบเขตทั้งหมดมาจาก server (ไม่ echo ค่าที่ส่งมา) */
export type RevolvingPaymentErrorDetail = {
  code: RevolvingPaymentErrorCode;
  field?: 'paymentAmount' | 'paymentDate';
  message: string;
  minPaymentDue: number;
  totalDue: number;
  dateMin: string | null;
  dateMax: string | null;
};

export function buildRevolvingPaymentErrorDetail(
  basis: RevolvingPaymentBasis,
  failure: { code: RevolvingPaymentErrorCode; field?: 'paymentAmount' | 'paymentDate' }
): RevolvingPaymentErrorDetail {
  return {
    code: failure.code,
    ...(failure.field ? { field: failure.field } : {}),
    message: revolvingPaymentErrorMessage(failure.code, {
      minPaymentDue: basis.minPaymentDue,
      statementDate: basis.statementDate,
      nextStatementDate: basis.nextStatementDate
    }),
    minPaymentDue: basis.minPaymentDue,
    totalDue: basis.totalDue,
    dateMin: basis.dateMin,
    dateMax: basis.dateMax
  };
}

type StoredPaymentLike = { paymentAction?: unknown; paymentAmount?: unknown; paymentDate?: unknown };

/**
 * กติกา "ยกเลิกก่อน" (PP-4): คำขอ action ที่ไม่ใช่ null เทียบกับ action ที่เก็บไว้ (ไม่ใช่ null)
 * 'identical' = action เดียวกัน (+ ยอด/วันที่เดียวกันสำหรับ partial, วันที่เดียวกันสำหรับ minimum — ยอดของ
 * minimum เป็น snapshot ของ server จึงไม่เทียบ, R4 item 9) · ยอดที่อ่านไม่ได้เทียบกับ partial = 'differs' (H-5)
 */
export function compareRevolvingPaymentRequest(
  stored: StoredPaymentLike,
  request: { action: unknown; paymentAmount?: unknown; paymentDate?: unknown }
): 'identical' | 'differs' {
  if (stored.paymentAction !== request.action) return 'differs';
  if (request.action === 'full') return 'identical';
  if (request.paymentDate !== stored.paymentDate) return 'differs';
  if (request.action === 'partial') {
    const requested = parseRevolvingPaymentAmount(request.paymentAmount);
    const storedAmount = parseRevolvingPaymentAmount(stored.paymentAmount);
    if (requested === null || storedAmount === null || requested !== storedAmount) return 'differs';
  }
  return 'identical';
}

/**
 * ตัด key ของการชำระรายวันออกจาก cycle ที่เก็บไว้ (ยกเลิกการชำระ / เขียน full) — ใช้ rest destructuring
 * ไม่ใช่การตั้ง undefined เพราะ Mongo driver แปลง undefined เป็น null (H-2)
 */
export function omitRevolvingPaymentKeys<T extends Record<string, unknown>>(
  cycle: T
): Omit<T, 'paymentAmount' | 'paymentDate' | 'interestMethod'> {
  const { paymentAmount: _amount, paymentDate: _date, interestMethod: _method, ...rest } = cycle;
  return rest;
}

/**
 * ฟิลด์ที่เขียนลง cycle ตอนบันทึก action ใหม่ (PP-1): interestMethod 'daily' ทุก action ใหม่
 * minimum/partial เพิ่ม paymentAmount (ยอดจากตัวตรวจ: minimum = m ของ server) และ paymentDate
 */
export function buildRevolvingPaymentFields(
  action: 'full' | 'minimum' | 'partial',
  validation: { amount: number | null; date: string | null }
): { interestMethod: 'daily'; paymentAmount?: number; paymentDate?: string } {
  if (action === 'full' || validation.amount === null || validation.date === null) return { interestMethod: 'daily' };
  return { paymentAmount: validation.amount, paymentDate: validation.date, interestMethod: 'daily' };
}

/** พรีวิวของ dialog จาก basis (ฟังก์ชันเดียวกับที่ buildRevolvingCycles ใช้) */
export function computeRevolvingPaymentPreview(
  basis: RevolvingPaymentBasis,
  paymentAmount: number,
  paymentDate: string
): RevolvingDailyInterestResult | null {
  if (!basis.statementDate || !basis.nextStatementDate) return null;
  return computeRevolvingDailyInterest({
    annualRate: basis.annualRate,
    statementDate: basis.statementDate,
    nextStatementDate: basis.nextStatementDate,
    paymentDate,
    purchases: basis.purchases,
    newSpend: basis.newSpend,
    cashbackAmount: basis.cashbackAmount,
    carriedBalance: basis.carriedBalance,
    totalDue: basis.totalDue,
    paymentAmount
  });
}

// ---------------------------------------------------------------------------
// ข้อความภาษาไทย (UX_SPEC §Revolving partial payment · Interaction)
// ---------------------------------------------------------------------------

const THAI_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

function formatDateTh(value: string | null | undefined): string {
  const parts = parseDateKey(value);
  if (!parts) return '';
  return `${parts[2]} ${THAI_MONTHS_SHORT[parts[1] - 1]} ${parts[0] + 543}`;
}

function formatBaht(value: number): string {
  return (Number(value) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** ข้อความของรหัสข้อผิดพลาด — ใช้ค่าขอบเขตจาก server เสมอ (ไม่ echo ค่าที่ผู้ใช้ส่งมา) */
export function revolvingPaymentErrorMessage(
  code: string,
  bounds: { minPaymentDue?: number; statementDate?: string | null; nextStatementDate?: string | null; paymentAmountMissing?: boolean } = {}
): string {
  switch (code) {
    case 'nothing_due':
      return 'ไม่มียอดหมุนเวียนต้องชำระในรอบนี้';
    case 'partial_unavailable':
      return 'ยอดขั้นต่ำเท่ากับยอดเต็ม — ใช้ชำระเต็มจำนวน';
    case 'payment_amount_invalid':
      return bounds.paymentAmountMissing ? 'กรอกจำนวนเงินที่ชำระ' : 'จำนวนเงินไม่ถูกต้อง';
    case 'payment_amount_below_minimum':
      return `ต้องไม่น้อยกว่ายอดขั้นต่ำ ${formatBaht(bounds.minPaymentDue ?? 0)} ฿`;
    case 'payment_amount_not_below_total':
      return 'ยอดนี้เท่ากับหรือมากกว่ายอดเต็ม — เลือก “จ่ายเต็มจำนวน” แทน';
    case 'payment_date_invalid':
      return 'เลือกวันที่ชำระ';
    case 'payment_date_out_of_range':
      return bounds.statementDate && bounds.nextStatementDate
        ? `วันที่ชำระต้องหลังวันสรุปยอด ${formatDateTh(bounds.statementDate)} และไม่เกินวันสรุปยอดถัดไป ${formatDateTh(bounds.nextStatementDate)}`
        : 'วันที่ชำระอยู่นอกช่วงที่บันทึกได้';
    case 'payment_date_in_future':
      return 'วันที่ชำระต้องไม่เกินวันนี้';
    default:
      return 'ข้อมูลการชำระไม่ถูกต้อง';
  }
}

/**
 * ข้อความวันที่สำหรับ client — แยก "ก่อน/ตรงวันสรุปยอด" กับ "เกินวันสรุปยอดถัดไป" ตาม UX_SPEC
 * (server ส่งรหัสเดียว payment_date_out_of_range; client รู้ค่าที่กรอกเองจึงเลือกข้อความได้)
 */
export function revolvingPaymentDateRangeMessage(
  date: string,
  statementDate: string | null,
  nextStatementDate: string | null
): string {
  if (statementDate && date.localeCompare(statementDate) <= 0) {
    return `วันที่ชำระต้องหลังวันสรุปยอด ${formatDateTh(statementDate)}`;
  }
  if (nextStatementDate && date.localeCompare(nextStatementDate) > 0) {
    return `วันที่ชำระต้องไม่เกินวันสรุปยอดถัดไป ${formatDateTh(nextStatementDate)}`;
  }
  return revolvingPaymentErrorMessage('payment_date_out_of_range', { statementDate, nextStatementDate });
}
