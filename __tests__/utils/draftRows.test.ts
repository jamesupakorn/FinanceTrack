import { buildDraftSnapshot, isDraftRow, rowSignature } from '../../src/shared/utils/frontend/draftRows';

// warm-redesign D6 — UX_SPEC §5.2 "Draft ink", AC-WR-26. Pure helper, no DOM.

interface Row {
  key: string;
  name: string;
  actual: string;
  paid: boolean;
}

const row = (overrides: Partial<Row> = {}): Row => ({
  key: 'house',
  name: 'ค่าบ้าน',
  actual: '1,000.00',
  paid: false,
  ...overrides
});

const keyOf = (r: Row) => r.key;
// paid is excluded (ADR-028) — the helper must never see it as an editable field.
const editableFieldsOf = (r: Row) => ({ name: r.name, actual: r.actual });

describe('draftRows (AC-WR-26)', () => {
  it('(a) a row with no snapshot entry (new row) is draft', () => {
    const snapshot = buildDraftSnapshot<Row>([], keyOf, editableFieldsOf);
    expect(isDraftRow(row(), snapshot, keyOf, editableFieldsOf)).toBe(true);
  });

  it('(b) a row whose editable field was edited since the snapshot is draft', () => {
    const saved = row();
    const snapshot = buildDraftSnapshot([saved], keyOf, editableFieldsOf);
    const edited = row({ actual: '1,200.00' });
    expect(isDraftRow(edited, snapshot, keyOf, editableFieldsOf)).toBe(true);
  });

  it('(c) a row edited back to its saved value is no longer draft', () => {
    const saved = row();
    const snapshot = buildDraftSnapshot([saved], keyOf, editableFieldsOf);
    const editedBack = row({ actual: saved.actual });
    expect(isDraftRow(editedBack, snapshot, keyOf, editableFieldsOf)).toBe(false);
  });

  it('(d) a paid-flag change alone (excluded field) does not make the row draft', () => {
    const saved = row({ paid: false });
    const snapshot = buildDraftSnapshot([saved], keyOf, editableFieldsOf);
    const paidChanged = row({ paid: true });
    expect(isDraftRow(paidChanged, snapshot, keyOf, editableFieldsOf)).toBe(false);
  });

  it('(e) the snapshot rebuilt after a successful save marks the row not draft', () => {
    const edited = row({ actual: '1,500.00' });
    const staleSnapshot = buildDraftSnapshot([row()], keyOf, editableFieldsOf);
    expect(isDraftRow(edited, staleSnapshot, keyOf, editableFieldsOf)).toBe(true);

    // save succeeds — the component rebuilds the snapshot from the post-save rows
    const freshSnapshot = buildDraftSnapshot([edited], keyOf, editableFieldsOf);
    expect(isDraftRow(edited, freshSnapshot, keyOf, editableFieldsOf)).toBe(false);
  });

  it('(f) a failed save leaves the previous snapshot in place — the row is still draft', () => {
    const saved = row();
    const snapshot = buildDraftSnapshot([saved], keyOf, editableFieldsOf);
    const edited = row({ actual: '1,500.00' });
    // save fails: the component never calls buildDraftSnapshot again, so `snapshot` is unchanged
    expect(isDraftRow(edited, snapshot, keyOf, editableFieldsOf)).toBe(true);
  });

  it('(g) "1,000" and "1000" normalise to the same signature — not draft', () => {
    const saved = row({ actual: '1,000' });
    const snapshot = buildDraftSnapshot([saved], keyOf, editableFieldsOf);
    const sameValueDifferentFormat = row({ actual: '1000' });
    expect(isDraftRow(sameValueDifferentFormat, snapshot, keyOf, editableFieldsOf)).toBe(false);
    expect(rowSignature(editableFieldsOf(saved))).toEqual(rowSignature(editableFieldsOf(sameValueDifferentFormat)));
  });
});
