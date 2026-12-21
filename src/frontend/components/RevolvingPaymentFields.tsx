/**
 * คอมโพเนนต์: RevolvingPaymentFields (presentational) + useRevolvingPaymentDraft
 * ช่องยอด/วันที่ + พรีวิวดอกเบี้ยรายวัน ที่ใช้ร่วมกันระหว่าง RevolvingPaymentDialog (หน้าบัตร) และ
 * CardTotalPaymentDialog (ตารางรายจ่าย) — UX_SPEC §Revolving partial payment
 *
 * ⚠ ไม่มีสูตรเงินในไฟล์นี้: ตรวจด้วย validateRevolvingPayment และพรีวิวด้วย computeRevolvingPaymentPreview
 *   (ฟังก์ชันเดียวกับที่ server ใช้ตรวจ/คำนวณ) บน paymentBasis ที่ server derive ให้ (PP-9) — server ตัดสินเสมอ
 */

import { useEffect, useMemo, useState, type RefObject } from 'react';
import {
  computeRevolvingPaymentPreview,
  parseRevolvingPaymentAmount,
  revolvingPaymentDateRangeMessage,
  revolvingPaymentErrorMessage,
  validateRevolvingPayment,
  type RevolvingDailyInterestResult,
  type RevolvingPaymentBasis
} from '../../shared/utils/revolvingDailyInterest';
import { formatIsoDateTH } from '../../shared/utils/creditCardUtils';
import { formatCurrency, parseAndFormat } from '../../shared/utils/frontend/numberUtils';
import type { RevolvingPaymentField, RevolvingPaymentSubmitOutcome } from '../../shared/utils/frontend/revolvingPaymentErrors';

export type RevolvingPaymentMode = 'minimum' | 'partial';

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const FIELD = `min-h-12 w-full rounded-sm border border-border-interactive bg-surface-1 px-space-3 text-sm text-primary aria-[invalid=true]:border-neg disabled:opacity-60 ${FOCUS_RING}`;
const NUMERIC = 'font-[family-name:var(--font-numeric)] tabular-nums';

type FieldErrors = Partial<Record<RevolvingPaymentField, string>>;

/** วันที่เริ่มต้น = วันนี้ (Asia/Bangkok) เมื่ออยู่ในช่วง ไม่งั้นว่าง (UX_SPEC Interaction) */
function defaultPaymentDate(basis: RevolvingPaymentBasis | null): string {
  if (!basis?.dateMin || !basis.dateMax || !basis.today) return '';
  return basis.today >= basis.dateMin && basis.today <= basis.dateMax ? basis.today : '';
}

function fieldMessage(code: string, basis: RevolvingPaymentBasis, amount: string, date: string): string {
  if (code === 'payment_amount_invalid') return amount.trim() ? 'จำนวนเงินไม่ถูกต้อง' : 'กรอกจำนวนเงินที่ชำระ';
  if (code === 'payment_date_out_of_range' && date) {
    return revolvingPaymentDateRangeMessage(date, basis.statementDate, basis.nextStatementDate);
  }
  return revolvingPaymentErrorMessage(code, {
    minPaymentDue: basis.minPaymentDue,
    statementDate: basis.statementDate,
    nextStatementDate: basis.nextStatementDate
  });
}

export interface RevolvingPaymentDraft {
  amount: string;
  date: string;
  errors: FieldErrors;
  formError: string;
  preview: RevolvingDailyInterestResult | null;
  /** ยอดที่จะบันทึก (minimum = m ของ basis) — null เมื่อยังไม่ถูกต้อง */
  amountToPay: number | null;
  setAmount: (value: string) => void;
  setDate: (value: string) => void;
  blurAmount: () => void;
  blurDate: () => void;
  /** ตรวจทุกช่องตอนกดบันทึก — คืนช่องแรกที่ผิด (หรือ 'form' / null เมื่อผ่าน) */
  validateAll: () => RevolvingPaymentField | 'form' | null;
  /** แสดงผล 400 ของ server ในช่องเดียวกัน (AC-PP-UX-6) */
  applyServerOutcome: (outcome: RevolvingPaymentSubmitOutcome) => RevolvingPaymentField | 'form' | null;
}

