// spec PP-2 / PP-4 / PP-9 + architecture-review §4/R1 (AC-PP-1..6, AC-PP-25..28): pure daily-interest module.
// Every figure below was hand-derived in architecture-review.md R1 (raw = Σ amount·days × 0.16 / 365).
import {
  addDaysToDateKey,
  buildRevolvingPaymentBasis,
  compareRevolvingPaymentRequest,
  computeRevolvingDailyInterest,
  computeRevolvingPaymentPreview,
  daysBetweenDateKeys,
  isPartialPaymentUnavailable,
  omitRevolvingPaymentKeys,
  parseRevolvingPaymentAmount,
  resolveRevolvingStatementWindow,
  revolvingPaymentErrorMessage,
  validateRevolvingPayment,
  type RevolvingDailyInterestInput
} from '../../../src/shared/utils/revolvingDailyInterest';

const S_M = '2027-01-25';
const P = '2027-02-05';
const S_NEXT = '2027-02-25';

function input(overrides: Partial<RevolvingDailyInterestInput>): RevolvingDailyInterestInput {
  return {
    annualRate: 16,
    statementDate: S_M,
    nextStatementDate: S_NEXT,
    paymentDate: P,
    purchases: [],
    newSpend: 0,
    cashbackAmount: 0,
    carriedBalance: 0,
    totalDue: 0,
    paymentAmount: 0,
    ...overrides
  };
}

function principalSum(result: ReturnType<typeof computeRevolvingDailyInterest>): number {
  return result.purchases.reduce((sum, item) => sum + item.principal, 0) + result.carriedPrincipal;
}

