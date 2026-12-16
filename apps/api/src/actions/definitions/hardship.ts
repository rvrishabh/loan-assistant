import { z } from 'zod';
import { formatDate, formatUsd, roundCents } from '@loan/domain';
import { RuleError, type ActionDefinition } from '../pipeline/types';
import { loanLabel, resolveLoan } from './common';

const raw = z.object({
  loanNumber: z.string().optional(),
  loanType: z.enum(['mortgage', 'auto']).optional(),
  reason: z.string().min(3).max(300),
  months: z.number().int().min(1).max(6).optional(),
  planType: z.enum(['forbearance', 'repayment', 'deferral']).optional(),
});
const input = z.object({
  loanId: z.string(), loanNumber: z.string(), loanLabel: z.string(), reason: z.string(), months: z.number().int(),
  planType: z.enum(['forbearance', 'repayment', 'deferral']), reducedPaymentCents: z.number().int(), startDate: z.string(),
});
type Raw = z.infer<typeof raw>;
type In = z.infer<typeof input>;

const PLAN_NAME = { forbearance: 'forbearance (reduced payments)', repayment: 'repayment plan', deferral: 'deferral' } as const;

export const requestHardshipPlan: ActionDefinition<Raw, In> = {
  type: 'request_hardship_plan',
  title: 'Hardship plan request',
  rawSchema: raw,
  inputSchema: input,

  async resolve(r, ctx) {
    const loan = await resolveLoan(ctx, r.loanNumber, r.loanType);
    return {
      loanId: loan.id, loanNumber: loan.loanNumber, loanLabel: loanLabel(loan),
      reason: r.reason.replace(/\s+/g, ' ').trim(), months: r.months ?? 3, planType: r.planType ?? 'forbearance',
      reducedPaymentCents: roundCents(loan.monthlyPrincipalInterestCents * 0.5), startDate: loan.nextDueDate,
    };
  },

  riskTier: () => 'medium',

  async authorize(i, ctx) {
    const loan = await ctx.loans.byId(ctx.customerId, i.loanId, ctx.signal);
    if (loan.status === 'paid_off') throw new RuleError(`${loan.loanNumber} is already paid off.`);
    return { loan };
  },

  async validate(i, ctx) {
    const { items } = await ctx.integ.get<{ items: { type: string; status: string; loanId: string }[] }>('crm', '/cases', { customerId: ctx.customerId, signal: ctx.signal });
    if (items.some((c) => c.type === 'hardship' && c.loanId === i.loanId && c.status !== 'closed')) {
      throw new RuleError(`You already have an open hardship request on ${i.loanNumber}. A specialist is reviewing it, so I will not open a second one.`);
    }
  },

  readBack(i) {
    const reduced = formatUsd(i.reducedPaymentCents);
    const start = formatDate(i.startDate);
    return {
      text: `Send a request for a ${PLAN_NAME[i.planType]} on ${i.loanLabel}: about ${reduced} a month for ${i.months} months, starting ${start}. This is a request, not an approval. A specialist reviews it and decides, and your regular payment stays due until they do.`,
      summary: [
        { label: 'Loan', value: i.loanLabel },
        { label: 'Plan requested', value: PLAN_NAME[i.planType] },
        { label: 'Duration', value: `${i.months} months` },
        { label: 'Requested payment', value: reduced },
        { label: 'Starting', value: start },
        { label: 'Status after sending', value: 'Pending review' },
      ],
      facts: [reduced, start, `${i.months} months`, i.loanNumber],
    };
  },

  steps: () => [
    {
      system: 'crm', operation: 'open_case',
      run: (i, ctx) => ctx.integ.post('crm', '/cases', { customerId: ctx.customerId, idempotencyKey: ctx.keyFor(1), body: { loanId: i.loanId, type: 'hardship', summary: `Hardship request (${i.planType}, ${i.months} months): ${i.reason}`.slice(0, 500) }, signal: ctx.signal }),
      undo: async (_i, ctx, res) => { await ctx.integ.post('crm', `/cases/${res.id}/close`, { customerId: ctx.customerId, idempotencyKey: `${ctx.keyFor(1)}:undo`, body: { note: 'Closed: the request could not be completed.' } }); },
    },
    {
      system: 'crm', operation: 'request_plan',
      run: (i, ctx, prior) => ctx.integ.post('crm', '/hardship-plans', { customerId: ctx.customerId, idempotencyKey: ctx.keyFor(2), body: { caseId: prior[0].response.id, loanId: i.loanId, planType: i.planType, months: i.months, reducedPaymentCents: i.reducedPaymentCents, startDate: i.startDate }, signal: ctx.signal }),
      undo: async (_i, ctx, res) => { await ctx.integ.post('crm', `/hardship-plans/${res.id}/cancel`, { customerId: ctx.customerId, idempotencyKey: `${ctx.keyFor(2)}:undo`, body: {} }); },
    },
  ],

  notification: (i, _ctx, _loan, results) => ({
    channel: 'email', template: 'hardship_request_received',
    payload: { loan: i.loanNumber, caseNumber: results[0].response.caseNumber, planNumber: results[1].response.planNumber, next: 'A specialist will review your request and contact you.' },
  }),

  receipt: (i, _ctx, _loan, results) => ({
    confirmationNumber: results[1].response.planNumber,
    lines: [
      { label: 'Loan', value: i.loanLabel },
      { label: 'Case', value: results[0].response.caseNumber },
      { label: 'Request', value: `${PLAN_NAME[i.planType]}, ${i.months} months` },
      { label: 'Status', value: 'Pending review. Not yet approved.' },
    ],
  }),
};
