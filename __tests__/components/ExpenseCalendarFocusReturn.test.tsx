/**
 * Focus return when the expense calendar closes: Layout records the clicked opener and the real
 * ExpenseCalendarModal restores it (independent of click-focus behavior / effect order).
 * Layout.test.tsx mocks the modal, so this file uses the real one.
 */
import { createRef } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import Layout from '../../src/frontend/components/Layout';
import ExpenseCalendarModal from '../../src/frontend/components/ExpenseCalendarModal';
import { expenseAPI, creditCardAPI } from '../../src/shared/utils/frontend/apiUtils';
import { __resetOverlayHistoryForTests } from '../../src/shared/utils/frontend/overlayHistory';
import { createOverlayHistoryHarness, type OverlayHistoryHarness } from '../helpers/overlayHistoryHarness';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => {
  const actual = jest.requireActual('../../src/shared/utils/frontend/apiUtils');
  return {
    ...actual,
    expenseAPI: { getAll: jest.fn() },
    creditCardAPI: { getCards: jest.fn(), getPlans: jest.fn(), setInstallmentPaid: jest.fn(), setRevolvingAction: jest.fn(), getRevolving: jest.fn() }
  };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let currentRouter: any;
jest.mock('next/router', () => ({ useRouter: () => currentRouter }));
jest.mock('../../src/frontend/contexts/SessionContext', () => ({
  useSession: () => ({ currentUser: { id: 'u-focus' }, isReady: true, logout: jest.fn() })
}));

let h: OverlayHistoryHarness | null = null;

beforeEach(() => {
  jest.useFakeTimers();
  h = createOverlayHistoryHarness({});
  currentRouter = { ...h.router, pathname: h.router.asPath, query: {}, isReady: true, push: jest.fn() };
  jest.mocked(expenseAPI.getAll).mockResolvedValue({ months: {} });
  jest.mocked(creditCardAPI.getCards).mockResolvedValue({ cards: [] });
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [] });
});

afterEach(() => {
  h?.cleanup();
  h = null;
  __resetOverlayHistoryForTests();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function flush() {
  await act(async () => { jest.advanceTimersByTime(100); });
}

describe('Layout + real ExpenseCalendarModal focus return', () => {
  it('returns focus to the clicked bottom-nav calendar button even though click left focus on body', async () => {
    render(<Layout activeNav="dashboard" title="D" />);
    const opener = within(screen.getAllByRole('navigation', { name: 'เมนูหลัก' })[1]).getByRole('button', { name: 'ปฏิทิน' });
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(opener); // fireEvent does not focus the button, like a Safari click
    await flush();
    expect(screen.getByRole('dialog', { name: 'ปฏิทินค่าใช้จ่าย' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ปิด' }));
    await flush();
    expect(screen.queryByRole('dialog', { name: 'ปฏิทินค่าใช้จ่าย' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(opener);
  });

  it('closing the sheet with Escape still returns focus to the "เพิ่มเติม" button (sheet cleanup unchanged)', async () => {
    render(<Layout activeNav="dashboard" title="D" />);
    const more = screen.getByRole('button', { name: 'เพิ่มเติม' });
    fireEvent.click(more);
    expect(screen.getByRole('dialog', { name: 'เมนูเพิ่มเติม' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await flush();
    expect(document.activeElement).toBe(more);
  });

  it('falls back to the visible calendar nav button when the recorded opener is hidden', async () => {
    render(<Layout activeNav="dashboard" title="D" />);
    const navs = screen.getAllByRole('navigation', { name: 'เมนูหลัก' });
    const sidebarBtn = within(navs[0]).getByRole('button', { name: 'ปฏิทิน' });
    const bottomBtn = within(navs[1]).getByRole('button', { name: 'ปฏิทิน' });
    fireEvent.click(sidebarBtn);
    await flush();
    // resize across lg: sidebar hidden, bottom nav shown
    navs[0].style.display = 'none';
    fireEvent.click(screen.getByRole('button', { name: 'ปิด' }));
    await flush();
    expect(document.activeElement).toBe(bottomBtn);
  });
});

describe('ExpenseCalendarModal returnFocusRef', () => {
  it('prefers returnFocusRef over document.activeElement', async () => {
    const opener = document.createElement('button');
    const other = document.createElement('button');
    document.body.append(opener, other);
    other.focus();
    const ref = createRef<HTMLElement>() as { current: HTMLElement | null };
    ref.current = opener;
    const { rerender } = render(<ExpenseCalendarModal open={false} returnFocusRef={ref} />);
    rerender(<ExpenseCalendarModal open returnFocusRef={ref} />);
    await flush();
    rerender(<ExpenseCalendarModal open={false} returnFocusRef={ref} />);
    expect(document.activeElement).toBe(opener);
    opener.remove(); other.remove();
  });

  it('does not throw when the opener is disconnected and there is no fallback', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    const ref = { current: opener as HTMLElement | null };
    const { rerender } = render(<ExpenseCalendarModal open={false} returnFocusRef={ref} />);
    rerender(<ExpenseCalendarModal open returnFocusRef={ref} />);
    await flush();
    opener.remove();
    expect(() => rerender(<ExpenseCalendarModal open={false} returnFocusRef={ref} />)).not.toThrow();
  });
});