export function useRevolvingPaymentDraft(basis: RevolvingPaymentBasis | null, mode: RevolvingPaymentMode | null): RevolvingPaymentDraft {
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [touched, setTouched] = useState<Partial<Record<RevolvingPaymentField, boolean>>>({});
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [serverFormError, setServerFormError] = useState('');

  useEffect(() => {
    setAmount('');
    setDate(defaultPaymentDate(basis));
    setTouched({});
    setServerErrors({});
    setServerFormError('');
  }, [basis, mode]);

  const evaluation = useMemo(() => {
    const empty = { errors: {} as FieldErrors, formError: '', preview: null as RevolvingDailyInterestResult | null, amountToPay: null as number | null };
    if (!basis || !mode) return empty;
    const errors: FieldErrors = {};
    let formError = '';
    const overall = validateRevolvingPayment(basis, { action: mode, paymentAmount: amount, paymentDate: date });
    if (!overall.ok && !overall.field) formError = fieldMessage(overall.code, basis, amount, date);
    if (mode === 'partial' && !formError) {
      // ตรวจยอดแยกจากวันที่ เพื่อให้แสดงข้อผิดพลาดของทั้งสองช่องพร้อมกันได้
      const amountCheck = validateRevolvingPayment(basis, { action: 'partial', paymentAmount: amount, paymentDate: basis.dateMax ?? '' });
      if (!amountCheck.ok && amountCheck.field === 'paymentAmount') errors.paymentAmount = fieldMessage(amountCheck.code, basis, amount, date);
    }
    if (!formError) {
      const dateCheck = validateRevolvingPayment(basis, { action: 'minimum', paymentDate: date });
      if (!dateCheck.ok && dateCheck.field === 'paymentDate') errors.paymentDate = fieldMessage(dateCheck.code, basis, amount, date);
    }
    if (!overall.ok || overall.amount === null || overall.date === null) return { ...empty, errors, formError };
    return {
      errors,
      formError,
      preview: computeRevolvingPaymentPreview(basis, overall.amount, overall.date),
      amountToPay: overall.amount
    };
  }, [basis, mode, amount, date]);

  const shownErrors: FieldErrors = {
    ...(touched.paymentAmount && evaluation.errors.paymentAmount ? { paymentAmount: evaluation.errors.paymentAmount } : {}),
    ...(touched.paymentDate && evaluation.errors.paymentDate ? { paymentDate: evaluation.errors.paymentDate } : {}),
    // ข้อผิดพลาดจาก server ทับเฉพาะช่องที่มีข้อความจริง (ช่องที่ถูกล้างเป็น undefined ต้องไม่ลบข้อผิดพลาดฝั่ง client)
    ...(serverErrors.paymentAmount ? { paymentAmount: serverErrors.paymentAmount } : {}),
    ...(serverErrors.paymentDate ? { paymentDate: serverErrors.paymentDate } : {})
  };

  const firstInvalid = (errors: FieldErrors): RevolvingPaymentField | null => {
    if (mode === 'partial' && errors.paymentAmount) return 'paymentAmount';
    if (errors.paymentDate) return 'paymentDate';
    return null;
  };

  return {
    amount,
    date,
    errors: shownErrors,
    formError: serverFormError || evaluation.formError,
    preview: evaluation.preview,
    amountToPay: evaluation.amountToPay,
    setAmount: value => {
      setAmount(value);
      setServerErrors(previous => ({ ...previous, paymentAmount: undefined }));
      setServerFormError('');
    },
    setDate: value => {
      setDate(value);
      setServerErrors(previous => ({ ...previous, paymentDate: undefined }));
      setServerFormError('');
    },
    blurAmount: () => {
      setTouched(previous => ({ ...previous, paymentAmount: true }));
      const parsed = parseRevolvingPaymentAmount(amount);
      if (parsed !== null && parsed > 0) setAmount(parseAndFormat(parsed));
    },
    blurDate: () => setTouched(previous => ({ ...previous, paymentDate: true })),
    validateAll: () => {
      setTouched({ paymentAmount: true, paymentDate: true });
      if (evaluation.formError) return 'form';
      return firstInvalid(evaluation.errors);
    },
    applyServerOutcome: outcome => {
      if (outcome.ok || outcome.kind === 'closed') return null;
      if (outcome.kind === 'form') {
        setServerFormError(outcome.code === 'nothing_due' || outcome.code === 'partial_unavailable'
          ? revolvingPaymentErrorMessage(outcome.code)
          : outcome.message);
        return 'form';
      }
      const message = basis && outcome.code !== 'payment_date_out_of_range'
        ? fieldMessage(outcome.code, { ...basis, minPaymentDue: outcome.bounds.minPaymentDue ?? basis.minPaymentDue }, amount, date)
        : (outcome.code === 'payment_date_out_of_range' && basis && date
          ? revolvingPaymentDateRangeMessage(date, basis.statementDate, basis.nextStatementDate)
          : outcome.message);
      setServerErrors({ [outcome.field]: message });
      return outcome.field;
    }
  };
}

