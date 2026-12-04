/** @jest-environment node */
import { getLoanActionErrorMessage } from '../../../../src/shared/utils/frontend/loanActionErrors';

describe('getLoanActionErrorMessage', () => {
  // AC-LPO-21 (BR-CC-044 / ADR-038 / I-7): the override's remedy is "enter a smaller amount",
  // not "use a payment to close instead" — the per-row editor's old copy no longer fits once a
  // plan-level override can produce this same reason.
  test('AC-LPO-21: payment_closes_before_term uses the reworded Thai text', () => {
    expect(getLoanActionErrorMessage({ code: 'payment_closes_before_term' }, 'future_edit')).toBe(
      'ยอดนี้ทำให้ปิดสินเชื่อก่อนเดือนสิ้นสุดเดิม กรุณากรอกยอดที่น้อยกว่านี้'
    );
  });

  test('does not return the old pre-rework copy', () => {
    const message = getLoanActionErrorMessage({ code: 'payment_closes_before_term' }, 'future_edit');
    expect(message).not.toBe('ยอดนี้ทำให้ปิดสินเชื่อก่อนเดือนสิ้นสุดเดิม กรุณาใช้รายการชำระเพื่อปิดแทน');
  });
});
