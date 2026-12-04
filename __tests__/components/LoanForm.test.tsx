import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LoanForm from '../../src/frontend/components/LoanForm';
import { addMonths, getCurrentMonthKey } from '../../src/shared/utils/creditCardUtils';

jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));

const loanCard = {
  id: 'cc_loan_1',
  name: 'บ้านลาดพร้าว',
  bankIssuer: 'kbank',
  bankName: 'กสิกรไทย',
  bankAccountId: 'bank-1',
  last4: '1234',
  color: '#138f2d',
  creditLimit: 0,
  annualRate: 16,
  minPaymentPercent: 10,
  statementDay: 'EOM',
  dueDay: 5,
  cardType: 'home_loan'
};
const loanPlan = {
  id: 'plan-loan-1',
  itemName: 'สัญญาบ้าน',
  status: 'ongoing',
  schedule: [
    { no: 1, dueMonth: '2026-10', payment: 1000, principal: 900, interest: 100, paid: true },
    { no: 2, dueMonth: '2026-11', payment: 1000, principal: 910, interest: 90, paid: false },
    { no: 3, dueMonth: '2026-12', payment: 1000, principal: 920, interest: 80, paid: false }
  ],
  nextUnpaid: { no: 2 }
};

test('create submits loan identity and schedule together with the existing card defaults', async () => {
  const user = userEvent.setup();
  const onSubmit = jest.fn();
  render(
    <LoanForm
      open
      initialDraft={{ cardType: 'home_loan' }}
      onSubmit={onSubmit}
      onClose={jest.fn()}
    />
  );

  await user.type(screen.getByLabelText(/ชื่อผู้ให้กู้/), 'บ้านลาดพร้าว');
  await user.type(screen.getByLabelText(/ชื่อสัญญา/), 'สัญญาบ้าน');
  await user.type(screen.getByLabelText(/ยอดเงินกู้/), '1000000');
  await user.type(screen.getByLabelText(/อัตราดอกเบี้ยต่อปี/), '5.5');
  fireEvent.change(screen.getByLabelText(/เดือนงวดแรก/), {
    target: { value: addMonths(getCurrentMonthKey(), 1) }
  });
  await user.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อและตารางผ่อน' }));

  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit.mock.calls[0][0]).toMatchObject({
    name: 'บ้านลาดพร้าว',
    cardType: 'home_loan',
    creditLimit: 0,
    loanPlan: {
      itemName: 'สัญญาบ้าน',
      totalPrice: 1000000,
      months: 12,
      annualRate: 5.5,
      startMonth: addMonths(getCurrentMonthKey(), 1),
      calcMethod: 'effective',
      interestMode: 'calculated'
    },
    paidInstallmentNos: []
  });
  expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('id');
});

test('edit omits cardType and preserves stored card-only fields in its payload', async () => {
  const user = userEvent.setup();
  const onSubmit = jest.fn();
  render(<LoanForm open card={loanCard} onSubmit={onSubmit} onClose={jest.fn()} />);

  await user.clear(screen.getByLabelText(/ชื่อผู้ให้กู้/));
  await user.type(screen.getByLabelText(/ชื่อผู้ให้กู้/), 'บ้านใหม่');
  await user.click(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' }));

  expect(onSubmit).toHaveBeenCalledTimes(1);
  const payload = onSubmit.mock.calls[0][0];
  expect(payload).toMatchObject({
    id: 'cc_loan_1',
    name: 'บ้านใหม่',
    creditLimit: 0,
    annualRate: 16,
    minPaymentPercent: 10,
    statementDay: 'EOM',
    dueDay: 5
  });
  expect(payload).not.toHaveProperty('cardType');
});

test('edit does not reseed identity fields when the parent refetches the same card id', async () => {
  const user = userEvent.setup();
  const onSubmit = jest.fn();
  const { rerender } = render(<LoanForm open card={loanCard} plan={loanPlan} onSubmit={onSubmit} />);

  await user.clear(screen.getByLabelText(/ชื่อผู้ให้กู้/));
  await user.type(screen.getByLabelText(/ชื่อผู้ให้กู้/), 'ยังไม่บันทึก');
  rerender(
    <LoanForm
      open
      card={{ ...loanCard, name: 'ค่าจากเซิร์ฟเวอร์' }}
      plan={{ ...loanPlan, schedule: loanPlan.schedule.map(row => ({ ...row, payment: 1100 })) }}
      onSubmit={onSubmit}
    />
  );

  await waitFor(() => expect(screen.getByLabelText(/ชื่อผู้ให้กู้/)).toHaveValue('ยังไม่บันทึก'));
});

test('edit with a plan lists all rows and disables identity-save while the inline editor is open', async () => {
  const user = userEvent.setup();
  render(<LoanForm open card={loanCard} plan={loanPlan} onSubmit={jest.fn()} />);

  expect(screen.getByRole('heading', { name: /ตารางผ่อน · 3 งวด · ชำระแล้ว 1 งวด/ })).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: /แก้ค่างวด งวด/ })).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'แก้ค่างวด งวด 1' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'แก้ค่างวด งวด 2' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'บันทึกสินเชื่อ' })).toBeDisabled());
  expect(screen.getByText('ยืนยันหรือยกเลิกการแก้ค่างวดก่อนบันทึกสินเชื่อ')).toBeInTheDocument();
});
