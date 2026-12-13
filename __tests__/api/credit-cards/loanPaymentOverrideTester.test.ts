/** @jest-environment node */
// Stage 4 tester supplement — loan-installment-payment-override (BR-CC-044, ADR-038, I-3).
// Adds what the implementer's loans.test.ts cases do not assert: exactly one `credit_card_plans`
// audit entry per successful override write (I-3 atomic single-write), zero audit entries and a
// byte-equal document on every rejection (AC-LPO-09/10, PUT included), E-LPO-5/7/8, client-sent
// derived money fields being ignored, and server-vs-client-preview parity (R-5).
// Runs in JSON mode and Mongo mode like the other credit-card API suites.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createMocks } from 'node-mocks-http';
import type { RequestMethod } from 'node-mocks-http';
import type { NextApiHandler } from 'next';
import type { Db } from 'mongodb';
import { MongoMemoryServer } from '../../helpers/mongoReplSet';
import { addMonths, buildSchedule, getCurrentMonthKey, round2, validatePlanInput } from '../../../src/shared/utils/creditCardUtils';
import { applyLoanMonthlyPaymentOverride } from '../../../src/shared/utils/loanPaymentMath';

type Mode = 'json' | 'mongo';
type Row = Record<string, any>;
type CreditDoc = { cards: Row[]; plans: Row[]; cycles: Row[]; spendItems: Row[] };

const TEST_SECRET = 'test-secret-do-not-use-in-prod';
const USER_A = 'lpo-user-a';
const JSON_FILENAME = 'credit_cards.json';
const AUDIT_JOURNAL = 'audit_journal.json';
const LOAN_ID = 'cc_10a010a010a0';
const CARD_ID = 'cc_c0ffee000001';

const LOAN = {
  id: LOAN_ID, name: 'บ้านหลังแรก', creditLimit: 0, annualRate: 16, minPaymentPercent: 10,
  statementDay: 'EOM', dueDay: 5, color: '#5d5bff', bankName: '', last4: '', cardType: 'home_loan'
};
const CARD = { ...LOAN, id: CARD_ID, name: 'บัตร A', creditLimit: 50000, cardType: 'credit_card' };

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

/** The same computation InstallmentPlanForm's preview runs (I-5) — used to check server/client parity. */
function clientPreview(input: Row, x: number) {
  const validated = validatePlanInput(input, { requirePurchaseDate: true, cardType: 'home_loan' });
  if (!validated.valid) throw new Error('fixture invalid');
  const computed = buildSchedule({ ...validated.value, calcMethod: validated.value.calcMethod ?? undefined });
  return applyLoanMonthlyPaymentOverride({ ...validated.value, schedule: computed.schedule }, x);
}

