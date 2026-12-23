/** @jest-environment node */
// P-1 (spec.md) route level, real JSON-mode store: AC-P1-6/7c/8/9/11/12/13/17/18. Pure ACs live in
// __tests__/shared/utils/loanTailReplayBalance.test.ts.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createMocks } from 'node-mocks-http';
import type { RequestMethod } from 'node-mocks-http';
import type { NextApiHandler } from 'next';
import { buildInstallmentRowKey, buildRevolvingRowKey } from '../../../src/shared/utils/creditCardBasics';
import {
  getLoanReplayBalanceBefore,
  getLoanUnpaidTailDrift,
  recordLoanPayment,
  type LoanScheduleRow
} from '../../../src/shared/utils/loanPaymentMath';
import {
  resolveLoanPaymentOverride,
  reviseLoanRateWithOverride,
  withReconciledLoanTail
} from '../../../src/shared/utils/loanPaymentOverride';
import { resolvePlanStatus } from '../../../src/shared/utils/creditCardUtils';
import * as develop from '../../helpers/p1Develop/loanPaymentMath';
import {
  P1_CASES,
  P1_LOAN_CARD,
  P1_LOAN_ID,
  P1_PLAN_ID,
  correctedPlan,
  damageRow,
  firstUnpaidNo,
  freshLoanPlan,
  legacyMispricedPlan,
  payRows,
  payThrough,
  round2,
  unpaidPrincipal,
  type StoredPlan
} from '../../helpers/p1LoanFixtures';

jest.setTimeout(120000);

type Row = Record<string, any>;
type CreditDoc = { cards: Row[]; plans: Row[]; cycles: Row[]; spendItems: Row[]; updatedAt?: string };

const TEST_SECRET = 'test-secret-do-not-use-in-prod';
const USER_A = 'p1-user-a';
const JSON_FILENAME = 'credit_cards.json';
const CREDIT_CARD = {
  id: 'cc_c0ffee000001', name: 'บัตร', creditLimit: 50000, annualRate: 16, minPaymentPercent: 10,
  statementDay: 'EOM', dueDay: 5, color: '#5d5bff', bankName: '', last4: '', cardType: 'credit_card'
};

const rowsOf = (plan: StoredPlan) => plan.schedule as LoanScheduleRow[];

/** `row` without `keys`; the remaining keys keep their insertion order. */
function omit(row: Row, keys: readonly string[]): Row {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
}

let dir = '';
let sessionCookie: typeof import('../../../src/shared/utils/backend/sessionCookie');
let plansHandler: NextApiHandler;
let adjustHandler: NextApiHandler;
let revisionHandler: NextApiHandler;
let cardsHandler: NextApiHandler;
let expenseHandler: NextApiHandler;

beforeAll(() => {
  process.env.SESSION_SECRET = TEST_SECRET;
  process.env.DATA_MODE = 'json';
  delete process.env.MONGODB_URI;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-json-'));
  process.env.AUDIT_DATA_DIR = dir;
  jest.resetModules();
  plansHandler = require('../../../pages/api/credit-cards/plans').default;
  adjustHandler = require('../../../pages/api/credit-cards/loan-adjustments').default;
  revisionHandler = require('../../../pages/api/credit-cards/rate-revisions').default;
  cardsHandler = require('../../../pages/api/credit-cards/index').default;
  expenseHandler = require('../../../pages/api/monthly_expense').default;
  sessionCookie = require('../../../src/shared/utils/backend/sessionCookie');
});

afterAll(() => {
  delete process.env.AUDIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  fs.readdirSync(dir).forEach(name => fs.rmSync(path.join(dir, name), { recursive: true, force: true }));
});

function seed(plans: Row[], cards: Row[] = [P1_LOAN_CARD], cycles: Row[] = []) {
  const doc = { cards, plans, cycles, spendItems: [], updatedAt: '2026-01-01T00:00:00.000Z' };
  fs.writeFileSync(path.join(dir, JSON_FILENAME), JSON.stringify({ [USER_A]: doc }));
}

const rawFile = () => fs.readFileSync(path.join(dir, JSON_FILENAME), 'utf8');
const readDoc = (): CreditDoc => JSON.parse(rawFile())[USER_A];
const readPlan = (): StoredPlan => readDoc().plans[0];

