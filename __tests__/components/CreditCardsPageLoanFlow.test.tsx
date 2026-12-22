// Loan slice S3 — /credits orchestration: atomic loan + schedule creation, the P0-1 back round trip
// (step 2 → edit step 1 → step 2 on save AND on cancel, no extra toast, AC-LN-S3-03), the BACK-face
// "+ เพิ่มตารางผ่อน" entry (P1-1), the E-23 only-loans add-expense guard and the loan delete-blocked toast.
// CreditCardForm / InstallmentPlanForm are stubbed to expose exactly the props the page drives.
// S4 D7: the ปรับอัตราดอกเบี้ย round trip (open via onReviseRate → onSaved → close, toast, refetch, focus back);
// LoanRateRevisionDialog is stubbed the same way (its own behaviour is covered in LoanRateRevisionDialog.test.tsx).
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import CreditCardsPage from '../../pages/credits';
import { creditCardAPI, userSettingsAPI } from '../../src/shared/utils/frontend/apiUtils';
import { showToast } from '../../src/shared/utils/frontend/toast';
import { formatMonthKeyTH } from '../../src/shared/utils/dateUtils';

let mockQuery: Record<string, string> = {};

jest.mock('next/router', () => ({
  useRouter: () => ({ isReady: true, pathname: '/credits', query: mockQuery, push: jest.fn(), replace: jest.fn() })
}));
jest.mock('../../src/frontend/contexts/SessionContext', () => ({
  useSession: () => ({ currentUser: { id: 'u-loan-1' } })
}));
jest.mock('../../src/frontend/components/Layout', () => ({
  __esModule: true,
  default: ({ children, headerActions }: { children?: ReactNode; headerActions?: ReactNode }) => <div>{headerActions}{children}</div>
}));
jest.mock('../../src/frontend/components/BackdatedInstallmentsDialog', () => ({ BackdatedPaidFailureDialog: () => null }));
jest.mock('../../src/frontend/components/CreditCardForm', () => ({
  __esModule: true,
  default: ({ open, card, onSubmit, onClose, onCardTypeChange, initialDraft }: {
    open: boolean;
    card?: { id: string } | null;
    onSubmit?: (payload: Record<string, unknown>) => void;
    onClose?: () => void;
    initialDraft?: { name?: string; creditLimit?: string };
    onCardTypeChange?: (type: 'home_loan', snapshot: {
      identity: { name: string; bankIssuer: string; bankName: string; bankAccountId: string; last4: string; color: string; dueDay: number };
      own: Record<string, unknown>;
    }) => void;
  }) => (open ? (
    <div data-testid="card-form" data-card-id={card?.id ?? ''} data-name={initialDraft?.name ?? ''} data-credit-limit={initialDraft?.creditLimit ?? ''}>
      <button type="button" onClick={() => onCardTypeChange?.('home_loan', {
        identity: { name: 'KTC typed', bankIssuer: 'other', bankName: '', bankAccountId: '', last4: '', color: '', dueDay: 31 },
        own: { name: 'KTC typed', creditLimit: '50,000', annualRate: '', cardType: 'credit_card' }
      })}>switch-to-loan</button>
      <button type="button" onClick={onClose}>close-card</button>
      <button type="button" onClick={() => onSubmit?.(card ? { id: card.id, name: 'ชื่อใหม่' } : {
        name: 'บ้าน', cardType: 'home_loan', creditLimit: 0,
        loanPlan: { itemName: 'สัญญาบ้าน', totalPrice: 1000000, months: 12, startMonth: '2027-01', purchaseDate: '2026-12-01', annualRate: 5.5 },
        paidInstallmentNos: []
      })}>submit-card</button>
      <button type="button" onClick={() => onSubmit?.({ name: 'KTC', cardType: 'credit_card' })}>submit-credit-card</button>
    </div>
  ) : null)
}));
jest.mock('../../src/frontend/components/LoanForm', () => ({
  __esModule: true,
  default: ({ open, card, plan, onSubmit, onClose, onInstallmentEdited, onCardTypeChange, initialDraft }: {
    open: boolean;
    card?: { id: string } | null;
    plan?: { id: string } | null;
    onSubmit?: (payload: Record<string, unknown>) => void;
    onClose?: () => void;
    onInstallmentEdited?: (plan: unknown) => void | Promise<void>;
    onCardTypeChange?: (type: 'credit_card', snapshot: {
      identity: { name: string; bankIssuer: string; bankName: string; bankAccountId: string; last4: string; color: string; dueDay: number };
      own: Record<string, unknown>;
    }) => void;
    initialDraft?: { name?: string; creditLimit?: string };
  }) => (open ? (
    <div data-testid="loan-form" data-card-id={card?.id ?? ''} data-plan-id={plan?.id ?? ''} data-name={initialDraft?.name ?? ''} data-credit-limit={initialDraft?.creditLimit ?? ''}>
      <button type="button" onClick={() => onSubmit?.(card ? { id: card.id, name: 'ชื่อใหม่' } : {
        name: 'บ้าน', cardType: 'home_loan', creditLimit: 0,
        loanPlan: { itemName: 'สัญญาบ้าน', totalPrice: 1000000, months: 12, startMonth: '2027-01', purchaseDate: '2026-12-01', annualRate: 5.5 },
        paidInstallmentNos: []
      })}>{card ? 'submit-card' : 'submit-loan'}</button>
      <button type="button" onClick={() => onCardTypeChange?.('credit_card', {
        identity: { name: 'Loan latest', bankIssuer: 'other', bankName: '', bankAccountId: '', last4: '', color: '', dueDay: 31 },
        own: { name: 'Loan latest', creditLimit: '50,000', annualRate: 16, minPaymentPercent: 10, statementDay: 'EOM' }
      })}>switch-to-credit</button>
      <button type="button" onClick={() => onInstallmentEdited?.({ id: plan?.id, itemName: 'สัญญาบ้าน' })}>save-inline</button>
      <button type="button" onClick={onClose}>close-card</button>
    </div>
  ) : null)
}));
jest.mock('../../src/frontend/components/InstallmentPlanForm', () => ({
  __esModule: true,
  default: ({ open, lockedCardId, cards, onEditLockedCard, onClose }: {
    open: boolean;
    lockedCardId?: string | null;
    cards?: Array<{ id: string; name: string; cardType?: unknown }>;
    onEditLockedCard?: () => void;
    onClose?: () => void;
  }) => (open ? (
    <div data-testid="plan-form" data-locked={lockedCardId ?? ''}>
      <span data-testid="plan-form-card">{cards?.find(card => card.id === lockedCardId)?.name ?? ''}</span>
      {onEditLockedCard && <button type="button" onClick={onEditLockedCard}>กลับไปแก้ไขข้อมูลบัตร</button>}
      <button type="button" onClick={onClose}>close-plan</button>
    </div>
  ) : null)
}));
jest.mock('../../src/frontend/components/LoanRateRevisionDialog', () => ({
  __esModule: true,
  default: ({ open, plan, cardName, onSaved, onClose }: {
    open: boolean;
    plan?: { id: string } | null;
    cardName?: string;
    onSaved?: (result: { plan: unknown; effectiveMonth: string; newPayment: number }) => void;
    onClose?: () => void;
  }) => (open ? (
    <div data-testid="rate-revision-dialog" data-plan-id={plan?.id ?? ''} data-card-name={cardName ?? ''}>
      <button type="button" onClick={() => onSaved?.({ plan: { id: plan?.id }, effectiveMonth: '2027-01', newPayment: 7350.5 })}>save-revision</button>
      <button type="button" onClick={onClose}>close-revision</button>
    </div>
  ) : null)
}));
jest.mock('../../src/frontend/components/LoanPaymentOverrideDialog', () => ({
  __esModule: true,
  default: ({ open, plan, cardName, cardType, onSaved, onClose }: {
    open: boolean;
    plan?: { id: string } | null;
    cardName?: string;
    cardType?: string;
    onSaved?: (result: { plan: unknown; cleared: boolean; payment: number | null }) => void;
    onClose?: () => void;
  }) => (open ? (
    <div data-testid="override-dialog" data-plan-id={plan?.id ?? ''} data-card-name={cardName ?? ''} data-card-type={cardType ?? ''}>
      <button type="button" onClick={() => onSaved?.({ plan: { id: plan?.id }, cleared: false, payment: 8000 })}>save-override</button>
      <button type="button" onClick={() => onSaved?.({ plan: { id: plan?.id }, cleared: true, payment: null })}>clear-override</button>
      <button type="button" onClick={onClose}>close-override</button>
    </div>
  ) : null)
}));
jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  creditCardAPI: {
    getCards: jest.fn(), getPlans: jest.fn(), saveCard: jest.fn(), deleteCard: jest.fn(),
    listSpendItems: jest.fn(), getRevolving: jest.fn()
  },
  expenseAPI: { getByMonth: jest.fn().mockResolvedValue({}) },
  userSettingsAPI: { get: jest.fn() }
}));

