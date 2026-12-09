/**
 * คอมโพเนนต์: DashboardSummaryStrip
 * "Card 1" ของหน้า / ตาม UX_SPEC-warm-redesign.md §6.2 — แถบสรุป 3 ตัวเลขจาก getMonthlySummaryModel()
 * เดียวกับที่ CashFlowRing ใช้ (totalIncome, totalOutflow, netCashFlow, hasIncome) ไม่คำนวณเงินเอง (BR-DASH-005)
 * และไม่มี fetch/derivation ใหม่ (spec Interfaces §4)
 *
 * ป้าย "เงินออกรวม" คือป้ายใหม่หนึ่งเดียวของรอบนี้ (UX §1.3) — เท่ากับยอดรวมที่ CashFlowRing วาด
 * (รายจ่ายทั่วไป+รายวัน+เงินออม+บัตร) จึงไม่เรียกว่า "รายจ่าย" ตรง ๆ
 *
 * AC-WR-22: อยู่ลำดับแรกใน DOM ของ <main> ที่ชั้น base (pages/index.tsx เป็นเจ้าของลำดับจริง)
 * AC-WR-23: ตัวเลขทั้ง 3 ต้องเท่ากับ formatCurrency(totalIncome)/formatCurrency(totalOutflow) ตรงตัว
 * และ netCashFlow แบบมีเครื่องหมาย (ไม่เติม ฿ ต่อท้าย ตามตัวเลขตัวอย่างใน UX §6.2 ที่ไม่มีสัญลักษณ์เงิน)
 */

import { formatCurrency } from '../../shared/utils/frontend/numberUtils';
import { fitFontSizeCss } from '../../shared/utils/frontend/ringTextFit';
import { Icons } from './Icons';
import type { getMonthlySummaryModel } from '../../shared/utils/frontend/monthlySummary';

type MonthlySummaryModel = ReturnType<typeof getMonthlySummaryModel>;

export type DashboardSummaryStripModel = Pick<
  MonthlySummaryModel,
  'totalIncome' | 'totalOutflow' | 'netCashFlow' | 'hasIncome'
>;

interface DashboardSummaryStripProps {
  model: DashboardSummaryStripModel;
}

const TILE = '[container-type:inline-size] flex min-w-0 flex-1 basis-[120px] flex-col gap-space-1';
const FIGURE_LINE_HEIGHT = 1.15;

export default function DashboardSummaryStrip({ model }: DashboardSummaryStripProps) {
  const incomeLabel = formatCurrency(model.totalIncome);
  const outflowLabel = formatCurrency(model.totalOutflow);
  const netCashFlow = Number(model.netCashFlow) || 0;
  // E10: hasIncome === false ยังคำนวณ sign ตามปกติไม่ได้ความหมาย (ไม่มีฐานรายรับ) — ไม่แสดงเครื่องหมาย
  // ตามข้อความ UX §6.2 "hasIncome === false ... hides the net sign"
  const netSign = !model.hasIncome ? '' : netCashFlow > 0 ? '+' : netCashFlow < 0 ? '−' : '';
  const netLabel = `${netSign}${formatCurrency(Math.abs(netCashFlow))}`;
  const netColor = netCashFlow < 0 ? 'text-neg' : 'text-pos';

  return (
    <section
      className="rounded-md border border-border-default bg-surface-1 p-space-4 shadow-elev-1 md:p-space-5"
      aria-label="สรุปกระแสเงินสดของเดือน"
    >
      <div className="flex flex-wrap gap-space-4">
        <div className={TILE}>
          <span className="inline-flex items-center gap-space-1 text-sm font-semibold text-secondary">
            <Icons.ArrowDown size={14} className="text-pos" />
            รายรับ
          </span>
          <span
            className="truncate font-numeric tabular-nums text-pos"
            style={{ fontSize: fitFontSizeCss(incomeLabel), lineHeight: FIGURE_LINE_HEIGHT }}
          >
            {incomeLabel}
          </span>
        </div>
        <div className={TILE}>
          <span className="inline-flex items-center gap-space-1 text-sm font-semibold text-secondary">
            <Icons.ArrowUp size={14} className="text-primary" />
            เงินออกรวม
          </span>
          <span
            className="truncate font-numeric tabular-nums text-primary"
            style={{ fontSize: fitFontSizeCss(outflowLabel), lineHeight: FIGURE_LINE_HEIGHT }}
          >
            {outflowLabel}
          </span>
        </div>
        <div className={TILE}>
          <span className="text-sm font-semibold text-secondary">กระแสเงินสดสุทธิ</span>
          {model.hasIncome ? (
            <span
              className={`truncate font-numeric tabular-nums ${netColor}`}
              style={{ fontSize: fitFontSizeCss(netLabel), lineHeight: FIGURE_LINE_HEIGHT }}
            >
              {netLabel}
            </span>
          ) : (
            // E10: ไม่มีรายรับเดือนนี้ — ข้อความเดิมจาก CashFlowRing ไม่ใช่ copy ใหม่ (UX §6.2)
            <span className="text-sm text-tertiary">ยังไม่มีรายรับในเดือนนี้</span>
          )}
        </div>
      </div>
    </section>
  );
}
