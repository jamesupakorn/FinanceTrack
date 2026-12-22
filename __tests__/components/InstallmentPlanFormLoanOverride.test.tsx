// BR-CC-044 / ADR-038 / I-5 — the "ค่างวดที่ต้องการ" override field in InstallmentPlanForm's loan mode.
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InstallmentPlanForm from '../../src/frontend/components/InstallmentPlanForm';
import { buildSchedule, getCurrentMonthKey, round2 } from '../../src/shared/utils/creditCardUtils';
import { applyLoanMonthlyPaymentOverride, editFutureLoanInstallment } from '../../src/shared/utils/loanPaymentMath';

jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));

const loan = { id: 'cc_loan_1', name: 'บ้านลาดพร้าว', cardType: 'home_loan', bankIssuer: 'kbank', dueDay: 5, statementDay: 'EOM' };
const credit = { id: 'cc_card_1', name: 'KTC', statementDay: 25, dueDay: 10 };
const nextYear = Number(getCurrentMonthKey().slice(0, 4)) + 1;

async function fillLoan(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/ชื่อสัญญา/), 'สัญญา 123');
  await user.type(screen.getByLabelText(/ยอดเงินกู้/), '1200');
  await user.type(screen.getByLabelText(/อัตราดอกเบี้ยต่อปี/), '6');
  await user.selectOptions(screen.getByRole('combobox', { name: 'ปี (พ.ศ.)' }), String(nextYear));
  await user.selectOptions(screen.getByRole('combobox', { name: 'เดือน' }), '3');
}

const LOAN_INPUT = {
  totalPrice: 1200,
  months: 6,
  startMonth: '2026-01',
  annualRate: 6,
  interestMode: 'calculated',
  calcMethod: 'effective'
};
const freshSchedule = buildSchedule(LOAN_INPUT).schedule;
const calculatedFirstPayment = freshSchedule[0].payment;

function makeZeroPaidPlan(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ip_loan_1',
    cardId: 'cc_loan_1',
    itemName: 'สัญญาเดิม',
    totalPrice: 1200,
    months: 6,
    startMonth: '2026-01',
    purchaseDate: '2025-12-15',
    interestMode: 'calculated',
    annualRate: 6,
    calcMethod: 'effective',
    schedule: [{ no: 1, dueMonth: '2026-01', payment: calculatedFirstPayment, principal: 0, interest: 0, paid: false }],
    ...overrides
  };
}

