/** @jest-environment node */
// spec.md §5 #4/#5 (AC-EC-7/7b): the "(งวด n/total)" label in GET-derived expense-row names and
// card-total breakdown item names uses the schedule's row count (getPlanInstallmentTotal), so an
// early-closed loan shows k, and a plan with schedule.length === months is byte-identical to before.
// Pure functions only — names are derived at GET time and never persisted.
import { buildInstallmentRowKey, buildRevolvingRowKey } from '../../../../src/shared/utils/creditCardUtils';
import {
  buildCardTotalExpenseRows,
  buildInstallmentExpenseRows
} from '../../../../src/shared/utils/backend/creditCardSync';

jest.mock('../../../../src/shared/utils/backend/creditCardStore', () => ({
  getUserCreditData: jest.fn(),
  updateUserCreditData: jest.fn()
}));

const MONTH = '2024-02';
const CARD = { id: 'cc_aaaaaaaaaaaa', name: 'A', annualRate: 0, minPaymentPercent: 10, statementDay: 10, dueDay: 20 };
const SHORT_ID = 'ip_000000000001';
const CONTROL_ID = 'ip_000000000002';

function rows(count: number) {
  // row 2 is due in MONTH
  return Array.from({ length: count }, (_, index) => ({
    no: index + 1,
    dueMonth: index === 1 ? MONTH : `2023-${String(index + 1).padStart(2, '0')}`,
    payment: 100,
    paid: false
  }));
}

function data() {
  return {
    cards: [CARD],
    plans: [
      { id: SHORT_ID, cardId: CARD.id, itemName: 'Shortened', months: 12, status: 'ongoing', schedule: rows(7) },
      { id: CONTROL_ID, cardId: CARD.id, itemName: 'Control', months: 12, status: 'ongoing', schedule: rows(12) }
    ],
    cycles: [],
    spendItems: []
  };
}

describe('creditCardSync installment labels', () => {
  test('#4 buildInstallmentExpenseRows: shortened plan → row count, control → months', () => {
    const result = buildInstallmentExpenseRows(data(), MONTH);
    expect(result[buildInstallmentRowKey(SHORT_ID, 2)].name).toBe('Shortened (งวด 2/7)');
    expect(result[buildInstallmentRowKey(CONTROL_ID, 2)].name).toBe('Control (งวด 2/12)');
  });

  test('#5 buildCardTotalExpenseRows breakdown item names: shortened → row count, control → months', () => {
    const row = buildCardTotalExpenseRows(data(), MONTH)[buildRevolvingRowKey(CARD.id)];
    const names = row.breakdown.installments.map(item => item.name);
    expect(names).toContain('Shortened (งวด 2/7)');
    expect(names).toContain('Control (งวด 2/12)');
  });
});