describe('computeRevolvingDailyInterest (PP-2)', () => {
  it('AC-PP-1 worked example: 179.73 / remaining 5,000 / closing 5,179.73', () => {
    const result = computeRevolvingDailyInterest(input({
      purchases: [{ amount: 10000, purchaseDate: '2027-01-05' }],
      totalDue: 10000,
      paymentAmount: 5000
    }));
    expect(result.interest).toBe(179.73);
    expect(result.remaining).toBe(5000);
    expect(result.closingBalance).toBe(5179.73);
    expect(result.days).toEqual({ carried: 11, remainder: 20 });
    expect(result.purchases[0]).toMatchObject({ principal: 10000, days: 31, effectiveDate: '2027-01-05' });
  });

  it('AC-PP-2 cashback reduces the oldest purchase first; input order does not matter', () => {
    const a = { amount: 6000, purchaseDate: '2027-01-05' };
    const b = { amount: 4000, purchaseDate: '2027-01-20' };
    const base = { cashbackAmount: 1000, totalDue: 9000, paymentAmount: 5000 };
    const forward = computeRevolvingDailyInterest(input({ ...base, purchases: [a, b] }));
    const swapped = computeRevolvingDailyInterest(input({ ...base, purchases: [b, a] }));
    expect(forward.interest).toBe(131.07);
    expect(forward.closingBalance).toBe(4131.07);
    expect(forward.purchases.map(item => item.principal)).toEqual([5000, 4000]);
    expect(swapped.interest).toBe(131.07);
    expect(swapped.closingBalance).toBe(4131.07);
    // output keeps the caller's order
    expect(swapped.purchases.map(item => item.principal)).toEqual([4000, 5000]);
  });

  it('AC-PP-3 a date-less item uses the statement date; a legacy newSpend-only cycle gives the same 92.05', () => {
    const dateless = computeRevolvingDailyInterest(input({
      purchases: [{ amount: 10000, purchaseDate: null }],
      totalDue: 10000,
      paymentAmount: 5000
    }));
    const legacy = computeRevolvingDailyInterest(input({ purchases: [], newSpend: 10000, totalDue: 10000, paymentAmount: 5000 }));
    expect(dateless.interest).toBe(92.05);
    expect(legacy.interest).toBe(92.05);
    expect(legacy.purchases[0]).toMatchObject({ purchaseDate: null, effectiveDate: S_M, days: 11 });
  });

  it('AC-PP-4 carried balance accrues from the statement date: 206.90 / closing 7,206.90', () => {
    const result = computeRevolvingDailyInterest(input({
      purchases: [{ amount: 10000, purchaseDate: '2027-01-05' }],
      carriedBalance: 2000,
      totalDue: 12000,
      paymentAmount: 5000
    }));
    expect(result.interest).toBe(206.9);
    expect(result.closingBalance).toBe(7206.9);
  });

  it('AC-PP-5 new minimum (A = m = 1,000): 214.79 / closing 9,214.79', () => {
    const result = computeRevolvingDailyInterest(input({
      purchases: [{ amount: 10000, purchaseDate: '2027-01-05' }],
      totalDue: 10000,
      paymentAmount: 1000
    }));
    expect(result.interest).toBe(214.79);
    expect(result.closingBalance).toBe(9214.79);
  });

  it('AC-PP-25 (OQ-PP-1) leftover cashback reduces the carried balance: 9.21 / closing 509.21', () => {
    const result = computeRevolvingDailyInterest(input({
      purchases: [{ amount: 3000, purchaseDate: '2027-01-05' }],
      carriedBalance: 2000,
      cashbackAmount: 4000,
      totalDue: 1000,
      paymentAmount: 500
    }));
    expect(result.purchases[0].principal).toBe(0);
    expect(result.carriedPrincipal).toBe(1000);
    expect(result.interest).toBe(9.21);
    expect(result.remaining).toBe(500);
    expect(result.closingBalance).toBe(509.21);
  });

  it('AC-PP-26 (OQ-PP-2) a carried credit joins the pool oldest-first; carried term 0 (= AC-PP-2)', () => {
    const result = computeRevolvingDailyInterest(input({
      purchases: [{ amount: 6000, purchaseDate: '2027-01-05' }, { amount: 4000, purchaseDate: '2027-01-20' }],
      carriedBalance: -1000,
      totalDue: 9000,
      paymentAmount: 5000
    }));
    expect(result.carriedPrincipal).toBe(0);
    expect(result.purchases.map(item => item.principal)).toEqual([5000, 4000]);
    expect(result.interest).toBe(131.07);
    expect(result.closingBalance).toBe(4131.07);
  });

  it('AC-PP-28 credit and cashback together form one pool; Σ principal + C_eff = T (property, H-9 tolerance)', () => {
    const combined = computeRevolvingDailyInterest(input({
      purchases: [{ amount: 6000, purchaseDate: '2027-01-05' }, { amount: 4000, purchaseDate: '2027-01-20' }],
      carriedBalance: -400,
      cashbackAmount: 600,
      totalDue: 9000,
      paymentAmount: 5000
    }));
    expect(combined.carriedPrincipal).toBe(0);
    expect(combined.interest).toBe(131.07);

    const cases: Array<Partial<RevolvingDailyInterestInput>> = [
      { purchases: [{ amount: 10000, purchaseDate: '2027-01-05' }], totalDue: 10000, paymentAmount: 5000 },
      { purchases: [{ amount: 6000, purchaseDate: '2027-01-05' }, { amount: 4000, purchaseDate: '2027-01-20' }], cashbackAmount: 1000, totalDue: 9000, paymentAmount: 5000 },
      { purchases: [{ amount: 10000, purchaseDate: null }], totalDue: 10000, paymentAmount: 5000 },
      { purchases: [{ amount: 10000, purchaseDate: '2027-01-05' }], carriedBalance: 2000, totalDue: 12000, paymentAmount: 5000 },
      { purchases: [{ amount: 10000, purchaseDate: '2027-01-05' }], totalDue: 10000, paymentAmount: 1000 },
      { purchases: [{ amount: 3000, purchaseDate: '2027-01-05' }], carriedBalance: 2000, cashbackAmount: 4000, totalDue: 1000, paymentAmount: 500 },
      { purchases: [{ amount: 6000, purchaseDate: '2027-01-05' }, { amount: 4000, purchaseDate: '2027-01-20' }], carriedBalance: -1000, totalDue: 9000, paymentAmount: 5000 },
      { purchases: [{ amount: 6000.33, purchaseDate: '2027-01-05' }, { amount: 0.67, purchaseDate: '2027-01-06' }], carriedBalance: -0.5, cashbackAmount: 0.25, totalDue: 6000.25, paymentAmount: 1 }
    ];
    cases.forEach(item => {
      const result = computeRevolvingDailyInterest(input(item));
      expect(principalSum(result)).toBeCloseTo(item.totalDue as number, 2);
    });
  });

  it('AC-PP-6 payment on the next statement date: remainder term 0', () => {
    const result = computeRevolvingDailyInterest(input({
      paymentDate: S_NEXT,
      purchases: [{ amount: 10000, purchaseDate: '2027-01-05' }],
      totalDue: 10000,
      paymentAmount: 5000
    }));
    expect(result.days.remainder).toBe(0);
    // 10,000 × 51 days only
    expect(result.interest).toBe(Math.round((10000 * 51 * 0.16 / 365) * 100) / 100);
  });

  it('AC-PP-6 a purchaseDate after P (inconsistent data) contributes 0 days', () => {
    const result = computeRevolvingDailyInterest(input({
      purchases: [{ amount: 10000, purchaseDate: '2027-02-10' }],
      totalDue: 10000,
      paymentAmount: 5000
    }));
    expect(result.purchases[0].days).toBe(0);
    expect(result.interest).toBe(43.84); // only 5,000 × 20 days
  });

  it('AC-PP-6 rounding happens once for the cycle total (per-term rounding would give 0.02)', () => {
    const result = computeRevolvingDailyInterest(input({
      purchases: [{ amount: 1.25, purchaseDate: null }],
      carriedBalance: 1.25,
      totalDue: 2.5,
      paymentAmount: 2.5
    }));
    expect(result.interest).toBe(0.01);
  });

  it('AC-PP-6 does not mutate its input', () => {
    const purchases = [{ amount: 4000, purchaseDate: '2027-01-20' }, { amount: 6000, purchaseDate: '2027-01-05' }];
    const value = input({ purchases, cashbackAmount: 1000, totalDue: 9000, paymentAmount: 5000 });
    const frozen = JSON.stringify(value);
    computeRevolvingDailyInterest(value);
    expect(JSON.stringify(value)).toBe(frozen);
  });

  it('reads amounts defensively like the spend-item sum (negative / non-numeric = 0)', () => {
    const result = computeRevolvingDailyInterest(input({
      purchases: [
        { amount: -50 as number, purchaseDate: '2027-01-05' },
        { amount: 'abc' as unknown as number, purchaseDate: '2027-01-05' },
        { amount: 10000, purchaseDate: 'bad-date' }
      ],
      totalDue: 10000,
      paymentAmount: 5000
    }));
    expect(result.purchases.map(item => item.amount)).toEqual([0, 0, 10000]);
    expect(result.purchases[2].effectiveDate).toBe(S_M);
    expect(result.interest).toBe(92.05);
  });
});

