// Tester supplement for loan-form-split (ADR-037), Stage 4.
// Covers gaps found while mutation-checking the implementer's tests:
// - AC-LFS-14: the footer "บันทึกสินเชื่อ" must be disabled *because an editor is open*, not merely because a
//   preview happens to be in flight. The implementer's test survived removing `editorOpen` from the disabled
//   expression, so this file pins it with previewLoanInstallment asserted as not called.
// - AC-LFS-13 / E-LFS-5 at the LoanForm level (Enter in the editor never submits the identity form).
// - AC-LFS-10 / E-LFS-9 at the LoanForm level (onSubmit never called by an inline save).
// - E-LFS-1: edit without a plan renders no schedule section.
// - AC-LFS-03 / AC-LFS-04 with the REAL CreditCardForm and LoanForm mounted by the real /credits page
//   (CreditCardsPageLoanFlow.test.tsx stubs both forms, so the real draft seeding and focus were unverified).
// - AC-LFS-11 / E-LFS-6 with the real LoanForm on the real page: unsaved identity edits survive the refetch.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import LoanForm from '../../src/frontend/components/LoanForm';
import CreditCardsPage from '../../pages/credits';
import { creditCardAPI, userSettingsAPI } from '../../src/shared/utils/frontend/apiUtils';
import { showToast } from '../../src/shared/utils/frontend/toast';

let mockQuery: Record<string, string> = {};

jest.mock('next/router', () => ({
  useRouter: () => ({ isReady: true, pathname: '/credits', query: mockQuery, push: jest.fn(), replace: jest.fn() })
}));
jest.mock('../../src/frontend/contexts/SessionContext', () => ({
  useSession: () => ({ currentUser: { id: 'u-lfs-tester' } })
}));
jest.mock('../../src/frontend/components/Layout', () => ({
  __esModule: true,
  default: ({ children, headerActions }: { children?: ReactNode; headerActions?: ReactNode }) => <div>{headerActions}{children}</div>
}));
jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  creditCardAPI: {
    getCards: jest.fn(), getPlans: jest.fn(), saveCard: jest.fn(), deleteCard: jest.fn(),
    listSpendItems: jest.fn(), getRevolving: jest.fn(),
    previewLoanInstallment: jest.fn(), editLoanInstallment: jest.fn()
  },
  expenseAPI: { getByMonth: jest.fn().mockResolvedValue({}) },
  userSettingsAPI: { get: jest.fn() }
}));

const loanCard = {
  id: 'cc_loan_1', name: 'บ้าน', bankIssuer: 'kbank', bankName: '', bankAccountId: '', last4: '', color: '#138f2d',
  cardType: 'home_loan', creditLimit: 0, annualRate: 16, minPaymentPercent: 10, statementDay: 'EOM', dueDay: 5,
  remainingPrincipal: 950000, remainingPayable: 1500000, availableCredit: 0, ongoingPlanCount: 1, installmentCount: 1
};
const schedule = [
  { no: 1, dueMonth: '2026-10', payment: 1000, principal: 900, interest: 100, paid: true },
  { no: 2, dueMonth: '2026-11', payment: 1000, principal: 910, interest: 90, paid: false },
  { no: 3, dueMonth: '2026-12', payment: 1000, principal: 920, interest: 80, paid: false }
];
const plan = { id: 'ip_loan_1', itemName: 'สัญญาบ้าน', status: 'ongoing', schedule, nextUnpaid: { no: 2 } };
const pagePlan = {
  ...plan, cardId: 'cc_loan_1', months: 3, installmentsPaid: 1, installmentsRemaining: 2, totalPrice: 2730,
  progressPercent: 33.33, monthlyPayment: 1000, remainingPayable: 2000, remainingPrincipal: 1830,
  interestMode: 'calculated', calcMethod: 'effective', annualRate: 6, rateRevisionCount: 0, createdAt: '2026-01-01'
};
const previewResponse = {
  preview: { totalInterest: 120, totalPayable: 3120, schedule: [schedule[0], { ...schedule[1], payment: 1200 }, { ...schedule[2], payment: 920 }] }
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
  mockQuery = {};
  jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [] } as never);
  jest.mocked(creditCardAPI.previewLoanInstallment).mockResolvedValue(previewResponse as never);
  jest.mocked(creditCardAPI.editLoanInstallment).mockResolvedValue({ plan } as never);
  jest.mocked(userSettingsAPI.get).mockResolvedValue({ bankAccounts: [] } as never);
});

