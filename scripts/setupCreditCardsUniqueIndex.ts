#!/usr/bin/env node
/**
 * MongoDB Setup Script: unique {userId} index on `credit_cards` (TD-H11)
 * File: scripts/setupCreditCardsUniqueIndex.ts
 *
 * `credit_cards` holds one doc per user. Two overlapping first writes for a user with no doc yet can
 * otherwise both insert, leaving two docs for that user (TD-H11, spec-td-h11 LU-G1): later reads pick
 * one of them and silently hide the other's cards/plans/payments. This script creates a unique index
 * that prevents that, once it has proven no such duplicates already exist.
 *
 * Dry-run by default (follows the `scripts/` convention — MIGRATIONS.md). Pass `--apply` to actually
 * create the index. Never drops, alters or merges anything: a conflicting index is reported and the
 * run stops (exit 3), the same way existing duplicates stop it (exit 2). Duplicates must be resolved
 * by hand first — see the TD-H11 entry in scripts/MIGRATIONS.md for the procedure. The index key and
 * options come from creditCardIndex.ts, never redefined here, so the script, the app
 * (creditCardStore's upsert relabels a duplicate on this index as transient) and the tests can't
 * drift apart.
 *
 * Rollout order: deploy the code first (store relabel + route rethrows), then run this script.
 *
 * Usage: npx tsx scripts/setupCreditCardsUniqueIndex.ts [--apply]
 *
 * Exit codes:
 *   0 — nothing to do (collection absent, index already present, or dry-run clean) or index created
 *   1 — unexpected error, or an unknown CLI flag (usage line printed before any DB connection)
 *   2 — duplicate userId groups found (either at the dry-run check, or a race that slipped a
 *       duplicate in between the check and the index build)
 *   3 — a conflicting index already exists: any other index on {userId: 1} (unique or not), or one
 *       under the target name with different options; nothing was changed
 */

import { getDbPromise } from '../lib/mongodb';
import {
  CREDIT_CARDS_COLLECTION,
  CREDIT_CARDS_UNIQUE_INDEX_NAME,
  CREDIT_CARDS_UNIQUE_INDEX_KEY,
  CREDIT_CARDS_UNIQUE_INDEX_OPTIONS
} from '../src/shared/utils/backend/creditCardIndex';
import type { Db, Document, Filter } from 'mongodb';

export const USAGE = 'Usage: npx tsx scripts/setupCreditCardsUniqueIndex.ts [--apply]';

export class UsageError extends Error {}

type IndexKey = Record<string, 1 | -1>;

/** Parses CLI args. Only no-args or `--apply` are accepted; anything else throws UsageError. */
export function parseCliArgs(argv: string[]): { apply: boolean } {
  const unknown = argv.filter(arg => arg !== '--apply');
  if (unknown.length > 0) {
    throw new UsageError(`Unknown argument(s): ${unknown.join(', ')}`);
  }
  return { apply: argv.includes('--apply') };
}

/** Order-sensitive key equality (same rule as setupMonthlyExpenseUniqueIndex.ts). */
export function indexKeysEqual(a: IndexKey, b: IndexKey): boolean {
  const aEntries = Object.entries(a);
  const bEntries = Object.entries(b);
  if (aEntries.length !== bEntries.length) return false;
  return aEntries.every(([key, value], i) => bEntries[i][0] === key && bEntries[i][1] === value);
}

export type ExistingIndexCheck =
  | { status: 'absent' }
  | { status: 'ready' }
  | { status: 'conflict'; index: Document };

/** Inspects the collection's existing indexes against the target unique index. Read-only. */
export async function checkExistingIndex(db: Db): Promise<ExistingIndexCheck> {
  const collection = db.collection(CREDIT_CARDS_COLLECTION);
  const existing = await collection.listIndexes().toArray();
  console.log(
    'Existing indexes:',
    existing.map(index => ({ name: index.name, key: index.key, unique: index.unique }))
  );

  const sameNameIndex = existing.find(index => index.name === CREDIT_CARDS_UNIQUE_INDEX_NAME);
  if (sameNameIndex) {
    const matches =
      indexKeysEqual(sameNameIndex.key as IndexKey, CREDIT_CARDS_UNIQUE_INDEX_KEY) &&
      sameNameIndex.unique === true &&
      JSON.stringify(sameNameIndex.partialFilterExpression ?? null) ===
        JSON.stringify(CREDIT_CARDS_UNIQUE_INDEX_OPTIONS.partialFilterExpression);
    return matches ? { status: 'ready' } : { status: 'conflict', index: sameNameIndex };
  }

  // Any other {userId:1} index (e.g. a plain non-unique one) is the operator's call, never ours.
  const sameKeyIndex = existing.find(index => indexKeysEqual(index.key as IndexKey, CREDIT_CARDS_UNIQUE_INDEX_KEY));
  if (sameKeyIndex) return { status: 'conflict', index: sameKeyIndex };

  return { status: 'absent' };
}

export type DuplicateDocSummary = {
  _id: unknown;
  updatedAt: unknown;
  cards: number | null;
  plans: number | null;
  cycles: number | null;
  spendItems: number | null;
};

