/**
 * คอมโพเนนต์: ChangePasswordModal
 * โมดัลสำหรับเปลี่ยนรหัสผ่าน พร้อมตรวจสอบความถูกต้องของฟอร์ม
 *
 * D3: migrated off ModePasswordModal.module.css (deleted — see .pipeline/changes.md) onto the
 * §3.1 token set; overlay uses `bg-scrim` with no blur filter (AC-WR-15/16).
 */

import React, { useEffect, useState } from 'react';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';
import { Icons } from './Icons';

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const OVERLAY = 'fixed inset-0 z-[9999] flex items-center justify-center bg-scrim p-space-5';
const FORM = 'w-full max-w-[420px] rounded-lg border border-border-default bg-surface-3 p-space-6 shadow-elev-3';
const INPUT = `min-h-11 w-full rounded-md border border-border-interactive bg-surface-1 px-space-4 py-space-3 pr-[60px] text-base text-primary disabled:opacity-60 ${FOCUS_RING}`;
const EYE_BUTTON = `absolute right-space-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-sm text-accent hover:bg-surface-2 ${FOCUS_RING}`;
const CANCEL_BUTTON = `min-h-11 min-w-[120px] flex-auto rounded-md border border-border-default bg-surface-2 px-space-4 text-sm font-semibold text-primary disabled:opacity-60 ${FOCUS_RING}`;
const CONFIRM_BUTTON = `min-h-11 min-w-[120px] flex-auto rounded-md bg-accent px-space-4 text-sm font-semibold text-on-accent disabled:opacity-60 ${FOCUS_RING}`;

interface PasswordPayload {
  currentPassword: string;
  newPassword: string;
}

interface ChangePasswordModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (payload: PasswordPayload) => void | Promise<void>;
  errorMessage: string;
  isSubmitting?: boolean;
}

interface PasswordFormValues extends PasswordPayload {
  confirmPassword: string;
}

type PasswordField = keyof PasswordFormValues;
type VisibilityField = 'current' | 'next' | 'confirm';

interface PasswordInputConfig {
  name: PasswordField;
  label: string;
  placeholder: string;
  autoComplete: 'current-password' | 'new-password';
  field: VisibilityField;
}

const ChangePasswordModal = ({
  open,
  onClose,
  onSubmit,
  errorMessage,
  isSubmitting = false
}: ChangePasswordModalProps) => {
  const initialState: PasswordFormValues = {
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  };
  const [formValues, setFormValues] = useState<PasswordFormValues>(initialState);
  const [internalError, setInternalError] = useState('');
  const [showPasswords, setShowPasswords] = useState<Record<VisibilityField, boolean>>({
    current: false,
    next: false,
    confirm: false
  });

  useEffect(() => {
    if (!open) {
      setFormValues(initialState);
      setInternalError('');
      setShowPasswords({ current: false, next: false, confirm: false });
    }
  }, [open]);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { currentPassword, newPassword, confirmPassword } = formValues;
    if (!currentPassword || !newPassword || !confirmPassword) {
      setInternalError('กรุณากรอกข้อมูลให้ครบ');
      return;
    }
    if (newPassword.length < 6) {
      setInternalError('รหัสผ่านใหม่ควรมีอย่างน้อย 6 ตัวอักษร');
      return;
    }
    if (newPassword !== confirmPassword) {
      setInternalError('รหัสผ่านใหม่และยืนยันไม่ตรงกัน');
      return;
    }
    setInternalError('');
    onSubmit({ currentPassword, newPassword });
  };

  // Back = the "ยกเลิก" button — the only close path this modal has today (no Escape/backdrop, a
  // separately-tracked a11y gap, see architecture-review.md Check 2). `blocked` mirrors the cancel
  // button's own `disabled={isSubmitting}` (:147). Called above the early `return null` (hooks rule).
  useBackToClose(open, onClose, { blocked: isSubmitting });

  if (!open) return null;

  const displayError = errorMessage || internalError;

  const renderInput = ({ name, label, placeholder, autoComplete, field }: PasswordInputConfig) => (
    <div>
      <label className="mb-space-2 block text-sm font-medium text-secondary" htmlFor={name}>{label}</label>
      <div className="relative mb-space-4">
        <input
          id={name}
          name={name}
          type={showPasswords[field] ? 'text' : 'password'}
          value={formValues[name]}
          onChange={event => setFormValues(prev => ({ ...prev, [name]: event.target.value }))}
          placeholder={placeholder}
          className={INPUT}
          autoComplete={autoComplete}
          disabled={isSubmitting}
        />
        <button
          type="button"
          className={EYE_BUTTON}
          onClick={() => setShowPasswords(prev => ({ ...prev, [field]: !prev[field] }))}
          aria-label={showPasswords[field] ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
        >
          {showPasswords[field]
            ? <Icons.EyeSlash size={22} />
            : <Icons.Eye size={22} />
          }
        </button>
      </div>
    </div>
  );

  return (
    <div className={OVERLAY}>
      <form onSubmit={handleSubmit} className={FORM}>
        <h3 className="mb-space-3 text-lg font-bold text-primary">เปลี่ยนรหัสผ่าน</h3>
        <p className="-mt-space-1 mb-space-5 text-sm text-secondary">เพิ่มความปลอดภัยด้วยการตั้งรหัสใหม่</p>
        {renderInput({
          name: 'currentPassword',
          label: 'รหัสผ่านปัจจุบัน',
          placeholder: '••••••••',
          autoComplete: 'current-password',
          field: 'current'
        })}
        {renderInput({
          name: 'newPassword',
          label: 'รหัสผ่านใหม่',
          placeholder: 'ตั้งรหัสผ่านใหม่',
          autoComplete: 'new-password',
          field: 'next'
        })}
        {renderInput({
          name: 'confirmPassword',
          label: 'ยืนยันรหัสผ่านใหม่',
          placeholder: 'กรอกรหัสอีกครั้ง',
          autoComplete: 'new-password',
          field: 'confirm'
        })}
        <p className="mb-space-4 text-sm text-tertiary">แนะนำให้ผสมตัวเลข อักษร และสัญลักษณ์</p>
        {displayError && (
          <div className="mb-space-4 rounded-sm border border-neg/35 bg-neg/10 px-space-4 py-space-2 text-sm text-neg">
            {displayError}
          </div>
        )}
        <div className="mt-space-2 grid grid-cols-1 gap-space-3 sm:flex sm:flex-wrap sm:justify-end">
          <button type="button" className={CANCEL_BUTTON} onClick={onClose} disabled={isSubmitting}>
            ยกเลิก
          </button>
          <button type="submit" className={CONFIRM_BUTTON} disabled={isSubmitting}>
            {isSubmitting ? 'กำลังบันทึก...' : 'บันทึกรหัสใหม่'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default ChangePasswordModal;
