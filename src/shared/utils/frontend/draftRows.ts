/**
 * draftRows.ts
 * Draft-vs-saved row ink (warm-redesign D6, UX_SPEC §5.2).
 *
 * Pure helper — no DOM, no React. A row is "draft" when it has no saved snapshot entry (a new
 * row) or when any of its user-editable saved fields differs from the snapshot after
 * normalisation. The normalisation reuses the component's existing K14 numeric normaliser
 * (`parseToNumber`), so `1,000` and `1000` compare equal (E8).
 *
 * Components hold the snapshot in a ref, rebuild it on load/month-change, and rebuild it again
 * only after a successful section save (the existing save-success path that calls `markClean`).
 * A failed save leaves the previous snapshot in place, so rows stay draft (E7).
 */

import { parseToNumber } from './numberUtils';

/** rowKey → stable, order-independent signature of that row's editable fields */
export type DraftSnapshot = ReadonlyMap<string, string>;

const NUMERIC_LIKE_RE = /^-?[\d,]+(\.\d+)?$/;

/**
 * Normalise a single field value for signature comparison.
 * Numbers (and numeric-looking strings, comma-formatted or not) go through K14's own
 * `parseToNumber` so `1,000` / `1000` / `1000.00` all normalise to the same signature.
 * Everything else is compared as a trimmed string.
 */
function normalizeFieldValue(value: unknown): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (value == null) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed !== '' && NUMERIC_LIKE_RE.test(trimmed)) {
      return String(parseToNumber(trimmed));
    }
    return trimmed;
  }
  return String(value);
}

/**
 * Stable, order-independent signature of a row's editable fields. Keys are sorted so field
 * insertion order never changes the signature.
 */
export function rowSignature(fields: Record<string, unknown>): string {
  const normalized: Record<string, string> = {};
  Object.keys(fields).sort().forEach(key => {
    normalized[key] = normalizeFieldValue(fields[key]);
  });
  return JSON.stringify(normalized);
}

/**
 * Builds a snapshot of every row's editable-field signature, keyed by the row's existing stable
 * K13 key. Call this on load, on month change, and again after a successful section save.
 */
export function buildDraftSnapshot<R>(
  rows: R[],
  keyOf: (row: R) => string,
  editableFieldsOf: (row: R) => Record<string, unknown>
): DraftSnapshot {
  const map = new Map<string, string>();
  rows.forEach(row => {
    map.set(keyOf(row), rowSignature(editableFieldsOf(row)));
  });
  return map;
}

/**
 * A row is draft when it has no entry in the snapshot (new row) or its current signature
 * differs from the snapshotted one (edited since the snapshot was taken). The paid flag must be
 * excluded from `editableFieldsOf` by the caller (it persists immediately, ADR-028); derived
 * `cci_`/`ccr_` rows must never be passed to this function (E9).
 */
export function isDraftRow<R>(
  row: R,
  snapshot: DraftSnapshot,
  keyOf: (row: R) => string,
  editableFieldsOf: (row: R) => Record<string, unknown>
): boolean {
  const key = keyOf(row);
  if (!snapshot.has(key)) return true;
  return snapshot.get(key) !== rowSignature(editableFieldsOf(row));
}
