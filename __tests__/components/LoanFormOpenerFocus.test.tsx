// Tester supplement (loan-form-split v2 review, finding m-1): LoanForm's close cleanup must match
// CreditCardForm's TD-L09 FR-3 guard (CreditFormsOpenerFocus.test.tsx AC-3.1/3.3). Before the split,
// loans used CreditCardForm and got this for free.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import LoanForm from '../../src/frontend/components/LoanForm';

jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));

function LoanFormHarness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>เปิดฟอร์มสินเชื่อ</button>
      <LoanForm open={open} onClose={() => setOpen(false)} onSubmit={jest.fn()} />
    </div>
  );
}

function stubGetClientRects() {
  const original = HTMLElement.prototype.getClientRects;
  HTMLElement.prototype.getClientRects = function getClientRects(this: HTMLElement) {
    return (this.hasAttribute('data-ghost') ? [] : [{}]) as unknown as DOMRectList;
  };
  return original;
}

function appendFallback(ghost: boolean, label: string) {
  const element = document.createElement('button');
  element.setAttribute('data-add-expense-fallback', '');
  if (ghost) element.setAttribute('data-ghost', '');
  element.textContent = label;
  document.body.appendChild(element);
  return element;
}

describe('LoanForm close-cleanup opener-focus guard (TD-L09 FR-3 parity)', () => {
  test('opener still connected on close → opener regains focus', async () => {
    const user = userEvent.setup();
    render(<LoanFormHarness />);
    const opener = screen.getByRole('button', { name: 'เปิดฟอร์มสินเชื่อ' });
    await user.click(opener);
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'ยกเลิก' }));
    expect(opener).toHaveFocus();
  });

  test('opener disconnected on close → visible fallback gets focus, hidden one and opener do not', async () => {
    const user = userEvent.setup();
    const original = stubGetClientRects();
    const hiddenFallback = appendFallback(true, 'hidden fallback');
    const visibleFallback = appendFallback(false, 'visible fallback');
    try {
      render(<LoanFormHarness />);
      const opener = screen.getByRole('button', { name: 'เปิดฟอร์มสินเชื่อ' });
      await user.click(opener);
      await screen.findByRole('dialog');
      Object.defineProperty(opener, 'isConnected', { configurable: true, get: () => false });
      await user.click(screen.getByRole('button', { name: 'ยกเลิก' }));
      expect(visibleFallback).toHaveFocus();
      expect(hiddenFallback).not.toHaveFocus();
      expect(opener).not.toHaveFocus();
    } finally {
      hiddenFallback.remove();
      visibleFallback.remove();
      HTMLElement.prototype.getClientRects = original;
    }
  });
});
