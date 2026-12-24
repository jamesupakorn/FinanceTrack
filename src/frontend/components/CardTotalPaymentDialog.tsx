import { useEffect, useRef, useState } from 'react';
import type { CardTotalExpenseRow } from '../../shared/utils/backend/creditCardSync';
import { formatCurrency } from '../../shared/utils/frontend/numberUtils';
import { getTabbableElements } from '../../shared/utils/frontend/focusTrap';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';
import { creditCardAPI } from '../../shared/utils/frontend/apiUtils';
import { formatIsoDateTH } from '../../shared/utils/creditCardUtils';
import { isPartialPaymentUnavailable, type RevolvingPaymentBasis } from '../../shared/utils/revolvingDailyInterest';
import type { RevolvingPaymentSubmitOutcome } from '../../shared/utils/frontend/revolvingPaymentErrors';
import RevolvingPaymentFields, { useRevolvingPaymentDraft } from './RevolvingPaymentFields';

const BUTTON = 'min-h-11 rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm text-primary disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

export type CardTotalPaymentAction = 'full' | 'minimum' | 'partial';
export interface CardTotalPaymentInput {
  paymentAmount?: string;
  paymentDate?: string;
}

type BasisState = { status: 'idle' } | { status: 'loading' } | { status: 'error' } | { status: 'ready'; basis: RevolvingPaymentBasis | null };

/**
 * ยืนยันจ่าย/ยกเลิกยอดรวมบัตร (แถว ccr_) — spec PP-6 / UX_SPEC PP
 * ยอดหมุนเวียนที่ยังไม่ตัดสินใจ: จ่ายเต็ม / ขั้นต่ำ (+ วันที่) / บางส่วน (+ ยอด + วันที่) พร้อมพรีวิวจาก paymentBasis (PP-9)
 * ⚠ ไม่คำนวณเงินเอง: พรีวิว/ตรวจใช้ฟังก์ชันเดียวกับ server · server ตรวจและคำนวณใหม่เสมอ
 */