export type DuplicateGroup = { userId: string; count: number; ids: unknown[]; docs: DuplicateDocSummary[] };

const arraySize = (field: string) => ({ $cond: [{ $isArray: `$${field}` }, { $size: `$${field}` }, null] });

/** Finds duplicate userId groups within the partial filter's scope (the groups the unique index would
 *  reject), with each doc's `_id`, `updatedAt` and array sizes so an operator can pick the live doc, plus
 *  — separately — how many docs the partial filter excludes (missing/non-string userId). The exclusion
 *  count is informational only; it never affects the exit code. Read-only. */
export async function findDuplicates(db: Db): Promise<{ groups: DuplicateGroup[]; excludedCount: number }> {
  const collection = db.collection(CREDIT_CARDS_COLLECTION);
  const partialFilter = CREDIT_CARDS_UNIQUE_INDEX_OPTIONS.partialFilterExpression as Filter<Document>;

  const rawGroups = await collection
    .aggregate([
      { $match: partialFilter },
      { $sort: { _id: 1 } },
      {
        $group: {
          _id: '$userId',
          count: { $sum: 1 },
          ids: { $push: '$_id' },
          docs: {
            $push: {
              _id: '$_id',
              updatedAt: { $ifNull: ['$updatedAt', null] },
              cards: arraySize('cards'),
              plans: arraySize('plans'),
              cycles: arraySize('cycles'),
              spendItems: arraySize('spendItems')
            }
          }
        }
      },
      { $match: { count: { $gt: 1 } } },
      { $sort: { _id: 1 } }
    ])
    .toArray();

  const groups: DuplicateGroup[] = rawGroups.map(group => ({
    userId: group._id as string,
    count: group.count as number,
    ids: group.ids as unknown[],
    docs: group.docs as DuplicateDocSummary[]
  }));

  const excludedCount = await collection.countDocuments({ $nor: [partialFilter] });

  return { groups, excludedCount };
}

/** Creates the unique index. Returns true on success. Returns false (doesn't throw) only for a
 *  genuine build-time duplicate-key race (code 11000). Any other error propagates. */
export async function createUniqueIndex(db: Db): Promise<boolean> {
  const collection = db.collection(CREDIT_CARDS_COLLECTION);
  try {
    await collection.createIndex(CREDIT_CARDS_UNIQUE_INDEX_KEY, CREDIT_CARDS_UNIQUE_INDEX_OPTIONS);
    return true;
  } catch (error) {
    const code = (error as { code?: number } | null)?.code;
    if (code === 11000) return false;
    throw error;
  }
}

/** Runs the full dry-run/--apply flow and returns a process exit code. Deliberately doesn't call
 *  process.exit itself, so tests can invoke it directly and assert on the returned code. */
export async function run(argv: string[]): Promise<number> {
  let args: { apply: boolean };
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      console.error(USAGE);
      return 1;
    }
    throw error;
  }

  const db = await getDbPromise();

  const collections = await db.listCollections({ name: CREDIT_CARDS_COLLECTION }).toArray();
  if (collections.length === 0) {
    console.log(`"${CREDIT_CARDS_COLLECTION}" collection doesn't exist yet — nothing to protect.`);
    return 0;
  }

  const existingCheck = await checkExistingIndex(db);
  if (existingCheck.status === 'ready') {
    console.log(`"${CREDIT_CARDS_UNIQUE_INDEX_NAME}" already present — nothing to do.`);
    return 0;
  }
  if (existingCheck.status === 'conflict') {
    console.log('Conflicting index found — refusing to change anything:', existingCheck.index);
    return 3;
  }

  const { groups, excludedCount } = await findDuplicates(db);
  console.log(`Docs excluded by the partial filter (missing/non-string userId): ${excludedCount}`);
  if (groups.length > 0) {
    for (const group of groups) {
      console.log(`Duplicate: userId=${group.userId} count=${group.count} ids=${JSON.stringify(group.ids)}`);
      for (const doc of group.docs) {
        console.log(
          `  _id=${JSON.stringify(doc._id)} updatedAt=${JSON.stringify(doc.updatedAt)} ` +
          `cards=${doc.cards} plans=${doc.plans} cycles=${doc.cycles} spendItems=${doc.spendItems}`
        );
      }
    }
    console.log(
      `❌ ${groups.length} duplicate userId groups — resolve them manually (scripts/MIGRATIONS.md, TD-H11) before creating the index. Nothing was changed.`
    );
    return 2;
  }

  if (!args.apply) {
    console.log(`✓ No duplicates. Re-run with --apply to create ${CREDIT_CARDS_UNIQUE_INDEX_NAME}.`);
    return 0;
  }

  const created = await createUniqueIndex(db);
  if (!created) {
    console.log('❌ Index build failed: a duplicate appeared between the dry-run check and the build. Nothing was created.');
    return 2;
  }

  console.log(`✓ ${CREDIT_CARDS_UNIQUE_INDEX_NAME} ready.`);
  return 0;
}

if (require.main === module) {
  run(process.argv.slice(2))
    .then(code => process.exit(code))
    .catch(error => {
      console.error('❌ Setup failed:', error);
      process.exit(1);
    });
}
