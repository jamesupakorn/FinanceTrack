import { afterEach, describe, expect, it } from '@jest/globals';
import { render, screen, within } from '@testing-library/react';
import MonthComparison from '../../src/frontend/components/MonthComparison';
import { incomeAPI, expenseAPI, savingsAPI, dailyExpenseAPI } from '../../src/shared/utils/frontend/apiUtils';
import { formatMonthLabelTH } from '../../src/shared/utils/frontend/monthUtils';

// D7/UX_SPEC §6.6 + Interfaces §5 (AC-WR-30): one shared `maxChars` scale across the whole panel, not
// per-card/per-row. This file only asserts the shared-geometry rule — behaviour (deltas, failure
// isolation, MAX_MONTHS, etc.) is already covered by MonthComparison.test.tsx and is not re-asserted here.
jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  incomeAPI: { getAll: jest.fn() },
  expenseAPI: { getAll: jest.fn() },
  savingsAPI: { getAll: jest.fn() },
  dailyExpenseAPI: { getByMonth: jest.fn() },
}));

const mockedIncomeAPI = jest.mocked(incomeAPI);
const mockedExpenseAPI = jest.mocked(expenseAPI);
const mockedSavingsAPI = jest.mocked(savingsAPI);
const mockedDailyExpenseAPI = jest.mocked(dailyExpenseAPI);

afterEach(() => {
  jest.clearAllMocks();
});

// Three months, deliberately differing in figure length, plus one failed daily-expense fetch.
// -> SMALL (2026-03): totalIncome 9,000.00 / generalExpense 1,000.00 / dailyExpense 100.00 /
//    savings 500.00 / creditCard 0.00 / netCashFlow 7,400.00 — longest figure in this month is 8 chars.
// -> BIG (2026-02): totalIncome 500,000.00 / generalExpense 300,000.00 / dailyExpense FAILS (renders
//    "—") / savings 50,000.00 / creditCard 0.00 / netCashFlow 150,000.00 — longest figure is 10 chars
//    ("500,000.00"/"300,000.00"/"150,000.00"), the longest across the whole panel.
// -> OLD (2026-01): totalIncome 40,000.00 / generalExpense 22,000.00 / dailyExpense 2,500.00 /
//    savings 5,500.00 / creditCard 0.00 / netCashFlow 10,000.00 — longest figure is 9 chars.
// Panel-wide maxChars = 10 (from BIG), so every figure cell in every month/row must carry
// `minWidth: '10ch'`, including BIG's failed "—" dailyExpense cell.
const EXPECTED_MAX_CHARS = 10;

function mockThreeMonthsWithOneFailure() {
  mockedIncomeAPI.getAll.mockResolvedValue({
    months: {
      '2026-03': { salary: 9000, รวม: 9000 },
      '2026-02': { salary: 500000, รวม: 500000 },
      '2026-01': { salary: 40000, รวม: 40000 },
    },
  });
  mockedExpenseAPI.getAll.mockResolvedValue({
    months: {
      '2026-03': { rent: { actual: 1000, paid: true } },
      '2026-02': { rent: { actual: 300000, paid: true } },
      '2026-01': { rent: { actual: 22000, paid: true } },
    },
  });
  mockedSavingsAPI.getAll.mockResolvedValue({
    months: {
      '2026-03': { รวมเงินเก็บ: 500 },
      '2026-02': { รวมเงินเก็บ: 50000 },
      '2026-01': { รวมเงินเก็บ: 5500 },
    },
  });
  mockedDailyExpenseAPI.getByMonth.mockImplementation((month) => {
    if (month === '2026-03') return Promise.resolve({ totalMonthly: 100 });
    if (month === '2026-02') return Promise.reject(new Error('daily fetch down'));
    return Promise.resolve({ totalMonthly: 2500 });
  });
}

describe('MonthComparison — shared figure-column scale (AC-WR-30)', () => {
  it('gives every figure cell in the table (md+) the identical minWidth, including the failed-month "—" cell', async () => {
    mockThreeMonthsWithOneFailure();

    render(<MonthComparison />);
    const table = await screen.findByRole('table');
    const withinTable = within(table);

    const bodyRows = within(table).getAllByRole('row').slice(1); // drop the header row
    expect(bodyRows).toHaveLength(3);

    // Figure columns are the 6 <td>s between the month <th> and the trailing delta <td>.
    const figureCells = bodyRows.flatMap((row) => Array.from(row.querySelectorAll('td')).slice(0, 6));
    expect(figureCells.length).toBe(18); // 3 months * 6 figure columns

    figureCells.forEach((cell) => {
      expect(cell.style.minWidth).toBe(`${EXPECTED_MAX_CHARS}ch`);
      expect(cell.className).toContain('font-numeric');
      expect(cell.className).toContain('tabular-nums');
    });

    // The failed month's dailyExpense cell (3rd figure column) renders "—", right-aligned, in a cell
    // carrying the exact same shared width as every other figure cell — it never collapses the row.
    const bigRow = withinTable.getByText(formatMonthLabelTH('2026-02')).closest('tr')!;
    const bigDailyExpenseCell = bigRow.querySelectorAll('td')[2];
    expect(within(bigDailyExpenseCell).getByText('—')).toBeInTheDocument();
    expect(bigDailyExpenseCell.style.minWidth).toBe(`${EXPECTED_MAX_CHARS}ch`);
    expect(bigDailyExpenseCell.className).toContain('text-right');
  });

  it('gives every figure value in the card view (base tier) the identical minWidth, matching the table scale', async () => {
    mockThreeMonthsWithOneFailure();

    render(<MonthComparison />);
    await screen.findByRole('table');

    // Card headers are unique per month; walk up from each to the card container, then to its figure
    // value spans (the second child of each ComparisonRow div).
    const cardHeading = screen.getAllByText(formatMonthLabelTH('2026-03'))[1]; // [0]=table th, [1]=card header
    const card = cardHeading.closest('div.rounded-md')!;
    const cardsContainer = card.parentElement!;
    const cards = Array.from(cardsContainer.children) as HTMLElement[];
    expect(cards).toHaveLength(3);

    const figureValueCells = cards.flatMap((cardEl) => {
      const rows = Array.from(cardEl.querySelectorAll('div.flex.min-h-11'));
      return rows.map((row) => row.children[1] as HTMLElement);
    });
    expect(figureValueCells.length).toBe(18); // 3 cards * 6 ComparisonRow figures

    figureValueCells.forEach((cell) => {
      expect(cell.style.minWidth).toBe(`${EXPECTED_MAX_CHARS}ch`);
      expect(cell.className).toContain('font-numeric');
      expect(cell.className).toContain('tabular-nums');
      expect(cell.className).toContain('text-right');
    });

    // The failed month's dailyExpense row renders "—" at the same shared width as every other row.
    const bigCardHeading = screen.getAllByText(formatMonthLabelTH('2026-02'))[1];
    const bigCard = bigCardHeading.closest('div.rounded-md')!;
    const bigDailyExpenseRow = Array.from(bigCard.querySelectorAll('div.flex.min-h-11'))[2];
    const bigDailyExpenseValue = bigDailyExpenseRow.children[1] as HTMLElement;
    expect(bigDailyExpenseValue.textContent).toBe('—');
    expect(bigDailyExpenseValue.style.minWidth).toBe(`${EXPECTED_MAX_CHARS}ch`);
  });
});
