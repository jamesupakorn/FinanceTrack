/** @jest-environment node */
// Architecture guard: the credit-card cycle/due rule lives only in src/shared/utils/creditCardBasics.ts.
// Outside the owner module no first-party source may compute the due-month offset, a due month
// (cycle + offset) or a statement cut-off clamp itself. Callers must use resolveCardDueDate /
// getPayableCycleMonth / getCardDueMonth / resolveStatementCutoffDate / resolveCardStatementDay.
// Rule of record: .pipeline/BUSINESS_RULE.md "Confirmed design: credit-card billing cycle, due date and
// table placement (consolidated)". The resolveInstallmentDueDate( call ban stays in the XM AC-11 test
// (creditCardDueDate.test.ts) and is not duplicated here.
import fs from 'fs';
import path from 'path';

type RuleId = 'R1' | 'R2' | 'R3' | 'R4';

const ROOT = path.resolve(__dirname, '../../..');
const SCAN_DIRS = ['src', 'pages', 'lib', 'scripts'];
const SKIP_DIRS = new Set(['node_modules', '.next', '.git', 'coverage']);
const EXTENSIONS = /\.(ts|tsx)$/;
const OWNER = 'src/shared/utils/creditCardBasics.ts';

/** Reviewed exceptions. Every entry needs a non-empty reason and must still match (stale-entry check). */
const ALLOWLIST: Record<RuleId, ReadonlyArray<{ file: string; reason: string }>> = {
  R1: [],
  R2: [],
  R3: [],
  R4: []
};

const GUIDANCE =
  'use creditCardBasics.ts (resolveCardDueDate / getPayableCycleMonth / getCardDueMonth / ' +
  'resolveStatementCutoffDate / resolveCardStatementDay) or add a reviewed ALLOWLIST entry';

export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

interface Match {
  rule: RuleId;
  text: string;
  index: number;
}

/** Runs R1-R4 on already comment-stripped text. */
export function findMatches(stripped: string): Match[] {
  const out: Match[] = [];
  const push = (rule: RuleId, re: RegExp) => {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    let m: RegExpExecArray | null;
    while ((m = g.exec(stripped)) !== null) {
      out.push({ rule, text: m[0], index: m.index });
      if (m[0].length === 0) g.lastIndex += 1;
    }
  };
  // R1 offset primitive (call form, so a barrel re-export line does not match)
  push('R1', /\b(getCardDueMonthOffset|cardDueMonthOffset)\s*\(/);
  // R2 due-vs-statement comparison
  push('R2', /[\w.?]*due[\w.?]*\s*(<=?|>=?)\s*[\w.?]*statement[\w.?]*/i);
  push('R2', /[\w.?]*statement[\w.?]*\s*(<=?|>=?)\s*[\w.?]*due[\w.?]*/i);
  // R3 offset-shifted month: addMonths(<month>, <expr naming a due offset>)
  const addMonthsRe = /\baddMonths\s*\(\s*[^,]+,\s*([^)\n]*)\)/g;
  let am: RegExpExecArray | null;
  while ((am = addMonthsRe.exec(stripped)) !== null) {
    if (/due/i.test(am[1]) && /offset/i.test(am[1])) out.push({ rule: 'R3', text: am[0], index: am.index });
  }
  // R4 statement cut-off clamp with the generic EOM helper
  push('R4', /\bresolveDueDayForMonth\s*\(\s*[^,)]*statement/i);
  return out;
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

function walk(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (EXTENSIONS.test(entry.name)) out.push(full);
  }
}

const toPosix = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');

interface Offender {
  rule: RuleId;
  file: string;
  line: number;
  text: string;
}

/** Pure checker so the allowlist rules can be self-tested without editing the constant. */
export function evaluate(
  offenders: ReadonlyArray<Offender>,
  allowlist: Record<RuleId, ReadonlyArray<{ file: string; reason: string }>>
): string[] {
  const problems: string[] = [];
  (Object.keys(allowlist) as RuleId[]).forEach(rule => {
    allowlist[rule].forEach(entry => {
      if (!entry.reason || !entry.reason.trim()) {
        problems.push(`${rule} · ${entry.file}: ALLOWLIST entry needs a non-empty reason`);
      }
      if (!offenders.some(o => o.rule === rule && o.file === entry.file)) {
        problems.push(`${rule} · ${entry.file}: remove stale allowlist entry`);
      }
    });
  });
  offenders.forEach(o => {
    if (allowlist[o.rule].some(entry => entry.file === o.file)) return;
    problems.push(`${o.rule} · ${o.file}:${o.line} · ${o.text.trim()} — ${GUIDANCE}`);
  });
  return problems;
}

