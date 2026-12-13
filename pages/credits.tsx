/**
 * หน้า: /credits (เส้นทางเดิม /credit-cards เป็นแค่ redirect shim ไปที่นี่ — pages/credit-cards.tsx)
 * หน้าจัดการบัตรเครดิตและแผนผ่อนชำระ แยกออกจาก shell ของ edit.js (ADR-008)
 *
 * ข้อมูลบัตร/แผนไม่ผูกกับเดือน จึงตอบสัญญา selectedMonth + triggerSave + Floating Action Bar
 * ของ edit.js ไม่ได้ หน้านี้จึงมี save model ของตัวเอง: บันทึกทันทีต่อ action พร้อม toast
 *
 * มุมมองภายใน 2 แบบ ควบคุมด้วย query string เพื่อให้ deep link และปุ่ม back ทำงาน:
 *   /credits                 → ภาพรวม
 *   /credits?card=<cardId>   → รายละเอียดบัตร (ปลายทางของลิงก์จาก ExpenseTable)
 * ปฏิทินไม่อยู่ในหน้านี้ (ADR-025) — เข้าถึงได้จากเมนู "ปฏิทิน" ของ Layout เท่านั้น
 *
 * Graphite redesign (credit-cards-graphite pass) — เต็มหน้าเปลี่ยนเป็น Tailwind แล้ว ไม่ import
 * CreditCard.module.css / CreditCardForm.module.css อีกต่อไป
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import CreditCardDashboard from '../src/frontend/components/CreditCardDashboard';
import CreditCardDetail from '../src/frontend/components/CreditCardDetail';
import Layout from '../src/frontend/components/Layout';
import CreditCardForm, { type CreditCardFormDraft } from '../src/frontend/components/CreditCardForm';
import LoanForm, { type LoanFormDraft, type LoanIdentityDraft } from '../src/frontend/components/LoanForm';
import InstallmentPlanForm, {
  type PlanSubmitOptions,
  type PlanSubmitValues,
  type ValidatedPlanValue
} from '../src/frontend/components/InstallmentPlanForm';
import { BackdatedPaidFailureDialog } from '../src/frontend/components/BackdatedInstallmentsDialog';
import LoanRateRevisionDialog, { type LoanRateRevisionSaved } from '../src/frontend/components/LoanRateRevisionDialog';
import LoanPaymentOverrideDialog, { type LoanPaymentOverrideSaved } from '../src/frontend/components/LoanPaymentOverrideDialog';
import LoanInstallmentActionDialog, {
  type LoanInstallmentAction,
  type LoanInstallmentActionRow
} from '../src/frontend/components/LoanInstallmentActionDialog';
import { Icons } from '../src/frontend/components/Icons';
import { useSession } from '../src/frontend/contexts/SessionContext';
import { creditCardAPI, expenseAPI, userSettingsAPI } from '../src/shared/utils/frontend/apiUtils';
import type { BankAccount } from '../src/shared/utils/bankAccountShape';
import { applyPaidSequentially } from '../src/shared/utils/installmentBackdate';
import { showToast } from '../src/shared/utils/frontend/toast';
import { getLoanActionErrorMessage } from '../src/shared/utils/frontend/loanActionErrors';
import { formatCurrency } from '../src/shared/utils/frontend/numberUtils';
import { formatMonthKeyTH } from '../src/shared/utils/dateUtils';
import { addMonths, buildSchedule, getCardDueMonth, getCurrentMonthKey, isLoanCardType, PLAN_STATUS, type CardType } from '../src/shared/utils/creditCardUtils';
import { getTabbableElements } from '../src/shared/utils/frontend/focusTrap';
import { useBackToClose } from '../src/shared/utils/frontend/useBackToClose';
import AddCardExpenseSheet, {
  type AddExpenseSheetMode,
  type AddExpenseSheetStep,
  type SpendDialogCard
} from '../src/frontend/components/AddCardExpenseSheet';
import type { CreditSpendItem } from '../src/shared/utils/frontend/apiUtils';
import type { CurrentCycle } from '../src/shared/utils/frontend/useRevolvingCycle';

const FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';

interface CreditCardRecord {
  id: string;
  name: string;
  bankAccountId?: string;
  color?: string;
  dueDay?: number | string;
  remainingPayable: number | string;
  availableCredit: number | string;
  revolvingDue?: number | string;
  revolvingDueMonth?: string | null;
  // รอบบิลที่ครบกำหนดในเดือนนี้ (derive ใน summariseCard ทุก GET, ไม่เก็บ) — R-2
  payableRevolvingDue?: number | string;
  payableRevolvingMonth?: string | null;
  cardType?: unknown;
}

interface InstallmentScheduleEntry {
  no: number;
  dueMonth: string;
  payment: number | string;
  principal: number | string;
  interest: number | string;
  paid?: boolean;
}

interface BackdateFailureState {
  cardId: string;
  itemName: string;
  months: number;
  requestedCount: number;
  failed: Array<{ no: number; dueMonth: string }>;
}

interface CreditPlanRecord {
  id: string;
  cardId: string;
  itemName: string;
  totalPrice: number | string;
  monthlyPayment: number | string;
  remainingPayable: number | string;
  months: number;
  status?: string;
  installmentsPaid: number;
  schedule?: InstallmentScheduleEntry[];
  installmentsRemaining?: number;
  progressPercent: number;
  [key: string]: unknown;
}

type PlanFormValues = ValidatedPlanValue;

interface RevolvingPreview {
  remaining: number;
  interest: number;
  closingBalance: number;
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void | Promise<void>;
}

interface LoanActionState {
  action: LoanInstallmentAction;
  plan: CreditPlanRecord;
  installment: LoanInstallmentActionRow;
}

interface ConfirmDialogProps extends ConfirmState {
  open: boolean;
  onCancel: () => void;
  busy: boolean;
}

/** กล่องยืนยันสำหรับ action ที่ทำลายข้อมูลหรือสร้างหนี้ — action อื่นทั้งหมดใช้ toast แทน */
function ConfirmDialog({ open, title, message, confirmLabel, onCancel, onConfirm, busy }: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) return undefined;
    triggerRef.current = typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null;
    const timer = setTimeout(() => confirmButtonRef.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCancelRef.current?.();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = getTabbableElements(dialogRef.current);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      triggerRef.current?.focus?.();
    };
  }, [open]);

  // row 22 (spec §I5): onBack = onCancel, never onConfirm (Back's target is always the dismiss path)
  useBackToClose(open, onCancel);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[110] flex items-end justify-center overflow-y-auto bg-scrim p-0 md:items-center md:p-space-5"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-lg bg-surface-3 shadow-elev-3 md:max-h-[85vh] md:max-w-sm md:rounded-lg"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="flex items-center justify-between gap-space-3 border-b border-border-subtle px-space-5 py-space-4">
          <h2 className="m-0 text-lg font-semibold text-primary">{title}</h2>
          <button
            type="button"
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-sm text-secondary hover:bg-surface-2 ${FOCUS_RING}`}
            onClick={onCancel}
            aria-label="ปิด"
          >
            <Icons.X size={18} />
          </button>
        </div>
        <div className="flex flex-col gap-space-4 overflow-y-auto px-space-5 py-space-4">
          <p className="m-0 text-sm leading-relaxed text-secondary">{message}</p>
        </div>
        <div className="flex flex-col-reverse items-stretch gap-space-3 border-t border-border-subtle px-space-5 py-space-4 md:flex-row md:items-center md:justify-end">
          <button
            type="button"
            className={`min-h-11 rounded-sm border border-border-interactive bg-surface-2 px-space-4 text-sm font-medium text-primary ${FOCUS_RING}`}
            onClick={onCancel}
          >
            ยกเลิก
          </button>
          <button
            type="button"
            ref={confirmButtonRef}
            className={`min-h-11 rounded-sm border border-neg bg-neg/10 px-space-4 text-sm font-semibold text-neg disabled:opacity-60 ${FOCUS_RING}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'กำลังดำเนินการ...' : (confirmLabel || 'ยืนยัน')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function CreditCardsPage() {
  const router = useRouter();
  const { currentUser } = useSession();

  const [cards, setCards] = useState<CreditCardRecord[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [totals, setTotals] = useState<Record<string, unknown> | null>(null);
  const [plans, setPlans] = useState<CreditPlanRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingKeys, setPendingKeys] = useState<string[]>([]);
  const pendingKeysRef = useRef<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [planCreatedNote, setPlanCreatedNote] = useState<string | null>(null);

  const [cardFormOpen, setCardFormOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<CreditCardRecord | null>(null);
  const [cardFormMode, setCardFormMode] = useState<'credit' | 'loan'>('credit');
  const [creditFormDraft, setCreditFormDraft] = useState<Partial<CreditCardFormDraft>>({});
  const [loanFormDraft, setLoanFormDraft] = useState<Partial<LoanFormDraft>>({});
  const [sharedIdentityDraft, setSharedIdentityDraft] = useState<Partial<LoanIdentityDraft>>({});
  const [cardFormInitialFocus, setCardFormInitialFocus] = useState<'first-field' | 'type'>('type');
  const cardFormOpenerRef = useRef<HTMLElement | null>(null);
  const [editingLoanPlan, setEditingLoanPlan] = useState<CreditPlanRecord | null>(null);
  const [planFormOpen, setPlanFormOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<CreditPlanRecord | null>(null);
  const [lockedCardId, setLockedCardId] = useState<string | null>(null);
  const [rateRevisionOpen, setRateRevisionOpen] = useState(false);
  const [revisingPlan, setRevisingPlan] = useState<CreditPlanRecord | null>(null);
  const [overridePlan, setOverridePlan] = useState<CreditPlanRecord | null>(null);
  const [loanAction, setLoanAction] = useState<LoanActionState | null>(null);
  // P0-1: ระหว่างตั้งค่าสินเชื่อ ขั้น 2 → ย้อนไปแก้ข้อมูลบัตร (ขั้น 1) แล้วกลับมาขั้น 2 ของบัตรเดิม
  const [planStepBackCardId, setPlanStepBackCardId] = useState<string | null>(null);
  const [expenseFlow, setExpenseFlow] = useState<{
    step: 'closed' | 'open';
    mode: AddExpenseSheetMode;
    card: SpendDialogCard | null;
    month: string;
    initialStep: AddExpenseSheetStep;
    item: CreditSpendItem | null;
  }>({ step: 'closed', mode: 'create', card: null, month: '', initialStep: 'type', item: null });
  const expenseOpenerRef = useRef<HTMLElement | null>(null);
  const [spendSaved, setSpendSaved] = useState<{ key: number; month: string | null; itemId: string | null }>({ key: 0, month: null, itemId: null });
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [backdateFailure, setBackdateFailure] = useState<BackdateFailureState | null>(null);

  const selectedCardId = typeof router.query.card === 'string' ? router.query.card : null;
  // S2 (dashboard-upcoming-click-to-view): ปลายทาง "ดู" จาก UpcomingItem ของเดชบอร์ด — ส่งต่อให้ CreditCardDetail
  // แยกวิเคราะห์เอง (parseCreditFocusKey); goTo(...) แทนที่ query ทั้งก้อนทุกครั้ง ทำให้ focus หายไปเองตอนนำทางในหน้า
  const focusParam = typeof router.query.focus === 'string' ? router.query.focus : null;

  const loadData = useCallback(async ({ silent = false }: { silent?: boolean } = {}): Promise<void> => {
    if (!currentUser?.id) return;
    if (!silent) setLoading(true);
    try {
      const [cardsResponse, plansResponse] = await Promise.all([
        creditCardAPI.getCards(),
        creditCardAPI.getPlans()
      ]);
      setCards(Array.isArray(cardsResponse?.cards) ? cardsResponse.cards : []);
      setTotals(cardsResponse?.totals || null);
      setPlans(Array.isArray(plansResponse?.plans) ? plansResponse.plans : []);
      setError(null);
    } catch (loadError) {
      console.error('Error loading credit card data:', loadError);
      const message = (loadError as { message?: string } | null)?.message;
      setError(message || 'โหลดข้อมูลบัตรเครดิตไม่สำเร็จ');
      showToast('โหลดข้อมูลบัตรเครดิตไม่สำเร็จ', 'error');
    } finally {
      setLoading(false);
    }
  }, [currentUser?.id]);

  const loadBankAccounts = useCallback(async (): Promise<void> => {
    if (!currentUser?.id) return;
    try {
      const data = await userSettingsAPI.get();
      if (!Array.isArray(data?.bankAccounts)) throw new Error('Invalid bank account response');
      setBankAccounts(data.bankAccounts);
    } catch (loadError) {
      console.warn('Could not load bank accounts for the card form:', loadError);
    }
  }, [currentUser?.id]);

  useEffect(() => {
    if (currentUser?.id) loadData();
  }, [currentUser?.id, loadData]);

  useEffect(() => {
    setBankAccounts([]);
    if (currentUser?.id) loadBankAccounts();
  }, [currentUser?.id, loadBankAccounts]);

  // ผู้ใช้อาจเพิ่งติ๊กชำระใน edit.js อีกแท็บ — โหลดใหม่เมื่อกลับมาที่หน้านี้
  useEffect(() => {
    if (!currentUser?.id) return undefined;
    const handleFocus = () => {
      loadData({ silent: true });
      loadBankAccounts();
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [currentUser?.id, loadBankAccounts, loadData]);

  const goTo = useCallback((query: Record<string, string> = {}) => {
    router.push({ pathname: '/credits', query }, undefined, { shallow: true });
  }, [router]);

  const selectedCard = useMemo(
    () => cards.find(card => card.id === selectedCardId) || null,
    [cards, selectedCardId]
  );
  const selectedCardPlans = useMemo(
    () => plans.filter(plan => plan.cardId === selectedCardId),
    [plans, selectedCardId]
  );

  useEffect(() => {
    if (!editingLoanPlan) return;
    const refreshedPlan = plans.find(plan => plan.id === editingLoanPlan.id);
    if (refreshedPlan && refreshedPlan !== editingLoanPlan) setEditingLoanPlan(refreshedPlan);
  }, [plans, editingLoanPlan]);

  // ------------------------------------------------------------- card actions

  const resetCardForm = () => {
    setCardFormOpen(false);
    setEditingCard(null);
    setEditingLoanPlan(null);
    setCardFormMode('credit');
    setCreditFormDraft({});
    setLoanFormDraft({});
    setSharedIdentityDraft({});
    setCardFormInitialFocus('type');
    cardFormOpenerRef.current = null;
  };

  const handleOpenAddCard = () => {
    cardFormOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingCard(null);
    setEditingLoanPlan(null);
    setCardFormMode('credit');
    setCreditFormDraft({});
    setLoanFormDraft({});
    setSharedIdentityDraft({});
    setCardFormInitialFocus('type');
    setCardFormOpen(true);
  };

  const handleOpenEditCard = (card: CreditCardRecord) => {
    cardFormOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingCard(card);
    setEditingLoanPlan(isLoanCardType(card.cardType)
      ? plans.find(plan => plan.cardId === card.id && plan.status === PLAN_STATUS.ONGOING)
        ?? plans.find(plan => plan.cardId === card.id)
        ?? null
      : null);
    setCardFormMode(isLoanCardType(card.cardType) ? 'loan' : 'credit');
    setCreditFormDraft({});
    setLoanFormDraft({});
    setSharedIdentityDraft({});
    setCardFormInitialFocus('first-field');
    setCardFormOpen(true);
  };

  const handleCreditTypeChange = (
    next: CardType,
    snapshot: { identity: LoanIdentityDraft; own: Partial<CreditCardFormDraft> }
  ) => {
    if (!isLoanCardType(next)) return;
    setCreditFormDraft(snapshot.own);
    setSharedIdentityDraft(snapshot.identity);
    setLoanFormDraft(previous => ({
      ...previous,
      ...snapshot.own,
      ...snapshot.identity,
      cardType: next
    }));
    setCardFormMode('loan');
    setCardFormInitialFocus('type');
  };

  const handleLoanTypeChange = (
    next: CardType,
    snapshot: { identity: LoanIdentityDraft; own: Partial<LoanFormDraft> }
  ) => {
    if (isLoanCardType(next)) return;
    setLoanFormDraft(snapshot.own);
    setSharedIdentityDraft(snapshot.identity);
    setCreditFormDraft(previous => ({
      ...previous,
      creditLimit: snapshot.own.creditLimit,
      annualRate: snapshot.own.annualRate,
      minPaymentPercent: snapshot.own.minPaymentPercent,
      statementDay: snapshot.own.statementDay,
      ...snapshot.identity,
      cardType: next
    }));
    setCardFormMode('credit');
    setCardFormInitialFocus('type');
  };

  const handleLoanInstallmentEdited = async () => {
    showToast('ปรับค่างวดและตารางผ่อนแล้ว');
    await loadData({ silent: true });
  };

  /** เปิดฟอร์มตารางผ่อน (ขั้น 2) ล็อกกับสินเชื่อใบนี้ — ใช้ทั้งตอนสร้างใหม่และปุ่ม "+ เพิ่มตารางผ่อน" ด้านหลัง tile */
  const openLoanPlanStep = (cardId: string) => {
    setEditingPlan(null);
    setLockedCardId(cardId);
    setPlanFormOpen(true);
  };

  /** แทนที่/เพิ่มบัตรจาก response ของ server ทันที เพื่อให้ขั้น 2 อ่าน cardType/ชื่อได้ก่อน reload เสร็จ */
  const upsertCardFromServer = (saved: CreditCardRecord) => {
    setCards(current => (current.some(card => card.id === saved.id)
      ? current.map(card => (card.id === saved.id ? saved : card))
      : [...current, saved]));
  };

  const handleSubmitCard = async (payload: Record<string, unknown>): Promise<void> => {
    setSubmitting(true);
    try {
      const response = await creditCardAPI.saveCard(payload);
      const saved: CreditCardRecord | null = response?.card && typeof response.card.id === 'string' ? response.card : null;

      // P0-1: บันทึกการแก้ไขจากขั้น 2 → กลับไปขั้น 2 ของบัตรเดิม ไม่มี toast (D-S3-8)
      if (planStepBackCardId && payload.id === planStepBackCardId) {
        const backCardId = planStepBackCardId;
        if (saved) upsertCardFromServer(saved);
        resetCardForm();
        setPlanStepBackCardId(null);
        openLoanPlanStep(backCardId);
        await loadData({ silent: true });
        return;
      }

      // สร้างสินเชื่อและตารางผ่อนพร้อมกัน เมื่อใช้ฟอร์มสินเชื่อรวมขั้นตอน
      if (!payload.id && saved && isLoanCardType(saved.cardType)) {
        upsertCardFromServer(saved);
        resetCardForm();
        const submittedPlan = payload.loanPlan;
        if (response?.plan && submittedPlan && typeof submittedPlan === 'object') {
          const planInput = submittedPlan as Record<string, unknown>;
          if (typeof planInput.startMonth === 'string' && typeof planInput.months === 'number') {
            const lastMonth = addMonths(planInput.startMonth, planInput.months - 1);
            setPlanCreatedNote(
              `เพิ่มเข้ารายจ่ายเดือน ${formatMonthKeyTH(planInput.startMonth)} – ${formatMonthKeyTH(lastMonth)} แล้ว`
            );
          }
          showToast('บันทึกสินเชื่อและตารางผ่อนแล้ว');
        } else {
          showToast('บันทึกสินเชื่อแล้ว · กรอกตารางผ่อนต่อ');
          openLoanPlanStep(saved.id);
        }
        await loadData({ silent: true });
        return;
      }

      const savedLoan = isLoanCardType(editingCard?.cardType ?? payload.cardType);
      resetCardForm();
      showToast(payload.id
        ? (savedLoan ? 'แก้ไขสินเชื่อแล้ว' : 'แก้ไขบัตรแล้ว')
        : 'เพิ่มบัตรแล้ว');
      await loadData({ silent: true });
    } catch (submitError) {
      const message = (submitError as { message?: string } | null)?.message;
      showToast(message || 'บันทึกบัตรไม่สำเร็จ', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseCardForm = () => {
    // P0-1: ยกเลิกการแก้ไขที่เปิดจากขั้น 2 → ยังกลับไปขั้น 2 ของบัตรเดิม (E-29)
    if (planStepBackCardId) {
      const backCardId = planStepBackCardId;
      resetCardForm();
      setPlanStepBackCardId(null);
      openLoanPlanStep(backCardId);
      return;
    }
    resetCardForm();
  };

  /** P0-1: ปุ่ม "กลับไปแก้ไขข้อมูลบัตร" ในขั้น 2 — เปิดฟอร์มบัตรเป็น "แก้ไข" ของบัตรที่สร้างแล้ว ไม่ใช่สร้างใหม่ */
  const handleEditLockedCard = () => {
    if (!lockedCardId) return;
    const lockedCard = cards.find(card => card.id === lockedCardId);
    if (!lockedCard) return;
    setPlanFormOpen(false);
    setEditingPlan(null);
    setPlanStepBackCardId(lockedCardId);
    setEditingCard(lockedCard);
    setEditingLoanPlan(null);
    setCardFormMode('loan');
    setCreditFormDraft({});
    setLoanFormDraft({});
    setSharedIdentityDraft({});
    setCardFormInitialFocus('first-field');
    cardFormOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCardFormOpen(true);
  };

  const handleDeleteCard = (card: CreditCardRecord) => {
    const isLoan = isLoanCardType(card.cardType);
    setConfirmState({
      title: isLoan ? 'ลบสินเชื่อ' : 'ลบบัตรเครดิต',
      message: isLoan
        ? `ลบสินเชื่อ ${card.name}? ตารางผ่อนที่จบแล้วหรือยกเลิกแล้วของสินเชื่อนี้จะถูกลบไปด้วย`
        : `ลบบัตร ${card.name}? แผนผ่อนที่จบแล้วหรือยกเลิกแล้วของบัตรนี้จะถูกลบไปด้วย`,
      confirmLabel: isLoan ? 'ลบสินเชื่อ' : 'ลบบัตร',
      onConfirm: async () => {
        try {
          await creditCardAPI.deleteCard(card.id);
          setConfirmState(null);
          showToast(isLoan ? 'ลบสินเชื่อแล้ว' : 'ลบบัตรแล้ว');
          if (selectedCardId === card.id) goTo({});
          await loadData({ silent: true });
        } catch (deleteError) {
          setConfirmState(null);
          const message = (deleteError as { message?: string } | null)?.message;
          showToast(
            message === 'card has active installment plans'
              ? (isLoan
                ? 'สินเชื่อนี้ยังผ่อนไม่จบ — ต้องยกเลิกตารางผ่อนหรือผ่อนให้ครบก่อน'
                : 'บัตรนี้มีแผนผ่อนที่ยังไม่จบ — ต้องยกเลิกหรือผ่อนให้ครบก่อน')
              : (message || 'ลบบัตรไม่สำเร็จ'),
            'error'
          );
        }
      }
    });
  };

  // ------------------------------------------------------------- plan actions

  // "เพิ่มรายจ่าย": sheet เดียว — ขั้นเลือกประเภทก่อน แล้วไปฟอร์มผ่อนเดิม หรือขั้นรายจ่ายธรรมดาใน sheet เดียวกัน
  // (spec-credit-card-detail-redesign §6; เดิม spec-credit-card-add-expense §5.4)
  const handleOpenAddExpense = (card: SpendDialogCard | null = null, month?: string, initialStep: AddExpenseSheetStep = 'type') => {
    if (!cards.length) {
      showToast('กรุณาเพิ่มบัตรก่อนเพิ่มรายจ่าย', 'error');
      return;
    }
    // E-23: มีแต่สินเชื่อ — ตัวเลือกบัตรใน sheet จะว่าง จึงไม่เปิด
    if (!cards.some(item => !isLoanCardType(item.cardType))) {
      showToast('กรุณาเพิ่มบัตรเครดิตก่อนเพิ่มรายจ่าย', 'error');
      return;
    }
    const active = document.activeElement;
    expenseOpenerRef.current = active instanceof HTMLElement ? active : null;
    setExpenseFlow({ step: 'open', mode: 'create', card, month: month || getCurrentMonthKey(), initialStep, item: null });
  };

  // แก้ไขรายการไม่ผ่อนจากเมนู ⋯ ของแถว: เปิด sheet โหมด edit (ไม่มีฟอร์ม inline อีกแล้ว)
  const handleOpenEditSpendItem = (item: CreditSpendItem, card: SpendDialogCard) => {
    const active = document.activeElement;
    expenseOpenerRef.current = active instanceof HTMLElement ? active : null;
    setExpenseFlow({ step: 'open', mode: 'edit', card, month: item.month, initialStep: 'spend', item });
  };

  const restoreExpenseOpener = () => {
    const opener = expenseOpenerRef.current;
    expenseOpenerRef.current = null;
    if (opener && opener.isConnected) { opener.focus(); return; }
    // opener หายไปแล้ว → ปุ่ม "เพิ่มรายจ่าย" หลักของหน้า (dashboard / detail) ตัวที่มองเห็นอยู่ (§5.5, S-13)
    const fallback = Array.from(document.querySelectorAll<HTMLElement>('[data-add-expense-fallback]'))
      .find(element => element.getClientRects().length > 0);
    fallback?.focus();
  };

  const handleCancelExpenseFlow = () => {
    setExpenseFlow(prev => ({ ...prev, step: 'closed' }));
    restoreExpenseOpener();
  };

  const handleChooseInstallment = () => {
    // คืน focus ให้ opener ก่อนเปิดฟอร์ม เพื่อให้ฟอร์มจับ activeElement ที่ถูกต้อง (V6)
    restoreExpenseOpener();
    setEditingPlan(null);
    setLockedCardId(expenseFlow.card?.id || null);
    setPlanFormOpen(true);
    setExpenseFlow(prev => ({ ...prev, step: 'closed' }));
  };

  const handleSpendSaved = async (item: CreditSpendItem): Promise<void> => {
    const savedMode = expenseFlow.mode;
    setExpenseFlow(prev => ({ ...prev, step: 'closed' }));
    restoreExpenseOpener();
    // ยอดรวม/รายการมาจากเซิร์ฟเวอร์เท่านั้น — refetch หลังบันทึก ไม่มี optimistic UI
    await loadData({ silent: true });
    if (savedMode === 'create') {
      setPlanCreatedNote(`เพิ่มรายการ ${item.name} เข้ารอบบิล ${formatMonthKeyTH(item.month)} แล้ว`);
    }
    setSpendSaved(prev => ({ key: prev.key + 1, month: item.month, itemId: item.id }));
    if (savedMode === 'edit') {
      showToast(`บันทึกรายการแล้ว · รอบบิล ${formatMonthKeyTH(item.month)}`);
    } else {
      showToast(selectedCardId
        ? `เพิ่มรายจ่ายแล้ว · รอบบิล ${formatMonthKeyTH(item.month)}`
        : 'เพิ่มรายจ่ายแล้ว');
    }
  };

  const handleOpenEditPlan = (plan: CreditPlanRecord) => {
    setEditingPlan(plan);
    setLockedCardId(plan.cardId);
    setPlanFormOpen(true);
  };

  // ------------------------------------------------------- loan rate revision (S4)

  const handleOpenReviseRate = (plan: CreditPlanRecord) => {
    setRevisingPlan(plan);
    setRateRevisionOpen(true);
  };

  const handleCloseReviseRate = () => {
    setRateRevisionOpen(false);
    setRevisingPlan(null);
  };

  /** ตาราง/อัตราใหม่มาจาก server เท่านั้น — refetch แล้วคืน focus ให้ปุ่มเปิด (ปุ่มอาจถูก render ใหม่ระหว่าง refetch) */
  const handleRateRevised = async ({ effectiveMonth, newPayment }: LoanRateRevisionSaved): Promise<void> => {
    handleCloseReviseRate();
    showToast(`ปรับอัตราดอกเบี้ยแล้ว · ค่างวดใหม่ ${formatCurrency(newPayment)} ฿ ตั้งแต่ ${formatMonthKeyTH(effectiveMonth)}`);
    await loadData({ silent: true });
    document.querySelector<HTMLElement>('[data-loan-rate-revise-trigger]')?.focus();
  };

  // ------------------------------------------------------- loan custom installment (BR-CC-044)

  const handleOpenPaymentOverride = (plan: CreditPlanRecord) => {
    setOverridePlan(plan);
  };

  const handleClosePaymentOverride = () => {
    setOverridePlan(null);
  };

  /** ตารางใหม่มาจาก server เท่านั้น — refetch แล้วคืน focus ให้ปุ่มเปิด (เหมือน handleRateRevised) */
  const handlePaymentOverrideSaved = async ({ cleared, payment }: LoanPaymentOverrideSaved): Promise<void> => {
    handleClosePaymentOverride();
    showToast(cleared || payment === null
      ? 'กลับไปใช้ค่างวดที่ระบบคำนวณแล้ว'
      : `บันทึกค่างวดแล้ว · ${formatCurrency(payment)} ฿ ต่องวด`);
    await loadData({ silent: true });
    document.querySelector<HTMLElement>('[data-loan-override-trigger]')?.focus();
  };

  const handleOpenLoanAction = (
    planId: string,
    installment: LoanInstallmentActionRow,
    action: LoanInstallmentAction
  ) => {
    const plan = plans.find(item => item.id === planId);
    if (plan) setLoanAction({ plan, installment, action });
  };

  const handleLoanActionSaved = async (_savedPlan: unknown, action: LoanInstallmentAction) => {
    setLoanAction(null);
    showToast(action === 'payment'
      ? 'บันทึกยอดชำระสินเชื่อแล้ว'
      : 'แก้ไขยอดชำระย้อนหลังแล้ว');
    await loadData({ silent: true });
  };

  const handleSubmitPlan = async (values: PlanSubmitValues, options?: PlanSubmitOptions): Promise<void> => {
    setSubmitting(true);
    try {
      if (editingPlan) {
        await creditCardAPI.updatePlan(
          editingPlan.id,
          values,
          options?.monthlyPaymentOverride !== undefined ? { monthlyPaymentOverride: options.monthlyPaymentOverride } : undefined
        );
        showToast('แก้ไขแผนผ่อนแล้ว');
      } else {
        if (!('startMonth' in values) || !('months' in values)) {
          throw new Error('Invalid plan submission');
        }
        const planValues: PlanFormValues = values;
        setBackdateFailure(null);
        const created = await creditCardAPI.createPlan(
          planValues,
          options?.monthlyPaymentOverride !== undefined ? { monthlyPaymentOverride: options.monthlyPaymentOverride } : undefined
        );
        const paidNos = options?.paidInstallmentNos ?? [];
        const serverSchedule: InstallmentScheduleEntry[] = Array.isArray(created?.plan?.schedule)
          ? created.plan.schedule
          : [];
        // สินเชื่อที่ตั้งค่างวดสูงกว่าที่คำนวณอาจปิดก่อนครบ months (BR-CC-044) — ใช้เดือนของแถวสุดท้ายจาก server ก่อน
        const serverLastDueMonth = serverSchedule[serverSchedule.length - 1]?.dueMonth;
        const lastMonth = serverLastDueMonth || addMonths(planValues.startMonth, planValues.months - 1);
        // ตารางรายจ่ายวางงวดไว้ในเดือนที่ครบกำหนด (spec-credit-card-due-month-placement DP-1/DP-5)
        // ไม่พบบัตร => ข้อความเดิม (เดือนรอบบิล)
        // GET /api/credit-cards ส่ง statementDay มาด้วย (summariseCard spread การ์ดทั้งใบ) แต่ type ในหน้านี้ไม่ได้ประกาศไว้
        const planCard = cards.find(card => card.id === planValues.cardId) as
          (CreditCardRecord & { statementDay?: number | string | null }) | undefined;
        const firstTableMonth = planCard ? getCardDueMonth(planCard, planValues.startMonth) : planValues.startMonth;
        const lastTableMonth = planCard ? getCardDueMonth(planCard, lastMonth) : lastMonth;
        setPlanCreatedNote(
          `เพิ่มเข้ารายจ่ายเดือน ${formatMonthKeyTH(firstTableMonth)} – ${formatMonthKeyTH(lastTableMonth)} แล้ว`
        );
        if (paidNos.length === 0) {
          showToast('เพิ่มแผนผ่อนชำระแล้ว');
        } else {
          const selectedRows = paidNos.map(no => serverSchedule.find(row => row.no === no));
          const missingNos = paidNos.filter((no, index) => !selectedRows[index]);
          const rowsToMark = selectedRows
            .filter((row): row is InstallmentScheduleEntry => Boolean(row))
            .map(({ no, dueMonth }) => ({ no, dueMonth }));
          const result = await applyPaidSequentially(
            created?.plan?.id ?? '',
            rowsToMark,
            expenseAPI.setPaid,
            options?.onProgress
          );
          let failedNos = [...new Set([...result.failedNos, ...missingNos])].sort((a, b) => a - b);
          let reconciledPlan: CreditPlanRecord | undefined;

          if (failedNos.length > 0) {
            try {
              const response = await creditCardAPI.getPlans({ cardId: planValues.cardId });
              reconciledPlan = Array.isArray(response?.plans)
                ? response.plans.find((plan: CreditPlanRecord) => plan.id === created?.plan?.id)
                : undefined;
              if (reconciledPlan) {
                const persistedSchedule = Array.isArray(reconciledPlan.schedule) ? reconciledPlan.schedule : [];
                failedNos = failedNos.filter(no => persistedSchedule.find(row => row.no === no)?.paid !== true);
              }
            } catch (reconcileError) {
              console.error('Failed to reconcile backdated installment payments:', reconcileError);
            }
          }

          const fallbackSchedule = buildSchedule({
            ...planValues,
            calcMethod: planValues.calcMethod ?? undefined
          }).schedule;
          const failed = failedNos.map(no => ({
            no,
            dueMonth: serverSchedule.find(row => row.no === no)?.dueMonth
              ?? fallbackSchedule.find(row => row.no === no)?.dueMonth
              ?? ''
          }));
          const completed = reconciledPlan
            ? reconciledPlan.status === PLAN_STATUS.COMPLETED
            : failed.length === 0 && result.succeededNos.length === serverSchedule.length && serverSchedule.length > 0;

          if (failed.length > 0) {
            showToast(`เพิ่มแผนผ่อนชำระแล้ว แต่บันทึกชำระไม่สำเร็จ ${failed.length} งวด`, 'error');
            setBackdateFailure({
              cardId: planValues.cardId,
              itemName: planValues.itemName,
              months: planValues.months,
              requestedCount: paidNos.length,
              failed
            });
          } else if (completed) {
            showToast('เพิ่มแผนผ่อนชำระแล้ว · ผ่อนครบแล้ว 🎉');
          } else {
            showToast(`เพิ่มแผนผ่อนชำระแล้ว · บันทึกชำระแล้ว ${paidNos.length} งวด`);
          }
        }
      }
      setPlanFormOpen(false);
      setEditingPlan(null);
      setLockedCardId(null);
      await loadData({ silent: true });
    } catch (submitError) {
      // BR-CC-044 / I-6: a submission that carried an override maps the server's reason code
      // through the same Thai text as the per-row editor, instead of the raw code/message.
      if (options?.monthlyPaymentOverride !== undefined) {
        showToast(getLoanActionErrorMessage(submitError, 'future_edit'), 'error');
      } else {
        const message = (submitError as { message?: string } | null)?.message;
        showToast(message || 'บันทึกแผนผ่อนไม่สำเร็จ', 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelPlan = (plan: CreditPlanRecord) => {
    setConfirmState({
      title: 'ยกเลิกแผนผ่อน',
      message: `ยกเลิกแผนผ่อน ${plan.itemName}? งวดที่ชำระแล้ว ${plan.installmentsPaid} งวดจะยังคงอยู่ในประวัติ ส่วนงวดที่เหลือจะถูกนำออกจากรายจ่ายเดือนถัดไป`,
      confirmLabel: 'ยืนยันยกเลิกแผน',
      onConfirm: async () => {
        try {
          await creditCardAPI.cancelPlan(plan.id);
          setConfirmState(null);
          showToast('ยกเลิกแผนผ่อนแล้ว');
          await loadData({ silent: true });
        } catch (cancelError) {
          setConfirmState(null);
          const message = (cancelError as { message?: string } | null)?.message;
          showToast(message || 'ยกเลิกแผนไม่สำเร็จ', 'error');
        }
      }
    });
  };

  const handleDeletePlan = (plan: CreditPlanRecord) => {
    setConfirmState({
      title: 'ลบแผนผ่อน',
      message: `ลบแผนผ่อน ${plan.itemName} ออกถาวร?`,
      confirmLabel: 'ลบแผน',
      onConfirm: async () => {
        try {
          await creditCardAPI.deletePlan(plan.id);
          setConfirmState(null);
          showToast('ลบแผนผ่อนแล้ว');
          await loadData({ silent: true });
        } catch (deleteError) {
          setConfirmState(null);
          const message = (deleteError as { message?: string } | null)?.message;
          showToast(
            message === 'plan has paid installments — cancel it instead'
              ? 'ลบไม่ได้เพราะมีงวดที่ชำระแล้ว — ให้ยกเลิกแผนแทน'
              : (message || 'ลบแผนไม่สำเร็จ'),
            'error'
          );
        }
      }
    });
  };

  // ------------------------------------------------------- revolving actions

  /**
   * จ่ายขั้นต่ำต้องยืนยันก่อน เพราะมันสร้างหนี้ยกไปเดือนหน้าพร้อมดอกเบี้ย
   * (จ่ายเต็มไม่ต้องยืนยัน เพราะย้อนกลับได้ใน 1 แตะ)
   */
  const handleConfirmMinimum = useCallback(({ card, cycle, onConfirm }: {
    card?: { name?: string } | null;
    cycle?: CurrentCycle | null;
    onConfirm?: () => void | Promise<void>;
  }) => {
    // ตัวเลขทุกตัวมาจาก minimumPreview ที่ server คำนวณให้ — หน้านี้ไม่คำนวณเงินเอง
    const preview = cycle?.minimumPreview || { remaining: 0, interest: 0, closingBalance: 0 };
    setConfirmState({
      title: `จ่ายขั้นต่ำ · ${card?.name || ''}`.trim(),
      message: `จ่าย ${formatCurrency(cycle?.minPaymentDue ?? 0)} ฿ วันนี้ · ยอด ${formatCurrency(preview.remaining)} ฿ จะถูกยกไปเดือนหน้าพร้อมดอกเบี้ย ${formatCurrency(preview.interest)} ฿ (รวม ${formatCurrency(preview.closingBalance)} ฿)`,
      confirmLabel: 'ยืนยันจ่ายขั้นต่ำ',
      onConfirm: async () => {
        setConfirmState(null);
        await onConfirm?.();
      }
    });
  }, []);

  /** ติ๊กชำระแบบ optimistic — ล้มเหลวแล้วย้อนสถานะกลับพร้อม toast */
  const handleToggleInstallment = async (planId: string, installmentNo: number, paid: boolean, pendingKey: string): Promise<void> => {
    if (pendingKeysRef.current.has(pendingKey)) return;
    pendingKeysRef.current.add(pendingKey);
    setPendingKeys(keys => [...keys, pendingKey]);
    const applyPaid = (nextPaid: boolean) => setPlans(currentPlans => currentPlans.map(plan => {
      if (plan.id !== planId) return plan;
      const schedule = (Array.isArray(plan.schedule) ? plan.schedule : [])
        .map(row => (row.no === installmentNo ? { ...row, paid: nextPaid } : row));
      const installmentsPaid = schedule.filter(row => row.paid === true).length;
      return {
        ...plan,
        schedule,
        installmentsPaid,
        installmentsRemaining: Math.max(0, plan.months - installmentsPaid),
        progressPercent: plan.months > 0 ? Math.round((installmentsPaid / plan.months) * 10000) / 100 : 0
      };
    }));
    applyPaid(paid);

    try {
      const response = await creditCardAPI.setInstallmentPaid(planId, installmentNo, paid);
      if (response?.plan?.status === PLAN_STATUS.COMPLETED) {
        showToast('ผ่อนครบแล้ว 🎉');
      } else {
        showToast('อัปเดตสถานะงวดแล้ว');
      }
      await loadData({ silent: true });
    } catch (error) {
      applyPaid(!paid);
      const message = (error as { message?: string } | null)?.message;
      showToast(message || 'อัปเดตสถานะงวดไม่สำเร็จ', 'error');
    } finally {
      pendingKeysRef.current.delete(pendingKey);
      setPendingKeys(keys => keys.filter(key => key !== pendingKey));
    }
  };

  return (
    <Layout
      activeNav="credits"
      title="บัตร & สินเชื่อ"
      headerActions={(
        <button
          type="button"
          className={`inline-flex min-h-11 items-center justify-center gap-space-2 rounded-sm bg-accent px-space-4 text-sm font-medium text-on-accent transition-colors duration-fast ease-graphite hover:opacity-90 ${FOCUS_RING}`}
          onClick={handleOpenAddCard}
        >
          <Icons.Plus size={16} /> <span>เพิ่มบัตร / สินเชื่อ</span>
        </button>
      )}
      onCalendarClose={({ changed }: { changed?: boolean } = {}) => { if (changed) loadData({ silent: true }); }}
    >
      <div className="flex flex-col gap-space-5">
        {selectedCardId ? (
          <CreditCardDetail
            card={selectedCard}
            plans={selectedCardPlans}
            pendingKeys={pendingKeys}
            focusKey={focusParam}
            onBack={() => goTo({})}
            onEditCard={handleOpenEditCard}
            onDeleteCard={handleDeleteCard}
            onAddPlanForCard={(card, month) => handleOpenAddExpense(card, month)}
            onAddSpendForCard={(card, month) => handleOpenAddExpense(card, month, 'spend')}
            onEditSpendItem={handleOpenEditSpendItem}
            spendRefreshKey={spendSaved.key}
            spendSavedMonth={spendSaved.month}
            spendSavedItemId={spendSaved.itemId}
            onRenamePlan={handleOpenEditPlan}
            onEditPlan={handleOpenEditPlan}
            onReviseRate={handleOpenReviseRate}
            onEditPaymentOverride={handleOpenPaymentOverride}
            onCancelPlan={handleCancelPlan}
            onDeletePlan={handleDeletePlan}
            onToggleInstallment={handleToggleInstallment}
            onLoanAction={handleOpenLoanAction}
            onConfirmMinimum={handleConfirmMinimum}
            onRevolvingChanged={() => loadData({ silent: true })}
          />
        ) : (
          <CreditCardDashboard
            cards={cards}
            totals={totals}
            plans={plans}
            loading={loading}
            error={error}
            planCreatedNote={planCreatedNote}
            onRetry={() => loadData()}
            onAddCard={handleOpenAddCard}
            onEditCard={handleOpenEditCard}
            onDeleteCard={handleDeleteCard}
            onAddPlan={() => handleOpenAddExpense(null)}
            onAddPlanForCard={(card) => {
              // สินเชื่อ: ปุ่ม "+ เพิ่มตารางผ่อน" ด้านหลัง tile → ขั้น 2 ตรง ๆ; บัตรเครดิต: sheet เพิ่มรายจ่ายเดิม
              if (card && isLoanCardType(card.cardType)) openLoanPlanStep(card.id);
              else handleOpenAddExpense(card);
            }}
            onOpenCard={(cardId: string) => goTo({ card: cardId })}
          />
        )}

        {cardFormMode === 'credit' ? (
          <CreditCardForm
            key="credit-card-form"
            open={cardFormOpen}
            card={editingCard}
            existingCards={cards}
            bankAccounts={bankAccounts}
            submitting={submitting}
            initialDraft={{ ...creditFormDraft, ...sharedIdentityDraft }}
            initialFocus={cardFormInitialFocus}
            returnFocusTo={cardFormOpenerRef.current}
            onCardTypeChange={handleCreditTypeChange}
            onClose={handleCloseCardForm}
            onSubmit={handleSubmitCard}
          />
        ) : (
          <LoanForm
            key="loan-form"
            open={cardFormOpen}
            card={editingCard}
            plan={editingLoanPlan ? {
              id: editingLoanPlan.id,
              itemName: editingLoanPlan.itemName,
              status: editingLoanPlan.status || PLAN_STATUS.ONGOING,
              schedule: Array.isArray(editingLoanPlan.schedule) ? editingLoanPlan.schedule : [],
              nextUnpaid: editingLoanPlan.schedule?.find(row => row.paid !== true)
                ? { no: editingLoanPlan.schedule.find(row => row.paid !== true)!.no }
                : null
            } : null}
            existingCards={cards}
            bankAccounts={bankAccounts}
            submitting={submitting}
            initialDraft={{ ...loanFormDraft, ...sharedIdentityDraft }}
            initialFocus={cardFormInitialFocus}
            returnFocusTo={cardFormOpenerRef.current}
            onCardTypeChange={handleLoanTypeChange}
            onClose={handleCloseCardForm}
            onSubmit={handleSubmitCard}
            onInstallmentEdited={handleLoanInstallmentEdited}
          />
        )}

        <AddCardExpenseSheet
          open={expenseFlow.step === 'open'}
          mode={expenseFlow.mode}
          cards={cards as Array<CreditCardRecord & Pick<SpendDialogCard, 'statementDay' | 'cardType'>>}
          card={expenseFlow.card}
          month={expenseFlow.month}
          item={expenseFlow.item}
          initialStep={expenseFlow.initialStep}
          onChooseInstallment={handleChooseInstallment}
          onCancel={handleCancelExpenseFlow}
          onSaved={handleSpendSaved}
        />

        <InstallmentPlanForm
          open={planFormOpen}
          plan={editingPlan}
          cards={cards}
          lockedCardId={lockedCardId}
          submitting={submitting}
          onClose={() => { setPlanFormOpen(false); setEditingPlan(null); setLockedCardId(null); }}
          onSubmit={handleSubmitPlan}
          onEditLockedCard={!editingPlan && isLoanCardType(cards.find(card => card.id === lockedCardId)?.cardType)
            ? handleEditLockedCard
            : undefined}
        />

        <LoanRateRevisionDialog
          open={rateRevisionOpen}
          plan={revisingPlan}
          cardName={cards.find(card => card.id === revisingPlan?.cardId)?.name}
          cardType={cards.find(card => card.id === revisingPlan?.cardId)?.cardType}
          onClose={handleCloseReviseRate}
          onSaved={handleRateRevised}
        />

        <LoanPaymentOverrideDialog
          open={Boolean(overridePlan)}
          plan={overridePlan}
          cardName={cards.find(card => card.id === overridePlan?.cardId)?.name}
          cardType={cards.find(card => card.id === overridePlan?.cardId)?.cardType}
          onClose={handleClosePaymentOverride}
          onSaved={handlePaymentOverrideSaved}
        />

        <LoanInstallmentActionDialog
          open={Boolean(loanAction)}
          action={loanAction?.action ?? 'payment'}
          plan={loanAction?.plan ?? null}
          installment={loanAction?.installment ?? null}
          onClose={() => setLoanAction(null)}
          onSaved={handleLoanActionSaved}
        />

        <ConfirmDialog
          open={Boolean(confirmState)}
          title={confirmState?.title || ''}
          message={confirmState?.message || ''}
          confirmLabel={confirmState?.confirmLabel || ''}
          onCancel={() => setConfirmState(null)}
          onConfirm={confirmState?.onConfirm || (() => undefined)}
          busy={false}
        />
        <BackdatedPaidFailureDialog
          open={Boolean(backdateFailure)}
          itemName={backdateFailure?.itemName ?? ''}
          months={backdateFailure?.months ?? 0}
          requestedCount={backdateFailure?.requestedCount ?? 0}
          failed={backdateFailure?.failed ?? []}
          onClose={() => setBackdateFailure(null)}
          onGoToCard={() => {
            const cardId = backdateFailure?.cardId;
            setBackdateFailure(null);
            if (cardId && selectedCardId !== cardId) goTo({ card: cardId });
          }}
        />
      </div>
    </Layout>
  );
}