const loanCard = {
  id: 'cc_loan_new', name: 'บ้าน', cardType: 'home_loan', creditLimit: 0, statementDay: 'EOM', dueDay: 5,
  remainingPayable: 0, availableCredit: 0, ongoingPlanCount: 0, installmentCount: 0
};
const creditCard = { id: 'cc_card_1', name: 'KTC', statementDay: 25, dueDay: 10, creditLimit: 10000, remainingPayable: 0, availableCredit: 10000 };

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
  mockQuery = {};
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [] } as never);
  jest.mocked(userSettingsAPI.get).mockResolvedValue({ bankAccounts: [] } as never);
});

async function renderWith(cards: unknown[]) {
  jest.mocked(creditCardAPI.getCards).mockResolvedValue({ cards, totals: null } as never);
  render(<CreditCardsPage />);
  await waitFor(() => expect(creditCardAPI.getCards).toHaveBeenCalled());
}

test('header button reads เพิ่มบัตร / สินเชื่อ', async () => {
  await renderWith([creditCard]);
  expect(await screen.findByRole('button', { name: 'เพิ่มบัตร / สินเชื่อ' })).toBeInTheDocument();
});

test('I-2: switching forms carries the latest shared identity and credit-only draft both ways', async () => {
  await renderWith([]);
  fireEvent.click(await screen.findByRole('button', { name: 'เพิ่มบัตร / สินเชื่อ' }));
  fireEvent.click(screen.getByRole('button', { name: 'switch-to-loan' }));
  expect(screen.getByTestId('loan-form')).toHaveAttribute('data-name', 'KTC typed');
  expect(screen.getByTestId('loan-form')).toHaveAttribute('data-credit-limit', '50,000');

  fireEvent.click(screen.getByRole('button', { name: 'switch-to-credit' }));
  expect(screen.getByTestId('card-form')).toHaveAttribute('data-name', 'Loan latest');
  expect(screen.getByTestId('card-form')).toHaveAttribute('data-credit-limit', '50,000');
});

