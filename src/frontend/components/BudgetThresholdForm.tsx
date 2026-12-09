/**
 * คอมโพเนนต์: BudgetThresholdForm
 * ฟอร์มเกณฑ์สุขภาพงบประมาณ (`/settings`) — presentational: รับ `values`/`loading`/`loadFailed`/`saving`
 * จากหน้าแม่ (pages/settings.js), เก็บ draft/validation/dirty state ไว้ในตัวเอง แล้วเรียก
 * `onSave(thresholds)`/`onRetryLoad()` กลับไปให้หน้าแม่ทำ I/O จริง (pattern เดิม ไม่ได้คิดใหม่)
 *
 * ช่องตัวเลขเป็น type="text" เสมอ (ADR-006 Decision 2 — ห้าม type="number") + inputMode="decimal"
 * เพราะรับทศนิยม 1 ตำแหน่งได้จริง validate ตอน blur ไม่ใช่ทุกคีย์ (บทเรียนเดิมของโปรเจกต์ — พิมพ์แล้วโดน
 * normalize จะหลุดโฟกัส, CLAUDE.md §3.4)
 *
 * Graphite redesign (/settings pass) — Tailwind only, ไม่ import Settings.module.css อีกต่อไป
 * (task-size-settings-graphite.md §Effort Estimate Step 1). ของใหม่ 2 อย่างตาม UX_SPEC §9:
 *   1) AllocationBar — แถบ 100%-wide เดียว 4 ช่อง สีต่อหมวด + เปอร์เซ็นต์ต่อหมวด แทนบรรทัดข้อความเดิม
 *      สีต่อหมวดใช้ชุดเดียวกับ CashFlowRing's SEGMENT_DEFS (Dashboard/reports) เพื่อไม่ให้ "เงินออม" ของ
 *      หน้านี้ขัดกับที่อื่นในแอป — segment "เงินออม" ขึ้นลายทแยง (hatch) แทนพื้นทึบ เพราะเป็นค่าที่คำนวณให้
 *      ไม่ใช่ค่าที่กรอกเอง (UX_SPEC §9 "hatched pattern, or --surface-3")
 *   2) เงินออม (savings) เป็นค่า read-only/derived เสมอ = 100 − (บิลและรายจ่าย + ค่าใช้จ่ายรายวัน +
 *      บัตรเครดิต) (ADR-017 §2) — ไม่มี onChange/onBlur/independent validation ของตัวเองอีกต่อไป จึงไม่มี
 *      สถานะ error "ผลรวมไม่ถึง 100%" เพราะสถานะนั้นเกิดขึ้นไม่ได้โดยโครงสร้าง (ADR-017 §2 คำต่อคำ)
 *
 * ผลรวมของเพดาน 3 ข้อยังเกิน 100 ได้จากการพิมพ์ (ทำให้เงินออมที่ derive ติดลบ) — ADR-017 §3 เลือกวิธี
 * "block บันทึกด้วยเหตุผลบอกใน UI" มากกว่าการ silently clamp หรือ snap ค่าที่ผู้ใช้พิมพ์ จึงกัน submit
 * ตรงนี้ (ปุ่มบันทึก disabled + ข้อความ role="alert") ไม่ใช่ validation error ต่อช่องเดียวแบบเดิม
 *
 * Deep-link (#creditCard จาก Dashboard "แก้ไขเกณฑ์"): เลื่อนไปหาแถวนั้น, โฟกัส (ถ้าโฟกัสได้), highlight
 * ด้วย outline ring ค้างไว้ 2 วินาทีแล้วเอาออก (แทน keyframe blink เดิมที่อยู่ใน Settings.module.css ซึ่ง
 * ถูกลบไปพร้อม pass นี้ — Tailwind utility ล้วน ไม่เพิ่ม global CSS ใหม่)
 */

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  BUDGET_THRESHOLD_KEYS,
  DEFAULT_BUDGET_THRESHOLDS,
  BUDGET_ROW_DEFS,
  normaliseBudgetThresholds
} from '../../shared/utils/frontend/monthlySummary';
import LoadingSkeleton, { SkeletonBlock } from './LoadingSkeleton';