async function call(handler: NextApiHandler, method: RequestMethod, { body, query }: { body?: Row; query?: Row } = {}) {
  const { signSession, createSessionId, signCsrfToken, SESSION_COOKIE_NAME } = sessionCookie;
  const sid = createSessionId();
  const { req, res } = createMocks({
    method,
    body,
    query,
    cookies: { [SESSION_COOKIE_NAME]: signSession(USER_A, sid) },
    headers: method === 'GET' ? {} : { 'x-csrf-token': signCsrfToken(sid) }
  });
  await handler(req, res);
  const raw = res._getData();
  return { status: res._getStatusCode(), body: raw ? JSON.parse(raw) : null };
}

const adjust = (body: Row) => call(adjustHandler, 'POST', { body: { planId: P1_PLAN_ID, ...body } });
const preview = (query: Row) => call(adjustHandler, 'GET', { query: { planId: P1_PLAN_ID, ...query } });
const getPlans = async () => (await call(plansHandler, 'GET')).body.plans[0];
const revise = (effectiveMonth: string, annualRate: number) =>
  call(revisionHandler, 'POST', { body: { planId: P1_PLAN_ID, effectiveMonth, annualRate } });

/** Row 12 of a 12-month plan with rows 1-11 paid, stored 100 below its replay principal (Σ principal < B(f)). */
function understatedLastRow(): StoredPlan {
  const paid = payRows(freshLoanPlan(120000, 12, 6), 11);
  return {
    ...paid,
    schedule: rowsOf(paid).map(row => row.no === 12
      ? { ...row, principal: round2(row.principal - 100), payment: round2(row.payment - 100) }
      : row)
  };
}

