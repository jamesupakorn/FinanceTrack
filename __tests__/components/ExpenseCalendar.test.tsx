import { describe, expect, it } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react';
import ExpenseCalendar from '../../src/frontend/components/ExpenseCalendar';
import ExpenseCalendarModal from '../../src/frontend/components/ExpenseCalendarModal';

// Only the API clients are mocked (the modal loads through them); everything else is real.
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

// A past month so "overdue" is deterministic regardless of the wall clock.
const MONTH = '2020-01';

type Props = React.ComponentProps<typeof ExpenseCalendar>;
type EventsByDay = Props['eventsByDay'];

function makeEvents(events: Array<Record<string, unknown>>, day = 10): EventsByDay {
  return new Map([[day, events]]) as unknown as EventsByDay;
}

function expense(overrides: Record<string, unknown>) {
  return {
    type: 'expense', source: 'plain', key: 'k1', name: 'ค่าไฟ', amount: 500, paid: false, ...overrides
  };
}

function renderCalendar(events: Array<Record<string, unknown>>, extra: Partial<Props> = {}) {
  return render(
    <ExpenseCalendar monthKey={MONTH} onNavigateMonth={jest.fn()} eventsByDay={makeEvents(events)} {...extra} />
  );
}

describe('ExpenseCalendar (Graphite tokens)', () => {
  it('uses var(--accent) for a card-less dot and the card hex for a card event', () => {
    const { container } = renderCalendar([
      expense({ key: 'a' }),
      expense({ key: 'b', name: 'ผ่อน', card: { id: 'c1', name: 'บัตร A', color: '#00338e' } })
    ]);
    const dots = Array.from(container.querySelectorAll<HTMLElement>('[role="gridcell"] [style*="--dot-color"]'));
    const values = dots.map(dot => dot.style.getPropertyValue('--dot-color'));
    expect(values).toContain('var(--accent)');
    expect(values).toContain('#00338e');
  });

  it('never emits legacy palette values in inline styles', () => {
    const { container } = renderCalendar(
      [expense({ card: { id: 'c1', name: 'บัตร A' } })],
      { cards: [{ id: 'c1', name: 'บัตร A' }] as Props['cards'] }
    );
    const styles = Array.from(container.querySelectorAll('[style]')).map(node => node.getAttribute('style') || '');
    styles.forEach(style => {
      expect(style).not.toContain('#5d5bff');
      expect(style).not.toContain('--color-primary');
      expect(style).not.toContain('--card-accent');
    });
  });

  it('demotes a paid event with text tokens instead of opacity and keeps the check mark', () => {
    renderCalendar([
      expense({
        source: 'installment', paid: true, installmentNo: 1, plan: { id: 'p1', itemName: 'โทรศัพท์', months: 3 },
        card: { id: 'c1', name: 'บัตร A', color: '#22c1a4' }
      })
    ]);
    const pill = screen.getByRole('button', { name: 'ชำระแล้ว' });
    expect(pill).toHaveClass('text-pos');
    const card = pill.closest('div') as HTMLElement;
    expect(card.style.opacity).toBe('');
    expect(card.className).not.toMatch(/opacity/);
    expect(card.querySelector('svg')).not.toBeNull();
  });

  it('spec §5 #3: installment label denominator is the schedule row count (early-closed loan), months otherwise', () => {
    const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ no: index + 1 }));
    renderCalendar([
      expense({
        key: 'k1', source: 'installment', installmentNo: 2,
        plan: { id: 'p1', itemName: 'บ้าน', months: 360, schedule: rows(336) },
        card: { id: 'c1', name: 'บัตร A', color: '#22c1a4' }
      }),
      expense({
        key: 'k2', source: 'installment', installmentNo: 2,
        plan: { id: 'p2', itemName: 'โทรศัพท์', months: 3, schedule: rows(3) },
        card: { id: 'c1', name: 'บัตร A', color: '#22c1a4' }
      }),
      expense({
        key: 'k3', source: 'installment', installmentNo: 1,
        plan: { id: 'p3', itemName: 'ทีวี', months: 10 },
        card: { id: 'c1', name: 'บัตร A', color: '#22c1a4' }
      })
    ]);
    expect(screen.getByText('บ้าน · งวด 2/336')).toBeInTheDocument();
    expect(screen.getByText('โทรศัพท์ · งวด 2/3')).toBeInTheDocument();
    expect(screen.getByText('ทีวี · งวด 1/10')).toBeInTheDocument();
  });

  it('marks an overdue unpaid day with the warning prefix', () => {
    renderCalendar([expense({})]);
    expect(screen.getByText('10').closest('span')?.querySelector('svg')).not.toBeNull();
  });

  it('hides the selected-day event list when showDayDetail is false but keeps the grid', () => {
    renderCalendar([expense({})], { showDayDetail: false });
    expect(screen.queryByText('ค่าไฟ')).not.toBeInTheDocument();
    expect(screen.queryByText(/ไม่มีรายการ/)).not.toBeInTheDocument();
    expect(screen.getByText('10').closest('span')?.querySelector('svg')).not.toBeNull();
  });

  it('renders no .dayDetail element when showDayDetail is false and nothing is unscheduled (FIX-AC-3)', () => {
    const { container } = renderCalendar([expense({})], { showDayDetail: false });
    expect(container.querySelector('.dayDetail')).toBeNull();
  });

  it('still renders .dayDetail with only the tray when showDayDetail is false but unscheduled exist', () => {
    const { container } = renderCalendar([expense({})], {
      showDayDetail: false,
      unscheduledEvents: [expense({ key: 'u1', name: 'ไม่ระบุวัน' })] as unknown as Props['unscheduledEvents']
    });
    const detail = container.querySelector('[data-testid="day-detail"]');
    expect(detail).not.toBeNull();
    expect(screen.getByRole('button', { name: /ไม่ระบุวันครบกำหนด \(1\)/ })).toBeInTheDocument();
    expect(detail!.querySelector('h3')).toBeNull();
    expect(screen.queryByText('ค่าไฟ')).not.toBeInTheDocument();
  });

  it('keeps .dayDetail by default (showDayDetail true)', () => {
    const { container } = renderCalendar([expense({})]);
    expect(container.querySelector('[data-testid="day-detail"]')).not.toBeNull();
    expect(screen.getByText('ค่าไฟ')).toBeInTheDocument();
  });

  it('gives a card-less event card a default left border and no inline colour', () => {
    renderCalendar([expense({})]);
    const card = screen.getByText('ค่าไฟ').closest('div')!.parentElement as HTMLElement;
    expect(card).toHaveClass('border-l-border-default');
    expect(card.style.borderLeftColor).toBe('');
  });

  it('keeps the card colour on the left border and outlines every colour chip', () => {
    const { container } = renderCalendar(
      [expense({ card: { id: 'c1', name: 'บัตร A', color: '#4e2a84' } })],
      { cards: [{ id: 'c1', name: 'บัตร A', color: '#4e2a84' }] as Props['cards'] }
    );
    const card = screen.getByText('ค่าไฟ').closest('div')!.parentElement as HTMLElement;
    expect(card.style.borderLeftColor).toBe('rgb(78, 42, 132)');
    const chips = container.querySelectorAll('span.rounded-xs');
    expect(chips.length).toBeGreaterThan(0);
    chips.forEach(chip => expect(chip).toHaveClass('ring-tertiary'));
  });
});

