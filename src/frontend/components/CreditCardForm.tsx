/**
 * คอมโพเนนต์: CreditCardForm (หน้าจอ 3a)
 * ฟอร์มเพิ่ม/แก้ไขบัตรเครดิต — modal บน desktop, full-screen sheet บนมือถือ (C9)
 *
 * ช่องตัวเลขเป็น type="text" + inputMode เสมอ และไม่ normalize ค่าระหว่างพิมพ์
 * จัดรูปแบบตอน blur เท่านั้น เพื่อไม่ให้ focus หลุดบนมือถือ
 *
 * บัตรเครดิตเท่านั้น — ฟอร์มสินเชื่อแยกไปอยู่ที่ LoanForm.tsx (ADR-037, spec-loan-form-split.md)
 */

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CARD_COLORS,
  CARD_TYPE_LABELS,
  DEFAULT_CARD_TYPE,
  isCardType,
  validateCardInput,
  type CardType
} from '../../shared/utils/creditCardUtils';
import { isBankIssuerKey } from '../../shared/utils/creditCardBankCatalog';
import { END_OF_MONTH_DUE_DAY } from '../../shared/utils/dateUtils';
import { parseAndFormat } from '../../shared/utils/frontend/numberUtils';
import { showToast } from '../../shared/utils/frontend/toast';
import type { BankAccount } from '../../shared/utils/bankAccountShape';
import { getTabbableElements } from '../../shared/utils/frontend/focusTrap';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';
import { Icons } from './Icons';
import CardIdentityFields from './CardIdentityFields';
import CardTypeRadioGroup from './CardTypeRadioGroup';

interface CreditCardFormRecord {
  id?: string;
  name?: string;
  bankIssuer?: unknown;
  bankName?: string;
  bankAccountId?: string;
  last4?: string;
  color?: string;
  creditLimit?: number | string | null;
  annualRate?: number | string | null;
  minPaymentPercent?: number | string | null;
  statementDay?: number | string | null;
  dueDay?: number | string | null;
  cardType?: unknown;
}

interface ExistingCardColor {
  id?: string;
  color?: string;
}

export interface CreditCardFormDraft {
  name: string;
  bankIssuer: string;
  bankName: string;
  bankAccountId: string;
  last4: string;
  color: string;
  creditLimit: string;
  annualRate: string;
  minPaymentPercent: string;
  statementDay: number | string;
  dueDay: number | string;
  cardType: CardType;
}

interface CreditCardFormProps {
  open: boolean;
  card?: CreditCardFormRecord | null;
  existingCards?: ExistingCardColor[];
  bankAccounts?: BankAccount[];
  submitting?: boolean;
  onClose?: () => void;
  onSubmit?: (payload: Record<string, unknown>) => void | Promise<void>;
  initialDraft?: Partial<CreditCardFormDraft>;
  onCardTypeChange?: (
    next: CardType,
    snapshot: {
      identity: { name: string; bankIssuer: string; bankName: string; bankAccountId: string; last4: string; color: string; dueDay: number | string };
      own: Partial<CreditCardFormDraft>;
    }
  ) => void;
  initialFocus?: 'first-field' | 'type';
  returnFocusTo?: HTMLElement | null;
}

const DAY_OPTIONS = Array.from({ length: 31 }, (_, index) => String(index + 1));

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const INPUT = `min-h-11 w-full rounded-sm border border-border-interactive bg-surface-2 px-space-3 text-base text-primary outline-none transition-colors duration-fast ease-graphite focus:border-accent aria-[invalid=true]:border-neg ${FOCUS_RING}`;
const LABEL = 'text-sm font-medium text-secondary';
const HELPER = 'text-xs leading-relaxed text-tertiary';
const ERROR_TEXT = 'text-xs text-neg';
const GROUP_TITLE = 'text-xs font-semibold uppercase tracking-[0.02em] text-tertiary';
const READONLY_FIELD = 'flex min-h-11 items-center gap-space-2 rounded-sm border border-dashed border-border-default bg-surface-1 px-space-3 text-secondary';

