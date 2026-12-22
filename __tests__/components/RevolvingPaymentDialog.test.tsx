// spec PP-8 / UX_SPEC §Revolving partial payment: RevolvingPaymentDialog (card detail minimum/partial sheet).
// AC-PP-23 preview == save, AC-PP-UX-2 (fields per mode), AC-PP-UX-5 (client validation blocks submit),
// AC-PP-UX-6 (server field error shown in the same field, dialog stays open), AC-PP-UX-7 (409 -> closed),
// AC-PP-UX-11 (Escape closes, loading/error states).
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RevolvingPaymentDialog from '../../src/frontend/components/RevolvingPaymentDialog';
import { creditCardAPI } from '../../src/shared/utils/frontend/apiUtils';
import { buildRevolvingPaymentBasis } from '../../src/shared/utils/revolvingDailyInterest';
import { buildRevolvingCycles } from '../../src/shared/utils/creditCardUtils';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  creditCardAPI: { getRevolvingPaymentBasis: jest.fn() }
}));

const api = creditCardAPI as jest.Mocked<typeof creditCardAPI>;
const CARD = { id: 'cc_a', name: 'บัตร A', annualRate: 16, minPaymentPercent: 10, statementDay: 25, dueDay: 10 };
const M = '2027-01';
const P = '2027-02-05';

// The worked example (AC-PP-1): 10,000 bought 2027-01-05, S_M 2027-01-25, pay 5,000 on 2027-02-05.
const BASIS = buildRevolvingPaymentBasis({
  annualRate: 16,
  statementDay: 25,
  month: M,
  row: { carriedBalance: 0, cashbackAmount: 0, newSpend: 10000, totalDue: 10000, minPaymentDue: 1000 },
  purchases: [{ amount: 10000, purchaseDate: '2027-01-05' }],
  today: P
});

/** The draft resets once the basis arrives (passive effect) — wait for it before typing. */
async function findReadyAmount(): Promise<HTMLElement> {
  await waitFor(() => expect(screen.getByLabelText('วันที่ชำระ')).toHaveValue(P));
  return screen.getByLabelText('จำนวนเงินที่ชำระ (บาท)');
}

function renderDialog(mode: 'minimum' | 'partial', onSubmit = jest.fn().mockResolvedValue({ ok: true })) {
  const onClose = jest.fn();
  render(<RevolvingPaymentDialog open mode={mode} cardId={CARD.id} cardName={CARD.name} month={M} onClose={onClose} onSubmit={onSubmit} />);
  return { onClose, onSubmit };
}

beforeEach(() => {
  api.getRevolvingPaymentBasis.mockResolvedValue(BASIS);
});
afterEach(() => jest.clearAllMocks());

