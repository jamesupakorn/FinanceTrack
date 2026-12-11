// Stage 4 tester supplement — loan-installment-payment-override (I-5 + UX Review additions).
// Covers what InstallmentPlanFormLoanOverride.test.tsx does not assert: the preview's actual numbers
// (AC-LPO-17), the "ยอดงวดสุดท้าย" text-warn + AlertTriangle rule (UX Review point 2), the override being
// its own input outside the read-only aria-live preview (UX Review point 1), the mapped error text and
// the client-only "> 0" check (AC-LPO-18), the Case B backdated-confirm path (AC-LPO-19), and E-LPO-11 (months → 1 hides and ignores the value).
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InstallmentPlanForm from '../../src/frontend/components/InstallmentPlanForm';
import { buildSchedule, getCurrentMonthKey, round2 } from '../../src/shared/utils/creditCardUtils';
import { formatCurrency } from '../../src/shared/utils/frontend/numberUtils';
import { applyLoanMonthlyPaymentOverride } from '../../src/shared/utils/loanPaymentMath';

jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));

const loan = { id: 'cc_loan_1', name: 'บ้านลาดพร้าว', cardType: 'home_loan', bankIssuer: 'kbank', dueDay: 5, statementDay: 'EOM' };
const credit = { id: 'cc_card_1', name: 'KTC', statementDay: 25, dueDay: 10 };
const nextYear = Number(getCurrentMonthKey().slice(0, 4)) + 1;
const START = `${nextYear}-03`;
const FIELD = 'ค่างวดที่ต้องการ (บาท)';

function expected(x: number) {
  const input = { totalPrice: 1200, months: 12, startMonth: START, annualRate: 6, interestMode: 'calculated' as const, calcMethod: 'effective' as const };
  const computed = buildSchedule(input);
  const result = applyLoanMonthlyPaymentOverride({ ...input, schedule: computed.schedule }, x);
  if (!result.ok) throw new Error(result.reason);
  return { calculated: computed, overridden: result.value };
}

async function fillLoan(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/ชื่อสัญญา/), 'สัญญา 123');
  await user.type(screen.getByLabelText(/ยอดเงินกู้/), '1200');
  await user.type(screen.getByLabelText(/อัตราดอกเบี้ยต่อปี/), '6');
  await user.selectOptions(screen.getByRole('combobox', { name: 'ปี (พ.ศ.)' }), String(nextYear));
  await user.selectOptions(screen.getByRole('combobox', { name: 'เดือน' }), '3');
}

function previewBox() {
  return screen.getByRole('heading', { name: 'สรุปแผนผ่อน' }).parentElement as HTMLElement;
}

function previewValue(label: string | RegExp) {
  return (within(previewBox()).getByText(label).parentElement as HTMLElement).lastElementChild as HTMLElement;
}