describe('InstallmentPlanForm — loan installment payment override (I-5)', () => {
  test('does not steal focus from an input selected before initial focus runs', () => {
    jest.useFakeTimers();
    const { unmount } = render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" />);
    try {
      const input = screen.getByLabelText(/ยอดเงินกู้/);
      input.focus();
      act(() => jest.advanceTimersByTime(40));
      expect(input).toHaveFocus();
    } finally {
      unmount();
      jest.useRealTimers();
    }
  });

  test('still focuses the first input when focus is outside', () => {
    jest.useFakeTimers();
    const { unmount } = render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" />);
    try {
      act(() => jest.advanceTimersByTime(40));
      expect(screen.getByLabelText(/ชื่อสัญญา/)).toHaveFocus();
    } finally {
      unmount();
      jest.useRealTimers();
    }
  });

  test('AC-LPO-15: visible in Case B when months > 1, hidden at months = 1 and in non-loan mode', async () => {
    const user = userEvent.setup();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" />);
    expect(screen.getByLabelText('ค่างวดที่ต้องการ (บาท)')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/จำนวนงวด/), 'custom');
    const custom = document.querySelector('input[name="months"]') as HTMLInputElement;
    await user.clear(custom);
    await user.type(custom, '1');
    expect(screen.queryByLabelText('ค่างวดที่ต้องการ (บาท)')).toBeNull();

    const { unmount } = render(<InstallmentPlanForm open cards={[credit]} lockedCardId="cc_card_1" />);
    expect(screen.queryByLabelText('ค่างวดที่ต้องการ (บาท)')).toBeNull();
    unmount();
  });

  test('AC-LPO-15: hidden when financialsLocked (plan with a paid installment)', () => {
    const plan = makeZeroPaidPlan({
      schedule: [
        { no: 1, dueMonth: '2026-01', payment: 100, principal: 100, interest: 0, paid: true },
        { no: 2, dueMonth: '2026-02', payment: 100, principal: 100, interest: 0, paid: false }
      ],
      months: 6
    });
    render(<InstallmentPlanForm open cards={[loan]} plan={plan} />);
    expect(screen.queryByLabelText('ค่างวดที่ต้องการ (บาท)')).toBeNull();
  });

  // OQ-B2 (decided 2026-12-13): with no stored field the prefill uses the server's verified inference
  // (resolveLoanPaymentOverride) — a bare row-1 difference is no longer enough.
  test('AC-LPO-16 / OQ-B2: Case A prefills a verified legacy override, empty when row 1 equals the fresh schedule', () => {
    const verified = applyLoanMonthlyPaymentOverride({ ...LOAN_INPUT, schedule: freshSchedule }, 210);
    if (!verified.ok) throw new Error(verified.reason);
    const legacy = makeZeroPaidPlan({ schedule: verified.value.schedule });
    const { unmount } = render(<InstallmentPlanForm open cards={[loan]} plan={legacy} />);
    const input = screen.getByLabelText('ค่างวดที่ต้องการ (บาท)') as HTMLInputElement;
    expect(input.value).toBe('210.00');
    unmount();

    const equal = makeZeroPaidPlan({ schedule: freshSchedule });
    render(<InstallmentPlanForm open cards={[loan]} plan={equal} />);
    const input2 = screen.getByLabelText('ค่างวดที่ต้องการ (บาท)') as HTMLInputElement;
    expect(input2.value).toBe('');
  });

  test('OQ-B2: the stored monthlyPaymentOverride field is used first', () => {
    const plan = makeZeroPaidPlan({ schedule: freshSchedule, monthlyPaymentOverride: 300 });
    render(<InstallmentPlanForm open cards={[loan]} plan={plan} />);
    expect((screen.getByLabelText('ค่างวดที่ต้องการ (บาท)') as HTMLInputElement).value).toBe('300.00');
  });

  test('OQ-B2 / E-8: a zero-paid plan with a row-1 one-off future edit prefills empty', () => {
    const edited = editFutureLoanInstallment({ ...LOAN_INPUT, schedule: freshSchedule }, 1, 250);
    if (!edited.ok) throw new Error(edited.reason);
    expect(edited.value.schedule[0].payment).toBe(250);
    render(<InstallmentPlanForm open cards={[loan]} plan={makeZeroPaidPlan({ schedule: edited.value.schedule })} />);
    expect((screen.getByLabelText('ค่างวดที่ต้องการ (บาท)') as HTMLInputElement).value).toBe('');
  });

  test('OQ-B2: a rounding-cent level row 1 prefills empty', () => {
    const schedule = freshSchedule.map((row, index) => (index === 0 ? { ...row, payment: round2(row.payment + 0.01) } : row));
    render(<InstallmentPlanForm open cards={[loan]} plan={makeZeroPaidPlan({ schedule })} />);
    expect((screen.getByLabelText('ค่างวดที่ต้องการ (บาท)') as HTMLInputElement).value).toBe('');
  });

  test('AC-LPO-17/19: a valid override updates the preview and is forwarded to onSubmit', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" onSubmit={onSubmit} />);
    await fillLoan(user);
    const override = screen.getByLabelText('ค่างวดที่ต้องการ (บาท)');
    await user.type(override, '50');
    await user.tab();

    expect(screen.getByText('ยอดชำระต่องวด (กำหนดเอง)')).toBeInTheDocument();
    expect(screen.getByText('ยอดงวดสุดท้าย')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][1]).toEqual({ paidInstallmentNos: [], monthlyPaymentOverride: 50 });
  });

  test('AC-LPO-18: an override that fails the client helper blocks submit and shows the mapped error', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" onSubmit={onSubmit} />);
    await fillLoan(user);
    const override = screen.getByLabelText('ค่างวดที่ต้องการ (บาท)');
    // over the first row's payoff for a 1200/6mo/6% loan
    await user.type(override, '100000');
    await user.tab();

    await user.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(override).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(override);
  });

  test('AC-LPO-20: an empty override field submits with exactly the pre-feature arguments', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" onSubmit={onSubmit} />);
    await fillLoan(user);
    await user.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]).toHaveLength(1);
  });
});
