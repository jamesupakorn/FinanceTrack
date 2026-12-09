import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  buildSchedule,
  CARD_COLORS,
  CARD_TYPE_LABELS,
  computeStartMonthFromPurchase,
  DEFAULT_CARD_TYPE,
  getCurrentMonthKey,
  isCardType,
  isLoanCardType,
  MAX_LOAN_INSTALLMENTS_PER_PLAN,
  PLAN_STATUS,
  validateCardInput,
  validatePlanInput,
  type CardType
} from '../../shared/utils/creditCardUtils';
import { END_OF_MONTH_DUE_DAY, formatMonthKeyTH } from '../../shared/utils/dateUtils';
import { formatCurrency, parseAndFormat } from '../../shared/utils/frontend/numberUtils';
import { showToast } from '../../shared/utils/frontend/toast';
import type { BankAccount } from '../../shared/utils/bankAccountShape';
import { findTickableInstallments, type TickableInstallment } from '../../shared/utils/installmentBackdate';
import { getTabbableElements } from '../../shared/utils/frontend/focusTrap';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';
import { Icons } from './Icons';
import CardIdentityFields from './CardIdentityFields';
import CardTypeRadioGroup from './CardTypeRadioGroup';
import LoanFormSchedule from './LoanFormSchedule';
import BackdatedInstallmentsDialog from './BackdatedInstallmentsDialog';

