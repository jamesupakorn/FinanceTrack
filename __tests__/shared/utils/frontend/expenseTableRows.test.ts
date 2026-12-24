import {
  DEFAULT_EXPENSE_KEY_ORDER,
  DEFAULT_EXPENSE_LABEL_MAP,
  expenseFieldsOf,
  getPreviousMonthKey,
  getRowCycleMonth,
  cardRowTypeLabel,
  type ExpenseRow
} from '../../../../src/shared/utils/frontend/expenseTableRows';
import { DEFAULT_EXPENSE_ITEMS } from '../../../../src/shared/utils/frontend/numberUtils';
import { CARD_TYPE_LABELS } from '../../../../src/shared/utils/creditCardUtils';

const row = (extra: Record<string, unknown> = {}): ExpenseRow => ({ key: 'k', name: 'n', ...extra } as unknown as ExpenseRow);

describe('getPreviousMonthKey', () => {
  test.each([
    ['2026-08', '2026-07'],
    ['2026-01', '2025-12'],
    ['2026-12', '2026-11'],
    [null, null],
    [undefined, null],
    ['', null],
    ['2026-13', null],
    ['2026-00', null],
    ['2026-1', null],
    ['abcd-ef', null]
  ])('%p -> %p', (input, expected) => {
    expect(getPreviousMonthKey(input as string | null | undefined)).toBe(expected);
  });
});

describe('getRowCycleMonth', () => {
  test('valid value is returned', () => {
    expect(getRowCycleMonth({ cycleMonth: '2026-09' })).toBe('2026-09');
  });
  test.each([['2026-13'], ['2026-1'], [202609], [undefined]])('invalid cycleMonth %p -> null', value => {
    expect(getRowCycleMonth({ cycleMonth: value })).toBeNull();
  });
  test('missing/null row -> null', () => {
    expect(getRowCycleMonth({})).toBeNull();
    expect(getRowCycleMonth(null)).toBeNull();
    expect(getRowCycleMonth(undefined)).toBeNull();
  });
});

describe('expenseFieldsOf', () => {
  test('excludes paid and keeps the editable signature', () => {
    expect(expenseFieldsOf(row({ actual: '5', account: 'A', dueDay: 3, paid: true }))).toEqual({ name: 'n', actual: '5', account: 'A', dueDay: 3 });
  });
  test('maps missing fields to empty string', () => {
    expect(expenseFieldsOf({} as ExpenseRow)).toEqual({ name: '', actual: '', account: '', dueDay: '' });
  });
});

describe('cardRowTypeLabel', () => {
  test.each(Object.keys(CARD_TYPE_LABELS))('%s', type => {
    expect(cardRowTypeLabel(row({ cardType: type }))).toBe(CARD_TYPE_LABELS[type as keyof typeof CARD_TYPE_LABELS].label);
  });
  test('unknown or missing cardType falls back to credit card', () => {
    expect(cardRowTypeLabel(row({ cardType: 'weird' }))).toBe(CARD_TYPE_LABELS.credit_card.label);
    expect(cardRowTypeLabel(row())).toBe(CARD_TYPE_LABELS.credit_card.label);
  });
});

describe('default key constants', () => {
  test('equal projections of DEFAULT_EXPENSE_ITEMS', () => {
    expect(DEFAULT_EXPENSE_KEY_ORDER).toEqual(DEFAULT_EXPENSE_ITEMS.map(i => i.key));
    expect(DEFAULT_EXPENSE_LABEL_MAP).toEqual(Object.fromEntries(DEFAULT_EXPENSE_ITEMS.map(i => [i.key, i.label])));
  });
});
