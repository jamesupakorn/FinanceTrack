import {
  THEME_PREFERENCE_KEY,
  getThemePreference,
  setThemePreference,
  subscribeThemePreference
} from '../../../../src/shared/utils/frontend/themePreference';

// AC-WR-36 / Interfaces §6. The inline pre-paint script in `pages/_document.tsx` duplicates the
// read half of `getThemePreference` by hand (it cannot import this module pre-hydration) and must
// read the same literal localStorage key. This test locks the constant's value so the two copies
// cannot silently drift apart.
describe('THEME_PREFERENCE_KEY', () => {
  it('is the literal string the pre-paint script in pages/_document.tsx also reads', () => {
    expect(THEME_PREFERENCE_KEY).toBe('theme-preference');
  });
});

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe('getThemePreference', () => {
  it('returns "system" when nothing is stored', () => {
    expect(getThemePreference()).toBe('system');
  });

  it('returns "system" for an invalid stored value', () => {
    window.localStorage.setItem(THEME_PREFERENCE_KEY, 'solarized');
    expect(getThemePreference()).toBe('system');
  });

  it('returns the stored value for "light"', () => {
    window.localStorage.setItem(THEME_PREFERENCE_KEY, 'light');
    expect(getThemePreference()).toBe('light');
  });

  it('returns the stored value for "dark"', () => {
    window.localStorage.setItem(THEME_PREFERENCE_KEY, 'dark');
    expect(getThemePreference()).toBe('dark');
  });

  it('falls back to "system" when localStorage.getItem throws (E19)', () => {
    const spy = jest.spyOn(window.localStorage.__proto__, 'getItem').mockImplementation(() => {
      throw new Error('disabled');
    });
    expect(getThemePreference()).toBe('system');
    spy.mockRestore();
  });
});

describe('setThemePreference', () => {
  it('writes "light" to localStorage and sets data-theme', () => {
    setThemePreference('light');
    expect(window.localStorage.getItem(THEME_PREFERENCE_KEY)).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('writes "dark" to localStorage and sets data-theme', () => {
    setThemePreference('dark');
    expect(window.localStorage.getItem(THEME_PREFERENCE_KEY)).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('writes "system" to localStorage and clears data-theme', () => {
    document.documentElement.dataset.theme = 'dark';
    setThemePreference('system');
    expect(window.localStorage.getItem(THEME_PREFERENCE_KEY)).toBe('system');
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('does not throw when localStorage.setItem throws, reports failure, and reverts data-theme to system (E19)', () => {
    const spy = jest.spyOn(window.localStorage.__proto__, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    let result: boolean | undefined;
    expect(() => {
      result = setThemePreference('dark');
    }).not.toThrow();
    // Persistence failed, so nothing was actually stored: the caller must be told the write did
    // not succeed, and data-theme must re-derive from reality (getThemePreference() -> 'system',
    // i.e. the attribute is absent) instead of the requested-but-unsaved 'dark' value.
    expect(result).toBe(false);
    expect(document.documentElement.dataset.theme).toBeUndefined();
    spy.mockRestore();
  });

  it('returns true when the write succeeds', () => {
    expect(setThemePreference('light')).toBe(true);
    expect(setThemePreference('system')).toBe(true);
  });
});

describe('subscribeThemePreference', () => {
  it('fires on a "storage" event for the theme-preference key (cross-tab, E20)', () => {
    const cb = jest.fn();
    const unsubscribe = subscribeThemePreference(cb);

    window.localStorage.setItem(THEME_PREFERENCE_KEY, 'dark');
    window.dispatchEvent(
      new StorageEvent('storage', { key: THEME_PREFERENCE_KEY, newValue: 'dark' })
    );

    expect(cb).toHaveBeenCalledWith('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    unsubscribe();
  });

  it('ignores "storage" events for unrelated keys', () => {
    const cb = jest.fn();
    const unsubscribe = subscribeThemePreference(cb);

    window.dispatchEvent(new StorageEvent('storage', { key: 'some-other-key', newValue: 'x' }));

    expect(cb).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('stops firing after unsubscribe', () => {
    const cb = jest.fn();
    const unsubscribe = subscribeThemePreference(cb);
    unsubscribe();

    window.localStorage.setItem(THEME_PREFERENCE_KEY, 'light');
    window.dispatchEvent(
      new StorageEvent('storage', { key: THEME_PREFERENCE_KEY, newValue: 'light' })
    );

    expect(cb).not.toHaveBeenCalled();
  });
});
