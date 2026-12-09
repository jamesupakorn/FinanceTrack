// TD-L09 D3 (FR-3): CreditCardForm / InstallmentPlanForm close-cleanup opener-focus guard.
// AC-3.1/3.2: unchanged success path (connected opener regains focus).
// AC-3.3/3.4: opener disconnected → visible [data-add-expense-fallback] gets focus, a hidden one does not,
// and the opener does not. No fake timers here (not needed, avoids the userEvent/waitFor T-1 stall trap).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import CreditCardForm from '../../src/frontend/components/CreditCardForm';
import InstallmentPlanForm from '../../src/frontend/components/InstallmentPlanForm';

jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));

const INSTALLMENT_CARD = { id: 'c1', name: 'บัตรหนึ่ง', statementDay: 5, dueDay: 25, creditLimit: 50000 };

function CreditCardFormHarness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>เปิดฟอร์มบัตร</button>
      <CreditCardForm open={open} onClose={() => setOpen(false)} onSubmit={jest.fn()} />
    </div>
  );
}

function InstallmentPlanFormHarness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>เปิดฟอร์มผ่อน</button>
      <InstallmentPlanForm
        open={open}
        cards={[INSTALLMENT_CARD]}
        onClose={() => setOpen(false)}
        onSubmit={jest.fn()}
      />
    </div>
  );
}

// Stubs getClientRects the way CreditCardsPageAddExpense.test.tsx's S-13 test does: elements marked
// data-ghost are "hidden" (empty rect list), everything else is "visible". Restored in `finally`.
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

describe('CreditCardForm / InstallmentPlanForm — close-cleanup opener-focus guard (TD-L09 FR-3)', () => {
  test('AC-3.1: CreditCardForm — opener still connected on close → opener regains focus', async () => {
    const user = userEvent.setup();
    render(<CreditCardFormHarness />);
    const opener = screen.getByRole('button', { name: 'เปิดฟอร์มบัตร' });
    await user.click(opener);
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'ยกเลิก' }));
    expect(opener).toHaveFocus();
  });

  test('AC-3.2: InstallmentPlanForm — opener still connected on close → opener regains focus', async () => {
    const user = userEvent.setup();
    render(<InstallmentPlanFormHarness />);
    const opener = screen.getByRole('button', { name: 'เปิดฟอร์มผ่อน' });
    await user.click(opener);
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'ยกเลิก' }));
    expect(opener).toHaveFocus();
  });

  test('AC-3.3: CreditCardForm — opener disconnected on close → visible fallback gets focus, hidden one and opener do not', async () => {
    const user = userEvent.setup();
    const original = stubGetClientRects();
    const hiddenFallback = appendFallback(true, 'hidden fallback');
    const visibleFallback = appendFallback(false, 'visible fallback');
    try {
      render(<CreditCardFormHarness />);
      const opener = screen.getByRole('button', { name: 'เปิดฟอร์มบัตร' });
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

  test('AC-3.4: InstallmentPlanForm — opener disconnected on close → visible fallback gets focus, hidden one and opener do not', async () => {
    const user = userEvent.setup();
    const original = stubGetClientRects();
    const hiddenFallback = appendFallback(true, 'hidden fallback');
    const visibleFallback = appendFallback(false, 'visible fallback');
    try {
      render(<InstallmentPlanFormHarness />);
      const opener = screen.getByRole('button', { name: 'เปิดฟอร์มผ่อน' });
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