export default function CardTotalPaymentDialog({ row, paid, busy, basisSource, onCancel, onConfirm }: {
  row: Pick<CardTotalExpenseRow, 'name' | 'breakdown'>;
  paid: boolean;
  busy: boolean;
  /** บัตร + รอบบิลของแถว (cardId จาก parseRevolvingRowKey, month = cycleMonth) — ใช้โหลด paymentBasis */
  basisSource?: { cardId: string; month: string } | null;
  onCancel: () => void;
  /** void = ผู้เรียกจัดการเอง (ปิด dialog) · outcome field/form = แสดงในฟอร์มนี้ */
  onConfirm: (action?: CardTotalPaymentAction, payment?: CardTotalPaymentInput) => Promise<RevolvingPaymentSubmitOutcome | void> | void;
}) {
  const [action, setAction] = useState<CardTotalPaymentAction>('full');
  const [basisState, setBasisState] = useState<BasisState>({ status: 'idle' });
  const [reloadTick, setReloadTick] = useState(0);
  const [focusRequest, setFocusRequest] = useState<{ target: string | null } | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const dateRef = useRef<HTMLInputElement | null>(null);
  const revolving = row.breakdown.revolving;
  const needsChoice = paid && revolving.totalDue > 0 && revolving.paymentAction === null;
  const basis = basisState.status === 'ready' ? basisState.basis : null;
  const fieldMode = action === 'minimum' || action === 'partial' ? action : null;
  const draft = useRevolvingPaymentDraft(basis, fieldMode);
  // row 13 (spec §I5): mounted = open (parent conditionally mounts it, ExpenseTable's cardPayment conditional render),
  // onBack = onCancel (same path the Escape handler below already uses), blocked = busy (same guard)
  useBackToClose(true, onCancel, { blocked: busy });

  useEffect(() => {
    const opener = document.activeElement;
    cancelRef.current?.focus();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, []);

  const cardId = basisSource?.cardId;
  const basisMonth = basisSource?.month;
  useEffect(() => {
    if (!needsChoice || !cardId || !basisMonth) return undefined;
    let cancelled = false;
    setBasisState({ status: 'loading' });
    creditCardAPI.getRevolvingPaymentBasis(cardId, basisMonth)
      .then(result => { if (!cancelled) setBasisState({ status: 'ready', basis: result }); })
      .catch(() => { if (!cancelled) setBasisState({ status: 'error' }); });
    return () => { cancelled = true; };
  }, [needsChoice, cardId, basisMonth, reloadTick]);

  // เงื่อนไขแสดงผลเท่านั้น (server ตรวจซ้ำ): หน้าต่างวันที่ว่าง = ก่อน/ตรงวันสรุปยอด · บางส่วนต้องมี m ≤ A < T
  const windowClosed = basis ? !basis.dateMin || !basis.dateMax || basis.dateMin > basis.dateMax : false;
  const partialUnavailable = basis ? isPartialPaymentUnavailable(basis.totalDue, basis.minPaymentDue) : false;
  const choiceDisabled = busy || basisState.status !== 'ready' || !basis || windowClosed;
  const unavailableReason = basisState.status === 'loading'
    ? 'กำลังโหลดข้อมูลการชำระ…'
    : windowClosed && basis?.statementDate
      ? `บันทึกชำระขั้นต่ำหรือบางส่วนได้หลังวันสรุปยอด ${formatIsoDateTH(basis.statementDate)}`
      : (partialUnavailable ? 'ยอดขั้นต่ำเท่ากับยอดเต็ม — ใช้ชำระเต็มจำนวน' : '');

  const storedAmount = typeof revolving.paymentAmount === 'number' ? revolving.paymentAmount : null;
  const confirmLabel = needsChoice && fieldMode
    ? `ยืนยันชำระ${draft.amountToPay !== null ? ` ${formatCurrency(draft.amountToPay)} ฿` : ''}`
    : 'ยืนยัน';

  const submit = async () => {
    if (busy) return;
    if (!needsChoice) {
      await onConfirm(undefined);
      return;
    }
    if (!fieldMode) {
      await onConfirm('full');
      return;
    }
    const invalid = draft.validateAll();
    if (invalid) {
      if (invalid === 'paymentAmount') amountRef.current?.focus();
      else if (invalid === 'paymentDate') dateRef.current?.focus();
      return;
    }
    const outcome = await onConfirm(fieldMode, {
      ...(fieldMode === 'partial' ? { paymentAmount: draft.amount.trim() } : {}),
      paymentDate: draft.date
    });
    if (!outcome || outcome.ok || outcome.kind === 'closed') return;
    // focus หลัง render: ตอนนี้ busy ของ parent อาจยังไม่ถูกปลด ช่องยัง disabled → focus() ทันทีจะเป็น no-op
    setFocusRequest({ target: draft.applyServerOutcome(outcome) });
  };

  useEffect(() => {
    if (!focusRequest) return;
    if (focusRequest.target === 'paymentAmount') amountRef.current?.focus();
    else if (focusRequest.target === 'paymentDate') dateRef.current?.focus();
  }, [focusRequest]);

  return <div className="fixed inset-0 z-[120] flex items-center justify-center bg-scrim p-space-4">
    <div ref={dialogRef} role={paid ? 'dialog' : 'alertdialog'} aria-modal="true" aria-label={paid ? `ชำระ ${row.name}` : 'ยกเลิกการชำระทั้งหมดของบัตรนี้?'}
      className="max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto rounded-md bg-surface-3 p-space-5" onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); if (!busy) onCancel(); }
        if (event.key !== 'Tab' || !dialogRef.current) return;
        const elements = getTabbableElements(dialogRef.current);
        const first = elements[0], last = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      <h2 className="break-words text-lg font-semibold text-primary">{paid ? `ชำระ ${row.name}` : 'ยกเลิกการชำระทั้งหมดของบัตรนี้?'}</h2>
      <p className="my-space-3 font-[family-name:var(--font-numeric)] text-sm tabular-nums text-secondary">งวดผ่อน (เต็มจำนวน) {formatCurrency(row.breakdown.installmentTotal)} ฿</p>
      {needsChoice && <fieldset className="mb-space-4 flex flex-col gap-space-3 text-primary">
        <legend className="mb-space-2">ยอดหมุนเวียน</legend>
        <label className="flex min-h-11 items-center gap-space-2 font-[family-name:var(--font-numeric)] tabular-nums"><input type="radio" name="card-payment" checked={action === 'full'} disabled={busy} onChange={() => setAction('full')} /> จ่ายเต็ม {formatCurrency(revolving.totalDue)} ฿</label>
        <label className="flex min-h-11 items-center gap-space-2 font-[family-name:var(--font-numeric)] tabular-nums"><input type="radio" name="card-payment" aria-controls={fieldMode && basis ? 'card-payment-fields' : undefined} checked={action === 'minimum'} disabled={choiceDisabled} onChange={() => setAction('minimum')} /> จ่ายขั้นต่ำ {formatCurrency(revolving.minPaymentDue)} ฿ (ส่วนที่เหลือยกไปพร้อมดอกเบี้ย)</label>
        <label className="flex min-h-11 items-center gap-space-2"><input type="radio" name="card-payment" aria-controls={fieldMode && basis ? 'card-payment-fields' : undefined} checked={action === 'partial'} disabled={choiceDisabled || partialUnavailable} onChange={() => setAction('partial')} /> จ่ายบางส่วน</label>
        {unavailableReason && <span className="text-xs text-tertiary">{unavailableReason}</span>}
        {basisState.status === 'error' && <div className="flex flex-col items-start gap-space-2">
          <p role="alert" className="m-0 text-sm text-neg">โหลดข้อมูลการชำระไม่สำเร็จ</p>
          <button type="button" className={BUTTON} onClick={() => setReloadTick(value => value + 1)}>ลองใหม่</button>
        </div>}
        {fieldMode && basis && <div id="card-payment-fields">
          <RevolvingPaymentFields idPrefix="card-payment" mode={fieldMode} basis={basis} draft={draft} disabled={busy} amountRef={amountRef} dateRef={dateRef} />
        </div>}
        {fieldMode && draft.formError && <p role="alert" className="m-0 text-sm text-neg">{draft.formError}</p>}
      </fieldset>}
      {paid && revolving.paymentAction === 'minimum' && <p className="mb-space-3 font-[family-name:var(--font-numeric)] text-sm tabular-nums text-secondary">ยอดหมุนเวียนชำระขั้นต่ำแล้ว {formatCurrency(storedAmount ?? revolving.minPaymentDue)} ฿ — คงสถานะเดิม</p>}
      {paid && revolving.paymentAction === 'partial' && <p className="mb-space-3 font-[family-name:var(--font-numeric)] text-sm tabular-nums text-secondary">ยอดหมุนเวียนชำระบางส่วนแล้ว {formatCurrency(storedAmount ?? revolving.amountDue)} ฿ — คงสถานะเดิม</p>}
      <div className="flex gap-space-3">
        <button ref={cancelRef} className={BUTTON} type="button" disabled={busy} onClick={onCancel}>ยกเลิก</button>
        <button className={BUTTON} type="button" disabled={busy || (needsChoice && fieldMode !== null && !basis)} onClick={() => { void submit(); }}>{confirmLabel}</button>
      </div>
    </div>
  </div>;
}
