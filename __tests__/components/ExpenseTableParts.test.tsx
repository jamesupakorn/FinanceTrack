import { render, screen } from '@testing-library/react';
import { DueBadge, DraftChip, DUE_BADGE_TONE } from '../../src/frontend/components/ExpenseTableParts';
import type { DueStatus } from '../../src/shared/utils/frontend/expenseDueText';

const TONES: Record<DueStatus, string[]> = {
  overdue: ['border-neg/40', 'bg-neg/10', 'text-neg'],
  dueToday: ['border-warn/40', 'bg-warn/10', 'text-warn'],
  dueSoon: ['border-info/40', 'bg-info/10', 'text-info'],
  future: ['border-pos/35', 'bg-pos/10', 'text-pos'],
  done: ['border-pos/40', 'bg-pos/10', 'text-pos'],
  none: ['border-dashed', 'border-border-default', 'text-secondary']
};

describe('DueBadge', () => {
  test.each(Object.keys(TONES) as DueStatus[])('%s renders children with its tone classes', status => {
    render(<DueBadge status={status}>badge-{status}</DueBadge>);
    const el = screen.getByText(`badge-${status}`);
    expect(el.tagName).toBe('SPAN');
    TONES[status].forEach(cls => expect(el).toHaveClass(cls));
    expect(el).toHaveClass('rounded-full', 'whitespace-nowrap');
  });

  test('unknown status falls back to the none tone', () => {
    render(<DueBadge status={'bogus' as DueStatus}>x-bogus</DueBadge>);
    TONES.none.forEach(cls => expect(screen.getByText('x-bogus')).toHaveClass(cls));
  });

  test('tone table has exactly the six statuses', () => {
    expect(Object.keys(DUE_BADGE_TONE).sort()).toEqual(Object.keys(TONES).sort());
  });
});

describe('DraftChip', () => {
  test('renders the unsaved label', () => {
    render(<DraftChip />);
    expect(screen.getByText('ยังไม่ได้บันทึก')).toBeInTheDocument();
  });
});
