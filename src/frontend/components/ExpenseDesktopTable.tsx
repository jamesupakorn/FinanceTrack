/**
 * คอมโพเนนต์: ExpenseDesktopTable
 * ตารางรายการค่าใช้จ่ายสำหรับหน้าจอ md ขึ้นไป (ย้ายมาจาก ExpenseTable.tsx โดยไม่เปลี่ยนพฤติกรรม)
 */

import { Fragment, type FocusEvent, type ReactNode, type RefObject } from 'react';
import Link from 'next/link';
import type { ExpenseItem, MonthKey } from '../../shared/types/domain';
import { formatCurrency, handleNumberInput, handleNumberBlur } from '../../shared/utils/frontend/numberUtils';
import { formatRowDueText } from '../../shared/utils/frontend/expenseDueText';
import { expenseFieldsOf, type ExpenseRow, type ExpenseValues } from '../../shared/utils/frontend/expenseTableRows';
import { deriveRowView, type InstallmentMetadata } from '../../shared/utils/frontend/expenseRowView';
import { isDraftRow, type DraftSnapshot } from '../../shared/utils/frontend/draftRows';
import { END_OF_MONTH_DUE_DAY } from '../../shared/utils/dateUtils';
import { FOCUS_RING, INPUT, SELECT, REMOVE_BTN, draftRuleStyle, DraftChip, DueBadge } from './ExpenseTableParts';
import { Icons } from './Icons';

interface ExpenseDesktopTableProps {
  expenseProjection: { items: string[] };
  editExpense: ExpenseValues;
  selectedMonth: MonthKey | null | undefined;
  bankAccounts: string[];
  installmentMeta: Record<string, InstallmentMetadata>;
  firstCreditCardKey: string | null;
  firstRepaymentKey: string | null;
  cardGroupLabel: string;
  dueDayOptions: string[];
  draftSnapshotRef: RefObject<DraftSnapshot>;
  arrivalFocusKey: string | null;
  arrivalHighlightKey: string | null;
  pendingPaidKeys: string[];
  totalActualValue: number;
  totalUnpaidValue: number;
  fieldLabel: (purpose: string, key: string) => string;
  cycleCaption: (row: ExpenseRow) => ReactNode;
  cardDetails: (item: string, row: ExpenseRow, meta?: InstallmentMetadata) => ReactNode;
  handleExpenseChange: (item: string, field: keyof ExpenseItem, value: unknown) => void;
  handleExpenseBlur: (item: string, field: keyof ExpenseItem, value: unknown) => void;
  handleAmountInputFocus: (event: FocusEvent<HTMLInputElement>) => void;
  handleDeleteExpenseItem: (item: string) => void;
  handleTogglePaid: (item: string) => Promise<void>;
  openLoanRowAction: (item: string, paid: boolean) => void;
}

