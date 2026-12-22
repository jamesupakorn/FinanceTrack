/** @jest-environment node */
// Task B — persisted custom loan installment X (`monthlyPaymentOverride`, BR-CC-044 / ADR-038).
// API round trips through /api/credit-cards/plans and /api/credit-cards/loan-adjustments in JSON mode and
// Mongo mode: AC-B-1, AC-B-4/5/8/9/10/11, E-10, audit counts, GET-preview == POST parity, GET never writes.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createMocks } from 'node-mocks-http';
import type { RequestMethod } from 'node-mocks-http';
import type { NextApiHandler } from 'next';
import type { Db } from 'mongodb';
import { MongoMemoryServer } from '../../helpers/mongoReplSet';
import { buildSchedule, resolvePlanStatus, round2 } from '../../../src/shared/utils/creditCardUtils';
import {
  applyLoanMonthlyPaymentOverride,
  getLoanPayoffAmount,
  recordLoanPayment,
  relevelLoanTail,
  type LoanMathResult
} from '../../../src/shared/utils/loanPaymentMath';
import {
  clearLoanPaymentOverride,
  correctLoanPaymentWithOverride,
  editFutureLoanInstallmentWithOverride,
  setLoanPaymentOverride,
  withReconciledLoanTail
} from '../../../src/shared/utils/loanPaymentOverride';

type Mode = 'json' | 'mongo';
type Row = Record<string, any>;
type CreditDoc = { cards: Row[]; plans: Row[]; cycles: Row[]; spendItems: Row[] };

const TEST_SECRET = 'test-secret-do-not-use-in-prod';
const USER_A = 'lop-user-a';
const JSON_FILENAME = 'credit_cards.json';
const AUDIT_JOURNAL = 'audit_journal.json';
const LOAN_ID = 'cc_10a010a010a0';
const PLAN_ID = 'ip_0000000000aa';
const X = 9000;

const LOAN = {
  id: LOAN_ID, name: 'บ้านหลังแรก', creditLimit: 0, annualRate: 16, minPaymentPercent: 10,
  statementDay: 'EOM', dueDay: 5, color: '#5d5bff', bankName: '', last4: '', cardType: 'home_loan'
};

const INPUT = {
  cardId: LOAN_ID,
  itemName: 'บ้านหลังแรก',
  totalPrice: 120000,
  months: 12,
  startMonth: '2027-01',
  purchaseDate: '2026-12-01',
  interestMode: 'calculated',
  annualRate: 6,
  calcMethod: 'effective'
};

/** A stored loan plan document whose schedule was built with X (as POST /plans stores it). */
function storedPlan({ x = X, field = true, paid = 0 }: { x?: number; field?: boolean; paid?: number } = {}): Row {
  const level = buildSchedule(INPUT);
  const applied = applyLoanMonthlyPaymentOverride({ ...INPUT, schedule: level.schedule }, x);
  if (!applied.ok) throw new Error(applied.reason);
  let plan: Row = {
    id: PLAN_ID,
    ...INPUT,
    manualFeePerMonth: 0,
    monthlyPayment: applied.value.monthlyPayment,
    totalInterest: applied.value.totalInterest,
    totalPayable: applied.value.totalPayable,
    schedule: applied.value.schedule,
    loanPaymentEvents: [],
    status: 'ongoing',
    cancelledAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...(field ? { monthlyPaymentOverride: x } : {})
  };
  for (let no = 1; no <= paid; no += 1) {
    const result = recordLoanPayment(plan, no, plan.schedule[no - 1].payment, `lpe_${no}`, '2027-01-05T00:00:00.000Z');
    if (!result.ok) throw new Error(result.reason);
    plan = { ...plan, schedule: result.value.schedule, loanPaymentEvents: result.value.loanPaymentEvents };
  }
  return plan;
}

// --- derived-key strip helpers (AC-DK-n) -----------------------------------------------------------

const DERIVED_KEYS = ['payoffAmount', 'changedPayment'];
const STALE_DERIVED = { payoffAmount: 123.45, changedPayment: 678.9 };

/** `row` without `keys`; the remaining keys keep their insertion order. */
function omit(row: Row, keys: readonly string[]): Row {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
}

