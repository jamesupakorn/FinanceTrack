/**
 * คอมโพเนนต์: LoanPaymentOverrideDialog — ตั้ง/เปลี่ยน/ล้างค่างวดที่กำหนดเอง (X) ของสินเชื่อ (BR-CC-044 / ADR-038)
 *
 * preview มาจาก server (GET loan-adjustments ?overridePayment / ?overrideClear) — ฟังก์ชันเดียวกับที่ POST ใช้บันทึก
 * client ส่งเฉพาะ X เท่านั้น ตาราง/ยอดรวมคำนวณใหม่ฝั่ง server ทั้งหมด (CLAUDE.md money rule)
 * งวดที่ค้างถูกคำนวณใหม่ตามระยะสัญญา (ถึง max(จำนวนแถว, months), OQ-B1 = option B)
 *
 * shell เดียวกับ LoanRateRevisionDialog: bottom sheet ต่ำกว่า 768px / กลางจอ max-w-md ตั้งแต่ 768px (`md:`), z-[120]
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { toAmount } from '../../shared/utils/creditCardUtils';
import { formatMonthKeyTH } from '../../shared/utils/dateUtils';
import { creditCardAPI } from '../../shared/utils/frontend/apiUtils';
import { formatCurrency, parseAndFormat } from '../../shared/utils/frontend/numberUtils';
import { getTabbableElements } from '../../shared/utils/frontend/focusTrap';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';
import { getLoanActionErrorMessage } from '../../shared/utils/frontend/loanActionErrors';
import { resolveLoanPaymentOverride } from '../../shared/utils/loanPaymentOverride';
import type { PlanLike } from '../../shared/utils/creditCardRevolving';
import { Icons } from './Icons';

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const CANCEL_BUTTON = `min-h-11 rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm font-medium text-primary disabled:opacity-60 ${FOCUS_RING}`;
const SECONDARY_BUTTON = `min-h-11 rounded-sm border border-border-interactive bg-surface-1 px-space-4 text-sm font-medium text-secondary disabled:opacity-60 ${FOCUS_RING}`;
const PRIMARY_BUTTON = `min-h-11 rounded-sm bg-accent px-space-5 text-sm font-semibold text-on-accent disabled:opacity-60 ${FOCUS_RING}`;
const FIELD = `min-h-11 w-full rounded-sm border border-border-interactive bg-surface-1 px-space-3 text-sm text-primary aria-[invalid=true]:border-neg disabled:opacity-60 ${FOCUS_RING}`;
const OVERLAY = 'fixed inset-0 z-[120] flex items-end justify-center overflow-y-auto bg-scrim p-0 md:items-center md:p-space-5';
const PANEL = 'flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-lg bg-surface-3 shadow-elev-3 md:max-h-[85vh] md:max-w-md md:rounded-lg';
const NUMERIC = 'font-[family-name:var(--font-numeric)] tabular-nums';

const TITLE_ID = 'loan-override-title';
const INPUT_ID = 'loan-override-amount';
const ERROR_ID = 'loan-override-error';
const PREVIEW_DEBOUNCE_MS = 500;
// งวดสุดท้ายใหญ่กว่าค่างวดใหม่เกินเกณฑ์นี้แสดงคำเตือน — เกณฑ์เดียวกับฟอร์มแผนผ่อน
const FINAL_ROW_WARNING_RATIO = 1.5;
const LOCAL_INVALID_TEXT = 'กรุณากรอกค่างวดมากกว่า 0';
const CLEAR_KEY = '__clear__';

export interface LoanPaymentOverrideRow {
  no: number;
  dueMonth: string;
  payment: number | string;
  paid?: boolean;
}

export interface LoanPaymentOverridePlan {
  id: string;
  months?: number | string;
  status?: string;
  schedule?: LoanPaymentOverrideRow[];
  monthlyPaymentOverride?: unknown;
  [key: string]: unknown;
}

export interface LoanPaymentOverrideSaved {
  plan: unknown;
  /** true = กลับไปใช้ค่างวดที่ระบบคำนวณ */
  cleared: boolean;
  /** X ที่บันทึก (null เมื่อ cleared) */
  payment: number | null;
}

