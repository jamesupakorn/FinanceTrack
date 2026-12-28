/**
 * expenseRowView.ts
 * ค่าที่คำนวณต่อแถวของตารางค่าใช้จ่าย (desktop/mobile ใช้ร่วมกัน) — ย้ายมาจาก ExpenseTable.tsx โดยไม่เปลี่ยนพฤติกรรม
 * อ่านวันนี้ผ่าน describeDueTiming เท่านั้น (เมื่อยังไม่จ่าย ยอด > 0 และมีวันที่) จึงแยกจาก expenseTableRows.ts ที่ไม่อ่านนาฬิกา
 */

import type { MonthKey } from '../../types/domain';
import { parseToNumber } from './numberUtils';
import { describeDueTiming } from './expenseDueText';
import { DEFAULT_EXPENSE_LABEL_MAP, type ExpenseRow } from './expenseTableRows';
import { isCreditCardRowKey, isLoanCardType } from '../creditCardUtils';
import { isSavingsLoanRepaymentRowKey } from '../savingsLedger';

export interface InstallmentMetadata {
  key: string;
  planId?: string;
  cardId: string;
  cardName: string;
  cardColor?: string;
  cardType?: unknown;
  itemName?: string;
  no?: number;
  dueMonth?: string;
  payment?: number | string;
}

interface RowViewContext {
  bankAccounts: string[];
  selectedMonth: MonthKey | null | undefined;
  installmentMeta: Record<string, InstallmentMetadata>;
}

export const deriveRowView = (item: string, row: ExpenseRow, { bankAccounts, selectedMonth, installmentMeta }: RowViewContext) => {
  const paid = row.paid === true || row.paid === 'true';
  const displayName = row.name ?? DEFAULT_EXPENSE_LABEL_MAP[item] ?? 'รายการใหม่';
  const selectedAccount = typeof row.account === 'string' && row.account.trim().length > 0 ? row.account : bankAccounts[0] || 'ไม่ระบุบัญชี';
  const dueInfo = describeDueTiming(row, paid, selectedMonth, parseToNumber(row.actual));
  const isCreditCardRow = isCreditCardRowKey(item);
  const isRepaymentRow = isSavingsLoanRepaymentRowKey(item);
  const meta = installmentMeta[item];
  const isLoanRow = isLoanCardType(meta?.cardType);
  return { paid, displayName, selectedAccount, dueInfo, isCreditCardRow, isRepaymentRow, meta, isLoanRow };
};
