/** @jest-environment node */
// spec PP-6 (AC-PP-18..22) + architecture-review H-4 (explicit route mapping for both new statuses), H-5 (check order,
// Save All never reaches undo_required), H-6 (T <= 0 ignores a minimum/partial request), R3 (loan-card ccr_ regression).
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createMocks } from 'node-mocks-http';
import type { NextApiHandler, NextApiRequest, NextApiResponse } from 'next';
import type { Db } from 'mongodb';
import { MongoMemoryServer } from '../helpers/mongoReplSet';
import { openCycleForToday } from '../helpers/revolvingOpenCycle';
import { addDaysToDateKey, computeRevolvingDailyInterest } from '../../src/shared/utils/revolvingDailyInterest';

const open = openCycleForToday();
const CARD_ID = 'cc_0000000000b1';
const KEY = `ccr_${CARD_ID.slice(3)}`;
const USER = 'pp-card-total-user';
const purchaseDate = addDaysToDateKey(open.statementDate, -10) as string;
const card = {
  id: CARD_ID, name: 'บัตร PP', annualRate: 16, minPaymentPercent: 10,
  statementDay: open.statementDay, dueDay: open.dueDay, creditLimit: 50000
};
const spendItem = { id: 'si_0000000000b1', cardId: CARD_ID, month: open.month, purchaseDate, name: 'ของ', amount: 10000 };
const plan = {
  id: 'ip_0000000000b1', cardId: CARD_ID, itemName: 'สินค้า', months: 1, status: 'ongoing',
  schedule: [{ no: 1, dueMonth: open.month, payment: 300, principal: 300, paid: false }]
};
const LEGACY_PART_KEYS = ['newSpend', 'carriedBalance', 'cashbackAmount', 'totalDue', 'minPaymentDue', 'amountDue', 'paymentAction'];

