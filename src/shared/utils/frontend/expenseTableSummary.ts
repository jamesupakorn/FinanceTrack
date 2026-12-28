// ฟังก์ชัน pure ของตัวเลขสรุปบนตารางรายจ่าย — ย้ายมาจาก ExpenseTable.tsx โดยไม่เปลี่ยนพฤติกรรม
// (PR 2 ของ spec-expense-table-split) · body เหมือนเดิมทุกตัวอักษร ต่างแค่ตัวห่อฟังก์ชัน
// และ `today` ของ computeDueInsights ที่ส่งเข้ามาเป็นพารามิเตอร์ (ผู้เรียกอ่านนาฬิกาเอง)
import type { MonthKey } from '../../types/domain';
import { parseToNumber, formatCurrency } from './numberUtils';
import type { AccountBreakdown } from '../commonUtils';
import { resolveDueDayForMonth, isEndOfMonthDueDay, formatDueDateLabel, getDaysInMonth } from '../dateUtils';
import { formatIsoDateTH, isRevolvingRowKey, isCreditCardRowKey } from '../creditCardUtils';
import { isSavingsLoanRepaymentRowKey } from '../savingsLedger';
import { buildRowContexts } from './fieldLabels';
import { getValidResolvedDueDate, rowDueDate, DAY_IN_MS, DUE_SOON_THRESHOLD_DAYS, type DueRowLike } from './expenseDueText';
import { DEFAULT_EXPENSE_KEY_ORDER, DEFAULT_EXPENSE_LABEL_MAP, getPreviousMonthKey, getRowCycleMonth, type ExpenseValues } from './expenseTableRows';

export interface PreviousMonthUnpaid {
  total: number;
  count: number;
  monthKey: string;
}

export interface DueUpcomingItem {
  key: string;
  name: string;
  date: Date;
  diffDays: number;
  dueDay: unknown;
  resolvedDueDay: number | null;
  /** resolvedDueDate ของแถวบัตรเมื่ออยู่คนละเดือนกับ selectedMonth — ไม่เช่นนั้น null */
  crossMonthDueDate: string | null;
}

export interface DueInsights {
  upcomingCount: number;
  urgentCount: number;
  overdueCount: number;
  overdueTotal: number;
  pendingTotal: number;
  nextDueLabel: string;
  nextDueName: string;
}

export const getCardCycleMonthsKey = (editExpense: ExpenseValues, selectedMonth: MonthKey | null | undefined): string => {
  const months = new Set<string>();
  // offset ∈ {0,1} => รอบบิลที่เป็นไปได้มีแค่ selectedMonth หรือเดือนก่อนหน้า (กันแถวค้างจากเดือนเดิมตอนสลับเดือน)
  const allowed = new Set([String(selectedMonth ?? ''), getPreviousMonthKey(selectedMonth) ?? '']);
  Object.entries(editExpense).forEach(([item, row]) => {
    if (!isRevolvingRowKey(item)) return;
    const cycleMonth = getRowCycleMonth(row) ?? String(selectedMonth ?? '');
    if (allowed.has(cycleMonth)) months.add(cycleMonth);
  });
  const list = Array.from(months).filter(Boolean).sort();
  return list.length > 0 ? list.join(',') : String(selectedMonth ?? '');
};

export const sortExpenseKeys = (editExpense: ExpenseValues): string[] => {
  const keys = Object.keys(editExpense || {});
  const defaultKeys = DEFAULT_EXPENSE_KEY_ORDER.filter(key => keys.includes(key));
  const revolvingKeys = keys.filter(key => isRevolvingRowKey(key));
  const installmentKeys = keys.filter(key => isCreditCardRowKey(key) && !isRevolvingRowKey(key));
  // S5 C-S5-1: ตัด slr_ ออกจาก customKeys ก่อน ไม่เช่นนั้นจะเรนเดอร์ผ่านแถวที่แก้ไขได้ (ช่องชื่อ/จำนวนเงิน/ปุ่มลบ)
  // แทน read-only branch — repaymentKeys แทรกหลัง customKeys ก่อนแถวบัตร (UX_SPEC §5.5)
  const repaymentKeys = keys.filter(key => isSavingsLoanRepaymentRowKey(key));
  const customKeys = keys.filter(key => !DEFAULT_EXPENSE_KEY_ORDER.includes(key) && !isCreditCardRowKey(key) && !isSavingsLoanRepaymentRowKey(key));
  return [...defaultKeys, ...customKeys, ...repaymentKeys, ...revolvingKeys, ...installmentKeys];
};

