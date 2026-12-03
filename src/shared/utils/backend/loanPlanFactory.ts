import crypto from 'crypto';
import {
  buildSchedule,
  resolvePlanStatus,
  PLAN_STATUS,
  type validatePlanInput
} from '../creditCardUtils';
import type { CreditPlan } from './creditCardStore';

type ValidatedPlan = ReturnType<typeof validatePlanInput>['value'];

function generatePlanId(): string {
  return `ip_${crypto.randomBytes(6).toString('hex')}`;
}

export function createLoanPlan(
  value: ValidatedPlan,
  paidInstallmentNos: number[] = [],
  now = new Date().toISOString()
): CreditPlan {
  const computed = buildSchedule({ ...value, calcMethod: value.calcMethod ?? undefined });
  const paidNos = new Set(paidInstallmentNos);
  const schedule = computed.schedule.map(row => paidNos.has(row.no)
    ? { ...row, paid: true, paidAt: now, paidSource: 'backdate_setup' }
    : row);
  const loanPaymentEvents = schedule
    .filter(row => row.paid === true)
    .map(row => ({
      id: `lpe_${crypto.randomBytes(8).toString('hex')}`,
      kind: 'payment' as const,
      installmentNo: row.no,
      dueMonth: row.dueMonth,
      amount: row.payment,
      recordedAt: now
    }));
  const plan: CreditPlan = {
    id: generatePlanId(),
    cardId: value.cardId,
    itemName: value.itemName,
    totalPrice: value.totalPrice,
    months: value.months,
    startMonth: value.startMonth,
    ...(value.purchaseDate ? { purchaseDate: value.purchaseDate } : {}),
    interestMode: value.interestMode,
    manualFeePerMonth: value.manualFeePerMonth,
    annualRate: value.annualRate,
    calcMethod: value.calcMethod,
    monthlyPayment: computed.monthlyPayment,
    totalInterest: computed.totalInterest,
    totalPayable: computed.totalPayable,
    schedule,
    loanPaymentEvents,
    status: PLAN_STATUS.ONGOING,
    cancelledAt: null,
    createdAt: now,
    updatedAt: now
  };
  return { ...plan, status: resolvePlanStatus(plan) };
}
