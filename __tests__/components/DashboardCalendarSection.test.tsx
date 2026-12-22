import { describe, expect, it } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react';
import DashboardCalendarSection from '../../src/frontend/components/DashboardCalendarSection';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  expenseAPI: { getAll: jest.fn(() => new Promise(() => {})) },
  creditCardAPI: {
    getCards: jest.fn(() => new Promise(() => {})),
    getPlans: jest.fn(() => new Promise(() => {})),
    setInstallmentPaid: jest.fn(),
    setRevolvingAction: jest.fn(),
    getRevolving: jest.fn()
  }
}));

type Props = React.ComponentProps<typeof DashboardCalendarSection>;

const calendarData = {
  eventsByDay: new Map([[10, [
    { type: 'expense', source: 'plain', key: 'k1', name: 'ค่าไฟ', amount: 500, paid: false }
  ]]]),
  unscheduledEvents: [],
  monthTotals: { total: 500, paid: 0, remaining: 500 },
  windowState: 'in'
} as unknown as Props['calendarData'];

function renderSection(extra: Partial<Props> = {}) {
  return render(
    <DashboardCalendarSection
      headingRef={{ current: null }}
      monthKey="2020-01"
      onNavigateMonth={jest.fn()}
      calendarData={calendarData}
      cards={[]}
      loading={false}
      error={null}
      onRetry={jest.fn()}
      pendingKeys={[]}
      onToggleInstallment={jest.fn()}
      onRevolvingFull={jest.fn()}
      onRevolvingCancel={jest.fn()}
      {...extra}
    />
  );
}

function expand() {
  const toggles = screen.queryAllByRole('button', { expanded: false });
  if (toggles.length) fireEvent.click(toggles[0]);
}

describe('DashboardCalendarSection spacing', () => {
  it('keeps the section chrome classes', () => {
    const { container } = renderSection();
    const section = container.querySelector('section') as HTMLElement;
    expect(section).toHaveClass('py-space-4', 'md:p-space-5');
  });

  it('insets the calendar wrapper 12px on mobile and 4px (offset by -4px margin) from md', () => {
    const { container } = renderSection();
    expand();
    const wrapper = container.querySelector('[role="grid"]')?.closest('.overflow-x-auto') as HTMLElement;
    expect(wrapper).toBeTruthy();
    expect(wrapper).toHaveClass('max-md:px-space-3', 'md:px-space-1', 'md:-mx-space-1', 'pt-space-4');
    expect(wrapper).not.toHaveClass('px-space-4');
  });

  it('hides chips and day detail in the embedded calendar', () => {
    renderSection();
    expand();
    expect(screen.queryByTestId('day-detail')).toBeNull();
    expect(screen.getByText(/^ค่าไฟ · 500/)).toHaveClass('hidden');
  });

  it('keeps grid semantics with exactly one tab stop', () => {
    const { container } = renderSection();
    expand();
    expect(container.querySelector('[role="grid"]')).toBeTruthy();
    expect(container.querySelectorAll('[role="row"]').length).toBeGreaterThan(0);
    const cells = Array.from(container.querySelectorAll<HTMLElement>('[role="gridcell"]'));
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.filter(cell => cell.tabIndex === 0)).toHaveLength(1);
  });
});
