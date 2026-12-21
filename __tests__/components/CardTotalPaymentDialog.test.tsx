import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CardTotalPaymentDialog from '../../src/frontend/components/CardTotalPaymentDialog';
import { creditCardAPI } from '../../src/shared/utils/frontend/apiUtils';
import { buildRevolvingPaymentBasis } from '../../src/shared/utils/revolvingDailyInterest';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  creditCardAPI: { getRevolvingPaymentBasis: jest.fn() }
}));

const api = creditCardAPI as jest.Mocked<typeof creditCardAPI>;
const SOURCE = { cardId: 'cc_a', month: '2027-01' };
const P = '2027-02-05';
const basisFor = (totalDue: number, minPaymentDue: number, today = P) => buildRevolvingPaymentBasis({
  annualRate: 16, statementDay: 25, month: '2027-01',
  row: { carriedBalance: 0, cashbackAmount: 0, newSpend: totalDue, totalDue, minPaymentDue },
  purchases: [{ amount: totalDue, purchaseDate: '2027-01-05' }],
  today
});

const row = { name: 'บัตร A', breakdown: {
  installments: [], installmentTotal: 300,
  revolving: { newSpend: 1000, carriedBalance: 0, cashbackAmount: 0, totalDue: 1000, minPaymentDue: 100, amountDue: 1000, paymentAction: null }
} };

beforeEach(() => {
  api.getRevolvingPaymentBasis.mockReset();
  api.getRevolvingPaymentBasis.mockResolvedValue(basisFor(1000, 100));
  jest.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
});
afterEach(() => jest.restoreAllMocks());

it('defaults to cancel/full, traps focus, cancels on Escape and restores the trigger', () => {
  const trigger = document.createElement('button');
  document.body.appendChild(trigger);
  trigger.focus();
  const cancel = jest.fn();
  const { unmount } = render(<CardTotalPaymentDialog row={row} paid busy={false} onCancel={cancel} onConfirm={jest.fn()} />);
  const cancelButton = screen.getByRole('button', { name: 'ยกเลิก' });
  const confirmButton = screen.getByRole('button', { name: 'ยืนยัน' });
  expect(cancelButton).toHaveFocus();
  expect(screen.getByRole('radio', { name: /จ่ายเต็ม/ })).toBeChecked();
  confirmButton.focus();
  fireEvent.keyDown(confirmButton, { key: 'Tab' });
  expect(screen.getByRole('radio', { name: /จ่ายเต็ม/ })).toHaveFocus();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(cancel).toHaveBeenCalledTimes(1);
  unmount();
  expect(trigger).toHaveFocus();
  trigger.remove();
});

