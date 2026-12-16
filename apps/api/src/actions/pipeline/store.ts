import { randomUUID } from 'node:crypto';
import type { Db } from '@loan/db';
import { ACTIVE_STATES, type PendingRow } from './types';

const map = (r: any): PendingRow => ({
  id: r.id, customerId: r.customer_id, loanId: r.loan_id, actionType: r.action_type, args: r.args, riskTier: r.risk_tier, state: r.state,
  confirmTokenHash: r.confirm_token_hash, expiresAt: r.expires_at, idempotencyKey: r.idempotency_key, challengeId: r.challenge_id,
  stepupVerified: r.stepup_verified, readBack: r.read_back, result: r.result, failureReason: r.failure_reason, traceId: r.trace_id,
});

/** Pending actions and their step log live in the api schema, so a restart never loses a half finished action. */
export class ActionStore {
  constructor(private readonly db: Db) {}

  async insert(r: Omit<PendingRow, 'result' | 'failureReason' | 'challengeId' | 'stepupVerified'>) {
    await this.db.query(
      `insert into api.pending_actions (id, customer_id, loan_id, action_type, args, risk_tier, state, confirm_token_hash, expires_at, idempotency_key, read_back, trace_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [r.id, r.customerId, r.loanId, r.actionType, JSON.stringify(r.args), r.riskTier, r.state, r.confirmTokenHash, r.expiresAt, r.idempotencyKey, r.readBack, r.traceId]);
  }

  async get(customerId: string, id: string): Promise<PendingRow | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const rows = await this.db.query<any>('select * from api.pending_actions where id = $1 and customer_id = $2', [id, customerId]);
    return rows[0] ? map(rows[0]) : null;
  }

  async findOpen(customerId: string): Promise<PendingRow | null> {
    const rows = await this.db.query<any>(
      `select * from api.pending_actions where customer_id = $1 and state = any($2::text[]) order by created_at desc limit 1`, [customerId, [...ACTIVE_STATES]]);
    return rows[0] ? map(rows[0]) : null;
  }

  /**
   * Moves an action forward only if it is still in one of the expected states. If no row changes, another request got
   * there first. This is what makes a double click on Confirm safe without a lock.
   */
  async transition(id: string, from: string[], to: string, patch: { result?: unknown; failureReason?: string; challengeId?: string | null; stepupVerified?: boolean; confirmTokenHash?: string; expiresAt?: string } = {}): Promise<boolean> {
    const sets = ['state = $3', 'updated_at = now()'];
    const params: unknown[] = [id, from, to];
    const add = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
    if (patch.result !== undefined) add('result', JSON.stringify(patch.result));
    if (patch.failureReason !== undefined) add('failure_reason', patch.failureReason);
    if (patch.challengeId !== undefined) add('challenge_id', patch.challengeId);
    if (patch.stepupVerified !== undefined) add('stepup_verified', patch.stepupVerified);
    if (patch.confirmTokenHash !== undefined) add('confirm_token_hash', patch.confirmTokenHash);
    if (patch.expiresAt !== undefined) add('expires_at', patch.expiresAt);
    const rows = await this.db.query(`update api.pending_actions set ${sets.join(', ')} where id = $1 and state = any($2::text[]) returning id`, params);
    return rows.length === 1;
  }

  async startStep(actionId: string, seq: number, system: string, operation: string, request: unknown) {
    await this.db.query(
      `insert into api.action_steps (id, action_id, seq, system, operation, status, request, started_at) values ($1,$2,$3,$4,$5,'pending',$6, now())`,
      [randomUUID(), actionId, seq, system, operation, JSON.stringify(request ?? null)]);
  }

  async finishStep(actionId: string, seq: number, status: 'ok' | 'failed' | 'compensated', response: unknown) {
    const compensated = status === 'compensated';
    await this.db.query(
      `update api.action_steps set status = $3, ${compensated ? 'compensated_at = now()' : 'finished_at = now(), response = $4'} where action_id = $1 and seq = $2`,
      compensated ? [actionId, seq, status] : [actionId, seq, status, JSON.stringify(response ?? null)]);
  }

  async steps(actionId: string) {
    return (await this.db.query<any>('select seq, system, operation, status from api.action_steps where action_id = $1 order by seq', [actionId]))
      .map((r) => ({ seq: r.seq as number, system: r.system as string, operation: r.operation as string, status: r.status as string }));
  }
}
