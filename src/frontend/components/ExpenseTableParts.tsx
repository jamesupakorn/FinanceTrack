/**
 * ExpenseTableParts.tsx
 * ค่าคงที่ class และคอมโพเนนต์เล็ก (DraftChip, DueBadge) ของ ExpenseTable — ย้ายมาโดยไม่เปลี่ยนพฤติกรรม
 */

import type { ReactNode } from 'react';
import { Icons } from './Icons';
import type { DueStatus } from '../../shared/utils/frontend/expenseDueText';

export const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';
export const INPUT = `h-11 w-full rounded-sm border border-border-interactive bg-surface-2 px-space-3 text-base text-primary outline-none ${FOCUS_RING}`;
export const SELECT = `h-11 w-full rounded-sm border border-border-interactive bg-surface-2 px-space-3 text-sm text-primary outline-none ${FOCUS_RING}`;
export const REMOVE_BTN = `flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border-interactive bg-surface-2 text-neg ${FOCUS_RING}`;
export const CARD = 'rounded-md border border-border-default bg-surface-1 p-space-4 shadow-elev-1';

// Draft ink (UX_SPEC §5.2, D6) — see IncomeTable.tsx for the full rationale comment. Derived
// cci_/ccr_/slr_ rows are never passed to isDraftRow (E9) — they're read-only, not user edits.
export const draftRuleStyle = { borderLeftStyle: 'dashed' as const, borderLeftWidth: '2px', borderLeftColor: 'var(--warn)' };
export const DRAFT_CHIP = 'mt-space-2 inline-flex w-fit items-center gap-1 rounded-full border border-warn/40 bg-warn/10 px-space-2 py-[2px] text-xs font-medium text-primary';
export function DraftChip() {
  return (
    <span className={DRAFT_CHIP}>
      <Icons.PencilSimple size={12} color="var(--warn)" />
      ยังไม่ได้บันทึก
    </span>
  );
}

export const DUE_BADGE_TONE: Record<DueStatus, string> = {
  overdue: 'border-neg/40 bg-neg/10 text-neg',
  dueToday: 'border-warn/40 bg-warn/10 text-warn',
  dueSoon: 'border-info/40 bg-info/10 text-info',
  future: 'border-pos/35 bg-pos/10 text-pos',
  done: 'border-pos/40 bg-pos/10 text-pos',
  none: 'border-dashed border-border-default text-secondary'
};

export function DueBadge({ status, children }: { status: DueStatus; children: ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-space-2 py-[2px] text-xs font-medium ${DUE_BADGE_TONE[status] || DUE_BADGE_TONE.none}`}>{children}</span>;
}
