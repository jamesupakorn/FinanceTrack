/**
 * ยูทิล: themePreference
 * สถานะ "ธีม" ที่ผู้ใช้เลือกเอง (ตามระบบ / สว่าง / มืด) — เก็บเป็น localStorage key เดียว
 * (`theme-preference`) ต่อเบราว์เซอร์ ไม่ผูกกับโปรไฟล์/บัญชี (UX_SPEC-warm-redesign.md §6.9,
 * spec-warm-redesign.md D1b — เป็นการตั้งค่าอุปกรณ์ ไม่ใช่ business data จึงไม่มี backend call)
 *
 * `pages/_document.tsx`'s pre-paint `<script>` ต้อง duplicate การอ่านค่าครึ่งหนึ่งของ
 * `getThemePreference` เอง (import module ไม่ได้ก่อน hydrate) — ทั้งสองที่ต้องอ่าน
 * `THEME_PREFERENCE_KEY` ตัวเดียวกัน (literal string `'theme-preference'`); มี test
 * (`themePreference.test.ts`) ล็อกค่า constant นี้ไว้ไม่ให้ค่อยๆ เพี้ยนกันระหว่างสองที่ (spec
 * Interfaces §6)
 */

export type ThemePreference = 'system' | 'light' | 'dark';

export const THEME_PREFERENCE_KEY = 'theme-preference';

const VALID_PREFERENCES: ReadonlySet<string> = new Set<ThemePreference>(['system', 'light', 'dark']);

/**
 * อ่านค่าที่เก็บไว้ — ค่าที่ไม่มี/อ่านไม่ได้/ไม่ตรงกับ 3 ค่าที่รองรับ ถือเป็น `'system'` เสมอ (E19:
 * localStorage ใช้ไม่ได้ในบางบริบท เช่น private mode ก็ fallback เป็น `'system'` เงียบๆ)
 */
export function getThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_PREFERENCE_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
    return 'system';
  } catch {
    return 'system';
  }
}

function applyThemePreference(pref: ThemePreference): void {
  if (pref === 'light' || pref === 'dark') {
    document.documentElement.dataset.theme = pref;
  } else {
    delete document.documentElement.dataset.theme;
  }
}

export function syncThemePreference(): void {
  applyThemePreference(getThemePreference());
}

/**
 * บันทึกค่าที่เลือกและสะท้อนผลทันทีผ่าน `data-theme` บน `<html>` — `'system'` ลบ attribute ทิ้งเพื่อ
 * กลับไปให้ `prefers-color-scheme` ควบคุม (E1/E18 — ตั้งค่าเป็น light/dark แล้ว OS เปลี่ยน ไม่สนใจ OS
 * จนกว่าจะกลับมาเลือก "ตามระบบ"). ถ้าเขียนไม่สำเร็จ (เช่น quota, disabled storage) ให้กลับไปใช้
 * System ในหน้านี้และคืนค่า `false` เพื่อให้ control แสดงสถานะเดียวกัน (E19)
 */
export function setThemePreference(pref: ThemePreference): boolean {
  if (!VALID_PREFERENCES.has(pref)) return false;
  try {
    window.localStorage.setItem(THEME_PREFERENCE_KEY, pref);
  } catch {
    console.warn('Unable to save theme preference; using the system theme.');
    applyThemePreference('system');
    return false;
  }
  applyThemePreference(pref);
  return true;
}

/**
 * ติดตามการเปลี่ยนค่าจากแท็บ/หน้าต่างอื่น (`storage` event เท่านั้น — แท็บเดียวกันไม่ยิง event นี้
 * ตาม spec ของ Web Storage) — ใช้ sync `data-theme` ของแท็บนี้ให้ตรงกันแบบไม่ต้อง reload (E20)
 * คืนฟังก์ชัน unsubscribe
 */
export function subscribeThemePreference(cb: (pref: ThemePreference) => void): () => void {
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== THEME_PREFERENCE_KEY) return;
    const next = getThemePreference();
    applyThemePreference(next);
    cb(next);
  };
  window.addEventListener('storage', handleStorage);
  return () => window.removeEventListener('storage', handleStorage);
}
