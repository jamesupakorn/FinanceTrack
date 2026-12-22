/** @jest-environment node */
// TD-H11 (spec-td-h11.md, spec-local labels LU-AC-*): concurrency of the one-doc-per-user credit_cards store.
//
// Every mutating credit-card route runs inside withAudit's session.withTransaction (Mongo mode), so two
// overlapping read-modify-write cycles on an EXISTING doc already conflict (WriteConflict, transient) instead of
// losing an update. What this suite proves:
// - LU-AC-1/2: the four routes that used to swallow the transient error into a 500 (index, plans, revolving,
//   spend-items) now let it reach withTransaction, so the conflict loser re-runs and both effects land.
// - LU-AC-3: a first-write race for a user with no doc yet. Without the unique index both transactions insert
//   and the user ends up with two docs (baseline, residual risk until the index exists). With
//   uniq_credit_cards_userId in place there is exactly one doc and the loser retried, whether its write hit a
//   WriteConflict or a duplicate key relabelled as transient by the store (LU-2). Final state is asserted, not
//   which error appeared.
// - LU-AC-4: a transient error on every attempt ends in withAudit's 500 once the driver's retry window is over,
//   with nothing committed.
// - LU-AC-5: JSON mode (serialised by updateUserData) is unchanged.
//
// Harness: the forced-overlap probe of rate-revisions-e28-concurrency.test.ts. Each request runs in its own
// AsyncLocalStorage context ('A' | 'B'); a pass-through wrapper around the REAL updateUserCreditData counts calls
// per tag. The holder's FIRST call is parked after its write has landed in its still-open transaction; the other
// request is only started once the holder is parked. When the other request's call rejects with a transient error
// the holder is released, and the rejected attempt waits for the holder's whole request to finish before
// rethrowing, so its retry deterministically sees the committed doc (exactly 2 calls for the loser). One store
// call per handler attempt, so a count of 2 means the loser's transaction really re-ran.
//
// Index scope: only the "with uniq_credit_cards_userId" block of this file creates the index (from the shared
// constants, copying the `as const` options like monthly_expense_upsert_race_mongo.test.ts). Every other
// credit-card suite stays index-free, and each test file gets its own memory server.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createMocks } from 'node-mocks-http';
import type { NextApiHandler } from 'next';
import type { Collection, Db } from 'mongodb';
import { MongoMemoryServer } from '../../helpers/mongoReplSet';
import {
  CREDIT_CARDS_COLLECTION,
  CREDIT_CARDS_UNIQUE_INDEX_KEY,
  CREDIT_CARDS_UNIQUE_INDEX_NAME,
  CREDIT_CARDS_UNIQUE_INDEX_OPTIONS
} from '../../../src/shared/utils/backend/creditCardIndex';
import { TRANSIENT_TRANSACTION_ERROR_LABEL } from '../../../src/shared/utils/backend/mongoTransactionErrors';
import { buildRevolvingRowKey } from '../../../src/shared/utils/creditCardUtils';

type Tag = 'A' | 'B';
type Row = Record<string, any>;
type Method = 'POST' | 'PATCH';
type StoreModule = typeof import('../../../src/shared/utils/backend/creditCardStore');
type ErrorsModule = typeof import('../../../src/shared/utils/backend/mongoTransactionErrors');
type Response = { status: number; body: any };
type HandlerName = 'cards' | 'plans' | 'revolving' | 'spendItems' | 'monthlyExpense';

const TEST_SECRET = 'test-secret-do-not-use-in-prod';
const USER = 'td-h11-store-user';
const STORE_PATH = '../../../src/shared/utils/backend/creditCardStore';
const ERRORS_PATH = '../../../src/shared/utils/backend/mongoTransactionErrors';
const JSON_FILENAME = 'credit_cards.json';
const AUDIT_JOURNAL = 'audit_journal.json';

