import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CreditCardForm from '../../src/frontend/components/CreditCardForm';

jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));

describe('CreditCardForm type selection and credit-only responsibilities', () => {
  test('does not steal focus from an input selected before initial focus runs', () => {
    jest.useFakeTimers();
    const { unmount } = render(<CreditCardForm open onSubmit={jest.fn()} />);
    try {
      const input = screen.getByLabelText('วงเงินบัตร (บาท)');
      input.focus();
      act(() => jest.advanceTimersByTime(40));
      expect(input).toHaveFocus();
    } finally {
      unmount();
      jest.useRealTimers();
    }
  });

  test.each([
    ['first-field', 'textbox', /ชื่อบัตร/],
    ['type', 'radio', /บัตรเครดิต/]
  ] as const)('still applies initial focus to %s when focus is outside', (initialFocus, role, name) => {
    jest.useFakeTimers();
    const { unmount } = render(<CreditCardForm open initialFocus={initialFocus} onSubmit={jest.fn()} />);
    try {
      act(() => jest.advanceTimersByTime(40));
      expect(screen.getByRole(role, { name })).toHaveFocus();
    } finally {
      unmount();
      jest.useRealTimers();
    }
  });

  test('shows the 3-option selector and only credit-card fields by default', () => {
    render(<CreditCardForm open onSubmit={jest.fn()} />);
    const group = screen.getByRole('radiogroup', { name: 'ประเภท' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map(radio => radio.textContent)).toEqual(['บัตรเครดิต', 'สินเชื่อส่วนบุคคล', 'สินเชื่อบ้าน']);
    expect(within(group).getByRole('radio', { name: 'บัตรเครดิต' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('heading', { name: 'เพิ่มบัตรเครดิต' })).toBeInTheDocument();
    expect(document.getElementById('cc-limit')).not.toBeNull();
    expect(document.getElementById('cc-statement')).not.toBeNull();
    expect(document.getElementById('cc-annual-rate')).not.toBeNull();
    expect(document.getElementById('cc-min-percent')).not.toBeNull();
    expect(document.getElementById('loan-contract')).toBeNull();
  });

  test('selecting a loan hands identity and credit draft to the page router', async () => {
    const user = userEvent.setup();
    const onCardTypeChange = jest.fn();
    render(<CreditCardForm open onSubmit={jest.fn()} onCardTypeChange={onCardTypeChange} />);
    await user.type(screen.getByLabelText(/ชื่อบัตร/), 'KTC');
    await user.type(document.getElementById('cc-limit') as HTMLInputElement, '50000');
    await user.click(screen.getByRole('radio', { name: 'สินเชื่อบ้าน' }));

    expect(onCardTypeChange).toHaveBeenCalledWith('home_loan', {
      identity: expect.objectContaining({ name: 'KTC' }),
      own: expect.objectContaining({ name: 'KTC', creditLimit: '50,000.00', cardType: 'credit_card' })
    });
    // The form itself never turns into a loan form; /credits performs the actual component swap.
    expect(document.getElementById('loan-contract')).toBeNull();
  });

  test('editing a credit card keeps its type read-only and omits cardType from the payload', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    const card = {
      id: 'cc_old',
      name: 'KTC',
      bankIssuer: 'other',
      color: '#334155',
      creditLimit: 50000,
      annualRate: 16,
      minPaymentPercent: 10,
      statementDay: 'EOM',
      dueDay: 5
    };
    render(<CreditCardForm open card={card} onSubmit={onSubmit} />);
    expect(screen.queryByRole('radiogroup', { name: 'ประเภท' })).toBeNull();
    expect(screen.getByText('ประเภท: บัตรเครดิต (เปลี่ยนไม่ได้)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'บันทึกบัตร' }));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ id: 'cc_old', creditLimit: 50000 });
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('cardType');
  });

  test('cc-bank has one label concept; the product-name concept stays in its helper line', () => {
    render(<CreditCardForm open onSubmit={jest.fn()} />);
    const label = document.querySelector('label[for="cc-bank"]');
    expect(label).toHaveTextContent(/^ชื่อบัญชีที่ใช้รวมยอด \(ไม่บังคับ\)$/);
    expect(document.getElementById('cc-bank-help-2')).toHaveTextContent('ใส่ชื่อผลิตภัณฑ์เพิ่มได้ เช่น SPayLater');
  });
});
