import { deriveRowView, type InstallmentMetadata } from '../../../../src/shared/utils/frontend/expenseRowView';
import { DEFAULT_EXPENSE_LABEL_MAP, type ExpenseRow } from '../../../../src/shared/utils/frontend/expenseTableRows';
import { describeDueTiming } from '../../../../src/shared/utils/frontend/expenseDueText';
import { parseToNumber } from '../../../../src/shared/utils/frontend/numberUtils';
import { isCreditCardRowKey, isLoanCardType } from '../../../../src/shared/utils/creditCardUtils';
import { isSavingsLoanRepaymentRowKey } from '../../../../src/shared/utils/savingsLedger';
import type { MonthKey } from '../../../../src/shared/types/domain';

const asRow = (row: Record<string, unknown>): ExpenseRow => row as unknown as ExpenseRow;

// Guard: if TZ is requested but silently ignored (Windows shells), fail loudly instead of running in one zone twice.
describe('timezone guard', () => {
  const EXPECTED_OFFSET: Record<string, number> = { UTC: 0, 'Asia/Bangkok': -420 };
  const requested = process.env.TZ;
  test(`getTimezoneOffset matches TZ=${requested ?? '(unset)'}`, () => {
    if (!requested) return;
    expect(EXPECTED_OFFSET).toHaveProperty([requested]);
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(EXPECTED_OFFSET[requested]);
  });
});

const CCR = 'ccr_000000000001';
const CCI = 'cci_000000000001_01';
const SLR = 'slr_0123456789abcdef01234567';
const SLR_BAD = 'slr_x';

// เวลาปลอมใช้ local constructor เท่านั้น เพื่อให้ผลเหมือนกันทุก TZ
const CLOCKS: Array<[string, Date]> = [
  ['2026-10-20 noon', new Date(2026, 9, 20, 12, 0, 0)],
  ['2028-02-29 morning', new Date(2028, 1, 29, 6, 30, 0)]
];

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const ctx = (overrides: Partial<{ bankAccounts: string[]; selectedMonth: MonthKey | null | undefined; installmentMeta: Record<string, InstallmentMetadata> }> = {}) => ({
  bankAccounts: [] as string[],
  selectedMonth: '2026-10' as MonthKey | null | undefined,
  installmentMeta: {} as Record<string, InstallmentMetadata>,
  ...overrides
});

describe('deriveRowView unit cases', () => {
  beforeEach(() => jest.setSystemTime(new Date(2026, 9, 20, 12, 0, 0)));

  test.each([
    [true, true],
    ['true', true],
    [false, false],
    ['false', false],
    [undefined, false]
  ])('paid %p -> %p', (paid, expected) => {
    expect(deriveRowView('house', asRow({ paid }), ctx()).paid).toBe(expected);
  });

  test('displayName: set, cleared stays empty, default key fallback, custom key fallback', () => {
    expect(deriveRowView('house', asRow({ name: 'บ้านเช่า' }), ctx()).displayName).toBe('บ้านเช่า');
    expect(deriveRowView('house', asRow({ name: '' }), ctx()).displayName).toBe('');
    const defaultKey = Object.keys(DEFAULT_EXPENSE_LABEL_MAP)[0];
    expect(deriveRowView(defaultKey, asRow({}), ctx()).displayName).toBe(DEFAULT_EXPENSE_LABEL_MAP[defaultKey]);
    expect(deriveRowView('custom_zzz', asRow({}), ctx()).displayName).toBe('รายการใหม่');
  });

  test('selectedAccount: set, untrimmed, blank with accounts, blank without accounts', () => {
    expect(deriveRowView('x', asRow({ account: 'กสิกร' }), ctx()).selectedAccount).toBe('กสิกร');
    expect(deriveRowView('x', asRow({ account: ' กสิกร ' }), ctx()).selectedAccount).toBe(' กสิกร ');
    expect(deriveRowView('x', asRow({ account: '   ' }), ctx({ bankAccounts: ['กรุงศรี', 'ออมสิน'] })).selectedAccount).toBe('กรุงศรี');
    expect(deriveRowView('x', asRow({}), ctx({ bankAccounts: ['กรุงศรี'] })).selectedAccount).toBe('กรุงศรี');
    expect(deriveRowView('x', asRow({ account: '' }), ctx()).selectedAccount).toBe('ไม่ระบุบัญชี');
  });

  test('row kinds', () => {
    const kinds = (key: string) => {
      const v = deriveRowView(key, asRow({}), ctx());
      return [v.isCreditCardRow, v.isRepaymentRow];
    };
    expect(kinds(CCR)).toEqual([true, false]);
    expect(kinds(CCI)).toEqual([true, false]);
    expect(kinds(SLR)).toEqual([false, true]);
    expect(kinds(SLR_BAD)).toEqual([false, false]);
    expect(kinds('custom_zzz')).toEqual([false, false]);
  });

  test('meta is the same reference, or undefined when absent', () => {
    const meta: InstallmentMetadata = { key: CCI, cardId: 'c1', cardName: 'บัตร', cardType: 'credit_card' };
    expect(deriveRowView(CCI, asRow({}), ctx({ installmentMeta: { [CCI]: meta } })).meta).toBe(meta);
    expect(deriveRowView(CCI, asRow({}), ctx()).meta).toBeUndefined();
  });

  test('isLoanRow follows meta.cardType', () => {
    const loan = (cardType: unknown) => deriveRowView(CCI, asRow({}), ctx({ installmentMeta: { [CCI]: { key: CCI, cardId: 'c', cardName: 'n', cardType } } })).isLoanRow;
    expect(loan('home_loan')).toBe(true);
    expect(loan('personal_loan')).toBe(true);
    expect(loan('credit_card')).toBe(false);
    expect(deriveRowView(CCI, asRow({}), ctx()).isLoanRow).toBe(false);
  });

  test('dueInfo reads the faked clock for an unpaid row with an amount', () => {
    const view = deriveRowView('house', asRow({ actual: '1,000', dueDay: '25' }), ctx());
    expect(view.dueInfo.status).toBe('dueSoon');
    expect(view.dueInfo.diffDays).toBe(5);
    expect(view.dueInfo.badge).toBe('อีก 5 วัน');
  });
});

