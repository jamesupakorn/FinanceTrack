import { buildMonthEvents, collectUpcomingPayments } from '../../../../src/shared/utils/frontend/expenseEvents';
import { formatExpenseData } from '../../../../src/shared/utils/frontend/numberUtils';
import { getMonthlySummaryModel } from '../../../../src/shared/utils/frontend/monthlySummary';

const key = 'ccr_000000000001';
const row = {
  name: 'บัตร A', actual: 1300, paid: true, account: 'บัญชี A', dueDay: 20, derived: true,
  breakdown: {
    installmentTotal: 300,
    installments: [{ key: 'cci_000000000001_01', name: 'สินค้า งวด 1', amount: 300, paid: true }],
    revolving: { newSpend: 1000, carriedBalance: 0, cashbackAmount: 0, totalDue: 1000, minPaymentDue: 100, amountDue: 100, paymentAction: 'minimum' as const }
  }
};

it('AC-S19 expands nested installments and revolving without double counting even after minimum pay', () => {
  const calendar = buildMonthEvents({
    monthKey: '2026-10', monthsMap: { '2026-10': { [key]: row } },
    cards: [{ id: 'cc_000000000001', name: 'บัตร A' }],
    plans: [{ id: 'ip_000000000001', cardId: 'cc_000000000001' }]
  });
  const events = calendar.eventsByDay.get(20)!;
  expect(events).toHaveLength(2);
  expect(events.map(event => [event.source, event.amount, event.paid])).toEqual([['installment', 300, true], ['revolving', 1000, true]]);
  expect(events[0].installmentNo).toBe(1);
  expect(calendar.monthTotals).toEqual({ total: 1300, paid: 1300, remaining: 0 });
});

it('keeps breakdown through expense formatting and splits summary totals only once', () => {
  const formatted = formatExpenseData({ [key]: row }, '2026-10');
  expect(formatted.values[key]).toHaveProperty('breakdown', row.breakdown);
  const model = getMonthlySummaryModel({ month: '2026-10', expenseData: { [key]: row } });
  expect(model.creditCard).toBe(1300);
  expect(model.creditCardInstallment).toBe(300);
  expect(model.creditCardRevolving).toBe(1000);
});