const SAFETY_TIMEOUT_MS = 5000;
const RACE_TEST_TIMEOUT_MS = 30000;
// Pre-created so implicit collection creation inside concurrent transactions can't add its own conflict.
const COLLECTIONS = [CREDIT_CARDS_COLLECTION, 'audit_logs', 'users', 'monthly_expense'];

const CARD_ID = 'cc_0000000000a1';
const SPEND_MONTH = '2026-10';
const seededCard = (): Row => ({
  id: CARD_ID,
  name: 'บัตร A',
  annualRate: 18,
  minPaymentPercent: 10,
  statementDay: 15,
  dueDay: 20,
  creditLimit: 50000
});
const seededDoc = (): Row => ({ cards: [seededCard()], plans: [], cycles: [], spendItems: [], updatedAt: '2026-01-01T00:00:00.000Z' });

// --- per-request probe -----------------------------------------------------------------------------

const als = new AsyncLocalStorage<Tag>();
const asRequest = <T>(tag: Tag, fn: () => Promise<T>): Promise<T> => als.run(tag, fn);

const probe: {
  callsByTag: Record<Tag, number>;
  transientRejectionsByTag: Record<Tag, number>;
  firstErrorByTag: Record<Tag, { code: unknown; transient: boolean } | null>;
  contextLeak: boolean;
  holdTag: Tag | null;
  /** the holder's whole request (resolves after its commit); a transient-rejected attempt of the other tag waits for it */
  winner: Promise<unknown> | null;
  safetyTimeoutFired: { parked: boolean; release: boolean; winner: boolean };
  markParked: () => void;
  parked: Promise<void>;
  releaseHold: () => void;
  released: Promise<void>;
} = {
  callsByTag: { A: 0, B: 0 },
  transientRejectionsByTag: { A: 0, B: 0 },
  firstErrorByTag: { A: null, B: null },
  contextLeak: false,
  holdTag: null,
  winner: null,
  safetyTimeoutFired: { parked: false, release: false, winner: false },
  markParked: () => {},
  parked: Promise.resolve(),
  releaseHold: () => {},
  released: Promise.resolve()
};

function resetProbe() {
  probe.callsByTag = { A: 0, B: 0 };
  probe.transientRejectionsByTag = { A: 0, B: 0 };
  probe.firstErrorByTag = { A: null, B: null };
  probe.contextLeak = false;
  probe.holdTag = null;
  probe.winner = null;
  probe.safetyTimeoutFired = { parked: false, release: false, winner: false };
  probe.parked = new Promise<void>(resolve => { probe.markParked = resolve; });
  probe.released = new Promise<void>(resolve => { probe.releaseHold = resolve; });
}

/** Races `gate` against a timer; on timeout the named flag is set (asserted false in every race case). */
async function withSafetyTimeout(gate: Promise<unknown>, which: 'parked' | 'release' | 'winner', failLoudly: boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const safety = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => {
      probe.safetyTimeoutFired[which] = true;
      if (failLoudly) reject(new Error(`safety timeout: '${which}' never happened`));
      else resolve();
    }, SAFETY_TIMEOUT_MS);
  });
  try {
    await Promise.race([gate.then(() => undefined, () => undefined), safety]);
  } finally {
    clearTimeout(timer);
  }
}

function countingUpdateUserCreditData(actual: StoreModule, errors: ErrorsModule): StoreModule['updateUserCreditData'] {
  return async (...args) => {
    const tag = als.getStore();
    if (tag === undefined) {
      probe.contextLeak = true;
      throw new Error('updateUserCreditData called outside a tagged request context');
    }
    probe.callsByTag[tag] += 1;
    const holdThisCall = tag === probe.holdTag && probe.callsByTag[tag] === 1;
    const isOtherRequest = probe.holdTag !== null && tag !== probe.holdTag;
    let result: Awaited<ReturnType<StoreModule['updateUserCreditData']>>;
    try {
      result = await actual.updateUserCreditData(...args);
    } catch (error) {
      const transient = errors.isTransientTransactionError(error);
      if (probe.firstErrorByTag[tag] === null) {
        probe.firstErrorByTag[tag] = { code: (error as { code?: unknown } | null)?.code, transient };
      }
      if (transient) {
        probe.transientRejectionsByTag[tag] += 1;
        if (isOtherRequest) {
          // The other request has definitively hit the race: let the holder commit, and only retry after it did.
          probe.releaseHold();
          if (probe.winner) await withSafetyTimeout(probe.winner, 'winner', false);
        }
      }
      throw error;
    }
    // No-index baseline: the other request never conflicts, so its successful write is the release signal.
    if (isOtherRequest) probe.releaseHold();
    if (holdThisCall) {
      probe.markParked();
      await withSafetyTimeout(probe.released, 'release', false);
    }
    return result;
  };
}