test('I-5: creating a loan and its schedule uses one save and no separate plan step', async () => {
  await renderWith([creditCard]);
  jest.mocked(creditCardAPI.saveCard).mockResolvedValue({
    success: true,
    card: loanCard,
    plan: { id: 'ip_loan_new', schedule: [] }
  } as never);
  jest.mocked(creditCardAPI.getCards).mockResolvedValue({ cards: [creditCard, loanCard], totals: null } as never);
  fireEvent.click(await screen.findByRole('button', { name: 'เพิ่มบัตร / สินเชื่อ' }));
  fireEvent.click(screen.getByRole('button', { name: 'switch-to-loan' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit-loan' })); });

  expect(screen.queryByTestId('card-form')).toBeNull();
  expect(screen.queryByTestId('loan-form')).toBeNull();
  expect(screen.queryByTestId('plan-form')).toBeNull();
  expect(creditCardAPI.saveCard).toHaveBeenCalledWith(expect.objectContaining({
    loanPlan: expect.objectContaining({ itemName: 'สัญญาบ้าน', totalPrice: 1000000 }),
    paidInstallmentNos: []
  }));
  expect(showToast).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledWith('บันทึกสินเชื่อและตารางผ่อนแล้ว');
});

test('creating a credit card keeps today\'s behaviour (close + เพิ่มบัตรแล้ว, no plan step)', async () => {
  await renderWith([]);
  jest.mocked(creditCardAPI.saveCard).mockResolvedValue({ success: true, card: { ...creditCard, cardType: 'credit_card' } } as never);
  fireEvent.click((await screen.findAllByRole('button', { name: /เพิ่มบัตร/ }))[0]);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit-credit-card' })); });
  expect(screen.queryByTestId('card-form')).toBeNull();
  expect(screen.queryByTestId('plan-form')).toBeNull();
  expect(showToast).toHaveBeenCalledWith('เพิ่มบัตรแล้ว');
});

test('P0-1: step 2 → back opens an EDIT of the same card; save returns to step 2 with no toast', async () => {
  await renderWith([creditCard]);
  jest.mocked(creditCardAPI.saveCard).mockResolvedValue({ success: true, card: loanCard } as never);
  jest.mocked(creditCardAPI.getCards).mockResolvedValue({ cards: [creditCard, loanCard], totals: null } as never);
  fireEvent.click(await screen.findByRole('button', { name: 'เพิ่มบัตร / สินเชื่อ' }));
  fireEvent.click(screen.getByRole('button', { name: 'switch-to-loan' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit-loan' })); });
  await screen.findByTestId('plan-form');
  jest.mocked(showToast).mockClear();

  fireEvent.click(screen.getByRole('button', { name: 'กลับไปแก้ไขข้อมูลบัตร' }));
  expect(screen.queryByTestId('plan-form')).toBeNull();
  expect(screen.getByTestId('loan-form')).toHaveAttribute('data-card-id', 'cc_loan_new');

  const renamed = { ...loanCard, name: 'ชื่อใหม่' };
  jest.mocked(creditCardAPI.saveCard).mockResolvedValue({ success: true, card: renamed } as never);
  jest.mocked(creditCardAPI.getCards).mockResolvedValue({ cards: [creditCard, renamed], totals: null } as never);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'submit-card' })); });

  expect(creditCardAPI.saveCard).toHaveBeenLastCalledWith({ id: 'cc_loan_new', name: 'ชื่อใหม่' });
  expect(screen.queryByTestId('loan-form')).toBeNull();
  const planForm = screen.getByTestId('plan-form');
  expect(planForm).toHaveAttribute('data-locked', 'cc_loan_new');
  expect(within(planForm).getByTestId('plan-form-card')).toHaveTextContent('ชื่อใหม่');
  expect(showToast).not.toHaveBeenCalled();
});

test('P0-1 / E-29: cancelling the reopened edit also returns to step 2 of the same card', async () => {
  await renderWith([creditCard, loanCard]);
  fireEvent.click(await screen.findByRole('button', { name: '+ เพิ่มตารางผ่อน', hidden: true }));
  expect(screen.getByTestId('plan-form')).toHaveAttribute('data-locked', 'cc_loan_new');
  fireEvent.click(screen.getByRole('button', { name: 'กลับไปแก้ไขข้อมูลบัตร' }));
  expect(screen.getByTestId('loan-form')).toHaveAttribute('data-card-id', 'cc_loan_new');
  fireEvent.click(screen.getByRole('button', { name: 'close-card' }));
  expect(screen.queryByTestId('loan-form')).toBeNull();
  expect(screen.getByTestId('plan-form')).toHaveAttribute('data-locked', 'cc_loan_new');
  expect(showToast).not.toHaveBeenCalled();
  expect(creditCardAPI.saveCard).not.toHaveBeenCalled();

  // a normal card-form close outside the round trip just closes
  fireEvent.click(screen.getByRole('button', { name: 'close-plan' }));
  fireEvent.click(screen.getByRole('button', { name: 'เพิ่มบัตร / สินเชื่อ' }));
  fireEvent.click(screen.getByRole('button', { name: 'close-card' }));
  expect(screen.queryByTestId('plan-form')).toBeNull();
});

test('P1-1: BACK-face "+ เพิ่มตารางผ่อน" opens the plan step locked to that loan (not the add-expense sheet)', async () => {
  await renderWith([creditCard, loanCard]);
  fireEvent.click(await screen.findByRole('button', { name: '+ เพิ่มตารางผ่อน', hidden: true }));
  expect(screen.getByTestId('plan-form')).toHaveAttribute('data-locked', 'cc_loan_new');
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('E-23: only loans → เพิ่มรายจ่าย shows the credit-card toast and opens nothing', async () => {
  await renderWith([loanCard]);
  fireEvent.click(await screen.findByRole('button', { name: /^เพิ่มรายจ่าย$/ }));
  expect(showToast).toHaveBeenCalledWith('กรุณาเพิ่มบัตรเครดิตก่อนเพิ่มรายจ่าย', 'error');
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('E-23 does not fire when a credit card exists alongside loans', async () => {
  await renderWith([loanCard, creditCard]);
  fireEvent.click(await screen.findByRole('button', { name: /^เพิ่มรายจ่าย$/ }));
  expect(showToast).not.toHaveBeenCalledWith('กรุณาเพิ่มบัตรเครดิตก่อนเพิ่มรายจ่าย', 'error');
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
});

test('deleting a loan that still has an active plan shows the loan delete-blocked toast', async () => {
  await renderWith([{ ...loanCard, ongoingPlanCount: 1, installmentCount: 1 }]);
  jest.mocked(creditCardAPI.deleteCard).mockRejectedValue(new Error('card has active installment plans'));
  fireEvent.click(await screen.findByRole('button', { name: /ตัวเลือกของบัตร บ้าน/, hidden: true }));
  fireEvent.click(screen.getByRole('menuitem', { name: /ลบสินเชื่อ/, hidden: true }));
  const confirm = screen.getByRole('alertdialog', { name: 'ลบสินเชื่อ' });
  await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'ลบสินเชื่อ' })); });
  expect(showToast).toHaveBeenCalledWith('สินเชื่อนี้ยังผ่อนไม่จบ — ต้องยกเลิกตารางผ่อนหรือผ่อนให้ครบก่อน', 'error');
});

