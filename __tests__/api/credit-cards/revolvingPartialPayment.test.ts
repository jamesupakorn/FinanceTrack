/** @jest-environment node */
// spec PP-5 / PP-9 (AC-PP-12..17) + architecture-review H-1 (snapshot precheck, no updatedAt bump on reject/no-op),
// H-2 (undo omits keys — proven on the raw Mongo document, where `undefined` would become null), H-3 (one Bangkok
// today), OQ-PP-10 (cashback in the same request applies before validation).
// Runs against the real clock: openCycleForToday() picks a billing month whose window contains today and tomorrow.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createMocks } from 'node-mocks-http';
import type { NextApiHandler, NextApiRequest, NextApiResponse } from 'next';
import type { Db } from 'mongodb';
import { MongoMemoryServer } from '../../helpers/mongoReplSet';
import { openCycleForToday } from '../../helpers/revolvingOpenCycle';
import { addDaysToDateKey, computeRevolvingDailyInterest, daysBetweenDateKeys } from '../../../src/shared/utils/revolvingDailyInterest';

const open = openCycleForToday();
const CARD_ID = 'cc_00000000000a';
const USER = 'pp-revolving-user';
const purchaseDate = addDaysToDateKey(open.statementDate, -10) as string;
const card = {
  id: CARD_ID,
  name: 'บัตร PP',
  annualRate: 16,
  minPaymentPercent: 10,
  statementDay: open.statementDay,
  dueDay: open.dueDay,
  creditLimit: 50000
};
const spendItem = { id: 'si_00000000000a', cardId: CARD_ID, month: open.month, purchaseDate, name: 'ของ', amount: 10000 };

function expectedPartial(amount: number, paymentDate: string, totalDue = 10000) {
  return computeRevolvingDailyInterest({
    annualRate: 16,
    statementDate: open.statementDate,
    nextStatementDate: open.nextStatementDate,
    paymentDate,
    purchases: [{ amount: 10000, purchaseDate }],
    newSpend: 10000,
    cashbackAmount: 10000 - totalDue,
    carriedBalance: 0,
    totalDue,
    paymentAmount: amount
  });
}

