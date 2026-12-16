import { z } from 'zod';

/* ---------- conventions: money in integer cents, dates YYYY-MM-DD, times ISO UTC ---------- */
export const uuid = z.string().uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const cents = z.number().int();

/* ---------- errors ---------- */
export const ERROR_CODES = [
  'auth_invalid', 'not_found', 'validation_failed', 'turn_in_progress', 'action_not_found', 'action_wrong_state',
  'action_token_invalid', 'stepup_failed', 'rate_limited', 'upstream_unavailable', 'internal',
] as const;
export const errorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCode>;

export const errorBody = z.object({
  code: errorCode,
  message: z.string(),
  retryable: z.boolean(),
  requestId: z.string(),
  details: z.unknown().optional(),
  retryAfterMs: z.number().optional(),
});
export const errorEnvelope = z.object({ error: errorBody });
export type ErrorBody = z.infer<typeof errorBody>;

/* ---------- evidence: one schema for every tool ---------- */
export const evidence = z.object({
  id: z.string(),
  source: z.object({ system: z.string(), recordId: z.string() }),
  label: z.string(),
  value: z.string(),
  asOf: z.string(),
  /** Display strings the verifier may match numbers and dates against, e.g. "$2,140.80", "Jan 1, 2027". */
  facts: z.array(z.string()),
});
export type Evidence = z.infer<typeof evidence>;

/* ---------- REST DTOs ---------- */
export const escrowSummary = z.object({
  balanceCents: cents, monthlyEscrowCents: cents, shortageCents: cents,
}).nullable();

export const loanSummary = z.object({
  id: uuid,
  loanNumber: z.string(),
  loanType: z.enum(['mortgage', 'auto']),
  propertyAddress: z.string(),
  status: z.enum(['current', 'late', 'paid_off']),
  principalBalanceCents: cents,
  interestRateBps: z.number().int(),
  monthlyPrincipalInterestCents: cents,
  nextDueDate: isoDate,
  outstandingFeesCents: cents,
  escrow: escrowSummary,
});
export type LoanSummary = z.infer<typeof loanSummary>;

export const me = z.object({ customerId: uuid, fullName: z.string(), email: z.string() });
export type Me = z.infer<typeof me>;

export const ACTION_TYPES = ['make_principal_payment', 'request_hardship_plan', 'change_due_date'] as const;
export const actionType = z.enum(ACTION_TYPES);
export type ActionType = z.infer<typeof actionType>;

export const ACTION_STATUSES = ['completed', 'rejected', 'stepup_failed', 'declined', 'expired', 'failed'] as const;
export const actionStatus = z.enum(ACTION_STATUSES);
export type ActionStatus = z.infer<typeof actionStatus>;

export const riskTier = z.enum(['low', 'medium', 'high']);
export type RiskTier = z.infer<typeof riskTier>;

export const receipt = z.object({
  confirmationNumber: z.string(),
  lines: z.array(z.object({ label: z.string(), value: z.string() })),
  newBalanceCents: cents.optional(),
  noChanges: z.boolean().optional(),
});
export type Receipt = z.infer<typeof receipt>;

export const actionPrepared = z.object({
  actionId: uuid,
  actionType,
  readBack: z.string(),
  summary: z.array(z.object({ label: z.string(), value: z.string() })),
  riskTier,
  confirmToken: z.string(),
  expiresAt: z.string(),
  needsStepUp: z.boolean(),
  challengeId: uuid.nullable().optional(),
  state: z.string(),
});
export type ActionPrepared = z.infer<typeof actionPrepared>;

export const actionResult = z.object({
  actionId: uuid,
  status: actionStatus,
  receipt: receipt.optional(),
  reason: z.string().optional(),
  steps: z.array(z.object({ system: z.string(), operation: z.string(), status: z.string() })).optional(),
});
export type ActionResult = z.infer<typeof actionResult>;

export const auditRow = z.object({
  id: uuid, at: z.string(), actor: z.enum(['customer', 'assistant', 'system']), event: z.string(),
  entityType: z.string(), entityId: z.string(), detail: z.record(z.string(), z.unknown()),
});
export type AuditRow = z.infer<typeof auditRow>;

export const span = z.object({
  traceId: z.string(), spanId: z.string(), parentSpanId: z.string().nullable(), name: z.string(),
  startedAt: z.string(), durationMs: z.number(), attrs: z.record(z.string(), z.unknown()).optional(),
});
export type Span = z.infer<typeof span>;

