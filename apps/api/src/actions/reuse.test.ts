import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PipelineRunner } from './pipeline/runner';
import type { ActionDefinition, ActionRegistry } from './pipeline/types';
import { registry } from './registry';
import { makeApp } from '../testkit';

/**
 * Reuse proof. A brand new workflow is one ActionDefinition of about 25 lines. The pipeline file is not touched:
 * it gets the same authorize, validate, verify, confirm, execute, audit and notify stages, plus idempotency and replay.
 * This toy "send me a paper statement" action reuses the registry slot of due-date changes only because the action type
 * list is a closed enum in the contracts package; a real workflow adds its own name there.
 */
const input = z.object({ loanId: z.string(), loanNumber: z.string() });
const paperStatement: ActionDefinition<{ loanType?: 'mortgage' | 'auto'; loanNumber?: string }, z.infer<typeof input>> = {
  type: 'change_due_date',
  title: 'Mail a paper statement',
  rawSchema: z.object({ loanNumber: z.string().optional(), loanType: z.enum(['mortgage', 'auto']).optional() }),
  inputSchema: input,
  async resolve(r, ctx) {
    const loans = await ctx.loans.list(ctx.customerId);
    const l = loans.find((x) => x.loanNumber === r.loanNumber) ?? loans[0];
    return { loanId: l.id, loanNumber: l.loanNumber };
  },
  riskTier: () => 'low',
  authorize: async (i, ctx) => ({ loan: await ctx.loans.byId(ctx.customerId, i.loanId) }),
  validate: async () => {},
  readBack: (i) => ({ text: `Mail a paper statement for ${i.loanNumber}.`, summary: [{ label: 'Loan', value: i.loanNumber }], facts: [i.loanNumber] }),
  steps: () => [{ system: 'documents', operation: 'noop', run: async () => ({ ok: true }) }],
  notification: (i) => ({ channel: 'email', template: 'paper_statement', payload: { loan: i.loanNumber } }),
  receipt: (i) => ({ confirmationNumber: 'PAPER-1', lines: [{ label: 'Loan', value: i.loanNumber }] }),
};

let app: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => { app = await makeApp(); });
afterAll(async () => { await app.s.close(); });

describe('pipeline reuse', () => {
  it('runs a new workflow end to end with no pipeline changes', async () => {
    const { s, as } = app;
    const sam = await as('sam.okafor@example.com');
    const reg: ActionRegistry = { ...registry, change_due_date: paperStatement };
    const pipe = new PipelineRunner({ store: s.store, audit: s.audit, integ: s.integ, loans: s.scope, registry: reg, today: s.today, exposeOtp: true });
    const out = await pipe.prepare(sam.customerId, 'change_due_date', {});
    expect(out.kind).toBe('prepared');
    if (out.kind !== 'prepared') return;
    let card = out.card;
    if (out.stepUp) {
      const v = await pipe.verify(sam.customerId, card.actionId, out.stepUp.challengeId, /(\d{6})/.exec(out.stepUp.hint ?? '')![1]);
      if (v.kind !== 'verified') throw new Error('verify');
      card = v.card;
    }
    const result = await pipe.confirm(sam.customerId, card.actionId, card.confirmToken, { issuedAt: sam.issuedAt });
    expect(result.status).toBe('completed');
    expect(result.receipt?.confirmationNumber).toBe('PAPER-1');
    const events = (await s.audit.list(sam.customerId, 20)).items.map((r) => r.event);
    expect(events).toEqual(expect.arrayContaining(['action.prepared', 'action.confirmed', 'action.step_ok', 'action.completed']));
  });
});
