import type { LoanMathFailure } from '../loanPaymentMath';

/**
 * Maps a `LoanMathFailure` reason to its HTTP status. Moved verbatim from the private
 * `failureStatus` in `pages/api/credit-cards/loan-adjustments.ts` (I-2, ADR-038) so that both
 * `loan-adjustments.ts` and `pages/api/credit-cards/plans.ts` share one copy.
 */
export function loanMathFailureStatus(reason: LoanMathFailure): number {
  if (reason === 'installment_not_found') return 404;
  if (reason === 'amount_invalid' || reason === 'amount_below_scheduled'
    || reason === 'amount_exceeds_payoff' || reason === 'correction_invalid') return 400;
  return 409;
}
