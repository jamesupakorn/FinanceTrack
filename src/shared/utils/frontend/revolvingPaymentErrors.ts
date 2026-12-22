/**
 * ผลของการกดบันทึกขั้นต่ำ/บางส่วน (RevolvingPaymentDialog · CardTotalPaymentDialog) — spec PP-4/PP-5/PP-6
 *
 * server เป็นผู้ตัดสินเสมอ: 400 มีรหัส PP-4 + ค่าขอบเขตจาก server (minPaymentDue, totalDue, dateMin, dateMax)
 *   - มี field → แสดงใต้ช่องนั้น (dialog ยังเปิด) · ไม่มี field (nothing_due / partial_unavailable) → ข้อความระดับฟอร์ม
 *   - 409 undo_required / cycle_mismatch / อื่น ๆ → ผู้เรียกปิด dialog, toast ข้อความ server แล้วโหลดใหม่
 */

export type RevolvingPaymentField = 'paymentAmount' | 'paymentDate';

export interface RevolvingPaymentServerBounds {
  minPaymentDue?: number;
  totalDue?: number;
  dateMin?: string | null;
  dateMax?: string | null;
}

export type RevolvingPaymentSubmitOutcome =
  | { ok: true }
  | { ok: false; kind: 'field'; code: string; field: RevolvingPaymentField; message: string; bounds: RevolvingPaymentServerBounds }
  | { ok: false; kind: 'form'; code: string; message: string; bounds: RevolvingPaymentServerBounds }
  | { ok: false; kind: 'closed'; code?: string; status?: number; message?: string };

type ApiFailure = Error & { status?: number; code?: string; data?: Record<string, unknown> };

export function readRevolvingPaymentFailure(error: unknown): Exclude<RevolvingPaymentSubmitOutcome, { ok: true }> {
  const failure = (error && typeof error === 'object' ? error : {}) as ApiFailure;
  const data = failure.data && typeof failure.data === 'object' ? failure.data : {};
  const message = typeof data.message === 'string' && data.message ? data.message : (failure.message || '');
  const code = typeof failure.code === 'string' ? failure.code : (typeof data.error === 'string' ? data.error : '');
  if (failure.status === 400 && code) {
    const bounds: RevolvingPaymentServerBounds = {
      ...(typeof data.minPaymentDue === 'number' ? { minPaymentDue: data.minPaymentDue } : {}),
      ...(typeof data.totalDue === 'number' ? { totalDue: data.totalDue } : {}),
      ...(typeof data.dateMin === 'string' || data.dateMin === null ? { dateMin: data.dateMin as string | null } : {}),
      ...(typeof data.dateMax === 'string' || data.dateMax === null ? { dateMax: data.dateMax as string | null } : {})
    };
    if (data.field === 'paymentAmount' || data.field === 'paymentDate') {
      return { ok: false, kind: 'field', code, field: data.field, message, bounds };
    }
    return { ok: false, kind: 'form', code, message, bounds };
  }
  return { ok: false, kind: 'closed', ...(code ? { code } : {}), ...(failure.status ? { status: failure.status } : {}), message };
}