describe('AC-P1-9 route payments on mispriced plans', () => {
  test('(a) last row below the replay payoff: GET shows the payoff, POST pays it and completes; stale amount is 4xx', async () => {
    const plan = understatedLastRow();
    seed([plan]);
    const b12 = getLoanReplayBalanceBefore(plan, 12);
    if (!b12.ok) throw new Error('replay');
    const payoff = round2(b12.balance + round2(b12.balance * 0.06 / 12));

    const shown = await getPlans();
    expect(shown.schedule[11].payment).toBe(payoff);
    expect(shown.nextUnpaid.payment).toBe(payoff);

    const stale = await adjust({ action: 'payment', installmentNo: 12, amount: rowsOf(plan)[11].payment });
    expect(stale.status).toBeGreaterThanOrEqual(400);
    expect(stale.body).toEqual({ error: 'amount_below_scheduled', payoffAmount: payoff });

    const paid = await adjust({ action: 'payment', installmentNo: 12, amount: payoff });
    expect(paid.status).toBe(200);
    expect(paid.body.plan.status).toBe('completed');
    expect(readPlan().schedule).toHaveLength(12);
    expect(readPlan().status).toBe('completed');
  });

  test('(b) overstated row f: the displayed amount is accepted and the stored tail has drift 0', async () => {
    const legacy = legacyMispricedPlan(P1_CASES[4]);
    seed([legacy]);
    const f = firstUnpaidNo(legacy);
    const shown = await getPlans();
    const displayed = shown.schedule[f - 1].payment;
    expect(displayed).toBeLessThan(rowsOf(legacy)[f - 1].payment);
    // develop rejected the displayed amount
    expect(develop.recordLoanPayment(legacy, f, displayed, 'lpe', 'now')).toEqual({ ok: false, reason: 'amount_below_scheduled' });

    const res = await adjust({ action: 'payment', installmentNo: f, amount: displayed });
    expect(res.status).toBe(200);
    expect(getLoanUnpaidTailDrift(readPlan())).toBe(0);
    payThrough(readPlan(), null);
  });

  test('(c) rate revision on AC-P1-1(a) stores a tail whose principal sums to B(k)', async () => {
    const corrected = correctedPlan(P1_CASES[0]);
    seed([corrected]);
    const k = firstUnpaidNo(corrected);
    const opening = getLoanReplayBalanceBefore(corrected, k);
    const res = await revise(rowsOf(corrected)[k - 1].dueMonth, 9);
    expect(res.status).toBe(200);
    expect(opening.ok && unpaidPrincipal(readPlan(), k)).toBe(opening.ok ? opening.balance : NaN);
    payThrough(readPlan(), null);
  });

  test('(d) drift-0 plan: the stored document after a payment equals develop\'s', async () => {
    const plan = payRows(freshLoanPlan(120000, 12, 6), 3);
    seed([plan]);
    const amount = rowsOf(plan)[3].payment;
    const res = await adjust({ action: 'payment', installmentNo: 4, amount });
    expect(res.status).toBe(200);
    const stored = readPlan();
    const events = stored.loanPaymentEvents as Row[];
    const expected = develop.recordLoanPayment(plan, 4, amount, events[3].id, events[3].recordedAt);
    if (!expected.ok) throw new Error(expected.reason);
    expect(stored).toEqual(omit({ ...plan, ...expected.value, status: 'ongoing', updatedAt: events[3].recordedAt }, ['payoffAmount', 'changedPayment']));
  });

  test('AC-DK-11 drift > 0: carried keys come from the stored plan, money keys from the working plan; derived keys stripped', async () => {
    const legacy = legacyMispricedPlan(P1_CASES[0]);
    expect(getLoanUnpaidTailDrift(legacy)).not.toBe(0);
    expect(legacy).toHaveProperty('payoffAmount');
    expect(legacy).toHaveProperty('changedPayment');
    expect(resolveLoanPaymentOverride(legacy, P1_LOAN_CARD.cardType)).toBeNull();
    const working = withReconciledLoanTail(legacy, null);
    expect(working.schedule).not.toEqual(legacy.schedule);
    seed([legacy]);
    const f = firstUnpaidNo(working);
    const amount = rowsOf(working)[f - 1].payment;

    const res = await adjust({ action: 'payment', installmentNo: f, amount });
    expect(res.status).toBe(200);
    const stored = readPlan();
    const event = (stored.loanPaymentEvents as Row[])[(stored.loanPaymentEvents as Row[]).length - 1];
    expect(event.recordedAt).toBe(stored.updatedAt);
    const value = recordLoanPayment(working, f, amount, event.id, event.recordedAt);
    if (!value.ok) throw new Error(value.reason);
    const status = resolvePlanStatus({ ...legacy, schedule: value.value.schedule });
    const expected = omit(
      { ...legacy, ...value.value, status, updatedAt: stored.updatedAt },
      ['payoffAmount', 'changedPayment']
    );
    expect(omit(stored, ['payoffAmount', 'changedPayment'])).toEqual(expected);
    expect(JSON.stringify(omit(stored, ['payoffAmount', 'changedPayment']))).toBe(JSON.stringify(expected));
    expect(stored).not.toHaveProperty('payoffAmount');
    expect(stored).not.toHaveProperty('changedPayment');
    expect(JSON.stringify(stored)).toBe(JSON.stringify(expected));
  });
});