type BudgetThresholds = ReturnType<typeof normaliseBudgetThresholds>;
type BudgetThresholdKey = keyof BudgetThresholds;
type EditableThresholdKey = Exclude<BudgetThresholdKey, 'savings'>;
type Draft = Record<EditableThresholdKey, string>;
type Errors = Partial<Record<EditableThresholdKey, string | null>>;

interface BudgetThresholdFormProps {
  values: BudgetThresholds;
  loading: boolean;
  loadFailed: boolean;
  saving: boolean;
  onSave: (thresholds: BudgetThresholds) => boolean | Promise<boolean>;
  onRetryLoad: () => void | Promise<void>;
  onDirtyChange?: (isDirty: boolean) => void;
}

interface FieldPresentation {
  prefix: string;
  suffixText: string;
}

interface EditableFieldDef extends FieldPresentation {
  key: EditableThresholdKey;
  label: string;
}

interface AllocationSegment {
  key: BudgetThresholdKey;
  label: string;
  color: string;
  derived: boolean;
  displayPercent: number;
  widthPercent: number;
}

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const INPUT = `h-11 w-24 rounded-sm border border-border-interactive bg-surface-2 px-space-3 text-right text-base text-primary outline-none ${FOCUS_RING}`;
const PRIMARY_BUTTON = `inline-flex h-11 items-center justify-center rounded-sm bg-accent px-space-4 text-sm font-semibold text-on-accent disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS_RING}`;
const SECONDARY_BUTTON = `inline-flex h-11 items-center justify-center rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm font-semibold text-primary disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS_RING}`;
const HIGHLIGHT_RING = 'outline outline-2 outline-accent outline-offset-2';

// สี segment ต่อหมวด — ชุดเดียวกับ CashFlowRing.tsx's SEGMENT_DEFS (generalExpense=--neg,
// dailyExpense=--warn, creditCard=--info, savings=--pos) ไม่ใช่ "สีสถานะ" แบบ BudgetHealthPanel
// (ok/near/over) — ที่นี่คือสีประจำหมวด ไม่ใช่สีบอกว่ากำลังเกินเกณฑ์หรือไม่
const ALLOCATION_COLORS: Record<BudgetThresholdKey, string> = {
  generalExpense: 'var(--neg)',
  dailyExpense: 'var(--warn)',
  creditCard: 'var(--info)',
  savings: 'var(--pos)'
};

const FIELD_PRESENTATION: Record<BudgetThresholdKey, FieldPresentation> = {
  generalExpense: { prefix: 'ไม่เกิน', suffixText: '% ของรายรับ' },
  dailyExpense: { prefix: 'ไม่เกิน', suffixText: '% ของรายรับ' },
  creditCard: { prefix: 'ไม่เกิน', suffixText: '% ของรายรับ' },
  savings: { prefix: 'อย่างน้อย', suffixText: '% ของรายรับ · คำนวณอัตโนมัติ' }
};

// เกณฑ์ที่กรอกเองได้ 3 ข้อ — savings ไม่อยู่ในนี้อีกต่อไป เพราะเป็นค่าที่ derive มา ไม่ใช่ค่าที่แก้ไขได้ (ADR-017 §2)
const EDITABLE_FIELD_DEFS = BUDGET_ROW_DEFS
  .filter(({ id }) => id !== 'savings')
  .map(({ id, label }) => ({ key: id, label, ...FIELD_PRESENTATION[id] })) as EditableFieldDef[];

const SAVINGS_FIELD_DEF = (() => {
  const def = BUDGET_ROW_DEFS.find(({ id }) => id === 'savings')!;
  return { key: def.id, label: def.label, ...FIELD_PRESENTATION[def.id] };
})();

const VALIDATION_MESSAGE = 'กรอกตัวเลข 0–100 เท่านั้น';
const NUMERIC_ONE_DECIMAL_RE = /^\d+(\.\d)?$/;

