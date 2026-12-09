/**
 * คอมโพเนนต์: LineConnectModal
 * โมดัลสำหรับเชื่อมต่อ LINE userId และ token
 *
 * D3: migrated off ModePasswordModal.module.css (deleted — see .pipeline/changes.md) onto the
 * §3.1 token set; overlay uses `bg-scrim` with no blur filter (AC-WR-15/16).
 */
import { useState } from 'react';
import { useBackToClose } from '../../shared/utils/frontend/useBackToClose';

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
const OVERLAY = 'fixed inset-0 z-[9999] flex items-center justify-center bg-scrim p-space-5';
const FORM = 'flex w-full max-w-[420px] flex-col gap-space-4 rounded-lg border border-border-default bg-surface-3 p-space-6 shadow-elev-3';
const INPUT = `min-h-11 w-full rounded-md border border-border-interactive bg-surface-1 px-space-4 py-space-3 text-base text-primary ${FOCUS_RING}`;
const CANCEL_BUTTON = `min-h-11 min-w-[120px] flex-auto rounded-md border border-border-default bg-surface-2 px-space-4 text-sm font-semibold text-primary ${FOCUS_RING}`;
const CONFIRM_BUTTON = `min-h-11 min-w-[120px] flex-auto rounded-md bg-accent px-space-4 text-sm font-semibold text-on-accent ${FOCUS_RING}`;

interface LineConnectionPayload {
  userId: string;
  token: string;
}

interface LineConnectModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (payload: LineConnectionPayload) => void | Promise<void>;
}

/**
 * โมดัลเชื่อมต่อ LINE
 */
export default function LineConnectModal({ open, onClose, onSubmit }: LineConnectModalProps) {
  const [userId, setUserId] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');

  // ไม่มี live import path ของคอมโพเนนต์นี้ (D-SBC-6) — ใส่ hook ไว้เพื่อความครบของ inventory (AC-SBC-58)
  // ไม่เพิ่ม role="dialog"/aria-modal/Escape ที่นี่ — เป็น a11y gap ที่แยกไปแก้ต่างหาก (เหมือน D5's ChangePasswordModal)
  useBackToClose(open, onClose);

  if (!open) return null;

  const handleSubmit = () => {
    if (!userId || !token) {
      setError('กรุณากรอก userId และ token');
      return;
    }
    setError('');
    onSubmit({ userId, token });
  };

  return (
    <div className={OVERLAY}>
      <div className={FORM}>
        <h3 className="text-lg font-bold text-primary">เชื่อมต่อ LINE</h3>
        {error && (
          <div className="rounded-sm border border-neg/35 bg-neg/10 px-space-4 py-space-2 text-sm text-neg">
            {error}
          </div>
        )}
        <input
          className={INPUT}
          type="text"
          placeholder="LINE userId"
          value={userId}
          onChange={event => setUserId(event.target.value)}
        />
        <input
          className={INPUT}
          type="text"
          placeholder="LINE Channel Access Token"
          value={token}
          onChange={event => setToken(event.target.value)}
        />
        <div className="flex flex-wrap justify-end gap-space-3">
          <button className={CANCEL_BUTTON} onClick={onClose}>ยกเลิก</button>
          <button className={CONFIRM_BUTTON} onClick={handleSubmit}>บันทึก</button>
        </div>
      </div>
    </div>
  );
}