describe('InstallmentPlanForm override — tester supplement', () => {
  test('UX Review 1: the override is a separate labelled input, not inside the read-only aria-live preview', async () => {
    const user = userEvent.setup();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" />);
    await fillLoan(user);
    const input = screen.getByLabelText(FIELD);
    expect(previewBox()).toHaveAttribute('aria-live', 'polite');
    expect(previewBox().contains(input)).toBe(false);
    expect(within(previewBox()).queryByRole('textbox')).toBeNull();
  });

  test('AC-LPO-17: preview shows X as ยอดชำระต่องวด (กำหนดเอง), helper totals, and the helper final row; empty field = today', async () => {
    const user = userEvent.setup();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" />);
    await fillLoan(user);
    const { calculated, overridden } = expected(100);

    // empty field → today's preview: no suffix, no final-row line, calculated figures
    expect(previewValue('ยอดชำระต่องวด')).toHaveTextContent(`${formatCurrency(calculated.monthlyPayment)} บาท`);
    expect(within(previewBox()).queryByText('ยอดงวดสุดท้าย')).toBeNull();
    expect(previewValue('ยอดชำระทั้งหมด')).toHaveTextContent(`${formatCurrency(calculated.totalPayable)} บาท`);

    await user.type(screen.getByLabelText(FIELD), '100');
    await user.tab();

    expect(previewValue('ยอดชำระต่องวด (กำหนดเอง)')).toHaveTextContent(`${formatCurrency(100)} บาท`);
    expect(previewValue('ดอกเบี้ยรวม')).toHaveTextContent(`${formatCurrency(overridden.totalInterest)} บาท`);
    expect(previewValue('ยอดชำระทั้งหมด')).toHaveTextContent(`${formatCurrency(overridden.totalPayable)} บาท`);
    expect(previewValue('ยอดงวดสุดท้าย')).toHaveTextContent(`${formatCurrency(overridden.schedule[11].payment)} บาท`);
  });

  test('UX Review 2: final row close to X → plain text-primary, no warning icon', async () => {
    const user = userEvent.setup();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" />);
    await fillLoan(user);
    const x = 100; // calculated ≈ 103.28 → final row ≈ 137 (< 1.5×)
    const { overridden } = expected(x);
    expect(overridden.schedule[11].payment).toBeLessThan(x * 1.5);
    await user.type(screen.getByLabelText(FIELD), String(x));
    await user.tab();
    const value = previewValue('ยอดงวดสุดท้าย');
    expect(value).toHaveClass('text-primary');
    expect(value).not.toHaveClass('text-warn');
    expect(value.querySelector('svg')).toBeNull();
  });

  test('UX Review 2: final row > 1.5× X → text-warn with an inline 14px AlertTriangle', async () => {
    const user = userEvent.setup();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" />);
    await fillLoan(user);
    const x = 50;
    const { overridden } = expected(x);
    expect(overridden.schedule[11].payment).toBeGreaterThan(x * 1.5);
    await user.type(screen.getByLabelText(FIELD), String(x));
    await user.tab();
    const value = previewValue('ยอดงวดสุดท้าย');
    expect(value).toHaveClass('text-warn');
    expect(value).not.toHaveClass('text-primary');
    const icon = value.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute('width', '14');
  });

  test('spec §4 (early close): final row < 0.5× X with X above the calculated payment → no warning', async () => {
    // Previously warned (UX Review 2 low branch). A small final row is now the expected result of
    // over-paying, so the < 0.5× branch is suppressed whenever X > calculated (spec.md §4).
    const user = userEvent.setup();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" />);
    await fillLoan(user);
    const calc = expected(103).calculated.monthlyPayment;
    const x = round2(calc * 1.08);
    const { overridden } = expected(x);
    expect(overridden.schedule).toHaveLength(12); // no early close at this X
    expect(overridden.schedule[11].payment).toBeLessThan(x * 0.5);
    await user.type(screen.getByLabelText(FIELD), String(x));
    await user.tab();
    const value = previewValue('ยอดงวดสุดท้าย');
    expect(value).toHaveClass('text-primary');
    expect(value).not.toHaveClass('text-warn');
    expect(value.querySelector('svg')).toBeNull();
  });

  test('AC-EC-6: X well above calculated closes early — no error, true last month, installment count, no warning', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" onSubmit={onSubmit} />);
    await fillLoan(user);
    const x = 300; // calculated ≈ 103.28 → closes at row 5
    const { overridden } = expected(x);
    const k = overridden.schedule.length;
    expect(k).toBeLessThan(12);
    await user.type(screen.getByLabelText(FIELD), String(x));
    await user.tab();
    const field = screen.getByLabelText(FIELD);
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(document.getElementById('plan-monthlyPaymentOverride-error')).toBeNull();
    expect(previewValue('จำนวนงวด')).toHaveTextContent(`ผ่อนทั้งหมด ${k} งวด (จาก 12 งวด)`);
    const lastRow = overridden.schedule[k - 1];
    expect(lastRow.payment).toBeLessThanOrEqual(x);
    const finalValue = previewValue('ยอดงวดสุดท้าย');
    expect(finalValue).toHaveTextContent(`${formatCurrency(lastRow.payment)} บาท`);
    expect(finalValue).toHaveClass('text-primary');
    expect(finalValue.querySelector('svg')).toBeNull();
    expect(previewValue('ยอดชำระทั้งหมด')).toHaveTextContent(`${formatCurrency(overridden.totalPayable)} บาท`);
  });

  test('AC-EC-6: helper text explains the early-close behaviour; no count row without early close', async () => {
    const user = userEvent.setup();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" />);
    await fillLoan(user);
    expect(document.getElementById('ip-payment-override-help')).toHaveTextContent('สินเชื่อจะปิดเร็วขึ้นและงวดสุดท้ายจะเป็นยอดที่เหลือ');
    await user.type(screen.getByLabelText(FIELD), '100');
    await user.tab();
    expect(within(previewBox()).queryByText('จำนวนงวด')).toBeNull();
  });

  test('AC-LPO-18: a helper-rejected override shows the mapped FR-7 text under the field and blocks submit', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" onSubmit={onSubmit} />);
    await fillLoan(user);
    await user.type(screen.getByLabelText(FIELD), '100000');
    await user.tab();
    await user.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' }));
    expect(onSubmit).not.toHaveBeenCalled();
    const field = screen.getByLabelText(FIELD);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById('plan-monthlyPaymentOverride-error')).toHaveTextContent('ยอดที่กรอกเกินยอดปิดสินเชื่อ');
    expect(field.getAttribute('aria-describedby')).toContain('plan-monthlyPaymentOverride-error');
    expect(document.activeElement).toBe(field);
  });

  test('AC-LPO-18 / E-LPO-2: non-numeric or zero shows "กรุณากรอกค่างวดมากกว่า 0" and blocks submit', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" onSubmit={onSubmit} />);
    await fillLoan(user);
    await user.type(screen.getByLabelText(FIELD), 'abc');
    await user.tab();
    expect(document.getElementById('plan-monthlyPaymentOverride-error')).toHaveTextContent('กรุณากรอกค่างวดมากกว่า 0');
    await user.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText(FIELD));

    await user.clear(screen.getByLabelText(FIELD));
    await user.type(screen.getByLabelText(FIELD), '0');
    await user.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.getElementById('plan-monthlyPaymentOverride-error')).toHaveTextContent('กรุณากรอกค่างวดมากกว่า 0');
  });

  test('E-LPO-11: months → 1 hides the field, the value is ignored on submit, and reappears for months > 1', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<InstallmentPlanForm open cards={[loan]} lockedCardId="cc_loan_1" onSubmit={onSubmit} />);
    await fillLoan(user);
    await user.type(screen.getByLabelText(FIELD), '100');
    await user.tab();

    await user.selectOptions(screen.getByLabelText(/จำนวนงวด/), 'custom');
    const custom = document.querySelector('input[name="months"]') as HTMLInputElement;
    await user.clear(custom);
    await user.type(custom, '1');
    await user.tab();
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(within(previewBox()).queryByText('ยอดงวดสุดท้าย')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]).toHaveLength(1);

    await user.clear(custom);
    await user.type(custom, '6');
    expect((screen.getByLabelText(FIELD) as HTMLInputElement).value).toBe('100.00');
  });

  test('Case A: prefilled field shows the "กำหนดเองไว้ก่อนหน้า" helper, and resubmits the stored amount', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    const input = { totalPrice: 120000, months: 12, startMonth: START, annualRate: 6, interestMode: 'calculated' as const, calcMethod: 'effective' as const };
    const calc = buildSchedule(input);
    const over = applyLoanMonthlyPaymentOverride({ ...input, schedule: calc.schedule }, 10000);
    if (!over.ok) throw new Error('fixture');
    const plan = {
      id: 'ip_1', cardId: 'cc_loan_1', itemName: 'สัญญาเดิม', purchaseDate: `${nextYear}-02-15`,
      ...input, schedule: over.value.schedule
    };
    render(<InstallmentPlanForm open cards={[loan]} plan={plan} onSubmit={onSubmit} />);
    const field = screen.getByLabelText(FIELD) as HTMLInputElement;
    expect(field.value).toBe('10,000.00');
    expect(screen.getByText(/ค่างวดนี้กำหนดเองไว้ก่อนหน้า/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /บันทึก/ }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][1]).toEqual({ paidInstallmentNos: [], monthlyPaymentOverride: 10000 });
  });
});

