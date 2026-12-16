import { z } from 'zod';
import { dollarsToCents, formatUsd, maskLast4 } from '@loan/domain';
import { NeedsInput, RuleError, type ActionDefinition } from '../pipeline/types';
import { loanLabel, resolveLoan } from './common';

const MIN_CENTS = 100;
const MAX_CENTS = 5_000_000;
const HIGH_TIER_CENTS = 1_000_000;

const raw = z.object({
  loanNumber: z.string().optional(),
  loanType: z.enum(['mortgage', 'auto']).optional(),
  amountUsd: z.number().positive(),
  paymentMethod: z.string().optional(),
});
const input = z.object({
  loanId: z.string(), loanNumber: z.string(), loanLabel: z.string(), amountCents: z.number().int(),
  paymentMethodId: z.string(), paymentMethodLabel: z.string(),
});
type Raw = z.infer<typeof raw>;
type In = z.infer<typeof input>;

interface Method { id: string; bankName: string; accountLast4: string; nickname: string; verified: boolean }

export const makePrincipalPayment: ActionDefinition<Raw, In> = {
  type: 'make_principal_payment',
  title: 'Extra principal payment',
  rawSchema: raw,
  inputSchema: input,

  async resolve(r, ctx) {
    const loan = await resolveLoan(ctx, r.loanNumber, r.loanType);
    const amountCents = dollarsToCents(r.amountUsd);
    const { items } = await ctx.integ.get<{ items: Method[] }>('payments', '/payment-methods', { customerId: ctx.customerId, signal: ctx.signal });
    const usable = items.filter((m) => m.verified);
    if (usable.length === 0) throw new RuleError('You have no verified bank account on file to pay from.');
    const hint = r.paymentMethod?.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
    let chosen: Method | undefined;
    if (hint) chosen = usable.find((m) => m.accountLast4 === hint.replace(/\D/g, '').slice(-4) && hint.replace(/\D/g, '').length >= 4)
      ?? usable.find((m) => m.nickname.toLowerCase().includes(hint) || hint.includes(m.nickname.toLowerCase()) || m.bankName.toLowerCase().includes(hint));
    if (!chosen && usable.length === 1) chosen = usable[0];
    if (!chosen) throw new NeedsInput('payment_method', usable.map((m) => ({ label: `${m.nickname} ending ${m.accountLast4}`, value: m.id })));
    return {
      loanId: loan.id, loanNumber: loan.loanNumber, loanLabel: loanLabel(loan), amountCents,
      paymentMethodId: chosen.id, paymentMethodLabel: `${chosen.nickname} ${maskLast4(chosen.accountLast4)}`,
    };
  },

  riskTier: (i) => (i.amountCents >= HIGH_TIER_CENTS ? 'high' : 'medium'),

  async authorize(i, ctx) {
    const loan = await ctx.loans.byId(ctx.customerId, i.loanId, ctx.signal);
    if (loan.status === 'paid_off') throw new RuleError(`${loan.loanNumber} is already paid off.`);
    if (loan.status !== 'current') throw new RuleError(`${loan.loanNumber} is past due, so I cannot take an extra principal payment on it. Bring the loan current first, or ask me about a hardship plan.`);
    return { loan };
  },

  async validate(i, _ctx, loan) {
    if (i.amountCents < MIN_CENTS) throw new RuleError(`The smallest extra payment is ${formatUsd(MIN_CENTS)}.`);
    if (i.amountCents > MAX_CENTS) throw new RuleError(`The largest extra payment I can take in one request is ${formatUsd(MAX_CENTS)}.`);
    if (i.amountCents > loan.principalBalanceCents) throw new RuleError(`That is more than the ${formatUsd(loan.principalBalanceCents)} principal balance on ${loan.loanNumber}.`);
  },

  readBack(i, _ctx, loan) {
    const after = loan.principalBalanceCents - i.amountCents;
    const amount = formatUsd(i.amountCents);
    return {
      text: `Pay ${amount} from ${i.paymentMethodLabel} toward the principal of ${i.loanLabel}. Your principal balance would go from ${formatUsd(loan.principalBalanceCents)} to ${formatUsd(after)}.`,
      summary: [
        { label: 'Loan', value: i.loanLabel },
        { label: 'Amount', value: amount },
        { label: 'From', value: i.paymentMethodLabel },
        { label: 'Balance after', value: formatUsd(after) },
      ],
      facts: [amount, formatUsd(loan.principalBalanceCents), formatUsd(after), i.loanNumber, i.paymentMethodLabel],
    };
  },

  steps: () => [
    {
      system: 'payments', operation: 'create_transfer',
      run: (i, ctx) => ctx.integ.post('payments', '/transfers', { customerId: ctx.customerId, idempotencyKey: ctx.keyFor(1), body: { loanId: i.loanId, paymentMethodId: i.paymentMethodId, amountCents: i.amountCents }, signal: ctx.signal }),
      undo: async (_i, ctx, res) => { await ctx.integ.post('payments', `/transfers/${res.id}/reverse`, { customerId: ctx.customerId, idempotencyKey: `${ctx.keyFor(1)}:undo`, body: {} }); },
    },
    {
      system: 'loan_core', operation: 'apply_principal_payment',
      run: (i, ctx, prior) => ctx.integ.post('loan_core', `/loans/${i.loanId}/principal-payments`, { customerId: ctx.customerId, idempotencyKey: ctx.keyFor(2), body: { amountCents: i.amountCents, source: 'ach', externalRef: prior[0]?.response?.confirmationNumber }, signal: ctx.signal }),
      undo: async (i, ctx, res) => { await ctx.integ.post('loan_core', `/loans/${i.loanId}/principal-payments/${res.paymentId}/reverse`, { customerId: ctx.customerId, idempotencyKey: `${ctx.keyFor(2)}:undo`, body: {} }); },
    },
  ],

  notification: (i, _ctx, _loan, results) => ({
    channel: 'email', template: 'principal_payment_confirmation',
    payload: { loan: i.loanNumber, amount: formatUsd(i.amountCents), from: i.paymentMethodLabel, confirmation: results[1]?.response?.confirmationNumber, newBalance: formatUsd(results[1]?.response?.newBalanceCents ?? 0) },
  }),

  receipt: (i, _ctx, _loan, results) => {
    const posted = results[1].response;
    return {
      confirmationNumber: posted.confirmationNumber,
      lines: [
        { label: 'Loan', value: i.loanLabel },
        { label: 'Amount paid', value: formatUsd(i.amountCents) },
        { label: 'From', value: i.paymentMethodLabel },
        { label: 'New principal balance', value: formatUsd(posted.newBalanceCents) },
        { label: 'Bank transfer', value: results[0].response.confirmationNumber },
      ],
      newBalanceCents: posted.newBalanceCents,
    };
  },
};
