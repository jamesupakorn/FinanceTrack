import { useEffect, useRef, useState, type FormEvent } from 'react';
import { creditCardAPI } from '../../shared/utils/frontend/apiUtils';
import { formatCurrency } from '../../shared/utils/frontend/numberUtils';
import { formatMonthKeyTH } from '../../shared/utils/dateUtils';
import { getTabbableElements } from '../../shared/utils/frontend/focusTrap';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';
import { getLoanActionErrorMessage } from '../../shared/utils/frontend/loanActionErrors';
import { Icons } from './Icons';

export type LoanInstallmentAction = 'payment' | 'correction';

export interface LoanInstallmentActionPlan {
  id: string;
  itemName: string;
}

export interface LoanInstallmentActionRow {
  no: number;
  dueMonth: string;
  payment: number | string;
}

interface LoanInstallmentActionDialogProps {
  open: boolean;
  action: LoanInstallmentAction;
  plan: LoanInstallmentActionPlan | null;
  installment: LoanInstallmentActionRow | null;
  onClose: () => void;
  onSaved: (plan: unknown, action: LoanInstallmentAction) => void | Promise<void>;
}

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const INPUT = `min-h-11 w-full rounded-sm border border-border-interactive bg-surface-2 px-space-3 text-base text-primary outline-none transition-colors duration-fast ease-graphite focus:border-accent aria-[invalid=true]:border-neg ${FOCUS_RING}`;

export default function LoanInstallmentActionDialog({
  open,
  action,
  plan,
  installment,
  onClose,
  onSaved
}: LoanInstallmentActionDialogProps) {
  const [value, setValue] = useState('');
  const [payoffAmount, setPayoffAmount] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || !installment) return;
    setValue(action === 'correction' ? '' : String(installment.payment));
    setPayoffAmount(null);
    setError('');
    const timer = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open, action, plan?.id, installment?.no]);

  useEffect(() => {
    if (!open || action !== 'payment' || !plan) return;
    let active = true;
    creditCardAPI.getLoanPayoff(plan.id)
      .then(result => {
        if (active && typeof result?.payoffAmount === 'number') setPayoffAmount(result.payoffAmount);
      })
      .catch(loadError => {
        if (active) setError(getLoanActionErrorMessage(loadError, action));
      });
    return () => { active = false; };
  }, [open, action, plan?.id]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (!busy) onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = getTabbableElements(dialogRef.current);
      if (!focusable.length) return;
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
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, busy]);

  useBackToClose(open, onClose, { blocked: busy });

  if (!open || !plan || !installment) return null;

  const title = action === 'payment'
    ? 'บันทึกการชำระสินเชื่อ'
    : 'แก้ไขยอดชำระย้อนหลัง';

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = action === 'payment'
        ? await creditCardAPI.payLoanInstallment(plan.id, installment.no, value)
        : await creditCardAPI.correctLoanPayment(plan.id, installment.no, value);
      await onSaved(result?.plan, action);
      onClose();
    } catch (submitError) {
      const data = (submitError as { data?: { payoffAmount?: number } } | null)?.data;
      if (typeof data?.payoffAmount === 'number') setPayoffAmount(data.payoffAmount);
      setError(getLoanActionErrorMessage(submitError, action));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-end justify-center overflow-y-auto bg-scrim p-0 md:items-center md:p-space-5"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <form
        ref={dialogRef}
        className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-lg bg-surface-3 shadow-elev-3 md:max-h-[85vh] md:max-w-md md:rounded-lg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="loan-action-title"
        onSubmit={handleSubmit}
      >
        <div className="flex shrink-0 items-center justify-between gap-space-3 border-b border-border-subtle px-space-5 py-space-4">
          <h2 id="loan-action-title" className="m-0 text-lg font-semibold text-primary">{title}</h2>
          <button type="button" className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-sm text-secondary hover:bg-surface-2 ${FOCUS_RING}`} onClick={onClose} aria-label="ปิด" disabled={busy}>
            <Icons.X size={18} />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-space-4 overflow-y-auto px-space-5 py-space-4">
          <div className="flex flex-col gap-space-1 text-sm">
            <span className="font-semibold text-primary">{plan.itemName}</span>
            <span className="text-secondary">{`งวด ${installment.no} · ${formatMonthKeyTH(installment.dueMonth)}`}</span>
            <span className="font-[family-name:var(--font-numeric)] tabular-nums text-secondary">{`ค่างวดตามตาราง ${formatCurrency(installment.payment)} บาท`}</span>
          </div>

          <div className="flex flex-col gap-space-1">
            <label className="text-sm font-medium text-secondary" htmlFor="loan-action-value">
              {action === 'payment' ? 'ยอดชำระจริง (บาท)' : 'ปรับจากยอดเดิม (บาท)'}
            </label>
            <input
              ref={inputRef}
              id="loan-action-value"
              type="text"
              inputMode="decimal"
              className={INPUT}
              value={value}
              onChange={event => { setValue(event.target.value); setError(''); }}
              placeholder={action === 'correction' ? 'เช่น 500 หรือ -500' : '0.00'}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'loan-action-error' : undefined}
              required
              disabled={busy}
            />
            {action === 'payment' && (
              <span className="text-xs leading-relaxed text-tertiary">
                {payoffAmount === null
                  ? 'ระบุยอดที่ชำระจริง ส่วนที่เกินค่างวดจะนำไปตัดเงินต้น'
                  : `ยอดปิดสูงสุด ${formatCurrency(payoffAmount)} บาท · ยอดต่ำกว่าค่างวดใช้ได้เมื่อเป็นยอดปิดทั้งหมด`}
              </span>
            )}
            {action === 'correction' && (
              <span className="text-xs leading-relaxed text-tertiary">ใส่เครื่องหมายบวกเพื่อเพิ่มยอดเดิม หรือเครื่องหมายลบเพื่อลดยอดเดิม</span>
            )}
          </div>

          {error && <p id="loan-action-error" className="m-0 text-sm text-neg" role="alert">{error}</p>}
        </div>
        <div className="flex shrink-0 flex-col-reverse gap-space-3 border-t border-border-subtle px-space-5 py-space-4 sm:flex-row sm:justify-end">
          <button type="button" className={`min-h-11 rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm font-medium text-primary ${FOCUS_RING}`} onClick={onClose} disabled={busy}>ยกเลิก</button>
          <button type="submit" className={`min-h-11 rounded-sm bg-accent px-space-5 text-sm font-semibold text-on-accent disabled:opacity-60 ${FOCUS_RING}`} disabled={busy}>
            {busy ? 'กำลังบันทึก...' : action === 'payment' ? 'บันทึกยอดชำระ' : 'บันทึกการปรับยอด'}
          </button>
        </div>
      </form>
    </div>
  );
}