/** A stored loan plan without X: level schedule and totals, rows 1..paid paid at their scheduled amount. */
function levelPlan(paid = 0): Row {
  const level = buildSchedule(INPUT);
  let plan: Row = {
    ...omit(storedPlan({ field: false }), ['monthlyPaymentOverride']),
    monthlyPayment: level.monthlyPayment,
    totalInterest: level.totalInterest,
    totalPayable: level.totalPayable,
    schedule: level.schedule
  };
  for (let no = 1; no <= paid; no += 1) {
    const result = recordLoanPayment(plan, no, plan.schedule[no - 1].payment, `lpe_${no}`, '2027-01-05T00:00:00.000Z');
    if (!result.ok) throw new Error(result.reason);
    plan = { ...plan, schedule: result.value.schedule, loanPaymentEvents: result.value.loanPaymentEvents };
  }
  return plan;
}

/**
 * Golden expectation: the plan the route stored before this change (`{ ...existing, ...result.value, status,
 * updatedAt }`, plus the inferred X) minus the derived keys — the same keys, values and key order otherwise.
 */
function expectedOldSpreadMinusDerived(seed: Row, value: Row, status: string, now: string, inferred?: number): Row {
  return omit(
    { ...seed, ...value, status, updatedAt: now, ...(inferred !== undefined ? { monthlyPaymentOverride: inferred } : {}) },
    DERIVED_KEYS
  );
}

/** Golden expectation for override_set / override_clear: the override branch's explicit key set minus the derived keys. */
function expectedOverrideMinusDerived(seed: Row, value: Row, status: string, now: string, x?: number): Row {
  return {
    ...omit(seed, ['monthlyPaymentOverride', ...DERIVED_KEYS]),
    schedule: value.schedule,
    monthlyPayment: value.monthlyPayment,
    totalInterest: value.totalInterest,
    totalPayable: value.totalPayable,
    status,
    updatedAt: now,
    ...(x !== undefined ? { monthlyPaymentOverride: x } : {})
  };
}

/**
 * Recomputes the success value the route got, with the exported helper it uses, on the working plan
 * `withReconciledLoanTail(seed, override)`. Event ids and `recordedAt` come from the stored plan.
 */