function scan(): { fileCount: number; offenders: Offender[]; ownerRules: Set<RuleId> } {
  const files: string[] = [];
  SCAN_DIRS.forEach(dir => walk(path.join(ROOT, dir), files));
  const offenders: Offender[] = [];
  let ownerRules = new Set<RuleId>();
  files.forEach(file => {
    const rel = toPosix(file);
    const stripped = stripComments(fs.readFileSync(file, 'utf8'));
    const matches = findMatches(stripped);
    if (rel === OWNER) {
      ownerRules = new Set(matches.map(m => m.rule));
      return;
    }
    matches.forEach(m => offenders.push({ rule: m.rule, file: rel, line: lineOf(stripped, m.index), text: m.text }));
  });
  return { fileCount: files.length, offenders, ownerRules };
}

describe('credit-card cycle/due rule boundary (owner: creditCardBasics.ts)', () => {
  const result = scan();

  it('scans a non-trivial tree and the owner still matches R1 and R2 (non-vacuity)', () => {
    expect(result.fileCount).toBeGreaterThan(50);
    expect(fs.existsSync(path.join(ROOT, OWNER))).toBe(true);
    expect(result.ownerRules.has('R1')).toBe(true);
    expect(result.ownerRules.has('R2')).toBe(true);
  });

  it('has no R1-R4 offenders outside the owner (allowlist is empty)', () => {
    expect(Object.values(ALLOWLIST).every(list => list.length === 0)).toBe(true);
    expect(evaluate(result.offenders, ALLOWLIST)).toEqual([]);
  });
});

describe('rule fixtures', () => {
  const rulesFor = (code: string) => Array.from(new Set(findMatches(stripComments(code)).map(m => m.rule)));

  it.each<[RuleId, string]>([
    ['R1', 'const o = cardDueMonthOffset(card);'],
    ['R2', 'const offset = card.dueDay <= card.statementDay ? 1 : 0;'],
    ['R3', 'addMonths(row.dueMonth, dueMonthOffset)'],
    ['R3', 'addMonths(cycle, getDueOffset(card))'],
    ['R4', 'resolveDueDayForMonth(card.statementDay, daysInMonth)']
  ])('positive fixture matches exactly %s: %s', (rule, code) => {
    expect(rulesFor(code)).toEqual([rule]);
  });

  it.each<string>([
    'options.push(addMonths(current, offset));',
    'addMonths(month, 1)',
    'addMonths(monthKey, -1)',
    'addMonths(previous as string, delta)',
    'if (!resolveDueDayForMonth(card.dueDay, target.daysInMonth)) return null;',
    'resolveDueDayForMonth(row.dueDay, daysInMonth)',
    '  getCardDueMonthOffset,',
    '/**\n * 1 เมื่อ dueDay <= statementDay (EOM = 31)\n */\nconst x = 1;',
    'resolveStatementCutoffDate(day, addMonths(month, 1))'
  ])('negative fixture matches no rule: %s', code => {
    expect(rulesFor(code)).toEqual([]);
  });

  it('keeps https:// strings intact when stripping line comments', () => {
    expect(stripComments("const u = 'https://x.y'; // note")).toContain('https://x.y');
    expect(stripComments('a // note\nb')).not.toContain('note');
  });
});

describe('allowlist checker self-test', () => {
  const offender: Offender = { rule: 'R4', file: 'src/a.ts', line: 3, text: 'resolveDueDayForMonth(card.statementDay' };
  const empty: Record<RuleId, ReadonlyArray<{ file: string; reason: string }>> = { R1: [], R2: [], R3: [], R4: [] };

  it('reports an unlisted offender with the guidance message', () => {
    const problems = evaluate([offender], empty);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('R4 · src/a.ts:3');
    expect(problems[0]).toContain('add a reviewed ALLOWLIST entry');
  });

  it('accepts a listed offender that has a reason', () => {
    expect(evaluate([offender], { ...empty, R4: [{ file: 'src/a.ts', reason: 'reviewed: x' }] })).toEqual([]);
  });

  it('fails an entry with an empty reason', () => {
    const problems = evaluate([offender], { ...empty, R4: [{ file: 'src/a.ts', reason: '  ' }] });
    expect(problems.join('\n')).toContain('non-empty reason');
  });

  it('fails a stale entry (no match for that rule and file)', () => {
    const problems = evaluate([], { ...empty, R1: [{ file: 'src/gone.ts', reason: 'reviewed: x' }] });
    expect(problems.join('\n')).toContain('remove stale allowlist entry');
  });
});
