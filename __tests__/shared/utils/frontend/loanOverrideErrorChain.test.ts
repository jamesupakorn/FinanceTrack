/** @jest-environment jsdom */
// Stage 4 tester supplement — loan-installment-payment-override.
// AC-LPO-13: loanMathFailureStatus (moved verbatim from loan-adjustments.ts, I-2) maps every
//   LoanMathFailure to the pre-move status (expected table written from the old private function).
// AC-LPO-22 (chain level): a server rejection of an override submit, thrown by creditCardAPI's
//   jsonFetch, maps through getLoanActionErrorMessage(…, 'future_edit') to Thai text — never the raw
//   code. pages/credits.tsx's catch branch calls exactly this pair (no page harness exists).
import { loanMathFailureStatus } from '../../../../src/shared/utils/backend/loanMathFailureStatus';
import type { LoanMathFailure } from '../../../../src/shared/utils/loanPaymentMath';
import { creditCardAPI } from '../../../../src/shared/utils/frontend/apiUtils';
import { getLoanActionErrorMessage } from '../../../../src/shared/utils/frontend/loanActionErrors';
import { setActiveUserId } from '../../../../src/shared/utils/frontend/sessionClient';

const PRE_MOVE_STATUS: Record<LoanMathFailure, number> = {
  invalid_plan: 409,
  invalid_schedule: 409,
  invalid_history: 409,
  installment_not_found: 404,
  no_unpaid_installment: 409,
  target_not_next: 409,
  installment_not_paid: 409,
  amount_invalid: 400,
  amount_below_scheduled: 400,
  amount_exceeds_payoff: 400,
  correction_invalid: 400,
  payment_would_exceed_payoff: 409,
  paid_after_target: 409,
  payment_closes_before_term: 409,
  last_installment_must_payoff: 409
};

describe('loanMathFailureStatus (AC-LPO-13)', () => {
  test.each(Object.entries(PRE_MOVE_STATUS))('%s → %i', (reason, status) => {
    expect(loanMathFailureStatus(reason as LoanMathFailure)).toBe(status);
  });
});

function mockFetchOnce(status: number, body: unknown) {
  global.fetch = jest.fn().mockResolvedValue({ ok: status < 300, status, json: async () => body }) as unknown as typeof fetch;
}

describe('override submit rejection → toast text (AC-LPO-22, chain level)', () => {
  beforeEach(() => setActiveUserId('u001'));
  afterEach(() => setActiveUserId(null));

  // Every reason I-1 can return for a 1-plan, zero-paid override, with its pre-move server status
  const cases: Array<[string, number, string]> = [
    ['payment_closes_before_term', 409, 'ยอดนี้ทำให้ปิดสินเชื่อก่อนเดือนสิ้นสุดเดิม กรุณากรอกยอดที่น้อยกว่านี้'],
    ['amount_exceeds_payoff', 400, 'ยอดที่กรอกเกินยอดปิดสินเชื่อ'],
    ['installment_not_paid', 409, 'งวดนี้ยังไม่มีรายการชำระให้แก้ไข'],
    ['paid_after_target', 409, 'มีงวดหลังจากนี้ที่ชำระแล้ว จึงแก้ค่างวดนี้ไม่ได้'],
    ['invalid_schedule', 409, 'ตารางสินเชื่อไม่สมบูรณ์ กรุณาโหลดหน้าใหม่']
  ];

  test.each(cases)('updatePlan rejected with %s → mapped Thai text', async (code, status, text) => {
    mockFetchOnce(status, { error: code });
    let caught: unknown;
    try {
      await creditCardAPI.updatePlan('ip_1', { itemName: 'x' }, { monthlyPaymentOverride: 5000 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    const message = getLoanActionErrorMessage(caught, 'future_edit');
    expect(message).toBe(text);
    expect(message).not.toBe(code);
  });

  test('createPlan rejected with payment_closes_before_term → mapped Thai text', async () => {
    mockFetchOnce(409, { error: 'payment_closes_before_term' });
    const caught = await creditCardAPI.createPlan({ itemName: 'x' }, { monthlyPaymentOverride: 5000 }).catch((e: unknown) => e);
    expect(getLoanActionErrorMessage(caught, 'future_edit'))
      .toBe('ยอดนี้ทำให้ปิดสินเชื่อก่อนเดือนสิ้นสุดเดิม กรุณากรอกยอดที่น้อยกว่านี้');
  });

  test('known gap (out of scope per spec): amount_invalid has no Thai mapping and falls back to the raw code', async () => {
    mockFetchOnce(400, { error: 'amount_invalid' });
    const caught = await creditCardAPI.updatePlan('ip_1', {}, { monthlyPaymentOverride: 0 }).catch((e: unknown) => e);
    // The form's client check blocks ≤0/non-numeric before submit, so the UI cannot normally reach this.
    expect(getLoanActionErrorMessage(caught, 'future_edit')).toBe('amount_invalid');
  });
});
