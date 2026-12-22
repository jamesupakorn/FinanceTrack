# scripts/ — purpose and run-state log

Written 2026-09-17 as part of TD-L01 (`.pipeline/TECH_DEBT.md`). None of the scripts below have a
documented "confirmed run against production" record — nobody deleted or archived anything in this
pass. This file exists so a future pass has something to check before deleting a script, instead of
guessing from the filename alone.

## One-off migrations — run-state unknown, do not delete without checking with the user first

- **`migrateCreditExpenseToSpendItems.ts`** — one-off credit-card spend migration
  (credit-card spend spec §8 / AC-S14). **Run-state: not run.**
  Defaults to dry-run in JSON and Mongo modes. `--apply` requires `--backup-confirmed`
  or `--backup <existing-path>`; optional `--map map.json` and `--resolve=subtract`.
  Stop application writers, back up both credit and expense data, review the dry-run
  report, then apply manually. Uses the latest 15 stored expense months per user;
  older cycle `newSpend` fallbacks are still converted. A legacy key matching more
  than one card (ambiguous issuer, e.g. u001 `credit_kungsri`) STOPS the whole run,
  dry-run included: the report table is printed, the error names user/key/candidate
  cards, the exit code is non-zero, and nothing is written for any user. Rerun with
  `--map`. Keys with no matching card, an invalid explicit mapping, existing user
  items and validation/cap conflicts are per-row conflicts that retain the source.
  Rows flagged `warning: legacy_paid_installments_unpaid` (legacy paid=true while
  installments due that month are unpaid) still set the cycle to `full`, and
  installment paid flags are NOT changed. Review those rows before `--apply`. Script-owned
  `creditExpenseMigrationReceipts` in the credit document allow safe crash/retry
  cleanup (including zero subtraction); keep these until source cleanup is complete.
  No production data was accessed or changed while implementing/testing this script.
- **`migrateToMultiUser.js`** — converts flat-array JSON data files to per-user keyed objects. No run
  record found in `.pipeline/STATUS.md`/`STATUS-archive.md`/`TECH_DEBT.md`. **DELETED 2026-09-19** —
  user confirmed this ran against production; script file removed, this entry kept for historical
  record.
- **`migrateMongoUserIds.js`** — backfills `userId` on legacy Mongo docs missing it. No run record
  found. **DELETED 2026-09-19** — user confirmed this ran against production; script file removed,
  this entry kept for historical record.
- **`migrateRemoveEstimateMongo.js`** — strips legacy `estimate`/`totalEstimate` fields from
  `monthly_expense` Mongo docs. No run record found. **DELETED 2026-09-19** — user confirmed this ran
  against production; script file removed, this entry kept for historical record.