// ------------------------------------------------------------------ S4 D7: rate revision round trip

const detailLoanCard = {
  ...loanCard, id: 'cc_loan_1', remainingPrincipal: 950000, remainingPayable: 1500000, ongoingPlanCount: 1, installmentCount: 1
};
const revisionSchedule = Array.from({ length: 24 }, (_, index) => ({
  no: index + 1,
  dueMonth: `${2026 + Math.floor((index + 10) / 12)}-${String(((index + 10) % 12) + 1).padStart(2, '0')}`,
  payment: 7164.31, principal: 5000, interest: 2164.31, paid: index < 2
}));
const loanPlanBefore = {
  id: 'ip_loan_1', cardId: 'cc_loan_1', itemName: 'สัญญา 123', status: 'ongoing', installmentsPaid: 2, installmentsRemaining: 22,
  months: 24, schedule: revisionSchedule, nextUnpaid: revisionSchedule[2], totalPrice: 1000000, progressPercent: 8.33,
  monthlyPayment: 7164.31, remainingPayable: 157614.82, remainingPrincipal: 940000, interestMode: 'calculated',
  calcMethod: 'effective', annualRate: 6, rateRevisionCount: 0, createdAt: '2026-01-01'
};
const revisedSchedule = revisionSchedule.map(row => (row.no >= 3 ? { ...row, payment: 7350.5 } : row));
const loanPlanAfter = {
  ...loanPlanBefore,
  schedule: revisedSchedule,
  nextUnpaid: revisedSchedule[2],
  monthlyPayment: 7350.5,
  annualRate: 7,
  rateRevisionCount: 1,
  rateRevisions: [{ effectiveMonth: '2027-01', fromInstallmentNo: 3, previousRate: 6, newRate: 7, revisedAt: '2026-11-09T03:00:00.000Z' }]
};