export const buildAccountOptions = (editExpense: ExpenseValues, sortedExpenseKeys: string[]): { value: string; label: string }[] => {
  const accounts = Array.from(new Set(sortedExpenseKeys.map(key => String(editExpense[key]?.account ?? '').trim()).filter(Boolean)));
  return [
    { value: '__unassigned', label: 'ไม่ระบุบัญชี' },
    ...accounts.map(account => ({ value: account, label: account }))
  ];
};

export const getDaysInSelectedMonth = (selectedMonth: MonthKey | null | undefined, nowOverride?: Date): number => {
  if (!selectedMonth || !/^\d{4}-\d{2}$/.test(selectedMonth)) {
    const now = nowOverride ?? new Date();
    return getDaysInMonth(now.getFullYear(), now.getMonth());
  }
  const [yearStr, monthStr] = selectedMonth.split('-');
  const year = Number(yearStr);
  const monthIndex = Number(monthStr) - 1;
  if (!Number.isFinite(year) || !Number.isFinite(monthIndex) || monthIndex < 0 || monthIndex > 11) {
    const now = nowOverride ?? new Date();
    return getDaysInMonth(now.getFullYear(), now.getMonth());
  }
  return getDaysInMonth(year, monthIndex);
};

export const computeDueInsights = ({ sortedKeys: sortedExpenseKeys, values: editExpense, selectedMonth, daysInSelectedMonth, today }: {
  sortedKeys: string[];
  values: ExpenseValues;
  selectedMonth: MonthKey | null | undefined;
  daysInSelectedMonth: number;
  today: Date;
}): DueInsights => {
  const upcoming: DueUpcomingItem[] = [];
  let overdueTotal = 0;
  let pendingTotal = 0;
  sortedExpenseKeys.forEach(item => {
    const row = editExpense[item];
    if (!row) return;
    const paid = row.paid === true || row.paid === 'true';
    if (paid) return;
    const amount = parseToNumber(row.actual);
    if (!(amount > 0)) return;
    const parsedDate = rowDueDate(row, selectedMonth);
    if (!parsedDate) {
      pendingTotal += amount;
      return;
    }
    const resolvedDueDay = resolveDueDayForMonth(row.dueDay, daysInSelectedMonth);
    const diffDays = Math.ceil((parsedDate.getTime() - today.getTime()) / DAY_IN_MS);
    if (diffDays < 0) overdueTotal += amount;
    else pendingTotal += amount;
    const resolvedIso = getValidResolvedDueDate((row as DueRowLike).resolvedDueDate);
    const crossMonthDueDate = resolvedIso && resolvedIso.slice(0, 7) !== selectedMonth ? resolvedIso : null;
    upcoming.push({ key: item, name: row.name || DEFAULT_EXPENSE_LABEL_MAP[item] || 'รายการ', date: parsedDate, diffDays, dueDay: row.dueDay, resolvedDueDay, crossMonthDueDate });
  });
  upcoming.sort((a, b) => a.date.getTime() - b.date.getTime());
  const urgentCount = upcoming.filter(item => item.diffDays >= 0 && item.diffDays <= DUE_SOON_THRESHOLD_DAYS).length;
  const overdueCount = upcoming.filter(item => item.diffDays < 0).length;
  const nextDue = upcoming[0];
  return {
    upcomingCount: upcoming.length,
    urgentCount,
    overdueCount,
    overdueTotal,
    pendingTotal,
    // แถวบัตรข้ามเดือน => วันที่เต็ม (เช่น "10 พ.ย. 2569") เหมือนช่องครบกำหนด · แถวอื่นเหมือนเดิม
    nextDueLabel: nextDue
      ? (nextDue.crossMonthDueDate ? formatIsoDateTH(nextDue.crossMonthDueDate) : nextDue.dueDay
        ? (isEndOfMonthDueDay(nextDue.dueDay) ? 'ทุกวันสิ้นเดือน' : `ทุกวันที่ ${nextDue.resolvedDueDay || nextDue.dueDay}`)
        : formatDueDateLabel(nextDue.date, { day: 'numeric', month: 'short' }))
      : 'ยังไม่กำหนด',
    nextDueName: nextDue ? nextDue.name : 'ไม่มีรายการ'
  };
};