describe.each<Mode>(['json', 'mongo'])('plans API — monthlyPaymentOverride tester supplement — %s mode', (mode) => {
  let plansHandler: NextApiHandler;
  let sessionCookie: typeof import('../../../src/shared/utils/backend/sessionCookie');
  let dir = '';
  let mongod: MongoMemoryServer | null = null;
  let db: Db | null = null;

  beforeAll(async () => {
    process.env.SESSION_SECRET = TEST_SECRET;
    if (mode === 'json') {
      process.env.DATA_MODE = 'json';
      delete process.env.MONGODB_URI;
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lpo-json-'));
      process.env.AUDIT_DATA_DIR = dir;
    } else {
      mongod = await MongoMemoryServer.create();
      process.env.MONGODB_URI = mongod.getUri();
      process.env.DATA_MODE = 'mongo';
      delete process.env.AUDIT_DATA_DIR;
    }
    jest.resetModules();
    plansHandler = require('../../../pages/api/credit-cards/plans').default;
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

  async function seed({ cards = [], plans = [] }: Partial<CreditDoc> = {}) {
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

  async function call(method: RequestMethod, body: Row) {
    const { signSession, createSessionId, signCsrfToken, SESSION_COOKIE_NAME } = sessionCookie;
    const sid = createSessionId();
    const { req, res } = createMocks({
      method,
      body,
      cookies: { [SESSION_COOKIE_NAME]: signSession(USER_A, sid) },
      headers: { 'x-csrf-token': signCsrfToken(sid) }
    });
    await plansHandler(req, res);
    const raw = res._getData();
    return { status: res._getStatusCode(), body: raw ? JSON.parse(raw) : null };
  }

  async function expectRejectedUnchanged(method: RequestMethod, body: Row, status: number, error: string) {
    const before = await readDoc();
    await clearAudit();
    const res = await call(method, body);
    expect(res.status).toBe(status);
    expect(res.body.error).toBe(error);
    expect(await readDoc()).toEqual(before);
    expect(await auditEvents()).toEqual([]);
  }

  async function createLoanPlan(extra: Row = {}) {
    const res = await call('POST', { plan: INPUT, ...extra });
    expect(res.status).toBe(200);
    return res.body.plan.id as string;
  }

  // --- AC-LPO-07 + I-3 atomicity ---------------------------------------------------------------

  it('AC-LPO-07: POST override → stored rows 1..N-1 = X, row N trues up, exactly one credit_card_plans audit entry', async () => {
    await seed({ cards: [LOAN] });
    const res = await call('POST', { plan: INPUT, monthlyPaymentOverride: 10000 });
    expect(res.status).toBe(200);

    const stored = (await readDoc()).plans[0];
    const schedule = stored.schedule as Row[];
    expect(schedule).toHaveLength(12);
    schedule.slice(0, 11).forEach(row => expect(row.payment).toBe(10000));
    expect(stored.monthlyPayment).toBe(10000);
    expect(round2(schedule.reduce((s, row) => s + row.principal, 0))).toBe(120000);
    expect(stored.totalPayable).toBe(round2(schedule.reduce((s, row) => s + row.payment, 0)));
    expect(stored.totalInterest).toBe(round2(schedule.reduce((s, row) => s + row.interest, 0)));
    // Only the four fields are overwritten; helper-only outputs are never persisted
    expect(stored).not.toHaveProperty('payoffAmount');
    expect(stored).not.toHaveProperty('changedPayment');
    expect(stored.monthlyPaymentOverride).toBe(10000); // Task B: the validated X is persisted as a user input
    expect(stored.loanPaymentEvents).toEqual([]);

    // R-5: server result equals the client preview computation for the same inputs
    const preview = clientPreview(INPUT, 10000);
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(schedule.map(r => [r.no, r.dueMonth, r.payment, r.principal, r.interest]))
        .toEqual(preview.value.schedule.map(r => [r.no, r.dueMonth, r.payment, r.principal, r.interest]));
      expect(stored.totalPayable).toBe(preview.value.totalPayable);
    }

    const events = await auditEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'credit_card_plans' });
  });

  it('AC-LPO-08 + I-3: PUT override on a zero-paid plan → one audit entry; full-input PUT without override → buildSchedule', async () => {
    await seed({ cards: [LOAN] });
    const planId = await createLoanPlan();
    await clearAudit();

    const res = await call('PUT', { planId, patch: { ...INPUT }, monthlyPaymentOverride: '10,000' });
    expect(res.status).toBe(200);
    const stored = (await readDoc()).plans[0];
    (stored.schedule as Row[]).slice(0, 11).forEach(row => expect(row.payment).toBe(10000));
    expect(stored.monthlyPayment).toBe(10000);
    expect(await auditEvents()).toHaveLength(1);

    // what InstallmentPlanForm sends after the user clears the field: full inputs, no override key
    const reverted = await call('PUT', { planId, patch: { ...INPUT } });
    expect(reverted.status).toBe(200);
    const fresh = buildSchedule({ ...INPUT, calcMethod: 'effective' });
    const after = (await readDoc()).plans[0];
    expect((after.schedule as Row[]).map(r => [r.payment, r.principal, r.interest]))
      .toEqual(fresh.schedule.map(r => [r.payment, r.principal, r.interest]));
    expect(after.monthlyPayment).toBe(fresh.monthlyPayment);
    expect(after.totalPayable).toBe(fresh.totalPayable);
  });

  it('E-LPO-8: re-sending the same override with an unrelated rename reproduces the same schedule', async () => {
    await seed({ cards: [LOAN] });
    const planId = await createLoanPlan({ monthlyPaymentOverride: 10000 });
    const first = (await readDoc()).plans[0];

    const res = await call('PUT', { planId, patch: { ...INPUT, itemName: 'ชื่อใหม่' }, monthlyPaymentOverride: 10000 });
    expect(res.status).toBe(200);
    const second = (await readDoc()).plans[0];
    expect(second.itemName).toBe('ชื่อใหม่');
    expect(second.schedule).toEqual(first.schedule);
    expect(second.totalPayable).toBe(first.totalPayable);
  });

  it('E-LPO-9: a financial edit with an override applies X to the new inputs', async () => {
    await seed({ cards: [LOAN] });
    const planId = await createLoanPlan({ monthlyPaymentOverride: 10000 });
    const res = await call('PUT', { planId, patch: { ...INPUT, totalPrice: 100000 }, monthlyPaymentOverride: 9000 });
    expect(res.status).toBe(200);
    const stored = (await readDoc()).plans[0];
    expect(stored.totalPrice).toBe(100000);
    (stored.schedule as Row[]).slice(0, 11).forEach(row => expect(row.payment).toBe(9000));
    expect(round2((stored.schedule as Row[]).reduce((s, row) => s + row.principal, 0))).toBe(100000);
  });

  it('client-sent derived money fields are ignored; only the server recomputation is stored', async () => {
    await seed({ cards: [LOAN] });
    const planId = await createLoanPlan();
    const res = await call('PUT', {
      planId,
      patch: { ...INPUT, monthlyPayment: 1, totalPayable: 1, totalInterest: 1, schedule: [{ no: 1, payment: 1 }] },
      monthlyPaymentOverride: 10000
    });
    expect(res.status).toBe(200);
    const stored = (await readDoc()).plans[0];
    expect(stored.monthlyPayment).toBe(10000);
    expect(stored.schedule).toHaveLength(12);
    expect(stored.totalPayable).toBeGreaterThan(120000);
  });

  // --- rejections: nothing written, no audit ---------------------------------------------------

  it('AC-LPO-09: PUT override on a credit_card plan → 400, document and audit unchanged', async () => {
    await seed({ cards: [CARD] });
    const created = await call('POST', {
      plan: { cardId: CARD_ID, itemName: 'ทีวี', totalPrice: 1200, months: 12, startMonth: '2027-01', purchaseDate: '2026-12-01' }
    });
    expect(created.status).toBe(200);
    await expectRejectedUnchanged('PUT',
      { planId: created.body.plan.id, patch: { itemName: 'x' }, monthlyPaymentOverride: 100 },
      400, 'monthlyPaymentOverride requires a loan card');
    await expectRejectedUnchanged('POST',
      { plan: { cardId: CARD_ID, itemName: 'ทีวี', totalPrice: 1200, months: 12, startMonth: '2027-01', purchaseDate: '2026-12-01' }, monthlyPaymentOverride: 100 },
      400, 'monthlyPaymentOverride requires a loan card');
  });

  it('AC-LPO-10: rejected overrides map through loanMathFailureStatus with nothing written (POST + PUT)', async () => {
    await seed({ cards: [LOAN] });
    // POST
    await expectRejectedUnchanged('POST', { plan: INPUT, monthlyPaymentOverride: 999999 }, 400, 'amount_exceeds_payoff');
    await expectRejectedUnchanged('POST', { plan: INPUT, monthlyPaymentOverride: 'abc' }, 400, 'amount_invalid');
    await expectRejectedUnchanged('POST', { plan: INPUT, monthlyPaymentOverride: null }, 400, 'amount_invalid');
    await expectRejectedUnchanged('POST', { plan: INPUT, monthlyPaymentOverride: round2(120000 * 1.005) }, 409, 'payment_closes_before_term');

    // PUT
    const planId = await createLoanPlan();
    await expectRejectedUnchanged('PUT', { planId, patch: { ...INPUT }, monthlyPaymentOverride: 999999 }, 400, 'amount_exceeds_payoff');
    await expectRejectedUnchanged('PUT', { planId, patch: { ...INPUT }, monthlyPaymentOverride: -1 }, 400, 'amount_invalid');
    await expectRejectedUnchanged('PUT', { planId, patch: { ...INPUT }, monthlyPaymentOverride: round2(120000 * 1.005) }, 409, 'payment_closes_before_term');
    // a rename-only PUT carrying an invalid override must not slip through the rename branch
    await expectRejectedUnchanged('PUT', { planId, patch: { itemName: 'x' }, monthlyPaymentOverride: 0 }, 400, 'amount_invalid');
  });

  it('E-LPO-5: override + paidInstallmentNos on POST → 409 installment_not_paid / paid_after_target, nothing written', async () => {
    await seed({ cards: [LOAN] });
    const current = getCurrentMonthKey();
    const backdated = { ...INPUT, startMonth: addMonths(current, -2), purchaseDate: `${addMonths(current, -3)}-15` };
    await expectRejectedUnchanged('POST', { plan: backdated, paidInstallmentNos: [1], monthlyPaymentOverride: 10000 }, 409, 'installment_not_paid');
    await expectRejectedUnchanged('POST', { plan: backdated, paidInstallmentNos: [2], monthlyPaymentOverride: 10000 }, 409, 'paid_after_target');
  });

  it('E-LPO-7: PUT override on a plan with rate revisions → 409, nothing written', async () => {
    await seed({ cards: [LOAN] });
    const planId = await createLoanPlan();
    const doc = await readDoc();
    const plan = { ...doc.plans[0], rateRevisions: [{ effectiveMonth: '2027-06', previousRate: 6, newRate: 7 }] };
    await seed({ cards: [LOAN], plans: [plan] });
    await expectRejectedUnchanged('PUT', { planId, patch: { itemName: 'x' }, monthlyPaymentOverride: 10000 }, 409, 'plan has rate revisions');
  });

  it('E-LPO-1: a one-month loan with an override is saved as its buildSchedule values', async () => {
    await seed({ cards: [LOAN] });
    const res = await call('POST', { plan: { ...INPUT, months: 1, annualRate: 0 }, monthlyPaymentOverride: 5 });
    expect(res.status).toBe(200);
    const stored = (await readDoc()).plans[0];
    expect(stored.schedule).toHaveLength(1);
    expect(stored.schedule[0].payment).toBe(120000);
    expect(stored.monthlyPayment).toBe(120000);
    expect(stored).not.toHaveProperty('monthlyPaymentOverride'); // E-15: a one-row plan never stores the unvalidated value
  });

  // --- early close: X above the calculated installment (spec.md §1/§3, AC-EC-1/2/5/9) -------------

  const EARLY_X = 20000; // calculated ≈ 10,328 on INPUT → closes at row 7 of 12

  function expectEarlyClosed(stored: Row) {
    const schedule = stored.schedule as Row[];
    expect(schedule.length).toBeLessThan(12);
    expect(stored.months).toBe(12); // the entered term is never rewritten
    schedule.slice(0, -1).forEach(row => expect(row.payment).toBe(EARLY_X));
    expect(schedule[schedule.length - 1].payment).toBeLessThanOrEqual(EARLY_X);
    expect(stored.monthlyPayment).toBe(EARLY_X);
    expect(round2(schedule.reduce((s, row) => s + row.principal, 0))).toBe(120000);
    expect(stored.totalPayable).toBe(round2(schedule.reduce((s, row) => s + row.payment, 0)));
    expect(stored).not.toHaveProperty('changedPayment');
    expect(stored.monthlyPaymentOverride).toBe(EARLY_X); // Task B: persisted user input
    const preview = clientPreview(INPUT, EARLY_X);
    if (!preview.ok) throw new Error(preview.reason);
    expect(schedule.map(r => [r.no, r.dueMonth, r.payment, r.principal, r.interest]))
      .toEqual(preview.value.schedule.map(r => [r.no, r.dueMonth, r.payment, r.principal, r.interest]));
  }

  it('AC-EC-5: POST with X above calc stores the shortened schedule, months unchanged, one audit entry', async () => {
    await seed({ cards: [LOAN] });
    const res = await call('POST', { plan: INPUT, monthlyPaymentOverride: EARLY_X });
    expect(res.status).toBe(200);
    expectEarlyClosed((await readDoc()).plans[0]);
    expect(await auditEvents()).toHaveLength(1);
  });

  it('AC-EC-5: PUT with X above calc stores k rows; same-X re-save is idempotent; name-only keeps k rows; no X restores N rows', async () => {
    await seed({ cards: [LOAN] });
    const planId = await createLoanPlan();

    expect((await call('PUT', { planId, patch: { ...INPUT }, monthlyPaymentOverride: EARLY_X })).status).toBe(200);
    const first = (await readDoc()).plans[0];
    expectEarlyClosed(first);

    expect((await call('PUT', { planId, patch: { ...INPUT, itemName: 'ชื่อใหม่' }, monthlyPaymentOverride: EARLY_X })).status).toBe(200);
    const resaved = (await readDoc()).plans[0];
    expect(resaved.schedule).toEqual(first.schedule);
    expect(resaved.totalPayable).toBe(first.totalPayable);

    expect((await call('PUT', { planId, patch: { itemName: 'ชื่ออย่างเดียว' } })).status).toBe(200);
    const renamed = (await readDoc()).plans[0];
    expect(renamed.itemName).toBe('ชื่ออย่างเดียว');
    expect(renamed.schedule).toEqual(first.schedule);

    expect((await call('PUT', { planId, patch: { ...INPUT } })).status).toBe(200);
    const restored = (await readDoc()).plans[0];
    expect(restored.schedule).toHaveLength(12);
    expect(restored).not.toHaveProperty('monthlyPaymentOverride'); // financial PUT without X removes the field
    expect(restored.monthlyPayment).toBe(buildSchedule({ ...INPUT, calcMethod: 'effective' }).monthlyPayment);
  });

  it('AC-EC-5: a client-supplied schedule is ignored on an early-close PUT', async () => {
    await seed({ cards: [LOAN] });
    const planId = await createLoanPlan();
    const res = await call('PUT', {
      planId,
      patch: { ...INPUT, schedule: [{ no: 1, payment: 1 }], monthlyPayment: 1, totalPayable: 1 },
      monthlyPaymentOverride: EARLY_X
    });
    expect(res.status).toBe(200);
    expectEarlyClosed((await readDoc()).plans[0]);
  });

  it('spec §5 #11: GET ?month= items report months = schedule.length for a shortened loan, = months for a control', async () => {
    await seed({ cards: [LOAN] });
    await createLoanPlan({ monthlyPaymentOverride: EARLY_X });
    await createLoanPlanSecondCard();
    const { signSession, createSessionId, SESSION_COOKIE_NAME } = sessionCookie;
    const { req, res } = createMocks({
      method: 'GET',
      query: { month: '2027-02' },
      cookies: { [SESSION_COOKIE_NAME]: signSession(USER_A, createSessionId()) }
    });
    await plansHandler(req, res);
    expect(res._getStatusCode()).toBe(200);
    const doc = await readDoc();
    const body = JSON.parse(res._getData());
    const byPlan = new Map((body.items as Row[]).map(item => [item.planId, item]));
    const shortened = doc.plans.find(plan => plan.cardId === LOAN_ID)!;
    const control = doc.plans.find(plan => plan.cardId === CARD_ID)!;
    expect(byPlan.get(shortened.id)!.months).toBe(shortened.schedule.length);
    expect(byPlan.get(shortened.id)!.months).toBeLessThan(12);
    expect(byPlan.get(control.id)!.months).toBe(12);
    // display-only: the stored term is untouched
    expect(shortened.months).toBe(12);
  });

  async function createLoanPlanSecondCard() {
    const doc = await readDoc();
    await seed({ cards: [LOAN, CARD], plans: doc.plans });
    const created = await call('POST', {
      plan: { cardId: CARD_ID, itemName: 'ทีวี', totalPrice: 1200, months: 12, startMonth: '2027-01', purchaseDate: '2026-12-01' }
    });
    expect(created.status).toBe(200);
  }
});
