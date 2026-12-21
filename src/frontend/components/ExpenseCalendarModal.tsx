/**
 * คอมโพเนนต์: ExpenseCalendarModal
 * เชลล์ของปฏิทินรวมค่าใช้จ่าย — backdrop, focus trap, Esc-to-close, คืน focus ให้ปุ่มที่เปิด
 * เป็นเจ้าของ monthKey + การดึงข้อมูล + การ derive เหตุการณ์ + ตัวจัดการ toggle ทั้งหมด
 * (ExpenseCalendar.tsx เป็นแค่ presentational — ADR-012)
 *
 * แหล่งข้อมูลเหตุการณ์ "ครบกำหนดชำระ" มาจาก monthly_expense เท่านั้น (expenseAPI.getAll())
 * ซึ่งรวมแถว cci_/ccr_ ไว้แล้วตั้งแต่ Feature 1 — ห้าม derive due-event จาก plans/cycles ตรง ๆ
 * เพราะจะนับซ้ำ (BR-CC-019 / AC-65) cards/plans ใช้แค่ตกแต่ง (ชื่อ/สี/งวด n/N) และเป็น action target
 *
 * focus trap / Esc / focus-restore ใช้ getTabbableElements() จาก shared/utils/frontend/focusTrap.ts
 * 1) การคืน focus ให้ปุ่มที่เปิด แยกไปอยู่ใน effect ที่ผูกกับ [open] อย่างเดียว
 * 2) รายการ focusable ต้องกรองเหลือเฉพาะตัวที่ Tab ไปถึงได้จริง (getTabbableElements)
 *
 * ไม่มีปุ่ม "จ่ายขั้นต่ำ" ด่วนอีกต่อไป (OQ-PP-4): ขั้นต่ำ/บางส่วนต้องมีวันจ่ายเพื่อคิดดอกเบี้ยรายวัน
 * ExpenseCalendar จึงแสดงลิงก์ไปบันทึกที่หน้าบัตรแทน — กล่องยืนยันขั้นต่ำเดิม (RevolvingConfirmDialog) ถูกลบ
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import ExpenseCalendar from './ExpenseCalendar';
import { Icons } from './Icons';
import { expenseAPI, creditCardAPI } from '../../shared/utils/frontend/apiUtils';
import { showToast } from '../../shared/utils/frontend/toast';
import { buildMonthEvents } from '../../shared/utils/frontend/expenseEvents';
import { getTabbableElements } from '../../shared/utils/frontend/focusTrap';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';
import {
  addMonths,
  getCurrentMonthKey,
  PLAN_STATUS
} from '../../shared/utils/creditCardUtils';
// Graphite class constants (ไฟล์นี้ถือของตัวเอง — รูปแบบเดียวกับ DashboardCalendarSection.tsx)
const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const MOTION = 'transition-colors duration-fast ease-graphite motion-reduce:transition-none';
// z-[110] อยู่เหนือ bottom nav (z-[100]) ตาม overlay ladder ของแอป (D-8) และไม่มีเบลอพื้นหลัง
const BACKDROP_BASE = 'fixed inset-0 flex items-stretch justify-center overflow-y-auto bg-scrim p-0 md:items-center md:p-space-5';
const CAL_BACKDROP = `${BACKDROP_BASE} z-[110]`;
const PANEL_BASE = 'flex w-full flex-col border border-border-default shadow-elev-3 h-dvh max-h-dvh rounded-none md:h-auto md:max-h-[calc(100dvh-40px)] md:rounded-lg';
const CAL_PANEL = `${PANEL_BASE} bg-surface-1 md:max-w-[960px]`;
const MODAL_HEADER = 'flex shrink-0 items-center justify-between gap-space-3 border-b border-border-default px-space-5 py-space-4';
const MODAL_TITLE = 'm-0 inline-flex items-center gap-space-2 text-lg font-semibold text-primary';
const MODAL_BODY = 'flex min-h-0 flex-1 flex-col gap-space-4 overflow-y-auto p-space-3 pb-[calc(var(--space-3)+env(safe-area-inset-bottom,0px))] md:p-space-4';
const CLOSE_BUTTON = `inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-sm border border-border-interactive bg-transparent p-0 text-secondary hover:bg-surface-2 ${MOTION} ${FOCUS_RING}`;
const RETRY_BUTTON = `min-h-11 rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm font-semibold text-primary ${MOTION} ${FOCUS_RING}`;

type CalendarData = ReturnType<typeof buildMonthEvents>;
type CalendarEvent = CalendarData['unscheduledEvents'][number];
type CalendarCard = NonNullable<Parameters<typeof buildMonthEvents>[0]['cards']>[number];
type CalendarPlan = NonNullable<Parameters<typeof buildMonthEvents>[0]['plans']>[number];

interface ExpenseCalendarModalProps {
  open: boolean;
  onClose?: (result: { changed: boolean }) => void;
  /** ปุ่มที่ผู้ใช้กดเปิดปฏิทิน (Layout เป็นผู้จด) — ใช้คืน focus แทนการเดาจาก document.activeElement */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** ตัวสำรองเมื่อปุ่มที่เปิดมองไม่เห็นแล้ว (เช่น resize ข้าม lg ระหว่างเปิด) — ลองตามลำดับ */
  fallbackFocusRefs?: Array<RefObject<HTMLElement | null>>;
}

