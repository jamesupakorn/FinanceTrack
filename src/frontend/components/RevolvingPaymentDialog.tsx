/**
 * คอมโพเนนต์: RevolvingPaymentDialog — บันทึกชำระขั้นต่ำ / บางส่วนของยอดหมุนเวียนพร้อมวันที่ชำระ (spec PP-5, UX_SPEC PP)
 *
 * เปิดแล้วโหลด paymentBasis (GET revolving?basis=1, PP-9) — พรีวิวคำนวณในเครื่องด้วยฟังก์ชันเดียวกับ server
 * client ส่งแค่ action + ยอด (partial) + วันที่ — server ตรวจ/คำนวณเงินทั้งหมดใหม่ (CLAUDE.md money rule)
 *
 * shell เดียวกับ LoanPaymentOverrideDialog: bottom sheet ต่ำกว่า 768px / กลางจอ max-w-md ตั้งแต่ 768px (`md:`), z-[120]
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatIsoDateTH } from '../../shared/utils/creditCardUtils';
import { formatMonthKeyTH } from '../../shared/utils/dateUtils';
import { creditCardAPI } from '../../shared/utils/frontend/apiUtils';
import { formatCurrency } from '../../shared/utils/frontend/numberUtils';
import { getTabbableElements } from '../../shared/utils/frontend/focusTrap';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';
import type { RevolvingPaymentBasis } from '../../shared/utils/revolvingDailyInterest';
import type { RevolvingPaymentSubmitOutcome } from '../../shared/utils/frontend/revolvingPaymentErrors';
import RevolvingPaymentFields, { useRevolvingPaymentDraft, type RevolvingPaymentMode } from './RevolvingPaymentFields';
import { SkeletonBlock } from './LoadingSkeleton';
import { Icons } from './Icons';

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const CANCEL_BUTTON = `min-h-11 rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm font-medium text-primary disabled:opacity-60 ${FOCUS_RING}`;
const PRIMARY_BUTTON = `min-h-11 rounded-sm bg-accent px-space-5 text-sm font-semibold text-on-accent disabled:opacity-60 ${FOCUS_RING}`;
const OVERLAY = 'fixed inset-0 z-[120] flex items-end justify-center overflow-y-auto bg-scrim p-0 md:items-center md:p-space-5';
const PANEL = 'flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-lg bg-surface-3 shadow-elev-3 md:max-h-[85vh] md:max-w-md md:rounded-lg';
const NUMERIC = 'font-[family-name:var(--font-numeric)] tabular-nums';
const TITLE_ID = 'revolving-payment-title';
const FORM_ERROR_ID = 'revolving-payment-form-error';

type BasisState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; basis: RevolvingPaymentBasis | null };

export interface RevolvingPaymentDialogProps {
  open: boolean;
  mode: RevolvingPaymentMode;
  cardId: string;
  cardName?: string;
  /** รอบบิล (YYYY-MM) */
  month: string;
  onClose: () => void;
  /** บันทึก — ok ปิด dialog · field/form แสดงในฟอร์ม · closed ปิด dialog (ผู้เรียก toast + refresh แล้ว) */
  onSubmit: (payment: { paymentAmount?: string; paymentDate: string }) => Promise<RevolvingPaymentSubmitOutcome>;
}

