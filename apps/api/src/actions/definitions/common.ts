import { NeedsInput, RuleError, type ActionCtx } from '../pipeline/types';
import type { LoanFull } from '../../query/scope';

export const loanLabel = (l: Pick<LoanFull, 'loanNumber' | 'loanType' | 'propertyAddress'>) =>
  `${l.loanNumber} (${l.loanType === 'mortgage' ? 'home loan' : 'auto loan'})`;

/** Maps the model's loan hint to one of the customer's own loans, or asks which one is meant. */
export async function resolveLoan(ctx: ActionCtx, loanNumber?: string, loanType?: 'mortgage' | 'auto'): Promise<LoanFull> {
  const r = await ctx.loans.resolve(ctx.customerId, loanNumber, { loanType, signal: ctx.signal });
  if ('loan' in r) return r.loan;
  if ('needsLoan' in r) throw new NeedsInput('loan', r.needsLoan.map((l) => ({ label: loanLabel(l), value: l.loanNumber })));
  throw new RuleError('I could not find that loan on your account.');
}
