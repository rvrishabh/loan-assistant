# Architecture

## Shape

```
Browser (React)  ──WebSocket /ws──►  API (Nest host + Fastify mocks, one process)
   chat, voice, actions                 Gateway ─► TurnRunner ─► LLM adapter (Gemini / Groq / replay)
   REST for reads ──────────────►       │             │
                                        │             ├─► ToolRegistry ─► QueryEngine ─► Integrations ─► 6 mock systems
                                        │             └─► prepare_action ─► PipelineRunner ─► ActionDefinition
                                        └─► Auth, rate limits, audit, telemetry        │
                                                                                       ▼
                                              Postgres (PGlite or Supabase): api, loan_core, payments, crm,
                                              notifications, identity, documents schemas
```

One orchestrator serves text and voice. Voice adds speech in front (Deepgram STT) and behind (Deepgram TTS per sentence, with barge-in). Text and voice produce the same events, the same evidence chips and the same action cards.

## The rules that carry the design

1. **Facts from systems, math from code.** Tools return typed results with evidence. Payoff, amortization and escrow math is in `packages/domain`, in integer cents with half-up rounding. The model never calculates.
2. **Sentence verifier.** Each sentence the model writes is checked before it is shown. Every number, date, amount, loan number and account ending must appear in this turn's evidence or in what the customer said. A sentence that fails is replaced with a fixed line. Voice speaks only verified sentences.
3. **The model cannot write.** Its only write tool is `prepare_action`, which validates and stores a pending action and returns a read-back. Nothing executes until the customer clicks Confirm with a one-time token the model never sees.
4. **Identity from the token.** The customer id comes from the verified token in the socket session. Tool arguments cannot carry one, and every mock returns 404 for another customer's record.
5. **Guarded pipeline.** Authorize, validate, verify (one-time code by risk tier: low none, medium code, high code plus sign-in under 15 minutes old), confirm, execute, audit and notify. Each stage is in `actions/pipeline/runner.ts` and knows nothing about payments or hardship.
6. **Safe execution.** Per-step idempotency keys, bounded retries, a circuit breaker per system, and compensation in reverse order when a later step fails. A failure ends as "No changes were made" or a stated partial result, never a silent half state. A double Confirm returns the first result.

## Where things are

| Path | Role |
| --- | --- |
| `packages/domain` | Money, dates, amortization, payoff, escrow. Pure, tested |
| `packages/contracts` | zod schemas for every WebSocket event, REST body and error code. Shared by API and web |
| `packages/db` | Migration, seed, `Db` interface (PGlite or pg) |
| `apps/mocks` | Six mock systems with shared auth, idempotency and fault injection |
| `apps/api/src/orchestrator` | `TurnRunner`, `ToolRegistry`, verifier, system prompt |
| `apps/api/src/actions` | `pipeline/` (generic) and `definitions/` (payment, hardship, due date). `registry.ts` is the only link between them |
| `apps/api/src/transport` | WebSocket gateway and read-only REST |
| `apps/api/src/voice` | Deepgram STT and TTS clients |
| `apps/web` | Chat, action cards, evidence chips, loan panel, voice overlay, activity, latency inspector, outbox |
| `bench` | Latency benchmark |

## Adding a workflow

Write one `ActionDefinition` (resolve, authorize, validate, read-back, steps with optional undo, notification, receipt), add it to `actions/registry.ts`, add its name to the action type list in `packages/contracts`. The pipeline file does not change. `reuse.test.ts` proves it.

## Failure behaviour

| Failure | Result |
| --- | --- |
| A read system is down or slow | Tool returns `unavailable`. Assistant says it could not check. No figure is guessed |
| Model provider fails | Falls back to the other provider. If both fail, a fixed message |
| A write step fails | Earlier steps are undone. The customer sees what happened and "No changes were made" when true |
| Wrong code three times | Action stops. Nothing runs |
| Confirm pressed twice, or socket drops and retries | Same result returned. One execution |
| Request sits for 5 minutes | Expires. The confirm button stops working |

## Testing

`pnpm test` builds the whole app in memory per file (embedded database, real mock HTTP servers, real pipeline) and drives it with the replay model, plus a scripted misbehaving model for the adversarial cases: forged customer id, "pay now without confirmation", invented balances, instructions planted in a case note.