function routeValue(seed: Row, body: Row, override: number | null, stored: Row): Row {
  const working = withReconciledLoanTail(seed, override);
  const seedIds = new Set(((seed.loanPaymentEvents ?? []) as Row[]).map(event => event.id));
  const added = ((stored.loanPaymentEvents ?? []) as Row[]).filter(event => !seedIds.has(event.id));
  const now = stored.updatedAt as string;
  let result: LoanMathResult;
  if (body.action === 'payment') {
    const event = added.find(item => item.kind === 'payment');
    if (!event) throw new Error('no new payment event stored');
    result = recordLoanPayment(working, body.installmentNo, body.amount, event.id, now);
  } else if (body.action === 'correction') {
    const correction = added.find(item => item.kind === 'correction');
    if (!correction) throw new Error('no new correction event stored');
    const legacy = added.find(item => item.kind === 'payment' && item.legacyBaseline === true);
    result = correctLoanPaymentWithOverride(
      working, body.installmentNo, body.delta, correction.id, now, legacy?.id ?? 'lpe_unused', override
    );
  } else if (body.action === 'future_edit') {
    result = editFutureLoanInstallmentWithOverride(working, body.installmentNo, body.payment, override);
  } else if (body.action === 'override_set') {
    result = setLoanPaymentOverride(working, body.payment);
  } else {
    result = clearLoanPaymentOverride(working);
  }
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

describe.each<Mode>(['json', 'mongo'])('persisted monthlyPaymentOverride — %s mode', (mode) => {
  let plansHandler: NextApiHandler;
  let adjustHandler: NextApiHandler;
  let sessionCookie: typeof import('../../../src/shared/utils/backend/sessionCookie');
  let dir = '';
  let mongod: MongoMemoryServer | null = null;
  let db: Db | null = null;

  beforeAll(async () => {
    process.env.SESSION_SECRET = TEST_SECRET;
    if (mode === 'json') {
      process.env.DATA_MODE = 'json';
      delete process.env.MONGODB_URI;
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lop-json-'));
      process.env.AUDIT_DATA_DIR = dir;
    } else {
      mongod = await MongoMemoryServer.create();
      process.env.MONGODB_URI = mongod.getUri();
      process.env.DATA_MODE = 'mongo';
      delete process.env.AUDIT_DATA_DIR;
    }
    jest.resetModules();
    plansHandler = require('../../../pages/api/credit-cards/plans').default;
    adjustHandler = require('../../../pages/api/credit-cards/loan-adjustments').default;
    sessionCookie = require('../../../src/shared/utils/backend/sessionCookie');
    if (mode === 'mongo') db = await require('../../../lib/mongodb').getDbPromise();
  }, 60000);

  afterAll(async () => {
    if (mode === 'json') {
      delete process.env.AUDIT_DATA_DIR;
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (db?.client) await db.client.close();
    if (mongod) await mongod.stop();
  });

  beforeEach(async () => {
    if (mode === 'json') {
      fs.readdirSync(dir).forEach(name => fs.rmSync(path.join(dir, name), { recursive: true, force: true }));
    } else if (db) {
      await db.collection('credit_cards').deleteMany({});
      await db.collection('audit_logs').deleteMany({});
    }
  });

  async function seed({ cards = [LOAN], plans = [] }: Partial<CreditDoc> = {}) {
    const doc = { cards, plans, cycles: [], spendItems: [], updatedAt: '2026-01-01T00:00:00.000Z' };
    if (mode === 'json') {
      fs.writeFileSync(path.join(dir, JSON_FILENAME), JSON.stringify({ [USER_A]: doc }));
    } else {
      await db!.collection('credit_cards').updateOne({ userId: USER_A }, { $set: { userId: USER_A, ...doc } }, { upsert: true });
    }
  }

  async function readDoc(): Promise<CreditDoc> {
    if (mode === 'json') {
      const file = path.join(dir, JSON_FILENAME);
      if (!fs.existsSync(file)) return { cards: [], plans: [], cycles: [], spendItems: [] };
      return { cards: [], plans: [], cycles: [], spendItems: [], ...(JSON.parse(fs.readFileSync(file, 'utf8'))[USER_A] ?? {}) };
    }
    const doc = await db!.collection('credit_cards').findOne({ userId: USER_A });
    return { cards: [], plans: [], cycles: [], spendItems: [], ...(doc ?? {}) } as unknown as CreditDoc;
  }

  const readPlan = async () => (await readDoc()).plans[0];

  async function auditEvents(): Promise<Row[]> {
    if (mode === 'json') {
      const file = path.join(dir, AUDIT_JOURNAL);
      return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')).events ?? []) : [];
    }
    return (await db!.collection('audit_logs').find({}).toArray()) as unknown as Row[];
  }

  async function clearAudit() {
    if (mode === 'json') {
      const file = path.join(dir, AUDIT_JOURNAL);
      if (fs.existsSync(file)) fs.rmSync(file);
    } else {
      await db!.collection('audit_logs').deleteMany({});
    }
  }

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

  const adjust = (body: Row) => call(adjustHandler, 'POST', { body });
  const preview = (query: Row) => call(adjustHandler, 'GET', { query });

  async function expectRejectedUnchanged(body: Row, status: number, error: string) {
    const before = await readDoc();
    await clearAudit();
    const res = await adjust(body);
    expect(res.status).toBe(status);
    expect(res.body.error).toBe(error);
    expect(await readDoc()).toEqual(before);
    expect(await auditEvents()).toEqual([]);
  }

  // --- AC-B-1: plans POST / PUT -------------------------------------------------------------------

  it('AC-B-1: POST stores round2(X); POST without the key stores none; one-row plans store none (E-15)', async () => {
    await seed();
    expect((await call(plansHandler, 'POST', { body: { plan: INPUT, monthlyPaymentOverride: '9,000.004' } })).status).toBe(200);
    expect((await readPlan()).monthlyPaymentOverride).toBe(9000);

    await seed();
    expect((await call(plansHandler, 'POST', { body: { plan: INPUT } })).status).toBe(200);
    expect(await readPlan()).not.toHaveProperty('monthlyPaymentOverride');

    await seed();
    expect((await call(plansHandler, 'POST', { body: { plan: { ...INPUT, months: 1 }, monthlyPaymentOverride: 'abc' } })).status).toBe(200);
    expect(await readPlan()).not.toHaveProperty('monthlyPaymentOverride');
  });

  it('AC-B-1 / E-10: PUT with X replaces it, name-only PUT keeps it, financial PUT without the key removes it; patch/plan values ignored', async () => {
    await seed();
    const created = await call(plansHandler, 'POST', { body: { plan: { ...INPUT, monthlyPaymentOverride: 1 }, monthlyPaymentOverride: X } });
    expect(created.status).toBe(200);
    const planId = created.body.plan.id;
    expect((await readPlan()).monthlyPaymentOverride).toBe(X);

    expect((await call(plansHandler, 'PUT', { body: { planId, patch: { ...INPUT, monthlyPaymentOverride: 1 }, monthlyPaymentOverride: 9500 } })).status).toBe(200);
    expect((await readPlan()).monthlyPaymentOverride).toBe(9500);

    expect((await call(plansHandler, 'PUT', { body: { planId, patch: { itemName: 'ชื่อใหม่', monthlyPaymentOverride: 1 } } })).status).toBe(200);
    expect((await readPlan()).monthlyPaymentOverride).toBe(9500);

    expect((await call(plansHandler, 'PUT', { body: { planId, patch: { ...INPUT, monthlyPaymentOverride: 1 } } })).status).toBe(200);
    expect(await readPlan()).not.toHaveProperty('monthlyPaymentOverride');
  });

  // --- AC-B-4: future edit ------------------------------------------------------------------------

  it('AC-B-4: future_edit row j = Y, rows after j == X, field unchanged; GET preview == POST stored schedule; body X ignored (E-10)', async () => {
    await seed({ plans: [storedPlan({ x: 11000, paid: 2 })] });
    const shown = await preview({ planId: PLAN_ID, installmentNo: '4', payment: '10500' });
    expect(shown.status).toBe(200);

    await clearAudit();
    const res = await adjust({ action: 'future_edit', planId: PLAN_ID, installmentNo: 4, payment: 10500, monthlyPaymentOverride: 1 });
    expect(res.status).toBe(200);
    const stored = await readPlan();
    const rows = stored.schedule as Row[];
    expect(rows[3].payment).toBe(10500);
    rows.slice(4, -1).forEach(row => expect(row.payment).toBe(11000));
    expect(rows[rows.length - 1].payment).toBeLessThanOrEqual(11000);
    expect(stored.monthlyPaymentOverride).toBe(11000);
    expect(rows).toEqual(shown.body.preview.schedule);
    expect(round2(rows.reduce((sum, row) => sum + row.principal, 0))).toBe(120000);
    expect(await auditEvents()).toHaveLength(1);
  });

  // --- S-3 / AC-S3-9: correction that reopens a COMPLETED full-term loan ----------------------------

  it.each([['no X', false], ['stored X', true]] as const)(
    'AC-S3-9 (%s): correction on a completed full-term loan stores N+1 rows, status ongoing, months unchanged',
    async (_label, withX) => {
      let plan: Row = withX ? storedPlan() : { ...storedPlan({ field: false }), schedule: buildSchedule(INPUT).schedule };
      for (let no = 1; no <= 12; no += 1) {
        const result = recordLoanPayment(plan, no, plan.schedule[no - 1].payment, `lpe_${no}`, '2027-01-05T00:00:00.000Z');
        if (!result.ok) throw new Error(result.reason);
        plan = { ...plan, schedule: result.value.schedule, loanPaymentEvents: result.value.loanPaymentEvents };
      }
      plan = { ...plan, status: 'completed' };
      expect(plan.schedule).toHaveLength(12);
      await seed({ plans: [plan] });
      await clearAudit();

      const res = await adjust({ action: 'correction', planId: PLAN_ID, installmentNo: 12, delta: -500 });
      expect(res.status).toBe(200);
      const stored = await readPlan();
      const rows = stored.schedule as Row[];
      expect(rows).toHaveLength(13);
      expect(rows.slice(0, 11)).toEqual(plan.schedule.slice(0, 11));
      expect(rows[11]).toMatchObject({ no: 12, paid: true, payment: round2(plan.schedule[11].payment - 500) });
      // 500 reopened + one month's interest at 6% / 12, on the month after the term
      expect(rows[12]).toEqual({
        no: 13, dueMonth: '2028-01', payment: 502.5, principal: 500, interest: 2.5, paid: false, paidAt: null, paidSource: null
      });
      expect(stored.status).toBe('ongoing');
      expect(stored.months).toBe(12);
      expect(stored).not.toHaveProperty('changedPayment');
      if (withX) expect(stored.monthlyPaymentOverride).toBe(X);
      else expect(stored).not.toHaveProperty('monthlyPaymentOverride');
      expect(res.body.plan).toMatchObject({
        status: 'ongoing',
        installmentsPaid: 12,
        installmentsRemaining: 1,
        nextUnpaid: { no: 13, dueMonth: '2028-01', payment: 502.5 }
      });
      expect(await auditEvents()).toHaveLength(1);
    }
  );

  // --- AC-B-5 / AC-B-8: correction and payment -----------------------------------------------------

  it('AC-B-5: correction with an unpaid tail re-applies X and writes no changedPayment', async () => {
    const plan = storedPlan({ paid: 3 });
    await seed({ plans: [plan] });
    const res = await adjust({ action: 'correction', planId: PLAN_ID, installmentNo: 3, delta: -200 });
    expect(res.status).toBe(200);
    const stored = await readPlan();
    const rows = stored.schedule as Row[];
    expect(rows.slice(0, 2)).toEqual(plan.schedule.slice(0, 2));
    rows.slice(3, -1).forEach(row => expect(row.payment).toBe(X));
    expect(stored).not.toHaveProperty('changedPayment');
    expect(stored.monthlyPaymentOverride).toBe(X);
  });

  it('AC-B-8: payment on an overridden plan stores the recordLoanPayment schedule and keeps the field', async () => {
    const plan = storedPlan();
    await seed({ plans: [plan] });
    const expected = recordLoanPayment(plan, 1, 12000, 'lpe_x', '2027-01-05T00:00:00.000Z');
    if (!expected.ok) throw new Error(expected.reason);
    const res = await adjust({ action: 'payment', planId: PLAN_ID, installmentNo: 1, amount: 12000 });
    expect(res.status).toBe(200);
    const stored = await readPlan();
    expect((stored.schedule as Row[]).map(({ paidAt: _a, ...row }) => row))
      .toEqual(expected.value.schedule.map(({ paidAt: _b, ...row }) => row));
    expect(stored.monthlyPaymentOverride).toBe(X);
  });

  // --- AC-B-9: override_set -----------------------------------------------------------------------

  it('AC-B-9: override_set after paid rows — paid rows identical, rows f..last-1 == new X, field == X, explicit key set, one audit', async () => {
    const plan = storedPlan({ paid: 2 });
    await seed({ plans: [plan] });
    const shown = await preview({ planId: PLAN_ID, overridePayment: '8,500' });
    expect(shown.status).toBe(200);
    await clearAudit();

    const res = await adjust({ action: 'override_set', planId: PLAN_ID, payment: '8,500' });
    expect(res.status).toBe(200);
    const stored = await readPlan();
    const rows = stored.schedule as Row[];
    expect(rows.slice(0, 2)).toEqual(plan.schedule.slice(0, 2));
    rows.slice(2, -1).forEach(row => expect(row.payment).toBe(8500));
    expect(stored.monthlyPaymentOverride).toBe(8500);
    expect(stored).not.toHaveProperty('payoffAmount');
    expect(stored).not.toHaveProperty('changedPayment');
    expect(stored.loanPaymentEvents).toEqual(plan.loanPaymentEvents);
    expect(stored.monthlyPayment).toBe(8500);
    expect(stored.totalPayable).toBe(round2(rows.reduce((sum, row) => sum + row.payment, 0)));
    expect(rows).toEqual(shown.body.preview.schedule);
    expect(res.body.plan.monthlyPaymentOverride).toBe(8500);
    expect(await auditEvents()).toHaveLength(1);
  });

  it('AC-B-9: override_set rejections — 400 amount_invalid/amount_exceeds_payoff, 409 closes_before_term / last row / completed / cancelled', async () => {
    const plan = storedPlan({ paid: 2 });
    await seed({ plans: [plan] });
    await expectRejectedUnchanged({ action: 'override_set', planId: PLAN_ID, payment: 'abc' }, 400, 'amount_invalid');
    await expectRejectedUnchanged({ action: 'override_set', planId: PLAN_ID, payment: 999999 }, 400, 'amount_exceeds_payoff');
    const releveled = relevelLoanTail(plan, 3, 12);
    if (!releveled.ok) throw new Error(releveled.reason);
    const payoffF = round2(releveled.value.schedule.slice(2).reduce((sum, row) => sum + row.principal, 0) + releveled.value.schedule[2].interest);
    await expectRejectedUnchanged({ action: 'override_set', planId: PLAN_ID, payment: payoffF }, 409, 'payment_closes_before_term');

    const lastOnly = storedPlan({ paid: 11 });
    await seed({ plans: [lastOnly] });
    await expectRejectedUnchanged({ action: 'override_set', planId: PLAN_ID, payment: 1000 }, 409, 'last_installment_must_payoff');

    const completed = { ...storedPlan({ paid: 12 }), status: 'completed' };
    await seed({ plans: [completed] });
    await expectRejectedUnchanged({ action: 'override_set', planId: PLAN_ID, payment: 1000 }, 409, 'no_unpaid_installment');

    await seed({ plans: [{ ...storedPlan(), status: 'cancelled_early' }] });
    await expectRejectedUnchanged({ action: 'override_set', planId: PLAN_ID, payment: 1000 }, 409, 'plan is cancelled');
    await expectRejectedUnchanged({ action: 'unknown', planId: PLAN_ID }, 400, 'action, planId and installmentNo are required');
  });

  // --- AC-B-10: override_clear --------------------------------------------------------------------

  it('AC-B-10: override_clear removes the key and stores relevelLoanTail over max(N, months); a shortened plan regains months rows', async () => {
    const plan = storedPlan({ x: 20000, paid: 2 });
    expect(plan.schedule.length).toBeLessThan(12);
    await seed({ plans: [plan] });
    const shown = await preview({ planId: PLAN_ID, overrideClear: '1' });
    expect(shown.status).toBe(200);
    await clearAudit();

    const res = await adjust({ action: 'override_clear', planId: PLAN_ID });
    expect(res.status).toBe(200);
    const stored = await readPlan();
    expect(stored).not.toHaveProperty('monthlyPaymentOverride');
    const expected = relevelLoanTail(plan, 3, 12);
    if (!expected.ok) throw new Error(expected.reason);
    expect(stored.schedule).toEqual(expected.value.schedule);
    expect(stored.schedule).toHaveLength(12);
    expect(stored.schedule).toEqual(shown.body.preview.schedule);
    expect(stored).not.toHaveProperty('payoffAmount');
    expect(stored).not.toHaveProperty('changedPayment');
    expect(stored.months).toBe(12);
    expect(await auditEvents()).toHaveLength(1);
  });

  it('AC-B-10: clear without X → 409 override not set (POST and GET preview), nothing written', async () => {
    const level = buildSchedule(INPUT);
    await seed({ plans: [{ ...storedPlan(), schedule: level.schedule, monthlyPaymentOverride: undefined }] });
    await expectRejectedUnchanged({ action: 'override_clear', planId: PLAN_ID }, 409, 'override not set');
    const before = await readDoc();
    const res = await preview({ planId: PLAN_ID, overrideClear: '1' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('override not set');
    expect(await readDoc()).toEqual(before);
  });

  // --- AC-B-11: legacy inference ------------------------------------------------------------------

  it('AC-B-11: a verified legacy plan is inferred by GET (never written) and materialised by its first payment', async () => {
    const legacy = storedPlan({ field: false });
    await seed({ plans: [legacy] });
    const before = await readDoc();

    // GET previews use the inferred X but never write
    const shown = await preview({ planId: PLAN_ID, installmentNo: '2', payment: '8000' });
    expect(shown.status).toBe(200);
    (shown.body.preview.schedule as Row[]).slice(2, -1).forEach(row => expect(row.payment).toBe(X));
    expect((await preview({ planId: PLAN_ID, overrideClear: '1' })).status).toBe(200);
    expect(await readDoc()).toEqual(before);
    expect(await auditEvents()).toEqual([]);

    const res = await adjust({ action: 'payment', planId: PLAN_ID, installmentNo: 1, amount: X });
    expect(res.status).toBe(200);
    expect((await readPlan()).monthlyPaymentOverride).toBe(X);
  });

  it('AC-B-11: a row-1 future-edited plan is not inferred — later edits re-level as today', async () => {
    const level = buildSchedule(INPUT);
    await seed({ plans: [{ ...storedPlan({ field: false }), schedule: level.schedule }] });
    const edited = await adjust({ action: 'future_edit', planId: PLAN_ID, installmentNo: 1, payment: 12000 });
    expect(edited.status).toBe(200);
    const afterEdit = await readPlan();
    expect(afterEdit).not.toHaveProperty('monthlyPaymentOverride');
    const res = await adjust({ action: 'payment', planId: PLAN_ID, installmentNo: 1, amount: 12000 });
    expect(res.status).toBe(200);
    expect(await readPlan()).not.toHaveProperty('monthlyPaymentOverride');
  });

  it('AC-B-11: override_clear on an inferred-only X omits the key and relevels', async () => {
    const legacy = storedPlan({ field: false });
    await seed({ plans: [legacy] });
    const res = await adjust({ action: 'override_clear', planId: PLAN_ID });
    expect(res.status).toBe(200);
    const stored = await readPlan();
    expect(stored).not.toHaveProperty('monthlyPaymentOverride');
    expect(stored.schedule).toEqual(buildSchedule(INPUT).schedule.map(row => ({ ...row })));
  });

  // --- AC-DK-n: derived payoffAmount / changedPayment are never persisted ------------------------------

  describe('derived keys are not persisted (AC-DK-1..10, 12, 13)', () => {
    type Golden = { override: number | null; inferred?: number };

    /**
     * POSTs `body` on a seeded plan and compares the stored plan with the golden expectation. Every key other
     * than the derived two is compared first (and key order in JSON mode), so a failure on the unmodified route
     * can only come from the presence of payoffAmount / changedPayment (the absence checks run last).
     */
    async function expectGoldenWrite(seedPlan: Row, body: Row, { override, inferred }: Golden) {
      await seed({ plans: [seedPlan] });
      await clearAudit();
      const res = await adjust({ planId: PLAN_ID, ...body });
      expect(res.status).toBe(200);
      const stored = await readPlan();
      const value = routeValue(seedPlan, body, override, stored);
      const now = stored.updatedAt as string;
      const status = resolvePlanStatus({ ...seedPlan, schedule: value.schedule });
      const expected = body.action === 'override_set' || body.action === 'override_clear'
        ? expectedOverrideMinusDerived(seedPlan, value, status, now,
          body.action === 'override_set' ? round2(Number(String(body.payment).replace(/,/g, ''))) : undefined)
        : expectedOldSpreadMinusDerived(seedPlan, value, status, now, inferred);

      expect(omit(stored, DERIVED_KEYS)).toEqual(expected);
      if (mode === 'json') expect(JSON.stringify(omit(stored, DERIVED_KEYS))).toBe(JSON.stringify(expected));
      expect(await auditEvents()).toHaveLength(1);

      expect(stored).not.toHaveProperty('payoffAmount');
      expect(stored).not.toHaveProperty('changedPayment');
      expect(res.body.plan).not.toHaveProperty('payoffAmount');
      expect(res.body.plan).not.toHaveProperty('changedPayment');
      expect(stored).toEqual(expected);
      if (mode === 'json') expect(JSON.stringify(stored)).toBe(JSON.stringify(expected));
    }

    it('AC-DK-1: payment, no X', async () => {
      const plan = levelPlan(2);
      await expectGoldenWrite(plan, { action: 'payment', installmentNo: 3, amount: round2(plan.schedule[2].payment + 1000) }, { override: null });
    });

    it('AC-DK-2: payment, stored X (field kept)', async () => {
      await expectGoldenWrite(storedPlan({ paid: 2 }), { action: 'payment', installmentNo: 3, amount: 12000 }, { override: X });
      expect((await readPlan()).monthlyPaymentOverride).toBe(X);
    });

    it('AC-DK-3: payment, inferred legacy X (materialised)', async () => {
      await expectGoldenWrite(storedPlan({ field: false }), { action: 'payment', installmentNo: 1, amount: X }, { override: X, inferred: X });
      expect((await readPlan()).monthlyPaymentOverride).toBe(X);
    });

    it('AC-DK-4: correction, no X', async () => {
      await expectGoldenWrite(levelPlan(3), { action: 'correction', installmentNo: 3, delta: -200 }, { override: null });
    });

    it('AC-DK-5: correction, stored X with an unpaid tail', async () => {
      await expectGoldenWrite(storedPlan({ paid: 3 }), { action: 'correction', installmentNo: 3, delta: -200 }, { override: X });
    });

    it('AC-DK-6: correction, stored X, completed full-term loan (AC-S3-9 seed)', async () => {
      const plan: Row = { ...storedPlan({ paid: 12 }), status: 'completed' };
      expect(plan.schedule).toHaveLength(12);
      await expectGoldenWrite(plan, { action: 'correction', installmentNo: 12, delta: -500 }, { override: X });
      expect((await readPlan()).status).toBe('ongoing');
    });

    it('AC-DK-7: future_edit, no X', async () => {
      await expectGoldenWrite(levelPlan(2), { action: 'future_edit', installmentNo: 4, payment: 10500 }, { override: null });
    });

    it('AC-DK-8: future_edit, stored X with a re-applied tail', async () => {
      await expectGoldenWrite(storedPlan({ x: 11000, paid: 2 }), { action: 'future_edit', installmentNo: 4, payment: 10500 }, { override: 11000 });
    });

    it('AC-DK-9: future_edit, stored X on the last unpaid row (payment = payoff)', async () => {
      const plan = storedPlan({ paid: 11 });
      expect(plan.schedule).toHaveLength(12);
      await expectGoldenWrite(plan, { action: 'future_edit', installmentNo: 12, payment: getLoanPayoffAmount(plan) }, { override: X });
    });

    it.each<[string, Row, Row, Golden]>([
      ['payment', storedPlan({ paid: 2 }), { action: 'payment', installmentNo: 3, amount: 12000 }, { override: X }],
      ['correction', storedPlan({ paid: 3 }), { action: 'correction', installmentNo: 3, delta: -200 }, { override: X }],
      ['future_edit', storedPlan({ x: 11000, paid: 2 }), { action: 'future_edit', installmentNo: 4, payment: 10500 }, { override: 11000 }],
      ['override_set', storedPlan({ paid: 2 }), { action: 'override_set', payment: '8,500' }, { override: X }],
      ['override_clear', storedPlan({ x: 20000, paid: 2 }), { action: 'override_clear' }, { override: 20000 }]
    ])('AC-DK-10: %s strips stale payoffAmount / changedPayment already stored on the plan', async (_label, plan, body, golden) => {
      await expectGoldenWrite({ ...plan, ...STALE_DERIVED }, body, golden);
    });

    it('AC-DK-12: payment above the payoff is rejected with the fresh payoffAmount and nothing is written', async () => {
      const plan = { ...storedPlan({ paid: 2 }), ...STALE_DERIVED };
      await seed({ plans: [plan] });
      const before = await readDoc();
      await clearAudit();
      const res = await adjust({ action: 'payment', planId: PLAN_ID, installmentNo: 3, amount: 999999 });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'amount_exceeds_payoff', payoffAmount: getLoanPayoffAmount(withReconciledLoanTail(plan, X)) });
      expect(await readDoc()).toEqual(before);
      expect(await auditEvents()).toEqual([]);
    });
  });
});
