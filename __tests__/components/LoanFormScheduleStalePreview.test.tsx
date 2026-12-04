import { act, fireEvent, render, screen, within } from '@testing-library/react';
import LoanFormSchedule from '../../src/frontend/components/LoanFormSchedule';
import { creditCardAPI } from '../../src/shared/utils/frontend/apiUtils';

// Tester supplement (loan-form-split v2 review). The M-1 regression test only covers
// "cancel mid-preview". It does not exercise the stale-preview guard or the openEditor
// `saving`-only guard, and mutating either one leaves it green. These cases cover both.

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  creditCardAPI: {
    previewLoanInstallment: jest.fn(),
    editLoanInstallment: jest.fn()
  }
}));

const schedule = [
  { no: 1, dueMonth: '2026-10', payment: 1000, principal: 900, interest: 100, paid: true },
  { no: 2, dueMonth: '2026-11', payment: 1000, principal: 910, interest: 90, paid: false },
  // Same payment as row 2 on purpose: a stale row-2 preview for "1000" would otherwise
  // match row 3's prefilled value and enable its save.
  { no: 3, dueMonth: '2026-12', payment: 1000, principal: 920, interest: 80, paid: false }
];

const plan = { id: 'plan-stale', itemName: 'x', status: 'ongoing', schedule, nextUnpaid: schedule[1] };
const preview = { totalInterest: 120, totalPayable: 3120, schedule };

let resolvePreview: (value: unknown) => void = () => {};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.mocked(creditCardAPI.previewLoanInstallment).mockImplementation(
    () => new Promise(resolve => { resolvePreview = resolve; })
  );
});

afterEach(() => {
  jest.useRealTimers();
});

function openRowTwoAndBlurTowardRowThree() {
  render(<LoanFormSchedule plan={plan} onEdited={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'แก้ค่างวด งวด 2' }));
  act(() => { jest.runOnlyPendingTimers(); });
  const input2 = within(screen.getByRole('group', { name: /งวด 2/ })).getByLabelText('ค่างวดใหม่ (บาท)');
  expect(input2).toHaveFocus();
  const trigger3 = screen.getByRole('button', { name: 'แก้ค่างวด งวด 3' });
  // A real tap moves focus on mousedown, which blurs the input and starts a preview before the click.
  act(() => { trigger3.focus(); });
  expect(creditCardAPI.previewLoanInstallment).toHaveBeenCalledWith('plan-stale', 2, '1000');
  return trigger3;
}

test('E-LFS-11 mid-preview: tapping another row opens it on the first tap', () => {
  const trigger3 = openRowTwoAndBlurTowardRowThree();
  expect(trigger3).toBeEnabled();
  fireEvent.click(trigger3);
  expect(screen.getByRole('group', { name: /งวด 3/ })).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: /งวด 2/ })).toBeNull();
});

test('a row-2 preview that resolves after switching to row 3 is discarded and does not enable row 3 save', async () => {
  const trigger3 = openRowTwoAndBlurTowardRowThree();
  fireEvent.click(trigger3);
  const editor3 = screen.getByRole('group', { name: /งวด 3/ });

  await act(async () => { resolvePreview({ preview }); });

  expect(within(editor3).queryByText('ตัวอย่างหลังแก้ค่างวด')).toBeNull();
  expect(within(editor3).getByRole('button', { name: 'บันทึกค่างวดใหม่' })).toBeDisabled();
  expect(within(editor3).getByLabelText('ค่างวดใหม่ (บาท)')).toBeEnabled();
  expect(within(editor3).queryByRole('alert')).toBeNull();
});

test('a row-2 preview that rejects after switching to row 3 shows no error in row 3', async () => {
  let rejectPreview: (reason: unknown) => void = () => {};
  jest.mocked(creditCardAPI.previewLoanInstallment).mockImplementation(
    () => new Promise((_, reject) => { rejectPreview = reject; })
  );
  const trigger3 = openRowTwoAndBlurTowardRowThree();
  fireEvent.click(trigger3);
  const editor3 = screen.getByRole('group', { name: /งวด 3/ });

  await act(async () => { rejectPreview(Object.assign(new Error('paid_after_target'), { code: 'paid_after_target' })); });

  expect(within(editor3).queryByRole('alert')).toBeNull();
});