describe('overlay layering above the mobile nav', () => {
  it('puts the calendar modal backdrop at z-[110]', () => {
    const { container } = render(<ExpenseCalendarModal open onClose={jest.fn()} />);
    expect(container.firstChild).toHaveClass('z-[110]');
  });
});

describe('grid ARIA structure', () => {
  // 2020-01-01 is a Wednesday (weekday index 3); January has 31 days -> 5 week rows.
  it('role=grid holds only rows; header row has 7 columnheaders; no aria-hidden filler', () => {
    const { container } = renderCalendar([expense({})]);
    const grid = screen.getByRole('grid');
    const children = Array.from(grid.children);
    children.forEach(child => expect(child).toHaveAttribute('role', 'row'));
    expect(children).toHaveLength(6);
    expect(grid).toHaveAttribute('aria-colcount', '7');
    expect(grid).toHaveAttribute('aria-rowcount', '6');
    expect(within(children[0] as HTMLElement).getAllByRole('columnheader')).toHaveLength(7);
    children.slice(1).forEach((row, index) => {
      expect(row).toHaveAttribute('aria-rowindex', String(index + 2));
      Array.from(row.children).forEach(cell => expect(cell).toHaveAttribute('role', 'gridcell'));
    });
    expect(container.querySelector('[role="grid"] :not(svg)[aria-hidden="true"]')).toBeNull();
    expect(screen.getAllByRole('gridcell')).toHaveLength(31);
  });

  it('places day 1 in its weekday column via aria-colindex and gridColumnStart', () => {
    renderCalendar([expense({})]);
    const day1 = document.querySelector<HTMLElement>('[data-day="1"]')!;
    expect(day1).toHaveAttribute('aria-colindex', '4');
    expect(day1.style.gridColumnStart).toBe('4');
    expect(document.querySelector('[data-day="5"]')).toHaveAttribute('aria-colindex', '1');
    expect(document.querySelector('[data-day="31"]')).toHaveAttribute('aria-colindex', '6');
  });

  it('a month starting on Sunday has no column offset (2023-01)', () => {
    render(<ExpenseCalendar monthKey="2023-01" onNavigateMonth={jest.fn()} eventsByDay={new Map() as unknown as EventsByDay} />);
    expect(document.querySelector('[data-day="1"]')).toHaveAttribute('aria-colindex', '1');
    expect(screen.getByRole('grid')).toHaveAttribute('aria-rowcount', '6');
  });
});

