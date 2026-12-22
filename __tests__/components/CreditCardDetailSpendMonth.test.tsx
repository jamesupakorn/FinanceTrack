// Bug: a stale spendRefreshKey/spendSavedMonth from an earlier save must not pull a freshly opened detail page off the
// default month. The default month is the calendar-month cycle for every card (spec-credit-card-cycle-month-placement
// CM-7, superseding the detail-redesign OQ-4 payable-cycle default), read from the switcher label.
// Covers AC-CD6, AC-CD30, AC-CD31, AC-CD32 plus the null-then-card default-month and monthTouched-reset amendments.
import { useEffect } from 'react';
import { fireEvent, render, screen, type waitFor } from '@testing-library/react';
import CreditCardDetail from '../../src/frontend/components/CreditCardDetail';
import { getCurrentMonthKey } from '../../src/shared/utils/creditCardUtils';

const hookSpy = jest.fn();
// committed (effect-time) month per card — render-phase calls that React discards do not count as fetches
const committedSpy = jest.fn();
jest.mock('../../src/shared/utils/frontend/useRevolvingCycle', () => {
  const actual = jest.requireActual('../../src/shared/utils/frontend/useRevolvingCycle');
  return {
    ...actual,
    useRevolvingCycle: (options: unknown) => {
      hookSpy(options);
      const { card: hookCard, month } = options as { card?: { id: string } | null; month: string };
      // eslint-disable-next-line react-hooks/rules-of-hooks
      useEffect(() => { if (hookCard) committedSpy(month); }, [hookCard?.id, month]);
      return {
        status: 'ready', currentCycle: actual.EMPTY_CYCLE, previousMonthCycle: null, history: [], truncated: false,
        cardTotal: null, cashbackDraft: '', busy: false,
        changeCashbackDraft: jest.fn(), focusCashback: jest.fn(), blurCashback: jest.fn(),
        payFull: jest.fn(), payRevolving: jest.fn(), undoPayment: jest.fn(), retry: jest.fn()
      };
    }
  };
});
jest.mock('../../src/frontend/components/CreditSpendItems', () => ({ __esModule: true, default: () => null }));

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false
    })
  });
});

beforeEach(() => { hookSpy.mockClear(); committedSpy.mockClear(); });
afterEach(() => jest.useRealTimers());

const card = { id: 'cc_x', name: 'บัตรทดสอบ', creditLimit: 20000, remainingPayable: 0, availableCredit: 20000, statementDay: 5, dueDay: 25 };
const eomCard = { ...card, id: 'cc_eom', statementDay: 'EOM', dueDay: 10 };
const shownMonth = () => document.querySelector('[data-month]')?.getAttribute('data-month');
const firstFetchedMonth = () => committedSpy.mock.calls[0]?.[0];
const freeze = (iso: string) => jest.useFakeTimers({ now: new Date(iso), doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'] });

describe('AC-CD6 stale-key guard (default month = calendar-month cycle, CM-7)', () => {
  it('mounting with a leftover spendRefreshKey > 0 stays on the calendar-month cycle', () => {
    render(<CreditCardDetail card={card} plans={[]} spendRefreshKey={3} spendSavedMonth="2031-01" />);
    expect(shownMonth()).toBe(getCurrentMonthKey());
    expect(screen.getByText(/^รอบบิล /)).toBeInTheDocument();
  });

  it('a key change after mount switches to the saved month', () => {
    const { rerender } = render(<CreditCardDetail card={card} plans={[]} spendRefreshKey={0} spendSavedMonth={null} />);
    expect(shownMonth()).toBe(getCurrentMonthKey());
    rerender(<CreditCardDetail card={card} plans={[]} spendRefreshKey={1} spendSavedMonth="2031-01" />);
    expect(shownMonth()).toBe('2031-01');
  });

  it('offset-1 card (EOM/10, now 2026-11-05): the stale key keeps the calendar-month cycle 2026-11', () => {
    freeze('2026-11-05T09:00:00');
    render(<CreditCardDetail card={eomCard} plans={[]} spendRefreshKey={3} spendSavedMonth="2031-01" />);
    expect(shownMonth()).toBe('2026-11');
  });
});

describe('AC-CD30 default month on open (system date 2026-11-05)', () => {
  beforeEach(() => freeze('2026-11-05T09:00:00'));

  it.each([
    ['EOM / due 10', 'EOM', 10, '2026-11'],
    ['statement 5 / due 25', 5, 25, '2026-11'],
    ['statement 25 / due 10', 25, 10, '2026-11'],
    ['invalid days (offset 0 fallback)', 'abc', 'abc', '2026-11']
  ])('%s opens on %s', (_label, statementDay, dueDay, expected) => {
    render(<CreditCardDetail card={{ ...card, statementDay: statementDay as never, dueDay: dueDay as never }} plans={[]} />);
    expect(shownMonth()).toBe(expected);
    expect(firstFetchedMonth()).toBe(expected);
  });

  it('shows the "รอบบิลเดือนนี้" badge and the "รอบเดือนนี้" reset only after leaving the current cycle', () => {
    render(<CreditCardDetail card={eomCard} plans={[]} />);
    expect(screen.getByText('รอบบิลเดือนนี้')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /กลับไปรอบบิลเดือนนี้/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /เดือนก่อนหน้า/ }));
    expect(shownMonth()).toBe('2026-10');
    expect(screen.queryByText('รอบบิลเดือนนี้')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'กลับไปรอบบิลเดือนนี้ (พ.ย. 2569)' }));
    expect(shownMonth()).toBe('2026-11');
  });

  it('null then card: the default month is initialised when card.id first becomes a value', () => {
    const { rerender } = render(<CreditCardDetail card={null} plans={[]} />);
    expect(screen.getByText('ไม่พบบัตรใบนี้')).toBeInTheDocument();
    rerender(<CreditCardDetail card={eomCard} plans={[]} />);
    expect(shownMonth()).toBe('2026-11');
    // only the calendar-month cycle was committed (and so fetched) for this card
    expect(committedSpy.mock.calls.map(call => call[0])).toEqual(['2026-11']);
  });
});