/** อยู่ใน DOM และไม่ถูกซ่อนด้วย display:none / visibility:hidden / hidden attr ของตัวเองหรือบรรพบุรุษ */
function isFocusableVisible(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected || typeof window === 'undefined') return false;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.hidden) return false;
    const style = window.getComputedStyle(node);
    if (style.display === 'none') return false;
    if (node === el && style.visibility === 'hidden') return false;
  }
  return true;
}

export default function ExpenseCalendarModal({ open, onClose, returnFocusRef, fallbackFocusRefs }: ExpenseCalendarModalProps) {
  const [monthKey, setMonthKey] = useState(() => getCurrentMonthKey());
  const [monthsMap, setMonthsMap] = useState<Record<string, unknown>>({});
  const [cards, setCards] = useState<CalendarCard[]>([]);
  const [plans, setPlans] = useState<CalendarPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingKeys, setPendingKeys] = useState<string[]>([]);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const changedRef = useRef(false);

  const loadData = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const [expenseRes, cardsRes, plansRes] = await Promise.all([
        expenseAPI.getAll(),
        creditCardAPI.getCards(),
        creditCardAPI.getPlans()
      ]);
      setMonthsMap(expenseRes?.months && typeof expenseRes.months === 'object' ? expenseRes.months : {});
      setCards(Array.isArray(cardsRes?.cards) ? cardsRes.cards : []);
      setPlans(Array.isArray(plansRes?.plans) ? plansRes.plans : []);
    } catch (loadError) {
      console.error('Error loading calendar data:', loadError);
      setError('โหลดข้อมูลปฏิทินไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleClose = useCallback(() => {
    const changed = changedRef.current;
    changedRef.current = false;
    onClose?.({ changed });
  }, [onClose]);

  // เปิดโมดัล: จำปุ่มที่เปิด, กลับไปเดือนปัจจุบันเสมอ (J11), โหลดข้อมูลใหม่ 1 ครั้งต่อการเปิด
  useEffect(() => {
    if (!open) return undefined;
    // ลำดับ: ปุ่มที่ Layout จดไว้ → document.activeElement ถ้าไม่ใช่ body → null (ตัวสำรองตัดสินตอนปิด)
    const recorded = returnFocusRef?.current ?? null;
    const active = typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null;
    triggerRef.current = recorded && recorded.isConnected
      ? recorded
      : (active && active !== document.body ? active : null);
    setMonthKey(getCurrentMonthKey());
    changedRef.current = false;
    loadData();
    const timer = setTimeout(() => closeButtonRef.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open, loadData]);

  // ล็อก scroll ของหน้าเบื้องหลังขณะโมดัลเปิดอยู่ — ตัวการ์ดปฏิทินเองยัง scroll ได้
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = original; };
  }, [open]);

  // คืน focus ให้ปุ่มที่เปิดโมดัล — ผูกกับอายุของโมดัลเท่านั้น จึงวิ่งตอน "ปิดจริง" ครั้งเดียว
  // (ห้ามรวมไว้ใน cleanup ของ effect ด้านล่าง: dep ของมันเปลี่ยนระหว่างโมดัลยังเปิดอยู่)
  useEffect(() => {
    if (!open) return undefined;
    return () => {
      const trigger = triggerRef.current;
      if (isFocusableVisible(trigger)) { trigger.focus?.(); return; }
      const fallback = (fallbackFocusRefs || []).map(ref => ref.current).find(isFocusableVisible);
      fallback?.focus?.();
    };
    // อ่าน ref ตอนปิดเท่านั้น — dep ต้องเป็น [open] อย่างเดียว (ดูคอมเมนต์ด้านบน)
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Escape ปิด · Tab วนอยู่ในโมดัล (คัดลอกจาก CreditCardForm.js:78-106) — cleanup ถอด listener เท่านั้น
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        handleClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const trapRoot = dialogRef.current;
      if (!trapRoot) return;
      const focusable = getTabbableElements(trapRoot);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!trapRoot.contains(document.activeElement)) {
        // focus อยู่นอกโมดัล — ดึงกลับเข้ามาแทนที่จะปล่อยหลุด
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, handleClose]);

  const cardById = useMemo(() => new Map(cards.map(card => [card.id, card])), [cards]);
  const planById = useMemo(() => new Map(plans.map(plan => [plan.id, plan])), [plans]);

  // ---------------------------------------------------------------- event derivation (ADR-012)
  // สกัดออกไปเป็น buildMonthEvents() ที่ expenseEvents.ts แล้ว (P2 · dashboard) — ตรรกะเดิมทุกประการ
  // ย้ายแบบคำต่อคำ ตรวจแล้วว่า deep-equal กับ memo เดิมบน fixture คงที่ (AC-DB-10) เพื่อให้
  // DashboardCalendarSection.tsx เรียกใช้ตัวเดียวกันนี้ได้โดยไม่ derive เหตุการณ์ซ้ำ (BR-DASH-012)
  const calendarData = useMemo(
    () => buildMonthEvents({ monthKey, monthsMap, cards, plans }),
    [monthKey, monthsMap, cards, cardById, planById]
  );

  // ------------------------------------------------------------------- toggle handlers
  const setBusy = (key: string, busy: boolean) => {
    setPendingKeys(keys => (busy ? [...keys, key] : keys.filter(item => item !== key)));
  };

  const handleToggleInstallment = async (event: CalendarEvent): Promise<void> => {
    if (!event.plan || event.installmentNo == null || pendingKeys.includes(event.key)) return;
    const nextPaid = !event.paid;
    setBusy(event.key, true);
    try {
      const response = await creditCardAPI.setInstallmentPaid(event.plan.id, event.installmentNo, nextPaid);
      changedRef.current = true;
      notifyWriteSaved(
        response?.plan?.status === PLAN_STATUS.COMPLETED ? 'ผ่อนครบแล้ว 🎉' : 'อัปเดตสถานะงวดแล้ว',
        await refreshExpenseRows()
      );
    } catch (error) {
      const message = (error as { message?: string } | null)?.message;
      showToast(message || 'อัปเดตสถานะงวดไม่สำเร็จ', 'error');
    } finally {
      setBusy(event.key, false);
    }
  };

  // เขียนสำเร็จแล้วค่อยโหลดแถวใหม่ — การโหลดใหม่ล้มเหลวต้องไม่ถูกรายงานว่า "บันทึกไม่สำเร็จ" (F6)
  // คืน false แทนการ throw เพื่อให้ผู้เรียกแยกผลของการเขียนออกจากผลของการโหลดใหม่ได้
  async function refreshExpenseRows(): Promise<boolean> {
    try {
      const response = await expenseAPI.getAll();
      setMonthsMap(response?.months && typeof response.months === 'object' ? response.months : {});
      return true;
    } catch (refreshError) {
      console.error('Error refreshing calendar rows after a successful write:', refreshError);
      return false;
    }
  }

  // การเขียนสำเร็จเสมอได้ข้อความสำเร็จ · โหลดใหม่ไม่ได้ = แจ้งแบบ info (ไม่ใช่ error) ให้เปิดปฏิทินใหม่
  function notifyWriteSaved(successMessage: string, refreshed: boolean): void {
    if (refreshed) showToast(successMessage);
    else showToast(`${successMessage} (โหลดข้อมูลล่าสุดไม่สำเร็จ — ปิดแล้วเปิดปฏิทินใหม่เพื่ออัปเดต)`, 'info');
  }

  const handleRevolvingFull = async (event: CalendarEvent): Promise<void> => {
    if (!event.card) return;
    setBusy(event.key, true);
    try {
      await creditCardAPI.setRevolvingAction(event.card.id, event.cycleMonth ?? monthKey, 'full');
      changedRef.current = true;
      notifyWriteSaved('บันทึกการชำระแล้ว', await refreshExpenseRows());
    } catch (error) {
      const message = (error as { message?: string } | null)?.message;
      showToast(message || 'บันทึกไม่สำเร็จ', 'error');
    } finally {
      setBusy(event.key, false);
    }
  };

  const handleRevolvingCancel = async (event: CalendarEvent): Promise<void> => {
    if (!event.card) return;
    setBusy(event.key, true);
    try {
      await creditCardAPI.setRevolvingAction(event.card.id, event.cycleMonth ?? monthKey, null);
      changedRef.current = true;
      notifyWriteSaved('ยกเลิกการชำระแล้ว', await refreshExpenseRows());
    } catch (error) {
      const message = (error as { message?: string } | null)?.message;
      showToast(message || 'ยกเลิกการชำระไม่สำเร็จ', 'error');
    } finally {
      setBusy(event.key, false);
    }
  };

  const handleNavigateMonth = (delta: number) => setMonthKey(prev => addMonths(prev, delta));

  // Back on the main calendar dialog = Escape = backdrop = ✕ = handleClose (R-SBC-8).
  // Called above the early `return null` below (hooks rule).
  useBackToClose(open, handleClose);

  if (!open) return null;

  return (
    <div className={CAL_BACKDROP} role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) handleClose();
    }}>
      <div
        ref={dialogRef}
        className={CAL_PANEL}
        role="dialog"
        aria-modal="true"
        aria-label="ปฏิทินค่าใช้จ่าย"
      >
        <div className={MODAL_HEADER}>
          <h2 className={MODAL_TITLE}>
            <Icons.Calendar size={18} /> ปฏิทินค่าใช้จ่าย
          </h2>
          <button ref={closeButtonRef} type="button" className={CLOSE_BUTTON} onClick={handleClose} aria-label="ปิด">
            <Icons.X size={18} />
          </button>
        </div>

        <div className={MODAL_BODY}>
          {loading && (
            <div role="status" aria-busy="true">
              <span className="sr-only">กำลังโหลดปฏิทิน...</span>
              <p className="m-0 text-sm text-tertiary">กำลังโหลดปฏิทิน...</p>
              <div className="mt-space-2 grid grid-cols-7 gap-1">
                {Array.from({ length: 42 }).map((_, index) => (
                  // eslint-disable-next-line react/no-array-index-key
                  <div key={index} className="h-16 animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none" />
                ))}
              </div>
            </div>
          )}

          {!loading && error && (
            <div className="flex flex-wrap items-center justify-between gap-space-3 rounded-md border border-neg/35 bg-neg/10 p-space-4 text-neg" role="alert">
              <span>{error}</span>
              <button type="button" className={RETRY_BUTTON} onClick={loadData}>ลองอีกครั้ง</button>
            </div>
          )}

          {!loading && !error && (
            <ExpenseCalendar
              monthKey={monthKey}
              onNavigateMonth={handleNavigateMonth}
              eventsByDay={calendarData.eventsByDay}
              unscheduledEvents={calendarData.unscheduledEvents}
              cards={cards}
              monthTotals={calendarData.monthTotals}
              windowState={calendarData.windowState}
              pendingKeys={pendingKeys}
              onToggleInstallment={handleToggleInstallment}
              onRevolvingFull={handleRevolvingFull}
              onRevolvingCancel={handleRevolvingCancel}
            />
          )}
        </div>
      </div>

    </div>
  );
}