export default function RevolvingPaymentDialog({ open, mode, cardId, cardName, month, onClose, onSubmit }: RevolvingPaymentDialogProps) {
  const [basisState, setBasisState] = useState<BasisState>({ status: 'loading' });
  const [saving, setSaving] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [focusRequest, setFocusRequest] = useState<{ target: 'paymentAmount' | 'paymentDate' | 'form' | null } | null>(null);
  const savingRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const dateRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const basis = basisState.status === 'ready' ? basisState.basis : null;
  const draft = useRevolvingPaymentDraft(basis, open ? mode : null);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setBasisState({ status: 'loading' });
    creditCardAPI.getRevolvingPaymentBasis(cardId, month)
      .then(result => { if (!cancelled) setBasisState({ status: 'ready', basis: result }); })
      .catch(() => { if (!cancelled) setBasisState({ status: 'error' }); });
    return () => { cancelled = true; };
  }, [open, cardId, month, reloadTick]);

  // focus ช่องแรกเมื่อ basis พร้อม: partial → ยอด · minimum → วันที่
  useEffect(() => {
    if (!open || basisState.status !== 'ready') return undefined;
    const timer = setTimeout(() => (mode === 'partial' ? amountRef.current : dateRef.current)?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open, mode, basisState.status]);

  useEffect(() => {
    if (!open) return undefined;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = setTimeout(() => {
      if (!dialogRef.current?.contains(document.activeElement)) dialogRef.current?.focus();
    }, 0);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (!savingRef.current) onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = getTabbableElements(dialogRef.current);
      if (!focusable.length) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      if (trigger?.isConnected) trigger.focus();
    };
  }, [open]);

  useBackToClose(open, onClose, { blocked: saving });

  const focusField = useCallback((target: 'paymentAmount' | 'paymentDate' | 'form' | null) => {
    if (target === 'paymentAmount') amountRef.current?.focus();
    else if (target === 'paymentDate') dateRef.current?.focus();
  }, []);

  useEffect(() => {
    if (focusRequest) focusField(focusRequest.target);
  }, [focusRequest, focusField]);

  if (!open) return null;

  const close = () => { if (!savingRef.current) onClose(); };
  const ready = basisState.status === 'ready' && basis !== null;
  const canSubmit = ready && !saving;

  const submit = async () => {
    if (!canSubmit || savingRef.current) return;
    const invalid = draft.validateAll();
    if (invalid) {
      focusField(invalid);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const outcome = await onSubmit({
        ...(mode === 'partial' ? { paymentAmount: draft.amount.trim() } : {}),
        paymentDate: draft.date
      });
      savingRef.current = false;
      setSaving(false);
      if (outcome.ok || outcome.kind === 'closed') {
        onClose();
        return;
      }
      // ห้าม focus ตรงนี้: setSaving(false) ยังไม่ commit ช่องยัง disabled อยู่ → focus() เป็น no-op เงียบ ๆ
      // ขอโฟกัสผ่าน state แล้วให้ effect ด้านล่างทำหลัง render ที่ปลด disabled แล้ว
      setFocusRequest({ target: draft.applyServerOutcome(outcome) });
    } catch {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const title = `${mode === 'partial' ? 'ชำระบางส่วน' : 'ชำระขั้นต่ำ'}${cardName ? ` · ${cardName}` : ''}`;
  const confirmLabel = mode === 'partial'
    ? `บันทึกชำระ${draft.amountToPay !== null ? ` ${formatCurrency(draft.amountToPay)} ฿` : ''}`
    : `บันทึกชำระขั้นต่ำ${basis ? ` ${formatCurrency(basis.minPaymentDue)} ฿` : ''}`;

  return (
    <div className={OVERLAY} role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <div ref={dialogRef} className={PANEL} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={TITLE_ID} aria-busy={saving}>
        <div className="flex shrink-0 items-center justify-between gap-space-3 border-b border-border-subtle px-space-5 py-space-4">
          <h2 id={TITLE_ID} className="m-0 break-words text-lg font-semibold text-primary">{title}</h2>
          <button
            type="button"
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-sm text-secondary hover:bg-surface-2 disabled:opacity-60 ${FOCUS_RING}`}
            onClick={close}
            disabled={saving}
            aria-label="ปิด"
          >
            <Icons.X size={20} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-space-3 overflow-y-auto px-space-5 py-space-4">
          <p className={`m-0 text-sm text-secondary ${NUMERIC}`}>
            {`รอบบิล ${formatMonthKeyTH(month)}${basis?.statementDate ? ` · สรุปยอด ${formatIsoDateTH(basis.statementDate)}` : ''}`}
          </p>
          {basisState.status === 'loading' && (
            <div className="flex min-h-28 flex-col gap-space-2" aria-busy="true" aria-label="กำลังโหลดข้อมูลการชำระ…">
              <SkeletonBlock className="h-[18px] w-[200px]" />
              <SkeletonBlock className="h-12 w-full" />
              <SkeletonBlock className="h-12 w-full" />
              <SkeletonBlock className="h-24 w-full" />
            </div>
          )}
          {basisState.status === 'error' && (
            <div className="flex flex-col items-start gap-space-2">
              <p role="alert" className="m-0 text-sm text-neg">โหลดข้อมูลการชำระไม่สำเร็จ</p>
              <button type="button" className={CANCEL_BUTTON} onClick={() => setReloadTick(value => value + 1)}>ลองใหม่</button>
            </div>
          )}
          {basisState.status === 'ready' && !basis && (
            <p role="alert" className="m-0 text-sm text-neg">ไม่มียอดหมุนเวียนต้องชำระในรอบนี้</p>
          )}
          {ready && basis && (
            <RevolvingPaymentFields
              idPrefix="revolving-payment"
              mode={mode}
              basis={basis}
              draft={draft}
              disabled={saving}
              amountRef={amountRef}
              dateRef={dateRef}
            />
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-space-3 border-t border-border-subtle px-space-5 py-space-4 pb-[calc(env(safe-area-inset-bottom,0px)+16px)]">
          {ready && draft.formError && <p id={FORM_ERROR_ID} role="alert" className="m-0 text-sm text-neg">{draft.formError}</p>}
          <div className="flex flex-col-reverse items-stretch gap-space-3 md:flex-row md:items-center md:justify-end">
            <button type="button" className={CANCEL_BUTTON} onClick={close} disabled={saving}>ยกเลิก</button>
            <button type="button" className={PRIMARY_BUTTON} onClick={() => { void submit(); }} disabled={!canSubmit}>
              {saving ? 'กำลังบันทึก…' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