describe('AC-CD31 add-flow month (DD-7), EOM/10 card at 2026-11-05', () => {
  beforeEach(() => freeze('2026-11-05T09:00:00'));

  it('passes the calendar month until the user navigates, then the viewed month; the reset button restores the calendar month', () => {
    const onAddPlanForCard = jest.fn();
    render(<CreditCardDetail card={eomCard} plans={[]} onAddPlanForCard={onAddPlanForCard} />);
    const add = () => fireEvent.click(screen.getByRole('button', { name: 'เพิ่มรายจ่าย' }));
    add();
    expect(onAddPlanForCard).toHaveBeenLastCalledWith(eomCard, '2026-11');
    fireEvent.click(screen.getByRole('button', { name: /เดือนก่อนหน้า/ }));
    add();
    expect(onAddPlanForCard).toHaveBeenLastCalledWith(eomCard, '2026-10');
    fireEvent.click(screen.getByRole('button', { name: /กลับไปรอบบิลเดือนนี้/ }));
    add();
    expect(onAddPlanForCard).toHaveBeenLastCalledWith(eomCard, '2026-11');
  });

  it('a save-driven month switch counts as navigation', () => {
    const onAddPlanForCard = jest.fn();
    const { rerender } = render(<CreditCardDetail card={eomCard} plans={[]} onAddPlanForCard={onAddPlanForCard} spendRefreshKey={0} />);
    rerender(<CreditCardDetail card={eomCard} plans={[]} onAddPlanForCard={onAddPlanForCard} spendRefreshKey={1} spendSavedMonth="2026-12" />);
    fireEvent.click(screen.getByRole('button', { name: 'เพิ่มรายจ่าย' }));
    expect(onAddPlanForCard).toHaveBeenLastCalledWith(eomCard, '2026-12');
  });

  it('M-1: a save that lands in the viewed month does not set monthTouched', () => {
    const onAddPlanForCard = jest.fn();
    const { rerender } = render(<CreditCardDetail card={eomCard} plans={[]} onAddPlanForCard={onAddPlanForCard} spendRefreshKey={0} />);
    const viewed = shownMonth() as string;
    rerender(<CreditCardDetail card={eomCard} plans={[]} onAddPlanForCard={onAddPlanForCard} spendRefreshKey={1} spendSavedMonth={viewed} spendSavedItemId="new" />);
    expect(shownMonth()).toBe(viewed);
    fireEvent.click(screen.getByRole('button', { name: 'เพิ่มรายจ่าย' }));
    expect(onAddPlanForCard).toHaveBeenLastCalledWith(eomCard, '2026-11');
  });

  it('M-1: a same-month save leaves focus on the opener', () => {
    const { rerender } = render(<CreditCardDetail card={eomCard} plans={[]} spendRefreshKey={0} />);
    const opener = screen.getByRole('button', { name: 'เพิ่มรายจ่าย' });
    opener.focus();
    rerender(<CreditCardDetail card={eomCard} plans={[]} spendRefreshKey={1} spendSavedMonth={shownMonth()} spendSavedItemId="new" />);
    expect(document.activeElement).toBe(opener);
  });

  // AC-2.6: unlike every other test in this file, this one needs the *real* CreditSpendItems (so
  // #spend-items-title actually exists and can take focus) instead of the file-level `() => null` mock above.
  // Scoped unmock via a full module-registry reset + jest.doMock (precedent: WorkspaceShellMonths.test.tsx:211-236,
  // which resets modules rather than using jest.isolateModules so the freshly required React/ReactDOM/component
  // tree is mutually consistent — mixing a fresh component tree with this file's outer `useEffect` import, as a
  // scoped jest.isolateModules sandbox would, trips React's "invalid hook call" singleton check). The file's
  // module-level mock and every other test are untouched.
  it('AC-2.6 a different-month save remount focuses the new month\'s heading, not document.body', async () => {
    jest.resetModules();
    /* eslint-disable @typescript-eslint/no-require-imports */
    jest.doMock('../../src/frontend/components/CreditSpendItems', () => jest.requireActual('../../src/frontend/components/CreditSpendItems'));
    jest.doMock('../../src/shared/utils/frontend/apiUtils', () => ({
      ...jest.requireActual('../../src/shared/utils/frontend/apiUtils'),
      creditCardAPI: { listSpendItems: jest.fn(() => new Promise(() => undefined)), deleteSpendItem: jest.fn() }
    }));
    jest.doMock('../../src/shared/utils/frontend/useRevolvingCycle', () => {
      const actual = jest.requireActual('../../src/shared/utils/frontend/useRevolvingCycle');
      const React = jest.requireActual('react');
      return {
        ...actual,
        useRevolvingCycle: (options: unknown) => {
          hookSpy(options);
          const { card: hookCard, month } = options as { card?: { id: string } | null; month: string };
          React.useEffect(() => { if (hookCard) committedSpy(month); }, [hookCard?.id, month]);
          return {
            status: 'ready', currentCycle: actual.EMPTY_CYCLE, previousMonthCycle: null, history: [], truncated: false,
            cardTotal: null, cashbackDraft: '', busy: false,
            changeCashbackDraft: jest.fn(), focusCashback: jest.fn(), blurCashback: jest.fn(),
            payFull: jest.fn(), payRevolving: jest.fn(), undoPayment: jest.fn(), retry: jest.fn()
          };
        }
      };
    });
    const rtl = require('@testing-library/react/pure');
    const freshRender: typeof render = rtl.render;
    const freshScreen: typeof screen = rtl.screen;
    const freshWaitFor: typeof waitFor = rtl.waitFor;
    const FreshCreditCardDetail: typeof CreditCardDetail = require('../../src/frontend/components/CreditCardDetail').default;
    /* eslint-enable @typescript-eslint/no-require-imports */
    try {
      const { rerender } = freshRender(<FreshCreditCardDetail card={eomCard} plans={[]} spendRefreshKey={0} />);
      const shown = shownMonth() as string;
      const otherMonth = shown === '2026-10' ? '2026-09' : '2026-10';
      rerender(<FreshCreditCardDetail card={eomCard} plans={[]} spendRefreshKey={1} spendSavedMonth={otherMonth} spendSavedItemId="si_x" />);
      await freshWaitFor(() => expect(freshScreen.getByRole('heading', { name: new RegExp(`รายการไม่ผ่อน`) })).toHaveFocus());
      expect(document.activeElement).not.toBe(document.body);
    } finally {
      // this test's render tree comes from a module registry reset above (its own @testing-library/react/pure
      // instance), so the outer registry's normal afterEach auto-cleanup never sees it — clean it up manually
      // to avoid leaking DOM nodes into the tests that run after this one.
      rtl.cleanup();
    }
  });
});