describe('roving tabindex', () => {
  it('has exactly one tab stop on the selected day and arrow keys move it', () => {
    renderCalendar([expense({})]);
    const stops = () => screen.getAllByRole('gridcell').filter(cell => cell.getAttribute('tabindex') === '0');
    expect(stops()).toHaveLength(1);
    expect(stops()[0]).toHaveAttribute('data-day', '10');
    fireEvent.keyDown(stops()[0], { key: 'ArrowRight' });
    expect(stops()[0]).toHaveAttribute('data-day', '11');
    fireEvent.keyDown(stops()[0], { key: 'ArrowDown' });
    expect(stops()[0]).toHaveAttribute('data-day', '18');
    fireEvent.keyDown(stops()[0], { key: 'ArrowLeft' });
    fireEvent.keyDown(stops()[0], { key: 'ArrowUp' });
    expect(stops()[0]).toHaveAttribute('data-day', '10');
  });

  it('still has exactly one tab stop when the month has no events (selectedDay null)', () => {
    render(<ExpenseCalendar monthKey={MONTH} onNavigateMonth={jest.fn()} eventsByDay={new Map() as unknown as EventsByDay} />);
    const stops = screen.getAllByRole('gridcell').filter(cell => cell.getAttribute('tabindex') === '0');
    expect(stops).toHaveLength(1);
    expect(stops[0]).toHaveAttribute('data-day', '1');
    expect(stops[0]).not.toHaveAttribute('aria-current');
  });
});