export interface RevolvingPaymentFieldsProps {
  idPrefix: string;
  mode: RevolvingPaymentMode;
  basis: RevolvingPaymentBasis;
  draft: RevolvingPaymentDraft;
  disabled?: boolean;
  amountRef?: RefObject<HTMLInputElement | null>;
  dateRef?: RefObject<HTMLInputElement | null>;
}

export default function RevolvingPaymentFields({ idPrefix, mode, basis, draft, disabled = false, amountRef, dateRef }: RevolvingPaymentFieldsProps) {
  const [methodOpen, setMethodOpen] = useState(false);
  const amountId = `${idPrefix}-amount`;
  const dateId = `${idPrefix}-date`;
  const amountHintId = `${amountId}-hint`;
  const amountErrorId = `${amountId}-error`;
  const dateHintId = `${dateId}-hint`;
  const dateErrorId = `${dateId}-error`;
  const methodId = `${idPrefix}-method`;
  const { preview } = draft;

  return (
    <div className="flex flex-col gap-space-3">
      <p className={`m-0 text-sm text-secondary ${NUMERIC}`}>
        {`ยอดเต็ม ${formatCurrency(basis.totalDue)} ฿ · ขั้นต่ำ ${formatCurrency(basis.minPaymentDue)} ฿`}
      </p>

      {mode === 'partial' ? (
        <div className="flex flex-col gap-space-1">
          <label htmlFor={amountId} className="text-sm font-medium text-primary">จำนวนเงินที่ชำระ (บาท)</label>
          <input
            ref={amountRef}
            id={amountId}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            className={`${FIELD} text-right ${NUMERIC}`}
            value={draft.amount}
            disabled={disabled}
            onChange={event => draft.setAmount(event.target.value)}
            onBlur={draft.blurAmount}
            aria-invalid={draft.errors.paymentAmount ? 'true' : undefined}
            aria-describedby={draft.errors.paymentAmount ? `${amountHintId} ${amountErrorId}` : amountHintId}
          />
          <span id={amountHintId} className={`text-xs text-tertiary ${NUMERIC}`}>
            {`ชำระได้ตั้งแต่ ${formatCurrency(Math.max(basis.minPaymentDue, 0.01))} ฿ ถึงน้อยกว่า ${formatCurrency(basis.totalDue)} ฿`}
          </span>
          {draft.errors.paymentAmount && <span id={amountErrorId} className="text-xs text-neg">{draft.errors.paymentAmount}</span>}
        </div>
      ) : (
        <p className={`m-0 text-sm font-semibold text-primary ${NUMERIC}`}>{`ยอดชำระขั้นต่ำ ${formatCurrency(basis.minPaymentDue)} ฿`}</p>
      )}

      <div className="flex flex-col gap-space-1">
        <label htmlFor={dateId} className="text-sm font-medium text-primary">วันที่ชำระ</label>
        <input
          ref={dateRef}
          id={dateId}
          type="date"
          className={FIELD}
          value={draft.date}
          min={basis.dateMin ?? undefined}
          max={basis.dateMax ?? undefined}
          disabled={disabled}
          onChange={event => draft.setDate(event.target.value)}
          onBlur={draft.blurDate}
          aria-invalid={draft.errors.paymentDate ? 'true' : undefined}
          aria-describedby={draft.errors.paymentDate ? `${dateHintId} ${dateErrorId}` : dateHintId}
        />
        <span id={dateHintId} className="text-xs text-tertiary">
          {basis.dateMin && basis.dateMax
            ? `เลือกได้ ${formatIsoDateTH(basis.dateMin)} – ${formatIsoDateTH(basis.dateMax)}`
            : ''}
        </span>
        {draft.errors.paymentDate && <span id={dateErrorId} className="text-xs text-neg">{draft.errors.paymentDate}</span>}
      </div>

      <section className="flex min-h-28 flex-col gap-space-1 rounded-sm border border-border-subtle bg-surface-2 px-space-3 py-space-2" aria-live="polite">
        <h3 className="m-0 text-sm font-semibold text-primary">ผลหลังชำระ</h3>
        {preview ? (
          <>
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-space-3 gap-y-space-1 text-sm">
              <dt className="text-secondary">ดอกเบี้ยรอบนี้ (คิดรายวัน)</dt>
              <dd className={`m-0 text-right text-primary ${NUMERIC}`} data-testid={`${idPrefix}-preview-interest`}>{`${formatCurrency(preview.interest)} ฿`}</dd>
              <dt className="text-secondary">คงเหลือหลังชำระ</dt>
              <dd className={`m-0 text-right text-primary ${NUMERIC}`} data-testid={`${idPrefix}-preview-remaining`}>{`${formatCurrency(preview.remaining)} ฿`}</dd>
              <dt className="text-secondary">ยกไปรอบบิลถัดไป</dt>
              <dd className={`m-0 text-right font-semibold text-primary ${NUMERIC}`} data-testid={`${idPrefix}-preview-closing`}>{`${formatCurrency(preview.closingBalance)} ฿`}</dd>
            </dl>
            <button
              type="button"
              className={`mt-space-1 flex min-h-11 items-center gap-space-1 self-start text-xs font-medium text-secondary ${FOCUS_RING}`}
              aria-expanded={methodOpen}
              aria-controls={methodId}
              onClick={() => setMethodOpen(value => !value)}
            >
              วิธีคำนวณ
            </button>
            {methodOpen && (
              <p id={methodId} className="m-0 text-xs text-tertiary">
                {`รายการซื้อ: นับจากวันที่ซื้อถึงวันที่ชำระ · ยอดยกมา: ${preview.days.carried} วัน · คงเหลือ: ${preview.days.remainder} วัน`}
                {basis.nextStatementDate ? ` (ถึง ${formatIsoDateTH(basis.nextStatementDate)})` : ''}
              </p>
            )}
          </>
        ) : (
          <p className="m-0 text-sm text-tertiary">กรอกจำนวนเงินและวันที่เพื่อดูดอกเบี้ย</p>
        )}
        <p className="m-0 text-xs text-tertiary">{`ดอกเบี้ย ${basis.annualRate}% ต่อปี คิดรายวัน (365 วัน) · เป็นการประมาณ ระบบคำนวณใหม่เมื่อบันทึก`}</p>
      </section>
    </div>
  );
}
