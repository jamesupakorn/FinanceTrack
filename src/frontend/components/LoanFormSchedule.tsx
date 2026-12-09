import { useEffect, useRef, useState } from 'react';
import { creditCardAPI } from '../../shared/utils/frontend/apiUtils';
import { formatCurrency } from '../../shared/utils/frontend/numberUtils';
import { formatMonthKeyTH } from '../../shared/utils/dateUtils';
import { getLoanActionErrorMessage } from '../../shared/utils/frontend/loanActionErrors';
import { Icons } from './Icons';
import { PLAN_STATUS } from '../../shared/utils/creditCardUtils';

interface LoanScheduleRow {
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
  schedule: LoanScheduleRow[];
  nextUnpaid?: { no: number } | null;
}

interface LoanPreview {
  totalInterest: number | string;
  totalPayable: number | string;
  schedule: LoanScheduleRow[];
}

interface LoanFormScheduleProps {
  plan: LoanFormPlan;
  onEdited: (plan: unknown) => void | Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onEditorOpenChange?: (open: boolean) => void;
}

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const BUTTON = `min-h-11 shrink-0 rounded-full border border-border-interactive bg-surface-2 px-space-3 text-sm font-medium text-primary hover:bg-surface-1 disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`;
const INPUT = `min-h-11 w-full rounded-sm border border-border-interactive bg-surface-2 px-space-3 text-base text-primary outline-none focus:border-accent aria-[invalid=true]:border-neg ${FOCUS_RING}`;
const CANCEL_BUTTON = `min-h-11 rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm font-medium text-primary disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`;
const PRIMARY_BUTTON = `min-h-11 rounded-sm bg-accent px-space-4 text-sm font-semibold text-on-accent disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`;

function isLoanPreview(value: unknown): value is LoanPreview {
  if (!value || typeof value !== 'object') return false;
  const preview = value as Partial<LoanPreview>;
  return typeof preview.totalInterest === 'number'
    && typeof preview.totalPayable === 'number'
    && Array.isArray(preview.schedule);
}