it('PP-6 sends explicit minimum with the payment date only, and shows no choice for a credit/settled cycle', async () => {
  const confirm = jest.fn().mockResolvedValue({ ok: true });
  const { rerender } = render(<CardTotalPaymentDialog row={row} paid busy={false} basisSource={SOURCE} onCancel={jest.fn()} onConfirm={confirm} />);
  const minimum = screen.getByRole('radio', { name: /จ่ายขั้นต่ำ/ });
  await waitFor(() => expect(minimum).toBeEnabled());
  expect(api.getRevolvingPaymentBasis).toHaveBeenCalledWith('cc_a', '2027-01');
  fireEvent.click(minimum);
  await waitFor(() => expect(screen.getByLabelText('วันที่ชำระ')).toHaveValue(P));
  fireEvent.click(screen.getByRole('button', { name: 'ยืนยันชำระ 100.00 ฿' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith('minimum', { paymentDate: P }));
  rerender(<CardTotalPaymentDialog row={{ ...row, breakdown: { ...row.breakdown, revolving: { ...row.breakdown.revolving, totalDue: -50 } } }} paid busy={false} basisSource={SOURCE} onCancel={jest.fn()} onConfirm={confirm} />);
  expect(screen.queryByRole('radio')).not.toBeInTheDocument();
});

it('PP-6 third radio: partial sends amount + date, full sends no payment fields', async () => {
  const user = userEvent.setup();
  const confirm = jest.fn().mockResolvedValue({ ok: true });
  render(<CardTotalPaymentDialog row={row} paid busy={false} basisSource={SOURCE} onCancel={jest.fn()} onConfirm={confirm} />);
  const partial = screen.getByRole('radio', { name: 'จ่ายบางส่วน' });
  await waitFor(() => expect(partial).toBeEnabled());
  await user.click(partial);
  await waitFor(() => expect(screen.getByLabelText('วันที่ชำระ')).toHaveValue(P));
  await user.type(screen.getByLabelText('จำนวนเงินที่ชำระ (บาท)'), '400');
  expect(await screen.findByTestId('card-payment-preview-remaining')).toHaveTextContent('600.00 ฿');
  await user.click(screen.getByRole('button', { name: 'ยืนยันชำระ 400.00 ฿' }));
  expect(confirm).toHaveBeenCalledWith('partial', { paymentAmount: '400.00', paymentDate: P });

  confirm.mockClear();
  await user.click(screen.getByRole('radio', { name: /จ่ายเต็ม/ }));
  await user.click(screen.getByRole('button', { name: 'ยืนยัน' }));
  expect(confirm).toHaveBeenCalledWith('full');
  expect(confirm.mock.calls[0]).toHaveLength(1);
});

it('PP-6 a server field outcome stays in the dialog on that field', async () => {
  const user = userEvent.setup();
  const confirm = jest.fn().mockResolvedValue({
    ok: false, kind: 'field', code: 'payment_amount_below_minimum', field: 'paymentAmount', message: 'm', bounds: { minPaymentDue: 500 }
  });
  render(<CardTotalPaymentDialog row={row} paid busy={false} basisSource={SOURCE} onCancel={jest.fn()} onConfirm={confirm} />);
  const partial = screen.getByRole('radio', { name: 'จ่ายบางส่วน' });
  await waitFor(() => expect(partial).toBeEnabled());
  await user.click(partial);
  await waitFor(() => expect(screen.getByLabelText('วันที่ชำระ')).toHaveValue(P));
  const amount = screen.getByLabelText('จำนวนเงินที่ชำระ (บาท)');
  await user.type(amount, '400');
  await user.click(screen.getByRole('button', { name: 'ยืนยันชำระ 400.00 ฿' }));
  await waitFor(() => expect(amount).toHaveAttribute('aria-invalid', 'true'));
  expect(screen.getByText('ต้องไม่น้อยกว่ายอดขั้นต่ำ 500.00 ฿')).toBeInTheDocument();
});

it('minimum/partial are disabled with a reason before the statement date; partial is disabled when m equals T', async () => {
  api.getRevolvingPaymentBasis.mockResolvedValueOnce(basisFor(1000, 100, '2027-01-20'));
  const { unmount } = render(<CardTotalPaymentDialog row={row} paid busy={false} basisSource={SOURCE} onCancel={jest.fn()} onConfirm={jest.fn()} />);
  expect(await screen.findByText(/^บันทึกชำระขั้นต่ำหรือบางส่วนได้หลังวันสรุปยอด 25 ม\.ค\./)).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: /จ่ายขั้นต่ำ/ })).toBeDisabled();
  expect(screen.getByRole('radio', { name: 'จ่ายบางส่วน' })).toBeDisabled();
  expect(screen.getByRole('radio', { name: /จ่ายเต็ม/ })).toBeEnabled();
  unmount();

  api.getRevolvingPaymentBasis.mockResolvedValueOnce(basisFor(1000, 1000));
  const fullMinRow = { ...row, breakdown: { ...row.breakdown, revolving: { ...row.breakdown.revolving, minPaymentDue: 1000 } } };
  render(<CardTotalPaymentDialog row={fullMinRow} paid busy={false} basisSource={SOURCE} onCancel={jest.fn()} onConfirm={jest.fn()} />);
  expect(await screen.findByText('ยอดขั้นต่ำเท่ากับยอดเต็ม — ใช้ชำระเต็มจำนวน')).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: 'จ่ายบางส่วน' })).toBeDisabled();
  expect(screen.getByRole('radio', { name: /จ่ายขั้นต่ำ/ })).toBeEnabled();
});

it('shows the stored partial amount for a settled partial cycle (OQ-PP-9: A)', () => {
  const settled = { ...row, breakdown: { ...row.breakdown, revolving: { ...row.breakdown.revolving, paymentAction: 'partial' as const, paymentAmount: 400, amountDue: 400 } } };
  render(<CardTotalPaymentDialog row={settled} paid busy={false} basisSource={SOURCE} onCancel={jest.fn()} onConfirm={jest.fn()} />);
  expect(screen.getByText('ยอดหมุนเวียนชำระบางส่วนแล้ว 400.00 ฿ — คงสถานะเดิม')).toBeInTheDocument();
  expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  expect(api.getRevolvingPaymentBasis).not.toHaveBeenCalled();
});

it('uses alertdialog for undo and never confirms when Escape is pressed', () => {
  const confirm = jest.fn(), cancel = jest.fn();
  render(<CardTotalPaymentDialog row={row} paid={false} busy={false} onCancel={cancel} onConfirm={confirm} />);
  fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(confirm).not.toHaveBeenCalled();
});
