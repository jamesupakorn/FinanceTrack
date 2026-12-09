import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import BudgetHealthPanel from '../../src/frontend/components/BudgetHealthPanel';
import { DEFAULT_BUDGET_THRESHOLDS, getMonthlySummaryModel } from '../../src/shared/utils/frontend/monthlySummary';

type MonthlySummaryModel = ReturnType<typeof getMonthlySummaryModel>;
const mockConfirmTransfer = () => jest.fn<() => void>();

// Plain object fixtures shaped like getMonthlySummaryModel()'s real return value, run through the
// real (unmocked) evaluateBudgetHealth() — no jest.mock() anywhere in this file (AC-3). Ratios are
// picked relative to DEFAULT_BUDGET_THRESHOLDS so each fixture lands in a known status bucket
// (classifyMaxUsage/classifyMinUsage in monthlySummary.ts): usage < 0.8 => 'ok', usage >= 1 (min) =>
// 'on-target'.
function buildModel(overrides: Partial<MonthlySummaryModel> = {}): MonthlySummaryModel {
  const base: MonthlySummaryModel = {
    month: '2026-09',
    year: '2026',
    totalIncome: 40000,
    generalExpense: 8000,
    dailyExpense: 2000,
    savings: 10000,
    creditCard: 1000,
    creditCardInstallment: 0,
    creditCardRevolving: 0,
    totalOutflow: 21000,
    netCashFlow: 19000,
    transferableSavings: 5000,
    unpaid: { general: 0, creditCard: 0, total: 0 },
    taxAccumulated: 0,
    hasIncome: true,
    ratios: {
      generalExpense: 20,
      dailyExpense: 5,
      savings: 25,
      creditCard: 2.5,
      netCashFlow: 47.5,
      transferableSavings: 12.5
    }
  };
  return { ...base, ...overrides };
}

function buildHealthyModel(): MonthlySummaryModel {
  return buildModel({
    generalExpense: 8000, // 20% of 40000, threshold 50 -> usage 0.4 -> ok
    dailyExpense: 2000,   // 5%, threshold 15 -> usage 0.33 -> ok
    savings: 10000,      // 25%, threshold 20 -> usage 1.25 -> on-target
    creditCard: 1000,    // 2.5%, threshold 15 -> usage 0.16 -> ok
    transferableSavings: 5000,
    ratios: {
      generalExpense: 20,
      dailyExpense: 5,
      savings: 25,
      creditCard: 2.5,
      netCashFlow: 47.5,
      transferableSavings: 12.5
    }
  });
}

function buildAttentionModel(): MonthlySummaryModel {
  return buildModel({
    generalExpense: 24000, // 60%, threshold 50 -> usage 1.2 -> critical (attention)
    dailyExpense: 3000,    // ok
    savings: 2000,         // 5%, threshold 20 -> usage 0.25 -> below-target (attention)
    creditCard: 1000,      // ok
    transferableSavings: 0,
    ratios: {
      generalExpense: 60,
      dailyExpense: 7.5,
      savings: 5,
      creditCard: 2.5,
      netCashFlow: 32.5,
      transferableSavings: 0
    }
  });
}

function buildUnavailableModel(): MonthlySummaryModel {
  return buildModel({ hasIncome: false, ratios: null });
}

// Precedent: __tests__/components/CreditCardDetailLayout.test.tsx's setViewport() — matches the
// isMobileView idiom's own window.innerWidth + window.matchMedia(addEventListener) read pattern.
function setViewport(mobile: boolean) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: mobile ? 390 : 1280 });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: mobile, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false
    })
  });
}