describe('AC-LPO-19: Case B backdated-confirm path forwards the override', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date(2026, 9, 17, 3, 0, 0), // current month 2026-10
      doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'queueMicrotask', 'nextTick']
    });
  });
  afterEach(() => jest.useRealTimers());

  test('override survives the backdated dialog and reaches onSubmit with paidInstallmentNos', async () => {
    const onSubmit = jest.fn();
    render(<InstallmentPlanForm open cards={[{ ...loan, statementDay: undefined }]} lockedCardId="cc_loan_1" onSubmit={onSubmit} />);
    fireEvent.change(document.querySelector<HTMLInputElement>('[name="itemName"]')!, { target: { value: 'สัญญา 999' } });
    fireEvent.change(document.querySelector<HTMLInputElement>('[name="totalPrice"]')!, { target: { value: '120000' } });
    fireEvent.change(document.querySelector<HTMLInputElement>('[name="annualRate"]')!, { target: { value: '0' } });
    fireEvent.change(document.querySelector<HTMLInputElement>('[name="monthlyPaymentOverride"]')!, { target: { value: '9000' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' }));

    const dialog = screen.getByRole('dialog', { name: /มีงวดที่ถึงกำหนดแล้ว/ });
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'ยืนยัน' })); });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][1]).toMatchObject({ monthlyPaymentOverride: 9000 });
    expect(Array.isArray(onSubmit.mock.calls[0][1].paidInstallmentNos)).toBe(true);
  });
});
