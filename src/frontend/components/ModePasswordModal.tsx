/**
 * คอมโพเนนต์: ModePasswordModal
 * โมดัลสำหรับยืนยันรหัสผ่านก่อนเข้าโหมดแก้ไข
 *
 * dialog role/aria-modal/focus-trap/Escape+backdrop-close/accessible label ทั้งหมดเพิ่มมาให้ตรงกับ
 * แพทเทิร์นที่ใช้ใน CreditCardForm/InstallmentPlanForm/UnsavedChangesDialog อยู่แล้ว — เดิมโมดัลนี้
 * (จุดเข้าแรกสุดของทั้งแอป) เป็นข้อยกเว้นเดียวที่ไม่มี (critique 2026-08-29 P2)
 *
 * D3: migrated off ModePasswordModal.module.css (deleted — see .pipeline/changes.md) onto the
 * §3.1 token set; overlay uses `bg-scrim` with no blur filter (AC-WR-15/16).
 */

import React, { useEffect, useRef, useState } from 'react';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';
import { Icons } from './Icons';

const defaultTitle = 'ใส่รหัสผ่านเพื่อเข้าโหมดแก้ไข';

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const OVERLAY = 'fixed inset-0 z-[9999] flex items-center justify-center bg-scrim p-space-5';
const FORM = 'w-full max-w-[420px] rounded-lg border border-border-default bg-surface-3 p-space-6 shadow-elev-3';
const INPUT = `min-h-11 w-full rounded-md border border-border-interactive bg-surface-1 px-space-4 py-space-3 pr-[60px] text-base text-primary ${FOCUS_RING}`;
const EYE_BUTTON = `absolute right-space-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-sm text-accent hover:bg-surface-2 ${FOCUS_RING}`;
const CANCEL_BUTTON = `min-h-11 min-w-[120px] flex-auto rounded-md border border-border-default bg-surface-2 px-space-4 text-sm font-semibold text-primary disabled:opacity-60 ${FOCUS_RING}`;
const CONFIRM_BUTTON = `min-h-11 min-w-[120px] flex-auto rounded-md bg-accent px-space-4 text-sm font-semibold text-on-accent disabled:opacity-60 ${FOCUS_RING}`;

interface ModePasswordModalProps {
  open: boolean;
  onClose?: () => void;
  onSubmit: (password: string) => void | Promise<void>;
  title?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  errorMessage?: string;
  isSubmitting?: boolean;
}

const ModePasswordModal = ({
  open,
  onClose,
  onSubmit,
  title = defaultTitle,
  description,
  confirmLabel = 'ยืนยัน',
  cancelLabel = 'ยกเลิก',
  errorMessage,
  isSubmitting = false,
}: ModePasswordModalProps) => {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [internalError, setInternalError] = useState('');
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setInternalError('');
      setShowPassword(false);
      return undefined;
    }
    triggerRef.current = typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null;
    const timer = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose?.();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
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
      triggerRef.current?.focus?.();
    };
  }, [open, onClose]);

  // ไม่มี live import path ของคอมโพเนนต์นี้ (D-SBC-6) — ใส่ hook ไว้เพื่อความครบของ inventory (AC-SBC-58)
  useBackToClose(open, () => onClose?.());

  const handleSubmit = (event: React.SyntheticEvent) => {
    event.preventDefault();
    if (password.trim() === '') {
      setInternalError('กรุณากรอกรหัสผ่าน');
      return;
    }
    setInternalError('');
    onSubmit(password);
  };

  if (!open) return null;

  const displayError = errorMessage || internalError;

  return (
    <div
      className={OVERLAY}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <form
        ref={dialogRef}
        onSubmit={handleSubmit}
        className={FORM}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mode-password-modal-title"
      >
        <h3 id="mode-password-modal-title" className="mb-space-3 text-lg font-bold text-primary">{title}</h3>
        {description && <p className="-mt-space-1 mb-space-5 text-sm text-secondary">{description}</p>}
        <div className="relative mb-space-4">
          <label htmlFor="mode-password-modal-input" className="sr-only">รหัส PIN</label>
          <input
            id="mode-password-modal-input"
            ref={inputRef}
            type={showPassword ? 'text' : 'password'}
            inputMode="numeric"
            value={password}
            onChange={event => setPassword(event.target.value)}
            placeholder="รหัสผ่าน"
            className={INPUT}
            aria-invalid={displayError ? 'true' : undefined}
            aria-describedby={displayError ? 'mode-password-modal-error' : undefined}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                handleSubmit(event);
              }
            }}
          />
          <button
            type="button"
            onClick={() => setShowPassword(s => !s)}
            className={EYE_BUTTON}
            aria-label={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
          >
            {showPassword
              ? <Icons.EyeSlash size={22} />
              : <Icons.Eye size={22} />
            }
          </button>
        </div>
        {displayError && (
          <div id="mode-password-modal-error" role="alert" className="mb-space-4 rounded-sm border border-neg/35 bg-neg/10 px-space-4 py-space-2 text-sm text-neg">
            {displayError}
          </div>
        )}
        <div className="mt-space-2 flex flex-wrap justify-end gap-space-3">
          <button type="button" onClick={onClose} className={CANCEL_BUTTON} disabled={isSubmitting}>
            {cancelLabel}
          </button>
          <button type="submit" className={CONFIRM_BUTTON} disabled={isSubmitting}>
            {isSubmitting ? 'กำลังตรวจสอบ...' : confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
};

export default ModePasswordModal;
