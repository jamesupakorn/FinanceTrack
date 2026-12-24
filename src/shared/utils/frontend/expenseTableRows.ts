/**
 * expenseTableRows.ts
 * type/ค่าคงที่/ฟังก์ชัน pure ของแถวตารางค่าใช้จ่าย — ย้ายมาจาก ExpenseTable.tsx โดยไม่เปลี่ยนพฤติกรรม
 */

import type { ExpenseItem, MonthKey } from '../../types/domain';
import { DEFAULT_EXPENSE_ITEMS } from './numberUtils';
import { isCardType, CARD_TYPE_LABELS } from '../creditCardUtils';
import type { CardTotalExpenseRow } from '../backend/creditCardSync';

export type ExpenseRow = ExpenseItem & { [field: string]: unknown; dueDate?: unknown; breakdown?: CardTotalExpenseRow['breakdown']; cardType?: unknown };

/** ป้ายประเภทของแถวบัตร — cardType มาจากแถว ccr_ ของ server (แสดงผลเท่านั้น); ไม่มีค่า = บัตรเครดิต */
export const cardRowTypeLabel = (row: ExpenseRow): string => CARD_TYPE_LABELS[isCardType(row.cardType) ? row.cardType : 'credit_card'].label;
export type ExpenseValues = Record<string, ExpenseRow>;

export const DEFAULT_EXPENSE_KEY_ORDER = DEFAULT_EXPENSE_ITEMS.map(item => item.key);
export const DEFAULT_EXPENSE_LABEL_MAP = DEFAULT_EXPENSE_ITEMS.reduce<Record<string, string>>((acc, item) => {
  acc[item.key] = item.label;
  return acc;
}, {});

// paid is excluded (ADR-028); name/actual/account/dueDay are the editable signature for an
// ordinary user row.
export const expenseFieldsOf = (row: ExpenseRow): Record<string, unknown> => (
  { name: row.name ?? '', actual: row.actual ?? '', account: row.account ?? '', dueDay: row.dueDay ?? '' }
);

export const getPreviousMonthKey = (monthKey: string | null | undefined): string | null => {
  if (!monthKey || !/^\d{4}-\d{2}$/.test(monthKey)) return null;
  const [yearStr, monthStr] = monthKey.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  if (month === 1) return `${year - 1}-12`;
  return `${year}-${String(month - 1).padStart(2, '0')}`;
};

/**
 * รอบบิลที่แถวบัตร (ccr_) แสดง ('YYYY-MM') จาก GET monthly_expense — ไม่ถูกต้อง/ไม่มี => null
 * spec-credit-card-due-month-placement DP-4: label derive อย่างเดียว ไม่ใช่ข้อมูลเงิน
 */
export const getRowCycleMonth = (row: { [field: string]: unknown } | null | undefined): MonthKey | null => {
  const value = row?.cycleMonth;
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value as MonthKey : null;
};