describe.each(['json', 'mongo'] as const)('revolving partial payment PATCH/GET (%s)', mode => {
  let handler: NextApiHandler;
  let store: typeof import('../../../src/shared/utils/backend/creditCardStore');
  let session: typeof import('../../../src/shared/utils/backend/sessionCookie');
  let mongod: MongoMemoryServer | undefined;
  let db: Db | undefined;
  let dir: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'credit-pp-'));
    process.env.AUDIT_DATA_DIR = dir;
    process.env.DATA_MODE = mode;
    process.env.SESSION_SECRET = 'fixture-credit-pp-secret';
    if (mode === 'mongo') {
      mongod = await MongoMemoryServer.create();
      process.env.MONGODB_URI = mongod.getUri();
    } else {
      delete process.env.MONGODB_URI;
    }
    jest.resetModules();
    jest.doMock('../../../src/shared/utils/backend/creditCardStore', () => {
      const actual = jest.requireActual<typeof import('../../../src/shared/utils/backend/creditCardStore')>('../../../src/shared/utils/backend/creditCardStore');
      return { ...actual, updateUserCreditData: jest.fn(actual.updateUserCreditData) };
    });
    handler = require('../../../pages/api/credit-cards/revolving').default;
    store = require('../../../src/shared/utils/backend/creditCardStore');
    session = require('../../../src/shared/utils/backend/sessionCookie');
    if (mode === 'mongo') db = await require('../../../lib/mongodb').getDbPromise();
  }, 60000);

  afterAll(async () => {
    if (db) await db.client.close();
    if (mongod) await mongod.stop();
    delete process.env.AUDIT_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function seed(patch: { cards?: unknown[]; cycles?: unknown[]; spendItems?: unknown[] } = {}) {
    await store.updateUserCreditData(USER, data => ({
      ...data,
      cards: (patch.cards ?? [card]) as typeof data.cards,
      plans: [],
      cycles: (patch.cycles ?? []) as typeof data.cycles,
      spendItems: (patch.spendItems ?? [spendItem]) as typeof data.spendItems
    }));
    jest.mocked(store.updateUserCreditData).mockClear();
  }

  /** raw stored cycles — Mongo reads the document directly so a `null` key written by mistake is visible */
  async function rawCycles(): Promise<Array<Record<string, unknown>>> {
    if (db) {
      const doc = await db.collection('credit_cards').findOne({ userId: USER });
      return (doc?.cycles ?? []) as Array<Record<string, unknown>>;
    }
    return (await store.getUserCreditData(USER)).cycles as Array<Record<string, unknown>>;
  }

  async function call(method: 'GET' | 'PATCH' | 'DELETE', body: Record<string, unknown> = {}, query: Record<string, string> = {}) {
    const sid = session.createSessionId();
    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method, body, query,
      cookies: { [session.SESSION_COOKIE_NAME]: session.signSession(USER, sid) },
      headers: { 'x-csrf-token': session.signCsrfToken(sid) }
    });
    await handler(req, res);
    return { status: res._getStatusCode(), body: JSON.parse(res._getData() || '{}') };
  }

  const patch = (body: Record<string, unknown>) => call('PATCH', { cardId: CARD_ID, month: open.month, ...body });
  const monthRow = (body: { cycles: Array<Record<string, unknown>> }) => body.cycles.find(cycle => cycle.month === open.month);

  it.each([
    ['A = m', 1000],
    ['m < A < T', 5000]
  ])('AC-PP-12 partial valid (%s) → 200, exact stored keys, response shows PP-2 figures', async (_label, amount) => {
    await seed();
    const result = await patch({ paymentAction: 'partial', paymentAmount: amount, paymentDate: open.today });
    expect(result.status).toBe(200);
    const [stored] = await rawCycles();
    expect(stored).toEqual({
      id: expect.stringMatching(/^rc_[0-9a-f]{12}$/),
      cardId: CARD_ID,
      month: open.month,
      cashbackAmount: 0,
      paymentAction: 'partial',
      paidAt: expect.any(String),
      paidSource: 'credit_card',
      paymentAmount: amount,
      paymentDate: open.today,
      interestMethod: 'daily',
      createdAt: expect.any(String),
      updatedAt: expect.any(String)
    });
    const expected = expectedPartial(amount, open.today);
    // hand cross-check of the shared function: 10,000·d(purchase→P) + (T − A)·d(P→S_{M+1})
    const hand = Math.round(((10000 * daysBetweenDateKeys(purchaseDate, open.today)
      + (10000 - amount) * daysBetweenDateKeys(open.today, open.nextStatementDate)) * 0.16 / 365) * 100) / 100;
    expect(expected.interest).toBe(hand);
    expect(monthRow(result.body)).toMatchObject({
      paymentAction: 'partial',
      paidAmount: amount,
      amountDue: amount,
      interest: expected.interest,
      closingBalance: expected.closingBalance,
      dailyInterest: { remaining: 10000 - amount, interest: expected.interest }
    });
  });

  describe('AC-PP-13 rejections write nothing (raw store identical incl. updatedAt, no store write — H-1)', () => {
    const bounds = { minPaymentDue: 1000, totalDue: 10000, dateMin: addDaysToDateKey(open.statementDate, 1), dateMax: open.today };
    it.each([
      ['A = T', { paymentAction: 'partial', paymentAmount: 10000, paymentDate: open.today }, 'payment_amount_not_below_total', 'paymentAmount'],
      ['A < m', { paymentAction: 'partial', paymentAmount: 999.99, paymentDate: open.today }, 'payment_amount_below_minimum', 'paymentAmount'],
      ['A <= 0', { paymentAction: 'partial', paymentAmount: 0, paymentDate: open.today }, 'payment_amount_invalid', 'paymentAmount'],
      ["A 'abc'", { paymentAction: 'partial', paymentAmount: 'abc', paymentDate: open.today }, 'payment_amount_invalid', 'paymentAmount'],
      ['missing A', { paymentAction: 'partial', paymentDate: open.today }, 'payment_amount_invalid', 'paymentAmount'],
      ['P = S_M', { paymentAction: 'minimum', paymentDate: open.statementDate }, 'payment_date_out_of_range', 'paymentDate'],
      ['P = S_{M+1} + 1', { paymentAction: 'minimum', paymentDate: addDaysToDateKey(open.nextStatementDate, 1) }, 'payment_date_out_of_range', 'paymentDate'],
      ['P = tomorrow', { paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.tomorrow }, 'payment_date_in_future', 'paymentDate'],
      ["P '2027-02-30'", { paymentAction: 'partial', paymentAmount: 5000, paymentDate: '2027-02-30' }, 'payment_date_invalid', 'paymentDate'],
      ['missing P (minimum)', { paymentAction: 'minimum' }, 'payment_date_invalid', 'paymentDate'],
      ['missing P (partial)', { paymentAction: 'partial', paymentAmount: 5000 }, 'payment_date_invalid', 'paymentDate']
    ])('%s', async (_label, body, code, field) => {
      await seed({ cycles: [{ id: 'rc_00000000000a', cardId: CARD_ID, month: open.month, paymentAction: null, cashbackAmount: 0 }] });
      const before = await store.getUserCreditData(USER);
      const result = await patch(body);
      expect(result.status).toBe(400);
      expect(result.body).toEqual({ error: code, message: expect.any(String), field, ...bounds });
      expect(await store.getUserCreditData(USER)).toEqual(before);
      expect(store.updateUserCreditData).not.toHaveBeenCalled();
    });

    it('m >= T → partial_unavailable', async () => {
      await seed({ cards: [{ ...card, minPaymentPercent: 100 }] });
      const before = await store.getUserCreditData(USER);
      const result = await patch({ paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today });
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ error: 'partial_unavailable', minPaymentDue: 10000, totalDue: 10000 });
      expect(result.body).not.toHaveProperty('field');
      expect(await store.getUserCreditData(USER)).toEqual(before);
      expect(store.updateUserCreditData).not.toHaveBeenCalled();
    });

    it('T <= 0 → nothing_due (no row for the month)', async () => {
      await seed({ spendItems: [] });
      const result = await patch({ paymentAction: 'minimum', paymentDate: open.today });
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ error: 'nothing_due', totalDue: 0 });
      expect(await rawCycles()).toEqual([]);
      expect(store.updateUserCreditData).not.toHaveBeenCalled();
    });
  });

  describe('AC-PP-14 undo first', () => {
    const storedFor = (action: string, extra: Record<string, unknown> = {}) => ({
      id: 'rc_00000000000b', cardId: CARD_ID, month: open.month, paymentAction: action, cashbackAmount: 0,
      paidAt: '2026-01-01T00:00:00.000Z', paidSource: 'credit_card', interestMethod: 'daily', ...extra
    });
    const partialStored = storedFor('partial', { paymentAmount: 5000, paymentDate: open.today });
    const minimumStored = storedFor('minimum', { paymentAmount: 1000, paymentDate: open.today });

    it.each([
      ['full → minimum', storedFor('full'), { paymentAction: 'minimum', paymentDate: open.today }],
      ['minimum → full', minimumStored, { paymentAction: 'full' }],
      ['full → partial', storedFor('full'), { paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today }],
      ['partial → minimum', partialStored, { paymentAction: 'minimum', paymentDate: open.today }],
      ['partial → partial (other A)', partialStored, { paymentAction: 'partial', paymentAmount: 6000, paymentDate: open.today }],
      ['partial (other P)', partialStored, { paymentAction: 'partial', paymentAmount: 5000, paymentDate: addDaysToDateKey(open.statementDate, 1) }],
      ['legacy monthly minimum → full', { id: 'rc_00000000000c', cardId: CARD_ID, month: open.month, paymentAction: 'minimum' }, { paymentAction: 'full' }]
    ])('%s → 409 undo_required, store unchanged', async (_label, stored, body) => {
      await seed({ cycles: [stored] });
      const before = await rawCycles();
      const result = await patch(body);
      expect(result.status).toBe(409);
      expect(result.body).toEqual({ error: 'undo_required', message: expect.any(String) });
      expect(await rawCycles()).toEqual(before);
      expect(store.updateUserCreditData).not.toHaveBeenCalled();
    });

    it('identical partial repeated → 200, no write (no updatedAt bump)', async () => {
      await seed({ cycles: [partialStored] });
      const before = await store.getUserCreditData(USER);
      const result = await patch({ paymentAction: 'partial', paymentAmount: '5,000.00', paymentDate: open.today });
      expect(result.status).toBe(200);
      expect(monthRow(result.body)).toMatchObject({ paymentAction: 'partial', paidAmount: 5000 });
      expect(await store.getUserCreditData(USER)).toEqual(before);
      expect(store.updateUserCreditData).not.toHaveBeenCalled();
    });

    it('identical minimum compares only the date (stored A kept even if m changed — R4 item 9)', async () => {
      await seed({ cycles: [{ ...minimumStored, paymentAmount: 900 }] });
      const result = await patch({ paymentAction: 'minimum', paymentDate: open.today });
      expect(result.status).toBe(200);
      expect(store.updateUserCreditData).not.toHaveBeenCalled();
      expect((await rawCycles())[0].paymentAmount).toBe(900);
    });
  });

  it('AC-PP-15 undo deletes the three keys (absent, not null); cashback-only keeps them; DELETE removes the cycle', async () => {
    await seed();
    expect((await patch({ paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today })).status).toBe(200);
    expect((await patch({ cashbackAmount: 100 })).status).toBe(200);
    let [stored] = await rawCycles();
    expect(stored).toMatchObject({ paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today, interestMethod: 'daily', cashbackAmount: 100 });

    expect((await patch({ paymentAction: null })).status).toBe(200);
    [stored] = await rawCycles();
    expect(stored).toMatchObject({ paymentAction: null, paidAt: null, paidSource: null, cashbackAmount: 100 });
    expect('paymentAmount' in stored).toBe(false);
    expect('paymentDate' in stored).toBe(false);
    expect('interestMethod' in stored).toBe(false);

    expect((await call('DELETE', { cardId: CARD_ID, month: open.month })).status).toBe(200);
    expect(await rawCycles()).toEqual([]);
  });

  it('AC-PP-16 client money fields are ignored; minimum stores the server m', async () => {
    await seed();
    const result = await patch({
      paymentAction: 'minimum', paymentAmount: 1, paymentDate: open.today,
      interest: 0, closingBalance: 0, paidAmount: 10000, amountDue: 0, totalDue: 1
    });
    expect(result.status).toBe(200);
    const [stored] = await rawCycles();
    expect(stored.paymentAmount).toBe(1000);
    ['interest', 'closingBalance', 'paidAmount', 'amountDue', 'totalDue'].forEach(key => expect(stored).not.toHaveProperty(key));
    const expected = expectedPartial(1000, open.today);
    expect(monthRow(result.body)).toMatchObject({ paidAmount: 1000, interest: expected.interest, closingBalance: expected.closingBalance });
  });

  it('AC-PP-17 basis=1 adds paymentBasis to month M only; GET without it is unchanged', async () => {
    await seed({ cycles: [{ id: 'rc_00000000000d', cardId: CARD_ID, month: addMonthKey(open.month, -1), newSpend: 500, paymentAction: null }] });
    const query = { cardId: CARD_ID, month: open.month };
    const plain = await call('GET', {}, query);
    const withBasis = await call('GET', {}, { ...query, basis: '1' });
    expect(plain.status).toBe(200);
    expect(plain.body.cycles.some((cycle: Record<string, unknown>) => 'paymentBasis' in cycle)).toBe(false);
    const stripped = {
      ...withBasis.body,
      cycles: withBasis.body.cycles.map(({ paymentBasis: _basis, ...rest }: Record<string, unknown>) => rest)
    };
    expect(stripped).toEqual(plain.body);
    const row = monthRow(withBasis.body) as Record<string, unknown>;
    expect(row.paymentBasis).toEqual({
      annualRate: 16,
      statementDate: open.statementDate,
      nextStatementDate: open.nextStatementDate,
      today: open.today,
      dateMin: addDaysToDateKey(open.statementDate, 1),
      dateMax: open.today,
      carriedBalance: 500,
      cashbackAmount: 0,
      newSpend: 10000,
      totalDue: 10500,
      minPaymentDue: 1050,
      purchases: [{ amount: 10000, purchaseDate }]
    });
  });

  describe('OQ-PP-10 cashback in the same request', () => {
    it('validates A against T after the new cashback; failure writes neither part', async () => {
      await seed();
      const before = await store.getUserCreditData(USER);
      const result = await patch({ cashbackAmount: 6000, paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today });
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ error: 'payment_amount_not_below_total', totalDue: 4000, minPaymentDue: 400 });
      expect(await store.getUserCreditData(USER)).toEqual(before);
      expect(store.updateUserCreditData).not.toHaveBeenCalled();
    });

    it('a valid combined request stores both, with figures on the post-cashback total', async () => {
      await seed();
      const result = await patch({ cashbackAmount: 1000, paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today });
      expect(result.status).toBe(200);
      const [stored] = await rawCycles();
      expect(stored).toMatchObject({ cashbackAmount: 1000, paymentAction: 'partial', paymentAmount: 5000 });
      const expected = expectedPartial(5000, open.today, 9000);
      expect(monthRow(result.body)).toMatchObject({ totalDue: 9000, interest: expected.interest, closingBalance: expected.closingBalance });
    });

    it('cashback still applies when the action part is an identical repeat', async () => {
      await seed({ cycles: [{
        id: 'rc_00000000000e', cardId: CARD_ID, month: open.month, paymentAction: 'partial', cashbackAmount: 0,
        paymentAmount: 5000, paymentDate: open.today, interestMethod: 'daily', paidAt: 'x', paidSource: 'credit_card'
      }] });
      const result = await patch({ cashbackAmount: 200, paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today });
      expect(result.status).toBe(200);
      expect(store.updateUserCreditData).toHaveBeenCalledTimes(1);
      const [stored] = await rawCycles();
      expect(stored).toMatchObject({ cashbackAmount: 200, paymentAction: 'partial', paymentAmount: 5000, paidAt: 'x' });
    });
  });

  it('loan cards keep the existing 409', async () => {
    await seed({ cards: [{ ...card, cardType: 'personal_loan', creditLimit: 0 }] });
    const result = await patch({ paymentAction: 'partial', paymentAmount: 5000, paymentDate: open.today });
    expect(result.status).toBe(409);
    expect(store.updateUserCreditData).not.toHaveBeenCalled();
  });
});

function addMonthKey(month: string, offset: number): string {
  const [year, mon] = month.split('-').map(Number);
  const total = year * 12 + (mon - 1) + offset;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}