export default function ExpenseDesktopTable({
  expenseProjection, editExpense, selectedMonth, bankAccounts, installmentMeta,
  firstCreditCardKey, firstRepaymentKey, cardGroupLabel, dueDayOptions,
  draftSnapshotRef, arrivalFocusKey, arrivalHighlightKey, pendingPaidKeys,
  totalActualValue, totalUnpaidValue, fieldLabel, cycleCaption, cardDetails,
  handleExpenseChange, handleExpenseBlur, handleAmountInputFocus,
  handleDeleteExpenseItem, handleTogglePaid, openLoanRowAction
}: ExpenseDesktopTableProps) {
  return (
    <div className="hidden overflow-x-auto rounded-md border border-border-default md:block">
      <table className="w-full border-collapse">
        <thead><tr className="border-b border-border-subtle bg-surface-2"><th className="p-space-3 text-left text-xs font-medium text-secondary">รายการค่าใช้จ่าย</th><th className="p-space-3 text-right text-xs font-medium text-secondary">ยอดค่าใช้จ่าย</th><th className="p-space-3 text-left text-xs font-medium text-secondary">บัญชีที่ใช้จ่าย</th><th className="p-space-3 text-left text-xs font-medium text-secondary">วันครบกำหนด</th><th className="p-space-3 text-center text-xs font-medium text-secondary">สถานะชำระ</th></tr></thead>
        <tbody>
          {expenseProjection.items.map(item => {
            const row = editExpense[item] || {};
            const { paid, displayName, selectedAccount, dueInfo, isCreditCardRow, isRepaymentRow, meta, isLoanRow } = deriveRowView(item, row, { bankAccounts, selectedMonth, installmentMeta });
            if (isCreditCardRow) {
              return <Fragment key={item}>
                {item === firstCreditCardKey && <tr><td className="border-t border-dashed border-border-default p-space-3 text-xs font-medium text-tertiary" colSpan={5}>{cardGroupLabel}</td></tr>}
                <tr className="border-b border-border-subtle bg-info/5" data-expense-key={item}>
                  <td className="p-space-3 align-middle"><span className="flex items-center gap-space-2 text-secondary" title={displayName}><Icons.Lock size={16} />{displayName}</span>{cycleCaption(row)}{meta && <div className="mt-space-1 flex flex-col gap-space-1"><span className="inline-flex w-fit items-center gap-1 rounded-full border border-info/35 bg-info/10 px-space-2 py-[2px] text-xs font-medium text-info"><Icons.CreditCard size={16} /> {meta.cardName}</span><Link href={`/credits?card=${meta.cardId}`} className={`inline-flex min-h-11 items-center text-xs text-accent underline-offset-2 hover:underline ${FOCUS_RING}`}>จัดการที่หน้าบัตร & สินเชื่อ →</Link></div>}</td>
                  <td className="p-space-3 text-right align-middle"><div className="flex flex-col items-end"><span className="font-[family-name:var(--font-numeric)] tabular-nums text-secondary">{formatCurrency(row.actual)}</span>{cardDetails(item, row, meta)}</div></td><td className="p-space-3 align-middle text-secondary">{selectedAccount}</td><td className="p-space-3 align-middle text-secondary">{formatRowDueText(row, selectedMonth) || 'ไม่ระบุ'}</td>
                  <td className="p-space-3 text-center align-middle"><button type="button" className={`mx-auto flex h-11 items-center gap-space-2 rounded-full border px-space-3 text-xs font-semibold ${FOCUS_RING} ${paid ? 'border-pos/40 bg-pos/10 text-pos' : 'border-border-interactive bg-surface-2 text-secondary'}`} onClick={() => isLoanRow ? openLoanRowAction(item, paid) : handleTogglePaid(item)} disabled={pendingPaidKeys.includes(item)} aria-busy={pendingPaidKeys.includes(item)} aria-pressed={isLoanRow ? undefined : paid}>{isLoanRow ? (<>{paid && <Icons.Check size={16} />} {paid ? 'จ่ายแล้ว · แก้ยอด' : 'บันทึกยอดชำระ'}</>) : (<>{paid ? <Icons.Check size={16} /> : <Icons.Circle size={16} />} {paid ? 'จ่ายแล้ว' : 'ยังไม่จ่าย'}</>)}</button></td>
                </tr>
              </Fragment>;
            }
            // S5 UX_SPEC §5.5: แถวคืนเงินกู้ — อ่านอย่างเดียวทั้งหมด ไม่มี input/ปุ่มลบ/ปุ่มสลับ paid (D-SLW-15, C-S5-3)
            if (isRepaymentRow) {
              return <Fragment key={item}>
                {item === firstRepaymentKey && <tr><td className="border-t border-dashed border-border-default p-space-3 text-xs font-medium text-tertiary" colSpan={5}>คืนเงินกู้ (เงินออม) · แก้ไข/ลบไม่ได้</td></tr>}
                <tr className="border-b border-border-subtle bg-info/5" data-expense-key={item}>
                  <td className="p-space-3 align-middle">
                    <span className="flex items-center gap-space-2 text-secondary" title={displayName}><Icons.Lock size={16} />{displayName}</span>
                    <div className="mt-space-1 flex flex-col gap-space-1">
                      <span className="inline-flex w-fit items-center gap-1 rounded-full border border-info/35 bg-info/10 px-space-2 py-[2px] text-xs font-medium text-info">คืนเงินกู้ (เงินออม)</span>
                      <Link href="/workspace/savings#savings-ledger" className={`inline-flex min-h-11 items-center text-xs text-accent underline-offset-2 hover:underline ${FOCUS_RING}`}>ดูรายการยืมที่หน้าเงินออม →</Link>
                    </div>
                  </td>
                  <td className="p-space-3 text-right align-middle"><span className="font-[family-name:var(--font-numeric)] tabular-nums text-secondary">{formatCurrency(row.actual)}</span></td>
                  <td className="p-space-3 align-middle text-secondary">{selectedAccount}</td>
                  <td className="p-space-3 align-middle text-secondary">{formatRowDueText(row, selectedMonth) || 'ไม่ระบุ'}</td>
                  <td className="p-space-3 text-center align-middle"><span className="inline-flex items-center gap-space-2 text-xs font-semibold text-pos" aria-label="จ่ายแล้ว (แก้ไขไม่ได้)"><Icons.Check size={16} /> จ่ายแล้ว</span></td>
                </tr>
              </Fragment>;
            }
            const isDraft = isDraftRow(item, draftSnapshotRef.current, key => key, key => expenseFieldsOf(editExpense[key] || {}));
            return <tr key={item} className={`border-b border-border-subtle last:border-b-0 [scroll-margin-top:calc(var(--topbar-safe-top,90px)+8px)] ${arrivalFocusKey === item ? 'focus:outline-none' : ''} ${arrivalHighlightKey === item ? 'outline outline-2 outline-accent -outline-offset-2' : ''}`} data-expense-key={item} tabIndex={arrivalFocusKey === item ? -1 : undefined}>
              <td className="p-space-3 align-middle" style={isDraft ? draftRuleStyle : undefined}><div className="flex min-w-0 flex-col gap-space-2"><div className="flex min-w-0 items-center gap-space-3"><input type="text" value={String(displayName)} onChange={event => handleExpenseChange(item, 'name', event.target.value)} onBlur={event => handleExpenseBlur(item, 'name', event.target.value)} className={`${INPUT} flex-1`} placeholder="ชื่อรายการ" /><button type="button" className={REMOVE_BTN} onClick={() => handleDeleteExpenseItem(item)} aria-label={`ลบ ${displayName}`}><Icons.X size={16} /></button></div>{isDraft && <DraftChip />}</div></td>
              <td className="p-space-3 align-middle"><input type="text" inputMode="decimal" value={String(row.actual ?? '')} onChange={event => handleNumberInput(event.target.value, value => handleExpenseChange(item, 'actual', value))} onBlur={event => handleNumberBlur(event.target.value, value => handleExpenseBlur(item, 'actual', value))} onFocus={handleAmountInputFocus} aria-label={fieldLabel('จำนวนเงินรายจ่าย', item)} className={`${INPUT} text-right font-[family-name:var(--font-numeric)] tabular-nums`} /></td>
              <td className="p-space-3 align-middle"><select value={selectedAccount} onChange={event => handleExpenseChange(item, 'account', event.target.value)} aria-label={fieldLabel('บัญชีที่ใช้จ่าย', item)} className={SELECT}>{bankAccounts.map(account => <option key={account} value={account}>{account}</option>)}</select></td>
              <td className="min-w-[150px] p-space-3 align-middle"><div className="flex flex-col gap-space-2"><select value={String(row.dueDay || END_OF_MONTH_DUE_DAY)} onChange={event => handleExpenseChange(item, 'dueDay', event.target.value)} aria-label={fieldLabel('วันครบกำหนด', item)} className={SELECT}><option value={END_OF_MONTH_DUE_DAY}>วันสิ้นเดือน</option>{dueDayOptions.map(day => <option key={day} value={day}>{day}</option>)}</select><div className="flex flex-wrap items-center gap-space-2"><DueBadge status={dueInfo.status}>{dueInfo.badge}</DueBadge>{dueInfo.helper && <span className="text-xs text-tertiary">{dueInfo.helper}</span>}</div></div></td>
              <td className="p-space-3 text-center align-middle"><button type="button" className={`mx-auto flex h-11 items-center gap-space-2 rounded-full border px-space-3 text-xs font-semibold ${FOCUS_RING} ${paid ? 'border-pos/40 bg-pos/10 text-pos' : 'border-border-interactive bg-surface-2 text-secondary'}`} onClick={() => handleTogglePaid(item)} disabled={pendingPaidKeys.includes(item)} aria-busy={pendingPaidKeys.includes(item)} aria-pressed={paid}>{paid ? <><Icons.Check size={16} /> จ่ายแล้ว</> : <><Icons.Circle size={16} /> ยังไม่จ่าย</>}</button></td>
            </tr>;
          })}
          <tr className="bg-surface-2"><td className="p-space-3 text-sm font-semibold text-primary">ยอดรวม</td><td className="p-space-3 text-right font-[family-name:var(--font-numeric)] text-lg font-semibold tabular-nums text-primary">{formatCurrency(totalActualValue)}</td><td className="p-space-3" /><td className="p-space-3 text-sm font-semibold text-secondary">รวมค้างชำระ</td><td className="p-space-3 text-center font-[family-name:var(--font-numeric)] text-sm font-semibold tabular-nums text-neg">{formatCurrency(totalUnpaidValue)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}
