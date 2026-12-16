import { type Cents, roundCents } from './money';
import { type IsoDate, addMonths, daysBetween } from './dates';

export interface PayoffInput {
  principalBalanceCents: Cents;
  interestRateBps: number;
  /** The next installment not yet paid. Interest runs from one month before it. */
  nextDueDate: IsoDate;
  outstandingFeesCents: Cents;
  payoffDate: IsoDate;
  today: IsoDate;
}

export interface PayoffQuote {
  payoffDate: IsoDate;
  principalCents: Cents;
  accruedInterestCents: Cents;
  feesCents: Cents;
  totalCents: Cents;
  perDiemCents: Cents;
  accrualStart: IsoDate;
  accrualDays: number;
}

export class PayoffError extends Error {}

/** Payoff = principal + per-diem interest since the last paid installment + fees. */
export function payoffQuote(i: PayoffInput): PayoffQuote {
  if (i.payoffDate < i.today) throw new PayoffError('Payoff date is in the past');
  const accrualStart = addMonths(i.nextDueDate, -1);
  const accrualDays = Math.max(0, daysBetween(accrualStart, i.payoffDate));
  const accrued = roundCents((i.principalBalanceCents * i.interestRateBps * accrualDays) / (10_000 * 365));
  const perDiem = roundCents((i.principalBalanceCents * i.interestRateBps) / (10_000 * 365));
  return {
    payoffDate: i.payoffDate,
    principalCents: i.principalBalanceCents,
    accruedInterestCents: accrued,
    feesCents: i.outstandingFeesCents,
    totalCents: i.principalBalanceCents + accrued + i.outstandingFeesCents,
    perDiemCents: perDiem,
    accrualStart,
    accrualDays,
  };
}
