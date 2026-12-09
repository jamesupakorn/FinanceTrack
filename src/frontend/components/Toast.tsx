import { useState, useEffect } from 'react';
import { Icons } from './Icons';

type ToastType = 'success' | 'error' | 'info';

interface ToastMessage {
  id: number;
  message: string;
  type: ToastType;
}

// success/error ตามแผนที่ไอคอน UX §3.7 (✓/✕ → CheckCircle/XCircle); info ไม่อยู่ในแผนที่ คงกลีฟ 'ℹ' เดิมไว้
// (อยู่นอกช่วง Unicode ของ AC-WR-19 — ไม่ถือเป็นกลีฟที่ต้องแทนที่)
const ICONS: Record<ToastType, typeof Icons.CheckCircle | null> = {
  success: Icons.CheckCircle,
  error: Icons.XCircle,
  info: null,
};
const INFO_GLYPH = 'ℹ';

// D3: tint/border/text per type, all on the §3.1 token set (no CSS Module — Toast.module.css deleted).
const TYPE_CLASSES: Record<ToastType, string> = {
  success: 'bg-pos/10 border-pos/35 text-pos',
  error: 'bg-neg/10 border-neg/35 text-neg',
  info: 'bg-info/10 border-info/35 text-info',
};

const DURATION_MS = 4000;

export default function Toast() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  useEffect(() => {
    const handler = (event: Event) => {
      const toast = (event as CustomEvent<ToastMessage>).detail;
      setToasts((prev) => [...prev, toast]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== toast.id));
      }, DURATION_MS);
    };
    window.addEventListener('app:toast', handler);
    return () => window.removeEventListener('app:toast', handler);
  }, []);

  if (!toasts.length) return null;

  return (
    <div
      className="fixed right-space-5 top-space-5 z-[9999] flex flex-col gap-space-2 max-[480px]:left-space-3 max-[480px]:right-space-3 max-[480px]:top-space-4"
      role="status"
      aria-live="polite"
      aria-atomic="false"
    >
      {toasts.map((toast) => {
        const ToastIcon = ICONS[toast.type];
        return (
          <div
            key={toast.id}
            className={`pointer-events-none flex max-w-[320px] items-center gap-space-2 rounded-md border px-space-4 py-space-3 text-sm font-medium shadow-elev-2 animate-[toastIn_0.25s_cubic-bezier(0.22,1,0.36,1)_both,toastOut_0.35s_ease_3.65s_forwards] max-[480px]:max-w-full ${TYPE_CLASSES[toast.type] || TYPE_CLASSES.info}`}
          >
            <span className="shrink-0 leading-none">{ToastIcon ? <ToastIcon size={18} /> : <span aria-hidden="true">{INFO_GLYPH}</span>}</span>
            {toast.message}
          </div>
        );
      })}
    </div>
  );
}