/** ตัวเลข 0–100 ทศนิยมไม่เกิน 1 ตำแหน่งเท่านั้น — สะท้อน server-side validation ตัวเดียวกัน (M-6) */
function parseThresholdInput(rawValue: unknown): { valid: false } | { valid: true; numeric: number } {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed || !NUMERIC_ONE_DECIMAL_RE.test(trimmed)) return { valid: false };
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 100) return { valid: false };
  return { valid: true, numeric };
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function buildDraftFromValues(values: BudgetThresholds | null | undefined): Draft {
  const draft = {} as Draft;
  EDITABLE_FIELD_DEFS.forEach(({ key }) => {
    const source = values && typeof values === 'object' ? values[key] : undefined;
    draft[key] = String(source ?? DEFAULT_BUDGET_THRESHOLDS[key]);
  });
  return draft;
}

/**
 * AllocationBar — แถบ 100%-wide เดียว 4 segment ตาม UX_SPEC §9 คอมโพเนนต์ประกอบจาก primitive เดิม
 * (ไม่ใช่ C-primitive ที่ 12 — architecture-review-settings-graphite.md §Architecture findings)
 * segment "เงินออม" (derived: true) ใช้ลายทแยง (diagonal hatch) แทนพื้นทึบ ให้ดูต่างจาก 3 ช่องที่กรอก
 * เองได้ชัดเจนโดยไม่ต้องพึ่งสีอย่างเดียว (N2 — สีอย่างเดียวไม่พอสื่อความหมาย)
 *
 * D3 (gap-close, user-confirmed 2026-12-07): the hatch used to be `repeating-linear-gradient`
 * (AC-WR-15 bans every gradient function, functional or decorative). Replaced with an SVG `<pattern>`
 * that draws the same 135°-diagonal two-tone stripe, scaled per usage (10px tile in the bar,
 * 4px tile in the legend swatch) — pure geometry, no gradient function anywhere.
 */
function DiagonalHatchPattern({ id, color, tile }: { id: string; color: string; tile: number }) {
  const stripe = tile / 2;
  return (
    <pattern id={id} width={tile} height={tile} patternUnits="userSpaceOnUse" patternTransform="rotate(135)">
      <rect width={tile} height={tile} fill="var(--bg-sunken)" />
      <rect width={stripe} height={tile} fill={color} />
    </pattern>
  );
}