export default function LoanFormSchedule({
  plan,
  onEdited,
  onBusyChange,
  onEditorOpenChange
}: LoanFormScheduleProps) {
  const [editingNo, setEditingNo] = useState<number | null>(null);
  const [value, setValue] = useState('');
  const [preview, setPreview] = useState<LoanPreview | null>(null);
  const [previewValue, setPreviewValue] = useState('');
  const [error, setError] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previewingRef = useRef(false);
  const triggerRefs = useRef(new Map<number, HTMLButtonElement>());
  const restoreFocusNoRef = useRef<number | null>(null);
  // Tracks the latest editingNo/value so an in-flight preview can tell, after it resolves, whether the
  // editor it was requested for is still open on the same value (M-1 stale-preview guard).
  const editingNoRef = useRef<number | null>(null);
  const valueRef = useRef('');
  // `busy` gates preview/save actions themselves (prevents overlapping requests). It must NOT be used to
  // disable close/cancel/other-row controls — the spec (E-LFS-7, AC-LFS-15) blocks closing only while a
  // *save* is in flight, not while a blur-triggered preview runs (M-1).
  const busy = previewing || saving;
  const cancelled = plan.status === PLAN_STATUS.CANCELLED;
  const schedule = Array.isArray(plan.schedule) ? plan.schedule : [];
  const paidCount = schedule.filter(row => row.paid === true).length;
  const nextUnpaidNo = plan.nextUnpaid?.no ?? schedule.find(row => row.paid !== true)?.no;

  editingNoRef.current = editingNo;
  valueRef.current = value;

  useEffect(() => {
    // Only a real save should block the sheet's ✕ / footer ยกเลิก (via onBusyChange → scheduleBusy).
    onBusyChange?.(saving);
  }, [saving, onBusyChange]);

  useEffect(() => {
    onEditorOpenChange?.(editingNo !== null);
  }, [editingNo, onEditorOpenChange]);

  useEffect(() => {
    if (saving || restoreFocusNoRef.current === null) return;
    const rowNo = restoreFocusNoRef.current;
    restoreFocusNoRef.current = null;
    setTimeout(() => triggerRefs.current.get(rowNo)?.focus(), 0);
  }, [saving]);

  useEffect(() => {
    if (editingNo === null) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [editingNo]);

  const closeEditor = (restoreFocus: boolean) => {
    const rowNo = editingNo;
    setEditingNo(null);
    setValue('');
    setPreview(null);
    setPreviewValue('');
    setError('');
    if (restoreFocus && rowNo !== null) {
      setTimeout(() => triggerRefs.current.get(rowNo)?.focus(), 0);
    }
  };

  const openEditor = (row: LoanScheduleRow) => {
    // Opening another row's editor is only blocked by an actual save, not by a preview in flight (M-1).
    if (saving || row.paid || cancelled) return;
    setEditingNo(row.no);
    setValue(String(row.payment));
    setPreview(null);
    setPreviewValue('');
    setError('');
  };

  const runPreview = async () => {
    if (editingNo === null || !value.trim() || busy || previewingRef.current) return;
    if (preview && previewValue === value) return;
    const requestedNo = editingNo;
    const requestedValue = value;
    previewingRef.current = true;
    setPreview(null);
    setPreviewValue('');
    setError('');
    setPreviewing(true);
    try {
      const result = await creditCardAPI.previewLoanInstallment(plan.id, requestedNo, requestedValue);
      // Stale-response guard (M-1): discard if the editor closed, switched rows, or the input value
      // changed while this request was in flight.
      if (editingNoRef.current !== requestedNo || valueRef.current !== requestedValue) return;
      if (!isLoanPreview(result?.preview)) throw new Error('invalid_schedule');
      setPreview(result.preview);
      setPreviewValue(requestedValue);
    } catch (previewError) {
      if (editingNoRef.current !== requestedNo || valueRef.current !== requestedValue) return;
      setError(getLoanActionErrorMessage(previewError, 'future_edit'));
    } finally {
      previewingRef.current = false;
      setPreviewing(false);
    }
  };

  const saveEdit = async () => {
    if (editingNo === null || !preview || previewValue !== value || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await creditCardAPI.editLoanInstallment(plan.id, editingNo, value);
      await onEdited(result?.plan);
      restoreFocusNoRef.current = editingNo;
      closeEditor(false);
    } catch (saveError) {
      setError(getLoanActionErrorMessage(saveError, 'future_edit'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="flex flex-col gap-space-3" aria-labelledby={`loan-schedule-heading-${plan.id}`}>
      <h3 id={`loan-schedule-heading-${plan.id}`} className="m-0 text-base font-semibold text-primary">
        {`ตารางผ่อน · ${schedule.length} งวด · ชำระแล้ว ${paidCount} งวด`}
      </h3>
      <p className="m-0 text-xs leading-relaxed text-tertiary">
        {cancelled
          ? 'ตารางผ่อนนี้ถูกยกเลิกแล้ว จึงแก้ค่างวดไม่ได้'
          : 'แก้ค่างวดได้เฉพาะงวดที่ยังไม่ชำระ ระบบคงเดือนสิ้นสุดเดิม และบันทึกทันทีแยกจากปุ่มบันทึกสินเชื่อ'}
      </p>

      <div className="flex flex-col gap-space-2">
        {schedule.map(row => {
          const rowHeadingId = `loan-edit-row-${plan.id}-${row.no}`;
          const editorId = `loan-edit-${row.no}`;
          const isEditing = editingNo === row.no;
          const isNext = row.no === nextUnpaidNo;
          return (
            <article
              key={row.no}
              className={`flex flex-col gap-space-2 rounded-sm border border-border-subtle bg-surface-1 p-space-3 ${row.paid ? 'opacity-65' : ''} ${isNext ? 'border-l-2 border-l-accent' : ''}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-space-2">
                <h4 id={rowHeadingId} className="m-0 min-w-0 flex-1 text-sm font-semibold text-primary">
                  {`งวด ${row.no} · ${formatMonthKeyTH(row.dueMonth)}`}
                </h4>
                {/* Chip sits on the title line, per the UX §2 mockup. The trigger is its own row below
                    (see the next div) so normal widths keep chip-then-trigger reading order; only the
                    narrow 360px tier needs wrapping, and flex-wrap on this line alone handles that without
                    `order-*` tricks affecting every width (m-2 fix). */}
                {row.paid
                  ? <span className="min-h-11 shrink-0 rounded-full bg-surface-2 px-space-3 py-space-3 text-xs text-secondary">ชำระแล้ว</span>
                  : isNext
                    ? <span className="min-h-11 shrink-0 rounded-full bg-surface-2 px-space-3 py-space-3 text-xs text-secondary">งวดถัดไป</span>
                    : null}
              </div>
              {!row.paid && !cancelled && (
                <div className="flex justify-end">
                  <button
                    ref={element => {
                      if (element) triggerRefs.current.set(row.no, element);
                      else triggerRefs.current.delete(row.no);
                    }}
                    type="button"
                    className={BUTTON}
                    aria-label={`แก้ค่างวด งวด ${row.no}`}
                    aria-expanded={isEditing}
                    aria-controls={editorId}
                    disabled={saving}
                    onClick={() => (isEditing ? closeEditor(false) : openEditor(row))}
                  >
                    {isEditing ? <>แก้ค่างวด <Icons.ChevronUp size={14} /></> : 'แก้ค่างวด'}
                  </button>
                </div>
              )}
              <div className="flex flex-wrap gap-x-space-3 gap-y-space-1 text-sm text-secondary">
                <span className="font-[family-name:var(--font-numeric)] tabular-nums">{formatCurrency(row.payment)}</span>
                <span className="font-[family-name:var(--font-numeric)] tabular-nums">{`ต้น ${formatCurrency(row.principal)} · ดบ ${formatCurrency(row.interest)}`}</span>
              </div>

              {isEditing && (
                <div
                  id={editorId}
                  role="group"
                  aria-labelledby={rowHeadingId}
                  className="flex flex-col gap-space-3 rounded-sm border border-border-subtle bg-surface-2 p-space-3"
                >
                  <div className="flex flex-col gap-space-1">
                    <label className="text-sm font-medium text-secondary" htmlFor={`${editorId}-payment`}>ค่างวดใหม่ (บาท)</label>
                    <input
                      ref={inputRef}
                      id={`${editorId}-payment`}
                      type="text"
                      inputMode="decimal"
                      className={INPUT}
                      value={value}
                      onChange={event => {
                        setValue(event.target.value);
                        setPreview(null);
                        setPreviewValue('');
                        setError('');
                      }}
                      onBlur={() => { void runPreview(); }}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void runPreview();
                        }
                      }}
                      aria-invalid={Boolean(error)}
                      aria-describedby={`${editorId}-helper${error ? ` ${editorId}-error` : ''}`}
                      disabled={busy}
                    />
                    <span id={`${editorId}-helper`} className="text-xs leading-relaxed text-tertiary">
                      ระบบคำนวณยอดงวดที่เลือกและหางตารางใหม่ โดยคงเดือนสิ้นสุดเดิม
                    </span>
                  </div>

                  <button type="button" className={CANCEL_BUTTON} onClick={() => { void runPreview(); }} disabled={busy || !value.trim()}>
                    {previewing ? 'กำลังคำนวณ...' : 'ดูตัวอย่าง'}
                  </button>

                  {/* m-3 fix: the aria-live region itself is always mounted, even when empty, so a screen
                      reader has already registered it by the time the preview content is inserted — a
                      live region created together with its first content is not reliably announced. */}
                  <div aria-live="polite">
                    {preview && previewValue === value && (
                      <div className="flex flex-col gap-space-1 rounded-sm border border-border-subtle bg-surface-1 p-space-3 text-sm text-secondary">
                        <strong className="text-primary">ตัวอย่างหลังแก้ค่างวด</strong>
                        <span className="font-[family-name:var(--font-numeric)] tabular-nums">{`ดอกเบี้ยรวม ${formatCurrency(preview.totalInterest)} บาท`}</span>
                        <span className="font-[family-name:var(--font-numeric)] tabular-nums">{`ยอดชำระรวม ${formatCurrency(preview.totalPayable)} บาท`}</span>
                        {preview.schedule.length > 0 && (
                          <span className="font-[family-name:var(--font-numeric)] tabular-nums">{`งวดสุดท้าย ${formatMonthKeyTH(preview.schedule[preview.schedule.length - 1].dueMonth)} · ${formatCurrency(preview.schedule[preview.schedule.length - 1].payment)} บาท`}</span>
                        )}
                      </div>
                    )}
                  </div>

                  {error && <p id={`${editorId}-error`} className="m-0 text-sm text-neg" role="alert">{error}</p>}

                  <div className="flex flex-col-reverse gap-space-2 sm:flex-row sm:justify-end">
                    <button type="button" className={CANCEL_BUTTON} onClick={() => closeEditor(true)} disabled={saving}>ยกเลิก</button>
                    <button
                      type="button"
                      className={PRIMARY_BUTTON}
                      onClick={() => { void saveEdit(); }}
                      disabled={busy || !preview || previewValue !== value}
                    >
                      {saving ? 'กำลังบันทึก...' : 'บันทึกค่างวดใหม่'}
                    </button>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