describe('AC-P1-6 / AC-P1-8 writes on the legacy plan, previews equal saves', () => {
  const c = P1_CASES[0];

  test('correction, override set, override clear store drift 0', async () => {
    for (const body of [
      { action: 'correction', installmentNo: 3, delta: -150 },
      { action: 'override_set', payment: 9000 }
    ]) {
      seed([legacyMispricedPlan(c)]);
      const res = await adjust(body);
      expect(res.status).toBe(200);
      expect(getLoanUnpaidTailDrift(readPlan())).toBe(0);
    }
    seed([{ ...legacyMispricedPlan(c), monthlyPaymentOverride: 9000 }]);
    const cleared = await adjust({ action: 'override_clear' });
    expect(cleared.status).toBe(200);
    expect(getLoanUnpaidTailDrift(readPlan())).toBe(0);
    expect(readPlan()).not.toHaveProperty('monthlyPaymentOverride');
  });

  test('GET future-edit / override-set / override-clear previews equal the POST results', async () => {
    const legacy = { ...legacyMispricedPlan(c), monthlyPaymentOverride: 9500 };
    const f = firstUnpaidNo(legacy);
    const cases: Array<[Row, Row]> = [
      [{ installmentNo: f + 1, payment: '9800' }, { action: 'future_edit', installmentNo: f + 1, payment: 9800 }],
      [{ overridePayment: '9000' }, { action: 'override_set', payment: 9000 }],
      [{ overrideClear: '1' }, { action: 'override_clear' }]
    ];
    for (const [query, body] of cases) {
      seed([legacy]);
      const shown = await preview(query);
      expect(shown.status).toBe(200);
      const saved = await adjust(body);
      expect(saved.status).toBe(200);
      expect(readPlan().schedule).toEqual(shown.body.preview.schedule);
      expect(readPlan().monthlyPayment).toBe(shown.body.preview.monthlyPayment);
    }
  });

  test('LoanRateRevisionDialog preview (plan from GET plans) equals the saved revision: AC-P1-1(a) and AC-P1-4', async () => {
    for (const plan of [correctedPlan(c), legacyMispricedPlan(c)]) {
      seed([plan]);
      const shown = await getPlans();
      const k = firstUnpaidNo(plan) + 1;
      const effectiveMonth = shown.schedule[k - 1].dueMonth;
      // the dialog's own call (LoanRateRevisionDialog L163): same helper, plan from GET plans
      const dialog = reviseLoanRateWithOverride(
        { ...shown, totalPrice: shown.totalPrice, schedule: shown.schedule },
        { fromInstallmentNo: k, effectiveMonth, previousRate: round2(shown.annualRate), newRate: 10 },
        null
      );
      const res = await revise(effectiveMonth, 10);
      expect(res.status).toBe(200);
      expect(dialog.ok).toBe(true);
      if (!dialog.ok) continue;
      expect(readPlan().schedule).toEqual(dialog.schedule);
      expect(readPlan().monthlyPayment).toBe(dialog.monthlyPayment);
      expect(getLoanUnpaidTailDrift(readPlan())).toBe(0);
    }
  });
});

describe('AC-P1-7(c) rate revision whose month the reconciled X schedule no longer has', () => {
  test('400 effectiveMonth is not an installment month, nothing written', async () => {
    const plan = { ...legacyMispricedPlan(P1_CASES[0]), monthlyPaymentOverride: 20000 };
    seed([plan]);
    const before = rawFile();
    expect(rowsOf(withReconciledLoanTail(plan, 20000)).length).toBeLessThan(12);
    const res = await revise(rowsOf(plan)[11].dueMonth, 10);
    expect(res).toEqual({ status: 400, body: { error: 'effectiveMonth is not an installment month' } });
    expect(rawFile()).toBe(before);
  });
});

describe('AC-P1-11 read projection on the legacy plan; GET never writes', () => {
  test('plans, ?month=, credit-cards and loan-adjustments summary show the reconciled rows', async () => {
    const legacy = legacyMispricedPlan(P1_CASES[0]);
    seed([legacy]);
    const before = rawFile();
    const f = firstUnpaidNo(legacy);
    const working = withReconciledLoanTail(legacy, null);
    const bf = getLoanReplayBalanceBefore(legacy, f);
    if (!bf.ok) throw new Error('replay');
    const rowF = rowsOf(working)[f - 1];

    const plan = await getPlans();
    expect(plan.schedule).toEqual(working.schedule);
    expect(plan.monthlyPayment).toBe(rowF.payment);
    expect(plan.totalInterest).toBe(round2(rowsOf(working).reduce((sum, row) => sum + row.interest, 0)));
    expect(plan.totalPayable).toBe(round2(rowsOf(working).reduce((sum, row) => sum + row.payment, 0)));
    expect(plan.nextUnpaid.payment).toBe(rowF.payment);
    expect(plan.remainingPrincipal).toBe(bf.balance);
    expect(plan.remainingPayable).toBe(round2(rowsOf(working).slice(f - 1).reduce((sum, row) => sum + row.payment, 0)));

    const month = rowF.dueMonth;
    const monthly = (await call(plansHandler, 'GET', { query: { month } })).body;
    expect(monthly.plans[0].dueInstallment.payment).toBe(rowF.payment);
    expect(monthly.items[0].payment).toBe(rowF.payment);

    const cards = (await call(cardsHandler, 'GET')).body;
    const card = (cards.cards as Row[]).find(item => item.id === P1_LOAN_ID);
    expect(card?.remainingPrincipal).toBe(bf.balance);
    expect(card?.remainingPayable).toBe(plan.remainingPayable);

    const summary = (await preview({})).body;
    expect(summary.payoffAmount).toBe(round2(bf.balance + round2(bf.balance * 0.09 / 12)));
    expect(summary.nextUnpaid.payment).toBe(rowF.payment);

    expect(rawFile()).toBe(before);
  });
});

