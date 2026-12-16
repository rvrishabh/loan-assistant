import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ActionPrepared, ActionResult, ActionType } from '@loan/contracts';
import type { IsoDate } from '@loan/domain';
import type { AuditService } from '../../core/audit';
import { AppError } from '../../core/errors';
import { UpstreamHttpError, type Integrations } from '../../core/integrations';
import { currentTrace } from '../../core/telemetry';
import type { LoanFull, LoanScope } from '../../query/scope';
import { ActionStore } from './store';
import { NeedsInput, RuleError, type ActionCtx, type ActionDefinition, type ActionRegistry, type PendingRow, type StepResult } from './types';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const RECENT_LOGIN_SECONDS = 15 * 60;

export interface PipelineDeps {
  store: ActionStore;
  audit: AuditService;
  integ: Integrations;
  loans: LoanScope;
  registry: ActionRegistry;
  today: () => IsoDate;
  /** Demo mode: the step-up code is returned by the identity mock and placed in the notifications outbox. */
  exposeOtp: boolean;
  ttlMs?: number;
}

export type PrepareOutcome =
  | { kind: 'prepared'; card: ActionPrepared; stepUp?: { challengeId: string; hint?: string }; facts: string[] }
  | { kind: 'rejected'; actionId: string; reason: string; result: ActionResult }
  | { kind: 'needs_input'; what: 'loan' | 'payment_method'; options: { label: string; value: string }[] };

export type VerifyOutcome =
  | { kind: 'verified'; card: ActionPrepared }
  | { kind: 'retry'; attemptsLeft: number; message: string }
  | { kind: 'failed'; result: ActionResult };

/**
 * The guarded action pipeline: authorize, validate, verify, confirm, execute, audit and notify.
 * Every write the assistant can cause goes through here. A workflow is an ActionDefinition and
 * nothing in this file knows what any workflow does.
 */
export class PipelineRunner {
  private readonly ttlMs: number;
  constructor(private readonly d: PipelineDeps) { this.ttlMs = d.ttlMs ?? 5 * 60_000; }

  private span<T>(name: string, fn: () => Promise<T>) {
    const t = currentTrace();
    return t ? t.span(name, fn) : fn();
  }

  private ctxFor(customerId: string, actionId: string, key: string): ActionCtx {
    return { customerId, actionId, integ: this.d.integ, loans: this.d.loans, today: this.d.today(), keyFor: (seq) => `${key}:${seq}` };
  }

  private def(type: ActionType): ActionDefinition {
    const d = this.d.registry[type];
    if (!d) throw new AppError('validation_failed', 'That action is not available.');
    return d;
  }

