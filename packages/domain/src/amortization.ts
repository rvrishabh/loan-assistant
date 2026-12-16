import { type Cents, roundCents } from './money';
import { type IsoDate, addMonths } from './dates';

/** Level monthly principal-and-interest payment, rounded half up to the cent. */
export function monthlyPayment(principalCents: Cents, rateBps: number, termMonths: number): Cents {
  if (rateBps === 0) return roundCents(principalCents / termMonths);
  const r = rateBps / 120_000;
  return roundCents((principalCents * r) / (1 - Math.pow(1 + r, -termMonths)));
}

/** One month of interest on a balance. */
export function monthlyInterest(balanceCents: Cents, rateBps: number): Cents {
  return roundCents((balanceCents * rateBps) / 120_000);
}

export interface ScheduleRow {
  n: number;
  dueDate: IsoDate;
  paymentCents: Cents;
  interestCents: Cents;
  principalCents: Cents;
  balanceAfterCents: Cents;
}

export interface ScheduleInput {
  balanceCents: Cents;
  rateBps: number;
  monthlyPiCents: Cents;
  nextDueDate: IsoDate;
}

/** Remaining schedule from the next installment until the balance reaches zero. */
export function remainingSchedule(input: ScheduleInput, maxRows = 1200): ScheduleRow[] {
  const rows: ScheduleRow[] = [];
  let bal = input.balanceCents;
  let n = 0;
  while (bal > 0 && n < maxRows) {
    n += 1;
    const interest = monthlyInterest(bal, input.rateBps);
    let principal = input.monthlyPiCents - interest;
    if (principal <= 0) throw new Error('payment does not cover interest');
    if (principal > bal) principal = bal;
    bal -= principal;
    rows.push({
      n,
      dueDate: addMonths(input.nextDueDate, n - 1),
      paymentCents: principal + interest,
      interestCents: interest,
      principalCents: principal,
      balanceAfterCents: bal,
    });
  }
  return rows;
}

export interface ExtraPaymentEffect {
  extraCents: Cents;
  monthsRemainingBefore: number;
  monthsRemainingAfter: number;
  monthsSaved: number;
  totalInterestBeforeCents: Cents;
  totalInterestAfterCents: Cents;
  interestSavedCents: Cents;
  payoffDateBefore: IsoDate;
  payoffDateAfter: IsoDate;
}

/** Effect of applying an extra principal payment now, keeping the same monthly payment. */
export function extraPaymentEffect(input: ScheduleInput, extraCents: Cents): ExtraPaymentEffect {
  if (extraCents <= 0) throw new Error('extra payment must be positive');
  const before = remainingSchedule(input);
  const after = remainingSchedule({ ...input, balanceCents: Math.max(0, input.balanceCents - extraCents) });
  const sum = (rows: ScheduleRow[]) => rows.reduce((s, r) => s + r.interestCents, 0);
  const lastDate = (rows: ScheduleRow[]) => (rows.length ? rows[rows.length - 1].dueDate : input.nextDueDate);
  return {
    extraCents,
    monthsRemainingBefore: before.length,
    monthsRemainingAfter: after.length,
    monthsSaved: before.length - after.length,
    totalInterestBeforeCents: sum(before),
    totalInterestAfterCents: sum(after),
    interestSavedCents: sum(before) - sum(after),
    payoffDateBefore: lastDate(before),
    payoffDateAfter: lastDate(after),
  };
}