export const timings = z.object({
  totalMs: z.number(),
  firstTokenMs: z.number().nullable(),
  firstSentenceMs: z.number().nullable(),
  firstAudioMs: z.number().nullable().optional(),
  sttFinalMs: z.number().nullable().optional(),
  toolMs: z.number(),
  verifierMs: z.number(),
  llmProvider: z.string().optional(),
});
export type Timings = z.infer<typeof timings>;

export const latencyStat = z.object({ name: z.string(), count: z.number(), p50: z.number(), p95: z.number(), p99: z.number() });
export type LatencyStat = z.infer<typeof latencyStat>;

/* ---------- WebSocket: client -> server ---------- */
export const clientEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth'), token: z.string().min(1) }),
  z.object({ type: z.literal('chat.message'), clientMessageId: z.string().min(1).max(100), text: z.string().min(1).max(4000), channel: z.enum(['text', 'voice']).optional() }),
  z.object({ type: z.literal('voice.start'), sampleRate: z.number().optional() }),
  z.object({ type: z.literal('voice.stop') }),
  z.object({ type: z.literal('voice.interrupt') }),
  z.object({ type: z.literal('action.verify'), actionId: uuid, challengeId: uuid, code: z.string().min(4).max(10) }),
  z.object({ type: z.literal('action.confirm'), actionId: uuid, confirmToken: z.string().min(1) }),
  z.object({ type: z.literal('action.cancel'), actionId: uuid }),
]);
export type ClientEvent = z.infer<typeof clientEvent>;

/* ---------- WebSocket: server -> client ---------- */
export const serverEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth.ok'), customerId: uuid, voice: z.object({ stt: z.string(), tts: z.string() }), llm: z.string() }),
  z.object({ type: z.literal('turn.started'), turnId: z.string(), clientMessageId: z.string().optional() }),
  z.object({ type: z.literal('transcript.partial'), text: z.string() }),
  z.object({ type: z.literal('transcript.final'), text: z.string() }),
  z.object({ type: z.literal('tool.status'), turnId: z.string(), tool: z.string(), state: z.enum(['running', 'done', 'failed']), label: z.string().optional() }),
  z.object({ type: z.literal('evidence'), turnId: z.string(), items: z.array(evidence) }),
  z.object({ type: z.literal('text.delta'), turnId: z.string(), sentence: z.string(), verified: z.boolean() }),
  z.object({ type: z.literal('action.prepared'), turnId: z.string().optional() }).extend(actionPrepared.shape),
  z.object({ type: z.literal('action.step_up'), actionId: uuid, challengeId: uuid, hint: z.string().optional() }),
  z.object({ type: z.literal('action.result'), turnId: z.string().optional() }).extend(actionResult.shape),
  z.object({ type: z.literal('audio.end'), turnId: z.string() }),
  z.object({ type: z.literal('voice.state'), state: z.enum(['listening', 'speech_started', 'idle', 'speaking', 'stopped']) }),
  z.object({ type: z.literal('turn.done'), turnId: z.string(), timings, interrupted: z.boolean().optional() }),
  z.object({ type: z.literal('error'), error: errorBody }),
]);
export type ServerEvent = z.infer<typeof serverEvent>;

/** Default tool label shown while a lookup runs. */
export const TOOL_LABELS: Record<string, string> = {
  get_loan_summary: 'Checking your loan record',
  get_payment_history: 'Checking payment history',
  get_payoff_quote: 'Calculating your payoff quote',
  get_amortization_preview: 'Projecting the effect on your loan',
  get_escrow_analysis: 'Checking your escrow account',
  get_open_cases: 'Checking your open cases',
  get_documents: 'Looking up your documents',
  lookup_policy: 'Looking up servicing policy',
  prepare_action: 'Preparing your request',
};

/** Demo logins shown on the sign-in page. Synthetic customers only. */
export const DEMO_ACCOUNTS = [
  { email: 'maya.rao@example.com', name: 'Maya Rao', password: 'LoanDemo!2026', note: 'Home loan with escrow and an auto loan, both current' },
  { email: 'dev.malhotra@example.com', name: 'Dev Malhotra', password: 'LoanDemo!2026', note: 'Home loan 35 days past due, hardship eligible' },
  { email: 'elena.park@example.com', name: 'Elena Park', password: 'LoanDemo!2026', note: 'Escrow shortage after a tax increase' },
  { email: 'sam.okafor@example.com', name: 'Sam Okafor', password: 'LoanDemo!2026', note: 'Single loan, paid ahead' },
] as const;