export const getMonthDiffValue = (totalActualValue: number, previousMonthTotal: number | null): number | null => typeof previousMonthTotal !== 'number' ? null : totalActualValue - previousMonthTotal;

export const getMonthDiffPercent = (totalActualValue: number, previousMonthTotal: number | null): number | null => {
  if (typeof previousMonthTotal !== 'number') return null;
  if (previousMonthTotal === 0) return totalActualValue === 0 ? 0 : 100;
  return ((totalActualValue - previousMonthTotal) / previousMonthTotal) * 100;
};

export const getMonthDiffStatus = (monthDiffValue: number | null): 'neutral' | 'negative' | 'positive' => {
  if (monthDiffValue === null) return 'neutral';
  if (monthDiffValue > 0) return 'negative';
  if (monthDiffValue < 0) return 'positive';
  return 'neutral';
};

export const formatMonthDiffLabel = (monthDiffValue: number | null): string => monthDiffValue === null ? 'ยังไม่มีข้อมูลเดือนก่อน' : monthDiffValue === 0 ? 'เท่ากับเดือนก่อน' : `${monthDiffValue > 0 ? 'เพิ่มขึ้น' : 'ลดลง'} ${formatCurrency(Math.abs(monthDiffValue))}`;

export const formatMonthDiffPercent = (monthDiffPercent: number | null): string => monthDiffPercent === null ? 'เปรียบเทียบไม่ได้' : `${monthDiffPercent > 0 ? '+' : ''}${monthDiffPercent.toFixed(1)}%`;

export const computeTotalUnpaid = (sortedExpenseKeys: string[], editExpense: ExpenseValues): number => sortedExpenseKeys.reduce((sum, key) => {
  const row = editExpense[key] || {};
  const paid = row.paid === true || row.paid === 'true';
  if (paid) return sum;
  return sum + parseToNumber(row.actual);
}, 0);

// DD-6: ยอดค้างเดือนก่อน derive จาก breakdown เดียวกับตาราง (กฎ paid/บัญชีมีที่เดียว)
export const computePrevMonthUnpaid = (prevAccountBreakdown: Record<string, AccountBreakdown>, prevMonthKey: MonthKey | null): PreviousMonthUnpaid | null => {
  if (!prevMonthKey) return null;
  const unpaidItems = Object.values(prevAccountBreakdown).flatMap(bucket => bucket.items).filter(item => item.amount > 0);
  const unpaidTotal = unpaidItems.reduce((sum, item) => sum + item.amount, 0);
  return unpaidTotal > 0 ? { total: unpaidTotal, count: unpaidItems.length, monthKey: prevMonthKey } : null;
};

export const buildRowContextMap = (sortedExpenseKeys: string[], editExpense: ExpenseValues): Map<string, string> => {
  const contexts = buildRowContexts(sortedExpenseKeys.map(key => editExpense[key]?.name ?? DEFAULT_EXPENSE_LABEL_MAP[key] ?? 'รายการใหม่'));
  return new Map(sortedExpenseKeys.map((key, index) => [key, contexts[index]]));
};
