/**
 * คอมโพเนนต์: UnsavedChangesDialog
 * กล่องยืนยัน "ยังไม่ได้บันทึก" ที่คุมทุกช่องทางออกจากหน้าที่มีข้อมูลยังไม่ได้บันทึกใน /workspace/*
 * (Amendment A5) — เจ้าของเดียวคือ WorkspaceShell.js ซึ่งเรียกผ่าน guard()/registerPopGuard (overlayHistory.ts)/
 * onBeforeNavigate — ตัวมันเองก็เป็น overlay (useBackToClose) ดังนั้น Back บนไดอะล็อกนี้ = onStay (D-SBC-5)
 *
 * chrome (backdrop/modal/header/title/close/body/confirm-text/footer/secondary/primary button) is
 * on Tailwind utilities against the §3.1 token set (D3: migrated off the shared CreditCardForm.module.css
 * classes — that stylesheet is deleted, see .pipeline/changes.md). Overlay uses `bg-scrim` with
 * no blur filter at all (AC-WR-15/16).
 * focus trap ใช้ getTabbableElements จาก src/shared/utils/frontend/focusTrap.js (shared helper)
 * เหมือนที่ CreditCardForm.js/ExpenseCalendarModal.js ใช้ — ไม่มี local copy ของ selector/ฟังก์ชันแล้ว
 *
 * ปุ่มที่ปลอดภัย ("กลับไปบันทึก") เป็นปุ่มเด่น (.primaryButton) ได้ focus แรกและอยู่ท้ายสุด — สลับกับ
 * กล่องยืนยันขั้นต่ำเดิม (ถูกลบแล้ว) ที่ปุ่มยืนยัน (ทำลาย/สร้างหนี้) เป็นปุ่มเด่น เพราะที่นี่ปุ่มทำลาย
 * ("ออกโดยไม่บันทึก") แค่ทิ้งค่าที่พิมพ์ซ้ำได้ ไม่ใช่การกระทำที่ย้อนกลับไม่ได้แบบสร้างหนี้จริง
 * (Amendment A5, unsaved-changes dialog)
 */

import { useEffect, useRef } from 'react';
import { Icons } from './Icons';
import { getTabbableElements } from '../../shared/utils/frontend/focusTrap';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const BACKDROP = 'fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-scrim p-space-5';
const MODAL = 'flex max-h-[calc(100vh-40px)] w-full max-w-[440px] flex-col overflow-hidden rounded-lg border border-border-default bg-surface-3 shadow-elev-3';
const MODAL_HEADER = 'flex items-center justify-between gap-space-3 border-b border-border-subtle px-space-5 py-space-4';
const MODAL_TITLE = 'text-base font-bold text-primary';
const CLOSE_BUTTON = `flex h-11 w-11 shrink-0 items-center justify-center rounded-sm border border-border-default bg-surface-2 text-secondary ${FOCUS_RING}`;
const MODAL_BODY = 'flex flex-col gap-space-4 px-space-5 py-space-4';
const CONFIRM_TEXT = 'text-sm leading-7 text-secondary';
const MODAL_FOOTER = 'flex items-center justify-end gap-space-3 border-t border-border-subtle px-space-5 py-space-4';
const SECONDARY_BUTTON = `min-h-11 rounded-sm border border-border-default bg-surface-2 px-space-5 text-sm font-semibold text-primary ${FOCUS_RING}`;
const PRIMARY_BUTTON = `min-h-11 rounded-sm bg-accent px-space-5 text-sm font-semibold text-on-accent ${FOCUS_RING}`;

interface UnsavedChangesDialogProps {
  open: boolean;
  message: string;
  onStay: () => void;
  onLeave: () => void;
}

