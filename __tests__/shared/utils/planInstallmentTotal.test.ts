/** @jest-environment node */
// getPlanInstallmentTotal (spec.md §5, AC-EC-7/7b/7c): schedule-length first, `months` only as fallback.
import { getPlanInstallmentTotal } from '../../../src/shared/utils/creditCardBasics';
import { getPlanInstallmentTotal as viaBarrel } from '../../../src/shared/utils/creditCardUtils';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ no: i + 1 }));

describe('getPlanInstallmentTotal', () => {
  test('shortened schedule wins over months', () => {
    expect(getPlanInstallmentTotal({ schedule: rows(5), months: 12 })).toBe(5);
  });

  test('schedule.length === months → months (byte-identical to the old label)', () => {
    expect(getPlanInstallmentTotal({ schedule: rows(12), months: 12 })).toBe(12);
  });

  test('empty / missing / non-array schedule falls back to Number(months)', () => {
    expect(getPlanInstallmentTotal({ schedule: [], months: 12 })).toBe(12);
    expect(getPlanInstallmentTotal({ months: 10 })).toBe(10);
    expect(getPlanInstallmentTotal({ schedule: 'x', months: 6 })).toBe(6);
    expect(getPlanInstallmentTotal({ schedule: null, months: '24' })).toBe(24);
  });

  test('no schedule and no usable months → 0', () => {
    expect(getPlanInstallmentTotal({})).toBe(0);
    expect(getPlanInstallmentTotal({ months: 'abc' })).toBe(0);
  });

  test('is re-exported from the creditCardUtils barrel', () => {
    expect(viaBarrel).toBe(getPlanInstallmentTotal);
  });
});
