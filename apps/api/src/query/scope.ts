import type { LoanSummary } from '@loan/contracts';
import type { Integrations } from '../core/integrations';
import { AppError } from '../core/errors';

export interface LoanFull extends Omit<LoanSummary, 'escrow'> {
  originalPrincipalCents: number;
  termMonths: number;
  firstPaymentDate: string;
  escrow: { balanceCents: number; monthlyEscrowCents: number; shortageCents: number; cushionTargetCents: number } | null;
}

/**
 * Customer-scoped access to loans. Every call takes the customer id from the verified session.
 * The loan_core mock filters on it too, so a forged loan id gives the same answer as a missing one.
 */
export class LoanScope {
  private cache = new Map<string, { at: number; loans: LoanFull[] }>();
  constructor(private readonly integ: Integrations, private readonly ttlMs = 15_000) {}

  invalidate(customerId: string) { this.cache.delete(customerId); }

  async list(customerId: string, signal?: AbortSignal): Promise<LoanFull[]> {
    const hit = this.cache.get(customerId);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.loans;
    const r = await this.integ.get<{ items: LoanFull[] }>('loan_core', '/loans', { customerId, signal });
    this.cache.set(customerId, { at: Date.now(), loans: r.items });
    return r.items;
  }

  async byId(customerId: string, loanId: string, signal?: AbortSignal): Promise<LoanFull> {
    const l = (await this.list(customerId, signal)).find((x) => x.id === loanId);
    if (!l) throw new AppError('not_found', 'That record was not found.');
    return l;
  }

  /** Resolves a loan number from the model. Unknown and not-yours look the same. */
  async resolve(customerId: string, loanNumber: string | undefined, opts: { loanType?: 'mortgage' | 'auto'; signal?: AbortSignal } = {}): Promise<{ loan: LoanFull } | { needsLoan: LoanFull[] } | { unknown: true }> {
    const loans = await this.list(customerId, opts.signal);
    if (loanNumber) {
      const norm = loanNumber.toUpperCase().replace(/\s+/g, '');
      const found = loans.find((l) => l.loanNumber.toUpperCase() === norm || l.loanNumber.toUpperCase().endsWith(norm.replace(/^LN-?/, '')));
      return found ? { loan: found } : { unknown: true };
    }
    const pool = opts.loanType && loans.filter((l) => l.loanType === opts.loanType).length ? loans.filter((l) => l.loanType === opts.loanType) : loans;
    if (pool.length === 1) return { loan: pool[0] };
    if (pool.length === 0) return { unknown: true };
    return { needsLoan: pool };
  }
}