test('D7: ปรับอัตราดอกเบี้ย opens the dialog for the plan; save closes it, toasts, refetches and returns focus', async () => {
  mockQuery = { card: 'cc_loan_1' };
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [loanPlanBefore] } as never);
  await renderWith([detailLoanCard]);

  const header = await screen.findByTestId('loan-detail-header');
  const metric = (label: string) => within(screen.getByTestId('loan-detail-header')).getByText(label).nextElementSibling;
  expect(within(header).getByText('ดอกเบี้ยปัจจุบัน').nextElementSibling).toHaveTextContent('6.00% ต่อปี');

  const section = screen.getByRole('region', { name: 'ประวัติอัตราดอกเบี้ย' });
  fireEvent.click(within(section).getByRole('button', { name: 'ปรับอัตราดอกเบี้ย' }));
  const dialog = screen.getByTestId('rate-revision-dialog');
  expect(dialog).toHaveAttribute('data-plan-id', 'ip_loan_1');
  expect(dialog).toHaveAttribute('data-card-name', 'บ้าน');

  const plansCallsBefore = jest.mocked(creditCardAPI.getPlans).mock.calls.length;
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [loanPlanAfter] } as never);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'save-revision' })); });

  expect(screen.queryByTestId('rate-revision-dialog')).toBeNull();
  expect(showToast).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledWith(`ปรับอัตราดอกเบี้ยแล้ว · ค่างวดใหม่ 7,350.50 ฿ ตั้งแต่ ${formatMonthKeyTH('2027-01')}`);
  expect(jest.mocked(creditCardAPI.getPlans).mock.calls.length).toBeGreaterThan(plansCallsBefore);
  await waitFor(() => expect(metric('ดอกเบี้ยปัจจุบัน')).toHaveTextContent('7.00% ต่อปี'));
  expect(metric('ค่างวดปัจจุบัน')).toHaveTextContent('7,350.50 ฿');
  await waitFor(() => expect(document.activeElement).toHaveAttribute('data-loan-rate-revise-trigger'));
});