- **`migrateBankAccounts.mjs`** — adds `bankAccounts: []` to users lacking it. Operates only on the
  local `src/backend/data/users.json` file (no Mongo branch) — that file no longer exists in this
  repo (production auth moved to Mongo, per `seedUsers.js`'s own comment and TD-H09). Structurally
  inert against current production data, but would still work against a from-scratch local
  JSON-mode dev checkout — keep for that reason, don't delete as "dead code" without checking first.
  **DELETED 2026-09-19** — user chose to delete; JSON-mode-only, structurally inert against current
  Mongo production data.
- **`importJsonToMongo.js`** / **`exportMongoToJson.js`** — reverse-pair bridge scripts between the
  old JSON stores and Mongo collections. No run record found. `exportMongoToJson.js` still uses the
  old inverted `--dry-run` flag convention (everything else in this directory defaults to dry-run,
  requires `--apply` to write) — a separately-tracked, still-open TECH_DEBT follow-up, not fixed
  here. **DELETED 2026-09-19** — user chose to delete; bridge/dev tooling no longer needed.
- **`appendDailyExpenseItems.ts`** — parameterized single-user/single-month-pair data-copy tool
  (`--userId --from --to`). By nature a reusable manual-repair tool, not a run-once migration — no
  specific invocation record, and none expected.

## Repeatable setup/seed scripts — keep, not migrations

- **`setupLoginAttemptsCollection.ts`** — idempotent (checks `listCollections` first) collection/TTL
  setup for TD-H10's rate limiter. Needed on any fresh environment.
- **`setupSavingsGoalsCollection.ts`** — idempotent-ish collection+validator+indexes setup for
  `savingsGoals`. Note: also inserts hardcoded sample data for `u001` on every run — worth knowing
  before ever re-running this against production.
- **`seedUsers.ts`** — one-time upsert of a hardcoded user snapshot into Mongo. Per TD-H09
  (`.pipeline/TECH_DEBT.md`), it has an **explicitly open** question: whether a pre-existing
  production `demo` doc has actually picked up `isDemo: true` yet. Do not touch without resolving
  that first.
- **`createUser.mts`** — general-purpose "add a user" CLI, reusable, has its own usage instructions.
  Same as `migrateBankAccounts.mjs`: JSON-file-only, inert against current Mongo-based production
  data, but a working local-dev tool.
- **`printMongoCollections.ts`** — read-only diagnostic (counts + samples per collection). No writes.
  Clear keep.
- **`setupMonthlyExpenseUniqueIndex.ts`** — idempotent setup of the `uniq_userId_month` unique
  index on `monthly_expense` (TD-L08). Dry-run by default; writes only with `--apply`. Exit
  codes: `0` nothing to do (collection absent, index already present, or a clean dry-run), `1`
  unexpected error or an unknown CLI flag, `2` duplicate `{userId, month}` groups found (dry-run
  or apply) or a build-time race, `3` a conflicting index already exists on `{userId, month}` or
  under the target name with different options. Never drops or merges anything — a duplicate or
  conflicting index stops the run untouched. **Run-state: not run.**
- **`setupCreditCardsUniqueIndex.ts`** — idempotent setup of the `uniq_credit_cards_userId` unique
  index on `credit_cards` (`{ userId: 1 }`, partial filter `{ userId: { $type: 'string' } }`,
  TD-H11). Closes the first-write race where two overlapping saves for a user with no doc yet
  leave two docs for that user. Dry-run by default; writes only with `--apply`. Exit codes: `0`
  nothing to do (collection absent, index already present, or a clean dry-run) or index created,
  `1` unexpected error or an unknown CLI flag, `2` duplicate `userId` groups found (dry-run or
  apply) or a build-time race, `3` a conflicting index already exists (any other `{ userId: 1 }`
  index, unique or not, or the target name with different options). Never drops, alters or merges
  anything. **Run-state: not run.**
  - **Rollout order:** deploy the code first (creditCardStore relabels a duplicate on this index
    as transient; the credit-card routes rethrow transient errors so withAudit retries), then run
    the dry-run, resolve duplicates if any, then `--apply`. Index before code is a visible
    regression window (a losing first write gets a 500), not data loss. Run in a quiet period:
    the build briefly locks the collection catalog. Assumes MongoDB >= 4.4 (not verified against
    production).
  - **Rollback:** drop the index by hand (`db.credit_cards.dropIndex('uniq_credit_cards_userId')`).
    No document changes, so no data to restore. The script never drops it.
  - **If the dry-run exits 2 (duplicates), de-duplicate by hand — never automatically:**
    1. Keep the dry-run output: per group it prints `userId`, `count`, every `_id`, and per doc
       `updatedAt` and the sizes of `cards`/`plans`/`cycles`/`spendItems`.
    2. Back up first (`mongodump --collection credit_cards`, or copy to
       `credit_cards_backup_<date>`) and confirm the backup restores.
    3. Stop writes for the affected user(s) (maintenance window or app stopped): shell edits
       bypass `withAudit`, and a write during the merge can create another duplicate.
    4. Pick the survivor per group: the doc `findOne({ userId })` returns today (the one the app
       has been reading and updating), cross-checked with the greatest `updatedAt`, the most
       content and the app UI.
    5. Merge by id, not by position: union `cards` by `id`, `plans` by `id`, `cycles` by their
       key, `spendItems` by `id`. An id present in more than one doc with different values —
       especially money fields such as `paymentAction`, `paymentAmount` and installment paid
       ticks — is a human decision: never sum or auto-pick them. Do not store derived revolving
       values (`interest`, `closingBalance`, … — see the credit-card rule in `CLAUDE.md`).
    6. `updateOne({ _id: <survivor> }, { $set: { cards, plans, cycles, spendItems, updatedAt } })`,
       make sure the survivor has no top-level `month` field (BR-CC-002), then `deleteOne` each
       other `_id` of the group.
    7. Re-run the dry-run until it exits `0`, then `--apply`.
    8. Record it here: date, affected users, backup name, who decided each conflict. Shell edits
       leave no audit-log entry, so this note is the only trace.
    If a conflict can't be decided, leave the index uncreated: the deployed code is still safe,
    the only residue is the narrow first-write race.

## Deciding whether to delete a script later

As of 2026-09-19, 6 of the one-off migration/bridge scripts above have been deleted per explicit user
confirmation (see the `DELETED 2026-09-19` annotations above for which and why) — the earlier blanket
"none of the above currently qualifies for deletion" statement no longer holds and should not be taken
at face value by future readers. For any script still present, the same bar still applies: deletion
requires either a human who remembers running it against production, or a positive check against
production data showing the migration's target state already holds. Treat deletion of any one script
as its own small, separately-approved follow-up, not something to batch.