export default function UnsavedChangesDialog({ open, message, onStay, onLeave }: UnsavedChangesDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const stayButtonRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const leavingRef = useRef(false);
  useEffect(() => { if (open) leavingRef.current = false; }, [open]);
  // ทุกทาง "stay" (Back บนไดอะล็อก, Escape, backdrop, ✕, "กลับไปบันทึก") ต้องเงียบขณะที่ "ออกโดยไม่บันทึก"
  // คิวไว้แล้วรอ self-pop settle — ถ้าไม่เช็ค leavingRef ผู้ใช้กด "กลับไปบันทึก" ในหน้าต่างนั้นจะเห็นไดอะล็อก
  // ปิดเหมือน stay สำเร็จ แต่ onLeave ที่คิวไว้ยังยิงอยู่ดี (เด้งออกทั้งที่เลือก stay แล้ว)
  const handleStay = () => {
    if (leavingRef.current) return;
    onStay();
  };

  // Back on this dialog = Escape = backdrop = ✕ = "กลับไปบันทึก" (D-SBC-5). Called above the early
  // `return null` below — hooks can't be conditional.
  const back = useBackToClose(open, handleStay);
  // "ออกโดยไม่บันทึก": release this dialog's own overlay entry first, and defer onLeave (the real
  // navigation) until that self-pop settles (F-SBC-7) — never run onLeave inline with release, or the
  // bypassed history.back() in WorkspaceShell's guard could race the dialog's own go(-1) (INV-4).
  const handleLeave = () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    back.release(onLeave);
  };

  // คืน focus ให้ element ที่เปิด dialog ตอนปิดจริง ๆ (open → false) เท่านั้น — ผูก dep กับ [open]
  // ล้วน ๆ ไม่ผสมกับ effect ข้างล่างที่ dep มี onStay ด้วย (บทเรียนเดียวกับ SalaryModal.tsx:49-64)
  // ดีเลย์ 40ms เพื่อชนะ race กับ "เพิ่มเติม" bottom sheet ของ Layout ที่คืน focus ให้ปุ่มเปิดของมันเอง
  // ระหว่าง cleanup ของ effect (Layout.js:268) — ใช้ดีเลย์เดียวกับ SalaryModal.tsx:52 (AC-A5-12)
  useEffect(() => {
    if (!open) return undefined;
    triggerRef.current = typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null;
    const timer = setTimeout(() => stayButtonRef.current?.focus(), 40);
    return () => {
      clearTimeout(timer);
      triggerRef.current?.focus?.();
    };
  }, [open]);

  // Esc / backdrop / ✕ ทั้งหมดลงเอยที่ onStay (ทางเลือกที่ปลอดภัย) — ไม่มีทางไหนที่กดพลาดแล้วข้อมูลหาย
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        handleStay();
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
  }, [open, onStay]);

  if (!open) return null;

  return (
    <div
      className={BACKDROP}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) handleStay();
      }}
    >
      <div
        ref={dialogRef}
        className={MODAL}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-changes-dialog-title"
      >
        <div className={MODAL_HEADER}>
          <h2 id="unsaved-changes-dialog-title" className={MODAL_TITLE}>ยังไม่ได้บันทึก</h2>
          <button type="button" className={CLOSE_BUTTON} onClick={handleStay} aria-label="ปิด" tabIndex={0}>
            <Icons.X size={18} />
          </button>
        </div>
        <div className={MODAL_BODY}>
          <p className={CONFIRM_TEXT}>{message}</p>
        </div>
        <div className={MODAL_FOOTER}>
          {/* tabIndex={0} ชัดเจน (เหมือน MonthManager.js's modal) — Safari ไม่ใส่ <button> เข้า native
              keyboard-Tab order ให้เองถ้า "Full Keyboard Access" ปิดอยู่ (ค่าเริ่มต้นของ macOS/iOS) ทำให้
              Shift+Tab จากปุ่มสุดท้ายกระโดดข้าม secondaryButton ไปยัง element ถัดไปนอก dialog แทนที่จะ
              วนกลับมาในนี้ — ตรงกับ root cause เดียวกับที่พบใน focus-return WebKit divergence (AC-A5-12
              §Gaps): Safari ต้องมี tabindex ชัดเจนถึงจะนับ element นั้นเข้า keyboard focus flow */}
          <button type="button" className={SECONDARY_BUTTON} onClick={handleLeave} tabIndex={0}>
            ออกโดยไม่บันทึก
          </button>
          <button ref={stayButtonRef} type="button" className={PRIMARY_BUTTON} onClick={handleStay} tabIndex={0}>
            กลับไปบันทึก
          </button>
        </div>
      </div>
    </div>
  );
}