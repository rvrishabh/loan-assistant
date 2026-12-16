import type { ZodType } from 'zod';
import type { ActionType, Receipt, RiskTier } from '@loan/contracts';
import type { IsoDate } from '@loan/domain';
import type { Integrations } from '../../core/integrations';
import type { LoanFull, LoanScope } from '../../query/scope';

/**
 * The pipeline core knows nothing about payments or hardship. A workflow is one ActionDefinition,
 * registered in actions/registry.ts. Nothing under actions/pipeline imports from actions/definitions.
 */

/** A customer-safe refusal raised by authorize or validate. */
export class RuleError extends Error {}

/** The model must ask the customer something before the action can be prepared. */
export class NeedsInput extends Error {
  constructor(public what: 'loan' | 'payment_method', public options: { label: string; value: string }[]) {
    super(`needs ${what}`);
  }
}

export interface ActionCtx {
  customerId: string;
  actionId: string;
  integ: Integrations;
  loans: LoanScope;
  today: IsoDate;
  signal?: AbortSignal;
  /** Stable idempotency key for the nth write of this action. A retry always sends the same key. */
  keyFor(seq: number): string;
}

export interface StepResult {
  seq: number;
  system: string;
  operation: string;
  response: any;
}

export interface Step<I> {
  system: string;
  operation: string;
  run(input: I, ctx: ActionCtx, prior: StepResult[]): Promise<any>;
  /** Reverses this step when a later step fails. Omit when the step cannot be undone. */
  undo?(input: I, ctx: ActionCtx, result: any, prior: StepResult[]): Promise<void>;
}

export interface ReadBack {
  text: string;
  summary: { label: string; value: string }[];
  /** Figures in the read-back, so the verifier accepts the assistant repeating them. */
  facts: string[];
}

export interface ActionDefinition<Raw = any, I = any> {
  type: ActionType;
  title: string;
  /** What the model may pass to prepare_action. */
  rawSchema: ZodType<Raw>;
  /** Maps the model's loose arguments to ids and exact amounts. May throw RuleError or NeedsInput. */
  resolve(raw: Raw, ctx: ActionCtx): Promise<I>;
  /** The stored, validated shape of the action's arguments. */
  inputSchema: ZodType<I>;
  riskTier(input: I, ctx: ActionCtx): RiskTier;
  /** Stage 1. Ownership and allowed loan state. */
  authorize(input: I, ctx: ActionCtx): Promise<{ loan: LoanFull }>;
  /** Stage 2 business rules. */
  validate(input: I, ctx: ActionCtx, loan: LoanFull): Promise<void>;
  readBack(input: I, ctx: ActionCtx, loan: LoanFull): ReadBack;
  steps(input: I, ctx: ActionCtx, loan: LoanFull): Step<I>[];
  notification(input: I, ctx: ActionCtx, loan: LoanFull, results: StepResult[]): { channel: 'email' | 'sms'; template: string; payload: Record<string, unknown> };
  receipt(input: I, ctx: ActionCtx, loan: LoanFull, results: StepResult[]): Receipt;
}

export type ActionRegistry = Record<ActionType, ActionDefinition>;

export const ACTIVE_STATES = ['prepared', 'authorized', 'validated', 'awaiting_stepup', 'awaiting_confirm', 'executing'] as const;
export const FINISHED_STATES = ['completed', 'rejected', 'stepup_failed', 'declined', 'expired', 'compensated', 'failed'] as const;

export interface PendingRow {
  id: string;
  customerId: string;
  loanId: string | null;
  actionType: ActionType;
  args: any;
  riskTier: RiskTier;
  state: string;
  confirmTokenHash: string;
  expiresAt: string;
  idempotencyKey: string;
  challengeId: string | null;
  stepupVerified: boolean;
  readBack: string | null;
  result: any;
  failureReason: string | null;
  traceId: string | null;
}