interface LoanPaymentOverrideDialogProps {
  open: boolean;
  plan: LoanPaymentOverridePlan | null;
  cardName?: string;
  /** ประเภทบัตร — ใช้อนุมานค่างวดกำหนดเองของแผนเก่าให้ตรงกับ server */
  cardType?: unknown;
  onClose: () => void;
  /** เรียกหลัง server บันทึกสำเร็จ — plan คือผลจาก server (summarisePlan) ไม่ใช่ค่า preview */
  onSaved: (result: LoanPaymentOverrideSaved) => void;
}

interface OverridePreviewRow {
  no: number;
  dueMonth: string;
  payment: number;
}

function isPreview(value: unknown): value is { schedule: OverridePreviewRow[] } {
  const schedule = (value as { schedule?: unknown } | null)?.schedule;
  return Array.isArray(schedule) && schedule.every(row => {
    const r = row as Partial<OverridePreviewRow> | null;
    return !!r && Number.isInteger(r.no) && typeof r.dueMonth === 'string' && typeof r.payment === 'number';
  });
}

function parseAmount(raw: string): number | null {
  const amount = toAmount(raw);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

export default function LoanPaymentOverrideDialog({
  open,
  plan,
  cardName,
  cardType,
  onClose,
  onSaved
}: LoanPaymentOverrideDialogProps) {
  const [mode, setMode] = useState<'set' | 'clear'>('set');
  const [value, setValue] = useState('');
  const [preview, setPreview] = useState<{ key: string; schedule: OverridePreviewRow[] } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const savingRef = useRef(false);
  savingRef.current = saving;
  // stale-response guard (LoanFormSchedule M-1): the key of the latest requested preview
  const latestKeyRef = useRef('');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const currentOverride = useMemo(
    () => (plan ? resolveLoanPaymentOverride(plan as unknown as PlanLike, cardType)?.amount ?? null : null),
    [plan, cardType]
  );
  const schedule = useMemo(() => (Array.isArray(plan?.schedule) ? plan!.schedule : []), [plan]);
  const firstUnpaidIndex = schedule.findIndex(row => row?.paid !== true);
  const firstUnpaid = firstUnpaidIndex === -1 ? null : schedule[firstUnpaidIndex];
  const fromNo = firstUnpaidIndex + 1;
  const termMonths = Number(plan?.months) || 0;

  useEffect(() => {
    if (!open) return;
    setMode('set');
    setValue(currentOverride !== null ? parseAndFormat(currentOverride) : '');
    setPreview(null);
    setPreviewing(false);
    setError('');
    setSaving(false);
    latestKeyRef.current = '';
    // ตั้งค่าใหม่เมื่อเปิดหรือเปลี่ยนแผนเท่านั้น — refetch ระหว่างเปิดไม่ล้างค่าที่ผู้ใช้กรอก
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, plan?.id]);

  useEffect(() => {
    if (!open) return undefined;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = setTimeout(() => inputRef.current?.focus(), 40);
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
      clearTimeout(timer);
      document.removeEventListener('keydown', handleKeyDown);
      trigger?.focus();
    };
  }, [open]);

  const requestPreview = async (key: string, payment: string | null) => {
    if (!plan) return;
    latestKeyRef.current = key;
    setPreviewing(true);
    setError('');
    try {
      const result = await creditCardAPI.previewLoanPaymentOverride(plan.id, payment);
      if (latestKeyRef.current !== key) return;
      if (!isPreview(result?.preview)) throw Object.assign(new Error(''), { code: 'invalid_schedule' });
      setPreview({ key, schedule: result.preview.schedule });
    } catch (previewError) {
      if (latestKeyRef.current !== key) return;
      setPreview(null);
      setError(getLoanActionErrorMessage(previewError, 'override'));
    } finally {
      if (latestKeyRef.current === key) setPreviewing(false);
    }
  };

  const previewForValue = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      latestKeyRef.current = '';
      setPreview(null);
      setPreviewing(false);
      setError('');
      return;
    }
    if (parseAmount(trimmed) === null) {
      latestKeyRef.current = '';
      setPreview(null);
      setPreviewing(false);
      setError(LOCAL_INVALID_TEXT);
      return;
    }
    if (preview?.key === trimmed || (previewing && latestKeyRef.current === trimmed)) return;
    void requestPreview(trimmed, trimmed);
  };

  // preview ตอนพิมพ์หยุด (debounce) — blur เรียกทันที
  useEffect(() => {
    if (!open || mode !== 'set') return undefined;
    const timer = setTimeout(() => previewForValue(value), PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, value]);

  useBackToClose(open, onClose, { blocked: saving });

  if (!open || !plan) return null;

  const close = () => { if (!saving) onClose(); };
  const trimmed = value.trim();
  const activeKey = mode === 'clear' ? CLEAR_KEY : trimmed;
  const shownPreview = preview && preview.key === activeKey ? preview.schedule : null;
  const canConfirm = !saving && !previewing && shownPreview !== null && !error;

  const enterClear = () => {
    if (saving) return;
    setMode('clear');
    setPreview(null);
    void requestPreview(CLEAR_KEY, null);
  };

  const backToSet = () => {
    if (saving) return;
    setMode('set');
    setPreview(null);
    setError('');
    latestKeyRef.current = '';
    previewForValue(value);
  };

  const submit = async () => {
    if (!canConfirm || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const response = mode === 'clear'
        ? await creditCardAPI.clearLoanPaymentOverride(plan.id)
        : await creditCardAPI.setLoanPaymentOverride(plan.id, trimmed);
      savingRef.current = false;
      setSaving(false);
      const stored = (response?.plan as { monthlyPaymentOverride?: unknown } | undefined)?.monthlyPaymentOverride;
      onSaved({
        plan: response?.plan,
        cleared: mode === 'clear',
        payment: mode === 'clear' ? null : (typeof stored === 'number' ? stored : parseAmount(trimmed))
      });
    } catch (saveError) {
      setError(getLoanActionErrorMessage(saveError, 'override'));
      savingRef.current = false;
      setSaving(false);
    }
  };

  const newPayment = shownPreview && fromNo > 0 ? shownPreview[fromNo - 1]?.payment : undefined;
  const finalRow = shownPreview && shownPreview.length ? shownPreview[shownPreview.length - 1] : undefined;
  const remainingCount = shownPreview && fromNo > 0 ? shownPreview.length - fromNo + 1 : 0;
  const finalWarning = newPayment !== undefined && finalRow !== undefined && newPayment > 0
    && finalRow.payment > newPayment * FINAL_ROW_WARNING_RATIO;
  const closesEarly = mode === 'set' && shownPreview !== null && termMonths > 0 && shownPreview.length < termMonths;
  const remainingText = !shownPreview
    ? ''
    : mode === 'clear'
      ? `${remainingCount} งวด (ถึงงวดที่ ${shownPreview.length})`
      : `${remainingCount} งวด${closesEarly ? ` · ปิดเร็วขึ้น (จาก ${termMonths} งวด)` : ''}`;
  const inputInvalid = mode === 'set' && Boolean(error);

  return (
    <div
      className={OVERLAY}
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        className={PANEL}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        aria-busy={saving}
      >
        <div className="flex shrink-0 items-center justify-between gap-space-3 border-b border-border-subtle px-space-5 py-space-4">
          <h2 id={TITLE_ID} className="m-0 text-lg font-semibold text-primary">{`${currentOverride !== null ? 'เปลี่ยนค่างวด' : 'ตั้งค่างวดเอง'}${cardName ? ` · ${cardName}` : ''}`}</h2>
          <button
            type="button"
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-sm text-secondary hover:bg-surface-2 disabled:opacity-60 ${FOCUS_RING}`}
            onClick={close}
            disabled={saving}
            aria-label="ปิด"
          >
            <Icons.X size={18} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-space-4 overflow-y-auto px-space-5 py-space-4">
          {mode === 'set' ? (
            <div className="flex flex-col gap-space-2">
              <label htmlFor={INPUT_ID} className="text-sm font-medium text-primary">ค่างวดที่ต้องการ (บาท)</label>
              <input
                id={INPUT_ID}
                ref={inputRef}
                className={`${FIELD} ${NUMERIC}`}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={value}
                onChange={event => { setValue(event.target.value); setError(''); }}
                onBlur={event => {
                  const raw = event.target.value;
                  if (raw.trim() && parseAmount(raw) !== null) setValue(parseAndFormat(raw));
                  previewForValue(raw.trim() && parseAmount(raw) !== null ? parseAndFormat(raw) : raw);
                }}
                disabled={saving}
                aria-invalid={inputInvalid ? 'true' : undefined}
                aria-describedby={inputInvalid ? ERROR_ID : undefined}
              />
            </div>
          ) : (
            <p className="m-0 text-sm text-secondary">กลับไปใช้ค่างวดที่ระบบคำนวณสำหรับงวดที่ยังไม่ชำระ</p>
          )}

          <section className="flex min-h-32 flex-col gap-space-2 border-t border-border-subtle pt-space-3" aria-live="polite">
            <h3 className="m-0 text-sm font-semibold text-primary">ผลกระทบ (คำนวณใหม่เฉพาะงวดที่ยังไม่ชำระ)</h3>
            {shownPreview && firstUnpaid && newPayment !== undefined && finalRow ? (
              <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-space-4 gap-y-space-1 text-sm">
                <dt className="text-secondary">มีผลตั้งแต่งวด</dt>
                <dd className="m-0 text-primary">{`${fromNo} · ${formatMonthKeyTH(firstUnpaid.dueMonth)}`}</dd>
                <dt className="text-secondary">ค่างวดใหม่</dt>
                <dd className={`m-0 text-primary ${NUMERIC}`} data-testid="loan-override-preview-payment">{`${formatCurrency(newPayment)} ฿`}</dd>
                <dt className="text-secondary">งวดที่เหลือ</dt>
                <dd className="m-0 text-primary" data-testid="loan-override-preview-count">{remainingText}</dd>
                <dt className="text-secondary">งวดสุดท้าย</dt>
                <dd
                  className={`m-0 flex items-center gap-space-1 ${NUMERIC} ${finalWarning ? 'text-warn' : 'text-primary'}`}
                  data-testid="loan-override-preview-final"
                >
                  {finalWarning && <Icons.AlertTriangle size={14} />}
                  {`${formatMonthKeyTH(finalRow.dueMonth)} · ${formatCurrency(finalRow.payment)} ฿`}
                </dd>
              </dl>
            ) : (
              <p className="m-0 text-sm text-secondary">
                {previewing ? 'กำลังคำนวณ...' : 'กรอกค่างวดเพื่อดูตารางที่คำนวณใหม่'}
              </p>
            )}
            {termMonths > 0 && <p className="m-0 text-xs text-secondary">{`คำนวณใหม่ตามระยะสัญญา ${termMonths} งวด`}</p>}
            <p className="m-0 text-xs text-secondary">งวดที่ชำระแล้วไม่เปลี่ยนแปลง</p>
          </section>
        </div>

        <div className="flex shrink-0 flex-col gap-space-3 border-t border-border-subtle px-space-5 py-space-4">
          {error && (
            <p id={ERROR_ID} role="alert" className="m-0 text-sm text-neg">{error}</p>
          )}
          <div className="flex flex-col-reverse items-stretch gap-space-3 md:flex-row md:items-center md:justify-end">
            {mode === 'set' && currentOverride !== null && (
              <button type="button" className={`${SECONDARY_BUTTON} md:mr-auto`} onClick={enterClear} disabled={saving}>
                ใช้ค่างวดที่ระบบคำนวณ
              </button>
            )}
            <button type="button" className={CANCEL_BUTTON} onClick={mode === 'clear' ? backToSet : close} disabled={saving}>
              ยกเลิก
            </button>
            <button type="button" className={PRIMARY_BUTTON} onClick={submit} disabled={!canConfirm}>
              {saving ? 'กำลังบันทึก...' : mode === 'clear' ? 'ยืนยันใช้ค่างวดที่ระบบคำนวณ' : 'บันทึกค่างวด'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
