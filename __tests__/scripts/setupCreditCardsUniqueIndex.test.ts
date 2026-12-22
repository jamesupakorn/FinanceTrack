/** @jest-environment node */
// TD-H11 (spec-td-h11 LU-1 / LU-AC-7): scripts/setupCreditCardsUniqueIndex.ts against a real single-node
// replica set (mongoReplSet.ts). Same conventions as setupMonthlyExpenseUniqueIndex.test.ts: env vars in
// beforeAll, jest.resetModules()+fresh require()s, getDbPromise() for direct collection access, the script's
// exported step functions called directly (never shelled out), collection dropped in beforeEach.
import { MongoMemoryServer } from '../helpers/mongoReplSet';
import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import {
  CREDIT_CARDS_COLLECTION,
  CREDIT_CARDS_UNIQUE_INDEX_NAME
} from '../../src/shared/utils/backend/creditCardIndex';

declare const jest: typeof import('@jest/globals').jest;

const USER = 'setup-cc-index-user';
const OTHER_USER = 'setup-cc-index-other';

let mongod: MongoMemoryServer;
let db: Db;
let script: typeof import('../../scripts/setupCreditCardsUniqueIndex');

const creditDoc = (userId: string, cards: number, updatedAt: string) => ({
  userId,
  cards: Array.from({ length: cards }, (_, i) => ({ id: `cc_${userId}_${i}`, name: `บัตร ${i}` })),
  plans: [],
  cycles: [{ id: 'cyc_1', cardId: `cc_${userId}_0`, month: '2026-10', paymentAction: 'full' }],
  spendItems: [],
  updatedAt
});

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.DATA_MODE = 'mongo';

  jest.resetModules();
  script = require('../../scripts/setupCreditCardsUniqueIndex');
  db = await require('../../lib/mongodb').getDbPromise();
}, 60000);

afterAll(async () => {
  if (db?.client) await db.client.close();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  // drop (not just empty) so "collection doesn't exist" cases start from a clean slate too
  const names = (await db.listCollections().toArray()).map(c => c.name);
  if (names.includes(CREDIT_CARDS_COLLECTION)) await db.collection(CREDIT_CARDS_COLLECTION).drop();
});

async function listIndexNames(): Promise<string[]> {
  const names = (await db.listCollections().toArray()).map(c => c.name);
  if (!names.includes(CREDIT_CARDS_COLLECTION)) return [];
  return (await db.collection(CREDIT_CARDS_COLLECTION).listIndexes().toArray()).map(i => i.name as string);
}

async function runQuiet(argv: string[]): Promise<{ code: number; printed: string }> {
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const code = await script.run(argv);
    return { code, printed: logSpy.mock.calls.map(call => call.join(' ')).join('\n') };
  } finally {
    logSpy.mockRestore();
  }
}

