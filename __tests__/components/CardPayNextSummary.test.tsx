// Moved from RevolvingBalanceSectionCashback.test.tsx (AC-CB-65 to AC-CB-68) with unchanged strings, plus the new
// summary behaviour: AC-CD2, AC-CD3, AC-CD8, AC-CD9 and the R2 "pay -> refresh keeps focus" guarantee.
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CardPayNextSummary from '../../src/frontend/components/CardPayNextSummary';
import { useRevolvingCycle, EMPTY_CYCLE } from '../../src/shared/utils/frontend/useRevolvingCycle';
import { creditCardAPI, expenseAPI } from '../../src/shared/utils/frontend/apiUtils';
import { buildRevolvingCycles } from '../../src/shared/utils/creditCardUtils';
import { buildRevolvingPaymentBasis } from '../../src/shared/utils/revolvingDailyInterest';
import { openCycleForToday } from '../helpers/revolvingOpenCycle';

jest.mock('../../src/shared/utils/frontend/apiUtils', () => ({
  expenseAPI: { getByMonth: jest.fn().mockResolvedValue({}) },
  creditCardAPI: { getRevolving: jest.fn(), setRevolvingAction: jest.fn(), getRevolvingPaymentBasis: jest.fn() }
}));
jest.mock('../../src/shared/utils/frontend/toast', () => ({ showToast: jest.fn() }));

const api = creditCardAPI as jest.Mocked<typeof creditCardAPI>;
const CARD = { id: 'cc_x', name: 'บัตร X', annualRate: 12, minPaymentPercent: 10, dueDay: 20 };
const JAN = '2099-01';
const FEB = '2099-02';
type StoredCycleInput = NonNullable<Parameters<typeof buildRevolvingCycles>[1]>[number];

const cyclesFor = (stored: StoredCycleInput[], throughMonth = JAN) => buildRevolvingCycles(
  CARD,
  stored.map((cycle, index) => ({ id: `rc_${index}`, cardId: 'cc_x', paidAt: null, paidSource: null, ...cycle })),
  { throughMonth }
);

/** Renders the presentational summary straight from a server-shaped cycle chain (no fetching). */
function renderSummary(
  stored: StoredCycleInput[],
  options: {
    month?: string;
    throughMonth?: string;
    card?: Record<string, unknown> & { id: string };
    status?: 'loading' | 'ready' | 'error';
    cardTotal?: { actual: number; installmentTotal: number } | null;
  } = {}
) {
  const { month = JAN, throughMonth = month, card = CARD, status = 'ready', cardTotal = null } = options;
  const cycles = cyclesFor(stored, throughMonth);
  const currentCycle = cycles.find(c => c.month === month) || EMPTY_CYCLE;
  const previousMonthCycle = [...cycles].filter(c => c.month < month).sort((a, b) => a.month.localeCompare(b.month)).pop() || null;
  const handlers = { onPayFull: jest.fn(), onPayRevolving: jest.fn().mockResolvedValue({ ok: true }), onUndo: jest.fn(), onRetry: jest.fn() };
  const utils = render(
    <CardPayNextSummary
      card={card}
      month={month}
      status={status}
      currentCycle={currentCycle}
      previousMonthCycle={previousMonthCycle}
      cardTotal={cardTotal}
      busy={false}
      {...handlers}
    />
  );
  return { ...utils, ...handlers };
}

afterEach(() => jest.clearAllMocks());