test('D7: closing the rate dialog without saving neither toasts nor refetches', async () => {
  mockQuery = { card: 'cc_loan_1' };
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [loanPlanBefore] } as never);
  await renderWith([detailLoanCard]);
  const section = await screen.findByRole('region', { name: 'ประวัติอัตราดอกเบี้ย' });
  const plansCallsBefore = jest.mocked(creditCardAPI.getPlans).mock.calls.length;
  fireEvent.click(within(section).getByRole('button', { name: 'ปรับอัตราดอกเบี้ย' }));
  fireEvent.click(screen.getByRole('button', { name: 'close-revision' }));
  expect(screen.queryByTestId('rate-revision-dialog')).toBeNull();
  expect(showToast).not.toHaveBeenCalled();
  expect(jest.mocked(creditCardAPI.getPlans).mock.calls.length).toBe(plansCallsBefore);
});

// Task B (S-1): the ค่างวดที่กำหนดเอง round trip — the detail trigger opens LoanPaymentOverrideDialog for the plan
// with its card name/type; save or clear closes it, toasts, refetches silently and returns focus to the trigger.
test('custom installment: the trigger opens the dialog with cardType; save closes, toasts, refetches and returns focus', async () => {
  mockQuery = { card: 'cc_loan_1' };
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [loanPlanBefore] } as never);
  await renderWith([detailLoanCard]);

  const block = await screen.findByTestId('loan-override-block');
  fireEvent.click(within(block).getByRole('button', { name: 'ตั้งค่างวดเอง' }));
  const dialog = screen.getByTestId('override-dialog');
  expect(dialog).toHaveAttribute('data-plan-id', 'ip_loan_1');
  expect(dialog).toHaveAttribute('data-card-name', 'บ้าน');
  expect(dialog).toHaveAttribute('data-card-type', 'home_loan');

  const plansCallsBefore = jest.mocked(creditCardAPI.getPlans).mock.calls.length;
  const cardsCallsBefore = jest.mocked(creditCardAPI.getCards).mock.calls.length;
  // Hold the refetch open so the in-flight state is observable: a silent reload keeps the detail on screen.
  let resolvePlans: (value: unknown) => void = () => {};
  jest.mocked(creditCardAPI.getPlans).mockImplementationOnce(() => new Promise(resolve => { resolvePlans = resolve; }) as never);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'save-override' })); });

  expect(screen.queryByTestId('override-dialog')).toBeNull();
  expect(showToast).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledWith('บันทึกค่างวดแล้ว · 8,000.00 ฿ ต่องวด');
  expect(jest.mocked(creditCardAPI.getPlans).mock.calls.length).toBeGreaterThan(plansCallsBefore);
  expect(jest.mocked(creditCardAPI.getCards).mock.calls.length).toBeGreaterThan(cardsCallsBefore);
  // S-1 silent reload: while the refetch is pending the same override block stays mounted and no loading
  // status replaces the detail
  expect(screen.getByTestId('loan-override-block')).toBe(block);
  expect(screen.queryByRole('status')).toBeNull();
  await act(async () => { resolvePlans({ plans: [loanPlanBefore] }); });
  expect(screen.getByTestId('loan-override-block')).toBe(block);
  await waitFor(() => expect(document.activeElement).toHaveAttribute('data-loan-override-trigger'));
});

