/**
 * คอมโพเนนต์: ExpenseCalendar
 * ปฏิทินรวมค่าใช้จ่ายทุกประเภท (plain / cci_ / ccr_) + วันสรุปยอดบัตร — presentational ล้วน
 *
 * เหตุการณ์ 2 แบบ แยกด้วย "รูปทรง" ไม่ใช่แค่สี:
 *   ● ครบกำหนดชำระ (จุดทึบ) · ○ วันสรุปยอด (วงแหวน)
 * วันที่มาจาก resolveDueDayForMonth() ตัวเดียวกับแถวใน ExpenseTable และข้อความ LINE
 * ทั้งสามที่จึงไม่มีทางไม่ตรงกันเรื่อง EOM (BR-CC-003 / BR-003)
 *
 * grid/keyboard nav/day-detail ถูก "ย้าย" มาจากปฏิทินบัตรเครดิตเดิมของ /credit-cards (ไม่ได้เขียนใหม่)
 * ไฟล์นี้ไม่ fetch ข้อมูลเอง — เดือน/เหตุการณ์/ตัวจัดการ toggle ทั้งหมดมาจาก props
 * (ExpenseCalendarModal.js เป็นเจ้าของ monthKey + การดึงข้อมูล — ADR-012)
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
  getCurrentMonthKey,
  getDaysInMonthKey,
  diffDaysFromToday,
  formatIsoDateTH,
  describeDueDistance,
  getPlanInstallmentTotal,
  PLAN_STATUS
} from '../../shared/utils/creditCardUtils';
import { formatMonthKeyTH } from '../../shared/utils/dateUtils';
import { formatCurrency } from '../../shared/utils/frontend/numberUtils';
import { buildMonthEvents } from '../../shared/utils/frontend/expenseEvents';
import { revolvingCardHref } from '../../shared/utils/frontend/upcomingLinks';
import Link from 'next/link';
import { Icons } from './Icons';

type CalendarData = ReturnType<typeof buildMonthEvents>;
type CalendarEvent = CalendarData['unscheduledEvents'][number];
type CalendarCard = NonNullable<Parameters<typeof buildMonthEvents>[0]['cards']>[number];
type CalendarAction = (event: CalendarEvent) => void | Promise<void>;
type WindowState = CalendarData['windowState'];

interface ExpenseCalendarProps {
  monthKey: string;
  onNavigateMonth: (delta: number) => void;
  eventsByDay: CalendarData['eventsByDay'];
  unscheduledEvents?: CalendarData['unscheduledEvents'];
  cards?: CalendarCard[];
  monthTotals?: CalendarData['monthTotals'];
  windowState?: WindowState;
  pendingKeys?: string[];
  onToggleInstallment?: CalendarAction;
  onRevolvingFull?: CalendarAction;
  onRevolvingCancel?: CalendarAction;
  /** false = ไม่แสดงรายการของวันที่เลือก (หน้าภาพรวมมี UpcomingPayments แสดงรายการเดียวกันอยู่แล้ว) */
  showDayDetail?: boolean;
}

interface CalendarPlan extends NonNullable<CalendarEvent['plan']> {
  itemName?: string;
  months?: number;
  status?: string;
}

const WEEKDAY_LABELS = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
const MAX_INLINE_CHIPS = 2;

// Graphite class constants (ไฟล์นี้ถือของตัวเอง — รูปแบบเดียวกับ UpcomingPayments.tsx)
const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const MOTION = 'transition-colors duration-fast ease-graphite motion-reduce:transition-none';
const NAV_BUTTON = `inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-sm border border-border-interactive bg-transparent p-0 text-secondary hover:bg-surface-2 ${MOTION} ${FOCUS_RING}`;
// ring-tertiary = เส้นขอบกลาง ๆ 1px กันสีบัตรเข้มกลืนพื้น (D-7)
const CHIP = 'h-3 w-3 shrink-0 rounded-xs ring-1 ring-tertiary';
const EVENT_CARD = 'flex flex-col gap-space-2 rounded-md border border-border-default border-l-4 bg-surface-2 p-space-4';
const PILL_BASE = `w-full min-h-11 rounded-sm border px-space-3 py-space-2 text-center text-sm font-semibold tabular-nums disabled:cursor-not-allowed ${MOTION} ${FOCUS_RING}`;
// สองสตริงแยกกัน ไม่ต่อท้ายกัน: utility สีที่ชนกันตัดสินด้วยลำดับ stylesheet ไม่ใช่ลำดับในสตริง
const PAID_PILL = `${PILL_BASE} border-border-interactive bg-surface-2 text-secondary`;
const PAID_PILL_ON = `${PILL_BASE} border-pos/60 bg-pos/10 text-pos`;
const BUSY = 'opacity-60';