interface LoanFormRecord {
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

interface LoanFormScheduleRow {
  no: number;
  dueMonth: string;
  payment: number | string;
  principal: number | string;
  interest: number | string;
  paid?: boolean;
}

interface LoanFormPlan {
  id: string;
  itemName: string;
  status: string;
  schedule: LoanFormScheduleRow[];
  nextUnpaid?: { no: number } | null;
}

export interface LoanFormDraft {
  name: string;
  bankIssuer: string;
  bankName: string;
  bankAccountId: string;
  last4: string;
  color: string;
  dueDay: number | string;
  creditLimit: string;
  annualRate: string;
  minPaymentPercent: string;
  statementDay: number | string;
  cardType: CardType;
  itemName: string;
  totalPrice: string;
  months: string;
  purchaseDate: string;
  startMonth: string;
  loanAnnualRate: string;
}

export interface LoanIdentityDraft {
  name: string;
  bankIssuer: string;
  bankName: string;
  bankAccountId: string;
  last4: string;
  color: string;
  dueDay: number | string;
}

interface LoanFormProps {
  open: boolean;
  card?: LoanFormRecord | null;
  plan?: LoanFormPlan | null;
  existingCards?: ExistingCardColor[];
  bankAccounts?: BankAccount[];
  submitting?: boolean;
  onClose?: () => void;
  onSubmit?: (payload: Record<string, unknown>) => void | Promise<void>;
  onInstallmentEdited?: (plan: unknown) => void | Promise<void>;
  initialDraft?: Partial<LoanFormDraft>;
  onCardTypeChange?: (
    next: CardType,
    snapshot: { identity: LoanIdentityDraft; own: Partial<LoanFormDraft> }
  ) => void;
  initialFocus?: 'first-field' | 'type';
  returnFocusTo?: HTMLElement | null;
}

interface LoanFormState extends LoanFormDraft {}

interface BackdateState {
  payload: Record<string, unknown>;
  rows: TickableInstallment[];
  currentMonthKey: string;
  months: number;
}

interface LoanPlanPreview {
  schedule: LoanFormScheduleRow[];
  totalInterest: number;
  totalPayable: number;
}

const DAY_OPTIONS = Array.from({ length: 31 }, (_, index) => String(index + 1));
const MONTH_PRESETS = [12, 24, 36, 60, 120, 180, 240, 360, 480];
const CUSTOM_MONTHS = 'custom';
const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const INPUT = `min-h-11 w-full rounded-sm border border-border-interactive bg-surface-2 px-space-3 text-base text-primary outline-none transition-colors duration-fast ease-graphite focus:border-accent aria-[invalid=true]:border-neg ${FOCUS_RING}`;
const LABEL = 'text-sm font-medium text-secondary';
const HELPER = 'text-xs leading-relaxed text-tertiary';
const ERROR_TEXT = 'text-xs text-neg';
const GROUP_TITLE = 'text-xs font-semibold uppercase tracking-[0.02em] text-tertiary';
const READONLY_FIELD = 'flex min-h-11 items-center gap-space-2 rounded-sm border border-dashed border-border-default bg-surface-1 px-space-3 text-secondary';
const CANCEL_BUTTON = `min-h-11 rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm font-medium text-primary disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`;
const PRIMARY_BUTTON = `min-h-11 rounded-sm bg-accent px-space-5 text-sm font-semibold text-on-accent disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`;

function todayIsoDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function defaultState(card: LoanFormRecord | null, draft: Partial<LoanFormDraft> = {}): LoanFormState {
  const type = isCardType(card?.cardType) && isLoanCardType(card.cardType) ? card.cardType : 'personal_loan';
  const purchaseDate = draft.purchaseDate ?? todayIsoDate();
  return {
    name: card?.name ?? '',
    bankIssuer: typeof card?.bankIssuer === 'string' ? card.bankIssuer : '',
    bankName: card?.bankName ?? '',
    bankAccountId: typeof card?.bankAccountId === 'string' ? card.bankAccountId : '',
    last4: card?.last4 ?? '',
    color: typeof card?.color === 'string' && CARD_COLORS.includes(card.color) ? card.color : CARD_COLORS[0],
    dueDay: card?.dueDay ?? END_OF_MONTH_DUE_DAY,
    creditLimit: card?.creditLimit == null ? '' : parseAndFormat(card.creditLimit),
    annualRate: card?.annualRate == null ? '' : String(card.annualRate),
    minPaymentPercent: card?.minPaymentPercent == null ? '10' : String(card.minPaymentPercent),
    statementDay: card?.statementDay ?? END_OF_MONTH_DUE_DAY,
    cardType: type,
    itemName: '',
    totalPrice: '',
    months: '12',
    purchaseDate,
    startMonth: computeStartMonthFromPurchase(purchaseDate, card?.statementDay ?? END_OF_MONTH_DUE_DAY) || getCurrentMonthKey(),
    loanAnnualRate: '',
    ...draft
  };
}

function identityFrom(state: LoanFormState): LoanIdentityDraft {
  return {
    name: state.name,
    bankIssuer: state.bankIssuer,
    bankName: state.bankName,
    bankAccountId: state.bankAccountId,
    last4: state.last4,
    color: state.color,
    dueDay: state.dueDay
  };
}

function parseMonthCount(state: LoanFormState): number {
  const months = Number(state.months);
  return Number.isInteger(months) ? months : 0;
}

function buildPlanPreview(state: LoanFormState): LoanPlanPreview | null {
  const result = validatePlanInput({
    cardId: 'loan-draft',
    itemName: state.itemName,
    totalPrice: state.totalPrice,
    months: parseMonthCount(state),
    startMonth: state.startMonth,
    purchaseDate: state.purchaseDate,
    interestMode: 'calculated',
    annualRate: state.loanAnnualRate,
    calcMethod: 'effective'
  }, { requirePurchaseDate: true, cardType: state.cardType });
  if (!result.valid) return null;
  const computed = buildSchedule({ ...result.value, calcMethod: 'effective' });
  return {
    schedule: computed.schedule,
    totalInterest: computed.totalInterest,
    totalPayable: computed.totalPayable
  };
}

export default function LoanForm({
  open,
  card = null,
  plan = null,
  existingCards = [],
  bankAccounts = [],
  submitting = false,
  onClose,
  onSubmit,
  onInstallmentEdited,
  initialDraft,
  onCardTypeChange,
  initialFocus = 'first-field',
  returnFocusTo
}: LoanFormProps) {
  const [form, setForm] = useState<LoanFormState>(() => defaultState(card, initialDraft));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [backdate, setBackdate] = useState<BackdateState | null>(null);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onBackRef = useRef<(() => void) | undefined>(onClose);
  onBackRef.current = onClose;
  const busyRef = useRef(false);
  busyRef.current = scheduleBusy;
  const preview = useMemo(() => buildPlanPreview(form), [form]);
  const customMonths = !MONTH_PRESETS.includes(Number(form.months));
  const isEditing = Boolean(card);
  const cardType = isEditing
    ? (isCardType(card?.cardType) ? card.cardType : DEFAULT_CARD_TYPE)
    : form.cardType;
  const typeLabel = CARD_TYPE_LABELS[cardType].label;
  const title = isEditing ? `แก้ไข${typeLabel}` : 'เพิ่มสินเชื่อ';

  useEffect(() => {
    if (!open) return;
    triggerRef.current = returnFocusTo
      ?? (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    setErrors({});
    setBackdate(null);
    setForm(defaultState(card, initialDraft));
    const timer = setTimeout(() => {
      if (initialFocus === 'type' && !card) {
        dialogRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
      } else {
        firstFieldRef.current?.focus();
      }
    }, 40);
    return () => clearTimeout(timer);
    // A data refresh can replace `card` without changing its id; it must not erase unsaved edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, card?.id]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (!busyRef.current) onCloseRef.current?.();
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
      // Opener is gone (e.g. its row/menu item was removed by a refetch) — fall back to the page's
      // visible "เพิ่มรายจ่าย" trigger, same TD-L09 FR-3 pattern as CreditCardForm (parity for loans).
      Array.from(document.querySelectorAll<HTMLElement>('[data-add-expense-fallback]'))
        .find(element => element.getClientRects().length > 0)?.focus();
    };
  }, [open]);

  useBackToClose(open, () => onBackRef.current?.(), { blocked: scheduleBusy });

  if (!open) return null;

  const setField = (field: keyof LoanFormState, value: string) => {
    setForm(previous => ({ ...previous, [field]: value }));
  };

  const handleIssuerChange = (key: string, color: string) => {
    setForm(previous => ({ ...previous, bankIssuer: key, color }));
  };

  const handleTypeChange = (next: CardType) => {
    if (next === 'credit_card') {
      onCardTypeChange?.(next, {
        identity: identityFrom(form),
        own: { ...form }
      });
      return;
    }
    setErrors({});
    setForm(previous => ({ ...previous, cardType: next }));
  };

  const createPayload = (): Record<string, unknown> | null => {
    const cardResult = validateCardInput({
      name: form.name,
      bankIssuer: form.bankIssuer,
      bankName: form.bankName,
      bankAccountId: form.bankAccountId,
      last4: form.last4,
      color: form.color,
      creditLimit: form.creditLimit,
      annualRate: form.annualRate,
      minPaymentPercent: form.minPaymentPercent,
      statementDay: form.statementDay,
      dueDay: form.dueDay,
      cardType: form.cardType
    }, { mode: isEditing ? 'edit' : 'create' });

    if (isEditing) {
      if (!cardResult.valid) {
        setErrors(cardResult.errors);
        showToast('กรุณาตรวจสอบข้อมูลสินเชื่ออีกครั้ง', 'error');
        const firstInvalid = Object.keys(cardResult.errors)[0];
        dialogRef.current?.querySelector<HTMLElement>(`[name="${firstInvalid}"]`)?.focus();
        return null;
      }
      setErrors({});
      return { ...cardResult.value, ...(card?.id ? { id: card.id } : {}) };
    }

    const planResult = validatePlanInput({
      cardId: 'loan-draft',
      itemName: form.itemName,
      totalPrice: form.totalPrice,
      months: parseMonthCount(form),
      startMonth: form.startMonth,
      purchaseDate: form.purchaseDate,
      interestMode: 'calculated',
      annualRate: form.loanAnnualRate,
      calcMethod: 'effective'
    }, { requirePurchaseDate: true, cardType: form.cardType });
    const validationErrors = { ...cardResult.errors, ...planResult.errors };
    if (!cardResult.valid || !planResult.valid) {
      setErrors(validationErrors);
      showToast('กรุณาตรวจสอบข้อมูลสินเชื่ออีกครั้ง', 'error');
      const firstInvalid = Object.keys(validationErrors)[0];
      dialogRef.current?.querySelector<HTMLElement>(`[name="${firstInvalid}"]`)?.focus();
      return null;
    }

    setErrors({});
    return {
      ...cardResult.value,
      loanPlan: {
        itemName: planResult.value.itemName,
        totalPrice: planResult.value.totalPrice,
        months: planResult.value.months,
        startMonth: planResult.value.startMonth,
        purchaseDate: planResult.value.purchaseDate,
        interestMode: planResult.value.interestMode,
        annualRate: planResult.value.annualRate,
        calcMethod: planResult.value.calcMethod
      },
      paidInstallmentNos: []
    };
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (scheduleBusy || editorOpen || submitting) return;
    const payload = createPayload();
    if (!payload) return;
    if (!isEditing && preview) {
      const currentMonthKey = getCurrentMonthKey();
      const rows = findTickableInstallments(
        preview.schedule.map(row => ({ ...row, payment: Number(row.payment) })),
        currentMonthKey,
        0
      );
      if (rows.length > 0) {
        setBackdate({
          payload,
          rows,
          currentMonthKey,
          months: parseMonthCount(form)
        });
        return;
      }
    }
    void onSubmit?.(payload);
  };

  const handleBackdateConfirm = (paidInstallmentNos: number[]) => {
    if (!backdate) return;
    void onSubmit?.({ ...backdate.payload, paidInstallmentNos });
    setBackdate(null);
  };

  const handleClose = () => {
    if (!scheduleBusy) onClose?.();
  };

  return (
    <div
      className="fixed inset-0 z-[110] flex items-end justify-center overflow-y-auto bg-scrim p-0 md:items-center md:p-space-5"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) handleClose();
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
          <button type="button" className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-sm text-secondary hover:bg-surface-2 disabled:opacity-60 ${FOCUS_RING}`} onClick={handleClose} aria-label="ปิด" disabled={scheduleBusy}>
            <Icons.X size={18} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-space-4 overflow-y-auto px-space-5 py-space-4">
          {isEditing ? (
            <div className={READONLY_FIELD}>{`ประเภท: ${typeLabel} (เปลี่ยนไม่ได้)`}</div>
          ) : (
            <CardTypeRadioGroup value={form.cardType} onChange={handleTypeChange} />
          )}

          <CardIdentityFields
            value={form}
            cardId={card?.id}
            existingCards={existingCards}
            bankAccounts={bankAccounts}
            errors={errors}
            onNameChange={value => setField('name', value)}
            onIssuerChange={handleIssuerChange}
            onBankAccountIdChange={value => setField('bankAccountId', value)}
            onBankNameChange={value => setField('bankName', value)}
            onLast4Change={value => setField('last4', value)}
            onColorChange={value => setField('color', value)}
            groupLabel="ข้อมูลสินเชื่อ"
            nameLabel="ชื่อผู้ให้กู้ / บัญชีสินเชื่อ"
            namePlaceholder="เช่น ธนาคารกสิกรไทย"
            firstFieldRef={firstFieldRef}
          />

          <fieldset className="m-0 flex flex-col gap-space-3 border-0 p-0">
            <legend className={GROUP_TITLE}>กำหนดชำระ</legend>
            <div className="flex flex-col gap-space-1">
              <label className={LABEL} htmlFor="loan-due-day">วันครบกำหนดชำระ</label>
              <select id="loan-due-day" name="dueDay" className={INPUT} value={String(form.dueDay)} onChange={event => setField('dueDay', event.target.value)}>
                <option value={END_OF_MONTH_DUE_DAY}>สิ้นเดือน</option>
                {DAY_OPTIONS.map(day => <option key={day} value={day}>{day}</option>)}
              </select>
              {errors.dueDay && <span className={ERROR_TEXT}>{errors.dueDay}</span>}
            </div>
          </fieldset>

          {!isEditing && (
            <>
              <div className="h-px bg-border-subtle" />
              <fieldset className="m-0 flex flex-col gap-space-3 border-0 p-0">
                <legend className={GROUP_TITLE}>รายละเอียดและตารางผ่อน</legend>
                <div className="flex flex-col gap-space-1">
                  <label className={LABEL} htmlFor="loan-contract">ชื่อสัญญา / เลขที่สัญญา <span className="text-neg">*</span></label>
                  <input id="loan-contract" name="itemName" type="text" maxLength={60} className={INPUT} value={form.itemName} onChange={event => setField('itemName', event.target.value)} placeholder="เช่น สัญญาเลขที่ 123456789" aria-invalid={Boolean(errors.itemName)} aria-describedby={errors.itemName ? 'loan-itemName-error' : undefined} />
                  {errors.itemName && <span id="loan-itemName-error" className={ERROR_TEXT}>{errors.itemName}</span>}
                </div>

                <div className="grid grid-cols-1 gap-space-3 md:grid-cols-2">
                  <div className="flex flex-col gap-space-1">
                    <label className={LABEL} htmlFor="loan-total-price">ยอดเงินกู้ (บาท) <span className="text-neg">*</span></label>
                    <input id="loan-total-price" name="totalPrice" type="text" inputMode="decimal" className={INPUT} value={form.totalPrice} onChange={event => setField('totalPrice', event.target.value)} onBlur={event => setField('totalPrice', event.target.value.trim() ? parseAndFormat(event.target.value) : '')} placeholder="1,000,000" aria-invalid={Boolean(errors.totalPrice)} aria-describedby={errors.totalPrice ? 'loan-totalPrice-error' : undefined} />
                    {errors.totalPrice && <span id="loan-totalPrice-error" className={ERROR_TEXT}>{errors.totalPrice}</span>}
                  </div>
                  <div className="flex flex-col gap-space-1">
                    <label className={LABEL} htmlFor="loan-months">จำนวนงวด <span className="text-neg">*</span></label>
                    <select id="loan-months" name="monthsPreset" className={INPUT} value={customMonths ? CUSTOM_MONTHS : form.months} onChange={event => setField('months', event.target.value === CUSTOM_MONTHS ? '' : event.target.value)}>
                      {MONTH_PRESETS.map(months => <option key={months} value={String(months)}>{`${months} งวด`}</option>)}
                      <option value={CUSTOM_MONTHS}>กำหนดเอง</option>
                    </select>
                    {customMonths && <input name="months" type="text" inputMode="numeric" className={INPUT} value={form.months} onChange={event => setField('months', event.target.value.replace(/\D/g, ''))} placeholder={`1–${MAX_LOAN_INSTALLMENTS_PER_PLAN}`} aria-invalid={Boolean(errors.months)} aria-describedby={errors.months ? 'loan-months-error' : undefined} />}
                    {errors.months && <span id="loan-months-error" className={ERROR_TEXT}>{errors.months}</span>}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-space-3 md:grid-cols-2">
                  <div className="flex flex-col gap-space-1">
                    <label className={LABEL} htmlFor="loan-purchase-date">วันที่ทำสัญญา <span className="text-neg">*</span></label>
                    <input id="loan-purchase-date" name="purchaseDate" type="date" className={INPUT} value={form.purchaseDate} onChange={event => {
                      const purchaseDate = event.target.value;
                      setForm(previous => ({
                        ...previous,
                        purchaseDate,
                        startMonth: computeStartMonthFromPurchase(purchaseDate, previous.statementDay) || previous.startMonth
                      }));
                    }} aria-invalid={Boolean(errors.purchaseDate)} aria-describedby={errors.purchaseDate ? 'loan-purchaseDate-error' : undefined} />
                    {errors.purchaseDate && <span id="loan-purchaseDate-error" className={ERROR_TEXT}>{errors.purchaseDate}</span>}
                  </div>
                  <div className="flex flex-col gap-space-1">
                    <label className={LABEL} htmlFor="loan-start-month">เดือนงวดแรก <span className="text-neg">*</span></label>
                    <input id="loan-start-month" name="startMonth" type="month" className={INPUT} value={form.startMonth} onChange={event => setField('startMonth', event.target.value)} aria-invalid={Boolean(errors.startMonth)} aria-describedby={errors.startMonth ? 'loan-startMonth-error' : undefined} />
                    {errors.startMonth && <span id="loan-startMonth-error" className={ERROR_TEXT}>{errors.startMonth}</span>}
                    <span className={HELPER}>ตั้งต้นเป็นเดือนเดียวกับวันที่ทำสัญญา — เปลี่ยนเองได้ถ้างวดแรกเริ่มเดือนอื่น</span>
                  </div>
                </div>

                <div className="flex flex-col gap-space-1">
                  <label className={LABEL} htmlFor="loan-rate">อัตราดอกเบี้ยต่อปี (%) <span className="text-neg">*</span></label>
                  <input id="loan-rate" name="annualRate" type="text" inputMode="decimal" className={INPUT} value={form.loanAnnualRate} onChange={event => setField('loanAnnualRate', event.target.value)} onBlur={event => setField('loanAnnualRate', event.target.value.trim() ? parseAndFormat(event.target.value) : '')} placeholder="5.5" aria-invalid={Boolean(errors.annualRate)} aria-describedby={errors.annualRate ? 'loan-annualRate-error' : undefined} />
                  <span className={HELPER}>คำนวณแบบลดต้นลดดอก (Effective) ตามมาตรฐานสินเชื่อธนาคาร</span>
                  {errors.annualRate && <span id="loan-annualRate-error" className={ERROR_TEXT}>{errors.annualRate}</span>}
                </div>

                {preview && (
                  <div className="flex flex-col gap-space-1 rounded-sm border border-border-subtle bg-surface-1 p-space-3" aria-live="polite">
                    <strong className="text-sm text-primary">ประมาณการค่างวด</strong>
                    <span className="font-[family-name:var(--font-numeric)] text-sm tabular-nums text-secondary">{`ค่างวดประมาณ ${formatCurrency(preview.schedule[0]?.payment ?? 0)} บาท · ${parseMonthCount(form)} งวด`}</span>
                    <span className="font-[family-name:var(--font-numeric)] text-xs tabular-nums text-tertiary">{`ดอกเบี้ยรวม ${formatCurrency(preview.totalInterest)} บาท · ยอดชำระรวม ${formatCurrency(preview.totalPayable)} บาท`}</span>
                    {preview.schedule.length > 0 && <span className="text-xs text-tertiary">{`งวดสุดท้าย ${formatMonthKeyTH(preview.schedule[preview.schedule.length - 1].dueMonth)}`}</span>}
                  </div>
                )}
              </fieldset>
            </>
          )}

          {isEditing && plan && (
            <LoanFormSchedule
              plan={plan}
              onEdited={async updatedPlan => { await onInstallmentEdited?.(updatedPlan); }}
              onBusyChange={setScheduleBusy}
              onEditorOpenChange={setEditorOpen}
            />
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-space-2 border-t border-border-subtle px-space-5 py-space-4">
          {isEditing && editorOpen && (
            <p id="loan-form-editor-hint" className="m-0 text-xs leading-relaxed text-tertiary">
              ยืนยันหรือยกเลิกการแก้ค่างวดก่อนบันทึกสินเชื่อ
            </p>
          )}
          <div className="flex flex-col-reverse items-stretch gap-space-3 md:flex-row md:items-center md:justify-end">
            <button type="button" className={CANCEL_BUTTON} onClick={handleClose} disabled={scheduleBusy}>ยกเลิก</button>
            <button
              type="submit"
              className={PRIMARY_BUTTON}
              disabled={submitting || scheduleBusy || editorOpen}
              aria-describedby={isEditing && editorOpen ? 'loan-form-editor-hint' : undefined}
            >
              {submitting ? 'กำลังบันทึก...' : isEditing ? 'บันทึกสินเชื่อ' : 'บันทึกสินเชื่อและตารางผ่อน'}
            </button>
          </div>
        </div>
      </form>

      {backdate && (
        <BackdatedInstallmentsDialog
          open
          months={backdate.months}
          currentMonthKey={backdate.currentMonthKey}
          rows={backdate.rows}
          busy={submitting}
          loanMode
          onCancel={() => setBackdate(null)}
          onConfirm={handleBackdateConfirm}
        />
      )}
    </div>
  );
}
