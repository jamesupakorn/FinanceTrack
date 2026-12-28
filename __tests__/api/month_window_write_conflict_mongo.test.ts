/** @jest-environment node */
// Month-window WriteConflict: a TransientTransactionError raised inside an audited mutation must make
// session.withTransaction retry the whole handler, even when the route's own catch turned it into a response.
// Harness conventions follow monthly_expense_upsert_race_mongo.test.ts: in-process replica set, module-fresh
// require(), collections pre-created so implicit creation inside concurrent transactions adds no conflict.
import { createMocks } from 'node-mocks-http';
import type { ClientSession, Db } from 'mongodb';
import type { NextApiHandler, NextApiRequest, NextApiResponse } from 'next';
import { MongoMemoryServer } from '../helpers/mongoReplSet';

type Doc = Record<string, any>;
type ErrorsModule = typeof import('../../src/shared/utils/backend/mongoTransactionErrors');

const USER = 'month-window-conflict-user';
const LOCK_SAFETY_TIMEOUT_MS = 5000;
const TEST_TIMEOUT_MS = 30000;
const WINDOW_COLLECTIONS = ['monthly_expense', 'monthly_income', 'salary', 'investment'];
const COLLECTIONS = [
  ...WINDOW_COLLECTIONS,
  'savings', 'savingsLoans', 'savingsWithdrawals', 'savingsGoals', 'savingsLedgerGuards',
  'credit_cards', 'audit_logs', 'users'
];
// 2024-01 .. 2025-03: exactly the 15 months the window holds. NEW_MONTH evicts OLDEST_MONTH.
const SEEDED_MONTHS = Array.from({ length: 15 }, (_, i) => (
  `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`
));
const OLDEST_MONTH = '2024-01';
const NEW_MONTH = '2025-04';
const EXPECTED_MONTHS = [...SEEDED_MONTHS.slice(1), NEW_MONTH];

const SEED_BODY: Record<string, Doc> = {
  monthly_expense: { rent: { name: 'rent', actual: 100, account: 'A', paid: false, dueDay: 'EOM' } },
  monthly_income: { bonus: 100 },
  salary: { income: { salary: 100 }, deduct: {} },
  investment: { investments: [{ name: 'fund', amount: 100 }] }
};

let mongod: MongoMemoryServer;
let db: Db;
let driver: typeof import('mongodb');
let errors: ErrorsModule;
let withAudit: typeof import('../../lib/auditedMutation').withAudit;
let getMongoCollection: typeof import('../../lib/dataSource').getMongoCollection;
let sessionCookie: typeof import('../../src/shared/utils/backend/sessionCookie');
let routes: Record<'expense' | 'income' | 'salary' | 'investment', NextApiHandler>;
let consoleError: jest.SpyInstance;
let openLocks: Array<() => Promise<void>> = [];

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.DATA_MODE = 'mongo';
  process.env.SESSION_SECRET = 'test-secret';
  jest.resetModules();
  routes = {
    expense: require('../../pages/api/monthly_expense').default,
    income: require('../../pages/api/monthly_income').default,
    salary: require('../../pages/api/salary').default,
    investment: require('../../pages/api/investment').default
  };
  withAudit = require('../../lib/auditedMutation').withAudit;
  getMongoCollection = require('../../lib/dataSource').getMongoCollection;
  errors = require('../../src/shared/utils/backend/mongoTransactionErrors');
  sessionCookie = require('../../src/shared/utils/backend/sessionCookie');
  // The driver copy the routes use: withTransaction only retries errors that are instanceof ITS MongoError.
  driver = require('mongodb');
  db = await require('../../lib/mongodb').getDbPromise();
  const existing = new Set((await db.listCollections().toArray()).map(c => c.name));
  for (const name of COLLECTIONS) {
    if (!existing.has(name)) await db.createCollection(name);
  }
}, 60000);

afterAll(async () => {
  if (db?.client) await db.client.close();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  for (const name of COLLECTIONS) await db.collection(name).deleteMany({});
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const release of openLocks) await release();
  openLocks = [];
});

async function post(handler: NextApiHandler, body: unknown) {
  const { signSession, createSessionId, signCsrfToken, SESSION_COOKIE_NAME } = sessionCookie;
  const sid = createSessionId();
  const { req, res } = createMocks({
    method: 'POST',
    body: body as any,
    cookies: { [SESSION_COOKIE_NAME]: signSession(USER, sid) },
    headers: { 'x-csrf-token': signCsrfToken(sid) }
  } as any);
  await handler(req as any, res as any);
  const raw = res._getData();
  return { status: res._getStatusCode(), json: raw ? JSON.parse(raw) : null };
}

/**
 * Hold a write lock in a second transaction. Released once: by the probe on the first transient rejection,
 * by the safety timeout, or by afterEach, so a failing assertion can never hang the suite.
 */
