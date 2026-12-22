/** @jest-environment node */
// resolveCardStatementDay: calendar statement-marker day, behaviour identical to the pre-consolidation
// expenseEvents clamp (loan -> null per BR-CC-037, junk/missing -> null, no end-of-month fallback).
import { resolveCardStatementDay } from '../../../src/shared/utils/creditCardBasics';
import * as barrel from '../../../src/shared/utils/creditCardUtils';
import { buildMonthEvents } from '../../../src/shared/utils/frontend/expenseEvents';

describe('resolveCardStatementDay', () => {
  it.each<[string, { statementDay?: unknown; cardType?: unknown }, string, number | null]>([
    ['S1 plain day', { statementDay: 25 }, '2026-10', 25],
    ['S2 31 clamps in non-leap Feb', { statementDay: 31 }, '2026-02', 28],
    ['S3 31 clamps in leap Feb', { statementDay: 31 }, '2028-02', 29],
    ['S4 EOM', { statementDay: 'EOM' }, '2026-04', 30],
    ['S5 eom is case-insensitive', { statementDay: 'eom' }, '2026-04', 30],
    ['S6 loan with a day', { statementDay: 25, cardType: 'home_loan' }, '2026-10', null],
    ['S7 loan with EOM', { statementDay: 'EOM', cardType: 'personal_loan' }, '2026-10', null],
    ['S8 missing', {}, '2026-10', null],
    ['S8 empty string', { statementDay: '' }, '2026-10', null],
    ['S8 null', { statementDay: null }, '2026-10', null],
    ['S9 junk string', { statementDay: 'abc' }, '2026-10', null],
    ['S9 zero', { statementDay: 0 }, '2026-10', null],
    ['S9 out of range', { statementDay: 45 }, '2026-10', null],
    ['S10 invalid monthKey falls back to 31 days', { statementDay: 15 }, 'bad', 15],
    ['S11 numeric string', { statementDay: '15' }, '2026-10', 15]
  ])('%s', (_label, card, monthKey, expected) => {
    expect(resolveCardStatementDay(card, monthKey)).toBe(expected);
  });

  it('is re-exported from the barrel', () => {
    expect(barrel.resolveCardStatementDay).toBe(resolveCardStatementDay);
  });
});

describe('calendar parity: statement markers via buildMonthEvents', () => {
  it('keeps the pre-change markers for 2026-02 (day 25 and day 28 only)', () => {
    const calendar = buildMonthEvents({
      monthKey: '2026-02',
      monthsMap: { '2026-02': {} },
      cards: [
        { id: 'a', statementDay: 25 },
        { id: 'b', statementDay: 31 },
        { id: 'c' },
        { id: 'd', statementDay: 'abc' },
        { id: 'e', statementDay: 25, cardType: 'home_loan' }
      ],
      plans: []
    });
    const markers: Array<[number, string, string]> = [];
    calendar.eventsByDay.forEach((events, day) => {
      events.filter(event => event.type === 'statement').forEach(event => markers.push([day, event.id, event.key]));
    });
    expect(markers.sort((x, y) => x[0] - y[0])).toEqual([
      [25, '2026-02_st_a', 'st_a'],
      [28, '2026-02_st_b', 'st_b']
    ]);
  });
});
