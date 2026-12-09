import { describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import DashboardSummaryStrip from '../../src/frontend/components/DashboardSummaryStrip';
import { formatCurrency } from '../../src/shared/utils/frontend/numberUtils';

describe('DashboardSummaryStrip', () => {
  it('renders the three figures equal to the model fields, with the three labels (AC-WR-23)', () => {
    const model = { totalIncome: 45000, totalOutflow: 32150, netCashFlow: 12850, hasIncome: true };
    render(<DashboardSummaryStrip model={model} />);
    expect(screen.getByText('รายรับ')).toBeInTheDocument();
    expect(screen.getByText('เงินออกรวม')).toBeInTheDocument();
    expect(screen.getByText('กระแสเงินสดสุทธิ')).toBeInTheDocument();
    expect(screen.getByText(formatCurrency(model.totalIncome))).toBeInTheDocument();
    expect(screen.getByText(formatCurrency(model.totalOutflow))).toBeInTheDocument();
    expect(screen.getByText(`+${formatCurrency(model.netCashFlow)}`)).toBeInTheDocument();
  });

  it('shows a signed minus on a negative net cash flow', () => {
    const model = { totalIncome: 20000, totalOutflow: 32150, netCashFlow: -12150, hasIncome: true };
    render(<DashboardSummaryStrip model={model} />);
    expect(screen.getByText(`−${formatCurrency(Math.abs(model.netCashFlow))}`)).toBeInTheDocument();
  });

  it('shows the existing no-income copy and no sign when hasIncome is false (E10)', () => {
    const model = { totalIncome: 0, totalOutflow: 0, netCashFlow: 0, hasIncome: false };
    render(<DashboardSummaryStrip model={model} />);
    expect(screen.getByText('ยังไม่มีรายรับในเดือนนี้')).toBeInTheDocument();
    expect(screen.queryByText(/^[+−]/)).not.toBeInTheDocument();
  });
});