function expectNoProbeFailures() {
  expect(probe.contextLeak).toBe(false);
  expect(probe.safetyTimeoutFired).toEqual({ parked: false, release: false, winner: false });
}

// --- shared request plumbing ---------------------------------------------------------------------

const state: {
  handlers?: Record<HandlerName, NextApiHandler>;
  sessionCookie?: any;
  db?: Db;
  mongod?: MongoMemoryServer;
  CollectionClass?: typeof Collection;
  mongodb?: typeof import('mongodb');
  dir: string;
} = { dir: '' };

function loadRegistry() {
  jest.resetModules();
  jest.doMock(STORE_PATH, () => {
    const actual: StoreModule = jest.requireActual(STORE_PATH);
    const errors: ErrorsModule = jest.requireActual(ERRORS_PATH);
    return { ...actual, updateUserCreditData: countingUpdateUserCreditData(actual, errors) };
  });
  state.handlers = {
    cards: require('../../../pages/api/credit-cards/index').default,
    plans: require('../../../pages/api/credit-cards/plans').default,
    revolving: require('../../../pages/api/credit-cards/revolving').default,
    spendItems: require('../../../pages/api/credit-cards/spend-items').default,
    monthlyExpense: require('../../../pages/api/monthly_expense').default
  };
  state.sessionCookie = require('../../../src/shared/utils/backend/sessionCookie');
}

async function call(handler: HandlerName, method: Method, body: Row): Promise<Response> {
  const { signSession, createSessionId, signCsrfToken, SESSION_COOKIE_NAME } = state.sessionCookie;
  const sid = createSessionId();
  const { req, res } = createMocks({
    method,
    body,
    cookies: { [SESSION_COOKIE_NAME]: signSession(USER, sid) },
    headers: { 'x-csrf-token': signCsrfToken(sid) }
  } as any);
  await state.handlers![handler](req as any, res as any);
  const raw = res._getData();
  return { status: res._getStatusCode(), body: raw ? JSON.parse(raw) : null };
}

type RouteCase = {
  label: string;
  source: string;
  okStatus: number;
  send: () => Promise<Response>;
  expectEffect: (doc: Row) => void;
};