// AC-5 / AC-7 / AC-3: derived card rows placed on their real due date
// Re-fixtured for spec-credit-card-cycle-month-placement (CM-1/CM-6, reverses DP-1/DP-7): GET puts each card row in
// its CYCLE-month map (cycleMonth === map month), and buildMonthEvents view M also takes card rows of monthsMap[M-1]
// whose valid resolvedDueDate falls in M (plain rows of M-1 are never read).
describe('cross-month card rows (AC-5, AC-7, CM-6)', () => {
  const SP_KEY = 'ccr_00000000005e';
  const SP_CARD = { id: 'cc_00000000005e', name: 'Shopee SPayLater', statementDay: 'EOM', dueDay: 10 };
  const SP_PLAN = { id: 'ip_0000000000aa', cardId: SP_CARD.id };
  const SM_KEY = 'ccr_000000000077';
  const SM_CARD = { id: 'cc_000000000077', name: 'Same Month', statementDay: 5, dueDay: 25 };
  const shopeeRow = (month: string, resolvedDueDate: string) => ({
    name: 'Shopee SPayLater', actual: 1500, paid: false, account: 'บัญชี B', dueDay: 10, derived: true, resolvedDueDate, cycleMonth: month,
    breakdown: {
      installmentTotal: 500,
      installments: [{ key: 'cci_0000000000aa_01', name: `สินค้า ${month} งวด 1`, amount: 500, paid: false }],
      revolving: { newSpend: 1000, carriedBalance: 0, cashbackAmount: 0, totalDue: 1000, minPaymentDue: 100, amountDue: 1000, paymentAction: null }
    }
  });
  const sameMonthRow = { name: 'Same Month', actual: 800, paid: false, dueDay: 25, derived: true, resolvedDueDate: '2026-10-25', cycleMonth: '2026-10' };
  const rent = { name: 'ค่าเช่า', actual: 5000, dueDay: 1 };
  // GET-shaped (CM-1): Shopee's cycle C lives in map C (due C+1); the same-month card stays in its own month
  const monthsMap = {
    '2026-09': { [SP_KEY]: shopeeRow('2026-09', '2026-10-10'), rent },
    '2026-10': { [SP_KEY]: shopeeRow('2026-10', '2026-11-10'), [SM_KEY]: sameMonthRow, rent },
    '2026-11': { [SP_KEY]: shopeeRow('2026-11', '2026-12-10'), rent }
  };
  const cards = [SP_CARD, SM_CARD];
  const plans = [SP_PLAN];
  const expenseEvents = (view: ReturnType<typeof buildMonthEvents>) =>
    Array.from(view.eventsByDay.values()).flat().filter(event => event.type === 'expense');

  it('AC-5: view 2026-11 places the Shopee 2026-10 row (from monthsMap[2026-10]) and its expanded cci_ line on day 10 with cycleMonth 2026-10', () => {
    const view = buildMonthEvents({ monthKey: '2026-11', monthsMap, cards, plans });
    const day10 = (view.eventsByDay.get(10) || []).filter(event => event.type === 'expense');
    expect(day10.map(event => [event.source, event.key, event.cycleMonth, event.id, event.amount])).toEqual([
      ['installment', 'cci_0000000000aa_01', '2026-10', '2026-10_cci_0000000000aa_01', 500],
      ['revolving', SP_KEY, '2026-10', `2026-10_${SP_KEY}`, 1000]
    ]);
    expect(day10[0].name).toBe('สินค้า 2026-10 งวด 1');
    expect(day10[0].card).toBe(SP_CARD);
    // the Oct same-month row (due 25 Oct) is not pulled into November, and Nov's own cycle (due 10 Dec) is not placed here
    const allEvents = expenseEvents(view);
    expect(allEvents.map(event => event.key)).not.toContain(SM_KEY);
    expect(allEvents.filter(event => event.cycleMonth === '2026-11').map(event => event.key)).toEqual(['rent']);
    // monthTotals = events placed in Nov: 500 + 1000 + Nov rent 5000 (Oct rent never pulled)
    expect(view.monthTotals).toEqual({ total: 6500, paid: 0, remaining: 6500 });
  });

  it('AC-5: view 2026-10 shows the 2026-09 cycle on 10 Oct and does not contain the 2026-10 cycle', () => {
    const view = buildMonthEvents({ monthKey: '2026-10', monthsMap, cards, plans });
    const expense = Array.from(view.eventsByDay.entries()).flatMap(([day, events]) => events.filter(e => e.type === 'expense').map(e => [day, e.key, e.cycleMonth, e.name]));
    expect(expense).toEqual(expect.arrayContaining([
      [10, 'cci_0000000000aa_01', '2026-09', 'สินค้า 2026-09 งวด 1'],
      [10, SP_KEY, '2026-09', 'Shopee SPayLater'],
      [25, SM_KEY, '2026-10', 'Same Month'],
      [1, 'rent', '2026-10', 'ค่าเช่า']
    ]));
    expect(expense.filter(([, , cycle]) => cycle === '2026-10').map(([, key]) => key).sort()).toEqual(['rent', SM_KEY].sort());
    // the plain Sep rent row is never consulted from M-1 (only card rows with resolvedDueDate in M)
    expect(expense).toHaveLength(4);
  });

  it('plain rows and card rows without resolvedDueDate from M-1 are never pulled in', () => {
    const view = buildMonthEvents({
      monthKey: '2026-11',
      monthsMap: { '2026-10': { rent, [SP_KEY]: { name: 'legacy', actual: 10, dueDay: 10 } } },
      cards, plans
    });
    expect(expenseEvents(view)).toEqual([]);
    expect(view.windowState).toBe('future');
  });

  it('card rows only: a plain M-1 row with a valid resolvedDueDate in M is not pulled, while a ccr_ row of the same shape is', () => {
    const plainWithDate = { name: 'plain dated', actual: 700, paid: false, dueDay: 10, resolvedDueDate: '2026-11-10' };
    const view = buildMonthEvents({
      monthKey: '2026-11',
      monthsMap: { '2026-10': { plainDated: plainWithDate, [SM_KEY]: { ...sameMonthRow, resolvedDueDate: '2026-11-10' } } },
      cards, plans
    });
    const keys = expenseEvents(view).map(event => event.key);
    expect(keys).toContain(SM_KEY);
    expect(keys).not.toContain('plainDated');
  });

  it('mandatory 8: an M-1 card row without a valid resolvedDueDate is not pulled and appears only once, in view M-1', () => {
    const { resolvedDueDate: _omit, ...noDate } = shopeeRow('2026-10', '2026-11-10');
    const map = { '2026-10': { [SP_KEY]: noDate }, '2026-11': {} };
    const oct = buildMonthEvents({ monthKey: '2026-10', monthsMap: map, cards, plans });
    const nov = buildMonthEvents({ monthKey: '2026-11', monthsMap: map, cards, plans });
    // view M-1 places it through the dueDay fallback (10 Oct) ...
    expect((oct.eventsByDay.get(10) || []).filter(e => e.type === 'expense').map(e => e.key)).toEqual(['cci_0000000000aa_01', SP_KEY]);
    // ... and view M never pulls it a second time
    expect(expenseEvents(nov)).toEqual([]);
    // the same applies to an impossible date and to a legacy cci_ row without a date
    const legacyCci = buildMonthEvents({
      monthKey: '2026-11',
      monthsMap: { '2026-10': { cci_0000000000aa_01: { name: 'legacy cci', actual: 500, dueDay: 10 } } },
      cards, plans
    });
    expect(expenseEvents(legacyCci)).toEqual([]);
  });

  it('mandatory 8 / CM-6: a view with no monthsMap[M] still renders the pulled M-1 event (future banner allowed)', () => {
    const view = buildMonthEvents({ monthKey: '2026-12', monthsMap: { '2026-11': { [SP_KEY]: shopeeRow('2026-11', '2026-12-10') } }, cards, plans });
    expect(view.windowState).toBe('future');
    expect((view.eventsByDay.get(10) || []).filter(e => e.type === 'expense').map(e => [e.key, e.cycleMonth])).toEqual([
      ['cci_0000000000aa_01', '2026-11'],
      [SP_KEY, '2026-11']
    ]);
  });

  it('CM-6: view 2026-11 reads monthsMap[2026-10] for card rows only', () => {
    const reads: string[] = [];
    const spied: Record<string, unknown> = {};
    Object.entries(monthsMap).forEach(([month, rows]) => {
      Object.defineProperty(spied, month, { enumerable: true, get: () => { reads.push(month); return rows; } });
    });
    const view = buildMonthEvents({ monthKey: '2026-11', monthsMap: spied as typeof monthsMap, cards, plans });
    expect(reads).toContain('2026-10');
    expect(reads).toContain('2026-11');
    expect(reads).not.toContain('2026-09');
    expect((view.eventsByDay.get(10) || []).filter(e => e.type === 'expense').map(e => e.cycleMonth)).toEqual(['2026-10', '2026-10']);
    expect((view.eventsByDay.get(1) || []).filter(e => e.type === 'expense').map(e => e.cycleMonth)).toEqual(['2026-11']);
  });

  it('CM-6: no event id appears twice in any view, and each Shopee cycle appears in exactly one view', () => {
    const shopeeCycles: string[] = [];
    ['2026-10', '2026-11', '2026-12'].forEach(monthKey => {
      const view = buildMonthEvents({ monthKey, monthsMap, cards, plans });
      const ids = Array.from(view.eventsByDay.values()).flat().map(e => e.id);
      expect(new Set(ids).size).toBe(ids.length);
      expenseEvents(view)
        .filter(e => e.key === SP_KEY)
        .forEach(e => shopeeCycles.push(e.cycleMonth as string));
    });
    expect(shopeeCycles.sort()).toEqual(['2026-09', '2026-10', '2026-11']);
  });

  it('XM R-3 (accepted again): the calendar card part of view 2026-11 comes from cycle 2026-10, not the 2026-11 table row', () => {
    const view = buildMonthEvents({ monthKey: '2026-11', monthsMap, cards, plans });
    const cardEvents = expenseEvents(view).filter(e => e.source !== 'plain');
    expect(cardEvents.every(e => e.cycleMonth === '2026-10')).toBe(true);
    expect(cardEvents.reduce((sum, e) => sum + Number(e.amount), 0)).toBe(monthsMap['2026-10'][SP_KEY].actual);
  });

  it('a card row without cycleMonth falls back to its source month; a resolvedDueDate outside M in map M is skipped', () => {
    const { cycleMonth: _c, ...noCycle } = shopeeRow('2026-11', '2026-11-10');
    const fallback = buildMonthEvents({ monthKey: '2026-11', monthsMap: { '2026-11': { [SP_KEY]: noCycle } }, cards, plans });
    expect((fallback.eventsByDay.get(10) || []).filter(e => e.type === 'expense').map(e => e.cycleMonth)).toEqual(['2026-11', '2026-11']);
    // pulled from M-1 without cycleMonth → labelled with the source month M-1
    const { cycleMonth: _c2, ...noCyclePrev } = shopeeRow('2026-10', '2026-11-10');
    const pulled = buildMonthEvents({ monthKey: '2026-11', monthsMap: { '2026-10': { [SP_KEY]: noCyclePrev } }, cards, plans });
    expect((pulled.eventsByDay.get(10) || []).filter(e => e.type === 'expense').map(e => e.cycleMonth)).toEqual(['2026-10', '2026-10']);
    // a row whose resolvedDueDate is in Dec sitting in the Nov map is placed in Dec, not Nov
    const stale = buildMonthEvents({ monthKey: '2026-11', monthsMap: { '2026-11': { [SP_KEY]: shopeeRow('2026-11', '2026-12-10') } }, cards, plans });
    expect(expenseEvents(stale)).toEqual([]);
    // a malformed cycleMonth is ignored (source month used)
    const junk = buildMonthEvents({ monthKey: '2026-11', monthsMap: { '2026-11': { [SP_KEY]: { ...shopeeRow('2026-10', '2026-11-10'), cycleMonth: '2026-13' } } }, cards, plans });
    expect((junk.eventsByDay.get(10) || []).filter(e => e.type === 'expense').map(e => e.cycleMonth)).toEqual(['2026-11', '2026-11']);
    // cycleMonth on a plain row never changes its cycle label
    const plain = buildMonthEvents({ monthKey: '2026-11', monthsMap: { '2026-11': { rent: { ...rent, cycleMonth: '2026-10' } } }, cards, plans });
    expect((plain.eventsByDay.get(1) || []).filter(e => e.type === 'expense').map(e => e.cycleMonth)).toEqual(['2026-11']);
  });

  it('statement events carry the view month as cycleMonth', () => {
    const view = buildMonthEvents({ monthKey: '2026-11', monthsMap, cards, plans });
    const statements = Array.from(view.eventsByDay.values()).flat().filter(e => e.type === 'statement');
    expect(statements.map(e => [e.key, e.cycleMonth])).toEqual(expect.arrayContaining([[`st_${SP_CARD.id}`, '2026-11'], [`st_${SM_CARD.id}`, '2026-11']]));
  });

  it('AC-3 regression: a same-month row with resolvedDueDate in M renders on the same day it did via dueDay', () => {
    const withResolved = buildMonthEvents({ monthKey: '2026-10', monthsMap: { '2026-10': { [SM_KEY]: sameMonthRow } }, cards, plans });
    const { resolvedDueDate: _omit, ...legacyRow } = sameMonthRow;
    const legacy = buildMonthEvents({ monthKey: '2026-10', monthsMap: { '2026-10': { [SM_KEY]: legacyRow } }, cards, plans });
    expect(Array.from(withResolved.eventsByDay.keys()).sort()).toEqual(Array.from(legacy.eventsByDay.keys()).sort());
    expect(withResolved.monthTotals).toEqual(legacy.monthTotals);
  });

  it('review.md minor finding 3: an impossible resolvedDueDate (2026-02-30) is rejected, not placed on day 30', () => {
    // in-month: falls back to dueDay (10) in the viewed month
    const inMonth = buildMonthEvents({ monthKey: '2026-02', monthsMap: { '2026-02': { [SP_KEY]: shopeeRow('2026-02', '2026-02-30') } }, cards, plans });
    expect(inMonth.eventsByDay.get(30)).toBeUndefined();
    expect((inMonth.eventsByDay.get(10) || []).filter(e => e.type === 'expense').map(e => e.cycleMonth)).toEqual(['2026-02', '2026-02']);
    // from M-1: the invalid date never pulls the January row into February
    const fromPrev = buildMonthEvents({ monthKey: '2026-02', monthsMap: { '2026-01': { [SP_KEY]: shopeeRow('2026-01', '2026-02-30') } }, cards, plans });
    expect(expenseEvents(fromPrev)).toEqual([]);
  });

  it('AC-7: today 2026-11-05 lists the Shopee 2026-10 obligation in dueSoon with isoDate 2026-11-10', () => {
    const upcoming = collectUpcomingPayments({ monthsMap, cards, plans, today: new Date(2026, 10, 5, 9, 0, 0) });
    const shopee = upcoming.dueSoon.filter(event => event.card?.id === SP_CARD.id);
    expect(shopee.map(event => [event.key, event.isoDate, event.daysDiff, event.cycleMonth])).toEqual([
      ['cci_0000000000aa_01', '2026-11-10', 5, '2026-10'],
      [SP_KEY, '2026-11-10', 5, '2026-10']
    ]);
    // not reported again as overdue on 10 Oct (that is the Sep cycle's date and today's view excludes Oct)
    expect(upcoming.overdue.filter(event => event.card?.id === SP_CARD.id)).toEqual([]);
  });
});

