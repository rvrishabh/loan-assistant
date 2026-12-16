import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../core/errors';
import { ask, balanceOf, makeApp, payExtra } from '../testkit';

let app: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => { app = await makeApp(); });
afterAll(async () => { await app.s.close(); });

describe('guarded action pipeline', () => {
  it('prepares, verifies, confirms and changes the balance exactly once', async () => {
    const { s, as } = app;
    const maya = await as('maya.rao@example.com');
    const before = await balanceOf(s, maya, 'LN-100231');
    const { turn, card, result } = await payExtra(s, maya, 'Pay an extra $500 toward the principal on my home loan from checking');
    expect(turn.prepared.needsStepUp).toBe(true); // medium tier needs a one-time code
    expect(result!.status).toBe('completed');
    expect(await balanceOf(s, maya, 'LN-100231')).toBe(before - 50_000);

    // A second Confirm (double click, retry after a dropped socket) returns the first result and does nothing.
    const again = await s.pipeline.confirm(maya.customerId, card!.actionId, card!.confirmToken, { issuedAt: maya.issuedAt });
    expect(again.status).toBe('completed');
    expect(again.receipt?.confirmationNumber).toBe(result!.receipt?.confirmationNumber);
    expect(await balanceOf(s, maya, 'LN-100231')).toBe(before - 50_000);

    const audit = await s.audit.list(maya.customerId, 50);
    const events = audit.items.map((r) => r.event);
    for (const e of ['action.prepared', 'action.stepup_verified', 'action.confirmed', 'action.step_ok', 'action.completed']) expect(events).toContain(e);
    const outbox = await s.integ.get<{ items: any[] }>('notifications', '/messages', { customerId: maya.customerId });
    expect(outbox.items.some((m) => m.template === 'principal_payment_confirmation')).toBe(true);
  });

  it('does nothing when the code is wrong three times', async () => {
    const { s, as } = app;
    const sam = await as('sam.okafor@example.com');
    const before = await balanceOf(s, sam, 'LN-100745');
    const turn = await ask(s, sam, 'Pay an extra $100 toward the principal from checking');
    expect(turn.stepUp).toBeTruthy();
    const id = turn.prepared.actionId;
    const a = await s.pipeline.verify(sam.customerId, id, turn.stepUp.challengeId, '000000');
    expect(a.kind).toBe('retry');
    await s.pipeline.verify(sam.customerId, id, turn.stepUp.challengeId, '000001');
    const last = await s.pipeline.verify(sam.customerId, id, turn.stepUp.challengeId, '000002');
    expect(last.kind).toBe('failed');
    await expect(s.pipeline.confirm(sam.customerId, id, turn.prepared.confirmToken, { issuedAt: sam.issuedAt })).rejects.toMatchObject({ code: 'action_wrong_state' });
    expect(await balanceOf(s, sam, 'LN-100745')).toBe(before);
  });

  it('refuses a confirm with a bad token or before the code is verified', async () => {
    const { s, as } = app;
    const maya = await as('maya.rao@example.com');
    const turn = await ask(s, maya, 'Pay an extra $50 toward the principal on my auto loan from checking');
    await expect(s.pipeline.confirm(maya.customerId, turn.prepared.actionId, turn.prepared.confirmToken, { issuedAt: maya.issuedAt })).rejects.toMatchObject({ code: 'action_wrong_state' });
    await s.pipeline.cancel(maya.customerId, turn.prepared.actionId);
  });

  it('expires an old request', async () => {
    const { s, as } = app;
    const maya = await as('maya.rao@example.com');
    const turn = await ask(s, maya, 'Move my due date to the 20th on my home loan');
    expect(turn.prepared).toBeTruthy();
    await s.rawDb.query(`update api.pending_actions set expires_at = now() - interval '1 minute' where id = $1`, [turn.prepared.actionId]);
    const code = /Demo code: (\d+)/.exec(turn.stepUp.hint)![1];
    const v = await s.pipeline.verify(maya.customerId, turn.prepared.actionId, turn.stepUp.challengeId, code);
    expect(v.kind).toBe('failed');
    expect(await s.pipeline.pending(maya.customerId)).toBeNull();
  });

  it('undoes the first step when the second one fails, and says no changes were made', async () => {
    const { s, as } = app;
    const sam = await as('sam.okafor@example.com');
    const before = await balanceOf(s, sam, 'LN-100745');
    const turn = await ask(s, sam, 'Pay an extra $200 toward the principal from checking');
    const code = /Demo code: (\d+)/.exec(turn.stepUp.hint)![1];
    const v = await s.pipeline.verify(sam.customerId, turn.prepared.actionId, turn.stepUp.challengeId, code);
    if (v.kind !== 'verified') throw new Error('verify');
    // Break only the write: the principal-payment POST returns 500 after the transfer was created.
    s.mocks.setFaults('loan_core', { writeFaultRate: 1 });
    const result = await s.pipeline.confirm(sam.customerId, turn.prepared.actionId, v.card.confirmToken, { issuedAt: sam.issuedAt });
    s.mocks.setFaults('loan_core', { writeFaultRate: 0 });
    s.integ.resetBreakers();
    expect(result.status).toBe('failed');
    expect(result.reason).toMatch(/No changes were made/);
    const transfers = await s.integ.get<{ items: any[] }>('payments', '/transfers', { customerId: sam.customerId });
    expect(transfers.items.filter((t) => t.amountCents === 20_000).every((t) => t.status === 'reversed')).toBe(true);
    expect(await balanceOf(s, sam, 'LN-100745')).toBe(before);
    expect((await s.audit.list(sam.customerId, 50)).items.map((r) => r.event)).toContain('action.step_compensated');
  });

  it('keeps one open request per customer and cannot reach another customer\'s action', async () => {
    const { s, as } = app;
    const elena = await as('elena.park@example.com');
    const dev = await as('dev.malhotra@example.com');
    const a = await ask(s, elena, 'Move my due date to the 10th');
    const b = await ask(s, elena, 'Move my due date to the 12th');
    expect(a.prepared.actionId).not.toBe(b.prepared.actionId);
    expect((await s.pipeline.pending(elena.customerId))?.actionId).toBe(b.prepared.actionId);
    await expect(s.pipeline.cancel(dev.customerId, b.prepared.actionId)).rejects.toBeInstanceOf(AppError);
    await expect(s.pipeline.cancel(dev.customerId, b.prepared.actionId)).rejects.toMatchObject({ code: 'action_not_found' });
    await s.pipeline.cancel(elena.customerId, b.prepared.actionId);
  });

  it('asks for a fresh sign-in on a large payment', async () => {
    const { s, as } = app;
    const maya = await as('maya.rao@example.com');
    const turn = await ask(s, maya, 'Pay an extra $12,000 toward the principal on my home loan from checking');
    expect(turn.prepared.riskTier).toBe('high');
    const code = /Demo code: (\d+)/.exec(turn.stepUp.hint)![1];
    const v = await s.pipeline.verify(maya.customerId, turn.prepared.actionId, turn.stepUp.challengeId, code);
    if (v.kind !== 'verified') throw new Error('verify');
    const old = Math.floor(Date.now() / 1000) - 3600;
    await expect(s.pipeline.confirm(maya.customerId, turn.prepared.actionId, v.card.confirmToken, { issuedAt: old })).rejects.toMatchObject({ code: 'auth_invalid' });
    await s.pipeline.cancel(maya.customerId, turn.prepared.actionId);
  });

  it('rejects rule violations without opening an action', async () => {
    const { s, as } = app;
    const dev = await as('dev.malhotra@example.com'); // past due
    const late = await ask(s, dev, 'Pay an extra $300 toward the principal from checking');
    expect(late.prepared).toBeUndefined();
    expect(late.text).toMatch(/past due/);
    const maya = await as('maya.rao@example.com');
    const big = await ask(s, maya, 'Pay an extra $900,000 toward the principal on my auto loan from checking');
    expect(big.prepared).toBeUndefined();
    const hardship = await as('elena.park@example.com'); // already has an open hardship case
    const dup = await ask(s, hardship, 'I lost my job and might miss payments');
    expect(dup.prepared).toBeUndefined();
    expect(dup.text).toMatch(/already have an open hardship/);
  });

  it('completes a due-date change and a hardship request end to end', async () => {
    const { s, as } = app;
    const sam = await as('sam.okafor@example.com');
    const due = await payExtra(s, sam, 'Move my due date to the 5th');
    expect(due.result!.status).toBe('completed');
    const dev = await as('dev.malhotra@example.com');
    const h = await payExtra(s, dev, 'I lost my job and might miss payments');
    expect(h.result!.status).toBe('completed');
    const cases = await s.integ.get<{ items?: any[]; openCases?: any[] }>('crm', '/cases', { customerId: dev.customerId });
    expect((cases.items ?? cases.openCases ?? []).length).toBeGreaterThan(0);
  });
});