describe('BudgetHealthPanel', () => {
  // jsdom in this project does not implement window.matchMedia at all (confirmed: jest.setup.ts has
  // no polyfill), unlike the architecture review's assumption. BudgetHealthPanel's new isMobileView
  // effect (AC-FOLD-1/2/3) calls window.matchMedia on every mount, so every test in this file —
  // including the pre-existing ones — needs a working stub or they'd throw "not a function". Default
  // to desktop (`matches: false`) so every pre-existing case keeps exercising the unchanged md/lg
  // path exactly as before; only the new mobile-tier describe block below overrides this to mobile.
  beforeEach(() => {
    setViewport(false);
  });

  describe('unavailable state', () => {
    it('renders the rollup message as trailing text and inside the content, with no BudgetRows and no transfer action', () => {
      render(
        <BudgetHealthPanel
          model={buildUnavailableModel()}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      const toggle = screen.getByRole('button', { name: /สุขภาพงบประมาณ/ });
      expect(toggle).toHaveTextContent('ยังไม่มีข้อมูลรายรับสำหรับเดือนนี้');
      expect(screen.getAllByText('ยังไม่มีข้อมูลรายรับสำหรับเดือนนี้').length).toBeGreaterThanOrEqual(2);
      // Content is collapsed (inert) by default, so query with hidden:true to reach into it.
      expect(screen.getByRole('link', { name: 'เพิ่มรายรับ', hidden: true })).toHaveAttribute('href', '/workspace/income');
      expect(screen.queryByText(/บิลและรายจ่าย|ค่าใช้จ่ายรายวัน|เงินออม|บัตรเครดิต|บัตร & สินเชื่อ/)).not.toBeInTheDocument();
      expect(screen.queryByText('เพิ่มเข้าเงินออม')).not.toBeInTheDocument();
      expect(screen.queryByText('เงินออมที่โอนได้')).not.toBeInTheDocument();
    });

    it('renders the same unavailable state when model is null', () => {
      render(
        <BudgetHealthPanel
          model={null}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );
      expect(screen.getAllByText('ยังไม่มีข้อมูลรายรับสำหรับเดือนนี้').length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('default collapsed on mount, no attention items (AC-DB-29)', () => {
    it('mounts with aria-expanded="false" and content aria-hidden="true"', () => {
      const { container } = render(
        <BudgetHealthPanel
          model={buildHealthyModel()}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      const toggle = screen.getByRole('button', { name: /สุขภาพงบประมาณ/ });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');

      const contentDiv = container.querySelector('div[style*="grid-template-rows"]');
      expect(contentDiv).toHaveAttribute('aria-hidden', 'true');
    });
  });

  describe('auto-expand exception (AC-DB-29)', () => {
    it('mounts with aria-expanded="true" when attentionCount > 0', () => {
      const { container } = render(
        <BudgetHealthPanel
          model={buildAttentionModel()}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      const toggle = screen.getByRole('button', { name: /สุขภาพงบประมาณ/ });
      expect(toggle).toHaveAttribute('aria-expanded', 'true');

      const contentDiv = container.querySelector('div[style*="grid-template-rows"]');
      expect(contentDiv).toHaveAttribute('aria-hidden', 'false');
    });
  });

  describe('user toggle wins over auto-expand (userToggled guard)', () => {
    it('stays collapsed after a manual collapse even when a re-render still has attentionCount > 0', async () => {
      const user = userEvent.setup();
      const model = buildAttentionModel();
      const { rerender } = render(
        <BudgetHealthPanel
          model={model}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      const toggle = screen.getByRole('button', { name: /สุขภาพงบประมาณ/ });
      expect(toggle).toHaveAttribute('aria-expanded', 'true'); // auto-expanded first

      await user.click(toggle); // user manually collapses
      expect(toggle).toHaveAttribute('aria-expanded', 'false');

      // Re-render with a new thresholds object identity (still attentionCount > 0 for this model) —
      // the auto-expand effect must NOT fight the user's own collapse.
      rerender(
        <BudgetHealthPanel
          model={model}
          thresholds={{ ...DEFAULT_BUDGET_THRESHOLDS }}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
    });
  });

  describe('manual toggle, healthy model', () => {
    it('expands on click and collapses again on a second click', async () => {
      const user = userEvent.setup();
      const { container } = render(
        <BudgetHealthPanel
          model={buildHealthyModel()}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      const toggle = screen.getByRole('button', { name: /สุขภาพงบประมาณ/ });
      const contentDiv = container.querySelector('div[style*="grid-template-rows"]');

      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(contentDiv).toHaveAttribute('aria-hidden', 'false');

      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(contentDiv).toHaveAttribute('aria-hidden', 'true');
    });
  });

  describe('BudgetRow rendering, per-row content', () => {
    it('renders each category row label, formatted amount, ratio percentage, and statusLabel', () => {
      render(
        <BudgetHealthPanel
          model={buildAttentionModel()}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      // generalExpense: amount 24000, ratio 60.0%, status 'critical' -> 'เกินเกณฑ์มาก'
      expect(screen.getByText('บิลและรายจ่าย')).toBeInTheDocument();
      expect(screen.getByText('24,000.00 ฿')).toBeInTheDocument();
      expect(screen.getByText('60.0%')).toBeInTheDocument();
      expect(screen.getByText('เกินเกณฑ์มาก')).toBeInTheDocument();

      // savings: amount 2000, ratio 5.0%, status 'below-target' -> 'ต่ำกว่าเป้าหมาย'
      expect(screen.getByText('เงินออม')).toBeInTheDocument();
      expect(screen.getByText('2,000.00 ฿')).toBeInTheDocument();
      expect(screen.getByText('ต่ำกว่าเป้าหมาย')).toBeInTheDocument();

      // dailyExpense / creditCard remain 'ok' -> 'ปกติ' (appears twice)
      expect(screen.getByText('ค่าใช้จ่ายรายวัน')).toBeInTheDocument();
      expect(screen.getByText('บัตร & สินเชื่อ')).toBeInTheDocument();
      expect(screen.getAllByText('ปกติ').length).toBe(2);
    });
  });

  describe('transferable-savings action, available', () => {
    it('calls onConfirmTransfer on click and shows the in-progress label while confirming', async () => {
      const user = userEvent.setup();
      const onConfirmTransfer = mockConfirmTransfer();
      const { rerender } = render(
        <BudgetHealthPanel
          model={buildHealthyModel()} // transferableSavings: 5000 > 0
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={onConfirmTransfer}
          isConfirmingTransfer={false}
        />
      );

      const confirmButton = screen.getByRole('button', { name: 'เพิ่มเข้าเงินออม' });
      expect(confirmButton).not.toBeDisabled();
      await user.click(confirmButton);
      expect(onConfirmTransfer).toHaveBeenCalledTimes(1);

      rerender(
        <BudgetHealthPanel
          model={buildHealthyModel()}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={onConfirmTransfer}
          isConfirmingTransfer
        />
      );
      const inProgressButton = screen.getByRole('button', { name: 'กำลังเพิ่มเข้าเงินออม...' });
      expect(inProgressButton).toBeDisabled();
    });
  });

  describe('transferable-savings action, unavailable', () => {
    it('renders the no-savings-available copy instead of a button when transferableSavings <= 0', () => {
      render(
        <BudgetHealthPanel
          model={buildAttentionModel()} // transferableSavings: 0
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      expect(screen.getByText('เดือนนี้ยังไม่มีเงินเหลือพร้อมออม')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /เพิ่มเข้าเงินออม/ })).not.toBeInTheDocument();
    });
  });

  describe('mobile tier forced-collapsed (AC-FOLD-1/2/3)', () => {
    afterEach(() => {
      setViewport(false); // restore jsdom's default-ish desktop width so later describe blocks are unaffected
    });

    it('stays collapsed on mobile despite attentionCount > 0, and TransferableSavingsAction is CSS-hidden', () => {
      setViewport(true);
      const { container } = render(
        <BudgetHealthPanel
          model={buildAttentionModel()} // attentionCount > 0 would normally auto-expand per AC-DB-29
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      const toggle = screen.getByRole('button', { name: /สุขภาพงบประมาณ/ });
      expect(toggle).toHaveAttribute('aria-expanded', 'false'); // AC-FOLD-1: auto-expand suppressed on mobile

      const contentDiv = container.querySelector('div[style*="grid-template-rows"]');
      expect(contentDiv).toHaveAttribute('aria-hidden', 'true');

      // AC-FOLD-2: TransferableSavingsAction not rendered visibly while collapsed on mobile
      // (buildAttentionModel's transferableSavings is 0, so the no-savings copy renders instead of
      // the button — this repo's Jest config loads no CSS, so the 'hidden' class itself is what we
      // assert, not actual layout; see architecture-review-ac-wr-24-dashboard-fold-fix.md)
      const noSavingsCopy = screen.getByText('เดือนนี้ยังไม่มีเงินเหลือพร้อมออม');
      expect(noSavingsCopy.closest('div')?.parentElement).toHaveClass('hidden');
    });

    it('still lets the user manually expand on mobile, and TransferableSavingsAction reappears', async () => {
      setViewport(true);
      const user = userEvent.setup();
      render(
        <BudgetHealthPanel
          model={buildAttentionModel()}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      const toggle = screen.getByRole('button', { name: /สุขภาพงบประมาณ/ });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');

      await user.click(toggle); // manual toggle must still work on mobile
      expect(toggle).toHaveAttribute('aria-expanded', 'true');

      // transferableSavings: 0 for buildAttentionModel -> no-savings-available copy, not the button,
      // but it must now be in the unconditionally-visible ('block') wrapper, not 'hidden md:block'
      const noSavingsCopy = screen.getByText('เดือนนี้ยังไม่มีเงินเหลือพร้อมออม');
      expect(noSavingsCopy.closest('div')?.parentElement).toHaveClass('block');
      expect(noSavingsCopy.closest('div')?.parentElement).not.toHaveClass('hidden');
    });

    it('keeps AC-DB-29 auto-expand and always-visible TransferableSavingsAction unchanged on md/lg (AC-FOLD-3)', () => {
      setViewport(false); // >= BP.md
      const { container } = render(
        <BudgetHealthPanel
          model={buildAttentionModel()}
          thresholds={DEFAULT_BUDGET_THRESHOLDS}
          onConfirmTransfer={mockConfirmTransfer()}
          isConfirmingTransfer={false}
        />
      );

      const toggle = screen.getByRole('button', { name: /สุขภาพงบประมาณ/ });
      expect(toggle).toHaveAttribute('aria-expanded', 'true'); // auto-expand still fires at md/lg

      const contentDiv = container.querySelector('div[style*="grid-template-rows"]');
      expect(contentDiv).toHaveAttribute('aria-hidden', 'false');

      const noSavingsCopy = screen.getByText('เดือนนี้ยังไม่มีเงินเหลือพร้อมออม');
      expect(noSavingsCopy.closest('div')?.parentElement).toHaveClass('block');
      expect(noSavingsCopy.closest('div')?.parentElement).not.toHaveClass('hidden');
    });
  });
});