  /* ---------------- prepare: stages 1 to 3 ---------------- */
  async prepare(customerId: string, type: ActionType, rawArgs: unknown, trace?: string): Promise<PrepareOutcome> {
    const def = this.def(type);
    const actionId = randomUUID();
    const key = sha(actionId);
    const ctx = this.ctxFor(customerId, actionId, key);
    const reject = async (reason: string, input?: unknown, loanId?: string): Promise<PrepareOutcome> => {
      const result: ActionResult = { actionId, status: 'rejected', reason };
      if (input) {
        await this.d.store.insert({ id: actionId, customerId, loanId: loanId ?? null, actionType: type, args: input, riskTier: 'low', state: 'rejected', confirmTokenHash: '', expiresAt: new Date().toISOString(), idempotencyKey: key, readBack: null, traceId: trace ?? null });
      }
      await this.d.audit.record({ customerId, actor: 'assistant', event: 'action.rejected', entityType: 'action', entityId: actionId, detail: { actionType: type, reason }, traceId: trace });
      return { kind: 'rejected', actionId, reason, result };
    };

    // Parse what the model sent, then map it to exact ids and amounts.
    let input: any;
    try {
      const parsed = def.rawSchema.safeParse(rawArgs);
      if (!parsed.success) return reject('I need a little more detail to prepare that: ' + parsed.error.issues.map((i) => i.message).join('; ') + '.');
      input = await def.resolve(parsed.data, ctx);
      const valid = def.inputSchema.safeParse(input);
      if (!valid.success) return reject('That request did not pass validation.');
    } catch (e) {
      if (e instanceof NeedsInput) return { kind: 'needs_input', what: e.what, options: e.options };
      if (e instanceof RuleError) return reject(e.message);
      throw e;
    }

    // Stage 1: authorize. Stage 2: validate.
    let loan: LoanFull;
    try {
      ({ loan } = await this.span('pipeline.authorize', () => def.authorize(input, ctx)));
      await this.span('pipeline.validate', () => def.validate(input, ctx, loan));
    } catch (e) {
      if (e instanceof RuleError) return reject(e.message, input, (input as any).loanId);
      throw e;
    }

    // A new prepare replaces an unconfirmed one: one open action per customer.
    const open = await this.d.store.findOpen(customerId);
    if (open && (await this.d.store.transition(open.id, ['awaiting_stepup', 'awaiting_confirm', 'prepared'], 'declined', { failureReason: 'replaced by a newer request' }))) {
      await this.d.audit.record({ customerId, actor: 'system', event: 'action.declined', entityType: 'action', entityId: open.id, detail: { reason: 'replaced' }, traceId: trace });
    }

    const tier = def.riskTier(input, ctx);
    const rb = def.readBack(input, ctx, loan);
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + this.ttlMs).toISOString();
    await this.d.store.insert({ id: actionId, customerId, loanId: loan.id, actionType: type, args: input, riskTier: tier, state: 'prepared', confirmTokenHash: sha(token), expiresAt, idempotencyKey: key, readBack: rb.text, traceId: trace ?? null });
    await this.d.audit.record({ customerId, actor: 'assistant', event: 'action.prepared', entityType: 'action', entityId: actionId, detail: { actionType: type, riskTier: tier, readBack: rb.text }, traceId: trace });