// CM-AC-8: Krungsri T1-shaped card (statement 15 / due 4, offset 1), GET-shaped maps per CM-1.
describe('cycle-month placement calendar (CM-AC-8)', () => {
  const T1_KEY = 'ccr_e11f636c2aa0';
  const T1_CARD = { id: 'cc_e11f636c2aa0', name: 'Krungsri T1', statementDay: 15, dueDay: 4 };
  const plans = [{ id: 'ip_5389d632ea70', cardId: T1_CARD.id }, { id: 'ip_7b1ff1688332', cardId: T1_CARD.id }];
  const t1Row = (cycleMonth: string, resolvedDueDate: string, lines: { key: string; amount: number; paid: boolean }[]) => ({
    name: 'ยอดบัตร Krungsri T1', actual: lines.reduce((sum, line) => sum + line.amount, 0), paid: lines.every(line => line.paid),
    account: 'กรุงศรี', dueDay: 4, derived: true, resolvedDueDate, cycleMonth,
    breakdown: {
      installmentTotal: lines.reduce((sum, line) => sum + line.amount, 0),
      installments: lines.map(line => ({ ...line, name: line.key })),
      revolving: { newSpend: 0, carriedBalance: 0, cashbackAmount: 0, totalDue: 0, minPaymentDue: 0, amountDue: 0, paymentAction: null }
    }
  });
  const monthsMap = {
    '2026-11': { [T1_KEY]: t1Row('2026-11', '2026-12-04', [{ key: 'cci_5389d632ea70_01', amount: 4129.6, paid: true }]) },
    '2026-12': {
      [T1_KEY]: t1Row('2026-12', '2027-01-04', [
        { key: 'cci_5389d632ea70_02', amount: 4129.6, paid: false },
        { key: 'cci_7b1ff1688332_01', amount: 647, paid: false }
      ]),
      groceries: { name: 'ของใช้', actual: 900, dueDay: 4 }
    }
  };
  const cards = [T1_CARD];
  const placed = (monthKey: string) => Array.from(buildMonthEvents({ monthKey, monthsMap, cards, plans }).eventsByDay.entries())
    .flatMap(([day, events]) => events.filter(e => e.type === 'expense').map(e => [day, e.key, e.cycleMonth, e.id]));

  it('view 2027-01 (no monthsMap[2027-01]) places the cycle-2026-12 row lines on day 4, taken from monthsMap[2026-12]', () => {
    expect(placed('2027-01')).toEqual([
      [4, 'cci_5389d632ea70_02', '2026-12', '2026-12_cci_5389d632ea70_02'],
      [4, 'cci_7b1ff1688332_01', '2026-12', '2026-12_cci_7b1ff1688332_01']
    ]);
  });

  it('view 2026-12 places the cycle-2026-11 row on 4 Dec plus its own plain row, never the cycle-2026-12 card row', () => {
    expect(placed('2026-12')).toEqual(expect.arrayContaining([
      [4, 'cci_5389d632ea70_01', '2026-11', '2026-11_cci_5389d632ea70_01'],
      [4, 'groceries', '2026-12', '2026-12_groceries']
    ]));
    expect(placed('2026-12').filter(([, , cycle, id]) => cycle === '2026-12' && id !== '2026-12_groceries')).toEqual([]);
    // the plain row of 2026-12 never appears in view 2027-01
    expect(placed('2027-01').map(([, key]) => key)).not.toContain('groceries');
  });

  it('no event id appears twice across views 2026-11..2027-01', () => {
    const ids = ['2026-11', '2026-12', '2027-01'].flatMap(month => placed(month).map(([, , , id]) => id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// mandatory 9: loan ccr_ rows are offset 0 — table placement and calendar placement unchanged.
it('loan-card regression: a loan ccr_ row due in its own month is placed only in that view', () => {
  const LOAN_KEY = 'ccr_0000000010a0';
  const loanCard = { id: 'cc_0000000010a0', name: 'สินเชื่อ', cardType: 'personal_loan', statementDay: 15, dueDay: 4 };
  const loanRow = {
    name: 'ค่างวดสินเชื่อส่วนบุคคล สินเชื่อ', actual: 3000, paid: false, account: 'ttb', dueDay: 4, derived: true,
    resolvedDueDate: '2026-12-04', cycleMonth: '2026-12', cardType: 'personal_loan',
    breakdown: {
      installmentTotal: 3000,
      installments: [{ key: 'cci_0000000010aa_03', name: 'งวด 3', amount: 3000, paid: false }],
      revolving: { newSpend: 0, carriedBalance: 0, cashbackAmount: 0, totalDue: 0, minPaymentDue: 0, amountDue: 0, paymentAction: null }
    }
  };
  const monthsMap = { '2026-12': { [LOAN_KEY]: loanRow } };
  const args = { monthsMap, cards: [loanCard], plans: [{ id: 'ip_0000000010aa', cardId: loanCard.id }] };
  const dec = buildMonthEvents({ monthKey: '2026-12', ...args });
  const jan = buildMonthEvents({ monthKey: '2027-01', ...args });
  expect((dec.eventsByDay.get(4) || []).filter(e => e.type === 'expense').map(e => [e.key, e.cycleMonth])).toEqual([['cci_0000000010aa_03', '2026-12']]);
  expect(Array.from(jan.eventsByDay.values()).flat().filter(e => e.type === 'expense')).toEqual([]);
});