async function holdLock(write: (session: ClientSession) => Promise<unknown>) {
  const session = db.client.startSession();
  session.startTransaction();
  let released: Promise<void> | null = null;
  const release = () => {
    released ??= (async () => {
      clearTimeout(timer);
      await session.abortTransaction();
      await session.endSession();
    })();
    return released;
  };
  const timer = setTimeout(() => { void release(); }, LOCK_SAFETY_TIMEOUT_MS);
  openLocks.push(release);
  await write(session);
  return release;
}

/** Pass-through spy: counts transient rejections of a Collection method and releases the lock on the first. */
function probeWrites(method: 'deleteMany' | 'updateOne', release: () => Promise<void>) {
  const probe = { transientRejections: 0 };
  const original = driver.Collection.prototype[method] as (...args: any[]) => Promise<any>;
  jest.spyOn(driver.Collection.prototype, method as any).mockImplementation(async function (this: any, ...args: any[]) {
    try {
      return await original.apply(this, args);
    } catch (error) {
      if (errors.isTransientTransactionError(error)) {
        probe.transientRejections += 1;
        await release();
      }
      throw error;
    }
  } as any);
  return probe;
}

const transientError = () => new driver.MongoServerError({
  message: 'injected write conflict',
  code: 112,
  errorLabels: [errors.TRANSIENT_TRANSACTION_ERROR_LABEL]
});

const seedMonths = (name: string) => db.collection(name).insertMany(
  SEEDED_MONTHS.map(month => ({ userId: USER, month, ...SEED_BODY[name] }))
);
const monthsOf = async (name: string) => (
  (await db.collection(name).find({ userId: USER }).toArray()).map(doc => doc.month).sort()
);
const auditEvents = () => db.collection('audit_logs').find({ subjectUserId: USER }).toArray();

describe('T1: salary POST whose month prune hits a WriteConflict', () => {
  it('retries and answers 201 with one prune and one create event', async () => {
    await seedMonths('salary');
    const release = await holdLock(session => (
      db.collection('salary').deleteOne({ userId: USER, month: OLDEST_MONTH }, { session })
    ));
    const probe = probeWrites('deleteMany', release);

    const result = await post(routes.salary, { month: NEW_MONTH, income: { salary: 100 }, deduct: {} });

    expect(probe.transientRejections).toBeGreaterThanOrEqual(1);
    expect(result).toEqual({ status: 201, json: { success: true } });
    expect(await monthsOf('salary')).toEqual(EXPECTED_MONTHS);
    const events = await auditEvents();
    expect(events.map(e => [e.action, e.resourceKey]).sort()).toEqual([
      ['created', NEW_MONTH],
      ['retention_pruned', OLDEST_MONTH]
    ]);
    // F3: an attempt that is retried is not reported as a salary failure.
    expect(consoleError).not.toHaveBeenCalled();
  }, TEST_TIMEOUT_MS);
});