    // Stage 3: verify. Medium and high tiers need a one-time code.
    let challengeId: string | null = null;
    let hint: string | undefined;
    if (tier !== 'low') {
      const ch = await this.span('pipeline.verify', async () => {
        const c = await this.d.integ.post<{ challengeId: string; devCode?: string }>('identity', '/otp/challenges', { customerId, body: { actionId }, idempotencyKey: `${key}:otp` });
        if (c.devCode && this.d.exposeOtp) {
          await this.d.integ.post('notifications', '/messages', {
            customerId, idempotencyKey: `${key}:otpmsg`,
            body: { channel: 'sms', template: 'otp_code', payload: { code: c.devCode, forAction: type, note: 'One-time code for your request' }, dedupeKey: `${key}:otp` },
          }).catch(() => undefined);
          hint = `Demo code: ${c.devCode} (also in your Outbox)`;
        }
        return c;
      });
      challengeId = ch.challengeId;
    }
    const state = challengeId ? 'awaiting_stepup' : 'awaiting_confirm';
    await this.d.store.transition(actionId, ['prepared'], state, { challengeId, stepupVerified: !challengeId });
    const card: ActionPrepared = {
      actionId, actionType: type, readBack: rb.text, summary: rb.summary, riskTier: tier, confirmToken: token, expiresAt,
      needsStepUp: !!challengeId, challengeId, state,
    };
    return { kind: 'prepared', card, stepUp: challengeId ? { challengeId, hint } : undefined, facts: rb.facts };
  }

  /* ---------------- verify: the one-time code ---------------- */
  async verify(customerId: string, actionId: string, challengeId: string, code: string): Promise<VerifyOutcome> {
    const row = await this.mustGet(customerId, actionId);
    if (await this.expireIfNeeded(row)) return { kind: 'failed', result: { actionId, status: 'expired', reason: 'This request expired. Ask me to prepare it again.' } };
    if (row.state !== 'awaiting_stepup' || row.challengeId !== challengeId) throw new AppError('action_wrong_state', 'This action can no longer be verified.');
    try {
      await this.span('pipeline.verify', () => this.d.integ.post('identity', `/otp/challenges/${challengeId}/verify`, { customerId, body: { code }, idempotencyKey: `${row.idempotencyKey}:verify:${randomUUID()}` }));
    } catch (e) {
      if (e instanceof UpstreamHttpError && e.status === 403) {
        const attemptsLeft = Number((e.details as any)?.attemptsLeft ?? 0);
        if (attemptsLeft > 0) return { kind: 'retry', attemptsLeft, message: `That code is not correct. ${attemptsLeft} ${attemptsLeft === 1 ? 'try' : 'tries'} left.` };
        await this.d.store.transition(actionId, ['awaiting_stepup'], 'stepup_failed', { failureReason: e.message });
        await this.d.audit.record({ customerId, actor: 'customer', event: 'action.stepup_failed', entityType: 'action', entityId: actionId, detail: { reason: e.message }, traceId: row.traceId ?? undefined });
        return { kind: 'failed', result: { actionId, status: 'stepup_failed', reason: `${e.message}. No changes were made.`, receipt: undefined } };
      }
      throw e;
    }
    const token = randomBytes(24).toString('base64url');
    if (!(await this.d.store.transition(actionId, ['awaiting_stepup'], 'awaiting_confirm', { stepupVerified: true, confirmTokenHash: sha(token) }))) throw new AppError('action_wrong_state', 'This action can no longer be verified.');
    await this.d.audit.record({ customerId, actor: 'customer', event: 'action.stepup_verified', entityType: 'action', entityId: actionId, detail: {}, traceId: row.traceId ?? undefined });
    return { kind: 'verified', card: await this.cardFor({ ...row, state: 'awaiting_confirm' }, token) };
  }

  /* ---------------- confirm: stages 4 to 6 ---------------- */
  async confirm(customerId: string, actionId: string, confirmToken: string, auth: { issuedAt: number }): Promise<ActionResult> {
    const row = await this.mustGet(customerId, actionId);
    // A second Confirm returns the first result and does not run again.
    if (['completed', 'compensated', 'failed'].includes(row.state) && row.result) return row.result as ActionResult;
    if (row.state === 'executing') throw new AppError('action_wrong_state', 'This request is still being processed.');
    if (await this.expireIfNeeded(row)) return { actionId, status: 'expired', reason: 'This request expired. No changes were made.' };
    if (row.state !== 'awaiting_confirm') throw new AppError('action_wrong_state', 'This action can no longer be confirmed.');
    if (sha(confirmToken) !== row.confirmTokenHash) throw new AppError('action_token_invalid', 'That confirmation is not valid. Ask me to prepare the request again.');
    if (row.riskTier === 'high' && Date.now() / 1000 - auth.issuedAt > RECENT_LOGIN_SECONDS) {
      throw new AppError('auth_invalid', 'For a request this size, please sign in again, then confirm.');
    }
    // Read what execution needs first. If a system is down here, nothing has started and the customer can press Confirm again.
    const loan = await this.d.loans.byId(customerId, row.args.loanId);
    // One conditional update decides the winner of a double click.
    if (!(await this.d.store.transition(actionId, ['awaiting_confirm'], 'executing'))) {
      const again = await this.d.store.get(customerId, actionId);
      if (again?.result) return again.result as ActionResult;
      throw new AppError('action_wrong_state', 'This request is already being processed.');
    }
    await this.d.audit.record({ customerId, actor: 'customer', event: 'action.confirmed', entityType: 'action', entityId: actionId, detail: { actionType: row.actionType }, traceId: row.traceId ?? undefined });
    return this.span('pipeline.execute', () => this.execute(row, loan));
  }

  async cancel(customerId: string, actionId: string): Promise<ActionResult> {
    const row = await this.mustGet(customerId, actionId);
    if (row.result && ['completed', 'compensated', 'failed', 'declined', 'expired'].includes(row.state)) return row.result as ActionResult;
    if (!['awaiting_stepup', 'awaiting_confirm'].includes(row.state)) throw new AppError('action_wrong_state', 'This action can no longer be cancelled.');
    const result: ActionResult = { actionId, status: 'declined', reason: 'You cancelled this request. No changes were made.' };
    if (!(await this.d.store.transition(actionId, ['awaiting_stepup', 'awaiting_confirm'], 'declined', { result }))) throw new AppError('action_wrong_state', 'This action can no longer be cancelled.');
    await this.d.audit.record({ customerId, actor: 'customer', event: 'action.declined', entityType: 'action', entityId: actionId, detail: {}, traceId: row.traceId ?? undefined });
    return result;
  }

  /** The customer's open action, with a fresh single-use token, so the card can be shown again after a reconnect. */
  async pending(customerId: string): Promise<ActionPrepared | null> {
    const row = await this.d.store.findOpen(customerId);
    if (!row) return null;
    if (await this.expireIfNeeded(row)) return null;
    if (!['awaiting_stepup', 'awaiting_confirm'].includes(row.state)) return null;
    const token = randomBytes(24).toString('base64url');
    await this.d.store.transition(row.id, [row.state], row.state, { confirmTokenHash: sha(token) });
    return this.cardFor(row, token);
  }

  /* ---------------- internals ---------------- */
  private async mustGet(customerId: string, actionId: string): Promise<PendingRow> {
    const row = await this.d.store.get(customerId, actionId);
    if (!row) throw new AppError('action_not_found', 'I could not find that request.');
    return row;
  }

  private async expireIfNeeded(row: PendingRow): Promise<boolean> {
    if (!['awaiting_stepup', 'awaiting_confirm'].includes(row.state) || new Date(row.expiresAt).getTime() > Date.now()) return false;
    const result: ActionResult = { actionId: row.id, status: 'expired', reason: 'This request expired. No changes were made.' };
    if (await this.d.store.transition(row.id, [row.state], 'expired', { result })) {
      await this.d.audit.record({ customerId: row.customerId, actor: 'system', event: 'action.expired', entityType: 'action', entityId: row.id, detail: {}, traceId: row.traceId ?? undefined });
    }
    return true;
  }

  private async cardFor(row: PendingRow, token: string): Promise<ActionPrepared> {
    const def = this.def(row.actionType);
    const ctx = this.ctxFor(row.customerId, row.id, row.idempotencyKey);
    const loan = await this.d.loans.byId(row.customerId, row.args.loanId);
    const rb = def.readBack(row.args, ctx, loan);
    return {
      actionId: row.id, actionType: row.actionType, readBack: rb.text, summary: rb.summary, riskTier: row.riskTier, confirmToken: token, expiresAt: row.expiresAt,
      needsStepUp: row.state === 'awaiting_stepup', challengeId: row.state === 'awaiting_stepup' ? row.challengeId : null, state: row.state,
    };
  }

  /** Stage 5 and 6. Runs the steps in order, and undoes completed steps in reverse order if one fails. */
  private async execute(row: PendingRow, loan: LoanFull): Promise<ActionResult> {
    const def = this.def(row.actionType);
    const ctx = this.ctxFor(row.customerId, row.id, row.idempotencyKey);
    const steps = def.steps(row.args, ctx, loan);
    const done: { step: (typeof steps)[number]; res: StepResult }[] = [];
    const trace = row.traceId ?? undefined;

    const fail = async (why: string): Promise<ActionResult> => {
      await this.d.store.transition(row.id, ['executing'], 'compensating');
      let allUndone = true;
      for (const { step, res } of [...done].reverse()) {
        if (!step.undo) { allUndone = false; continue; }
        try {
          await step.undo(row.args, ctx, res.response, done.map((x) => x.res));
          await this.d.store.finishStep(row.id, res.seq, 'compensated', null);
          await this.d.audit.record({ customerId: row.customerId, actor: 'system', event: 'action.step_compensated', entityType: 'action', entityId: row.id, detail: { system: step.system, operation: step.operation }, traceId: trace });
        } catch (err) {
          allUndone = false;
          await this.d.audit.record({ customerId: row.customerId, actor: 'system', event: 'action.compensation_failed', entityType: 'action', entityId: row.id, detail: { system: step.system, operation: step.operation, error: String((err as Error).message) }, traceId: trace });
        }
      }
      this.d.loans.invalidate(row.customerId);
      const result: ActionResult = {
        actionId: row.id, status: 'failed',
        reason: allUndone ? `${why} No changes were made.` : `${why} Some steps could not be undone, and our team has been alerted to review your account.`,
        steps: await this.d.store.steps(row.id),
      };
      await this.d.store.transition(row.id, ['compensating'], allUndone ? 'compensated' : 'failed', { result, failureReason: why });
      await this.d.audit.record({ customerId: row.customerId, actor: 'system', event: 'action.failed', entityType: 'action', entityId: row.id, detail: { reason: why, compensated: allUndone }, traceId: trace });
      return result;
    };

    try {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const seq = i + 1;
      await this.d.store.startStep(row.id, seq, step.system, step.operation, null);
      try {
        const response = await step.run(row.args, ctx, done.map((x) => x.res));
        const res: StepResult = { seq, system: step.system, operation: step.operation, response };
        await this.d.store.finishStep(row.id, seq, 'ok', response);
        done.push({ step, res });
        await this.d.audit.record({ customerId: row.customerId, actor: 'system', event: 'action.step_ok', entityType: 'action', entityId: row.id, detail: { seq, system: step.system, operation: step.operation }, traceId: trace });
      } catch (e) {
        await this.d.store.finishStep(row.id, seq, 'failed', { error: String((e as Error).message) });
        await this.d.audit.record({ customerId: row.customerId, actor: 'system', event: 'action.step_failed', entityType: 'action', entityId: row.id, detail: { seq, system: step.system, operation: step.operation, error: String((e as Error).message) }, traceId: trace });
        const reason = e instanceof AppError ? e.message : e instanceof UpstreamHttpError && e.status < 500 ? `${step.system} refused the request: ${e.message}.` : `We could not complete the ${step.operation} step.`;
        return fail(reason.endsWith('.') ? reason : `${reason}.`);
      }
    }

    // Stage 6: audit (a failure fails the action), then notify (a failure does not).
    const results = done.map((x) => x.res);
    const receipt = def.receipt(row.args, ctx, loan, results);
    const result: ActionResult = { actionId: row.id, status: 'completed', receipt, steps: await this.d.store.steps(row.id) };
    try {
      await this.span('pipeline.audit', () => this.d.audit.record({ customerId: row.customerId, actor: 'system', event: 'action.completed', entityType: 'action', entityId: row.id, detail: { actionType: row.actionType, confirmation: receipt.confirmationNumber, steps: results.map((r) => `${r.system}.${r.operation}`) }, traceId: trace }));
    } catch {
      return fail('We could not record this request in the audit log.');
    }
    try {
      const n = def.notification(row.args, ctx, loan, results);
      await this.span('pipeline.notify', () => this.d.integ.post('notifications', '/messages', { customerId: row.customerId, idempotencyKey: `${row.idempotencyKey}:notify`, body: { ...n, dedupeKey: `${row.idempotencyKey}:notify` } }));
    } catch (e) {
      await this.d.audit.record({ customerId: row.customerId, actor: 'system', event: 'notification.failed', entityType: 'action', entityId: row.id, detail: { error: String((e as Error).message) }, traceId: trace }).catch(() => undefined);
    }
    await this.d.store.transition(row.id, ['executing'], 'completed', { result });
    this.d.loans.invalidate(row.customerId);
    return result;
    } catch (e) {
      // Anything unexpected after execution started still ends in a defined state, never a stuck "executing".
      console.error('[pipeline.execute]', e);
      return fail('Something went wrong while processing your request.');
    }
  }
}