describe('RevolvingPaymentDialog', () => {
  it('AC-PP-23 partial: the preview equals what buildRevolvingCycles derives after the same save (179.73 / 5,000.00 / 5,179.73)', async () => {
    const user = userEvent.setup();
    const { onSubmit, onClose } = renderDialog('partial');
    expect(await screen.findByRole('heading', { name: 'ชำระบางส่วน · บัตร A' })).toBeInTheDocument();
    const amount = await findReadyAmount();
    expect(amount).toHaveAttribute('inputmode', 'decimal');
    const date = screen.getByLabelText('วันที่ชำระ');
    expect(date).toHaveValue(P);
    expect(date).toHaveAttribute('min', '2027-01-26');
    expect(date).toHaveAttribute('max', P);

    await user.type(amount, '5000');
    expect(await screen.findByTestId('revolving-payment-preview-interest')).toHaveTextContent('179.73 ฿');
    expect(screen.getByTestId('revolving-payment-preview-remaining')).toHaveTextContent('5,000.00 ฿');
    expect(screen.getByTestId('revolving-payment-preview-closing')).toHaveTextContent('5,179.73 ฿');

    // the server derivation for the stored result of this save
    const saved = buildRevolvingCycles(CARD, [{
      id: 'rc_m', cardId: CARD.id, month: M, paymentAction: 'partial', paymentAmount: 5000, paymentDate: P,
      interestMethod: 'daily', paidAt: null, paidSource: null
    }], { throughMonth: M, spendItems: [{ id: 'si_1', cardId: CARD.id, month: M, amount: 10000, purchaseDate: '2027-01-05' }] })
      .find(row => row.month === M);
    expect(saved).toMatchObject({ interest: 179.73, closingBalance: 5179.73, paidAmount: 5000 });

    await user.click(screen.getByRole('button', { name: 'บันทึกชำระ 5,000.00 ฿' }));
    expect(onSubmit).toHaveBeenCalledWith({ paymentAmount: '5,000.00', paymentDate: P });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('AC-PP-UX-2 minimum: no amount field, the minimum is read-only, and only paymentDate is submitted', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog('minimum');
    expect(await screen.findByText('ยอดชำระขั้นต่ำ 1,000.00 ฿')).toBeInTheDocument();
    expect(screen.queryByLabelText('จำนวนเงินที่ชำระ (บาท)')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'บันทึกชำระขั้นต่ำ 1,000.00 ฿' }));
    expect(onSubmit).toHaveBeenCalledWith({ paymentDate: P });
    expect(Object.keys(onSubmit.mock.calls[0][0])).toEqual(['paymentDate']);
  });

  it('AC-PP-UX-5 an amount below the minimum shows the field error and blocks submit', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog('partial');
    const amount = await findReadyAmount();
    await user.type(amount, '500');
    await user.tab();
    await waitFor(() => expect(amount).toHaveAttribute('aria-invalid', 'true'));
    await user.click(screen.getByRole('button', { name: /^บันทึกชำระ/ }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(amount).toHaveFocus();
  });

  it('AC-PP-UX-5 an amount equal to the total is rejected (partial must stay below the total)', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog('partial');
    const amount = await findReadyAmount();
    await user.type(amount, '10000');
    await user.tab();
    await waitFor(() => expect(amount).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.queryByTestId('revolving-payment-preview-interest')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^บันทึกชำระ/ }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('AC-PP-UX-6 a server field error is shown on that field and the dialog stays open', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn().mockResolvedValue({
      ok: false, kind: 'field', code: 'payment_date_in_future', field: 'paymentDate', message: 'วันที่ชำระต้องไม่เกินวันนี้', bounds: { dateMax: P }
    });
    const { onClose } = renderDialog('minimum', onSubmit);
    await screen.findByText('ยอดชำระขั้นต่ำ 1,000.00 ฿');
    await user.click(screen.getByRole('button', { name: 'บันทึกชำระขั้นต่ำ 1,000.00 ฿' }));
    const date = screen.getByLabelText('วันที่ชำระ');
    await waitFor(() => expect(date).toHaveAttribute('aria-invalid', 'true'));
    expect(onClose).not.toHaveBeenCalled();
    // โฟกัสย้ายหลัง state error หนึ่งจังหวะ — รอแทนการเช็คทันที (กัน race เมื่อเครื่องโหลดหนัก)
    await waitFor(() => expect(date).toHaveFocus());
  });

  it('AC-PP-UX-6 a server form error (no field) is announced as an alert', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn().mockResolvedValue({ ok: false, kind: 'form', code: 'nothing_due', message: 'x', bounds: {} });
    renderDialog('minimum', onSubmit);
    await screen.findByText('ยอดชำระขั้นต่ำ 1,000.00 ฿');
    await user.click(screen.getByRole('button', { name: 'บันทึกชำระขั้นต่ำ 1,000.00 ฿' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('AC-PP-UX-7 a closed outcome (409 undo_required etc.) closes the dialog', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn().mockResolvedValue({ ok: false, kind: 'closed', code: 'undo_required', status: 409, message: 'm' });
    const { onClose } = renderDialog('minimum', onSubmit);
    await screen.findByText('ยอดชำระขั้นต่ำ 1,000.00 ฿');
    await user.click(screen.getByRole('button', { name: 'บันทึกชำระขั้นต่ำ 1,000.00 ฿' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('AC-PP-UX-11 basis load failure shows retry; Escape closes', async () => {
    api.getRevolvingPaymentBasis.mockRejectedValueOnce(new Error('boom'));
    const { onClose } = renderDialog('minimum');
    expect(await screen.findByText('โหลดข้อมูลการชำระไม่สำเร็จ')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^บันทึกชำระขั้นต่ำ/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'ลองใหม่' }));
    expect(await screen.findByText('ยอดชำระขั้นต่ำ 1,000.00 ฿')).toBeInTheDocument();
    expect(api.getRevolvingPaymentBasis).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a null basis (nothing due) shows the nothing-due alert and no fields', async () => {
    api.getRevolvingPaymentBasis.mockResolvedValueOnce(null);
    renderDialog('partial');
    expect(await screen.findByText('ไม่มียอดหมุนเวียนต้องชำระในรอบนี้')).toBeInTheDocument();
    expect(screen.queryByLabelText('จำนวนเงินที่ชำระ (บาท)')).not.toBeInTheDocument();
  });
});
