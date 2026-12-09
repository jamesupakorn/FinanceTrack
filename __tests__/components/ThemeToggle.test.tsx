import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ThemeToggle from '../../src/frontend/components/ThemeToggle';
import { THEME_PREFERENCE_KEY } from '../../src/shared/utils/frontend/themePreference';

// AC-WR-41: role="radiogroup" 3-way control, exact Thai labels, ≥44px segments, selected segment
// matches getThemePreference() on mount.
describe('ThemeToggle', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it('renders a radiogroup with the exact three labels', () => {
    render(<ThemeToggle />);
    const group = screen.getByRole('radiogroup', { name: 'ธีม' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'ตามระบบ' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'สว่าง' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'มืด' })).toBeInTheDocument();
  });

  it('defaults the selected segment to "ตามระบบ" when nothing is stored', () => {
    render(<ThemeToggle />);
    expect(screen.getByRole('radio', { name: 'ตามระบบ' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'สว่าง' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: 'มืด' })).toHaveAttribute('aria-checked', 'false');
  });

  it('selects the segment matching the stored preference on mount', async () => {
    window.localStorage.setItem(THEME_PREFERENCE_KEY, 'dark');
    render(<ThemeToggle />);
    expect(await screen.findByRole('radio', { name: 'มืด' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'ตามระบบ' })).toHaveAttribute('aria-checked', 'false');
  });

  it('uses a single tab stop and arrow keys to select and wrap between themes', async () => {
    window.localStorage.setItem(THEME_PREFERENCE_KEY, 'dark');
    const user = userEvent.setup();
    render(<><ThemeToggle /><button type="button">ถัดไป</button></>);
    const system = screen.getByRole('radio', { name: 'ตามระบบ' });
    const light = screen.getByRole('radio', { name: 'สว่าง' });
    const dark = screen.getByRole('radio', { name: 'มืด' });

    await user.tab();
    expect(dark).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(system).toHaveFocus();
    expect(system).toHaveAttribute('aria-checked', 'true');
    expect(window.localStorage.getItem(THEME_PREFERENCE_KEY)).toBe('system');
    expect(document.documentElement.dataset.theme).toBeUndefined();

    await user.keyboard('{ArrowLeft}');
    expect(dark).toHaveFocus();
    expect(dark).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowUp}');
    expect(light).toHaveFocus();
    expect(document.documentElement.dataset.theme).toBe('light');
    await user.keyboard('{ArrowDown}');
    expect(dark).toHaveFocus();
    expect(document.documentElement.dataset.theme).toBe('dark');
    await user.tab();
    expect(screen.getByRole('button', { name: 'ถัดไป' })).toHaveFocus();
  });

  it('returns keyboard focus to System when persisting an arrow-key selection fails', async () => {
    window.localStorage.setItem(THEME_PREFERENCE_KEY, 'dark');
    const user = userEvent.setup();
    const spy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      render(<ThemeToggle />);
      await user.tab();
      await user.keyboard('{ArrowUp}');
      const system = screen.getByRole('radio', { name: 'ตามระบบ' });
      expect(system).toHaveFocus();
      expect(system).toHaveAttribute('aria-checked', 'true');
      expect(system).toHaveAttribute('tabindex', '0');
      expect(document.documentElement.dataset.theme).toBeUndefined();
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  });

  it('every segment meets the 44px (K1) minimum touch target class', () => {
    render(<ThemeToggle />);
    for (const name of ['ตามระบบ', 'สว่าง', 'มืด']) {
      expect(screen.getByRole('radio', { name })).toHaveClass('min-h-11');
    }
  });

  it('clicking a segment persists the choice and sets data-theme', async () => {
    const user = userEvent.setup();
    render(<ThemeToggle />);
    await user.click(screen.getByRole('radio', { name: 'มืด' }));
    expect(window.localStorage.getItem(THEME_PREFERENCE_KEY)).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(screen.getByRole('radio', { name: 'มืด' })).toHaveAttribute('aria-checked', 'true');
  });

  it('switching back to "ตามระบบ" clears data-theme', async () => {
    const user = userEvent.setup();
    render(<ThemeToggle />);
    await user.click(screen.getByRole('radio', { name: 'สว่าง' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    await user.click(screen.getByRole('radio', { name: 'ตามระบบ' }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  // Regression (D1b-2, E19): a failed localStorage write (quota/private mode) must not leave the
  // control showing a selection that silently reverts on the next real read — it should show
  // "ตามระบบ" (the value getThemePreference() actually falls back to) right away instead.
  it('reverts the selected segment to "ตามระบบ" when the storage write fails (E19)', async () => {
    const user = userEvent.setup();
    const spy = jest.spyOn(window.localStorage.__proto__, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    render(<ThemeToggle />);
    await user.click(screen.getByRole('radio', { name: 'มืด' }));

    expect(window.localStorage.getItem(THEME_PREFERENCE_KEY)).toBeNull();
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(screen.getByRole('radio', { name: 'มืด' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: 'ตามระบบ' })).toHaveAttribute('aria-checked', 'true');

    spy.mockRestore();
  });

  it('reverts to System after a failed write even when a previous override is stored (E19)', async () => {
    window.localStorage.setItem(THEME_PREFERENCE_KEY, 'light');
    document.documentElement.dataset.theme = 'light';
    const user = userEvent.setup();
    const spy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      render(<ThemeToggle />);
      await user.click(screen.getByRole('radio', { name: 'มืด' }));

      expect(window.localStorage.getItem(THEME_PREFERENCE_KEY)).toBe('light');
      expect(document.documentElement.dataset.theme).toBeUndefined();
      expect(screen.getByRole('radio', { name: 'ตามระบบ' })).toHaveAttribute('aria-checked', 'true');
      expect(warn).toHaveBeenCalledWith('Unable to save theme preference; using the system theme.');

      spy.mockRestore();
      await user.click(screen.getByRole('radio', { name: 'มืด' }));
      expect(window.localStorage.getItem(THEME_PREFERENCE_KEY)).toBe('dark');
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(screen.getByRole('radio', { name: 'มืด' })).toHaveAttribute('aria-checked', 'true');
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  });
});
