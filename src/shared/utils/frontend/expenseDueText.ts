/**
 * expenseDueText.ts
 * ตัวช่วยข้อความ "ครบกำหนด" ของแถวค่าใช้จ่าย — ย้ายมาจาก ExpenseTable.tsx โดยไม่เปลี่ยนพฤติกรรม
 * รวมถึง DueTiming/describeDueTiming/rowDueDate (ย้ายมาจาก ExpenseTable.tsx เช่นกัน)
 * ใช้ร่วมกันระหว่างตารางค่าใช้จ่าย ตารางบัญชีธนาคาร และ panel แจกแจงยอด (ไม่มี formatter ซ้ำ)
 */

import type { MonthKey } from '../../types/domain';
import { isEndOfMonthDueDay, getDueDateFromDay, getStartOfToday } from '../dateUtils';
import { formatIsoDateTH, isValidPurchaseDate } from '../creditCardUtils';

export type DueRowLike = { dueDay?: unknown; resolvedDueDate?: unknown };

export const formatDueDayText = (dueDayValue: unknown): string => {
  if (isEndOfMonthDueDay(dueDayValue)) return 'วันสิ้นเดือน';
  return dueDayValue ? `วันที่ ${String(dueDayValue)}` : '';
};

/** resolvedDueDate ('YYYY-MM-DD') ของแถวบัตรจาก GET monthly_expense — ไม่ถูกต้อง/ไม่มี => null */
// validator เดียวกับ expenseEvents.buildMonthEvents (isValidPurchaseDate) — ตัดวันที่เป็นไปไม่ได้ เช่น 2026-02-30
export const getValidResolvedDueDate = (value: unknown): string | null => (isValidPurchaseDate(value) ? value : null);

/** ข้อความช่องครบกำหนด — ข้ามเดือน => วันที่เต็ม (เช่น "10 พ.ย. 2569") ไม่เช่นนั้นเหมือนเดิม */
export const formatRowDueText = (row: DueRowLike, monthKey: MonthKey | null | undefined): string => {
  const resolved = getValidResolvedDueDate(row.resolvedDueDate);
  if (resolved && resolved.slice(0, 7) !== monthKey) return formatIsoDateTH(resolved);
  return formatDueDayText(row.dueDay);
};

export type DueStatus = 'overdue' | 'dueToday' | 'dueSoon' | 'future' | 'done' | 'none';

export interface DueTiming {
  status: DueStatus;
  badge: string;
  helper: string;
  date: Date | null;
  diffDays: number | null;
}

export const DAY_IN_MS = 24 * 60 * 60 * 1000;
export const DUE_SOON_THRESHOLD_DAYS = 5;

/**
 * วันครบกำหนดจริงของแถว — แถวบัตรใช้ resolvedDueDate (อาจอยู่เดือนถัดไป)
 * แถวปกติ/payload เก่าใช้ dueDay ของเดือนที่เลือกเหมือนเดิม · derive อ่านอย่างเดียว ไม่เก็บ
 */
export const rowDueDate = (row: DueRowLike, monthKey: MonthKey | null | undefined): Date | null => {
  const resolved = getValidResolvedDueDate(row.resolvedDueDate);
  if (resolved) {
    const [year, month, day] = resolved.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
  return getDueDateFromDay(row.dueDay, monthKey as MonthKey);
};

export const describeDueTiming = (
  row: DueRowLike,
  paid: boolean,
  monthKey: MonthKey | null | undefined,
  amount: number
): DueTiming => {
  const parsedDate = rowDueDate(row, monthKey);
  const dueDayText = formatDueDayText(row.dueDay);
  if (paid) return { status: 'done', badge: 'ชำระแล้ว', helper: dueDayText ? `ครบกำหนดทุก${dueDayText}` : '', date: parsedDate, diffDays: null };
  if (!(amount > 0)) return { status: 'none', badge: 'ยังไม่กรอกยอด', helper: dueDayText ? `ครบกำหนดทุก${dueDayText}` : '', date: parsedDate, diffDays: null };
  if (!parsedDate) return { status: 'none', badge: 'ยังไม่กำหนด', helper: '', date: null, diffDays: null };
  const today = getStartOfToday();
  const diffDays = Math.ceil((parsedDate.getTime() - today.getTime()) / DAY_IN_MS);
  if (diffDays < 0) return { status: 'overdue', badge: `เกินกำหนด ${Math.abs(diffDays)} วัน`, helper: dueDayText ? `ทุก${dueDayText}` : '', date: parsedDate, diffDays };
  if (diffDays === 0) return { status: 'dueToday', badge: 'ครบกำหนดวันนี้', helper: '', date: parsedDate, diffDays };
  if (diffDays <= DUE_SOON_THRESHOLD_DAYS) return { status: 'dueSoon', badge: `อีก ${diffDays} วัน`, helper: dueDayText ? `ทุก${dueDayText}` : '', date: parsedDate, diffDays };
  return { status: 'future', badge: dueDayText ? `ทุก${dueDayText}` : 'ครบกำหนด', helper: 'ครบกำหนด', date: parsedDate, diffDays };
};
