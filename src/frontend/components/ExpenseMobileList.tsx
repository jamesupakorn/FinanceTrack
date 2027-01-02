/**
 * คอมโพเนนต์: ExpenseMobileList
 * รายการค่าใช้จ่ายแบบการ์ดสำหรับหน้าจอที่เล็กกว่า md (ย้ายมาจาก ExpenseTable.tsx โดยไม่เปลี่ยนพฤติกรรม)
 */

import { Fragment, type FocusEvent, type ReactNode, type RefObject } from 'react';
import Link from 'next/link';
import type { ExpenseItem, MonthKey } from '../../shared/types/domain';
import { formatCurrency, handleNumberInput, handleNumberBlur } from '../../shared/utils/frontend/numberUtils';
import { formatRowDueText } from '../../shared/utils/frontend/expenseDueText';
import { expenseFieldsOf, cardRowTypeLabel, type ExpenseRow, type ExpenseValues } from '../../shared/utils/frontend/expenseTableRows';
import { deriveRowView, type InstallmentMetadata } from '../../shared/utils/frontend/expenseRowView';
import { isDraftRow, type DraftSnapshot } from '../../shared/utils/frontend/draftRows';
import { END_OF_MONTH_DUE_DAY } from '../../shared/utils/dateUtils';
import { FOCUS_RING, INPUT, SELECT, REMOVE_BTN, draftRuleStyle, DraftChip, CARD } from './ExpenseTableParts';
import { Icons } from './Icons';

