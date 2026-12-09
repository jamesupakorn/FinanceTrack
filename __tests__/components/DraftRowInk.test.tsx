/**
 * Draft ink (warm-redesign D6, UX_SPEC §5.2) — AC-WR-27. One parametrised-by-surface file
 * covering the five K17 surfaces: a freshly loaded (saved) row renders no draft ink; editing an
 * editable field renders the dashed rule + the "ยังไม่ได้บันทึก" chip; `cci_`/`ccr_` derived rows
 * on /expense never render it, no matter what else on the page is edited (E9).
 *
 * jsdom has no real CSS media queries, so every component renders both its md+ table row and its
 * base-tier card for the same item at once — every assertion below accounts for that duplication
 * with getAllByText/queryAllByText instead of a singular query.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import IncomeTable from '../../src/frontend/components/IncomeTable';
import ExpenseTable from '../../src/frontend/components/ExpenseTable';
import DailyExpenseTable from '../../src/frontend/components/DailyExpenseTable';
import SavingsTable from '../../src/frontend/components/SavingsTable';
import InvestmentTable from '../../src/frontend/components/InvestmentTable';
import { incomeAPI, salaryAPI, expenseAPI, creditCardAPI, dailyExpenseAPI, savingsAPI, savingsGoalsAPI, investmentAPI } from '../../src/shared/utils/frontend/apiUtils';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  incomeAPI: { getByMonth: jest.fn(), save: jest.fn() },
  salaryAPI: { getByMonth: jest.fn() },
  expenseAPI: { getByMonth: jest.fn(), setPaid: jest.fn(), save: jest.fn() },
  creditCardAPI: { getMonthInstallments: jest.fn(), getRevolving: jest.fn() },
  dailyExpenseAPI: { getByMonth: jest.fn(), save: jest.fn() },
  savingsAPI: { getByMonth: jest.fn(), saveList: jest.fn() },
  savingsGoalsAPI: { getAll: jest.fn() },
  investmentAPI: { getByMonth: jest.fn(), getAll: jest.fn(), saveList: jest.fn() },
  withCsrfHeaders: (h: unknown) => h,
}));
jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/frontend/contexts/SessionContext', () => {
  const session = { currentUser: { id: 'u1', bankAccounts: ['กรุงศรี'] } };
  return { useSession: () => session };
});

const CHIP_TEXT = 'ยังไม่ได้บันทึก';
const MONTH = '2026-08';

beforeEach(() => {
  jest.clearAllMocks();
  Element.prototype.scrollIntoView = jest.fn();
});

describe('AC-WR-27 draft ink — /workspace/income (IncomeTable)', () => {
  it('a loaded (saved) custom row has no chip; editing its amount shows the chip', async () => {
    jest.mocked(incomeAPI).getByMonth.mockResolvedValue({ custom_1: 1000, __labels: { custom_1: 'โบนัส' } });
    jest.mocked(salaryAPI).getByMonth.mockResolvedValue({});

    render(<IncomeTable selectedMonth={MONTH} />);
    await screen.findAllByDisplayValue('โบนัส');
    expect(screen.queryAllByText(CHIP_TEXT)).toHaveLength(0);

    const amountInputs = screen.getAllByDisplayValue('1,000.00');
    fireEvent.change(amountInputs[0], { target: { value: '1500' } });

    await waitFor(() => expect(screen.getAllByText(CHIP_TEXT).length).toBeGreaterThan(0));
  });
});

describe('AC-WR-27 draft ink — /expense (ExpenseTable), ordinary rows vs cci_/ccr_ derived rows', () => {
  it('editing an ordinary row shows the chip; the derived card row never shows it', async () => {
    const breakdown = {
      installments: [{ key: 'cci_000000000001_01', name: 'งวด 1', amount: 300, paid: false }],
      installmentTotal: 300,
      revolving: null
    };
    jest.mocked(expenseAPI).getByMonth.mockResolvedValue({
      coffee: { name: 'กาแฟ', actual: 50, account: 'กรุงศรี', paid: false, dueDay: 'EOM' },
      ccr_000000000001: { name: 'ยอดบัตร KTC', actual: 300, paid: false, dueDay: 5, account: 'กรุงศรี', derived: true, breakdown }
    } as never);
    jest.mocked(creditCardAPI).getMonthInstallments.mockResolvedValue([] as never);
    jest.mocked(creditCardAPI).getRevolving.mockResolvedValue({ cycles: [] } as never);

    render(<ExpenseTable selectedMonth={MONTH} />);
    await waitFor(() => expect(document.querySelector('[data-expense-key="coffee"]')).not.toBeNull());
    expect(screen.queryAllByText(CHIP_TEXT)).toHaveLength(0);

    const coffeeRows = Array.from(document.querySelectorAll('[data-expense-key="coffee"]'));
    const nameInputs = coffeeRows.flatMap(node => Array.from(node.querySelectorAll('input[placeholder="ชื่อรายการ"]'))) as HTMLInputElement[];
    fireEvent.change(nameInputs[0], { target: { value: 'กาแฟเย็น' } });

    await waitFor(() => expect(screen.getAllByText(CHIP_TEXT).length).toBeGreaterThan(0));

    // the derived ccr_ row must never carry the chip, even while another row on the same page is draft (E9)
    const cardRows = Array.from(document.querySelectorAll('[data-expense-key="ccr_000000000001"]'));
    cardRows.forEach(node => expect(node.textContent).not.toContain(CHIP_TEXT));
  });
});

describe('AC-WR-27 draft ink — /daily (DailyExpenseTable)', () => {
  it('editing a loaded item shows the chip; the freshly loaded list shows none', async () => {
    jest.mocked(dailyExpenseAPI).getByMonth.mockResolvedValue({
      items: [{ id: 'd1', category: 'misc', name: 'ของกิน', amount: '100' }]
    } as never);

    render(<DailyExpenseTable selectedMonth={MONTH} />);
    await screen.findAllByDisplayValue('ของกิน');
    expect(screen.queryAllByText(CHIP_TEXT)).toHaveLength(0);

    const amountInputs = screen.getAllByDisplayValue('100');
    fireEvent.change(amountInputs[0], { target: { value: '150' } });

    await waitFor(() => expect(screen.getAllByText(CHIP_TEXT).length).toBeGreaterThan(0));
  });
});

describe('AC-WR-27 draft ink — /savings (SavingsTable)', () => {
  it('editing a loaded item shows the chip; the freshly loaded list shows none', async () => {
    jest.mocked(savingsAPI).getByMonth.mockResolvedValue({
      savings_list: [{ id: 's1', savings_type: 'กองทุนสำรอง', savings_amount: 1000 }]
    } as never);
    jest.mocked(savingsGoalsAPI).getAll.mockResolvedValue({ goals: [] } as never);

    render(<SavingsTable selectedMonth={MONTH} />);
    await screen.findAllByDisplayValue('1,000.00');
    expect(screen.queryAllByText(CHIP_TEXT)).toHaveLength(0);

    const amountInputs = screen.getAllByDisplayValue('1,000.00');
    fireEvent.change(amountInputs[0], { target: { value: '2000' } });

    await waitFor(() => expect(screen.getAllByText(CHIP_TEXT).length).toBeGreaterThan(0));
  });
});

describe('AC-WR-27 draft ink — /savings/investment (InvestmentTable)', () => {
  it('editing a loaded item shows the chip; the freshly loaded list shows none', async () => {
    jest.mocked(investmentAPI).getByMonth.mockResolvedValue([
      { id: 'i1', name: 'หุ้น A', percent: '50', amount: '' }
    ] as never);

    render(<InvestmentTable selectedMonth={MONTH} />);
    await screen.findAllByDisplayValue('หุ้น A');
    expect(screen.queryAllByText(CHIP_TEXT)).toHaveLength(0);

    const percentInputs = screen.getAllByDisplayValue('50');
    fireEvent.change(percentInputs[0], { target: { value: '60' } });

    await waitFor(() => expect(screen.getAllByText(CHIP_TEXT).length).toBeGreaterThan(0));
  });
});