describe('responsive classes (viewport md only)', () => {
  it('contains no container query utilities', () => {
    const { container } = renderCalendar([expense({})]);
    container.querySelectorAll('[class]').forEach(node => {
      const cls = node.getAttribute('class') || '';
      expect(cls).not.toContain('@max-[');
      expect(cls).not.toContain('@container');
    });
  });

  it('two columns at md only when the day-detail column is rendered', () => {
    const { rerender } = renderCalendar([expense({})]);
    const layout = () => screen.getByTestId('calendar-layout');
    expect(layout().className).toContain('md:grid-cols-[minmax(240px,1fr)_minmax(0,320px)]');
    rerender(<ExpenseCalendar monthKey={MONTH} onNavigateMonth={jest.fn()} eventsByDay={makeEvents([expense({})])} showDayDetail={false} />);
    expect(layout().className).not.toContain('md:grid-cols');
    expect(layout()).toHaveClass('grid-cols-1');
  });

  it('chips stay hidden below md via max-md:hidden', () => {
    renderCalendar([expense({})]);
    expect(screen.getByText(/^ค่าไฟ · 500/)).toHaveClass('max-md:hidden');
  });

  // D-1: ปฏิทินฝังในแดชบอร์ด (showDayDetail=false) ซ่อน chip ทุกขนาดเหมือนเดิม — ห้ามโผล่ตั้งแต่ md
  it('hides chips at every width when showDayDetail is false (dashboard-embedded calendar)', () => {
    renderCalendar([expense({})], { showDayDetail: false });
    const chip = screen.getByText(/^ค่าไฟ · 500/);
    expect(chip).toHaveClass('hidden');
    expect(chip).not.toHaveClass('max-md:hidden');
  });

  it('hides the "+N" overflow chip too when showDayDetail is false, and shows it from md otherwise', () => {
    const many = [1, 2, 3, 4, 5].map(index => expense({ key: `k${index}`, name: `รายการ${index}` }));
    const { rerender } = renderCalendar(many, { showDayDetail: false });
    const overflow = () => screen.getByText(/^\+\d+$/);
    expect(overflow()).toHaveClass('hidden');
    rerender(<ExpenseCalendar monthKey={MONTH} onNavigateMonth={jest.fn()} eventsByDay={makeEvents(many)} showDayDetail />);
    expect(overflow()).toHaveClass('max-md:hidden');
    expect(overflow()).not.toHaveClass('hidden');
  });
});

describe('roving tabindex fallback (tester-added)', () => {
  it('uses today as the single tab stop in the current month with no events; PageUp/PageDown still navigate months', () => {
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const onNavigateMonth = jest.fn();
    render(<ExpenseCalendar monthKey={currentMonth} onNavigateMonth={onNavigateMonth} eventsByDay={new Map() as unknown as EventsByDay} />);
    const stops = screen.getAllByRole('gridcell').filter(cell => cell.getAttribute('tabindex') === '0');
    expect(stops).toHaveLength(1);
    expect(stops[0]).toHaveAttribute('data-day', String(now.getDate()));
    fireEvent.keyDown(stops[0], { key: 'PageUp' });
    fireEvent.keyDown(stops[0], { key: 'PageDown' });
    expect(onNavigateMonth.mock.calls).toEqual([[-1], [1]]);
  });
});

describe('spacing tokens (dashboard-calendar-spacing)', () => {
  it('uses 2px mobile gaps on the grid and every row, not 1px', () => {
    const { container } = renderCalendar([expense({})]);
    const grid = container.querySelector('[role="grid"]') as HTMLElement;
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[role="row"]'));
    expect(grid).toHaveClass('max-md:gap-0.5');
    expect(grid).not.toHaveClass('max-md:gap-px');
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach(row => {
      expect(row).toHaveClass('max-md:gap-0.5');
      expect(row).not.toHaveClass('max-md:gap-px');
    });
  });

  it('legend and footer use token margins instead of 14px', () => {
    renderCalendar([expense({})]);
    const legend = screen.getByText(/ครบกำหนดชำระ/).closest('div') as HTMLElement;
    expect(legend).toHaveClass('mt-space-4');
    expect(legend).not.toHaveClass('mt-[14px]');
    const footer = screen.getByText(/^รวมเดือนนี้/).parentElement as HTMLElement;
    expect(footer).toHaveClass('mt-space-5', 'pt-space-4', 'flex', 'flex-col', 'gap-space-1');
    expect(footer).not.toHaveClass('mt-[14px]');
  });
});