const ROUTES: Record<'spendItemPost' | 'revolvingPatch' | 'cardPost' | 'planPost', RouteCase> = {
  spendItemPost: {
    label: 'POST /api/credit-cards/spend-items',
    source: 'credit_card_spend_item',
    okStatus: 201,
    send: () => call('spendItems', 'POST', { item: { cardId: CARD_ID, purchaseDate: '2026-10-10', name: 'อาหาร', amount: 1000 } }),
    expectEffect: doc => {
      expect(doc.spendItems).toEqual([expect.objectContaining({ cardId: CARD_ID, name: 'อาหาร', amount: 1000 })]);
    }
  },
  revolvingPatch: {
    label: 'PATCH /api/credit-cards/revolving',
    source: 'credit_card_revolving',
    okStatus: 200,
    send: () => call('revolving', 'PATCH', { cardId: CARD_ID, month: SPEND_MONTH, paymentAction: 'full' }),
    expectEffect: doc => {
      expect(doc.cycles).toEqual([expect.objectContaining({ cardId: CARD_ID, month: SPEND_MONTH, paymentAction: 'full' })]);
    }
  },
  cardPost: {
    label: 'POST /api/credit-cards',
    source: 'credit_cards',
    okStatus: 200,
    send: () => call('cards', 'POST', { card: { name: 'บัตรใหม่' } }),
    expectEffect: doc => {
      expect(doc.cards.map((c: Row) => c.name)).toEqual(expect.arrayContaining(['บัตรใหม่']));
    }
  },
  planPost: {
    label: 'POST /api/credit-cards/plans',
    source: 'credit_card_plans',
    okStatus: 200,
    send: () => call('plans', 'POST', {
      plan: {
        cardId: CARD_ID,
        itemName: 'ผ่อนทีวี',
        totalPrice: 1200,
        months: 3,
        startMonth: '2026-01',
        interestMode: 'manual',
        purchaseDate: '2026-01-01'
      }
    }),
    expectEffect: doc => {
      expect(doc.plans).toEqual([expect.objectContaining({ cardId: CARD_ID, itemName: 'ผ่อนทีวี' })]);
    }
  }
};

const newUserCardPost = (name: string) => () => call('cards', 'POST', { card: { name } });

// --- Mongo mode -------------------------------------------------------------------------------------

