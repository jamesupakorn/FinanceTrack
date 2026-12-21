// Test helper for revolving partial payment (spec PP-4): minimum/partial need a payment date P with
// S_M < P <= min(S_{M+1}, today Asia/Bangkok). Route tests run against the real clock, so this picks a
// card statementDay and billing month M whose window contains today AND tomorrow, so "today" is a valid
// date and "tomorrow" is rejected as payment_date_in_future (never as out of range).
//   today's day <= 14 -> statementDay 25, M = previous month (S_M = prev-25 < today < cur-25)
//   today's day >= 15 -> statementDay 5,  M = current month  (S_M = cur-05 < today < next-05)
// dueDay is always after statementDay, so the card due-month offset is 0 (table month = cycle month).
import { addMonths, resolveStatementCutoffDate } from '../../src/shared/utils/creditCardBasics';
import { addDaysToDateKey } from '../../src/shared/utils/revolvingDailyInterest';
import { toBangkokDateKey } from '../../src/shared/utils/savingsLedger';

export type OpenRevolvingCycle = {
  today: string;
  tomorrow: string;
  month: string;
  statementDay: number;
  dueDay: number;
  statementDate: string;
  nextStatementDate: string;
};

export function openCycleForToday(now: Date = new Date()): OpenRevolvingCycle {
  const today = toBangkokDateKey(now) as string;
  const currentMonth = today.slice(0, 7);
  const day = Number(today.slice(8, 10));
  const early = day <= 14;
  const statementDay = early ? 25 : 5;
  const month = early ? addMonths(currentMonth, -1) : currentMonth;
  return {
    today,
    tomorrow: addDaysToDateKey(today, 1) as string,
    month,
    statementDay,
    dueDay: early ? 28 : 20,
    statementDate: resolveStatementCutoffDate(statementDay, month) as string,
    nextStatementDate: resolveStatementCutoffDate(statementDay, addMonths(month, 1)) as string
  };
}