const emptyForm: CreditCardFormDraft = {
  name: '',
  bankIssuer: '',
  bankName: '',
  bankAccountId: '',
  last4: '',
  color: CARD_COLORS[0],
  creditLimit: '',
  annualRate: '',
  minPaymentPercent: '10',
  statementDay: END_OF_MONTH_DUE_DAY,
  dueDay: END_OF_MONTH_DUE_DAY,
  cardType: DEFAULT_CARD_TYPE
};

export default function CreditCardForm({
  open,
  card = null,
  existingCards = [],
  bankAccounts = [],
  submitting = false,
  onClose,
  onSubmit,
  initialDraft,
  onCardTypeChange,
  initialFocus = 'first-field',
  returnFocusTo
}: CreditCardFormProps) {
  const [form, setForm] = useState<CreditCardFormDraft>(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    triggerRef.current = returnFocusTo
      ?? (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    setErrors({});
    setForm(card
      ? {
        name: card.name || '',
        // Unknown issuers load as empty; never persist a read-time fallback that the user did not select.
        bankIssuer: isBankIssuerKey(card.bankIssuer) ? card.bankIssuer : '',
        bankName: card.bankName || '',
        bankAccountId: typeof card.bankAccountId === 'string' ? card.bankAccountId : '',
        last4: card.last4 || '',
        color: CARD_COLORS.includes(card.color || '') ? card.color || '' : CARD_COLORS[0],
        creditLimit: card.creditLimit === undefined || card.creditLimit === null ? '' : parseAndFormat(card.creditLimit),
        annualRate: card.annualRate === undefined || card.annualRate === null ? '' : String(card.annualRate),
        minPaymentPercent: card.minPaymentPercent === undefined || card.minPaymentPercent === null
          ? '10'
          : String(card.minPaymentPercent),
        statementDay: card.statementDay ?? END_OF_MONTH_DUE_DAY,
        dueDay: card.dueDay ?? END_OF_MONTH_DUE_DAY,
        // Type is immutable after create (BR-CC-033); stored-less legacy cards read as credit cards.
        cardType: isCardType(card.cardType) ? card.cardType : DEFAULT_CARD_TYPE
      }
      : { ...emptyForm, ...initialDraft });
    const timer = setTimeout(() => {
      if (dialogRef.current?.contains(document.activeElement)) return;
      if (initialFocus === 'type' && !card) {
        dialogRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
      } else {
        firstFieldRef.current?.focus();
      }
    }, 40);
    return () => clearTimeout(timer);
    // Seed on open/card identity change only; a form swap supplies its snapshot explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, card?.id]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current?.();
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
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      const opener = triggerRef.current;
      if (opener && opener.isConnected) { opener.focus(); return; }
      // opener หายไปแล้ว → ปุ่ม "เพิ่มรายจ่าย" หลักของหน้าที่มองเห็นอยู่ (ตามแนวทาง restoreExpenseOpener, §5.5, S-13)
      Array.from(document.querySelectorAll<HTMLElement>('[data-add-expense-fallback]'))
        .find(element => element.getClientRects().length > 0)?.focus();
    };
  }, [open]);

  // row 15 (spec §I5): onBack = the same onClose the ✕/backdrop/"ยกเลิก"/Escape paths already use
  useBackToClose(open, () => onClose?.());

  if (!open) return null;

  const setField = (field: keyof CreditCardFormDraft, value: string) => {
    setForm(prev => ({ ...prev, [field]: value }));
  };

  const handleCardTypeChange = (next: CardType) => {
    if (next !== 'credit_card') {
      onCardTypeChange?.(next, {
        identity: {
          name: form.name,
          bankIssuer: form.bankIssuer,
          bankName: form.bankName,
          bankAccountId: form.bankAccountId,
          last4: form.last4,
          color: form.color,
          dueDay: form.dueDay
        },
        own: { ...form }
      });
      return;
    }
    setErrors({});
    setForm(prev => ({ ...prev, cardType: next }));
  };

  // Issuer→colour selection is owned once by CardIdentityFields (BR-CC-023).
  const handleIssuerChange = (key: string, color: string) => {
    setForm(prev => ({ ...prev, bankIssuer: key, color }));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Edit mode omits cardType from the payload so the server never sees a type change (F-1).
    const result = validateCardInput(form, { mode: card ? 'edit' : 'create' });
    if (!result.valid) {
      setErrors(result.errors);
      showToast('กรุณาตรวจสอบข้อมูลบัตรอีกครั้ง', 'error');
      const firstInvalid = Object.keys(result.errors)[0];
      dialogRef.current?.querySelector<HTMLElement>(`[name="${firstInvalid}"]`)?.focus();
      return;
    }
    setErrors({});
    onSubmit?.({ ...result.value, ...(card?.id ? { id: card.id } : {}) });
  };

  const typeLabel = CARD_TYPE_LABELS[form.cardType].label;
  const title = card ? `แก้ไข${typeLabel}` : 'เพิ่มบัตรเครดิต';

  return (
    <div
      className="fixed inset-0 z-[110] flex items-end justify-center overflow-y-auto bg-scrim p-0 md:items-center md:p-space-5"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <form
        ref={dialogRef}
        className="flex max-h-[95vh] w-full flex-col overflow-hidden rounded-t-lg bg-surface-3 shadow-elev-3 md:max-h-[85vh] md:max-w-lg md:rounded-lg"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={handleSubmit}
      >
        <div className="flex shrink-0 items-center justify-between gap-space-3 border-b border-border-subtle px-space-5 py-space-4">
          <h2 className="m-0 text-lg font-semibold text-primary">{title}</h2>
          <button type="button" className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-sm text-secondary hover:bg-surface-2 ${FOCUS_RING}`} onClick={onClose} aria-label="ปิด">
            <Icons.X size={18} />
          </button>
        </div>

        <div className="flex flex-1 min-h-0 flex-col gap-space-4 overflow-y-auto px-space-5 py-space-4">
          {card ? (
            <div className={READONLY_FIELD}>{`ประเภท: ${typeLabel} (เปลี่ยนไม่ได้)`}</div>
          ) : (
            <CardTypeRadioGroup value={form.cardType} onChange={handleCardTypeChange} />
          )}

          <CardIdentityFields
            value={form}
            cardId={card?.id}
            existingCards={existingCards}
            bankAccounts={bankAccounts}
            errors={errors}
            onNameChange={(value) => setField('name', value)}
            onIssuerChange={handleIssuerChange}
            onBankAccountIdChange={(value) => setField('bankAccountId', value)}
            onBankNameChange={(value) => setField('bankName', value)}
            onLast4Change={(value) => setField('last4', value)}
            onColorChange={(value) => setField('color', value)}
            groupLabel="ข้อมูลบัตร"
            nameLabel="ชื่อบัตร"
            namePlaceholder="KTC Visa"
            firstFieldRef={firstFieldRef}
          />

          <div className="h-px bg-border-subtle" />

          <fieldset className="m-0 flex flex-col gap-space-3 border-0 p-0">
            <legend className={GROUP_TITLE}>วงเงินและกำหนดชำระ</legend>
            <div className="flex flex-col gap-space-1">
              <label className={LABEL} htmlFor="cc-limit">วงเงินบัตร (บาท)</label>
              <input id="cc-limit" name="creditLimit" type="text" inputMode="decimal" className={INPUT} value={form.creditLimit} onChange={(event) => setField('creditLimit', event.target.value)} onBlur={(event) => setField('creditLimit', event.target.value.trim() ? parseAndFormat(event.target.value) : '')} placeholder="100,000" aria-invalid={errors.creditLimit ? 'true' : undefined} aria-describedby={errors.creditLimit ? 'card-creditLimit-error' : undefined} />
              <span className={HELPER}>เว้นว่างหรือใส่ 0 หากไม่ต้องการติดตามวงเงิน</span>
              {errors.creditLimit && <span id="card-creditLimit-error" className={ERROR_TEXT}>{errors.creditLimit}</span>}
            </div>

            <div className="flex flex-col gap-space-2 rounded-sm border border-border-subtle bg-surface-2 p-space-3">
              <span className={GROUP_TITLE}>ยอดใช้จ่ายหมุนเวียน</span>
              <div className="grid grid-cols-1 gap-space-3 md:grid-cols-2">
                <div className="flex flex-col gap-space-1">
                  <label className={LABEL} htmlFor="cc-annual-rate">ดอกเบี้ยต่อปี (%)</label>
                  <input id="cc-annual-rate" name="annualRate" type="text" inputMode="decimal" className={`${INPUT} max-w-[140px]`} value={form.annualRate} onChange={(event) => setField('annualRate', event.target.value)} placeholder="18" aria-invalid={errors.annualRate ? 'true' : undefined} aria-describedby={errors.annualRate ? 'card-annualRate-error' : undefined} />
                  {errors.annualRate && <span id="card-annualRate-error" className={ERROR_TEXT}>{errors.annualRate}</span>}
                </div>
                <div className="flex flex-col gap-space-1">
                  <label className={LABEL} htmlFor="cc-min-percent">ชำระขั้นต่ำ (%)</label>
                  <input id="cc-min-percent" name="minPaymentPercent" type="text" inputMode="decimal" className={`${INPUT} max-w-[140px]`} value={form.minPaymentPercent} onChange={(event) => setField('minPaymentPercent', event.target.value)} placeholder="10" aria-invalid={errors.minPaymentPercent ? 'true' : undefined} aria-describedby={errors.minPaymentPercent ? 'card-minPaymentPercent-error' : undefined} />
                  {errors.minPaymentPercent && <span id="card-minPaymentPercent-error" className={ERROR_TEXT}>{errors.minPaymentPercent}</span>}
                </div>
              </div>
              <span className={HELPER}>ใช้เฉพาะตอนเลือก “จ่ายขั้นต่ำ”</span>
              <span className={HELPER}>ปกติบัตรส่วนใหญ่กำหนดขั้นต่ำไว้ที่ 5–10%</span>
            </div>

            <div className="grid grid-cols-1 gap-space-3 md:grid-cols-2">
              <div className="flex flex-col gap-space-1">
                <label className={LABEL} htmlFor="cc-statement">วันสรุปยอด</label>
                <select id="cc-statement" name="statementDay" className={INPUT} value={String(form.statementDay)} onChange={(event) => setField('statementDay', event.target.value)}>
                  <option value={END_OF_MONTH_DUE_DAY}>สิ้นเดือน</option>
                  {DAY_OPTIONS.map(day => <option key={day} value={day}>{day}</option>)}
                </select>
              </div>
              <div className="flex flex-col gap-space-1">
                <label className={LABEL} htmlFor="cc-due">วันครบกำหนดชำระ</label>
                <select id="cc-due" name="dueDay" className={INPUT} value={String(form.dueDay)} onChange={(event) => setField('dueDay', event.target.value)}>
                  <option value={END_OF_MONTH_DUE_DAY}>สิ้นเดือน</option>
                  {DAY_OPTIONS.map(day => <option key={day} value={day}>{day}</option>)}
                </select>
              </div>
            </div>
          </fieldset>
        </div>

        <div className="flex shrink-0 flex-col-reverse items-stretch gap-space-3 border-t border-border-subtle px-space-5 py-space-4 md:flex-row md:items-center md:justify-end">
          <button type="button" className={`min-h-11 rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm font-medium text-primary ${FOCUS_RING}`} onClick={onClose}>ยกเลิก</button>
          <button type="submit" className={`min-h-11 rounded-sm bg-accent px-space-5 text-sm font-semibold text-on-accent disabled:opacity-60 ${FOCUS_RING}`} disabled={submitting}>{submitting ? 'กำลังบันทึก...' : 'บันทึกบัตร'}</button>
        </div>
      </form>
    </div>
  );
}
