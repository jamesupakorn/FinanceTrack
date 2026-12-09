import { render } from '@testing-library/react';
import { Icons, type IconKey } from '../../src/frontend/components/Icons';

// 26 คีย์เดิมที่ต้องคงชื่อไว้ (AC-WR-12)
const EXISTING_KEYS: IconKey[] = [
  'Message', 'Lock', 'Sun', 'Moon', 'DollarSign', 'TrendingUp', 'Wallet', 'Home',
  'CreditCard', 'PiggyBank', 'BarChart', 'TrendingDown', 'Plus', 'Save', 'Trash',
  'Edit', 'Settings', 'MoreHorizontal', 'ChevronDown', 'Check', 'Target', 'Calendar',
  'ChevronLeft', 'ChevronRight', 'X', 'AlertTriangle',
];

// 15 คีย์ใหม่ (AC-WR-12)
const NEW_KEYS: IconKey[] = [
  'ArrowDown', 'ArrowUp', 'CheckCircle', 'XCircle', 'Circle', 'Eye', 'EyeSlash',
  'PencilSimple', 'Confetti', 'ShieldCheck', 'AirplaneTilt', 'BookOpen', 'Car',
  'FirstAidKit', 'ChevronUp',
];

const ALL_KEYS = [...EXISTING_KEYS, ...NEW_KEYS];

describe('Icons facade', () => {
  it('has exactly the 26 existing keys plus 15 new keys', () => {
    expect(EXISTING_KEYS).toHaveLength(26);
    expect(NEW_KEYS).toHaveLength(15);
    expect(Object.keys(Icons).sort()).toEqual([...ALL_KEYS].sort());
  });

  it.each(ALL_KEYS)('renders an <svg> for key "%s"', (key) => {
    const IconComponent = Icons[key];
    const { container } = render(<IconComponent />);
    const svg = container.querySelector('svg');
    expect(svg).toBeTruthy();
  });

  it.each(ALL_KEYS)('hides "%s" from assistive tech by default (no aria-label)', (key) => {
    const IconComponent = Icons[key];
    const { container } = render(<IconComponent />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).not.toHaveAttribute('role', 'img');
  });

  it.each(ALL_KEYS)('exposes "%s" as an accessible image when aria-label is set', (key) => {
    const IconComponent = Icons[key];
    const label = `ป้ายทดสอบ ${key}`;
    const { container } = render(<IconComponent aria-label={label} />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('role', 'img');
    expect(svg).toHaveAttribute('aria-label', label);
    expect(svg).not.toHaveAttribute('aria-hidden');
  });
});
