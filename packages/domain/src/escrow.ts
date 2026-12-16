import { type Cents } from './money';
import { type IsoDate, addMonths } from './dates';

export interface EscrowItemInput {
  kind: string;
  dueDate: IsoDate;
  amountCents: Cents;
  paidOn: IsoDate | null;
}

export interface EscrowAnalysisInput {
  balanceCents: Cents;
  monthlyEscrowCents: Cents;
  cushionTargetCents: Cents;
  items: EscrowItemInput[];
  asOf: IsoDate;
}

export interface EscrowAnalysis {
  annualDisbursementsCents: Cents;
  lowestProjectedBalanceCents: Cents;
  shortageCents: Cents;
  requiredMonthlyEscrowCents: Cents;
  upcoming: EscrowItemInput[];
}

/**
 * Projects the escrow balance month by month for 12 months, adding the monthly deposit and
 * subtracting each unpaid item on its due month. A shortage is the gap between the lowest
 * projected balance and the cushion target. The new monthly amount spreads the disbursements
 * and the shortage over 12 months.
 */
export function analyzeEscrow(i: EscrowAnalysisInput): EscrowAnalysis {
  const upcoming = i.items.filter((x) => x.paidOn === null && x.dueDate >= i.asOf).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
  let bal = i.balanceCents;
  let low = bal;
  for (let m = 1; m <= 12; m++) {
    const monthEnd = addMonths(i.asOf, m);
    const prevEnd = addMonths(i.asOf, m - 1);
    bal += i.monthlyEscrowCents;
    for (const it of upcoming) if (it.dueDate > prevEnd && it.dueDate <= monthEnd) bal -= it.amountCents;
    low = Math.min(low, bal);
  }
  const annual = upcoming.reduce((s, x) => s + x.amountCents, 0);
  const shortage = Math.max(0, i.cushionTargetCents - low);
  const required = Math.ceil((annual + shortage) / 12);
  return { annualDisbursementsCents: annual, lowestProjectedBalanceCents: low, shortageCents: shortage, requiredMonthlyEscrowCents: required, upcoming };
}