// Parity oracle: 8 บรรทัดเดิมจาก ExpenseTable.tsx (b083bcf) คัดลอกตรงตัว — ห้ามแก้ให้ตรงกับ helper
const legacy = (
  item: string,
  row: ExpenseRow,
  bankAccounts: string[],
  selectedMonth: MonthKey | null | undefined,
  installmentMeta: Record<string, InstallmentMetadata>
) => {
  const paid = row.paid === true || row.paid === 'true';
  const displayName = row.name ?? DEFAULT_EXPENSE_LABEL_MAP[item] ?? 'รายการใหม่';
  const selectedAccount = typeof row.account === 'string' && row.account.trim().length > 0 ? row.account : bankAccounts[0] || 'ไม่ระบุบัญชี';
  const dueInfo = describeDueTiming(row, paid, selectedMonth, parseToNumber(row.actual));
  const isCreditCardRow = isCreditCardRowKey(item);
  const isRepaymentRow = isSavingsLoanRepaymentRowKey(item);
  const meta = installmentMeta[item];
  const isLoanRow = isLoanCardType(meta?.cardType);
  return { paid, displayName, selectedAccount, dueInfo, isCreditCardRow, isRepaymentRow, meta, isLoanRow };
};

const META: Record<string, InstallmentMetadata> = {
  [CCI]: { key: CCI, cardId: 'c1', cardName: 'สินเชื่อบ้าน', cardType: 'home_loan' },
  [CCR]: { key: CCR, cardId: 'c2', cardName: 'บัตร', cardType: 'credit_card' },
  loan_custom: { key: 'loan_custom', cardId: 'c3', cardName: 'ส่วนตัว', cardType: 'personal_loan' }
};

const ROWS: Array<[string, ExpenseRow]> = [
  ['house', asRow({ name: 'บ้าน', actual: '1,000', account: 'กรุงศรี', paid: false, dueDay: '25' })],
  ['house', asRow({ actual: '0', paid: false, dueDay: '5' })],
  ['custom_a', asRow({ name: '', actual: 1500, account: ' ', paid: 'false', dueDay: 'EOM' })],
  ['custom_b', asRow({ actual: '', paid: true, dueDay: '31', account: 'ออมสิน' })],
  ['custom_c', asRow({ name: 'ค่าเน็ต', actual: '299', paid: 'true', dueDay: '1' })],
  ['custom_d', asRow({ actual: '1,000', paid: undefined, dueDay: '29' })],
  ['custom_e', asRow({ actual: '50', paid: false, dueDay: '20', resolvedDueDate: '2026-11-03' })],
  [CCR, asRow({ name: 'บัตร A', actual: '2,000', paid: false, dueDay: '10', resolvedDueDate: '2026-11-10', cardType: 'credit_card' })],
  [CCI, asRow({ actual: '4,500', paid: false, dueDay: '15', resolvedDueDate: '2026-10-15' })],
  [SLR, asRow({ name: 'คืนเงินกู้', actual: '700', paid: true, dueDay: '12', resolvedDueDate: '2026-10-12' })],
  [SLR_BAD, asRow({ actual: '700', paid: false, dueDay: '12', resolvedDueDate: '2026-02-30' })],
  ['loan_custom', asRow({ actual: '3,000', paid: false, dueDay: '8' })]
];

const MONTHS: Array<MonthKey | null | undefined> = ['2026-10', '2026-01', '2028-02', null, '2026-13' as MonthKey];
const ACCOUNT_LISTS: string[][] = [[], ['กรุงศรี']];

describe('deriveRowView parity with the legacy inline derivation', () => {
  test.each(CLOCKS)('clock %s', (_label, now) => {
    jest.setSystemTime(now);
    let compared = 0;
    for (const [item, row] of ROWS) {
      for (const month of MONTHS) {
        for (const accounts of ACCOUNT_LISTS) {
          const actual = deriveRowView(item, row, { bankAccounts: accounts, selectedMonth: month, installmentMeta: META });
          const expected = legacy(item, row, accounts, month, META);
          expect(actual).toEqual(expected);
          compared += 1;
        }
      }
    }
    expect(compared).toBe(ROWS.length * MONTHS.length * ACCOUNT_LISTS.length);
  });
});