describe('date helpers (component arithmetic, no time zone)', () => {
  it('AC-PP-6 counts calendar days across leap years and year ends', () => {
    expect(daysBetweenDateKeys('2028-02-25', '2028-03-05')).toBe(9);
    expect(daysBetweenDateKeys('2027-02-25', '2027-03-05')).toBe(8);
    expect(daysBetweenDateKeys('2027-12-25', '2028-01-05')).toBe(11);
    expect(daysBetweenDateKeys('2027-03-05', '2027-02-25')).toBe(0); // clamped
    expect(daysBetweenDateKeys('2027-02-30', '2027-03-05')).toBe(0); // invalid date
  });

  it('adds days and resolves the EOM-clamped statement window', () => {
    expect(addDaysToDateKey('2027-12-31', 1)).toBe('2028-01-01');
    expect(addDaysToDateKey('2028-02-28', 1)).toBe('2028-02-29');
    expect(resolveRevolvingStatementWindow(31, '2027-02')).toEqual({ statementDate: '2027-02-28', nextStatementDate: '2027-03-31' });
    expect(resolveRevolvingStatementWindow(undefined, '2027-02')).toEqual({ statementDate: '2027-02-28', nextStatementDate: '2027-03-31' });
  });
});

describe('validateRevolvingPayment (PP-4)', () => {
  const basis = {
    totalDue: 10000,
    minPaymentDue: 1000,
    statementDate: S_M,
    nextStatementDate: S_NEXT,
    today: '2027-02-10'
  };

  it('full always passes and reads nothing', () => {
    expect(validateRevolvingPayment({ ...basis, totalDue: 0 }, { action: 'full', paymentAmount: 'abc' })).toEqual({ ok: true, amount: null, date: null });
  });

  it('partial: valid at A = m and m < A < T; comma strings are accepted and round2ed', () => {
    expect(validateRevolvingPayment(basis, { action: 'partial', paymentAmount: 1000, paymentDate: P })).toEqual({ ok: true, amount: 1000, date: P });
    expect(validateRevolvingPayment(basis, { action: 'partial', paymentAmount: '5,000.004', paymentDate: P })).toEqual({ ok: true, amount: 5000, date: P });
  });

  it('minimum snapshots m and ignores any client amount (OQ-PP-11 allows 0.00)', () => {
    expect(validateRevolvingPayment(basis, { action: 'minimum', paymentAmount: 1, paymentDate: P })).toEqual({ ok: true, amount: 1000, date: P });
    expect(validateRevolvingPayment({ ...basis, totalDue: 0.04, minPaymentDue: 0 }, { action: 'minimum', paymentDate: P }))
      .toEqual({ ok: true, amount: 0, date: P });
  });

  it.each([
    ['nothing_due', { totalDue: 0 }, { action: 'partial', paymentAmount: 10, paymentDate: P }, undefined],
    ['nothing_due', { totalDue: -5 }, { action: 'minimum', paymentDate: P }, undefined],
    ['partial_unavailable', { minPaymentDue: 10000 }, { action: 'partial', paymentAmount: 5000, paymentDate: P }, undefined],
    ['partial_unavailable', { totalDue: 0.01, minPaymentDue: 0 }, { action: 'partial', paymentAmount: 0.01, paymentDate: P }, undefined],
    ['payment_amount_invalid', {}, { action: 'partial', paymentDate: P }, 'paymentAmount'],
    ['payment_amount_invalid', {}, { action: 'partial', paymentAmount: 'abc', paymentDate: P }, 'paymentAmount'],
    ['payment_amount_invalid', {}, { action: 'partial', paymentAmount: 0, paymentDate: P }, 'paymentAmount'],
    ['payment_amount_invalid', {}, { action: 'partial', paymentAmount: 0.004, paymentDate: P }, 'paymentAmount'],
    ['payment_amount_below_minimum', {}, { action: 'partial', paymentAmount: 999.99, paymentDate: P }, 'paymentAmount'],
    ['payment_amount_not_below_total', {}, { action: 'partial', paymentAmount: 10000, paymentDate: P }, 'paymentAmount'],
    ['payment_date_invalid', {}, { action: 'minimum' }, 'paymentDate'],
    ['payment_date_invalid', {}, { action: 'partial', paymentAmount: 5000, paymentDate: '2027-02-30' }, 'paymentDate'],
    ['payment_date_out_of_range', {}, { action: 'minimum', paymentDate: S_M }, 'paymentDate'],
    ['payment_date_out_of_range', { today: '2027-03-10' }, { action: 'minimum', paymentDate: '2027-02-26' }, 'paymentDate'],
    ['payment_date_in_future', {}, { action: 'minimum', paymentDate: '2027-02-11' }, 'paymentDate']
  ])('%s', (code, basisOverride, request, field) => {
    const result = validateRevolvingPayment({ ...basis, ...basisOverride }, request);
    expect(result).toEqual(field ? { ok: false, code, field } : { ok: false, code });
  });

  it('accepts P = S_M + 1 and P = S_{M+1} when today allows it', () => {
    const late = { ...basis, today: '2027-03-01' };
    expect(validateRevolvingPayment(late, { action: 'minimum', paymentDate: '2027-01-26' }).ok).toBe(true);
    expect(validateRevolvingPayment(late, { action: 'minimum', paymentDate: S_NEXT }).ok).toBe(true);
  });

  it('isPartialPaymentUnavailable uses max(m, 0.01) >= T (R4 item 8)', () => {
    expect(isPartialPaymentUnavailable(0.01, 0)).toBe(true);
    expect(isPartialPaymentUnavailable(0.04, 0)).toBe(false);
    expect(isPartialPaymentUnavailable(100, 100)).toBe(true);
  });
});