describe('TD-H11 credit_cards store concurrency — mongo mode', () => {
  beforeAll(async () => {
    state.mongod = await MongoMemoryServer.create();
    process.env.MONGODB_URI = state.mongod.getUri();
    process.env.DATA_MODE = 'mongo';
    process.env.SESSION_SECRET = TEST_SECRET;
    delete process.env.AUDIT_DATA_DIR;

    loadRegistry();
    state.db = await require('../../../lib/mongodb').getDbPromise();
    // The driver copy loaded by this fresh registry — the one the routes' collections and sessions use.
    state.mongodb = require('mongodb');
    state.CollectionClass = state.mongodb!.Collection;
    const existing = new Set((await state.db!.listCollections().toArray()).map(c => c.name));
    for (const name of COLLECTIONS) {
      if (!existing.has(name)) await state.db!.createCollection(name);
    }
  }, 60000);

  afterAll(async () => {
    jest.dontMock(STORE_PATH);
    if (state.db?.client) await state.db.client.close();
    if (state.mongod) await state.mongod.stop();
  });

  beforeEach(async () => {
    resetProbe();
    // deleteMany keeps the index (when the block below has created it)
    for (const name of COLLECTIONS) await state.db!.collection(name).deleteMany({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const userDocs = () => state.db!.collection(CREDIT_CARDS_COLLECTION).find({ userId: USER }).toArray();
  const auditSources = async () => (await state.db!.collection('audit_logs').find({}).toArray())
    .map(e => String(e.source)).sort();
  const seedExistingDoc = () => state.db!.collection(CREDIT_CARDS_COLLECTION).insertOne({ userId: USER, ...seededDoc() });

  /** Holder A goes first and parks after its write; B starts only once A is parked. */
  async function race(first: () => Promise<Response>, second: () => Promise<Response>): Promise<[Response, Response]> {
    probe.holdTag = 'A';
    const firstP = asRequest('A', first);
    probe.winner = firstP;
    await withSafetyTimeout(probe.parked, 'parked', true);
    const secondP = asRequest('B', second);
    return Promise.all([firstP, secondP]);
  }

  describe('without uniq_credit_cards_userId (state before the index is created)', () => {
    it('the index does not exist in this block', async () => {
      const names = (await state.db!.collection(CREDIT_CARDS_COLLECTION).listIndexes().toArray()).map(i => i.name);
      expect(names).not.toContain(CREDIT_CARDS_UNIQUE_INDEX_NAME);
    });

    it('LU-AC-3 baseline: overlapping first writes for a new user leave TWO docs (the residual risk LU-1 closes)', async () => {
      const [first, second] = await race(newUserCardPost('บัตร 1'), newUserCardPost('บัตร 2'));

      expectNoProbeFailures();
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      // Nothing conflicts without the index: neither request retried, and each inserted its own doc.
      expect(probe.callsByTag).toEqual({ A: 1, B: 1 });
      const docs = await userDocs();
      expect(docs).toHaveLength(2);
      expect(docs.map(d => d.cards.map((c: Row) => c.name)).sort()).toEqual([['บัตร 1'], ['บัตร 2']]);
    }, RACE_TEST_TIMEOUT_MS);

    it('LU-AC-4: a transient error on every attempt ends in 500 once the retry window is over, nothing committed', async () => {
      await seedExistingDoc();
      const before = await userDocs();

      // The driver's withTransaction retries a transient error until 120 s have passed, measured with
      // process.hrtime() (mongodb/lib/utils.js `now`). Jump that clock past the window on the third forced
      // failure instead of waiting two minutes; every earlier failure must have been retried.
      const realHrtime = process.hrtime;
      let offsetSeconds = 0;
      const hrtimeSpy = jest.spyOn(process, 'hrtime').mockImplementation(((previous?: [number, number]) => {
        if (previous) return realHrtime(previous);
        const [seconds, nanos] = realHrtime();
        return [seconds + offsetSeconds, nanos];
      }) as typeof process.hrtime);
      (hrtimeSpy as unknown as { bigint: typeof realHrtime.bigint }).bigint = realHrtime.bigint;

      const { MongoServerError } = state.mongodb!;
      let forcedAttempts = 0;
      jest.spyOn(state.CollectionClass!.prototype, 'updateOne').mockImplementation(async function (this: Collection) {
        if (this.collectionName !== CREDIT_CARDS_COLLECTION) throw new Error('unexpected updateOne outside credit_cards');
        forcedAttempts += 1;
        if (forcedAttempts >= 3) offsetSeconds = 121;
        const error = new MongoServerError({ message: 'forced WriteConflict (LU-AC-4)', code: 112, codeName: 'WriteConflict' });
        error.addErrorLabel(TRANSIENT_TRANSACTION_ERROR_LABEL);
        throw error;
      } as any);

      const result = await asRequest('A', ROUTES.spendItemPost.send);

      expect(result).toEqual({ status: 500, body: { error: 'Internal server error' } });
      expect(forcedAttempts).toBe(3);
      expect(probe.callsByTag.A).toBe(3);
      expect(await userDocs()).toEqual(before);
      expect(await auditSources()).toEqual([]);
    }, RACE_TEST_TIMEOUT_MS);
  });

  describe('with uniq_credit_cards_userId', () => {
    beforeAll(async () => {
      await state.db!.collection(CREDIT_CARDS_COLLECTION).createIndex(
        { ...CREDIT_CARDS_UNIQUE_INDEX_KEY },
        {
          ...CREDIT_CARDS_UNIQUE_INDEX_OPTIONS,
          partialFilterExpression: { ...CREDIT_CARDS_UNIQUE_INDEX_OPTIONS.partialFilterExpression }
        }
      );
    });

    it('the index under test exists with the shared definition; findOne({userId}) can use it (informational explain)', async () => {
      const indexes = await state.db!.collection(CREDIT_CARDS_COLLECTION).listIndexes().toArray();
      expect(indexes.find(i => i.name === CREDIT_CARDS_UNIQUE_INDEX_NAME)).toMatchObject({
        key: CREDIT_CARDS_UNIQUE_INDEX_KEY,
        unique: true,
        partialFilterExpression: CREDIT_CARDS_UNIQUE_INDEX_OPTIONS.partialFilterExpression
      });

      await seedExistingDoc();
      const explained = await state.db!.collection(CREDIT_CARDS_COLLECTION).find({ userId: USER }).limit(1).explain();
      const winningPlan = JSON.stringify((explained as Row).queryPlanner?.winningPlan ?? {});
      // Read-performance note only (DATA_MODEL-td-h11 §2): uniqueness does not depend on the planner. On the
      // mongodb-memory-server binary used here the planner picks COLLSCAN (it does not prove that an equality
      // on a string implies the partial filter's $type). Recorded, not "fixed": widening the filter to
      // $exists:true would admit null userIds into the unique index.
      expect(winningPlan).toMatch(/IXSCAN|COLLSCAN/);
    });

    describe.each<[string, string, RouteCase, RouteCase]>([
      ['LU-AC-1', ROUTES.spendItemPost.label, ROUTES.spendItemPost, ROUTES.revolvingPatch],
      ['LU-AC-1', ROUTES.revolvingPatch.label, ROUTES.revolvingPatch, ROUTES.spendItemPost],
      ['LU-AC-2', ROUTES.cardPost.label, ROUTES.cardPost, ROUTES.planPost],
      ['LU-AC-2', ROUTES.planPost.label, ROUTES.planPost, ROUTES.cardPost]
    ])('%s existing doc: %s holds first', (_id, _winnerLabel, winner, loser) => {
      it(`${loser.label} conflicts, retries once and both effects are stored (never 500)`, async () => {
        await seedExistingDoc();

        const [winnerRes, loserRes] = await race(winner.send, loser.send);

        expectNoProbeFailures();
        expect(winnerRes.status).toBe(winner.okStatus);
        expect(loserRes.status).toBe(loser.okStatus);
        expect(probe.callsByTag).toEqual({ A: 1, B: 2 });
        expect(probe.transientRejectionsByTag).toEqual({ A: 0, B: 1 });

        const docs = await userDocs();
        expect(docs).toHaveLength(1);
        winner.expectEffect(docs[0]);
        loser.expectEffect(docs[0]);
        expect(docs[0].cards.map((c: Row) => c.id)).toContain(CARD_ID);
        expect(await auditSources()).toEqual([winner.source, loser.source].sort());
      }, RACE_TEST_TIMEOUT_MS);
    });

    it('LU-AC-3: first-write race, loser writes while the winner\'s insert is uncommitted → one doc, both cards, loser retried', async () => {
      const [first, second] = await race(newUserCardPost('บัตร 1'), newUserCardPost('บัตร 2'));

      expectNoProbeFailures();
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(probe.callsByTag).toEqual({ A: 1, B: 2 });
      const docs = await userDocs();
      expect(docs).toHaveLength(1);
      expect(docs[0].cards.map((c: Row) => c.name).sort()).toEqual(['บัตร 1', 'บัตร 2']);
      expect(docs[0]).not.toHaveProperty('month'); // BR-CC-002
    }, RACE_TEST_TIMEOUT_MS);

    it('LU-AC-3: first-write race, loser read before and writes after the winner committed → one doc, both cards, loser retried', async () => {
      // Gate B's upsert (after its findOne has fixed its snapshot) until A's whole request has committed. B's
      // write then collides with a key committed after its snapshot. On the mongodb-memory-server binary used
      // here that surfaces as WriteConflict (observed 2026-12-21), not E11000; the duplicate-key path is covered
      // with a real server E11000 in the next case. Whichever it is, only the final state is asserted.
      const realUpdateOne = state.CollectionClass!.prototype.updateOne;
      let gated = false;
      jest.spyOn(state.CollectionClass!.prototype, 'updateOne').mockImplementation(async function (this: Collection, ...args: unknown[]) {
        if (!gated && als.getStore() === 'B' && this.collectionName === CREDIT_CARDS_COLLECTION) {
          gated = true;
          probe.releaseHold();
          await withSafetyTimeout(probe.winner!, 'winner', false);
        }
        return (realUpdateOne as (...a: unknown[]) => unknown).apply(this, args);
      } as any);

      const [first, second] = await race(newUserCardPost('บัตร 1'), newUserCardPost('บัตร 2'));

      expectNoProbeFailures();
      expect(gated).toBe(true);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(probe.callsByTag).toEqual({ A: 1, B: 2 });
      // Whichever error the server raised, the loser saw it as transient (a duplicate key only after LU-2).
      expect(probe.firstErrorByTag.B).toEqual(expect.objectContaining({ transient: true }));
      const docs = await userDocs();
      expect(docs).toHaveLength(1);
      expect(docs[0].cards.map((c: Row) => c.name).sort()).toEqual(['บัตร 1', 'บัตร 2']);
    }, RACE_TEST_TIMEOUT_MS);

    // F-1 (review-td-h11): applyCreditCardPaid in monthly_expense.ts swallows credit-card sync errors, except
    // transient ones, which it rethrows explicitly so withAudit's withTransaction re-runs the handler.
    it('F-1: a ccr_ paid POST that hits a WriteConflict in the credit-card sync is retried (not swallowed), both effects stored', async () => {
      const cycleMonth = '2026-10';
      const key = buildRevolvingRowKey(CARD_ID);
      await state.db!.collection(CREDIT_CARDS_COLLECTION).insertOne({
        userId: USER,
        ...seededDoc(),
        cycles: [{ cardId: CARD_ID, month: cycleMonth, newSpend: 200, paymentAction: null }]
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      const [first, second] = await race(
        ROUTES.spendItemPost.send,
        () => call('monthlyExpense', 'POST', {
          month: cycleMonth,
          expense_data: { [key]: { paid: true }, ข้าว: { name: 'ข้าว', actual: 100, account: 'ttb', paid: false } }
        })
      );

      expectNoProbeFailures();
      expect(first.status).toBe(ROUTES.spendItemPost.okStatus);
      expect(second).toEqual({ status: 200, body: { success: true } });
      // B's first sync call hit the holder's uncommitted write; the handler re-ran (2 store calls).
      expect(probe.callsByTag).toEqual({ A: 1, B: 2 });
      expect(probe.transientRejectionsByTag).toEqual({ A: 0, B: 1 });
      expect(probe.firstErrorByTag.B).toEqual(expect.objectContaining({ transient: true }));
      // Explicit rethrow: the swallow path (and its misleading log) must not run for a transient error.
      expect(consoleError.mock.calls.filter(args => String(args[0]).includes('failed to write paid state'))).toEqual([]);

      const docs = await userDocs();
      expect(docs).toHaveLength(1);
      ROUTES.spendItemPost.expectEffect(docs[0]);
      expect(docs[0].cycles).toEqual([expect.objectContaining({ cardId: CARD_ID, month: cycleMonth, paymentAction: 'full', paidSource: 'expense_table' })]);
      const expenseDoc = await state.db!.collection('monthly_expense').findOne({ userId: USER, month: cycleMonth });
      expect(expenseDoc!.ข้าว).toEqual({ name: 'ข้าว', actual: 100, account: 'ttb', paid: false });
      expect(expenseDoc![key]).toBeUndefined();
      // one entry per source+resource: the aborted attempt left none behind
      const audit = (await state.db!.collection('audit_logs').find({}).toArray()).map(e => `${e.source}/${e.resource}`).sort();
      expect(audit).toEqual(['credit_card_spend_item/credit_cards', 'monthly_expense/credit_cards', 'monthly_expense/monthly_expense']);
    }, RACE_TEST_TIMEOUT_MS);

    it('LU-AC-3 / LU-2: a real server E11000 on uniq_credit_cards_userId is relabelled by its errmsg and the upsert retries', async () => {
      // A genuine duplicate-key error from this server for this index (outside any transaction).
      const collection = state.db!.collection(CREDIT_CARDS_COLLECTION);
      await collection.insertOne({ userId: 'dup-probe', ...seededDoc() });
      let realDuplicate: unknown;
      try {
        await collection.insertOne({ userId: 'dup-probe', ...seededDoc() });
      } catch (error) {
        realDuplicate = error;
      }
      await collection.deleteMany({});
      const duplicate = realDuplicate as { code?: unknown; errmsg?: unknown; keyPattern?: unknown; hasErrorLabel: (l: string) => boolean };
      expect(duplicate.code).toBe(11000);
      expect(String(duplicate.errmsg)).toContain(CREDIT_CARDS_UNIQUE_INDEX_NAME);
      // keyPattern is {userId:1}: the exact {userId,month} branch can't fire, only the errmsg branch can.
      expect(duplicate.keyPattern).toEqual({ userId: 1 });
      expect(duplicate.hasErrorLabel(TRANSIENT_TRANSACTION_ERROR_LABEL)).toBe(false);

      // Inject it as the first credit_cards upsert of a new user's card POST; the real write runs on the retry.
      const realUpdateOne = state.CollectionClass!.prototype.updateOne;
      let injected = false;
      jest.spyOn(state.CollectionClass!.prototype, 'updateOne').mockImplementation(async function (this: Collection, ...args: unknown[]) {
        if (!injected && this.collectionName === CREDIT_CARDS_COLLECTION) {
          injected = true;
          throw realDuplicate;
        }
        return (realUpdateOne as (...a: unknown[]) => unknown).apply(this, args);
      } as any);

      const result = await asRequest('A', newUserCardPost('บัตร 1'));

      expect(result.status).toBe(200);
      expect(injected).toBe(true);
      expect(duplicate.hasErrorLabel(TRANSIENT_TRANSACTION_ERROR_LABEL)).toBe(true);
      expect(probe.callsByTag.A).toBe(2);
      expect(probe.transientRejectionsByTag.A).toBe(1);
      const docs = await userDocs();
      expect(docs).toHaveLength(1);
      expect(docs[0].cards.map((c: Row) => c.name)).toEqual(['บัตร 1']);
      expect(await auditSources()).toEqual(['credit_cards']);
    }, RACE_TEST_TIMEOUT_MS);
  });
});

// --- JSON mode --------------------------------------------------------------------------------------

describe('TD-H11 credit_cards store — json mode unchanged (LU-AC-5)', () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = TEST_SECRET;
    process.env.DATA_MODE = 'json';
    delete process.env.MONGODB_URI;
    state.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-h11-store-json-'));
    process.env.AUDIT_DATA_DIR = state.dir;
    loadRegistry();
  });

  afterAll(() => {
    jest.dontMock(STORE_PATH);
    delete process.env.AUDIT_DATA_DIR;
    fs.rmSync(state.dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetProbe();
    fs.readdirSync(state.dir).forEach(name => fs.rmSync(path.join(state.dir, name), { recursive: true, force: true }));
    fs.writeFileSync(path.join(state.dir, JSON_FILENAME), JSON.stringify({ [USER]: seededDoc() }));
  });

  it('sequential spend-item POST then revolving PATCH: both succeed, one store call each, both effects in the user bucket', async () => {
    const spend = await asRequest('A', ROUTES.spendItemPost.send);
    const revolving = await asRequest('B', ROUTES.revolvingPatch.send);

    expect(spend.status).toBe(ROUTES.spendItemPost.okStatus);
    expect(revolving.status).toBe(ROUTES.revolvingPatch.okStatus);
    expect(probe.callsByTag).toEqual({ A: 1, B: 1 });
    expect(probe.contextLeak).toBe(false);

    const stored = JSON.parse(fs.readFileSync(path.join(state.dir, JSON_FILENAME), 'utf8'));
    expect(Object.keys(stored)).toEqual([USER]);
    ROUTES.spendItemPost.expectEffect(stored[USER]);
    ROUTES.revolvingPatch.expectEffect(stored[USER]);
    expect(stored[USER]).not.toHaveProperty('month');
    expect(typeof stored[USER].updatedAt).toBe('string');

    const journal = JSON.parse(fs.readFileSync(path.join(state.dir, AUDIT_JOURNAL), 'utf8'));
    expect((journal.events ?? []).map((e: Row) => String(e.source)).sort())
      .toEqual(expect.arrayContaining([ROUTES.spendItemPost.source, ROUTES.revolvingPatch.source]));
  });
});
