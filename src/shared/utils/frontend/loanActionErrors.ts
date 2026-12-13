import { formatCurrency } from './numberUtils';
import type { LoanInstallmentAction } from '../../../frontend/components/LoanInstallmentActionDialog';

export type LoanActionErrorKind = LoanInstallmentAction | 'future_edit' | 'override';

export function getLoanActionErrorMessage(error: unknown, action: LoanActionErrorKind): string {
  const failure = error as (Error & { code?: string; data?: { payoffAmount?: number } }) | null;
  const payoff = failure?.data?.payoffAmount;
  if (failure?.code === 'amount_exceeds_payoff' && typeof payoff === 'number' && Number.isFinite(payoff)) {
    return `ยอดเกินยอดปิด ${formatCurrency(payoff)} บาท`;
  }
  const messages: Record<string, string> = {
    amount_exceeds_payoff: 'ยอดที่กรอกเกินยอดปิดสินเชื่อ',
    amount_below_scheduled: 'ยอดต่ำกว่าค่างวด — หากต้องการปิด ให้กรอกยอดปิดทั้งหมด',
    target_not_next: 'เลือกได้เฉพาะงวดที่ยังไม่ชำระงวดถัดไป',
    no_unpaid_installment: 'สินเชื่อนี้ไม่มีงวดค้างชำระ',
    installment_not_paid: 'งวดนี้ยังไม่มีรายการชำระให้แก้ไข',
    paid_after_target: 'มีงวดหลังจากนี้ที่ชำระแล้ว จึงแก้ค่างวดนี้ไม่ได้',
    payment_closes_before_term: 'ยอดนี้ทำให้ปิดสินเชื่อก่อนเดือนสิ้นสุดเดิม กรุณากรอกยอดที่น้อยกว่านี้',
    last_installment_must_payoff: 'งวดสุดท้ายต้องชำระยอดคงเหลือทั้งหมด',
    correction_invalid: 'ยอดปรับต้องไม่เป็นศูนย์ และยอดสุทธิต้องมากกว่าศูนย์',
    invalid_schedule: 'ตารางสินเชื่อไม่สมบูรณ์ กรุณาโหลดหน้าใหม่',
    invalid_history: 'ประวัติชำระไม่สมบูรณ์ กรุณาโหลดหน้าใหม่',
    'plan not found': 'ไม่พบตารางสินเชื่อนี้แล้ว กรุณาโหลดหน้าใหม่',
    'plan is cancelled': 'สินเชื่อนี้ถูกยกเลิกแล้ว',
    'override not set': 'สินเชื่อนี้ใช้ค่างวดที่ระบบคำนวณอยู่แล้ว'
  };
  if (failure?.code && messages[failure.code]) return messages[failure.code];
  if (failure?.message) return failure.message;
  if (action === 'override') return 'บันทึกค่างวดไม่สำเร็จ';
  return action === 'payment' ? 'บันทึกการชำระไม่สำเร็จ' : 'บันทึกการแก้ไขไม่สำเร็จ';
}