describe('basis / comparison / key helpers', () => {
  it('builds the PP-9 basis with dateMin = S_M + 1 and dateMax = min(S_{M+1}, today); preview == pure function', () => {
    const basis = buildRevolvingPaymentBasis({
      annualRate: 16,
      statementDay: 25,
      month: '2027-01',
      row: { carriedBalance: 0, cashbackAmount: 0, newSpend: 10000, totalDue: 10000, minPaymentDue: 1000 },
      purchases: [{ amount: 10000, purchaseDate: '2027-01-05' }],
      today: '2027-02-05'
    });
    expect(basis).toMatchObject({ statementDate: S_M, nextStatementDate: S_NEXT, dateMin: '2027-01-26', dateMax: '2027-02-05' });
    expect(computeRevolvingPaymentPreview(basis, 5000, P)).toMatchObject({ interest: 179.73, closingBalance: 5179.73 });
    const later = buildRevolvingPaymentBasis({ annualRate: 16, statementDay: 25, month: '2027-01', row: null, purchases: [], today: '2027-06-01' });
    expect(later).toMatchObject({ dateMax: S_NEXT, totalDue: 0, minPaymentDue: 0 });
  });

  it('compareRevolvingPaymentRequest: identical / differs (H-5, R4 item 9)', () => {
    const partial = { paymentAction: 'partial', paymentAmount: 5000, paymentDate: P };
    expect(compareRevolvingPaymentRequest(partial, { action: 'partial', paymentAmount: '5,000.00', paymentDate: P })).toBe('identical');
    expect(compareRevolvingPaymentRequest(partial, { action: 'partial', paymentAmount: 5001, paymentDate: P })).toBe('differs');
    expect(compareRevolvingPaymentRequest(partial, { action: 'partial', paymentAmount: 'abc', paymentDate: P })).toBe('differs');
    expect(compareRevolvingPaymentRequest(partial, { action: 'partial', paymentAmount: 5000, paymentDate: '2027-02-06' })).toBe('differs');
    expect(compareRevolvingPaymentRequest(partial, { action: 'minimum', paymentDate: P })).toBe('differs');
    const minimum = { paymentAction: 'minimum', paymentAmount: 1000, paymentDate: P };
    expect(compareRevolvingPaymentRequest(minimum, { action: 'minimum', paymentAmount: 1, paymentDate: P })).toBe('identical');
    expect(compareRevolvingPaymentRequest({ paymentAction: 'full' }, { action: 'full' })).toBe('identical');
    expect(compareRevolvingPaymentRequest({ paymentAction: 'full' }, { action: 'minimum', paymentDate: P })).toBe('differs');
  });

  it('omitRevolvingPaymentKeys removes the keys (not set to undefined, H-2)', () => {
    const cycle = { id: 'rc_1', paymentAction: 'partial', paymentAmount: 1, paymentDate: P, interestMethod: 'daily', cashbackAmount: 5 };
    const rest = omitRevolvingPaymentKeys(cycle);
    expect(rest).toEqual({ id: 'rc_1', paymentAction: 'partial', cashbackAmount: 5 });
    expect('paymentAmount' in rest).toBe(false);
    expect(cycle.paymentAmount).toBe(1);
  });

  it('parses amounts and formats Thai messages with server bounds', () => {
    expect(parseRevolvingPaymentAmount('1,234.567')).toBe(1234.57);
    expect(parseRevolvingPaymentAmount(true)).toBeNull();
    expect(revolvingPaymentErrorMessage('payment_amount_below_minimum', { minPaymentDue: 1000 })).toBe('ต้องไม่น้อยกว่ายอดขั้นต่ำ 1,000.00 ฿');
    expect(revolvingPaymentErrorMessage('payment_date_out_of_range', { statementDate: S_M, nextStatementDate: S_NEXT }))
      .toContain('25 ม.ค. 2570');
  });
});