describe('AC-P1-12 drift-0 plan: responses equal develop (no projection, develop payoff)', () => {
  async function responses(handlers: Record<string, NextApiHandler>) {
    const month = '2027-05';
    const out: unknown[] = [];
    out.push(await call(handlers.plans, 'GET'));
    out.push(await call(handlers.plans, 'GET', { query: { month } }));
    out.push(await call(handlers.cards, 'GET'));
    out.push(await call(handlers.adjust, 'GET', { query: { planId: P1_PLAN_ID } }));
    out.push(await call(handlers.expense, 'GET', { query: { month } }));
    return out;
  }

  test('RP-1, RP-2, RP-3, RP-9 and GET /api/monthly_expense are identical', async () => {
    const plan = payRows(freshLoanPlan(120000, 12, 6, 10000), 3);
    seed([plan, { ...payRows(freshLoanPlan(9000, 3, 0), 1), id: 'ip_0000000000c1', cardId: CREDIT_CARD.id, interestMode: 'manual', calcMethod: null }], [P1_LOAN_CARD, CREDIT_CARD]);
    const current = await responses({ plans: plansHandler, cards: cardsHandler, adjust: adjustHandler, expense: expenseHandler });

    let developHandlers: Record<string, NextApiHandler> = {};
    jest.isolateModules(() => {
      jest.doMock('../../../src/shared/utils/loanPaymentOverride', () => ({
        ...jest.requireActual('../../../src/shared/utils/loanPaymentOverride'),
        projectCreditDataForRead: (data: unknown) => data
      }));
      jest.doMock('../../../src/shared/utils/loanPaymentMath', () => ({
        ...jest.requireActual('../../../src/shared/utils/loanPaymentMath'),
        getLoanPayoffAmount: develop.getLoanPayoffAmount
      }));
      developHandlers = {
        plans: require('../../../pages/api/credit-cards/plans').default,
        cards: require('../../../pages/api/credit-cards/index').default,
        adjust: require('../../../pages/api/credit-cards/loan-adjustments').default,
        expense: require('../../../pages/api/monthly_expense').default
      };
    });
    // doMock registrations outlive isolateModules — drop them so later isolated loads get the real modules
    jest.dontMock('../../../src/shared/utils/loanPaymentOverride');
    jest.dontMock('../../../src/shared/utils/loanPaymentMath');
    const baseline = await responses(developHandlers);
    expect(current).toEqual(baseline);
    expect(JSON.stringify(current)).toBe(JSON.stringify(baseline));
  });

  test('getUserCreditData returns the stored plans array (and each plan) by reference for a drift-0 document', async () => {
    // a fixed bucket object stands in for the JSON file read, so references can be compared
    const bucket = {
      cards: [P1_LOAN_CARD],
      plans: [payRows(freshLoanPlan(120000, 12, 6), 3)],
      cycles: [],
      spendItems: [],
      updatedAt: '2026-01-01T00:00:00.000Z'
    };
    let store: typeof import('../../../src/shared/utils/backend/creditCardStore') | null = null;
    jest.isolateModules(() => {
      jest.doMock('../../../src/backend/data/userUtils', () => ({
        ...jest.requireActual('../../../src/backend/data/userUtils'),
        getUserData: () => bucket
      }));
      store = require('../../../src/shared/utils/backend/creditCardStore');
    });
    jest.dontMock('../../../src/backend/data/userUtils');
    const data = await store!.getUserCreditData(USER_A);
    expect(data.plans).toBe(bucket.plans);
    expect(data.plans[0]).toBe(bucket.plans[0]);

    const legacyBucket = { ...bucket, plans: [bucket.plans[0], { ...legacyMispricedPlan(P1_CASES[0]), id: 'ip_00000000f002' }] };
    bucket.plans = legacyBucket.plans;
    const projected = await store!.getUserCreditData(USER_A);
    expect(projected.plans).not.toBe(legacyBucket.plans);
    expect(projected.plans[0]).toBe(legacyBucket.plans[0]);
    expect(legacyBucket.plans[1]).toEqual({ ...legacyMispricedPlan(P1_CASES[0]), id: 'ip_00000000f002' });
  });
});