interface ExpenseMobileListProps {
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

export default function ExpenseMobileList({
  expenseProjection, editExpense, selectedMonth, bankAccounts, installmentMeta,
  firstCreditCardKey, firstRepaymentKey, cardGroupLabel, dueDayOptions,
  draftSnapshotRef, arrivalFocusKey, arrivalHighlightKey, pendingPaidKeys,
  totalActualValue, totalUnpaidValue, fieldLabel, cycleCaption, cardDetails,
  handleExpenseChange, handleExpenseBlur, handleAmountInputFocus,
  handleDeleteExpenseItem, handleTogglePaid, openLoanRowAction
}: ExpenseMobileListProps) {
  return (
    <div className="flex flex-col gap-space-3 md:hidden">
      {expenseProjection.items.map(item => {
        const row = editExpense[item] || {};
        const { paid, displayName, selectedAccount, dueInfo, isCreditCardRow, isRepaymentRow, meta, isLoanRow } = deriveRowView(item, row, { bankAccounts, selectedMonth, installmentMeta });
        if (isCreditCardRow) {
          return <Fragment key={item}>{item === firstCreditCardKey && <p className="mt-space-2 text-xs font-medium text-tertiary">{cardGroupLabel}</p>}<div className={`min-h-14 rounded-md border border-info/30 bg-surface-2 p-space-4 [scroll-margin-top:calc(var(--topbar-safe-top,90px)+8px)] ${paid ? 'opacity-70' : ''}`} data-expense-key={item}>
            <div className="flex items-center justify-between gap-space-2"><span className="flex items-center gap-space-2 font-medium text-secondary" title={displayName}><Icons.Lock size={16} />{displayName}</span><span className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full border border-info/35 bg-info/10 px-space-2 py-[2px] text-xs font-medium text-info">{cardRowTypeLabel(row)}</span></div>
            {cycleCaption(row)}
            {meta &&<span className="mt-space-1 inline-flex w-fit items-center gap-1 text-xs text-tertiary"><Icons.CreditCard size={16} /> {meta.cardName}</span>}
            <p className="mt-space-2 font-[family-name:var(--font-numeric)] text-lg font-semibold tabular-nums text-primary">{formatCurrency(row.actual)}</p><p className="mt-space-1 text-xs text-secondary">{`ครบกำหนด ${formatRowDueText(row, selectedMonth) || 'ไม่ระบุ'} · ${selectedAccount}`}</p>
            <button type="button" className={`mt-space-3 flex min-h-11 w-full items-center justify-center rounded-sm border px-space-4 text-sm font-semibold ${FOCUS_RING} ${paid ? 'border-pos/40 bg-pos/10 text-pos' : 'border-border-interactive bg-surface-1 text-secondary'}`} onClick={() => isLoanRow ? openLoanRowAction(item, paid) : handleTogglePaid(item)} disabled={pendingPaidKeys.includes(item)} aria-busy={pendingPaidKeys.includes(item)} aria-pressed={isLoanRow ? undefined : paid}>{isLoanRow ? (<>{paid && <Icons.Check size={16} />} {paid ? 'ชำระแล้ว — แก้ยอด' : 'บันทึกยอดชำระสินเชื่อ'}</>) : (<>{paid && <Icons.Check size={16} />} {paid ? 'ชำระแล้ว' : 'ยังไม่ชำระ — แตะเพื่อยืนยัน'}</>)}</button>
            {cardDetails(item, row, meta)}
            {meta && <Link href={`/credits?card=${meta.cardId}`} className={`mt-space-2 inline-flex min-h-11 items-center text-xs text-accent underline-offset-2 hover:underline ${FOCUS_RING}`}>จัดการที่หน้าบัตร & สินเชื่อ →</Link>}
          </div></Fragment>;
        }
        // S5 UX_SPEC §5.5: มือถือ — เหมือนเดสก์ท็อป อ่านอย่างเดียวทั้งหมด ไม่มี input/ปุ่มลบ/ปุ่มสลับ paid
        if (isRepaymentRow) {
          return <Fragment key={item}>
            {item === firstRepaymentKey && <p className="mt-space-2 text-xs font-medium text-tertiary">คืนเงินกู้ (เงินออม) · แก้ไข/ลบไม่ได้</p>}
            <div className="min-h-14 rounded-md border border-info/30 bg-surface-2 p-space-4 opacity-70 [scroll-margin-top:calc(var(--topbar-safe-top,90px)+8px)]" data-expense-key={item}>
              <div className="flex flex-wrap items-center justify-between gap-space-2">
                <span className="flex min-w-0 flex-[1_1_12rem] items-center gap-space-2 font-medium text-secondary" title={displayName}><Icons.Lock size={16} /><span className="min-w-0 break-words">{displayName}</span></span>
                <span className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full border border-info/35 bg-info/10 px-space-2 py-[2px] text-xs font-medium text-info">คืนเงินกู้ (เงินออม)</span>
              </div>
              <p className="mt-space-2 font-[family-name:var(--font-numeric)] text-lg font-semibold tabular-nums text-primary">{formatCurrency(row.actual)}</p>
              <p className="mt-space-1 text-xs text-secondary">{`ครบกำหนด ${formatRowDueText(row, selectedMonth) || 'ไม่ระบุ'} · ${selectedAccount}`}</p>
              <span className="mt-space-3 flex min-h-11 w-full items-center justify-center text-sm font-semibold text-pos" aria-label="จ่ายแล้ว (แก้ไขไม่ได้)"><Icons.Check size={16} /> จ่ายแล้ว</span>
              <Link href="/workspace/savings#savings-ledger" className={`mt-space-2 inline-flex min-h-11 items-center text-xs text-accent underline-offset-2 hover:underline ${FOCUS_RING}`}>ดูรายการยืมที่หน้าเงินออม →</Link>
            </div>
          </Fragment>;
        }
        const isDraft = isDraftRow(item, draftSnapshotRef.current, key => key, key => expenseFieldsOf(editExpense[key] || {}));
        return <div className={`min-h-14 rounded-md border border-border-default bg-surface-2 p-space-4 [scroll-margin-top:calc(var(--topbar-safe-top,90px)+8px)] ${paid ? 'opacity-70' : ''} ${arrivalFocusKey === item ? 'focus:outline-none' : ''} ${arrivalHighlightKey === item ? 'outline outline-2 outline-accent outline-offset-2' : ''}`} style={isDraft ? draftRuleStyle : undefined} key={item} data-expense-key={item} tabIndex={arrivalFocusKey === item ? -1 : undefined}>
          <div className="flex items-center gap-space-2"><input type="text" value={String(displayName)} onChange={event => handleExpenseChange(item, 'name', event.target.value)} onBlur={event => handleExpenseBlur(item, 'name', event.target.value)} className={`${INPUT} flex-1 font-medium`} placeholder="ชื่อรายการ" /><button type="button" className={REMOVE_BTN} onClick={() => handleDeleteExpenseItem(item)} aria-label={`ลบ ${displayName}`}><Icons.X size={16} /></button></div>
          <input type="text" inputMode="decimal" value={String(row.actual ?? '')} onChange={event => handleNumberInput(event.target.value, value => handleExpenseChange(item, 'actual', value))} onBlur={event => handleNumberBlur(event.target.value, value => handleExpenseBlur(item, 'actual', value))} onFocus={handleAmountInputFocus} aria-label={fieldLabel('จำนวนเงินรายจ่าย', item)} className={`${INPUT} mt-space-3 text-right font-[family-name:var(--font-numeric)] text-lg font-semibold tabular-nums`} placeholder="0.00" />
          <div className="mt-space-3 flex gap-space-2"><select value={selectedAccount} onChange={event => handleExpenseChange(item, 'account', event.target.value)} aria-label={fieldLabel('บัญชีที่ใช้จ่าย', item)} className={`${SELECT} flex-1`}>{bankAccounts.map(account => <option key={account} value={account}>{account}</option>)}</select><select value={String(row.dueDay || END_OF_MONTH_DUE_DAY)} onChange={event => handleExpenseChange(item, 'dueDay', event.target.value)} aria-label={fieldLabel('วันครบกำหนด', item)} className={`${SELECT} flex-1`}><option value={END_OF_MONTH_DUE_DAY}>สิ้นเดือน</option>{dueDayOptions.map(day => <option key={day} value={day}>วันที่ {day}</option>)}</select></div>
          {dueInfo.helper && <p className="mt-space-2 text-xs text-tertiary">{dueInfo.helper}</p>}
          <button type="button" className={`mt-space-3 flex min-h-11 w-full items-center justify-center rounded-sm border px-space-4 text-sm font-semibold ${FOCUS_RING} ${paid ? 'border-pos/40 bg-pos/10 text-pos' : 'border-border-interactive bg-surface-1 text-secondary'}`} onClick={() => handleTogglePaid(item)} disabled={pendingPaidKeys.includes(item)} aria-busy={pendingPaidKeys.includes(item)} aria-pressed={paid}>{paid ? <><Icons.Check size={16} /> ชำระแล้ว</> : 'ยังไม่ชำระ — แตะเพื่อยืนยัน'}</button>
          {isDraft && <DraftChip />}
        </div>;
      })}
      <div className={`${CARD} border-accent/40 bg-accent-muted`}><div className="flex items-center justify-between text-sm"><span className="text-secondary">ยอดค่าใช้จ่าย</span><span className="font-[family-name:var(--font-numeric)] font-semibold tabular-nums text-primary">{formatCurrency(totalActualValue)}</span></div><div className="mt-space-2 flex items-center justify-between text-sm"><span className="text-secondary">ยอดค้างชำระ</span><span className="font-[family-name:var(--font-numeric)] font-semibold tabular-nums text-neg">{formatCurrency(totalUnpaidValue)}</span></div></div>
    </div>
  );
}