describe.each(['json', 'mongo'] as const)('card-total partial payment (%s)', mode => {
  let expense: NextApiHandler;
  let store: typeof import('../../src/shared/utils/backend/creditCardStore');
  let sync: typeof import('../../src/shared/utils/backend/creditCardSync');
  let session: typeof import('../../src/shared/utils/backend/sessionCookie');
  let mongod: MongoMemoryServer | undefined;
  let db: Db | undefined;
  let dir: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'credit-pp-ccr-'));
    process.env.AUDIT_DATA_DIR = dir;
    process.env.DATA_MODE = mode;
    process.env.SESSION_SECRET = 'fixture-credit-pp-ccr-secret';
    if (mode === 'mongo') {
      mongod = await MongoMemoryServer.create();
      process.env.MONGODB_URI = mongod.getUri();
    } else {
      delete process.env.MONGODB_URI;
    }
    jest.resetModules();
    jest.doMock('../../src/shared/utils/backend/creditCardStore', () => {
      const actual = jest.requireActual<typeof import('../../src/shared/utils/backend/creditCardStore')>('../../src/shared/utils/backend/creditCardStore');
      return { ...actual, updateUserCreditData: jest.fn(actual.updateUserCreditData) };
    });
    expense = require('../../pages/api/monthly_expense').default;
    store = require('../../src/shared/utils/backend/creditCardStore');
    sync = require('../../src/shared/utils/backend/creditCardSync');
    session = require('../../src/shared/utils/backend/sessionCookie');
    if (mode === 'mongo') db = await require('../../lib/mongodb').getDbPromise();
  }, 60000);

  afterAll(async () => {
    if (db) await db.client.close();
    if (mongod) await mongod.stop();
    delete process.env.AUDIT_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function seed(patch: { cards?: unknown[]; cycles?: unknown[]; spendItems?: unknown[]; plans?: unknown[] } = {}) {
    await store.updateUserCreditData(USER, data => ({
      ...data,
      cards: (patch.cards ?? [card]) as typeof data.cards,
      plans: (patch.plans ?? [plan]) as typeof data.plans,
      cycles: (patch.cycles ?? []) as typeof data.cycles,
      spendItems: (patch.spendItems ?? [spendItem]) as typeof data.spendItems
    }));
    jest.mocked(store.updateUserCreditData).mockClear();
  }

  async function rawData(): Promise<{ cycles: Array<Record<string, unknown>>; plans: Array<Record<string, any>> }> {
    if (db) {
      const doc = await db.collection('credit_cards').findOne({ userId: USER });
      return { cycles: (doc?.cycles ?? []) as Array<Record<string, unknown>>, plans: (doc?.plans ?? []) as Array<Record<string, any>> };
    }
    const data = await store.getUserCreditData(USER);
    return { cycles: data.cycles as Array<Record<string, unknown>>, plans: data.plans as Array<Record<string, any>> };
  }

  async function call(method: 'GET' | 'PATCH', body: Record<string, unknown> = {}, query: Record<string, string> = {}) {
    const sid = session.createSessionId();
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method, body, query,
      cookies: { [session.SESSION_COOKIE_NAME]: session.signSession(USER, sid) },
      headers: { 'x-csrf-token': session.signCsrfToken(sid) }
    });
    await expense(req, res);
    return { status: res._getStatusCode(), body: JSON.parse(res._getData() || '{}') };
  }

  const pay = (body: Record<string, unknown>) => call('PATCH', { month: open.month, key: KEY, paid: true, cycleMonth: open.month, ...body });

  it('AC-PP-18 partial with valid A/P pays the installments and writes the cycle in one write', async () => {
    await seed();
    const result = await pay({ paymentAction: 'partial', paymentAmount: '5,000', paymentDate: open.today });
    expect(result.status).toBe(200);
    expect(store.updateUserCreditData).toHaveBeenCalledTimes(1);
    const data = await rawData();
    expect(data.plans[0].schedule[0].paid).toBe(true);
    expect(data.cycles[0]).toEqual({
      id: expect.stringMatching(/^rc_[0-9a-f]{12}$/),
      cardId: CARD_ID,
      month: open.month,
      paymentAction: 'partial',
      paidAt: expect.any(String),
      paidSource: 'card_total',
      paymentAmount: 5000,
      paymentDate: open.today,
      interestMethod: 'daily',
      createdAt: expect.any(String),
      updatedAt: expect.any(String)
    });
    const row = (await call('GET', {}, { month: open.month })).body[KEY];
    const expected = computeRevolvingDailyInterest({
      annualRate: 16, statementDate: open.statementDate, nextStatementDate: open.nextStatementDate, paymentDate: open.today,
      purchases: [{ amount: 10000, purchaseDate }], newSpend: 10000, cashbackAmount: 0, carriedBalance: 0, totalDue: 10000, paymentAmount: 5000
    });
    expect(row).toMatchObject({
      actual: 10300, // SPEND-4 unchanged: installments + max(0, T)
      paid: true,
      breakdown: { revolving: { paymentAction: 'partial', amountDue: 5000, paymentAmount: 5000, paymentDate: open.today, interest: expected.interest, closingBalance: expected.closingBalance } }
    });
  });

  it.each([
    ['A below minimum', { paymentAction: 'partial', paymentAmount: 10, paymentDate: open.today }, 'payment_amount_below_minimum', 'paymentAmount'],
    ['A = T', { paymentAction: 'partial', paymentAmount: 10000, paymentDate: open.today }, 'payment_amount_not_below_total', 'paymentAmount'],
    ['future date', { paymentAction: 'minimum', paymentDate: open.tomorrow }, 'payment_date_in_future', 'paymentDate'],
    ['missing date', { paymentAction: 'minimum' }, 'payment_date_invalid', 'paymentDate']
  ])('AC-PP-19 %s → 400 with server bounds; installments NOT paid; store unchanged (H-4)', async (_label, body, code, field) => {
    await seed();
    const before = await store.getUserCreditData(USER);
    const result = await pay(body);
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: code, message: expect.any(String), field,
      minPaymentDue: 1000, totalDue: 10000, dateMin: addDaysToDateKey(open.statementDate, 1), dateMax: open.today
    });
    expect(await store.getUserCreditData(USER)).toEqual(before);
    expect(store.updateUserCreditData).not.toHaveBeenCalled();
  });

  it('AC-PP-20 stored partial + Save All paid:true stays partial; paid:false undoes and deletes the keys', async () => {
    const storedPartial = {
      id: 'rc_0000000000b1', cardId: CARD_ID, month: open.month, paymentAction: 'partial', paymentAmount: 5000,
      paymentDate: open.today, interestMethod: 'daily', paidAt: 'x', paidSource: 'credit_card'
    };
    await seed({ cycles: [storedPartial] });
    // Save All (POST) runs applyCreditCardPaidFromExpensePayload, which always passes 'full' with onlyOnTransition
    await sync.applyCreditCardPaidFromExpensePayload(USER, { [KEY]: { paid: true, cycleMonth: open.month } }, open.month);
    let data = await rawData();
    expect(data.plans[0].schedule[0].paid).toBe(true);
    expect(data.cycles[0]).toMatchObject({ paymentAction: 'partial', paymentAmount: 5000, interestMethod: 'daily', paidAt: 'x' });

    await sync.applyCreditCardPaidFromExpensePayload(USER, { [KEY]: { paid: false, cycleMonth: open.month } }, open.month);
    data = await rawData();
    expect(data.plans[0].schedule[0].paid).toBe(false);
    expect(data.cycles[0]).toMatchObject({ paymentAction: null, paidAt: null, paidSource: null });
    ['paymentAmount', 'paymentDate', 'interestMethod'].forEach(key => expect(key in data.cycles[0]).toBe(false));
  });

  it('AC-PP-21 stored minimum: partial request → 409 undo_required; no paymentAction → installments paid, action kept', async () => {
    await seed({ cycles: [{ id: 'rc_0000000000b2', cardId: CARD_ID, month: open.month, paymentAction: 'minimum' }] });
    const before = await store.getUserCreditData(USER);
    const refused = await pay({ paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: 'undo_required', message: 'บันทึกการชำระยอดหมุนเวียนของรอบนี้แล้ว — กดยกเลิกการชำระก่อน แล้วบันทึกใหม่' });
    expect(await store.getUserCreditData(USER)).toEqual(before);
    expect(store.updateUserCreditData).not.toHaveBeenCalled();

    expect((await pay({})).status).toBe(200);
    const data = await rawData();
    expect(data.plans[0].schedule[0].paid).toBe(true);
    expect(data.cycles[0].paymentAction).toBe('minimum');
    expect(data.cycles[0]).not.toHaveProperty('interestMethod');
  });

  it('H-5 identical partial retry after a later edit (now A >= T) → 200, installments paid, cycle untouched', async () => {
    await seed({
      spendItems: [{ ...spendItem, amount: 4000 }],
      cycles: [{
        id: 'rc_0000000000b3', cardId: CARD_ID, month: open.month, paymentAction: 'partial', paymentAmount: 5000,
        paymentDate: open.today, interestMethod: 'daily', paidAt: 'x', paidSource: 'card_total'
      }]
    });
    const result = await pay({ paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today });
    expect(result.status).toBe(200);
    const data = await rawData();
    expect(data.plans[0].schedule[0].paid).toBe(true);
    expect(data.cycles[0]).toMatchObject({ paymentAmount: 5000, paidAt: 'x' });
  });

  it('AC-PP-22 old ccr_ rows keep the exact revolving part keys; needs_choice text mentions partial', async () => {
    await seed({ cycles: [{ id: 'rc_0000000000b4', cardId: CARD_ID, month: open.month, paymentAction: 'minimum' }] });
    const row = (await call('GET', {}, { month: open.month })).body[KEY];
    expect(Object.keys(row.breakdown.revolving)).toEqual(LEGACY_PART_KEYS);
    expect(row.breakdown.revolving).toMatchObject({ paymentAction: 'minimum', amountDue: 1000 });

    await seed();
    const choice = await pay({});
    expect(choice.status).toBe(409);
    expect(choice.body).toEqual({ error: 'needs_choice', message: 'กรุณาเลือกจ่ายเต็มจำนวน ขั้นต่ำ หรือบางส่วนสำหรับยอดหมุนเวียน' });
  });

  it('H-6 T <= 0 with a minimum/partial request: action ignored, installments paid (no nothing_due on ccr_)', async () => {
    await seed({ spendItems: [] });
    const result = await pay({ paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today });
    expect(result.status).toBe(200);
    const data = await rawData();
    expect(data.plans[0].schedule[0].paid).toBe(true);
    expect(data.cycles).toEqual([]);
  });

  it('full on the ccr_ path writes interestMethod daily (H-7) and no amount/date (I-1)', async () => {
    await seed();
    expect((await pay({ paymentAction: 'full', paymentAmount: 1, paymentDate: open.today })).status).toBe(200);
    const [cycle] = (await rawData()).cycles;
    expect(cycle).toMatchObject({ paymentAction: 'full', interestMethod: 'daily' });
    expect(cycle).not.toHaveProperty('paymentAmount');
    expect(cycle).not.toHaveProperty('paymentDate');
  });

  it('loan-card regression (R3, P-1 merged): ccr_ on a loan card is 409 loan_payment_immutable and writes nothing', async () => {
    // P-1's loan guard runs before every PP check (H-5): no needs_choice / invalid_payment / undo_required for loan cards.
    await seed({ cards: [{ ...card, cardType: 'personal_loan', creditLimit: 0 }], spendItems: [] });
    const before = await rawData();
    const result = await pay({ paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today });
    expect(result.status).toBe(409);
    expect(result.body).toMatchObject({ error: 'loan_payment_immutable' });
    const data = await rawData();
    expect(data.plans[0].schedule[0].paid).toBe(before.plans[0].schedule[0].paid);
    expect(data.cycles).toEqual([]);
  });
});
