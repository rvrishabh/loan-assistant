import { describe, expect, it } from 'vitest';
import {
  addMonths, analyzeEscrow, daysBetween, extraPaymentEffect, formatDate, formatRate, formatUsd,
  monthlyInterest, monthlyPayment, payoffQuote, remainingSchedule,
} from './index';

describe('money', () => {
  it('formats with two decimals', () => {
    expect(formatUsd(28412045)).toBe('$284,120.45');
    expect(formatUsd(50000)).toBe('$500.00');
    expect(formatUsd(5)).toBe('$0.05');
  });
  it('formats rates from basis points', () => {
    expect(formatRate(612)).toBe('6.12%');
    expect(formatRate(587)).toBe('5.87%');
    expect(formatRate(600)).toBe('6.00%');
  });
});

describe('dates', () => {
  it('adds months with clamping', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2027-01-01', -1)).toBe('2026-12-01');
  });
  it('counts days and formats', () => {
    expect(daysBetween('2026-12-01', '2027-01-15')).toBe(45);
    expect(formatDate('2027-01-01')).toBe('Jan 1, 2027');
  });
});

describe('amortization', () => {
  it('computes the standard payment', () => {
    // 300,000 at 6.00% for 30 years = 1,798.65
    expect(monthlyPayment(30_000_000, 600, 360)).toBe(179_865);
  });
  it('schedule pays the loan to exactly zero', () => {
    const pi = monthlyPayment(20_000_000, 612, 120);
    const rows = remainingSchedule({ balanceCents: 20_000_000, rateBps: 612, monthlyPiCents: pi, nextDueDate: '2027-01-01' });
    expect(rows.at(-1)!.balanceAfterCents).toBe(0);
    expect(rows.length).toBeGreaterThanOrEqual(119);
    expect(rows.length).toBeLessThanOrEqual(121);
    expect(rows[0].interestCents).toBe(monthlyInterest(20_000_000, 612));
    for (const r of rows) expect(r.paymentCents).toBe(r.interestCents + r.principalCents);
  });
  it('extra principal saves interest and months', () => {
    const pi = monthlyPayment(20_000_000, 612, 240);
    const e = extraPaymentEffect({ balanceCents: 20_000_000, rateBps: 612, monthlyPiCents: pi, nextDueDate: '2027-01-01' }, 50_000);
    expect(e.interestSavedCents).toBeGreaterThan(0);
    expect(e.monthsSaved).toBeGreaterThanOrEqual(0);
    expect(e.totalInterestBeforeCents - e.totalInterestAfterCents).toBe(e.interestSavedCents);
  });
});

describe('payoff', () => {
  it('adds per-diem interest since the last paid installment', () => {
    const q = payoffQuote({
      principalBalanceCents: 20_000_000, interestRateBps: 600, nextDueDate: '2027-01-01',
      outstandingFeesCents: 0, payoffDate: '2027-01-15', today: '2026-12-15',
    });
    expect(q.accrualStart).toBe('2026-12-01');
    expect(q.accrualDays).toBe(45);
    // 200,000.00 * 6% * 45/365 = 1,479.45
    expect(q.accruedInterestCents).toBe(147_945);
    expect(q.totalCents).toBe(20_000_000 + 147_945);
    expect(q.perDiemCents).toBe(3_288);
  });
  it('includes fees and rejects past dates', () => {
    expect(payoffQuote({ principalBalanceCents: 1_000_000, interestRateBps: 0, nextDueDate: '2027-01-01', outstandingFeesCents: 7500, payoffDate: '2026-12-20', today: '2026-12-15' }).totalCents).toBe(1_007_500);
    expect(() => payoffQuote({ principalBalanceCents: 1, interestRateBps: 0, nextDueDate: '2027-01-01', outstandingFeesCents: 0, payoffDate: '2026-12-01', today: '2026-12-15' })).toThrow();
  });
});

describe('escrow', () => {
  it('finds a shortage when a tax bill drops the balance below the cushion', () => {
    const a = analyzeEscrow({
      balanceCents: 200_000, monthlyEscrowCents: 40_000, cushionTargetCents: 80_000, asOf: '2026-12-15',
      items: [{ kind: 'property_tax', dueDate: '2027-02-01', amountCents: 600_000, paidOn: null }],
    });
    expect(a.annualDisbursementsCents).toBe(600_000);
    expect(a.shortageCents).toBeGreaterThan(0);
    expect(a.requiredMonthlyEscrowCents).toBeGreaterThan(40_000);
  });
  it('reports no shortage when deposits cover the bills', () => {
    const a = analyzeEscrow({
      balanceCents: 500_000, monthlyEscrowCents: 50_000, cushionTargetCents: 100_000, asOf: '2026-12-15',
      items: [{ kind: 'hazard_insurance', dueDate: '2027-03-01', amountCents: 120_000, paidOn: null }],
    });
    expect(a.shortageCents).toBe(0);
  });
});
