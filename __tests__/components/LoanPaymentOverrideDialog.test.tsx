// Task B — LoanPaymentOverrideDialog (BR-CC-044, UX_SPEC "Loan custom installment", AC-B-13): server preview,
// >1.5x final-row warning, error text, the clear path, stale-response guard, busy guard and focus.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import LoanPaymentOverrideDialog, { type LoanPaymentOverridePlan } from '../../src/frontend/components/LoanPaymentOverrideDialog';
import { creditCardAPI } from '../../src/shared/utils/frontend/apiUtils';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  creditCardAPI: {
    previewLoanPaymentOverride: jest.fn(),
    setLoanPaymentOverride: jest.fn(),
    clearLoanPaymentOverride: jest.fn()
  }
}));

const previewApi = creditCardAPI.previewLoanPaymentOverride as jest.Mock;
const setApi = creditCardAPI.setLoanPaymentOverride as jest.Mock;
const clearApi = creditCardAPI.clearLoanPaymentOverride as jest.Mock;

const month = (no: number) => `${2027 + Math.floor((no - 1) / 12)}-${String(((no - 1) % 12) + 1).padStart(2, '0')}`;
const schedule = Array.from({ length: 12 }, (_, index) => ({
  no: index + 1, dueMonth: month(index + 1), payment: 9000, principal: 8500, interest: 500, paid: index < 2
}));

function plan(extra: Partial<LoanPaymentOverridePlan> = {}): LoanPaymentOverridePlan {
  return { id: 'ip_1', months: 12, status: 'ongoing', schedule, monthlyPaymentOverride: 9000, ...extra };
}

/** A server-shaped preview: rows 1..2 paid, rows 3..len-1 pay `payment`, the last row pays `last`. */
function serverPreview(len: number, payment: number, last: number) {
  return {
    preview: {
      schedule: Array.from({ length: len }, (_, index) => ({
        no: index + 1, dueMonth: month(index + 1), payment: index === len - 1 ? last : (index < 2 ? 9000 : payment), principal: 0, interest: 0
      }))
    }
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderDialog(props: Partial<React.ComponentProps<typeof LoanPaymentOverrideDialog>> = {}) {
  const onClose = jest.fn();
  const onSaved = jest.fn();
  const utils = render(
    <LoanPaymentOverrideDialog open plan={plan()} cardName="บ้าน" cardType="home_loan" onClose={onClose} onSaved={onSaved} {...props} />
  );
  return { ...utils, onClose, onSaved };
}

const amountInput = () => screen.getByLabelText('ค่างวดที่ต้องการ (บาท)') as HTMLInputElement;

beforeEach(() => {
  jest.useFakeTimers();
  previewApi.mockReset();
  setApi.mockReset();
  clearApi.mockReset();
});
afterEach(() => jest.useRealTimers());

async function flushDebounce() {
  await act(async () => { jest.advanceTimersByTime(600); });
}

test('prefills the stored X, loads the server preview and shows start row, new installment, count and last row', async () => {
  previewApi.mockResolvedValue(serverPreview(10, 9500, 4000));
  renderDialog();
  expect(screen.getByRole('dialog', { name: 'เปลี่ยนค่างวด · บ้าน' })).toBeInTheDocument();
  expect(amountInput().value).toBe('9,000.00');
  fireEvent.change(amountInput(), { target: { value: '9500' } });
  await flushDebounce();
  expect(previewApi).toHaveBeenLastCalledWith('ip_1', '9500');
  await waitFor(() => expect(screen.getByTestId('loan-override-preview-payment')).toHaveTextContent('9,500.00 ฿'));
  expect(screen.getByText('มีผลตั้งแต่งวด').nextElementSibling).toHaveTextContent(/^3 · /);
  expect(screen.getByTestId('loan-override-preview-count')).toHaveTextContent('8 งวด · ปิดเร็วขึ้น (จาก 12 งวด)');
  expect(screen.getByTestId('loan-override-preview-final')).toHaveTextContent('4,000.00 ฿');
  expect(screen.getByTestId('loan-override-preview-final')).not.toHaveClass('text-warn');
  expect(screen.getByText('คำนวณใหม่ตามระยะสัญญา 12 งวด')).toBeInTheDocument();
});

test('a final row above 1.5x the new installment shows the warning', async () => {
  previewApi.mockResolvedValue(serverPreview(12, 5000, 30000));
  renderDialog();
  fireEvent.change(amountInput(), { target: { value: '5000' } });
  await flushDebounce();
  await waitFor(() => expect(screen.getByTestId('loan-override-preview-final')).toHaveClass('text-warn'));
  expect(screen.getByTestId('loan-override-preview-count')).toHaveTextContent('10 งวด');
});

test('saves X through setLoanPaymentOverride and reports the stored value', async () => {
  previewApi.mockResolvedValue(serverPreview(10, 9500, 4000));
  setApi.mockResolvedValue({ success: true, plan: { id: 'ip_1', monthlyPaymentOverride: 9500 } });
  const { onSaved } = renderDialog();
  fireEvent.change(amountInput(), { target: { value: '9500' } });
  await flushDebounce();
  await waitFor(() => expect(screen.getByRole('button', { name: 'บันทึกค่างวด' })).toBeEnabled());
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'บันทึกค่างวด' })); });
  expect(setApi).toHaveBeenCalledWith('ip_1', '9500');
  expect(onSaved).toHaveBeenCalledWith({ plan: { id: 'ip_1', monthlyPaymentOverride: 9500 }, cleared: false, payment: 9500 });
});