test('custom installment: clearing toasts the calculated-payment message; closing without saving does nothing', async () => {
  mockQuery = { card: 'cc_loan_1' };
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [loanPlanBefore] } as never);
  await renderWith([detailLoanCard]);
  const block = await screen.findByTestId('loan-override-block');

  const plansCallsBefore = jest.mocked(creditCardAPI.getPlans).mock.calls.length;
  const cardsCallsBefore = jest.mocked(creditCardAPI.getCards).mock.calls.length;
  fireEvent.click(within(block).getByRole('button', { name: 'ตั้งค่างวดเอง' }));
  fireEvent.click(screen.getByRole('button', { name: 'close-override' }));
  expect(screen.queryByTestId('override-dialog')).toBeNull();
  expect(showToast).not.toHaveBeenCalled();
  expect(jest.mocked(creditCardAPI.getPlans).mock.calls.length).toBe(plansCallsBefore);
  expect(jest.mocked(creditCardAPI.getCards).mock.calls.length).toBe(cardsCallsBefore);

  fireEvent.click(within(block).getByRole('button', { name: 'ตั้งค่างวดเอง' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'clear-override' })); });
  expect(screen.queryByTestId('override-dialog')).toBeNull();
  expect(showToast).toHaveBeenCalledWith('กลับไปใช้ค่างวดที่ระบบคำนวณแล้ว');
  expect(jest.mocked(creditCardAPI.getPlans).mock.calls.length).toBeGreaterThan(plansCallsBefore);
  expect(jest.mocked(creditCardAPI.getCards).mock.calls.length).toBeGreaterThan(cardsCallsBefore);
  expect(screen.getByTestId('loan-override-block')).toBe(block);
  await waitFor(() => expect(document.activeElement).toHaveAttribute('data-loan-override-trigger'));
});

test('AC-LFS-07: editing a loan opens LoanForm with its live installment schedule', async () => {
  mockQuery = { card: 'cc_loan_1' };
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [loanPlanBefore] } as never);
  await renderWith([detailLoanCard]);

  fireEvent.click(await screen.findByRole('button', { name: /ตัวเลือกของบัตร บ้าน/, hidden: true }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'แก้ไขสินเชื่อ', hidden: true }));

  expect(screen.getByTestId('loan-form')).toHaveAttribute('data-card-id', 'cc_loan_1');
  expect(screen.getByTestId('loan-form')).toHaveAttribute('data-plan-id', 'ip_loan_1');
  expect(screen.queryByTestId('card-form')).toBeNull();
});

test('AC-LFS-07: editing a credit card continues to open CreditCardForm', async () => {
  await renderWith([creditCard]);
  fireEvent.click(await screen.findByRole('button', { name: /ตัวเลือกของบัตร KTC/, hidden: true }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'แก้ไขบัตร', hidden: true }));
  expect(screen.getByTestId('card-form')).toHaveAttribute('data-card-id', 'cc_card_1');
  expect(screen.queryByTestId('loan-form')).toBeNull();
});

test('inline schedule save refetches authoritative plans, toasts, and keeps LoanForm open', async () => {
  mockQuery = { card: 'cc_loan_1' };
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [loanPlanBefore] } as never);
  await renderWith([detailLoanCard]);
  fireEvent.click(await screen.findByRole('button', { name: /ตัวเลือกของบัตร บ้าน/, hidden: true }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'แก้ไขสินเชื่อ', hidden: true }));

  const callsBefore = jest.mocked(creditCardAPI.getPlans).mock.calls.length;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'save-inline' })); });

  expect(screen.getByTestId('loan-form')).toHaveAttribute('data-plan-id', 'ip_loan_1');
  expect(jest.mocked(creditCardAPI.getPlans).mock.calls.length).toBeGreaterThan(callsBefore);
  expect(showToast).toHaveBeenCalledWith('ปรับค่างวดและตารางผ่อนแล้ว');
});