describe('AC-CD32 card switch (DD-8)', () => {
  beforeEach(() => freeze('2026-11-05T09:00:00'));

  it('a different card.id resets the month to the calendar-month cycle', () => {
    const { rerender } = render(<CreditCardDetail card={card} plans={[]} />);
    expect(shownMonth()).toBe('2026-11');
    fireEvent.click(screen.getByRole('button', { name: /เดือนก่อนหน้า/ }));
    expect(shownMonth()).toBe('2026-10');
    rerender(<CreditCardDetail card={eomCard} plans={[]} />);
    expect(shownMonth()).toBe('2026-11');
  });

  it('the same card with a new object identity (loadData refresh) keeps the navigated month', () => {
    const { rerender } = render(<CreditCardDetail card={eomCard} plans={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /เดือนก่อนหน้า/ }));
    expect(shownMonth()).toBe('2026-10');
    rerender(<CreditCardDetail card={{ ...eomCard }} plans={[]} />);
    expect(shownMonth()).toBe('2026-10');
  });

  it('monthTouched resets with the card: after navigating on card A, card B adds with the calendar month again', () => {
    const onAddPlanForCard = jest.fn();
    const { rerender } = render(<CreditCardDetail card={eomCard} plans={[]} onAddPlanForCard={onAddPlanForCard} />);
    fireEvent.click(screen.getByRole('button', { name: /เดือนก่อนหน้า/ }));
    fireEvent.click(screen.getByRole('button', { name: 'เพิ่มรายจ่าย' }));
    expect(onAddPlanForCard).toHaveBeenLastCalledWith(eomCard, '2026-10');
    rerender(<CreditCardDetail card={card} plans={[]} onAddPlanForCard={onAddPlanForCard} />);
    fireEvent.click(screen.getByRole('button', { name: 'เพิ่มรายจ่าย' }));
    expect(onAddPlanForCard).toHaveBeenLastCalledWith(card, '2026-11');
  });

  it('s-1: card A -> no card -> card B resets the month and monthTouched', () => {
    const onAddPlanForCard = jest.fn();
    const { rerender } = render(<CreditCardDetail card={eomCard} plans={[]} onAddPlanForCard={onAddPlanForCard} />);
    fireEvent.click(screen.getByRole('button', { name: /เดือนก่อนหน้า/ }));
    expect(shownMonth()).toBe('2026-10');
    rerender(<CreditCardDetail card={null} plans={[]} onAddPlanForCard={onAddPlanForCard} />);
    rerender(<CreditCardDetail card={card} plans={[]} onAddPlanForCard={onAddPlanForCard} />);
    expect(shownMonth()).toBe('2026-11');
    fireEvent.click(screen.getByRole('button', { name: 'เพิ่มรายจ่าย' }));
    expect(onAddPlanForCard).toHaveBeenLastCalledWith(card, '2026-11');
  });
});

describe('CM-AC-10: Krungsri T1 (statement 15 / due 4) at 2026-12-21', () => {
  beforeEach(() => freeze('2026-12-21T09:00:00'));

  it('opens on cycle 2026-12 with the badge; from 2026-11 the reset "รอบเดือนนี้" returns to 2026-12', () => {
    const t1 = { ...card, id: 'cc_e11f636c2aa0', name: 'Krungsri T1', statementDay: 15, dueDay: 4 };
    render(<CreditCardDetail card={t1} plans={[]} />);
    expect(shownMonth()).toBe('2026-12');
    expect(firstFetchedMonth()).toBe('2026-12');
    expect(screen.getByText('รอบบิลเดือนนี้')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /เดือนก่อนหน้า/ }));
    expect(shownMonth()).toBe('2026-11');
    const reset = screen.getByRole('button', { name: 'กลับไปรอบบิลเดือนนี้ (ธ.ค. 2569)' });
    expect(reset).toHaveTextContent('รอบเดือนนี้');
    fireEvent.click(reset);
    expect(shownMonth()).toBe('2026-12');
  });
});