describe('AC-P1-13 store hook', () => {
  test('updater sees stored data, the return is projected, the persisted payload is the updater\'s return', async () => {
    const legacy = legacyMispricedPlan(P1_CASES[0]);
    seed([legacy]);
    const store = require('../../../src/shared/utils/backend/creditCardStore');
    let seen: Row | null = null;
    const result = await store.updateUserCreditData(USER_A, (data: CreditDoc) => {
      seen = data.plans[0];
      return { ...data, plans: [{ ...data.plans[0], itemName: 'renamed' }] };
    });
    expect(seen).toEqual(legacy);
    expect(result.plans[0].schedule).toEqual(withReconciledLoanTail(legacy, null).schedule);
    expect(readPlan()).toEqual({ ...legacy, itemName: 'renamed' });
  });

  test('plans PUT itemName-only returns the reconciled figures and persists only itemName/updatedAt', async () => {
    const legacy = legacyMispricedPlan(P1_CASES[0]);
    seed([legacy]);
    const res = await call(plansHandler, 'PUT', { body: { planId: P1_PLAN_ID, patch: { itemName: 'ชื่อใหม่' } } });
    expect(res.status).toBe(200);
    expect(res.body.plan.schedule).toEqual(withReconciledLoanTail(legacy, null).schedule);
    expect(getLoanUnpaidTailDrift(res.body.plan)).toBe(0);
    const stored = readPlan();
    expect(stored).toEqual({ ...legacy, itemName: 'ชื่อใหม่', updatedAt: stored.updatedAt });
    expect(stored.updatedAt).not.toBe(legacy.updatedAt);
  });
});