describe('CardPayNextSummary cashback states (moved from RevolvingBalanceSection)', () => {
  it('AC-CB-65 positive month: net total, cashback line and pay buttons', () => {
    renderSummary([{ month: JAN, newSpend: 1000, cashbackAmount: 100, paymentAction: null }]);
    expect(screen.getByText('900.00 ฿')).toBeInTheDocument();
    expect(screen.getByText('หักแคชแบคแล้ว 100.00 ฿')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /บันทึกชำระยอดหมุนเวียนเต็มจำนวน 900.00/ })).toBeInTheDocument();
  });

  it('paid full then cashback on a still-positive month shows the settled panel with the net amount', () => {
    renderSummary([{ month: JAN, newSpend: 1000, cashbackAmount: 100, paymentAction: 'full' }]);
    expect(screen.getByText('จ่ายยอดหมุนเวียนเต็มจำนวนแล้ว 900.00 ฿')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' })).toBeInTheDocument();
  });

  it('AC-CB-66 + C-8: zero after cashback with a stored full shows only the zero line', () => {
    renderSummary([{ month: JAN, newSpend: 1000, cashbackAmount: 1000, paymentAction: 'full' }]);
    expect(screen.getByText('แคชแบคหักยอดหมุนเวียนเดือนนี้หมดพอดี · ไม่มียอดหมุนเวียนต้องชำระ')).toBeInTheDocument();
    expect(screen.queryByText(/จ่ายยอดหมุนเวียนเต็มจำนวนแล้ว/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ชำระยอดหมุนเวียนเต็มจำนวน/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/เครดิตคงเหลือ/)).not.toBeInTheDocument();
  });

  it('a zero month without cashback and a stored full still shows the settled panel as before', () => {
    renderSummary([{ month: JAN, newSpend: 0, paymentAction: 'full' }]);
    expect(screen.getByText('จ่ายยอดหมุนเวียนเต็มจำนวนแล้ว 0.00 ฿')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' })).toBeInTheDocument();
    expect(screen.queryByText(/แคชแบคหักยอดหมุนเวียนเดือนนี้หมดพอดี/)).not.toBeInTheDocument();
  });

  it.each<'full' | 'minimum' | null>([null, 'full', 'minimum'])('AC-CB-67 credit month (stored %p): credit panel only', (action) => {
    renderSummary([{ month: JAN, newSpend: 300, cashbackAmount: 500, paymentAction: action }]);
    expect(screen.getByText('เครดิตคงเหลือ 200.00 ฿')).toBeInTheDocument();
    expect(screen.getByText('ไม่มียอดหมุนเวียนต้องชำระเดือนนี้')).toBeInTheDocument();
    expect(screen.queryByText(/จ่ายยอดหมุนเวียนเต็มจำนวนแล้ว|จ่ายขั้นต่ำยอดหมุนเวียนแล้ว/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ชำระยอดหมุนเวียนเต็มจำนวน|ชำระขั้นต่ำยอดหมุนเวียน/ })).not.toBeInTheDocument();
    expect(screen.queryByText('ยอดหมุนเวียนที่ต้องชำระ')).not.toBeInTheDocument();
  });

  it('AC-CB-68 next month with a carried credit shows its source line without interest (inside "รายละเอียดยอด")', () => {
    renderSummary([{ month: JAN, newSpend: 300, cashbackAmount: 500, paymentAction: null }], { month: FEB, throughMonth: FEB });
    expect(screen.queryByText('เครดิตยกมา')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'รายละเอียดยอด' }));
    expect(screen.getByText('เครดิตยกมา')).toBeInTheDocument();
    expect(screen.queryByText('ยอดยกมา')).not.toBeInTheDocument();
    expect(screen.getByText(/· คำนวณจากเดือนก่อนหน้าโดยอัตโนมัติ/)).toBeInTheDocument();
    expect(screen.queryByText(/รวมดอกเบี้ย/)).not.toBeInTheDocument();
    expect(screen.getByText('เครดิตคงเหลือ 200.00 ฿')).toBeInTheDocument();
    expect(screen.queryByText('ยังไม่ได้บันทึกยอดใช้จ่ายของเดือนนี้')).not.toBeInTheDocument();
  });
});

