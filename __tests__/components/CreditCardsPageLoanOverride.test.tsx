// Stage 4 tester supplement — loan-installment-payment-override, I-6 / AC-LPO-22 at page level.
// Reuses the CreditCardsPageLoanFlow harness shape: InstallmentPlanForm is stubbed so the test drives
// exactly what pages/credits.tsx's handleSubmitPlan receives, and creditCardAPI is mocked.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import CreditCardsPage from '../../pages/credits';
import { creditCardAPI, userSettingsAPI } from '../../src/shared/utils/frontend/apiUtils';
import { showToast } from '../../src/shared/utils/frontend/toast';

jest.mock('next/router', () => ({
  useRouter: () => ({ isReady: true, pathname: '/credits', query: {}, push: jest.fn(), replace: jest.fn() })
}));
jest.mock('../../src/frontend/contexts/SessionContext', () => ({
  useSession: () => ({ currentUser: { id: 'u-lpo-1' } })
}));
jest.mock('../../src/frontend/components/Layout', () => ({
  __esModule: true,
  default: ({ children, headerActions }: { children?: ReactNode; headerActions?: ReactNode }) => <div>{headerActions}{children}</div>
}));
jest.mock('../../src/frontend/components/BackdatedInstallmentsDialog', () => ({ BackdatedPaidFailureDialog: () => null }));
jest.mock('../../src/frontend/components/InstallmentPlanForm', () => ({
  __esModule: true,
  default: ({ open, onSubmit }: {
    open: boolean;
    onSubmit?: (values: Record<string, unknown>, options?: Record<string, unknown>) => void;
  }) => (open ? (
    <div data-testid="plan-form">
      <button type="button" onClick={() => onSubmit?.(
        { cardId: 'cc_loan_new', itemName: 'สัญญา', totalPrice: 120000, months: 12, startMonth: '2027-01', purchaseDate: '2026-12-01' },
        { paidInstallmentNos: [], monthlyPaymentOverride: 10000 }
      )}>submit-with-override</button>
      <button type="button" onClick={() => onSubmit?.(
        { cardId: 'cc_loan_new', itemName: 'สัญญา', totalPrice: 120000, months: 12, startMonth: '2027-01', purchaseDate: '2026-12-01' }
      )}>submit-plain</button>
    </div>
  ) : null)
}));
jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  creditCardAPI: {
    getCards: jest.fn(), getPlans: jest.fn(), saveCard: jest.fn(), deleteCard: jest.fn(),
    listSpendItems: jest.fn(), getRevolving: jest.fn(), createPlan: jest.fn(), updatePlan: jest.fn()
  },
  expenseAPI: { getByMonth: jest.fn().mockResolvedValue({}) },
  userSettingsAPI: { get: jest.fn() }
}));

const loanCard = {
  id: 'cc_loan_new', name: 'บ้าน', cardType: 'home_loan', creditLimit: 0, statementDay: 'EOM', dueDay: 5,
  remainingPayable: 0, availableCredit: 0, ongoingPlanCount: 0, installmentCount: 0
};

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false
    })
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [] } as never);
  jest.mocked(creditCardAPI.getCards).mockResolvedValue({ cards: [loanCard], totals: null } as never);
  jest.mocked(userSettingsAPI.get).mockResolvedValue({ bankAccounts: [] } as never);
});

function serverError(code: string, status: number) {
  return Object.assign(new Error(code), { code, status, data: { error: code } });
}

async function openPlanForm() {
  render(<CreditCardsPage />);
  await waitFor(() => expect(creditCardAPI.getCards).toHaveBeenCalled());
  fireEvent.click(await screen.findByRole('button', { name: '+ เพิ่มตารางผ่อน', hidden: true }));
  expect(screen.getByTestId('plan-form')).toBeInTheDocument();
}

test('AC-LPO-22 / I-6: a rejected override create shows the mapped Thai toast, not the raw code, and the form stays open', async () => {
  await openPlanForm();
  jest.mocked(creditCardAPI.createPlan).mockRejectedValue(serverError('payment_closes_before_term', 409) as never);

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit-with-override' })); });

  expect(creditCardAPI.createPlan).toHaveBeenCalledWith(
    expect.objectContaining({ itemName: 'สัญญา' }),
    { monthlyPaymentOverride: 10000 }
  );
  expect(showToast).toHaveBeenCalledWith('ยอดนี้ทำให้ปิดสินเชื่อก่อนเดือนสิ้นสุดเดิม กรุณากรอกยอดที่น้อยกว่านี้', 'error');
  expect(showToast).not.toHaveBeenCalledWith('payment_closes_before_term', 'error');
  expect(screen.getByTestId('plan-form')).toBeInTheDocument();
});

test('AC-LPO-22: amount_exceeds_payoff also maps to Thai text', async () => {
  await openPlanForm();
  jest.mocked(creditCardAPI.createPlan).mockRejectedValue(serverError('amount_exceeds_payoff', 400) as never);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit-with-override' })); });
  expect(showToast).toHaveBeenCalledWith('ยอดที่กรอกเกินยอดปิดสินเชื่อ', 'error');
  expect(screen.getByTestId('plan-form')).toBeInTheDocument();
});

test('AC-LPO-12/20 at page level: a submit without an override calls createPlan with no options and keeps the raw-message toast', async () => {
  await openPlanForm();
  jest.mocked(creditCardAPI.createPlan).mockRejectedValue(new Error('ข้อความจากเซิร์ฟเวอร์') as never);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit-plain' })); });
  expect(jest.mocked(creditCardAPI.createPlan).mock.calls[0][1]).toBeUndefined();
  expect(showToast).toHaveBeenCalledWith('ข้อความจากเซิร์ฟเวอร์', 'error');
});