// D3: ย้ายออกจาก ExpenseCalendar.module.css ที่ถูกลบแล้ว (ดู .pipeline/changes.md) — ใช้เฉพาะ viewport
// 768px เดิม (`max-md:`/`md:`) ไม่มี container query และไม่มี tier ใหม่ ทุกชื่อ CSS class เดิมกลายเป็น const ชื่อเดียวกัน
const CALENDAR_WRAP = 'bg-transparent p-0 max-md:p-space-1';
const CALENDAR_NAV = 'flex items-center justify-between gap-space-3 mb-space-4';
const CALENDAR_MONTH = 'text-[1.05rem] font-bold text-primary';
const CALENDAR_LAYOUT = 'grid grid-cols-1 items-start gap-space-5';
// สองคอลัมน์ที่ md เฉพาะเมื่อมีคอลัมน์รายละเอียดวัน (showDayDetail) — ปฏิทินฝังในแดชบอร์ดคงคอลัมน์เดียว
const CALENDAR_LAYOUT_TWO_COL = 'md:grid-cols-[minmax(240px,1fr)_minmax(0,320px)]';
// grid (role="grid") เป็นแค่ตัวเรียงแถว; แต่ละแถว (role="row") เป็น CSS grid 7 คอลัมน์ของตัวเอง
const CALENDAR_GRID = 'flex min-w-0 flex-col gap-1 max-md:gap-0.5';
const CALENDAR_ROW = 'grid grid-cols-7 min-w-0 gap-1 max-md:gap-0.5';
const CALENDAR_WEEKDAY = 'py-1.5 text-center text-xs text-tertiary';
const CALENDAR_CELL = 'flex min-h-[64px] min-w-0 flex-col items-start gap-1 rounded-sm border border-border-subtle bg-surface-2 p-1.5 text-left text-primary max-md:min-h-[52px] max-md:p-1';
const CALENDAR_CELL_TODAY = 'shadow-[inset_0_0_0_2px_var(--accent)]';
const CALENDAR_CELL_SELECTED = 'border-accent bg-accent-muted';
const CALENDAR_DAY_NUM = 'text-[0.82rem] font-semibold';
const CALENDAR_DAY_OVERDUE = 'text-neg';
const CALENDAR_DOTS = 'flex flex-wrap gap-[3px]';
const DOT_DUE = 'h-2.5 w-2.5 shrink-0 rounded-full box-border bg-[var(--dot-color,var(--accent))] shadow-[0_0_0_1px_var(--text-tertiary)]';
const DOT_STATEMENT = 'h-2.5 w-2.5 shrink-0 rounded-full box-border border-2 border-[var(--dot-color,var(--accent))] bg-transparent shadow-[0_0_0_1px_var(--text-tertiary),inset_0_0_0_1px_var(--text-tertiary)]';
const CALENDAR_CHIP_BASE = 'max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-[0.68rem] text-secondary';
// มีคอลัมน์รายละเอียดวัน: chip แสดงตั้งแต่ md (768px) · ปฏิทินฝังในแดชบอร์ด (ไม่มีคอลัมน์รายละเอียด) ซ่อน chip ทุกขนาดเหมือนเดิม
const CALENDAR_CHIP_WITH_DETAIL = `${CALENDAR_CHIP_BASE} max-md:hidden`;
const CALENDAR_CHIP_NO_DETAIL = `${CALENDAR_CHIP_BASE} hidden`;
const CALENDAR_LEGEND = 'mt-space-4 flex flex-wrap gap-x-space-4 gap-y-space-2 text-[0.78rem] text-secondary';
const LEGEND_ITEM = 'inline-flex items-center gap-1.5';
const DAY_DETAIL = 'flex flex-col gap-2.5 self-stretch overflow-y-auto';
const DAY_DETAIL_TITLE = 'm-0 text-[0.95rem] font-bold text-primary';
const CALENDAR_FOOTER = 'mt-space-5 flex flex-col gap-space-1 border-t border-border-default pt-space-4 text-sm text-secondary';
const CALENDAR_FOOTER_TOTAL = 'text-[1.05rem] font-bold text-primary';
const OUT_OF_WINDOW_NOTICE = 'mb-space-4 flex items-start gap-2.5 rounded-md border border-border-default bg-surface-2 px-[14px] py-space-3';
const REVOLVING_EVENT_ACTIONS = 'flex gap-space-2 max-md:flex-col';
const UNSCHEDULED_TRAY = 'mt-1.5 flex flex-col gap-space-2';
const UNSCHEDULED_TOGGLE = 'min-h-11 self-start border-0 bg-transparent py-2 text-[0.82rem] font-semibold text-secondary hover:text-primary';

