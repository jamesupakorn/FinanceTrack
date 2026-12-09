/**
 * คอมโพเนนต์: ThemeToggle
 * 3-way segmented control เลือกธีม — "ตามระบบ" (ค่าเริ่มต้น, ตาม prefers-color-scheme แบบ live) /
 * "สว่าง" / "มืด" (บังคับธีม ไม่สนใจ OS จนกว่าจะกลับมาเลือก "ตามระบบ") ผูกกับ
 * `src/shared/utils/frontend/themePreference.ts` โดยตรง — เป็นคอมโพเนนต์เดียวที่มี control ให้ผู้ใช้
 * เลือกธีม (spec-warm-redesign.md Interfaces §6); `pages/_app.tsx`'s `ThemeSyncInstaller` ก็ import
 * module นี้เช่นกัน (เพิ่มเติม, bug D1b-1) แต่เป็น mount-once listener แบบไม่มี UI ไม่ใช่ control
 * เรนเดอร์บน `/settings` (D9, folded from D1b/N-2 amendment,
 * UX_SPEC §6.9) ไม่มี control pattern ใหม่ — ใช้ class สถานะเลือก/ไม่เลือกชุดเดียวกับ
 * `CardTypeRadioGroup` (`role="radio"` ภายใน `role="radiogroup"`)
 *
 * สถานะที่เลือกไว้แสดงตาม `getThemePreference()` ตอน mount เท่านั้น (AC-WR-41) — การเปลี่ยนจากแท็บ
 * อื่น (storage event, E20) sync เข้ามาผ่าน `subscribeThemePreference` ด้วย เพื่อไม่ให้ปุ่มที่เลือกไว้
 * ค้างผิดสถานะถ้าผู้ใช้สลับธีมจากแท็บอื่นแล้วสลับกลับมาแท็บนี้โดยไม่ reload
 */

import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  getThemePreference,
  setThemePreference,
  subscribeThemePreference,
  type ThemePreference
} from '../../shared/utils/frontend/themePreference';

const OPTIONS: Array<{ value: ThemePreference; label: string }> = [
  { value: 'system', label: 'ตามระบบ' },
  { value: 'light', label: 'สว่าง' },
  { value: 'dark', label: 'มืด' }
];

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
// 44px ขั้นต่ำต่อปุ่ม (K1) — ใช้ min-h-11 (44px) เหมือน CardTypeRadioGroup's RADIO_OPTION
const SEGMENT = `flex min-h-11 flex-1 items-center justify-center rounded-sm border-2 border-border-interactive px-space-3 text-center text-sm transition-colors duration-fast ease-graphite ${FOCUS_RING}`;
const SEGMENT_ACTIVE = 'border-2 border-accent bg-accent font-semibold text-on-accent';
const SEGMENT_INACTIVE = 'bg-surface-2 font-medium text-secondary';

export default function ThemeToggle() {
  // ค่าเริ่มต้น 'system' จนกว่า effect แรกจะอ่านค่าจริงจาก localStorage — เลี่ยง SSR/CSR mismatch
  // (localStorage ไม่มีฝั่งเซิร์ฟเวอร์) โดยยังไม่ส่งผลต่อ data-theme ของ <html> ที่ pre-paint script
  // ของ _document.tsx ตั้งไว้ก่อนหน้านี้แล้ว (E5 — คอมโพเนนต์นี้ไม่อ่าน data-theme กลับเข้า state แรก)
  const [preference, setPreference] = useState<ThemePreference>('system');
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setPreference(getThemePreference());
    const unsubscribe = subscribeThemePreference(next => setPreference(next));
    return unsubscribe;
  }, []);

  const handleSelect = (next: ThemePreference) => {
    const didWrite = setThemePreference(next);
    const selected = didWrite ? next : 'system';
    setPreference(selected);
    return selected;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1
      : 0;
    if (!step) return;
    event.preventDefault();
    const next = OPTIONS[(index + step + OPTIONS.length) % OPTIONS.length].value;
    const selected = handleSelect(next);
    optionRefs.current[OPTIONS.findIndex(option => option.value === selected)]?.focus();
  };

  return (
    <fieldset className="m-0 flex flex-col gap-space-2 border-0 p-0">
      <legend className="text-xs font-semibold uppercase tracking-[0.02em] text-tertiary">ธีม</legend>
      <div className="flex gap-space-2" role="radiogroup" aria-label="ธีม">
        {OPTIONS.map((option, index) => {
          const selected = preference === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              ref={element => { optionRefs.current[index] = element; }}
              className={`${SEGMENT} ${selected ? SEGMENT_ACTIVE : SEGMENT_INACTIVE}`}
              onClick={() => handleSelect(option.value)}
              onKeyDown={event => handleKeyDown(event, index)}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