function AllocationBar({ segments, overCap }: { segments: AllocationSegment[]; overCap: boolean }) {
  const ariaSummary = segments.map((segment) => `${segment.label} ${segment.displayPercent}%`).join(', ');
  const derivedSegments = segments.filter((segment) => segment.derived);

  return (
    <div className="flex flex-col gap-space-3">
      {/* defs-only SVG — renders nothing visible itself, just registers the hatch patterns referenced
          below via fill="url(#...)" (one risk-free <svg> instead of N duplicated <defs>). */}
      {derivedSegments.length > 0 && (
        <svg width="0" height="0" className="absolute" aria-hidden="true">
          <defs>
            {derivedSegments.map((segment) => (
              <DiagonalHatchPattern key={`bar-${segment.key}`} id={`budget-hatch-bar-${segment.key}`} color={segment.color} tile={10} />
            ))}
            {derivedSegments.map((segment) => (
              <DiagonalHatchPattern key={`legend-${segment.key}`} id={`budget-hatch-legend-${segment.key}`} color={segment.color} tile={4} />
            ))}
          </defs>
        </svg>
      )}

      <div
        role="img"
        aria-label={`สัดส่วนงบประมาณ 100%: ${ariaSummary}`}
        className={`flex h-8 w-full overflow-hidden rounded-full border bg-surface-2 ${overCap ? 'border-neg' : 'border-border-default'}`}
      >
        {segments.map((segment) => (
          <div
            key={segment.key}
            className="relative h-full overflow-hidden transition-[width] duration-base first:rounded-l-full last:rounded-r-full"
            style={{ width: `${segment.widthPercent}%`, background: segment.derived ? undefined : segment.color }}
          >
            {segment.derived && (
              <svg width="100%" height="100%" preserveAspectRatio="none" className="absolute inset-0">
                <rect width="100%" height="100%" fill={`url(#budget-hatch-bar-${segment.key})`} />
              </svg>
            )}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-x-space-4 gap-y-space-2 sm:grid-cols-4" aria-hidden="true">
        {segments.map((segment) => (
          <div key={segment.key} className="flex min-w-0 items-center gap-space-2 text-xs text-secondary">
            {segment.derived ? (
              <svg width="12" height="12" className="h-3 w-3 shrink-0 rounded-full">
                <rect width="12" height="12" fill={`url(#budget-hatch-legend-${segment.key})`} />
              </svg>
            ) : (
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: segment.color }} />
            )}
            <span className="truncate">{segment.label}</span>
            <span className="ml-auto font-semibold text-primary tabular-nums">{`${segment.displayPercent}%`}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function BudgetThresholdForm({
  values,
  loading,
  loadFailed,
  saving,
  onSave,
  onRetryLoad,
  onDirtyChange
}: BudgetThresholdFormProps) {
  const [draft, setDraft] = useState<Draft>(() => buildDraftFromValues(values));
  const [errors, setErrors] = useState<Errors>({});
  const [isDirty, setIsDirty] = useState(false);
  const inputRefs = useRef<Record<string, HTMLElement | null>>({});
  const initializedRef = useRef(false);
  const [pulseKey, setPulseKey] = useState<BudgetThresholdKey | null>(null);

  // แจ้งหน้าแม่ทุกครั้งที่ isDirty เปลี่ยน เพื่อให้ Layout's onBeforeNavigate เตือนก่อนออกจากหน้าถ้ายัง
  // ไม่ได้บันทึก
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // เติม draft จากค่าที่โหลดมาจริงครั้งแรก (หรือหลังกด "ลองอีกครั้ง") — ไม่ทับ draft ที่ผู้ใช้กำลังพิมพ์อยู่
  useEffect(() => {
    if (loading) {
      initializedRef.current = false;
      return;
    }
    if (initializedRef.current) return;
    setDraft(buildDraftFromValues(values));
    setIsDirty(false);
    setErrors({});
    initializedRef.current = true;
  }, [loading, values]);

  // deep-link (จาก Dashboard "แก้ไขเกณฑ์") — เลื่อน/โฟกัส/ไฮไลต์ครั้งเดียวหลังฟอร์มพร้อมใช้งาน ครอบคลุมทั้ง
  // 3 input ที่แก้ไขได้และแถว "เงินออม" ที่เป็น read-only (ref ผูกไว้ทั้งคู่ด้านล่าง)
  useEffect(() => {
    if (loading || typeof window === 'undefined') return;
    const hashKey = window.location.hash.replace('#', '') as BudgetThresholdKey;
    if (!hashKey || !BUDGET_THRESHOLD_KEYS.includes(hashKey)) return;
    const target = inputRefs.current[hashKey];
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (typeof target.focus === 'function') target.focus({ preventScroll: true });
    setPulseKey(hashKey);
    const timer = setTimeout(() => setPulseKey(null), 2000);
    return () => clearTimeout(timer);
  }, [loading]);

  const handleChange = (key: EditableThresholdKey, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setIsDirty(true);
  };

  const handleBlur = (key: EditableThresholdKey) => {
    const result = parseThresholdInput(draft[key]);
    setErrors((prev) => ({ ...prev, [key]: result.valid ? null : VALIDATION_MESSAGE }));
  };

  const handleReset = () => {
    const nextDraft = {} as Draft;
    EDITABLE_FIELD_DEFS.forEach(({ key }) => { nextDraft[key] = String(DEFAULT_BUDGET_THRESHOLDS[key]); });
    setDraft(nextDraft);
    setErrors({});
    setIsDirty(true);
  };

  // เงินออม = 100 − ผลรวม 3 เพดาน คำนวณสดทุกครั้งที่ draft เปลี่ยน ไม่รอ blur/submit (ADR-017 §2
  // "a read-only, auto-updating figure") ค่าที่กรอกไม่ครบ/ไม่ผ่าน validation ถือเป็น 0 ชั่วคราวสำหรับ
  // การคำนวณสดนี้เท่านั้น (การ block บันทึกจริงยังใช้ parseThresholdInput ตอน submit อยู่ด้านล่าง)
  const { capValues, capSum, derivedSavings, overCap } = useMemo(() => {
    const readNumeric = (key: EditableThresholdKey) => {
      const numeric = Number(draft[key]);
      return Number.isFinite(numeric) ? numeric : 0;
    };
    const values4 = {} as Record<EditableThresholdKey, number>;
    EDITABLE_FIELD_DEFS.forEach(({ key }) => { values4[key] = readNumeric(key); });
    const sum = roundToOneDecimal(Object.values(values4).reduce((a, b) => a + b, 0));
    return { capValues: values4, capSum: sum, derivedSavings: roundToOneDecimal(100 - sum), overCap: sum > 100 };
  }, [draft]);

  const allocationSegments = useMemo((): AllocationSegment[] => {
    const savingsDisplay = Math.max(0, derivedSavings);
    // เมื่อ overCap แถบยังเต็ม 100% เสมอ (สัดส่วนตามเพดาน 3 ข้อ, เงินออมหดเหลือ 0) แทนที่จะล้นกรอบ
    const totalForScale = overCap ? capSum : (capSum + savingsDisplay);
    const scale = totalForScale > 0 ? 100 / totalForScale : 0;
    const capSegments = EDITABLE_FIELD_DEFS.map(({ key, label }) => ({
      key,
      label,
      color: ALLOCATION_COLORS[key],
      derived: false,
      displayPercent: roundToOneDecimal(capValues[key]),
      widthPercent: Math.max(0, capValues[key]) * scale
    }));
    const savingsSegment: AllocationSegment = {
      key: SAVINGS_FIELD_DEF.key,
      label: SAVINGS_FIELD_DEF.label,
      color: ALLOCATION_COLORS.savings,
      derived: true,
      displayPercent: derivedSavings,
      widthPercent: savingsDisplay * scale
    };
    return [...capSegments, savingsSegment];
  }, [capValues, capSum, derivedSavings, overCap]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (overCap) return; // ปุ่มบันทึก disabled อยู่แล้วเมื่อ overCap แต่กันไว้อีกชั้น (ADR-017 §3)

    const nextErrors: Errors = {};
    let firstInvalidKey: EditableThresholdKey | null = null;
    const thresholds = {} as Partial<BudgetThresholds>;

    EDITABLE_FIELD_DEFS.forEach(({ key }) => {
      const result = parseThresholdInput(draft[key]);
      if (!result.valid) {
        nextErrors[key] = VALIDATION_MESSAGE;
        if (!firstInvalidKey) firstInvalidKey = key;
      } else {
        thresholds[key] = result.numeric;
      }
    });

    setErrors(nextErrors);
    if (firstInvalidKey) {
      inputRefs.current[firstInvalidKey]?.focus();
      return;
    }

    // เงินออม = 100 − ผลรวม 3 เพดานที่ผ่าน validation แล้ว — ไม่มีค่าที่ผู้ใช้กรอกเองอีกต่อไป (ADR-017 §2)
    const completeThresholds = {
      ...thresholds,
      savings: roundToOneDecimal(100 - (thresholds.generalExpense! + thresholds.dailyExpense! + thresholds.creditCard!))
    } as BudgetThresholds;

    Promise.resolve(onSave(completeThresholds)).then((succeeded) => {
      if (succeeded !== false) setIsDirty(false);
    });
  };

  const disableSave = loadFailed || saving || overCap;

  // ระหว่างโหลด: เดิมฟอร์มโชว์ DEFAULT_BUDGET_THRESHOLDS ทั้ง AllocationBar, ช่องกรอกทั้ง 3 และเงินออม
  // ที่ derive มา — ผู้ใช้เห็น "ค่าเริ่มต้น" ราวกับเป็นค่าที่ตัวเองบันทึกไว้จนกว่า request จะกลับ
  // (อาการตรงตามที่ TD-M05 เขียนไว้ว่า "renders stale state while fetching") แทนที่ด้วยโครงร่างที่ไม่มี
  // ตัวเลขใด ๆ จนกว่าจะเป็นตัวเลขของผู้ใช้จริง
  // loadFailed กับ loading เป็นจริงพร้อมกันไม่ได้ (settings.js:47-56 ตั้ง loadFailed ใน catch แล้วปิด
  // loading ใน finally) แบนเนอร์ error จึงไม่ถูกบังโดย early return นี้
  if (loading) {
    return (
      <LoadingSkeleton label="กำลังโหลดเกณฑ์สุขภาพงบประมาณ..." className="flex flex-col gap-space-5">
        {/* AllocationBar (:100-138) */}
        <div className="flex flex-col gap-space-3">
          <SkeletonBlock className="h-8 w-full rounded-full" />
          <div className="grid grid-cols-2 gap-x-space-4 gap-y-space-2 sm:grid-cols-4">
            {[0, 1, 2, 3].map((index) => <SkeletonBlock key={index} className="h-[18px]" />)}
          </div>
        </div>

        <div className="flex flex-col gap-space-4">
          {/* 3 แถวที่กรอกเองได้ (:291-316) — คลาส wrapper ชุดเดียวกับของจริงเพื่อให้สลับ stack/grid ที่ sm เอง */}
          {[0, 1, 2].map((index) => (
            <div key={index} className="flex flex-col gap-space-1 p-space-1 sm:grid sm:grid-cols-[1fr_auto] sm:items-center sm:gap-space-4">
              <SkeletonBlock className="h-[22px] w-[200px]" />
              <div className="flex items-center gap-space-2 sm:justify-self-end">
                <SkeletonBlock className="h-11 w-24" />
                <SkeletonBlock className="h-[18px] w-[120px]" />
              </div>
              <SkeletonBlock className="h-[18px] w-[240px] sm:col-span-2" />
            </div>
          ))}

          {/* เงินออม — read-only, กรอบ dashed บน bg-surface-2 (:321-332) */}
          <div className="flex flex-col gap-space-1 rounded-sm border border-dashed border-border-default bg-surface-2 p-space-3">
            <div className="flex items-center justify-between gap-space-3">
              <SkeletonBlock on="surface-2" className="h-[22px] w-[140px]" />
              <SkeletonBlock on="surface-2" className="h-[27px] w-[72px]" />
            </div>
            <SkeletonBlock on="surface-2" className="h-[18px] w-[260px]" />
          </div>
        </div>

        {/* แถวปุ่ม (:341-348) */}
        <div className="flex items-center justify-between gap-space-3 border-t border-border-subtle pt-space-4 max-sm:flex-col-reverse max-sm:items-stretch">
          <SkeletonBlock className="h-11 w-full sm:w-[124px]" />
          <SkeletonBlock className="h-11 w-full sm:w-[96px]" />
        </div>
      </LoadingSkeleton>
    );
  }

  return (
    <form className="flex flex-col gap-space-5" onSubmit={handleSubmit} noValidate>
      {loadFailed && (
        <div className="flex flex-wrap items-center justify-between gap-space-3 rounded-sm border border-neg/35 bg-neg/10 p-space-3 text-sm text-primary" role="alert">
          <span>โหลดค่าที่บันทึกไว้ไม่สำเร็จ กำลังแสดงค่าเริ่มต้น</span>
          <button type="button" className={SECONDARY_BUTTON} onClick={onRetryLoad}>ลองอีกครั้ง</button>
        </div>
      )}

      <AllocationBar segments={allocationSegments} overCap={overCap} />

      <div className="flex flex-col gap-space-4">
        {EDITABLE_FIELD_DEFS.map(({ key, label, prefix, suffixText }) => {
          const fieldId = `budget-threshold-${key}`;
          const hintId = `${fieldId}-hint`;
          const errorId = `${fieldId}-error`;
          const hasError = Boolean(errors[key]);

          return (
            <div
              key={key}
              className={`flex flex-col gap-space-1 rounded-sm p-space-1 sm:grid sm:grid-cols-[1fr_auto] sm:items-center sm:gap-space-4 ${pulseKey === key ? HIGHLIGHT_RING : ''}`}
            >
              <label className="text-sm font-semibold text-primary" htmlFor={fieldId}>{`${label} ${prefix}`}</label>
              <div className="flex items-center gap-space-2 sm:justify-self-end">
                <input
                  id={fieldId}
                  ref={(element) => { inputRefs.current[key] = element; }}
                  type="text"
                  inputMode="decimal"
                  className={`${INPUT} ${hasError ? 'border-neg' : ''}`}
                  value={draft[key]}
                  disabled={loading}
                  onChange={(event) => handleChange(key, event.target.value)}
                  onBlur={() => handleBlur(key)}
                  aria-describedby={hasError ? `${hintId} ${errorId}` : hintId}
                  aria-invalid={hasError ? 'true' : undefined}
                />
                <span className="whitespace-nowrap text-xs text-secondary" aria-hidden="true">{suffixText}</span>
              </div>
              <span id={hintId} className="text-xs text-tertiary sm:col-span-2">{`${label} ${prefix} 0–100${suffixText}`}</span>
              {hasError && (
                <span id={errorId} className="text-xs font-semibold text-neg sm:col-span-2" role="alert">{errors[key]}</span>
              )}
            </div>
          );
        })}

        {/* เงินออม — read-only, คำนวณสดจาก 3 ข้อด้านบน ไม่ใช่ input ที่แก้ไขได้อีกต่อไป (ADR-017 §2) */}
        <div
          id={`budget-threshold-${SAVINGS_FIELD_DEF.key}`}
          ref={(element) => { inputRefs.current[SAVINGS_FIELD_DEF.key] = element; }}
          tabIndex={-1}
          className={`flex flex-col gap-space-1 rounded-sm border border-dashed border-border-default bg-surface-2 p-space-3 ${pulseKey === SAVINGS_FIELD_DEF.key ? HIGHLIGHT_RING : ''}`}
        >
          <div className="flex items-center justify-between gap-space-3">
            <span className="text-sm font-semibold text-primary">{`${SAVINGS_FIELD_DEF.label} ${SAVINGS_FIELD_DEF.prefix}`}</span>
            <span className={`text-lg font-bold tabular-nums ${overCap ? 'text-neg' : 'text-primary'}`}>{`${derivedSavings}%`}</span>
          </div>
          <span className="text-xs text-tertiary">{`คำนวณอัตโนมัติ: 100% − ผลรวมเพดาน 3 ข้อด้านบน (${capSum}%)`}</span>
        </div>
      </div>

      {overCap && (
        <p className="m-0 text-sm font-semibold text-neg" role="alert">
          {`ผลรวมเพดาน ${capSum}% เกิน 100% — เงินออมติดลบไม่ได้ กรุณาปรับเพดานให้ไม่เกิน 100% ก่อนบันทึก`}
        </p>
      )}

      <div className="flex items-center justify-between gap-space-3 border-t border-border-subtle pt-space-4 max-sm:flex-col-reverse max-sm:items-stretch">
        <button type="button" className={SECONDARY_BUTTON} onClick={handleReset} disabled={loading}>
          คืนค่าเริ่มต้น
        </button>
        <button type="submit" className={PRIMARY_BUTTON} disabled={!isDirty || disableSave}>
          {saving ? 'กำลังบันทึก...' : 'บันทึก'}
        </button>
      </div>
    </form>
  );
}