describe('setupCreditCardsUniqueIndex (LU-AC-7)', () => {
  it('duplicates seeded before the index exists -> dry-run and --apply exit 2, report each doc, create nothing, change no doc', async () => {
    const inserted = await db.collection(CREDIT_CARDS_COLLECTION).insertMany([
      creditDoc(USER, 2, '2026-12-01T00:00:00.000Z'),
      creditDoc(USER, 1, '2026-12-02T00:00:00.000Z'),
      creditDoc(OTHER_USER, 1, '2026-12-03T00:00:00.000Z')
    ]);
    const before = await db.collection(CREDIT_CARDS_COLLECTION).find({}).sort({ _id: 1 }).toArray();

    const dryRun = await runQuiet([]);
    expect(dryRun.code).toBe(2);
    expect(dryRun.printed).toContain(`userId=${USER} count=2`);
    expect(dryRun.printed).not.toContain(`userId=${OTHER_USER}`);
    expect(dryRun.printed).toContain('updatedAt="2026-12-01T00:00:00.000Z" cards=2 plans=0 cycles=1 spendItems=0');
    expect(dryRun.printed).toContain('updatedAt="2026-12-02T00:00:00.000Z" cards=1 plans=0 cycles=1 spendItems=0');
    expect(dryRun.printed).toContain(String(inserted.insertedIds[0]));
    expect(dryRun.printed).toContain(String(inserted.insertedIds[1]));

    const { groups } = await script.findDuplicates(db);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ userId: USER, count: 2 });
    expect(groups[0].docs.map(d => d.cards)).toEqual([2, 1]);

    expect(await listIndexNames()).not.toContain(CREDIT_CARDS_UNIQUE_INDEX_NAME);

    const apply = await runQuiet(['--apply']);
    expect(apply.code).toBe(2);
    expect(await listIndexNames()).not.toContain(CREDIT_CARDS_UNIQUE_INDEX_NAME);
    // never merges or deletes anything
    expect(await db.collection(CREDIT_CARDS_COLLECTION).find({}).sort({ _id: 1 }).toArray()).toEqual(before);
  });

  it('after a manual de-dupe -> dry-run exits 0 creating nothing, --apply exits 0 and creates the index, rerun is idempotent', async () => {
    const inserted = await db.collection(CREDIT_CARDS_COLLECTION).insertMany([
      creditDoc(USER, 2, '2026-12-01T00:00:00.000Z'),
      creditDoc(USER, 1, '2026-12-02T00:00:00.000Z'),
      { legacyNoUserId: true, cards: [] }, // outside the partial filter
      { legacyNoUserId: true, cards: [] }
    ]);
    expect((await runQuiet([])).code).toBe(2);

    // operator resolves the group (MIGRATIONS.md procedure): keep the survivor, delete the other by _id
    await db.collection(CREDIT_CARDS_COLLECTION).deleteOne({ _id: inserted.insertedIds[1] });

    const dryRun = await runQuiet([]);
    expect(dryRun.code).toBe(0);
    expect(dryRun.printed).toContain('excluded by the partial filter (missing/non-string userId): 2');
    expect(await listIndexNames()).not.toContain(CREDIT_CARDS_UNIQUE_INDEX_NAME);

    expect((await runQuiet(['--apply'])).code).toBe(0);
    const indexes = await db.collection(CREDIT_CARDS_COLLECTION).listIndexes().toArray();
    const created = indexes.find(i => i.name === CREDIT_CARDS_UNIQUE_INDEX_NAME);
    expect(created).toBeDefined();
    expect(created!.key).toEqual({ userId: 1 });
    expect(created!.unique).toBe(true);
    expect(created!.partialFilterExpression).toEqual({ userId: { $type: 'string' } });

    const rerun = await runQuiet(['--apply']);
    expect(rerun.code).toBe(0);
    expect(rerun.printed).toContain('already present');
    const after = await db.collection(CREDIT_CARDS_COLLECTION).listIndexes().toArray();
    expect(after.filter(i => i.name === CREDIT_CARDS_UNIQUE_INDEX_NAME)).toHaveLength(1);

    // the index now rejects a second doc for the same user
    await expect(db.collection(CREDIT_CARDS_COLLECTION).insertOne(creditDoc(USER, 1, '2026-12-05T00:00:00.000Z')))
      .rejects.toMatchObject({ code: 11000 });
  });

  it.each([
    ['a plain non-unique {userId:1} index', { userId: 1 }, { name: 'legacy_userId' }],
    ['a unique {userId:1} index under another name', { userId: 1 }, { name: 'other_userId_unique', unique: true }],
    ['the target name with different options', { userId: 1 }, { name: CREDIT_CARDS_UNIQUE_INDEX_NAME }]
  ])('conflicting index (%s) -> exit 3 on dry-run and --apply, index list unchanged', async (_label, key, options) => {
    await db.collection(CREDIT_CARDS_COLLECTION).insertOne(creditDoc(USER, 1, '2026-12-01T00:00:00.000Z'));
    await db.collection(CREDIT_CARDS_COLLECTION).createIndex(key as { userId: 1 }, options);
    const before = (await listIndexNames()).sort();

    expect((await runQuiet([])).code).toBe(3);
    expect((await listIndexNames()).sort()).toEqual(before);
    expect((await runQuiet(['--apply'])).code).toBe(3);
    expect((await listIndexNames()).sort()).toEqual(before);
  });

  it('exits 0 when the credit_cards collection does not exist yet, and creates nothing', async () => {
    expect(await db.listCollections({ name: CREDIT_CARDS_COLLECTION }).toArray()).toHaveLength(0);
    expect((await runQuiet(['--apply'])).code).toBe(0);
    expect(await db.listCollections({ name: CREDIT_CARDS_COLLECTION }).toArray()).toHaveLength(0);
  });

  it('an unknown flag exits 1 before any DB connection; the script is .ts; MIGRATIONS.md gained the entry and kept the others', async () => {
    const savedUri = process.env.MONGODB_URI;
    delete process.env.MONGODB_URI;
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let code: number;
    try {
      code = await script.run(['--bogus']);
    } finally {
      process.env.MONGODB_URI = savedUri;
      errorSpy.mockRestore();
    }
    expect(code).toBe(1);

    const fs = require('fs');
    const path = require('path');
    const scriptPath = path.join(__dirname, '../../scripts/setupCreditCardsUniqueIndex.ts');
    expect(fs.existsSync(scriptPath)).toBe(true);

    const migrations: string = fs.readFileSync(path.join(__dirname, '../../scripts/MIGRATIONS.md'), 'utf8');
    expect(migrations).toContain('setupCreditCardsUniqueIndex.ts');
    expect(migrations).toContain('uniq_credit_cards_userId');
    expect(migrations).toContain('setupMonthlyExpenseUniqueIndex.ts');
    expect(migrations).toContain('setupLoginAttemptsCollection.ts');
    expect(migrations).toContain('setupSavingsGoalsCollection.ts');
  });

  it('parseCliArgs and indexKeysEqual', () => {
    expect(script.parseCliArgs([])).toEqual({ apply: false });
    expect(script.parseCliArgs(['--apply'])).toEqual({ apply: true });
    expect(() => script.parseCliArgs(['--bogus'])).toThrow(script.UsageError);
    expect(script.indexKeysEqual({ userId: 1 }, { userId: 1 })).toBe(true);
    expect(script.indexKeysEqual({ userId: 1 }, { userId: -1 })).toBe(false);
    expect(script.indexKeysEqual({ userId: 1 }, { userId: 1, month: 1 })).toBe(false);
  });
});
