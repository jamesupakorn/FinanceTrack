import crypto from 'crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { withAudit } from '../../../lib/auditedMutation';
import { assertUserId } from '../../../src/shared/utils/backend/userRequest';
import { updateUserCreditData, getUserCreditData, type CreditPlan } from '../../../src/shared/utils/backend/creditCardStore';
import { validateApiRequest } from '../../../src/shared/utils/backend/apiRequestValidation';
import { rethrowIfTransientTransactionError } from '../../../src/shared/utils/backend/mongoTransactionErrors';
import { isLoanCardType, resolvePlanStatus, PLAN_STATUS, summarisePlan } from '../../../src/shared/utils/creditCardUtils';
import {
  correctLoanPayment,
  editFutureLoanInstallment,
  getLoanPayoffAmount,
  recordLoanPayment,
  type LoanMathFailure,
  type LoanMathPlan,
  type LoanMathResult
} from '../../../src/shared/utils/loanPaymentMath';

type Action = 'payment' | 'correction' | 'future_edit';

function isAction(value: unknown): value is Action {
  return value === 'payment' || value === 'correction' || value === 'future_edit';
}

function failureStatus(reason: LoanMathFailure): number {
  if (reason === 'installment_not_found') return 404;
  if (reason === 'amount_invalid' || reason === 'amount_below_scheduled'
    || reason === 'amount_exceeds_payoff' || reason === 'correction_invalid') return 400;
  return 409;
}

function sendMathFailure(res: NextApiResponse, result: Extract<LoanMathResult, { ok: false }>) {
  return res.status(failureStatus(result.reason)).json({ error: result.reason });
}

async function handlePreview(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const planId = typeof req.query.planId === 'string' ? req.query.planId.trim() : '';
  const installmentInput = req.query.installmentNo;
  const payment = req.query.payment;
  if (!planId) return res.status(400).json({ error: 'planId is required' });
  const data = await getUserCreditData(userId);
  const plan = data.plans.find(item => item?.id === planId);
  if (!plan) return res.status(404).json({ error: 'plan not found' });
  const card = data.cards.find(item => item?.id === plan.cardId);
  if (!card || !isLoanCardType(card.cardType)) return res.status(409).json({ error: 'loan plan required' });
  if (plan.status === PLAN_STATUS.CANCELLED) return res.status(409).json({ error: 'plan is cancelled' });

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
  const result = editFutureLoanInstallment(plan as LoanMathPlan, installmentNo, payment);
  if (!result.ok) return sendMathFailure(res, result);
  return res.status(200).json({ preview: result.value });
}

async function handleUpdate(req: NextApiRequest, res: NextApiResponse, userId: string) {
  const action = req.body?.action;
  const planId = typeof req.body?.planId === 'string' ? req.body.planId.trim() : '';
  const installmentNo = Number(req.body?.installmentNo);
  if (!isAction(action) || !planId || !Number.isInteger(installmentNo)) {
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

    let result: LoanMathResult;
    if (action === 'payment') {
      result = recordLoanPayment(
        existing,
        installmentNo,
        req.body?.amount,
        eventId('lpe'),
        now
      );
    } else if (action === 'correction') {
      result = correctLoanPayment(
        existing,
        installmentNo,
        req.body?.delta,
        eventId('lpc'),
        now,
        eventId('lpe')
      );
    } else {
      result = editFutureLoanInstallment(
        existing,
        installmentNo,
        req.body?.payment
      );
    }
    if (!result.ok) {
      failure = {
        status: failureStatus(result.reason),
        body: {
          error: result.reason,
          ...(action === 'payment' ? { payoffAmount: getLoanPayoffAmount(existing) } : {})
        }
      };
      return data;
    }

    const nextPlan = {
      ...existing,
      ...result.value,
      status: resolvePlanStatus({ ...existing, schedule: result.value.schedule }),
      updatedAt: now
    };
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
