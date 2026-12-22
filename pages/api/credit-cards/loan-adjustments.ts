import crypto from 'crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { withAudit } from '../../../lib/auditedMutation';
import { assertUserId } from '../../../src/shared/utils/backend/userRequest';
import { updateUserCreditData, getUserCreditData, type CreditPlan } from '../../../src/shared/utils/backend/creditCardStore';
import { validateApiRequest } from '../../../src/shared/utils/backend/apiRequestValidation';
import { rethrowIfTransientTransactionError } from '../../../src/shared/utils/backend/mongoTransactionErrors';
import { isLoanCardType, resolvePlanStatus, PLAN_STATUS, summarisePlan, round2, toAmount } from '../../../src/shared/utils/creditCardUtils';
import { loanMathFailureStatus } from '../../../src/shared/utils/backend/loanMathFailureStatus';
import {
  getLoanPayoffAmount,
  recordLoanPayment,
  type LoanMathPlan,
  type LoanMathResult
} from '../../../src/shared/utils/loanPaymentMath';
import {
  clearLoanPaymentOverride,
  correctLoanPaymentWithOverride,
  editFutureLoanInstallmentWithOverride,
  resolveLoanPaymentOverride,
  setLoanPaymentOverride,
  withReconciledLoanTail
} from '../../../src/shared/utils/loanPaymentOverride';

type Action = 'payment' | 'correction' | 'future_edit' | 'override_set' | 'override_clear';

const OVERRIDE_NOT_SET = 'override not set';

function isAction(value: unknown): value is Action {
  return value === 'payment' || value === 'correction' || value === 'future_edit'
    || value === 'override_set' || value === 'override_clear';
}

function isOverrideAction(action: Action): action is 'override_set' | 'override_clear' {
  return action === 'override_set' || action === 'override_clear';
}

function sendMathFailure(res: NextApiResponse, result: Extract<LoanMathResult, { ok: false }>) {
  return res.status(loanMathFailureStatus(result.reason)).json({ error: result.reason });
}

async function handlePreview(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const planId = typeof req.query.planId === 'string' ? req.query.planId.trim() : '';
  const installmentInput = req.query.installmentNo;
  const payment = req.query.payment;
  const overridePayment = req.query.overridePayment;
  const overrideClear = req.query.overrideClear;
  if (!planId) return res.status(400).json({ error: 'planId is required' });
  // read-only: never updateUserCreditData, never materialises an inferred override
  const data = await getUserCreditData(userId);
  const plan = data.plans.find(item => item?.id === planId);
  if (!plan) return res.status(404).json({ error: 'plan not found' });
  const card = data.cards.find(item => item?.id === plan.cardId);
  if (!card || !isLoanCardType(card.cardType)) return res.status(409).json({ error: 'loan plan required' });
  if (plan.status === PLAN_STATUS.CANCELLED) return res.status(409).json({ error: 'plan is cancelled' });

  // override preview modes are dispatched before the payoff-summary branch, which would otherwise swallow them
  if (overrideClear !== undefined) {
    if (!resolveLoanPaymentOverride(plan, card.cardType)) return res.status(409).json({ error: OVERRIDE_NOT_SET });
    const result = clearLoanPaymentOverride(plan as LoanMathPlan);
    if (!result.ok) return sendMathFailure(res, result);
    return res.status(200).json({ preview: result.value });
  }
  if (overridePayment !== undefined) {
    const result = setLoanPaymentOverride(plan as LoanMathPlan, typeof overridePayment === 'string' ? overridePayment : undefined);
    if (!result.ok) return sendMathFailure(res, result);
    return res.status(200).json({ preview: result.value });
  }

  if (installmentInput === undefined && payment === undefined) {
    return res.status(200).json({
      payoffAmount: getLoanPayoffAmount(plan),
      nextUnpaid: summarisePlan(plan).nextUnpaid
    });
  }
  const installmentNo = Number(installmentInput);
  if (!Number.isInteger(installmentNo) || typeof payment !== 'string') {
    return res.status(400).json({ error: 'installmentNo and payment are required' });
  }
  const override = resolveLoanPaymentOverride(plan, card.cardType)?.amount ?? null;
  const result = editFutureLoanInstallmentWithOverride(plan as LoanMathPlan, installmentNo, payment, override);
  if (!result.ok) return sendMathFailure(res, result);
  return res.status(200).json({ preview: result.value });
}