function eventCardClass(color: string | undefined): string {
  return color ? EVENT_CARD : `${EVENT_CARD} border-l-border-default`;
}

function pillClass(on: boolean, busy: boolean): string {
  return `${on ? PAID_PILL_ON : PAID_PILL} ${busy ? BUSY : ''}`;
}

/** unpaid ก่อน paid แล้วค่อยเรียง revolving → installment → plain (สิ่งที่ต้องทำก่อนอยู่บนสุดเสมอ) */
const SOURCE_ORDER: Record<CalendarEvent['source'], number> = { revolving: 0, installment: 1, plain: 2, statement: 3 };

function compareEvents(a: CalendarEvent, b: CalendarEvent): number {
  const aPaid = a.type === 'expense' ? (a.paid ? 1 : 0) : 0;
  const bPaid = b.type === 'expense' ? (b.paid ? 1 : 0) : 0;
  if (aPaid !== bPaid) return aPaid - bPaid;
  return (SOURCE_ORDER[a.source] ?? 9) - (SOURCE_ORDER[b.source] ?? 9);
}

const OUT_OF_WINDOW_COPY: Record<'pruned' | 'future', { title: string; detail: string }> = {
  pruned: {
    title: 'เดือนนี้เกินช่วงข้อมูล 15 เดือนที่ระบบเก็บไว้',
    detail: 'แสดงเฉพาะรายการบัตรเครดิตและวันสรุปยอด'
  },
  future: {
    title: 'ยังไม่มีข้อมูลรายจ่ายของเดือนนี้',
    detail: 'รายการผ่อนและยอดหมุนเวียนแสดงล่วงหน้าให้แล้ว'
  }
};