test('server preview errors use the override message map; confirm stays disabled', async () => {
  previewApi.mockRejectedValue(Object.assign(new Error('amount_exceeds_payoff'), { code: 'amount_exceeds_payoff' }));
  renderDialog();
  fireEvent.change(amountInput(), { target: { value: '999999' } });
  await flushDebounce();
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('ยอดที่กรอกเกินยอดปิดสินเชื่อ'));
  expect(amountInput()).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('button', { name: 'บันทึกค่างวด' })).toBeDisabled();
});

test('a non-positive amount is rejected locally without calling the server', async () => {
  renderDialog({ plan: plan({ monthlyPaymentOverride: undefined }) });
  fireEvent.change(amountInput(), { target: { value: '0' } });
  await flushDebounce();
  expect(screen.getByRole('alert')).toHaveTextContent('กรุณากรอกค่างวดมากกว่า 0');
  expect(previewApi).not.toHaveBeenCalled();
});

test('stale-response guard: an older preview resolving after a newer input is discarded', async () => {
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  previewApi.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  renderDialog({ plan: plan({ monthlyPaymentOverride: undefined }) });
  fireEvent.change(amountInput(), { target: { value: '9100' } });
  await flushDebounce();
  fireEvent.change(amountInput(), { target: { value: '9200' } });
  await flushDebounce();
  await act(async () => { second.resolve(serverPreview(11, 9200, 1000)); });
  await act(async () => { first.resolve(serverPreview(11, 9100, 1000)); });
  expect(screen.getByTestId('loan-override-preview-payment')).toHaveTextContent('9,200.00 ฿');
});

test('without X the title reads ตั้งค่างวดเอง and there is no clear button', () => {
  renderDialog({ plan: plan({ monthlyPaymentOverride: undefined }) });
  expect(screen.getByRole('dialog', { name: 'ตั้งค่างวดเอง · บ้าน' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'ใช้ค่างวดที่ระบบคำนวณ' })).toBeNull();
});

test('clear path: loads the clear preview, confirms with clearLoanPaymentOverride; cancel returns to the set view', async () => {
  previewApi.mockImplementation((_id: string, payment: unknown) => Promise.resolve(payment === null
    ? serverPreview(12, 10328.6, 10328.62)
    : serverPreview(12, 9000, 12000)));
  clearApi.mockResolvedValue({ success: true, plan: { id: 'ip_1' } });
  const { onSaved } = renderDialog();
  await flushDebounce();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ใช้ค่างวดที่ระบบคำนวณ' })); });
  expect(previewApi).toHaveBeenLastCalledWith('ip_1', null);
  await waitFor(() => expect(screen.getByTestId('loan-override-preview-payment')).toHaveTextContent('10,328.60 ฿'));
  expect(screen.getByTestId('loan-override-preview-count')).toHaveTextContent('10 งวด (ถึงงวดที่ 12)');
  expect(screen.queryByLabelText('ค่างวดที่ต้องการ (บาท)')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'ยกเลิก' }));
  expect(amountInput()).toBeInTheDocument();
  await flushDebounce();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ใช้ค่างวดที่ระบบคำนวณ' })); });
  const confirm = await screen.findByRole('button', { name: 'ยืนยันใช้ค่างวดที่ระบบคำนวณ' });
  await waitFor(() => expect(confirm).toBeEnabled());
  await act(async () => { fireEvent.click(confirm); });
  expect(clearApi).toHaveBeenCalledWith('ip_1');
  expect(onSaved).toHaveBeenCalledWith({ plan: { id: 'ip_1' }, cleared: true, payment: null });
});

test('a failed save shows the mapped error (fallback บันทึกค่างวดไม่สำเร็จ) and re-enables the controls', async () => {
  previewApi.mockResolvedValue(serverPreview(10, 9500, 4000));
  setApi.mockRejectedValue(new Error(''));
  renderDialog();
  fireEvent.change(amountInput(), { target: { value: '9500' } });
  await flushDebounce();
  await waitFor(() => expect(screen.getByRole('button', { name: 'บันทึกค่างวด' })).toBeEnabled());
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'บันทึกค่างวด' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('บันทึกค่างวดไม่สำเร็จ');
  expect(screen.getByRole('button', { name: 'ยกเลิก' })).toBeEnabled();
});

test('Escape closes when idle and is blocked while saving', async () => {
  previewApi.mockResolvedValue(serverPreview(10, 9500, 4000));
  const pending = deferred<unknown>();
  setApi.mockReturnValue(pending.promise);
  const { onClose } = renderDialog();
  fireEvent.change(amountInput(), { target: { value: '9500' } });
  await flushDebounce();
  await waitFor(() => expect(screen.getByRole('button', { name: 'บันทึกค่างวด' })).toBeEnabled());
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'บันทึกค่างวด' })); });
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'ปิด' })).toBeDisabled();
  await act(async () => { pending.resolve({ plan: { monthlyPaymentOverride: 9500 } }); });
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('focuses the amount input on open and restores focus to the trigger on close', async () => {
  previewApi.mockResolvedValue(serverPreview(10, 9500, 4000));
  const trigger = document.createElement('button');
  document.body.appendChild(trigger);
  trigger.focus();
  const { rerender, onClose, onSaved } = renderDialog();
  await act(async () => { jest.advanceTimersByTime(50); });
  expect(amountInput()).toHaveFocus();
  rerender(<LoanPaymentOverrideDialog open={false} plan={plan()} onClose={onClose} onSaved={onSaved} />);
  expect(trigger).toHaveFocus();
  trigger.remove();
});