describe('AC-P1-17 (R-11) loan cards are never paid through the card-total ccr_ path', () => {
  const MONTH = '2027-03';
  const loanKey = buildRevolvingRowKey(P1_LOAN_ID);
  // the table month that shows cycle `dueMonth`: the cycle month itself for every card
  // (spec-credit-card-cycle-month-placement CM-1/CM-5; loan cards were offset 0 under DP-1 too)
  const tableMonthFor = (dueMonth: string) => dueMonth;

  test('POST Save All with a stale paid:false echo leaves the loan plan byte-identical and saves the other rows', async () => {
    const plan = payRows(freshLoanPlan(120000, 12, 6), 3);
    const cycle = { id: 'rc_000000000001', cardId: CREDIT_CARD.id, month: MONTH, newSpend: 500, paymentAction: null, createdAt: 'n', updatedAt: 'n' };
    seed([plan], [P1_LOAN_CARD, CREDIT_CARD], [cycle]);
    const before = readDoc().plans;
    const tableMonth = tableMonthFor(rowsOf(plan)[2].dueMonth);
    const res = await call(expenseHandler, 'POST', {
      body: {
        month: tableMonth,
        expense_data: {
          [loanKey]: { paid: false },
          [buildRevolvingRowKey(CREDIT_CARD.id)]: { paid: true },
          ข้าว: { name: 'ข้าว', actual: 100, account: 'ttb', paid: false }
        }
      }
    });
    expect(res.status).toBe(200);
    expect(readDoc().plans).toEqual(before);
    const expense = JSON.parse(fs.readFileSync(path.join(dir, 'monthly_expense.json'), 'utf8'));
    expect(JSON.stringify(expense)).toContain('ข้าว');
    // CM-5: the credit card's ccr_ in table `tableMonth` targets cycle `tableMonth`
    if (tableMonth === MONTH) {
      expect(readDoc().cycles[0].paymentAction).toBe('full');
    }
  });

  test('POST paid:true on an unpaid loan row changes nothing; PATCH ccr_ answers like the cci_ loan case', async () => {
    const plan = payRows(freshLoanPlan(120000, 12, 6), 3);
    seed([plan]);
    const before = rawFile();
    const unpaidMonth = tableMonthFor(rowsOf(plan)[3].dueMonth);
    const post = await call(expenseHandler, 'POST', { body: { month: unpaidMonth, expense_data: { [loanKey]: { paid: true } } } });
    expect(post.status).toBe(200);
    expect(readDoc().plans).toEqual(JSON.parse(before)[USER_A].plans);

    const paidMonth = tableMonthFor(rowsOf(plan)[2].dueMonth);
    const ccr = await call(expenseHandler, 'PATCH', { body: { month: paidMonth, key: loanKey, paid: false } });
    const cci = await call(expenseHandler, 'PATCH', {
      body: { month: rowsOf(plan)[2].dueMonth, key: buildInstallmentRowKey(P1_PLAN_ID, 3), paid: false }
    });
    expect(ccr.status).toBe(409);
    expect(ccr.body).toEqual(cci.body);
    expect(ccr.body.error).toBe('loan_payment_immutable');
    expect(readDoc().plans).toEqual(JSON.parse(before)[USER_A].plans);
  });

  test('a credit card ccr_ toggle still pays the card total', async () => {
    const cycle = { id: 'rc_000000000001', cardId: CREDIT_CARD.id, month: MONTH, newSpend: 500, paymentAction: null, createdAt: 'n', updatedAt: 'n' };
    seed([], [CREDIT_CARD], [cycle]);
    // CM-5: table month = target cycle month for every card (CREDIT_CARD is EOM/5, offset 1; DP-1 used 2027-04 here)
    const tableMonth = MONTH;
    const res = await call(expenseHandler, 'PATCH', { body: { month: tableMonth, key: buildRevolvingRowKey(CREDIT_CARD.id), paid: true, paymentAction: 'full' } });
    expect(res.status).toBe(200);
    expect(readDoc().cycles[0].paymentAction).toBe('full');
  });
});

describe('AC-P1-18 (R-12) route level', () => {
  const healthy = payRows(freshLoanPlan(120000, 12, 6), 6);

  test('GET shows the damaged row paid, stored unchanged; paying the next row persists the restore', async () => {
    const damaged = damageRow(healthy, 6);
    seed([damaged]);
    const before = rawFile();
    const shown = await getPlans();
    expect(shown.schedule).toEqual(healthy.schedule);
    expect(rawFile()).toBe(before);

    const res = await adjust({ action: 'payment', installmentNo: 7, amount: rowsOf(healthy)[6].payment });
    expect(res.status).toBe(200);
    const stored = readPlan();
    expect(rowsOf(stored).slice(0, 6)).toEqual(rowsOf(healthy).slice(0, 6));
    expect(getLoanUnpaidTailDrift(stored)).toBe(0);
    payThrough(stored, null);
  });

  test('a plan whose only paid row was damaged: PUT financial 409, DELETE mode delete 409, nothing written', async () => {
    const damaged = damageRow(payRows(freshLoanPlan(120000, 12, 6), 1), 1);
    seed([damaged]);
    const before = rawFile();
    const put = await call(plansHandler, 'PUT', { body: { planId: P1_PLAN_ID, patch: { totalPrice: 100000 } } });
    expect(put.status).toBe(409);
    expect(put.body.error).toBe('plan has paid installments');
    const del = await call(plansHandler, 'DELETE', { body: { planId: P1_PLAN_ID, mode: 'delete' } });
    expect(del.status).toBe(409);
    expect(del.body.error).toBe('plan has paid installments — cancel it instead');
    expect(rawFile()).toBe(before);
  });

  test('rate revision at k = d on the stored damaged plan -> 409 tail has paid installments', async () => {
    const damaged = damageRow(healthy, 6);
    seed([damaged]);
    const before = rawFile();
    const res = await revise(rowsOf(damaged)[5].dueMonth, 9);
    expect(res).toEqual({ status: 409, body: { error: 'tail has paid installments' } });
    expect(rawFile()).toBe(before);
  });
});