describe('CardPayNextSummary hero and states', () => {
  it('AC-CD2 hero shows currentCycle.totalDue and the minimum; the "รายละเอียดยอด" disclosure is collapsed by default', () => {
    renderSummary([{ month: JAN, newSpend: 1000, paymentAction: null }]);
    expect(screen.getByRole('heading', { name: 'ชำระรอบบิลนี้' })).toBeInTheDocument();
    expect(screen.getByText('ยอดหมุนเวียนที่ต้องชำระ')).toBeInTheDocument();
    expect(screen.getByText('1,000.00 ฿').className).toContain('text-3xl');
    expect(screen.getByText('ขั้นต่ำ 10% ของยอดหมุนเวียน = 100.00 ฿')).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'รายละเอียดยอด' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/ยอดใช้จ่ายใหม่/)).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getByText('ยอดใช้จ่ายใหม่ 1,000.00 ฿')).toBeInTheDocument();
  });

  it('mixed cycle: the dominant number is the supplied cardTotal.actual, with installment and revolving rows beneath', () => {
    renderSummary([{ month: JAN, newSpend: 1000, paymentAction: null }], { cardTotal: { actual: 1300, installmentTotal: 300 } });
    expect(screen.getByText('ยอดรวมบัตรที่ต้องเตรียมจ่าย')).toBeInTheDocument();
    const headline = screen.getByText('1,300.00 ฿');
    expect(headline.className).toContain('text-3xl');
    expect(screen.getByText('ยอดรวมของรอบนี้ ไม่ใช่ยอดคงเหลือหลังชำระ')).toBeInTheDocument();
    expect(screen.getByText('งวดผ่อน').nextSibling).toHaveTextContent('300.00 ฿');
    expect(screen.getByText('ยอดหมุนเวียน').nextSibling).toHaveTextContent('1,000.00 ฿');
    // the revolving amount is not promoted to a second headline
    expect(screen.queryByText('ยอดหมุนเวียนที่ต้องชำระ')).not.toBeInTheDocument();
  });

  it('payment actions are scoped to revolving only and keep their amounts and callbacks', () => {
    const { onPayFull, onPayRevolving } = renderSummary(
      [{ month: JAN, newSpend: 1000, paymentAction: null }],
      { cardTotal: { actual: 1300, installmentTotal: 300 } }
    );
    expect(screen.getByRole('group', { name: 'ชำระยอดหมุนเวียน' })).toBeInTheDocument();
    expect(screen.getByText('บันทึกเฉพาะยอดหมุนเวียน · งวดผ่อนจัดการแยกต่างหาก')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'บันทึกชำระยอดหมุนเวียนเต็มจำนวน 1,000.00 ฿' }));
    expect(screen.getByRole('button', { name: 'บันทึกชำระขั้นต่ำยอดหมุนเวียน 100.00 ฿' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'บันทึกชำระบางส่วน' })).toBeInTheDocument();
    expect(onPayFull).toHaveBeenCalledTimes(1);
    expect(onPayRevolving).not.toHaveBeenCalled();
    // no button pays the overall card amount
    expect(screen.queryByRole('button', { name: /1,300\.00/ })).not.toBeInTheDocument();
  });

  it('after a recorded payment the total keeps cycle-total wording and the settled text names the revolving scope', () => {
    renderSummary([{ month: JAN, newSpend: 1000, paymentAction: 'full' }], { cardTotal: { actual: 1300, installmentTotal: 300 } });
    expect(screen.getByText('ยอดรวมบัตรรอบนี้')).toBeInTheDocument();
    expect(screen.queryByText('ยอดรวมบัตรที่ต้องเตรียมจ่าย')).not.toBeInTheDocument();
    expect(screen.getByText('1,300.00 ฿')).toBeInTheDocument();
    expect(screen.getByText('ยอดรวมของรอบนี้ ไม่ใช่ยอดคงเหลือหลังชำระ')).toBeInTheDocument();
    expect(screen.getByText('จ่ายยอดหมุนเวียนเต็มจำนวนแล้ว 1,000.00 ฿')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' })).toBeInTheDocument();
  });

  it('installment-only cycle: the total and installments stay visible and no revolving action or "nothing due" overall claim appears', () => {
    renderSummary([], { cardTotal: { actual: 300, installmentTotal: 300 } });
    expect(screen.getByText('300.00 ฿', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('ยอดรวมบัตรที่ต้องเตรียมจ่าย')).toBeInTheDocument();
    expect(screen.getByText('งวดผ่อน').nextSibling).toHaveTextContent('300.00 ฿');
    expect(screen.getByText('ยอดหมุนเวียน').nextSibling).toHaveTextContent('0.00 ฿');
    expect(screen.getByText('ไม่มียอดใช้จ่ายหมุนเวียนต้องชำระในรอบนี้')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ชำระยอดหมุนเวียน|ชำระขั้นต่ำยอดหมุนเวียน/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/^ไม่มียอดต้องชำระ/)).not.toBeInTheDocument();
  });

  it('cashback-zero keeps installments independent and scopes the zero to revolving debt', () => {
    renderSummary([{ month: JAN, newSpend: 1000, cashbackAmount: 1000, paymentAction: null }], { cardTotal: { actual: 300, installmentTotal: 300 } });
    expect(screen.getByText('แคชแบคหักยอดหมุนเวียนเดือนนี้หมดพอดี · ไม่มียอดหมุนเวียนต้องชำระ')).toBeInTheDocument();
    expect(screen.getByText('งวดผ่อน').nextSibling).toHaveTextContent('300.00 ฿');
    expect(screen.getByText('ยอดหมุนเวียน').nextSibling).toHaveTextContent('0.00 ฿');
  });

  it('credit cycle: the credit is described separately and is not netted against installments', () => {
    renderSummary([{ month: JAN, newSpend: 300, cashbackAmount: 500, paymentAction: null }], { cardTotal: { actual: 300, installmentTotal: 300 } });
    expect(screen.getByText('เครดิตคงเหลือ 200.00 ฿')).toBeInTheDocument();
    expect(screen.getByText('ไม่มียอดหมุนเวียนต้องชำระเดือนนี้')).toBeInTheDocument();
    expect(screen.getByText('งวดผ่อน').nextSibling).toHaveTextContent('300.00 ฿');
    expect(screen.getByText('ยอดหมุนเวียน').nextSibling).toHaveTextContent('0.00 ฿');
    expect(screen.getByText('300.00 ฿', { selector: 'span.text-3xl' })).toBeInTheDocument();
  });

  it('null cardTotal never labels the revolving amount as the card total', () => {
    renderSummary([{ month: JAN, newSpend: 1000, paymentAction: null }], { cardTotal: null });
    expect(screen.queryByText(/ยอดรวมบัตร/)).not.toBeInTheDocument();
    expect(screen.getByText('ยอดหมุนเวียนที่ต้องชำระ')).toBeInTheDocument();
  });

  it.each(['loading', 'error'] as const)('%s state shows no fabricated aggregate amount', (status) => {
    renderSummary([{ month: JAN, newSpend: 1000, paymentAction: null }], { status, cardTotal: { actual: 1300, installmentTotal: 300 } });
    expect(screen.queryByText(/1,300\.00/)).not.toBeInTheDocument();
    expect(screen.queryByText(/ยอดรวมบัตร/)).not.toBeInTheDocument();
  });

  it('AC-CD3 due line is the full due date: EOM/10 card cycle 2026-10 -> 10 พ.ย. 2569; 5/25 card -> 25 ต.ค. 2569', () => {
    const { unmount } = renderSummary([{ month: '2026-10', newSpend: 1000, paymentAction: null }], {
      month: '2026-10', card: { ...CARD, statementDay: 'EOM', dueDay: 10 } as never
    });
    expect(screen.getByText('ครบกำหนด 10 พ.ย. 2569')).toBeInTheDocument();
    unmount();
    renderSummary([{ month: '2026-10', newSpend: 1000, paymentAction: null }], {
      month: '2026-10', card: { ...CARD, statementDay: 5, dueDay: 25 } as never
    });
    expect(screen.getByText('ครบกำหนด 25 ต.ค. 2569')).toBeInTheDocument();
  });

  it('nothing due: new copy, plus the "not saved yet" hint only when nothing is stored and nothing carried', () => {
    renderSummary([]);
    expect(screen.getByText('ไม่มียอดใช้จ่ายหมุนเวียนต้องชำระในรอบนี้')).toBeInTheDocument();
    expect(screen.getByText('ยังไม่ได้บันทึกยอดใช้จ่ายของเดือนนี้')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ชำระยอดหมุนเวียนเต็มจำนวน|ชำระขั้นต่ำยอดหมุนเวียน/ })).not.toBeInTheDocument();
  });

  it('AC-CD8 error: alert + retry, and no pay buttons', () => {
    const { onRetry } = renderSummary([{ month: JAN, newSpend: 1000, paymentAction: null }], { status: 'error' });
    expect(screen.getByRole('alert')).toHaveTextContent('โหลดยอดใช้จ่ายหมุนเวียนไม่สำเร็จ');
    expect(screen.queryByRole('button', { name: /ชำระยอดหมุนเวียนเต็มจำนวน|ชำระขั้นต่ำยอดหมุนเวียน/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ลองใหม่' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('loading shows the status skeleton and no controls', () => {
    renderSummary([{ month: JAN, newSpend: 1000, paymentAction: null }], { status: 'loading' });
    expect(screen.getByRole('status')).toHaveTextContent('กำลังโหลดยอดใช้จ่ายหมุนเวียน');
    expect(screen.queryByRole('button', { name: /ชำระยอดหมุนเวียนเต็มจำนวน/ })).not.toBeInTheDocument();
  });

  it('the full button calls onPayFull directly', () => {
    const { onPayFull } = renderSummary([{ month: JAN, newSpend: 1000, paymentAction: null }]);
    fireEvent.click(screen.getByRole('button', { name: /บันทึกชำระยอดหมุนเวียนเต็มจำนวน 1,000.00/ }));
    expect(onPayFull).toHaveBeenCalledTimes(1);
  });
});

/** Summary fed by the real hook, with a button that simulates the page's silent loadData (new card object, same id). */
function Harness() {
  const [card, setCard] = useState({ ...CARD });
  const rev = useRevolvingCycle({ card, month: JAN });
  return (
    <>
      <button type="button" onClick={() => setCard({ ...CARD })}>refresh-card</button>
      <CardPayNextSummary
        card={card}
        month={JAN}
        status={rev.status}
        currentCycle={rev.currentCycle}
        previousMonthCycle={rev.previousMonthCycle}
        cardTotal={rev.cardTotal}
        busy={rev.busy}
        onPayFull={() => { void rev.payFull(); }}
        onPayRevolving={rev.payRevolving}
        onUndo={() => { void rev.undoPayment(); }}
        onRetry={rev.retry}
      />
    </>
  );
}

describe('AC-CD9 focus handling and R2 silent refresh', () => {
  beforeEach(() => {
    (expenseAPI.getByMonth as jest.Mock).mockResolvedValue({});
    api.getRevolving.mockResolvedValue({ success: true, cycles: cyclesFor([{ month: JAN, newSpend: 1000, paymentAction: null }]), truncated: false });
  });

  it('after "จ่ายเต็มจำนวน" focus is on "ยกเลิกการชำระ"; after undo it is back on "จ่ายเต็มจำนวน"', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const payFull = await screen.findByRole('button', { name: /บันทึกชำระยอดหมุนเวียนเต็มจำนวน 1,000.00/ });
    api.setRevolvingAction.mockResolvedValueOnce({ success: true, cycles: cyclesFor([{ month: JAN, newSpend: 1000, paymentAction: 'full' }]), truncated: false });
    await user.click(payFull);
    const undo = await screen.findByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' });
    await waitFor(() => expect(undo).toHaveFocus());

    api.setRevolvingAction.mockResolvedValueOnce({ success: true, cycles: cyclesFor([{ month: JAN, newSpend: 1000, paymentAction: null }]), truncated: false });
    await user.click(undo);
    await waitFor(() => expect(screen.getByRole('button', { name: /บันทึกชำระยอดหมุนเวียนเต็มจำนวน 1,000.00/ })).toHaveFocus());
  });

  it('R2: pay -> page refresh (new card object, same id): the focused control stays in the document and focused', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    api.setRevolvingAction.mockResolvedValueOnce({ success: true, cycles: cyclesFor([{ month: JAN, newSpend: 1000, paymentAction: 'full' }]), truncated: false });
    await user.click(await screen.findByRole('button', { name: /บันทึกชำระยอดหมุนเวียนเต็มจำนวน 1,000.00/ }));
    const undo = await screen.findByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' });
    await waitFor(() => expect(undo).toHaveFocus());

    api.getRevolving.mockClear();
    api.getRevolving.mockResolvedValue({ success: true, cycles: cyclesFor([{ month: JAN, newSpend: 1000, paymentAction: 'full' }]), truncated: false });
    fireEvent.click(screen.getByRole('button', { name: 'refresh-card' }));
    // synchronously after the card changes there is no skeleton and the same node is still mounted
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await waitFor(() => expect(api.getRevolving).toHaveBeenCalledTimes(1));
    expect(undo.isConnected).toBe(true);
    expect(screen.getByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' })).toBe(undo);
    expect(undo).toHaveFocus();
  });

  it('m-1: an unavailable minimum click (busy never true) does not steal focus after the month changes', () => {
    const stored = [
      { month: JAN, newSpend: 1000, paymentAction: null },
      { month: FEB, newSpend: 500, paymentAction: 'full' as const }
    ];
    const cycles = cyclesFor(stored, FEB);
    const at = (month: string) => ({
      card: CARD,
      month,
      status: 'ready' as const,
      currentCycle: cycles.find(c => c.month === month) || EMPTY_CYCLE,
      previousMonthCycle: null,
      cardTotal: null,
      busy: false,
      onPayFull: jest.fn(), onPayRevolving: jest.fn().mockResolvedValue({ ok: true }), onUndo: jest.fn(), onRetry: jest.fn()
    });
    const { rerender } = render(<><button type="button">other</button><CardPayNextSummary {...at(JAN)} /></>);
    fireEvent.click(screen.getByRole('button', { name: /ชำระขั้นต่ำยอดหมุนเวียน/ }));
    const other = screen.getByRole('button', { name: 'other' });
    other.focus();
    rerender(<><button type="button">other</button><CardPayNextSummary {...at(FEB)} /></>);
    expect(screen.getByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' })).toBeInTheDocument();
    expect(other).toHaveFocus();
  });
});

describe('revolving partial payment (spec PP-8, UX_SPEC §Revolving partial payment)', () => {
  const OPEN = openCycleForToday();
  const OPEN_CARD = { ...CARD, statementDay: OPEN.statementDay, dueDay: OPEN.dueDay };

  function renderOpen(card: typeof OPEN_CARD = OPEN_CARD, newSpend = 1000) {
    const cycles = buildRevolvingCycles(card, [{ id: 'rc_0', cardId: 'cc_x', month: OPEN.month, newSpend, paymentAction: null, paidAt: null, paidSource: null }], { throughMonth: OPEN.month });
    const currentCycle = cycles.find(c => c.month === OPEN.month) || EMPTY_CYCLE;
    api.getRevolvingPaymentBasis.mockResolvedValue(buildRevolvingPaymentBasis({
      annualRate: card.annualRate,
      statementDay: card.statementDay,
      month: OPEN.month,
      row: currentCycle,
      purchases: [],
      today: OPEN.today
    }));
    const onPayRevolving = jest.fn().mockResolvedValue({ ok: true });
    render(
      <CardPayNextSummary
        card={card}
        month={OPEN.month}
        status="ready"
        currentCycle={currentCycle}
        previousMonthCycle={null}
        cardTotal={null}
        busy={false}
        onPayFull={jest.fn()}
        onPayRevolving={onPayRevolving}
        onUndo={jest.fn()}
        onRetry={jest.fn()}
      />
    );
    return { onPayRevolving };
  }

  it('AC-PP-UX-1 before the statement date minimum and partial are aria-disabled with the reason, and open nothing', () => {
    renderSummary([{ month: JAN, newSpend: 1000, paymentAction: null }], { card: { ...CARD, statementDay: 25 } });
    const minimum = screen.getByRole('button', { name: 'บันทึกชำระขั้นต่ำยอดหมุนเวียน 100.00 ฿' });
    const partial = screen.getByRole('button', { name: 'บันทึกชำระบางส่วน' });
    for (const button of [minimum, partial]) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAttribute('aria-describedby', 'pay-revolving-reason');
      fireEvent.click(button);
    }
    expect(screen.getByText(/^บันทึกชำระขั้นต่ำหรือบางส่วนได้หลังวันสรุปยอด 25 ม\.ค\./)).toHaveAttribute('id', 'pay-revolving-reason');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.getRevolvingPaymentBasis).not.toHaveBeenCalled();
  });

  it('partial is aria-disabled when the minimum equals the total; minimum stays available', () => {
    renderOpen({ ...OPEN_CARD, minPaymentPercent: 100 });
    expect(screen.getByRole('button', { name: 'บันทึกชำระบางส่วน' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('ยอดขั้นต่ำเท่ากับยอดเต็ม — ใช้ชำระเต็มจำนวน')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^บันทึกชำระขั้นต่ำยอดหมุนเวียน/ })).not.toHaveAttribute('aria-disabled');
  });

  it('AC-PP-UX-2 partial opens the dialog and submits amount + date through onPayRevolving', async () => {
    const user = userEvent.setup();
    const { onPayRevolving } = renderOpen();
    await user.click(screen.getByRole('button', { name: 'บันทึกชำระบางส่วน' }));
    expect(await screen.findByRole('dialog', { name: 'ชำระบางส่วน · บัตร X' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('วันที่ชำระ')).toHaveValue(OPEN.today));
    await user.type(screen.getByLabelText('จำนวนเงินที่ชำระ (บาท)'), '400');
    await user.click(screen.getByRole('button', { name: 'บันทึกชำระ 400.00 ฿' }));
    expect(onPayRevolving).toHaveBeenCalledWith('partial', { paymentAmount: '400.00', paymentDate: OPEN.today });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('minimum opens the dialog with the date only', async () => {
    const user = userEvent.setup();
    const { onPayRevolving } = renderOpen();
    await user.click(screen.getByRole('button', { name: 'บันทึกชำระขั้นต่ำยอดหมุนเวียน 100.00 ฿' }));
    expect(await screen.findByRole('dialog', { name: 'ชำระขั้นต่ำ · บัตร X' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('วันที่ชำระ')).toHaveValue(OPEN.today));
    await user.click(screen.getByRole('button', { name: 'บันทึกชำระขั้นต่ำ 100.00 ฿' }));
    expect(onPayRevolving).toHaveBeenCalledWith('minimum', { paymentDate: OPEN.today });
  });

  it('AC-PP-UX-8 settled partial panel shows A, the date, the daily carry-forward and the undo guidance', () => {
    const card = { ...CARD, annualRate: 16, statementDay: 25, dueDay: 10 };
    const cycles = buildRevolvingCycles(card, [{
      id: 'rc_m', cardId: 'cc_x', month: '2027-01', paymentAction: 'partial', paymentAmount: 5000, paymentDate: '2027-02-05',
      interestMethod: 'daily', paidAt: null, paidSource: null
    }], { throughMonth: '2027-01', spendItems: [{ id: 'si_1', cardId: 'cc_x', month: '2027-01', amount: 10000, purchaseDate: '2027-01-05' }] });
    const currentCycle = cycles.find(c => c.month === '2027-01') || EMPTY_CYCLE;
    render(
      <CardPayNextSummary card={card} month="2027-01" status="ready" currentCycle={currentCycle} previousMonthCycle={null} cardTotal={null}
        busy={false} onPayFull={jest.fn()} onPayRevolving={jest.fn()} onUndo={jest.fn()} onRetry={jest.fn()} />
    );
    expect(screen.getByText(/จ่ายบางส่วนยอดหมุนเวียนแล้ว 5,000\.00 ฿ · 5 ก\.พ\./)).toBeInTheDocument();
    expect(screen.getByText('ยกไปเดือนหน้า 5,179.73 ฿')).toBeInTheDocument();
    expect(screen.getByText('(คงเหลือ 5,000.00 + ดอกเบี้ย 179.73)')).toBeInTheDocument();
    expect(screen.getByText('ต้องการเปลี่ยนยอดหรือวันที่? กดยกเลิกการชำระก่อน แล้วบันทึกใหม่')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ยกเลิกการชำระยอดหมุนเวียน' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'บันทึกชำระบางส่วน' })).not.toBeInTheDocument();
  });
});
