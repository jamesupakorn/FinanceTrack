// TD-H11: single source of truth for the `credit_cards` unique {userId} index definition. Shared by
// scripts/setupCreditCardsUniqueIndex.ts (which creates the index), creditCardStore.ts (whose Mongo
// upsert relabels a duplicate-key race on this index as transient) and the tests, so they can't drift
// apart. Mirrors monthlyExpenseIndex.ts.
//
// The name must not be a substring of MONTHLY_EXPENSE_UNIQUE_INDEX_NAME ('uniq_userId_month') or vice
// versa: relabelDuplicateKeyAsTransient matches the server errmsg by `includes(indexName)`, and for the
// {userId:1} key pattern that errmsg match is the only branch that fires.

export const CREDIT_CARDS_COLLECTION = 'credit_cards';
export const CREDIT_CARDS_UNIQUE_INDEX_NAME = 'uniq_credit_cards_userId';
export const CREDIT_CARDS_UNIQUE_INDEX_KEY = { userId: 1 } as const;
export const CREDIT_CARDS_UNIQUE_INDEX_OPTIONS = {
  name: CREDIT_CARDS_UNIQUE_INDEX_NAME,
  unique: true,
  // legacy docs without a string userId (BR-CC-001 no-fallback rule exists because they can exist) stay out,
  // so the index build can't fail on them and a missing userId is never treated as a shared null key
  partialFilterExpression: { userId: { $type: 'string' } }
} as const;