export default function ExpenseCalendar({
  monthKey,
  onNavigateMonth,
  eventsByDay,
  unscheduledEvents = [],
  cards = [],
  monthTotals = { total: 0, paid: 0, remaining: 0 },
  windowState = 'in-window',
  pendingKeys = [],
  onToggleInstallment,
  onRevolvingFull,
  onRevolvingCancel,
  showDayDetail = true
}: ExpenseCalendarProps) {
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [unscheduledOpen, setUnscheduledOpen] = useState(false);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusDay = useRef<number | null>(null);

  const daysInMonth = getDaysInMonthKey(monthKey);
  const [yearStr, monthStr] = monthKey.split('-');
  const firstWeekday = new Date(Number(yearStr), Number(monthStr) - 1, 1).getDay();
  const todayKey = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }, []);
  // roving tabindex: มีช่องที่ tabIndex=0 เสมอเพียงช่องเดียว — ถ้าไม่มีวันที่เลือก (เดือนไม่มีเหตุการณ์)
  // ใช้วันนี้ (เมื่อเป็นเดือนปัจจุบัน) ไม่เช่นนั้นวันที่ 1 เพื่อให้ผู้ใช้คีย์บอร์ดเข้ากริดได้
  const tabStopDay = selectedDay
    ?? (todayKey.startsWith(`${monthKey}-`) ? Number(todayKey.slice(-2)) : 1);

  // เปิดมาให้เลือกวันที่มีเหตุการณ์ถัดไปโดยอัตโนมัติ (ย้ายมาจากปฏิทินบัตรเครดิตเดิม)
  useEffect(() => {
    const daysWithEvents = Array.from(eventsByDay.keys()).sort((a, b) => a - b);
    if (!daysWithEvents.length) {
      setSelectedDay(null);
      return;
    }
    const today = new Date();
    const isCurrentMonth = monthKey === getCurrentMonthKey();
    const upcoming = isCurrentMonth
      ? daysWithEvents.find(day => day >= today.getDate())
      : daysWithEvents[0];
    setSelectedDay(upcoming || daysWithEvents[0]);
  }, [eventsByDay, monthKey]);

  useEffect(() => {
    if (!pendingFocusDay.current || !gridRef.current) return;
    const target = gridRef.current.querySelector<HTMLElement>(`[data-day="${pendingFocusDay.current}"]`);
    target?.focus();
    pendingFocusDay.current = null;
  }, [selectedDay, monthKey]);

  // ย้ายมาจากปฏิทินบัตรเครดิตเดิม — เปลี่ยน setMonthKey ในไฟล์เดิมเป็น onNavigateMonth(delta)
  // เพราะ monthKey ย้ายไปอยู่ที่ ExpenseCalendarModal.js แล้ว (ADR-012 §2)
  const moveSelection = (delta: number) => {
    const base = selectedDay ?? tabStopDay;
    const next = base + delta;
    if (next < 1) {
      onNavigateMonth(-1);
      return;
    }
    if (next > daysInMonth) {
      onNavigateMonth(1);
      return;
    }
    pendingFocusDay.current = next;
    setSelectedDay(next);
  };

  // ย้ายมาจากปฏิทินบัตรเครดิตเดิม (คงพฤติกรรม roving-tabindex เดิมทุกประการ)
  const handleGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case 'ArrowLeft': event.preventDefault(); moveSelection(-1); break;
      case 'ArrowRight': event.preventDefault(); moveSelection(1); break;
      case 'ArrowUp': event.preventDefault(); moveSelection(-7); break;
      case 'ArrowDown': event.preventDefault(); moveSelection(7); break;
      case 'PageUp': event.preventDefault(); onNavigateMonth(-1); break;
      case 'PageDown': event.preventDefault(); onNavigateMonth(1); break;
      default: break;
    }
  };

  // ไม่ render ช่องว่างต้นเดือน: วันที่ 1 วางด้วย gridColumnStart + aria-colindex ทุกช่อง
  const rows: number[][] = [];
  const firstRowLength = Math.min(7 - firstWeekday, daysInMonth);
  rows.push(Array.from({ length: firstRowLength }, (_, index) => index + 1));
  for (let day = firstRowLength + 1; day <= daysInMonth; day += 7) {
    rows.push(Array.from({ length: Math.min(7, daysInMonth - day + 1) }, (_, index) => day + index));
  }

  const selectedEvents: CalendarEvent[] = selectedDay
    ? [...(eventsByDay.get(selectedDay) || [])].sort(compareEvents)
    : [];
  const selectedIsoDate = selectedDay
    ? `${monthKey}-${String(selectedDay).padStart(2, '0')}`
    : null;

  // ขยายจากต้นฉบับให้ครอบคลุมแหล่งที่มา plain/revolving ด้วย ไม่ใช่แค่ due ของแผนผ่อน
  const buildCellLabel = (day: number): string => {
    const events = eventsByDay.get(day) || [];
    const isoDate = `${monthKey}-${String(day).padStart(2, '0')}`;
    if (!events.length) return formatIsoDateTH(isoDate);
    const parts = events.map(event => (event.type === 'statement'
      ? `วันสรุปยอด ${event.card?.name || ''}`
      : `ครบกำหนด ${event.name} ${formatCurrency(event.amount ?? 0)} บาท`));
    return `${formatIsoDateTH(isoDate)}, ${parts.join(', ')}`;
  };

  const outOfWindowCopy = windowState === 'in-window' ? null : OUT_OF_WINDOW_COPY[windowState];

  return (
    <div className={CALENDAR_WRAP}>
      <div className={CALENDAR_NAV}>
        <button
          type="button"
          className={NAV_BUTTON}
          onClick={() => onNavigateMonth(-1)}
          aria-label="เดือนก่อนหน้า"
        >
          <Icons.ChevronLeft size={18} />
        </button>
        <span className={CALENDAR_MONTH}>{formatMonthKeyTH(monthKey)}</span>
        <button
          type="button"
          className={NAV_BUTTON}
          onClick={() => onNavigateMonth(1)}
          aria-label="เดือนถัดไป"
        >
          <Icons.ChevronRight size={18} />
        </button>
      </div>

      {outOfWindowCopy && (
        <div className={OUT_OF_WINDOW_NOTICE} role="status">
          <span aria-hidden="true"><Icons.AlertTriangle size={16} color="var(--info)" /></span>
          <div>
            <p className="m-0 font-semibold text-primary">{outOfWindowCopy.title}</p>
            <p className="m-0 text-[0.8rem] leading-[1.5] text-secondary">{outOfWindowCopy.detail}</p>
          </div>
        </div>
      )}

      <div className={showDayDetail ? `${CALENDAR_LAYOUT} ${CALENDAR_LAYOUT_TWO_COL}` : CALENDAR_LAYOUT} data-testid="calendar-layout">
        <div>
          <div
            className={CALENDAR_GRID}
            role="grid"
            aria-label={`ปฏิทินค่าใช้จ่าย ${formatMonthKeyTH(monthKey)}`}
            aria-colcount={7}
            aria-rowcount={rows.length + 1}
            ref={gridRef}
            onKeyDown={handleGridKeyDown}
          >
            <div className={CALENDAR_ROW} role="row" aria-rowindex={1}>
              {WEEKDAY_LABELS.map((label, labelIndex) => (
                <div key={label} className={CALENDAR_WEEKDAY} role="columnheader" aria-colindex={labelIndex + 1}>{label}</div>
              ))}
            </div>
            {rows.map((week, weekIndex) => (
              <div key={week[0]} className={CALENDAR_ROW} role="row" aria-rowindex={weekIndex + 2}>
                {week.map(day => {
              const colIndex = (weekIndex === 0 ? firstWeekday : (day - week[0])) + 1;
              const isoDate = `${monthKey}-${String(day).padStart(2, '0')}`;
              const events = eventsByDay.get(day) || [];
              const dueEvents = events.filter(event => event.type === 'expense');
              const hasOverdueUnpaid = dueEvents.some(event => {
                if (event.paid) return false;
                const diff = diffDaysFromToday(isoDate);
                return diff !== null && diff < 0;
              });
              const isToday = isoDate === todayKey;
              const isSelected = day === selectedDay;
              return (
                <button
                  key={isoDate}
                  type="button"
                  role="gridcell"
                  data-day={day}
                  tabIndex={day === tabStopDay ? 0 : -1}
                  aria-colindex={colIndex}
                  style={weekIndex === 0 && day === 1 ? { gridColumnStart: colIndex } : undefined}
                  aria-current={isSelected ? 'date' : undefined}
                  aria-label={buildCellLabel(day)}
                  className={`${CALENDAR_CELL} ${isToday ? CALENDAR_CELL_TODAY : ''} ${isSelected ? CALENDAR_CELL_SELECTED : ''} ${FOCUS_RING}`}
                  onClick={() => setSelectedDay(day)}
                >
                  <span className={`${CALENDAR_DAY_NUM} ${hasOverdueUnpaid ? CALENDAR_DAY_OVERDUE : ''}`}>
                    {hasOverdueUnpaid ? <><Icons.AlertTriangle size={14} /> {day}</> : day}
                  </span>
                  <span className={CALENDAR_DOTS}>
                    {events.map(event => (
                      <span
                        key={event.key}
                        className={event.type === 'expense' ? DOT_DUE : DOT_STATEMENT}
                        style={{ '--dot-color': String(event.card?.color || 'var(--accent)') } as CSSProperties}
                      />
                    ))}
                  </span>
                  {dueEvents.slice(0, MAX_INLINE_CHIPS).map(event => (
                    <span key={`chip-${event.key}`} className={showDayDetail ? CALENDAR_CHIP_WITH_DETAIL : CALENDAR_CHIP_NO_DETAIL}>
                      {`${event.name} · ${formatCurrency(event.amount ?? 0)}`}
                    </span>
                  ))}
                  {dueEvents.length > MAX_INLINE_CHIPS && (
                    <span className={showDayDetail ? CALENDAR_CHIP_WITH_DETAIL : CALENDAR_CHIP_NO_DETAIL}>{`+${dueEvents.length - MAX_INLINE_CHIPS}`}</span>
                  )}
                </button>
              );
                })}
              </div>
            ))}
          </div>

          <div className={CALENDAR_LEGEND}>
            <span className={LEGEND_ITEM}>
              <span className={DOT_DUE} style={{ '--dot-color': 'var(--accent)' } as CSSProperties} /> ครบกำหนดชำระ
            </span>
            <span className={LEGEND_ITEM}>
              <span className={DOT_STATEMENT} style={{ '--dot-color': 'var(--accent)' } as CSSProperties} /> วันสรุปยอด
            </span>
            {cards.map(card => (
              <span key={card.id} className={LEGEND_ITEM}>
                <span className={CHIP} style={{ backgroundColor: String(card.color || 'var(--accent)') }} aria-hidden="true" /> {card.name}
              </span>
            ))}
          </div>

          <div className={CALENDAR_FOOTER}>
            <div className={CALENDAR_FOOTER_TOTAL}>{`รวมเดือนนี้ ${formatCurrency(monthTotals.total)} บาท`}</div>
            <span>{`ชำระแล้ว ${formatCurrency(monthTotals.paid)} · คงเหลือ ${formatCurrency(monthTotals.remaining)}`}</span>
          </div>
        </div>

        {(showDayDetail || unscheduledEvents.length > 0) && (
        <div className={DAY_DETAIL} data-testid="day-detail">
          {showDayDetail && selectedIsoDate && (
            <h3 className={DAY_DETAIL_TITLE}>
              {formatIsoDateTH(selectedIsoDate)}
              {selectedEvents.length > 0 && <span className="text-[0.82rem] font-normal text-tertiary"> ({selectedEvents.length} รายการ)</span>}
            </h3>
          )}
          {!showDayDetail ? null : selectedEvents.length === 0 ? (
            <p className="m-0 mt-space-2 text-sm text-tertiary">
              {eventsByDay.size === 0 ? 'ไม่มีรายการครบกำหนดในเดือนนี้' : 'ไม่มีรายการในวันที่เลือก'}
            </p>
          ) : (
            selectedEvents.map(event => {
              if (!selectedIsoDate) return null;
              const busy = pendingKeys.includes(event.key);
              const eventCardColor = event.card?.color as string | undefined;
              const plan = event.plan as CalendarPlan | null | undefined;

              if (event.type === 'statement') {
                return (
                  <div key={event.key} className={eventCardClass(eventCardColor)} style={eventCardColor ? { borderLeftColor: eventCardColor } : undefined}>
                    <span className="inline-flex items-center gap-space-2 font-semibold text-primary">
                      <span className={CHIP} style={{ backgroundColor: eventCardColor || 'var(--accent)' }} aria-hidden="true" />
                      {event.card?.name}
                    </span>
                    <span className="text-sm text-secondary">วันสรุปยอด</span>
                  </div>
                );
              }

              const diffDays = diffDaysFromToday(selectedIsoDate);
              const wrapperClass = eventCardClass(eventCardColor);
              // ชำระแล้ว: ลดความเด่นด้วย text token ไม่ใช้ opacity (opacity ทำ contrast ต่ำกว่า AA) — ยังมี ✓ กำกับ (ADR-006)
              const strongText = event.paid ? 'text-secondary' : 'text-primary';
              const metaText = `text-sm ${event.paid ? 'text-tertiary' : 'text-secondary'}`;

              return (
                <div key={event.key} className={wrapperClass} style={eventCardColor ? { borderLeftColor: eventCardColor } : undefined}>
                  <div className="flex flex-wrap items-baseline justify-between gap-space-3">
                    <span className={`inline-flex items-center gap-space-2 font-semibold ${strongText}`}>
                      {event.paid && <Icons.Check size={16} />}
                      {event.card && (
                        <span className={CHIP} style={{ backgroundColor: eventCardColor || 'var(--accent)' }} aria-hidden="true" />
                      )}
                      {event.name}
                    </span>
                    <span className={`whitespace-nowrap text-lg font-bold tabular-nums ${strongText}`}>{`${formatCurrency(event.amount ?? 0)} บาท`}</span>
                  </div>
                  {event.account && (
                    <span className={metaText}>{event.account}</span>
                  )}
                  {event.source === 'installment' && event.plan && (
                    <span className={metaText}>
                      {`${plan?.itemName} · งวด ${event.installmentNo}/${plan ? getPlanInstallmentTotal(plan) : undefined}`}
                    </span>
                  )}
                  {!event.paid && <span className={metaText}>{describeDueDistance(diffDays)}</span>}

                  {event.source === 'installment' && (
                    <button
                      type="button"
                      className={pillClass(Boolean(event.paid), busy)}
                      disabled={busy || plan?.status === PLAN_STATUS.CANCELLED}
                      onClick={() => onToggleInstallment?.(event)}
                    >
                      {busy ? 'กำลังบันทึก...' : (event.paid ? <><Icons.Check size={16} /> ชำระแล้ว</> : 'ยังไม่ชำระ — แตะเพื่อยืนยัน')}
                    </button>
                  )}

                  {event.source === 'revolving' && !event.paid && (
                    <div className={REVOLVING_EVENT_ACTIONS}>
                      <button
                        type="button"
                        className={`${pillClass(false, busy)} flex-1`}
                        disabled={busy}
                        onClick={() => onRevolvingFull?.(event)}
                      >
                        {busy ? 'กำลังบันทึก...' : `จ่ายเต็มจำนวน ${formatCurrency(event.amount ?? 0)}`}
                      </button>
                      {/* OQ-PP-4: ขั้นต่ำ/บางส่วนต้องมีวันจ่าย จึงไม่มีปุ่มด่วนในปฏิทิน — ลิงก์ไปบันทึกที่หน้าบัตร */}
                      {(() => {
                        const cardHref = revolvingCardHref(event.card, event.cycleMonth);
                        return cardHref ? (
                          <Link href={cardHref} className={`${PAID_PILL} flex-1 inline-flex items-center justify-center no-underline hover:bg-surface-3`}>
                            ขั้นต่ำ / บางส่วน — บันทึกที่หน้าบัตร
                          </Link>
                        ) : null;
                      })()}
                    </div>
                  )}

                  {event.source === 'revolving' && event.paid && (
                    <button
                      type="button"
                      className={pillClass(true, busy)}
                      disabled={busy}
                      onClick={() => onRevolvingCancel?.(event)}
                    >
                      {busy ? 'กำลังบันทึก...' : 'ยกเลิกการชำระ'}
                    </button>
                  )}
                </div>
              );
            })
          )}

          {unscheduledEvents.length > 0 && (
            <div className={UNSCHEDULED_TRAY}>
              <button
                type="button"
                className={`${UNSCHEDULED_TOGGLE} ${FOCUS_RING}`}
                onClick={() => setUnscheduledOpen(open => !open)}
                aria-expanded={unscheduledOpen}
              >
                {unscheduledOpen ? <Icons.ChevronDown size={16} /> : <Icons.ChevronRight size={16} />}{` ไม่ระบุวันครบกำหนด (${unscheduledEvents.length})`}
              </button>
              {unscheduledOpen && unscheduledEvents.map(event => (
                <div key={event.key} className={eventCardClass(event.card?.color as string | undefined)} style={event.card?.color ? { borderLeftColor: event.card.color as string } : undefined}>
                  <div className="flex flex-wrap items-baseline justify-between gap-space-3">
                    <span className="inline-flex items-center gap-space-2 font-semibold text-primary">{event.name}</span>
                    <span className="whitespace-nowrap text-lg font-bold tabular-nums text-primary">{`${formatCurrency(event.amount ?? 0)} บาท`}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        )}
      </div>
    </div>
  );
}