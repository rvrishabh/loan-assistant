import { z } from 'zod';
import { addMonths, compareIso, daysBetween, formatDate, parseIso, toIso, type IsoDate } from '@loan/domain';
import { RuleError, type ActionDefinition } from '../pipeline/types';
import { loanLabel, resolveLoan } from './common';

const raw = z.object({
  loanNumber: z.string().optional(),
  loanType: z.enum(['mortgage', 'auto']).optional(),
  newDueDay: z.number().int().min(1).max(28),
});
const input = z.object({
  loanId: z.string(), loanNumber: z.string(), loanLabel: z.string(), oldDueDate: z.string(), newDueDate: z.string(),
});
type Raw = z.infer<typeof raw>;
type In = z.infer<typeof input>;

const WINDOW_DAYS = 45;

/** The nearest future date with the requested day of month that stays within 45 days of the current due date. */
function pickDate(current: IsoDate, day: number, today: IsoDate): IsoDate | null {
  const { y, m } = parseIso(current);
  const candidates = [-1, 0, 1].map((k) => {
    const base = addMonths(toIso(y, m, 1), k);
    const p = parseIso(base);
    return toIso(p.y, p.m, day);
  });
  const ok = candidates.filter((d) => compareIso(d, today) > 0 && Math.abs(daysBetween(current, d)) <= WINDOW_DAYS && d !== current);
  ok.sort((a, b) => Math.abs(daysBetween(current, a)) - Math.abs(daysBetween(current, b)));
  return ok[0] ?? null;
}

export const changeDueDate: ActionDefinition<Raw, In> = {
  type: 'change_due_date',
  title: 'Change payment due date',
  rawSchema: raw,
  inputSchema: input,

  async resolve(r, ctx) {
    const loan = await resolveLoan(ctx, r.loanNumber, r.loanType);
    if (parseIso(loan.nextDueDate).day === r.newDueDay) throw new RuleError(`${loan.loanNumber} is already due on day ${r.newDueDay} of the month.`);
    const next = pickDate(loan.nextDueDate, r.newDueDay, ctx.today);
    if (!next) throw new RuleError('I can only move a due date by up to 45 days from the current one. Try a day closer to the current due date.');
    return { loanId: loan.id, loanNumber: loan.loanNumber, loanLabel: loanLabel(loan), oldDueDate: loan.nextDueDate, newDueDate: next };
  },

  riskTier: () => 'medium',

  async authorize(i, ctx) {
    const loan = await ctx.loans.byId(ctx.customerId, i.loanId, ctx.signal);
    if (loan.status !== 'current') throw new RuleError(`I can only change the due date on a loan that is current. ${loan.loanNumber} is not.`);
    return { loan };
  },

  async validate(i, ctx) {
    if (compareIso(i.newDueDate, ctx.today) <= 0) throw new RuleError('The new due date has to be in the future.');
    if (Math.abs(daysBetween(i.oldDueDate, i.newDueDate)) > WINDOW_DAYS) throw new RuleError('The new due date is too far from the current one.');
  },

  readBack(i) {
    const oldD = formatDate(i.oldDueDate);
    const newD = formatDate(i.newDueDate);
    return {
      text: `Move the next payment due date on ${i.loanLabel} from ${oldD} to ${newD}. Your payment amount does not change.`,
      summary: [{ label: 'Loan', value: i.loanLabel }, { label: 'Current due date', value: oldD }, { label: 'New due date', value: newD }],
      facts: [oldD, newD, i.loanNumber],
    };
  },

  steps: () => [{
    system: 'loan_core', operation: 'change_due_date',
    run: (i, ctx) => ctx.integ.post('loan_core', `/loans/${i.loanId}/due-date-changes`, { customerId: ctx.customerId, idempotencyKey: ctx.keyFor(1), body: { newDueDate: i.newDueDate }, signal: ctx.signal }),
    undo: async (i, ctx, res) => { await ctx.integ.post('loan_core', `/loans/${i.loanId}/due-date-changes/${res.changeId}/reverse`, { customerId: ctx.customerId, idempotencyKey: `${ctx.keyFor(1)}:undo`, body: {} }); },
  }],

  notification: (i, _ctx, _loan, results) => ({
    channel: 'email', template: 'due_date_changed',
    payload: { loan: i.loanNumber, oldDueDate: formatDate(i.oldDueDate), newDueDate: formatDate(i.newDueDate), confirmation: results[0].response.confirmationNumber },
  }),

  receipt: (i, _ctx, _loan, results) => ({
    confirmationNumber: results[0].response.confirmationNumber,
    lines: [{ label: 'Loan', value: i.loanLabel }, { label: 'Old due date', value: formatDate(i.oldDueDate) }, { label: 'New due date', value: formatDate(i.newDueDate) }],
  }),
};
