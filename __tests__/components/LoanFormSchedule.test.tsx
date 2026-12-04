import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LoanFormSchedule from '../../src/frontend/components/LoanFormSchedule';
import { creditCardAPI } from '../../src/shared/utils/frontend/apiUtils';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  creditCardAPI: {
    previewLoanInstallment: jest.fn(),
    editLoanInstallment: jest.fn()
  }
}));

const schedule = [
  { no: 1, dueMonth: '2026-10', payment: 1000, principal: 900, interest: 100, paid: true },
  { no: 2, dueMonth: '2026-11', payment: 1000, principal: 910, interest: 90, paid: false },
  { no: 3, dueMonth: '2026-12', payment: 1000, principal: 920, interest: 80, paid: false }
];

const plan = {
  id: 'plan-loan-1',
  itemName: 'บ้านลาดพร้าว',
  status: 'ongoing',
  schedule,
  nextUnpaid: schedule[1]
};

const preview = {
  totalInterest: 120,
  totalPayable: 3120,
  schedule: [
    schedule[0],
    { ...schedule[1], payment: 1200 },
    { ...schedule[2], dueMonth: '2026-12', payment: 920 }
  ]
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(creditCardAPI.previewLoanInstallment).mockResolvedValue({ preview } as never);
  jest.mocked(creditCardAPI.editLoanInstallment).mockResolvedValue({ plan } as never);
});

test('previews the selected unpaid row, gates save, saves separately, and restores trigger focus', async () => {
  const user = userEvent.setup();
  const onEdited = jest.fn();
  const onBusyChange = jest.fn();
  const onEditorOpenChange = jest.fn();
  render(
    <LoanFormSchedule
      plan={plan}
      onEdited={onEdited}
      onBusyChange={onBusyChange}
      onEditorOpenChange={onEditorOpenChange}
    />
  );

  expect(screen.getAllByRole('button', { name: /แก้ค่างวด งวด/ })).toHaveLength(2);
  expect(screen.queryByRole('button', { name: /แก้ค่างวด งวด 1/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'แก้ค่างวด งวด 2' }));

  const editor = screen.getByRole('group', { name: /งวด 2/ });
  const input = within(editor).getByLabelText('ค่างวดใหม่ (บาท)');
  expect(input).toHaveValue('1000');
  const save = within(editor).getByRole('button', { name: 'บันทึกค่างวดใหม่' });
  expect(save).toBeDisabled();

  fireEvent.change(input, { target: { value: '1200' } });
  await user.click(within(editor).getByRole('button', { name: 'ดูตัวอย่าง' }));
  expect(creditCardAPI.previewLoanInstallment).toHaveBeenCalledWith('plan-loan-1', 2, '1200');
  expect(await within(editor).findByText('ดอกเบี้ยรวม 120.00 บาท')).toBeInTheDocument();
  expect(within(editor).getByText('ยอดชำระรวม 3,120.00 บาท')).toBeInTheDocument();
  expect(within(editor).getByText(/งวดสุดท้าย ธ\.ค\./)).toBeInTheDocument();
  expect(save).toBeEnabled();

  await user.click(save);
  await waitFor(() => expect(creditCardAPI.editLoanInstallment).toHaveBeenCalledWith('plan-loan-1', 2, '1200'));
  expect(onEdited).toHaveBeenCalledWith(plan);
  expect(onEditorOpenChange).toHaveBeenLastCalledWith(false);
  expect(screen.queryByRole('group', { name: /งวด 2/ })).toBeNull();
  await waitFor(() => expect(screen.getByRole('button', { name: 'แก้ค่างวด งวด 2' })).toHaveFocus());
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
});

test('a rejected edit shows the mapped inline message and keeps the editor open', async () => {
  const user = userEvent.setup();
  const onEdited = jest.fn();
  const error = Object.assign(new Error('paid_after_target'), { code: 'paid_after_target' });
  jest.mocked(creditCardAPI.editLoanInstallment).mockRejectedValue(error);
  render(<LoanFormSchedule plan={plan} onEdited={onEdited} />);

  await user.click(screen.getByRole('button', { name: 'แก้ค่างวด งวด 2' }));
  const editor = screen.getByRole('group', { name: /งวด 2/ });
  fireEvent.change(within(editor).getByLabelText('ค่างวดใหม่ (บาท)'), { target: { value: '1200' } });
  await user.click(within(editor).getByRole('button', { name: 'ดูตัวอย่าง' }));
  await within(editor).findByText('ดอกเบี้ยรวม 120.00 บาท');
  await user.click(within(editor).getByRole('button', { name: 'บันทึกค่างวดใหม่' }));

  expect(await within(editor).findByRole('alert')).toHaveTextContent(
    'มีงวดหลังจากนี้ที่ชำระแล้ว จึงแก้ค่างวดนี้ไม่ได้'
  );
  expect(onEdited).not.toHaveBeenCalled();
  expect(within(editor).getByLabelText('ค่างวดใหม่ (บาท)')).toHaveValue('1200');
});

test('M-1: a tap that blurs the input (focus already on ยกเลิก) closes the editor on the first click, not the second', async () => {
  // Reproduces the review's jsdom probe: a pointer tap moves focus on mousedown before the click fires, so
  // the input's onBlur → runPreview() always runs first. Previously, previewing=true fed into `busy`, which
  // disabled ยกเลิก/other triggers/onBusyChange — swallowing this exact click.
  let resolvePreview: (value: unknown) => void = () => {};
  jest.mocked(creditCardAPI.previewLoanInstallment).mockImplementation(
    () => new Promise(resolve => { resolvePreview = resolve; })
  );
  const onBusyChange = jest.fn();
  render(<LoanFormSchedule plan={plan} onEdited={jest.fn()} onBusyChange={onBusyChange} />);

  fireEvent.click(screen.getByRole('button', { name: 'แก้ค่างวด งวด 2' }));
  const editor = screen.getByRole('group', { name: /งวด 2/ });
  const input = within(editor).getByLabelText('ค่างวดใหม่ (บาท)');
  const cancelButton = within(editor).getByRole('button', { name: 'ยกเลิก' });

  // Move focus to ยกเลิก (as a real mousedown would, before the click lands) — this fires the input's blur.
  fireEvent.blur(input, { relatedTarget: cancelButton });
  cancelButton.focus();

  // The preview is still in flight: previewing=true, but this must not disable ยกเลิก, another row's
  // trigger, or (via onBusyChange) the sheet's close controls — only an actual save may do that.
  expect(cancelButton).toBeEnabled();
  expect(screen.getByRole('button', { name: 'แก้ค่างวด งวด 3' })).toBeEnabled();
  expect(onBusyChange).not.toHaveBeenCalledWith(true);

  fireEvent.click(cancelButton);
  expect(screen.queryByRole('group', { name: /งวด 2/ })).toBeNull();

  // The stray preview resolves after the editor already closed — it must be discarded, not reopen/alter state.
  await act(async () => { resolvePreview({ preview }); });
  expect(screen.queryByRole('group', { name: /งวด 2/ })).toBeNull();
});

test('cancelled schedules render read-only with no edit triggers', () => {
  render(<LoanFormSchedule plan={{ ...plan, status: 'cancelled_early' }} onEdited={jest.fn()} />);
  expect(screen.getByText('ตารางผ่อนนี้ถูกยกเลิกแล้ว จึงแก้ค่างวดไม่ได้')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /แก้ค่างวด/ })).toBeNull();
});