describe('LoanForm (real component) — editor gating', () => {
  // LoanForm focuses its first field 40 ms after opening. Wait for that first, otherwise it can steal focus from
  // a just-opened editor input, whose blur then fires a preview (a test-timing artifact, not user-reachable).
  const settleInitialFocus = () => waitFor(() => expect(screen.getByLabelText(/ชื่อผู้ให้กู้/)).toHaveFocus());
  test('AC-LFS-14: footer save is disabled by an open editor alone, and re-enabled on cancel', async () => {
    render(<LoanForm open card={loanCard} plan={plan} onSubmit={jest.fn()} onClose={jest.fn()} />);
    await settleInitialFocus();
    const footerSave = screen.getByRole('button', { name: 'บันทึกสินเชื่อ' });
    expect(footerSave).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'แก้ค่างวด งวด 2' }));
    await waitFor(() => expect(footerSave).toBeDisabled());
    // Disabled because the editor is open, not because a preview is in flight.
    expect(creditCardAPI.previewLoanInstallment).not.toHaveBeenCalled();
    expect(footerSave).toHaveAttribute('aria-describedby', 'loan-form-editor-hint');

    // fireEvent (no focus move): a pointer tap first blurs the input, which fires a preview and disables this
    // button before the click lands (see review-loan-form-split.md, finding M-1). This test pins AC-LFS-14 only.
    const editor = screen.getByRole('group', { name: /งวด 2/ });
    fireEvent.click(within(editor).getByRole('button', { name: 'ยกเลิก' }));
    await waitFor(() => expect(footerSave).toBeEnabled());
    expect(screen.queryByText('ยืนยันหรือยกเลิกการแก้ค่างวดก่อนบันทึกสินเชื่อ')).toBeNull();
  });

  test('AC-LFS-13 / E-LFS-5: Enter in the editor input previews and never submits the identity form', async () => {
    const onSubmit = jest.fn();
    render(<LoanForm open card={loanCard} plan={plan} onSubmit={onSubmit} onClose={jest.fn()} />);
    await settleInitialFocus();
    fireEvent.click(screen.getByRole('button', { name: 'แก้ค่างวด งวด 2' }));
    const input = screen.getByLabelText('ค่างวดใหม่ (บาท)');
    fireEvent.change(input, { target: { value: '1200' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });

    expect(creditCardAPI.previewLoanInstallment).toHaveBeenCalledTimes(1);
    expect(creditCardAPI.previewLoanInstallment).toHaveBeenCalledWith('ip_loan_1', 2, '1200');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  test('AC-LFS-10 / E-LFS-9: value edit after preview disables save; inline save never calls onSubmit', async () => {
    const onSubmit = jest.fn();
    const onInstallmentEdited = jest.fn();
    render(<LoanForm open card={loanCard} plan={plan} onSubmit={onSubmit} onClose={jest.fn()} onInstallmentEdited={onInstallmentEdited} />);
    await settleInitialFocus();
    fireEvent.click(screen.getByRole('button', { name: 'แก้ค่างวด งวด 2' }));
    const input = screen.getByLabelText('ค่างวดใหม่ (บาท)');
    const save = () => screen.getByRole('button', { name: 'บันทึกค่างวดใหม่' });

    expect(save()).toBeDisabled();
    fireEvent.change(input, { target: { value: '1200' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ดูตัวอย่าง' })); });
    expect(await screen.findByText('ยอดชำระรวม 3,120.00 บาท')).toBeInTheDocument();
    expect(save()).toBeEnabled();

    fireEvent.change(input, { target: { value: '1250' } });
    expect(save()).toBeDisabled();
    expect(screen.queryByText('ยอดชำระรวม 3,120.00 บาท')).toBeNull();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ดูตัวอย่าง' })); });
    await waitFor(() => expect(save()).toBeEnabled());
    await act(async () => { fireEvent.click(save()); });

    expect(creditCardAPI.editLoanInstallment).toHaveBeenCalledTimes(1);
    expect(creditCardAPI.editLoanInstallment).toHaveBeenCalledWith('ip_loan_1', 2, '1250');
    expect(onInstallmentEdited).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  test('E-LFS-1: editing a loan without a plan renders no schedule section and keeps save enabled', () => {
    render(<LoanForm open card={loanCard} plan={null} onSubmit={jest.fn()} onClose={jest.fn()} />);
    expect(screen.queryByRole('heading', { name: /ตารางผ่อน ·/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /แก้ค่างวด/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' })).toBeEnabled();
  });
});

describe('/credits with the real CreditCardForm and LoanForm', () => {
  test('AC-LFS-03 / AC-LFS-04: credit → loan → credit swap keeps shared fields, restores creditLimit, focuses the selected radio', async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(creditCardAPI.getCards).mockResolvedValue({ cards: [], totals: null } as never);
      render(<CreditCardsPage />);
      await waitFor(() => expect(creditCardAPI.getCards).toHaveBeenCalled());
      fireEvent.click(await screen.findByRole('button', { name: 'เพิ่มบัตร / สินเชื่อ' }));

      fireEvent.change(screen.getByLabelText(/ชื่อบัตร/), { target: { value: 'KTC typed' } });
      fireEvent.change(document.getElementById('cc-limit') as HTMLInputElement, { target: { value: '50000' } });
      fireEvent.blur(document.getElementById('cc-limit') as HTMLInputElement);
      const creditLimitBefore = (document.getElementById('cc-limit') as HTMLInputElement).value;

      fireEvent.click(screen.getByRole('radio', { name: 'สินเชื่อบ้าน' }));
      act(() => { jest.advanceTimersByTime(100); });

      expect(screen.getByRole('heading', { name: 'เพิ่มสินเชื่อ' })).toBeInTheDocument();
      expect(document.getElementById('cc-limit')).toBeNull();
      expect(document.getElementById('cc-statement')).toBeNull();
      expect(screen.getByLabelText(/ยอดเงินกู้/)).toBeInTheDocument();
      expect(screen.getByLabelText(/ชื่อผู้ให้กู้/)).toHaveValue('KTC typed');
      const loanRadio = screen.getByRole('radio', { name: 'สินเชื่อบ้าน' });
      expect(loanRadio).toHaveAttribute('aria-checked', 'true');
      expect(document.activeElement).toBe(loanRadio);

      fireEvent.change(screen.getByLabelText(/ชื่อผู้ให้กู้/), { target: { value: 'Latest name' } });
      fireEvent.click(screen.getByRole('radio', { name: 'บัตรเครดิต' }));
      act(() => { jest.advanceTimersByTime(100); });

      expect(screen.getByLabelText(/ชื่อบัตร/)).toHaveValue('Latest name');
      expect((document.getElementById('cc-limit') as HTMLInputElement).value).toBe(creditLimitBefore);
      const creditRadio = screen.getByRole('radio', { name: 'บัตรเครดิต' });
      expect(creditRadio).toHaveAttribute('aria-checked', 'true');
      expect(document.activeElement).toBe(creditRadio);
    } finally {
      jest.useRealTimers();
    }
  });

  test('AC-LFS-11 / E-LFS-6: inline save toasts, refetches, keeps the sheet open and the unsaved identity edit', async () => {
    mockQuery = { card: 'cc_loan_1' };
    jest.mocked(creditCardAPI.getCards).mockResolvedValue({ cards: [loanCard], totals: null } as never);
    jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [pagePlan] } as never);
    render(<CreditCardsPage />);
    await waitFor(() => expect(creditCardAPI.getCards).toHaveBeenCalled());

    fireEvent.click(await screen.findByRole('button', { name: /ตัวเลือกของบัตร บ้าน/, hidden: true }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'แก้ไขสินเชื่อ', hidden: true }));
    const dialog = await screen.findByRole('dialog', { name: 'แก้ไขสินเชื่อบ้าน' });

    fireEvent.change(within(dialog).getByLabelText(/ชื่อผู้ให้กู้/), { target: { value: 'ยังไม่บันทึก' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'แก้ค่างวด งวด 2' }));
    fireEvent.change(within(dialog).getByLabelText('ค่างวดใหม่ (บาท)'), { target: { value: '1200' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'ดูตัวอย่าง' })); });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'บันทึกค่างวดใหม่' })).toBeEnabled());

    const refreshedPlan = { ...pagePlan, schedule: schedule.map(row => (row.no >= 2 ? { ...row, payment: 1200 } : row)) };
    jest.mocked(creditCardAPI.getPlans).mockResolvedValue({ plans: [refreshedPlan] } as never);
    jest.mocked(creditCardAPI.getCards).mockResolvedValue({ cards: [{ ...loanCard, name: 'ค่าจากเซิร์ฟเวอร์' }], totals: null } as never);
    const plansCallsBefore = jest.mocked(creditCardAPI.getPlans).mock.calls.length;
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'บันทึกค่างวดใหม่' })); });

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('ปรับค่างวดและตารางผ่อนแล้ว'));
    expect(jest.mocked(creditCardAPI.getPlans).mock.calls.length).toBeGreaterThan(plansCallsBefore);
    expect(creditCardAPI.saveCard).not.toHaveBeenCalled();
    const stillOpen = screen.getByRole('dialog', { name: 'แก้ไขสินเชื่อบ้าน' });
    expect(within(stillOpen).getByLabelText(/ชื่อผู้ให้กู้/)).toHaveValue('ยังไม่บันทึก');
    // The live plan prop refreshed: row 2 now shows the server's new amount.
    await waitFor(() => expect(within(stillOpen).getAllByText(/1,200\.00/).length).toBeGreaterThan(0));
  });
});