describe('withAudit retry when the handler swallows the error', () => {
  const MONTH = '2025-01';
  const seedOne = () => db.collection('salary').insertOne({ userId: USER, month: MONTH, saves: 0 });
  const savedDoc = () => db.collection('salary').findOne({ userId: USER, month: MONTH });
  const increment = async () => (
    (await getMongoCollection('salary')).updateOne({ userId: USER, month: MONTH }, { $inc: { saves: 1 } })
  );

  /** Runs `work`; any error goes to `onError`, so nothing but the audit layer can trigger a retry. */
  function swallowingHandler(work: () => Promise<unknown>, onError: (res: NextApiResponse) => unknown) {
    const calls = { count: 0 };
    const handler = withAudit(async (_req: NextApiRequest, res: NextApiResponse) => {
      calls.count += 1;
      try {
        await work();
      } catch {
        return onError(res);
      }
      return res.status(201).json({ success: true });
    }, { source: 'salary' }) as NextApiHandler;
    return { handler, calls };
  }

  async function expectSavedOnce() {
    expect((await savedDoc())?.saves).toBe(1);
    const events = await auditEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'updated', resourceKey: MONTH });
  }

  it.each([500, 400, 200])('T2: write conflict answered with %i is retried', async swallowedStatus => {
    await seedOne();
    const release = await holdLock(session => (
      db.collection('salary').updateOne({ userId: USER, month: MONTH }, { $set: { note: 'lock' } }, { session })
    ));
    const probe = probeWrites('updateOne', release);
    const { handler, calls } = swallowingHandler(
      increment,
      res => res.status(swallowedStatus).json({ error: 'swallowed' })
    );

    const result = await post(handler, {});

    expect(probe.transientRejections).toBeGreaterThanOrEqual(1);
    expect(result).toEqual({ status: 201, json: { success: true } });
    expect(calls.count).toBeGreaterThanOrEqual(2);
    await expectSavedOnce();
  }, TEST_TIMEOUT_MS);

  it('T2: a handler that replaces the conflict with its own error is retried', async () => {
    await seedOne();
    jest.spyOn(driver.Collection.prototype, 'updateOne').mockRejectedValueOnce(transientError());
    const { handler, calls } = swallowingHandler(increment, () => { throw new Error('replacement'); });

    expect(await post(handler, {})).toEqual({ status: 201, json: { success: true } });
    expect(calls.count).toBe(2);
    await expectSavedOnce();
  }, TEST_TIMEOUT_MS);

  it('T2: a transient find().sort().toArray() rejection is retried', async () => {
    await seedOne();
    let handlerCursor: unknown = null;
    let injected = 0;
    const originalToArray = driver.AbstractCursor.prototype.toArray;
    // The audit snapshot and diff call toArray too: fail only the handler's own cursor, once.
    jest.spyOn(driver.AbstractCursor.prototype, 'toArray').mockImplementation(async function (this: any) {
      if (this === handlerCursor && injected === 0) {
        injected += 1;
        throw transientError();
      }
      return originalToArray.call(this);
    });
    const { handler, calls } = swallowingHandler(async () => {
      const cursor = (await getMongoCollection('salary')).find({ userId: USER }).sort({ month: -1 });
      handlerCursor = cursor;
      expect(await cursor.toArray()).toHaveLength(1);
      await increment();
    }, res => res.status(500).json({ error: 'swallowed' }));

    const result = await post(handler, {});

    expect(injected).toBe(1);
    expect(result).toEqual({ status: 201, json: { success: true } });
    expect(calls.count).toBe(2);
    await expectSavedOnce();
  }, TEST_TIMEOUT_MS);

  it('T2: a transient findOne rejection is retried', async () => {
    await seedOne();
    jest.spyOn(driver.Collection.prototype, 'findOne').mockRejectedValueOnce(transientError());
    const { handler, calls } = swallowingHandler(async () => {
      await (await getMongoCollection('salary')).findOne({ userId: USER, month: MONTH });
      await increment();
    }, res => res.status(500).json({ error: 'swallowed' }));

    expect(await post(handler, {})).toEqual({ status: 201, json: { success: true } });
    expect(calls.count).toBe(2);
    await expectSavedOnce();
  }, TEST_TIMEOUT_MS);

  it('T3: a swallowed non-transient error runs once, keeps its 500 and commits nothing', async () => {
    await seedOne();
    jest.spyOn(driver.Collection.prototype, 'updateOne')
      .mockRejectedValueOnce(new driver.MongoServerError({ message: 'boom', code: 2 }));
    const { handler, calls } = swallowingHandler(async () => {
      await (await getMongoCollection('salary')).insertOne({ userId: USER, month: '2025-02' });
      await increment();
    }, res => res.status(500).json({ error: 'swallowed' }));

    expect(await post(handler, {})).toEqual({ status: 500, json: { error: 'swallowed' } });
    expect(calls.count).toBe(1);
    expect(await monthsOf('salary')).toEqual([MONTH]);
    expect((await savedDoc())?.saves).toBe(0);
    expect(await auditEvents()).toEqual([]);
  }, TEST_TIMEOUT_MS);
});

describe('T4: the four month saves of a MonthManager copy, sent together', () => {
  it('all succeed; every collection keeps 15 months and each pruned document has one audit event', async () => {
    for (const name of WINDOW_COLLECTIONS) await seedMonths(name);

    const results = await Promise.all([
      post(routes.expense, { month: NEW_MONTH, expense_data: SEED_BODY.monthly_expense }),
      post(routes.income, { month: NEW_MONTH, values: SEED_BODY.monthly_income }),
      post(routes.salary, { month: NEW_MONTH, ...SEED_BODY.salary }),
      post(routes.investment, { month: NEW_MONTH, ...SEED_BODY.investment })
    ]);

    expect(results.map(r => r.status)).toEqual([200, 201, 201, 200]);
    for (const name of WINDOW_COLLECTIONS) expect(await monthsOf(name)).toEqual(EXPECTED_MONTHS);
    const events = await auditEvents();
    const removals = events.filter(e => e.action !== 'created');
    expect(removals.map(e => [e.action, e.actorType, e.resourceKey])).toEqual(
      WINDOW_COLLECTIONS.map(() => ['retention_pruned', 'system', OLDEST_MONTH])
    );
    expect(new Set(removals.map(e => e.resource)).size).toBe(WINDOW_COLLECTIONS.length);
    expect(events.filter(e => e.action === 'created')).toHaveLength(WINDOW_COLLECTIONS.length);
  }, TEST_TIMEOUT_MS);
});