async function handleUpdate(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const action = req.body?.action;
  const planId = typeof req.body?.planId === 'string' ? req.body.planId.trim() : '';
  const installmentNo = Number(req.body?.installmentNo);
  // installmentNo is required only for the three per-installment actions
  if (!isAction(action) || !planId || (!isOverrideAction(action) && !Number.isInteger(installmentNo))) {
    return res.status(400).json({ error: 'action, planId and installmentNo are required' });
  }

  const now = new Date().toISOString();
  const eventId = (prefix: string) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
  let savedPlan: CreditPlan | null = null;
  let failure: { status: number; body: Record<string, unknown> } | null = null;

  await updateUserCreditData(userId, data => {
    const index = data.plans.findIndex(item => item?.id === planId);
    if (index === -1) {
      failure = { status: 404, body: { error: 'plan not found' } };
      return data;
    }
    const existing = data.plans[index];
    const card = data.cards.find(item => item?.id === existing.cardId);
    if (!card || !isLoanCardType(card.cardType)) {
      failure = { status: 409, body: { error: 'loan plan required' } };
      return data;
    }
    if (existing.status === PLAN_STATUS.CANCELLED) {
      failure = { status: 409, body: { error: 'plan is cancelled' } };
      return data;
    }

    // resolved inside the callback so a retried transaction re-resolves against the fresh document
    const resolved = resolveLoanPaymentOverride(existing, card.cardType);
    const override = resolved?.amount ?? null;
    // P-1 R-5: every action runs on the working plan (R-12 restore → R-3 reconcile) — the plan the user is shown
    // by the read projection. Same reference as `existing` when nothing drifts or needs restoring.
    const working = withReconciledLoanTail(existing, override);

    if (action === 'override_clear' && !resolved) {
      failure = { status: 409, body: { error: OVERRIDE_NOT_SET } };
      return data;
    }

    let result: LoanMathResult;
    if (action === 'payment') {
      result = recordLoanPayment(
        working,
        installmentNo,
        req.body?.amount,
        eventId('lpe'),
        now
      );
    } else if (action === 'correction') {
      result = correctLoanPaymentWithOverride(
        working,
        installmentNo,
        req.body?.delta,
        eventId('lpc'),
        now,
        eventId('lpe'),
        override
      );
    } else if (action === 'future_edit') {
      result = editFutureLoanInstallmentWithOverride(
        working,
        installmentNo,
        req.body?.payment,
        override
      );
    } else if (action === 'override_set') {
      result = setLoanPaymentOverride(working, req.body?.payment);
    } else {
      result = clearLoanPaymentOverride(working);
    }
    if (!result.ok) {
      failure = {
        status: loanMathFailureStatus(result.reason),
        body: {
          error: result.reason,
          ...(action === 'payment' ? { payoffAmount: getLoanPayoffAmount(working) } : {})
        }
      };
      return data;
    }

    const status = resolvePlanStatus({ ...existing, schedule: result.value.schedule });
    // Both branches write an explicit key set and strip the derived payoffAmount / changedPayment
    // (derived values are never persisted), including values an older write left on the stored plan.
    const { payoffAmount: _payoff, changedPayment: _changed, ...carried } = existing;
    void _payoff;
    void _changed;
    let nextPlan: CreditPlan;
    if (isOverrideAction(action)) {
      const { monthlyPaymentOverride: _previous, ...rest } = carried;
      void _previous;
      nextPlan = {
        ...rest,
        schedule: result.value.schedule,
        monthlyPayment: result.value.monthlyPayment,
        totalInterest: result.value.totalInterest,
        totalPayable: result.value.totalPayable,
        status,
        updatedAt: now,
        // override_set stores the validated X; override_clear omits the key (never null)
        ...(action === 'override_set' ? { monthlyPaymentOverride: round2(toAmount(req.body?.payment)) } : {})
      };
    } else {
      nextPlan = {
        ...carried,
        schedule: result.value.schedule,
        loanPaymentEvents: result.value.loanPaymentEvents,
        monthlyPayment: result.value.monthlyPayment,
        totalInterest: result.value.totalInterest,
        totalPayable: result.value.totalPayable,
        status,
        updatedAt: now
      };
      // A verified legacy override is materialised by any loan write, including the first payment,
      // because that write destroys the evidence the inference needs.
      if (resolved?.source === 'inferred') nextPlan = { ...nextPlan, monthlyPaymentOverride: resolved.amount };
    }
    savedPlan = nextPlan;
    const plans = [...data.plans];
    plans[index] = nextPlan;
    return { ...data, plans };
  });

  const failureResponse = failure as { status: number; body: Record<string, unknown> } | null;
  if (failureResponse) return res.status(failureResponse.status).json(failureResponse.body);
  if (!savedPlan) throw new Error('Loan adjustment completed without a saved plan');
  return res.status(200).json({ success: true, plan: summarisePlan(savedPlan) });
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  const userId = assertUserId(req, res);
  if (!userId) return;
  if (!validateApiRequest(req, res, 'credit-cards/loan-adjustments')) return;

  try {
    if (req.method === 'GET') return await handlePreview(req, res, userId);
    if (req.method === 'POST') return await handleUpdate(req, res, userId);
  } catch (error) {
    rethrowIfTransientTransactionError(error); // a real race (E-28-style) retries instead of 500ing (fix1 §2)
    console.error('Loan adjustment API error:', error);
    return res.status(500).json({ error: 'ไม่สามารถปรับข้อมูลสินเชื่อได้' });
  }
  res.setHeader('Allow', ['GET', 'POST']);
  return res.status(405).json({ error: 'Method not allowed' });
}

export default withAudit(handler, { source: 'credit_card_loan_adjustments' });
