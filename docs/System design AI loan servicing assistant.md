# System design: AI loan servicing assistant

Dec 14, 2026 · @Rishabh

## Summary

This document turns the PRD into a buildable design for a three day effort on free infrastructure. The browser holds one chat surface for text and voice. One NestJS API owns the conversation loop, the query engine, the guarded action pipeline and the speech streams. Six small mock systems, each with its own Supabase schema, stand in for the enterprise estate. Supabase also provides login.

**Key decisions**

1. **One orchestrator for text and voice.** Voice adds only audio transport, so both channels share tools, verification and confirmation, and both can be timed with the same spans.
2. **Accuracy from structure, not from a vector store.** A customer-scoped semantic layer answers named business questions. Calculators in packages/domain do all arithmetic in integer cents. A verifier checks every number and date in a reply against tool evidence.
3. **The model cannot execute.** It can only call prepare\_action. The customer's Confirm click, with a one-time token, moves the action on. This makes the action pipeline a safe reusable capability.
4. **One pipeline, many workflows.** Payments, hardship plans and a stretch due-date change are each a definition object that plugs into the same authorize, validate, verify, confirm, execute and audit stages.
5. **Free tiers shape the design.** Gemini with Groq as fallback, Deepgram for speech, Supabase for login and data, Render for the API and Vercel for the web client. A seed script, provider adapters, rate limit handling and a replay mode absorb the limits found on 14 December 2026.
6. **Measurement is built in.** Fixed span names and pnpm bench produce p50, p95 and p99 figures with mocks at zero and at default delay, committed to the repository.

**How this document is organised.** The free-tier stack comes first because it constrains everything after it. Then come the context diagram, the code structure, the orchestrator, the query engine, the action pipeline, the voice pipeline, the contracts, deployment, observability, failure handling and the open decisions.

## Free-tier stack and its limits

Every paid component in the PRD stack has a free replacement. Limits below were checked on 14 December 2026 and free tiers change often, so confirm each one in its console before the demo.

| Layer | Primary pick | Fallback | What the free tier gives | Catch |
| --- | --- | --- | --- | --- |
| LLM with tool calling | Gemini API free tier | Groq free tier, OpenAI-compatible, using the gpt-oss models | Gemini limits are per project in RPM, TPM and RPD, reset at midnight Pacific, and are shown in AI Studio. Groq needs no card and limits each model separately per organization. | Exact free numbers are only in each console. Groq's public table lists Developer plan figures for gpt-oss-120b of 30 RPM, 1K RPD and 200K TPD. One third-party article says Groq cuts free daily requests to 100 per model on 14 December 2026. Groq's own page does not confirm it, so treat it as a risk. |
| Speech to text | Deepgram streaming, Nova-3 | Browser Web Speech API | New accounts get a 200 dollar credit with no card and no expiry, roughly 43,000 minutes of Nova-3. Pay as you go allows 150 concurrent streaming connections. | Fine for a review period. Credit is one time. |
| Text to speech | Deepgram Aura-2 on the same key | Browser speechSynthesis | Same credit pool. One third-party source says the credit works for TTS, Deepgram's own pricing page does not say, so test one call early. | ElevenLabs free is 10,000 credits a month, about 10 minutes of speech, with no commercial license. That is too small for repeated demo runs. |
| API host | Render free web service | Fly.io | Accepts WebSocket connections, 750 free instance hours a month per workspace, HTTPS included. | Spins down after 15 minutes without an HTTP request or WebSocket message. Waking takes about a minute. The filesystem is wiped on every spin-down, restart and redeploy. Fly's current free allowance was not verified. |
| Web client | Vercel | Same | Static hosting with HTTPS. Check Vercel's current free plan terms. | Needs the API URL and CORS set to match. |
| Auth and database | Supabase free plan | None | 50,000 monthly active users, 500 MB database per project, 2 active projects, unlimited API requests. | Free projects pause after 1 week of inactivity. No connection limit is listed for the free plan, so use the pooled connection string. Limits checked on 14 December 2026. |

**Design rules that follow from these limits**

1. **Seed once, reset on demand.** A deterministic seed script creates the demo users in Supabase Auth and the synthetic data in the database. Running it again resets the demo. The Render disk holds no data, so spin-down and redeploys lose nothing. Benchmark reports are committed to the repository as files.
2. **Provider adapters, not provider code.** One streaming interface with tool calls sits in front of the LLM, STT and TTS. Switching from Gemini to Groq, or from Deepgram to the browser APIs, is an environment variable.
3. **Rate limit handling is part of the design.** A 429 from the LLM triggers one retry with backoff, then the fallback provider, then a clear message in the chat. Per-IP limits stop a reviewer or a bot from draining the shared quota.
4. **Warm start for reviewers.** The web client calls a health endpoint on page load and shows a short waking state while the API starts. A scheduled ping every 10 minutes during the review window keeps the instance up. The same call runs a light database query, because a free Supabase project pauses after a week without activity. If the instance still must never sleep, the smallest paid Render instance removes spin-down, and the design needs no change for it.
5. **Model choice is a measured decision.** The benchmark in the observability section runs the same turns on both LLM providers. The write-up reports which one meets the latency budget and which one the demo uses.

*As of 14 December 2026. Sources: Google AI for Developers rate limits page, Groq rate limits page and community posts, Deepgram pricing page, Render free instances documentation and changelog, ElevenLabs pricing pages.*

## System context

The browser talks to one API process over a single WebSocket for chat, audio and control events, plus REST for reads. The API owns the agent loop, the speech streams and the action pipeline. It calls two kinds of outside systems: free model and speech providers, and six mock enterprise systems.

*Diagram: Text and voice share one orchestrator, and every write goes through the pipeline (system context · 3 zones, 6 mock systems)*

The customer id and scope are derived in the API from the verified Supabase token. The browser never holds a provider key or a mock system address, and the mock systems accept calls only from the API.

## Repository and module structure

A pnpm monorepo keeps the web client, API, mock systems and shared contracts in one repository, so the same zod schemas validate every boundary.

```
apps/web              Vite, React, TanStack Router and Query, React Hook Form, Zod
apps/api              NestJS: gateway, orchestrator, tools, query, actions, voice, telemetry
apps/mocks            Six small Fastify servers, started as child processes of the API
packages/contracts    Zod schemas for WebSocket events, REST DTOs and evidence objects
packages/domain       Entities and deterministic calculators (amortization, payoff, escrow)
bench                 Benchmark CLI, audio fixtures and generated reports
```

**NestJS modules in apps/api**

| Module | Responsibility | Key pieces |
| --- | --- | --- |
| Gateway | WebSocket endpoint for text, audio frames and control events | SessionGateway, event router |
| Session | Token check, customer lookup, loan scope and turn state | AuthGuard, SessionService |
| Orchestrator | One agent loop per turn, cancellation, verifier | TurnRunner, SentenceVerifier |
| Llm | Provider adapters behind one streaming interface | GeminiAdapter, OpenAiCompatAdapter |
| Tools | Tool definitions and registry shared by every workflow | defineTool, ToolRegistry |
| Query | Semantic layer of deterministic metrics over the loan core | MetricsService, LoanScopeRepo |
| Actions | Guarded action pipeline and per-workflow action definitions | PipelineRunner, actions/payment, actions/hardship |
| Voice | Streaming STT and TTS clients, sentence chunker, barge-in | DeepgramSttStream, DeepgramTtsStream |
| Integrations | HTTP clients for the mock systems with retries and circuit breakers | LoanCoreClient, PaymentsClient, CrmClient |
| Audit | Append-only audit log | AuditService |
| Telemetry | Spans for every stage, trace store, latency endpoint | SpanRecorder, TraceController |

**Frontend shape.** One chat route handles text and voice in the same transcript. TanStack Router holds /login, /chat and /outbox. TanStack Query serves the REST reads (loans, audit, trace history). A WebSocket hook feeds a reducer for streaming events. React Hook Form with Zod handles the login form, which signs in through supabase-js.

## Conversation orchestrator

One TurnRunner handles every customer turn, whether the words came from the keyboard or from speech to text. Voice only changes how text enters and leaves the runner.

**Connection state.** Held in memory per WebSocket connection and keyed by the verified Supabase user id: customer id, loan ids, the last 12 messages and the current turn's AbortController. Pending actions are stored in the database, not in memory. The customer id comes from the verified token and a lookup in the customers table, and is injected into every tool call by the registry. It is never a model argument and never appears in a tool schema.

**Turn lifecycle**

1. The gateway validates the inbound event with the zod schema and starts a trace.
2. The runner builds the prompt: a short system prompt, the session summary and the recent messages.
3. It calls the LLM adapter with the tool definitions and streams the reply.
4. On a tool call it runs the tool with a timeout, appends the result as evidence, and loops. The loop stops after 5 iterations.
5. The verifier checks each finished sentence. Every number, date and account detail must match a value in this turn's tool evidence. A sentence that fails is rewritten from the evidence or replaced with a plain statement that the figure could not be confirmed.
6. Verified sentences stream to the browser as text events and, in a voice turn, go to the TTS chunker.
7. The runner closes the trace and stores the turn's spans.

**Provider adapter.** The runner depends on one interface, so Gemini, Groq or a recorded fixture can sit behind it.

```
interface LlmAdapter {
  stream(req: {
    system: string;
    messages: Message[];
    tools: ToolSpec[];
    signal: AbortSignal;
  }): AsyncIterable<LlmEvent>; // text_delta | tool_call | usage | done
}
```

**Tools.** Each tool is defined once with defineTool: a name, a zod input schema, a handler that receives the session, and a flag saying whether it reads or prepares. Read tools run inline. The only write-related tool the model can see is prepare\_action. It validates the request, stores a pending action and returns a read-back summary. There is no execute tool in the model's list.

**Confirming an action.** The browser shows a confirm card with the read-back text and two buttons. The Confirm button sends an action.confirm event carrying a one-time token that the server created when it prepared the action. The server checks the token, the signed-in customer and the expiry, then calls the pipeline. A spoken or typed yes never executes anything, because the model cannot confirm for the customer.

**Streaming and cancellation.** Every turn owns an AbortController. A new customer message, a barge-in event or a socket close aborts the LLM stream, running tools that support signals, and the TTS stream. The runner then drops unspoken text and marks the turn as interrupted in the trace.

**Context control.** Tool results are stored as compact evidence objects with source, field names and values. Only the fields the model needs go back into the prompt, which keeps tokens and latency low on the free tier.

## Query engine and data model

The query engine is a customer-scoped semantic layer, not a vector search. The model asks for named business questions, and deterministic code answers them from the loan core and its neighbours. This is where accuracy comes from.

**Read tools exposed to the model**

| Tool | Answers | Computed by |
| --- | --- | --- |
| get\_loan\_summary | Balance, rate, next due date and amount, status | SQL on the loan core |
| get\_payment\_history | Recent payments with dates, amounts and how each was applied | SQL joined to payments |
| get\_payoff\_quote | Payoff amount for a given date | Calculator: principal plus accrued per-diem interest plus fees |
| get\_amortization\_preview | Effect of an extra principal payment on term and interest | Calculator in packages/domain |
| get\_escrow\_analysis | Escrow balance, upcoming disbursements, expected shortage | Calculator over escrow items |
| get\_open\_cases | Cases and their latest events | CRM mock |
| get\_documents | Statements and notices available to the customer | Documents mock |

**Rules that keep answers correct**

1. Every tool takes the customer scope from the signed-in customer. The repository layer adds the customer id to each query, so a tool cannot return another customer's rows even if the model asks for them.
2. All arithmetic happens in packages/domain with integer cents and a fixed rounding rule. The model quotes numbers and never calculates them.
3. Each result is an evidence object that lists its source system, the fields and the as-of time. The verifier and the UI both read this object, so every number in an answer can show where it came from.
4. Tool descriptions are short and stable. The model chooses among a small set of business questions instead of writing queries.

**Supabase schemas and what each holds**

| Schema | Owner | Main tables |
| --- | --- | --- |
| loan\_core | Loan servicing mock | customers linked to the Supabase user id, loans, transactions, escrow\_accounts, escrow\_items |
| payments | Payments mock | payment\_methods, ach\_transfers with a unique idempotency key |
| crm | CRM mock | cases, case\_events, hardship\_plans |
| notifications | Notifications mock | outbox with delivery status |
| identity | Identity mock | otp\_challenges with expiry and attempt count |
| documents | Documents mock | documents |
| api | API | pending\_actions with state, action\_steps, audit\_log, spans |

One Supabase project holds all schemas. A seed script creates the demo users in Supabase Auth, with email and password, and the same synthetic customers, loans and payment histories in the schemas above. Running it again resets the demo. The mocks reach the database with the service role key, which stays on the API service. Money is stored as integer cents. Timestamps are stored as timestamptz in UTC and calendar dates as date. Each mock reads its latency and failure settings from environment variables so the benchmark can run with and without injected delay. Every database call is a network hop, so the benchmark reports database time as its own span.

## Action pipeline

The action pipeline is the reusable platform capability. Every write the assistant can cause goes through the same six stages, and each workflow plugs in its own definition. The model can only reach the first state. The customer's Confirm click moves the action past the confirm stage.

*Diagram: The model can only start an action; the customer confirms it (action pipeline · 7 states, 4 exits)*

Warning-coloured boxes are exits. A rejected or failed action is never retried silently. The customer sees the reason and the audit log records it.

**What each stage does**

| Stage | Check | On failure |
| --- | --- | --- |
| Authorize | The session's customer owns the loan and the action type is allowed for the loan's status | Rejected with a reason |
| Validate | Zod input schema, business rules such as amount above zero and not above the payoff, and limits | Rejected with a reason |
| Verify | A risk tier chosen by the action definition decides whether an OTP step-up is needed. The identity mock sends a code and checks it. | Action cancelled |
| Confirm | The server builds a read-back from the validated values. The customer presses Confirm, which sends a one-time token created at prepare time. | Action expires |
| Execute | Calls the target mock systems with an idempotency key, bounded retries with backoff on timeouts and 5xx only, and a circuit breaker per integration | Completed steps are compensated |
| Audit and notify | Writes the audit row with actor, action, inputs, outputs and trace id, then queues the customer notification | Audit failure fails the action |

**Idempotency.** The key is a hash of the pending action id and is stored on the pending action. The payments mock stores it under a unique constraint and returns the original result when it sees the key again, so a retry or a double click cannot move money twice.

**Compensation.** Each execute step may declare an undo. If step three fails, the pipeline runs the undo of steps two and one in reverse order, records each result, and marks the action failed with the reason. The pending action and its step log live in the api schema, so a restart does not lose track of a half finished action.

**How a workflow plugs in.** A workflow supplies one definition object. The pipeline code does not change between workflows.

```
interface ActionDefinition<I> {
  name: string;                       // makePrincipalPayment, requestHardshipPlan
  input: ZodType<I>;
  riskTier(input: I, ctx: Ctx): 'low' | 'medium' | 'high';
  authorize(input: I, ctx: Ctx): Promise<void>;
  readBack(input: I): string;
  steps: Step<I>[];                   // each: run() and optional undo()
  notify(result: Result): Notification;
}
```

**Reuse demonstration.** Workflow one, makePrincipalPayment, uses the payments and loan systems with step-up above its risk threshold. Workflow two, requestHardshipPlan, uses the CRM and notifications systems. A third stretch workflow, changeDueDate, is added by writing one more definition. The write-up shows the diff for it as proof that the pipeline is shared.

## Voice pipeline on the free stack

The voice path is a cascade: speech to text, the same orchestrator as text, then text to speech. Keeping the orchestrator in the middle means voice gets the same tools, the same verifier and the same confirm rule as chat, and every stage can be timed on its own.

*Diagram: Voice turns stream sentence by sentence, and barge-in cancels every stream (voice turn and barge-in · 5 participants)*

The top half is one normal turn. The highlighted half is what happens when the customer speaks while the assistant is still talking.

**Design points**

1. **Transport.** The browser captures the microphone with echo cancellation turned on and sends audio frames as binary WebSocket messages. Control events, such as start, stop and interrupt, are JSON on the same socket. Browsers allow microphone access only over HTTPS, which the Render URL provides.
2. **End of speech.** The design relies on the speech provider's own end-of-speech events instead of a custom detector. Partial transcripts feed the on-screen caption while the customer talks. The final transcript starts the turn. Confirm the exact event names in the provider docs when wiring it.
3. **Sentence chunking.** The orchestrator emits verified sentences. The voice module sends each sentence to TTS as soon as it arrives, so the customer hears the first sentence while the rest is still being generated. This is the main lever on time to first audio.
4. **Barge-in.** The browser watches for customer speech while audio plays and sends an interrupt event. The voice module aborts the turn, closes the TTS stream and tells the browser to stop playback. Queued audio is dropped. The unspoken part of the answer is marked as cut off in the transcript.
5. **Confirmation by hand.** In voice mode the assistant reads the action summary aloud, and the customer still presses Confirm on screen. Voice alone cannot execute an action.
6. **Spans.** The voice module records the time of end of speech, final transcript, first LLM token, first sentence, first TTS audio byte and first audio played. These feed the latency report.

**Degradation ladder**

| Condition | Behaviour |
| --- | --- |
| Deepgram credit used up or provider error | Fall back to the browser Web Speech API for STT and speechSynthesis for TTS, with a visible badge saying so |
| Browser has no speech support | Voice button is disabled and the chat works as text |
| LLM rate limit during a voice turn | One retry, then the fallback LLM, then a spoken apology and an offer to try again |

## WebSocket and HTTP contracts

All payloads are defined once as zod schemas in packages/contracts. The API validates every inbound message with them and the web client uses the same types. A message that fails validation is dropped with an error event and a trace entry. Every REST call carries the Supabase access token as a bearer token. The WebSocket carries it in the first message, because browsers cannot set headers on a WebSocket, and the API verifies it before it accepts any other event. The API design document is the full reference. It adds the auth, auth.ok and action.verify events, GET /me, GET /actions/pending and the final list of error codes.

**WebSocket events, one socket per session at /ws**

| Direction | Event | Payload | Purpose |
| --- | --- | --- | --- |
| Client to server | chat.message | text, client message id | A typed customer turn |
| Client to server | voice.start, voice.stop | none | Open and close the microphone stream |
| Client to server | voice.frame | binary audio | Microphone data |
| Client to server | voice.interrupt | none | Barge-in |
| Client to server | action.confirm, action.cancel | pending action id, one-time token | Customer decision on a prepared action |
| Server to client | turn.started | turn id | Starts the trace for the turn |
| Server to client | text.delta | turn id, sentence, verified flag | Streamed assistant text |
| Server to client | transcript.partial, transcript.final | text | Live captions of the customer's speech |
| Server to client | tool.status | tool name, state | Shows which lookup is running |
| Server to client | evidence | evidence objects for the turn | Source chips shown under the answer |
| Server to client | action.prepared | read-back text, risk tier, token, expiry | Renders the confirm card |
| Server to client | action.step\_up | challenge id | Asks for the OTP |
| Server to client | action.result | status, receipt or reason | Final state of the action |
| Server to client | audio.chunk, audio.end | binary audio | Assistant speech |
| Server to client | turn.done | turn id, timings | Closes the turn and feeds the latency overlay |
| Server to client | error | code, message, retryable flag | Any failure the customer should see |

**HTTP endpoints**

| Method and path | Purpose |
| --- | --- |
| Supabase Auth, called from the browser | Email and password login with the seeded demo users. The browser receives a token and sends it to the API. |
| GET /loans, GET /loans/:id | Loan list and detail for the signed-in customer, used by the side panel |
| GET /audit | Audit rows for the signed-in customer, shown in an audit view |
| GET /traces/:turnId | Spans for one turn, used by the latency overlay |
| GET /metrics/latency | Percentiles from the latest benchmark run and the live session |
| GET /healthz | Liveness for Render and the warm-up call from the browser |

**Mock system APIs.** Each mock exposes plain JSON over HTTP on a local port and accepts a shared internal token. The integration clients in the API call them with a timeout, retries on safe reads, and a circuit breaker. A header, x-idempotency-key, is required on every write endpoint.

**Shared mock behaviour.** The six mocks are small Fastify servers built from one shared plugin, so they all behave the same way:

- **Token check.** Every route except `/healthz` requires the `x-internal-token` header. A wrong or missing token returns 401.
- **Customer scope.** The API sends the verified customer id in the `x-customer-id` header. The mock filters on it. An id that belongs to another customer returns 404, the same as an id that does not exist, so a mock never confirms that someone else's record exists.
- **Validation.** Request and response bodies use the zod schemas in `packages/contracts`. A bad body returns 422.
- **Idempotency.** Every write requires `x-idempotency-key`. The mock stores the key under a unique constraint and returns the first result when it sees the key again. The same key with a different body returns 409.
- **Fault injection.** `MOCK_DELAY_MS` adds a fixed delay to every response, and `MOCK_FAULT_RATE` makes that fraction of requests return 503. The benchmark and the failure demo use these.
- **Health.** `GET /healthz` needs no token and runs a trivial query on the mock's own schema.

**Mock endpoints.** The paths below are the planned surface. Reads feed the query tools, and writes are called only by the action pipeline. Each write has a compensating call, which the executor uses to undo it.

| Mock | Reads | Writes | Compensation |
| --- | --- | --- | --- |
| Loan servicing | `GET /loans`, `GET /loans/:id`, `GET /loans/:id/transactions`, `GET /loans/:id/escrow` | `POST /loans/:id/principal-payments`, `POST /loans/:id/due-date-changes` | `POST /loans/:id/principal-payments/:paymentId/reverse`, `POST /loans/:id/due-date-changes/:changeId/reverse` |
| Payments | `GET /payment-methods`, `GET /transfers?loanId=` | `POST /transfers` | `POST /transfers/:id/reverse` |
| CRM | `GET /cases?status=`, `GET /cases/:id` | `POST /cases`, `POST /hardship-plans` | `POST /hardship-plans/:id/cancel` |
| Notifications | `GET /messages` for the demo outbox view | `POST /messages` | none, a sent message cannot be recalled |
| Identity | none | `POST /otp/challenges`, `POST /otp/challenges/:id/verify` | none, a challenge simply expires |
| Documents | `GET /documents?loanId=`, `GET /documents/:id` | none | none |

A principal payment touches two mocks. The executor first creates the transfer in Payments, then posts the principal payment in Loan servicing, then queues the notification. If the ledger post fails, the executor reverses the transfer. Each call carries the action's idempotency key, and each mock stores it separately, so the same key can safely go to more than one mock.

**Versioning and errors.** There is no version prefix or version field, because the client and the API deploy together. Every error uses one shape and a closed list of codes, defined in the API design, for example validation\_failed, auth\_invalid, action\_wrong\_state, upstream\_unavailable and rate\_limited, so the UI can map each one to a plain message.

## Deployment, config and secrets

**Topology.** Three managed pieces. The web client is a Vite build hosted on Vercel. Supabase provides login and the Postgres database. The API runs as one Render web service. The six mock systems start as child processes of the API on localhost ports, because a free Render web service cannot receive private network traffic from other services and a second paid service is not needed. Only the API port is public.

**Why Render first.** It gives HTTPS for the microphone, accepts WebSocket connections and has a free web service. Its limits are the 15 minute idle spin-down and the wiped filesystem, and the design handles them through the warm-up call and by keeping all data in Supabase. Fly.io remains a valid option. Its current free allowance and WebSocket behaviour were not verified, so check them before choosing it.

**Environments**

| Environment | How it runs | Notes |
| --- | --- | --- |
| Local | pnpm install, copy .env.example to .env, pnpm dev | Web on Vite, API and mocks together, no Docker needed. The same hosted Supabase project is used. |
| Hosted demo | Render web service for the API and Vercel for the web client, deployed from the main branch | Own keys in service environment variables |
| Replay | LLM\_PROVIDER=replay | Recorded model, STT and TTS fixtures, used for offline review and for stable benchmark runs |

**Configuration, all through environment variables**

| Variable | Purpose |
| --- | --- |
| LLM\_PROVIDER, LLM\_FALLBACK | gemini, groq or replay |
| GEMINI\_API\_KEY, GROQ\_API\_KEY, DEEPGRAM\_API\_KEY | Provider keys, set only on the API service |
| INTERNAL\_TOKEN | Shared token between the API and the mocks |
| CORS\_ORIGIN | The Vercel production origin. Preview deployments need their own entry or a pattern. |
| MOCK\_DELAY\_MS, MOCK\_FAULT\_RATE | Injected latency and failures for the benchmark and for the failure demo |
| DAILY\_TURN\_CAP, PER\_IP\_TURNS\_PER\_MINUTE | Guards that protect free quotas from a public URL |
| SUPABASE\_URL, SUPABASE\_SERVICE\_ROLE\_KEY | Token verification and database access, set only on the API service |
| VITE\_API\_URL, VITE\_SUPABASE\_URL, VITE\_SUPABASE\_ANON\_KEY | Public build-time settings on Vercel. The anon key is meant to be public. |

**Secrets and safety on a public URL**

1. Provider keys exist only in the API service environment. The same holds for the Supabase service role key. The browser never receives them and the repository contains only .env.example.
2. The demo uses synthetic customers only. Login uses seeded demo credentials that the login page shows, so there is no real credential to protect.
3. A daily turn cap and a per-IP rate limit protect the free quotas. When the cap is hit, the chat says so and offers the replay mode.
4. Logs hold trace ids and tool names, not full message bodies.
5. The build runs type checks and unit tests for the calculators and the pipeline before deploy.

**Run instructions for the submission.** The README lists three commands for local use: install, dev and bench. It also lists the hosted URL, the demo logins and the environment variables, so a reviewer can run the project without reading the code.

## Observability and latency measurement

Performance evidence is a submission item, so measurement is built in from the first turn instead of added at the end.

**Spans.** A small SpanRecorder wraps each stage and stores name, start, end and turn id. Spans are written to the api schema in Supabase and returned by GET /traces/:turnId. Names are fixed so reports compare across runs: ws.receive, stt.final, orchestrator.total, llm.first\_token, tool.\<name>, verifier.sentence, tts.first\_byte, ws.first\_audio, pipeline.\<stage>, mock.\<system> and db.\<schema>, which isolates the database round trip.

**Targets from the PRD.** These are targets, not measurements yet. Voice, from end of speech to first audio: p50 1.5 s and p95 2.5 s. Text, first token: p50 1.2 s. Barge-in, from customer speech to playback stopped: p50 250 ms and p95 400 ms.

**Starting budget for the 1.5 s voice median.** This split is a planning aid and gets replaced by measured numbers.

| Stage | Starting allocation |
| --- | --- |
| End of speech to final transcript | 300 ms |
| Orchestrator start to first LLM token, including any tool call | 600 ms |
| First sentence verified and chunked | 100 ms |
| TTS first audio byte | 250 ms |
| Network and playback start in the browser | 250 ms |

The tool-call round trip is the stage most likely to exceed its allocation, because the model must call a tool and then write the answer. Two mitigations are in the design: small compact tool results, and a streaming reply that starts as soon as the first sentence passes the verifier.

**Benchmark harness.** pnpm bench runs scripted scenarios against a running API and writes a JSON file plus a Markdown table of p50, p95 and p99 per span. It does three things:

1. Text scenarios: balance question, payoff quote, payment preparation and confirm, hardship request.
2. Voice scenarios: pre-recorded audio fixtures sent as frames, so the full voice path is measured without a person speaking.
3. Two runs per scenario: mocks at zero delay to isolate model and speech cost, and mocks at their default delay to show backend cost.

The same scenarios run on each LLM provider. The reports are committed to the repository under bench/results, which keeps them with the code.

**Live overlay.** The web client shows the last turn's time to first token and time to first audio in a small overlay, taken from the turn.done event. This lets a reviewer see latency while using the app, with no need to open the report.

**What is deliberately not measured.** Free-tier provider latency varies by time of day. The report states the date, region and provider settings of each run and does not generalise beyond them.

## Failure modes and graceful degradation

A review demo meets failures that a lab demo does not: sleeping hosts, exhausted free quotas and slow providers. Each one has a planned behaviour, and the MOCK\_FAULT\_RATE setting lets the failure cases be shown on purpose.

| Failure | What the customer sees | What the system does |
| --- | --- | --- |
| Render instance asleep | A short waking state on page load | Health call on load, scheduled ping during the review window, retry of the socket connection with backoff |
| WebSocket drops mid-turn | A reconnecting notice, then the transcript restored | The browser reconnects and sends its token again. Turn state is rebuilt and the pending action is read from the database, where the confirm token is rechecked. |
| LLM 429 or timeout | A short delay, then an answer | One retry with backoff, then the fallback provider, then a plain message |
| Model proposes a number not in evidence | Corrected or hedged sentence | The verifier rewrites from evidence or states that the figure could not be confirmed. The event is counted in the trace. |
| Tool call fails | A message naming what could not be looked up | The error returns to the model as a tool result, with the retryable flag from the integration client |
| Mock system slow or down | A message that the system is unavailable | Circuit breaker opens, reads return a clear error, writes fail before execute and nothing is half done |
| Failure in the middle of an action | A failure notice with the reason | Compensation runs in reverse order and the audit log records each step |
| Duplicate confirm click or retry | One receipt | The idempotency key makes the second call return the first result |
| STT or TTS provider error | A badge showing the browser speech fallback | Switch to Web Speech API for that session |
| Daily cap or IP limit reached | A message and an offer to use replay mode | The API refuses new LLM turns and serves recorded fixtures |
| Supabase project paused or unreachable | Login or lookups fail with a clear message | The warm-up call runs a light query to keep the project active. Open the app once before sharing the link. A paused project can be restored from the Supabase dashboard. |

**Failure demo.** A hidden query parameter on the demo URL turns on a fault rate for one mock, so a reviewer can watch the circuit breaker, the compensation and the audit entries during a real action. The write-up links to this demo as evidence that the pipeline handles partial failure.

## Open decisions

| Decision | Options | Leaning and why |
| --- | --- | --- |
| Hosting for the review period | Render free with warm-up ping, smallest paid Render instance, Fly.io with a volume | Render free for build and early review. Move to the smallest paid instance if the reviewer window is long, since it removes the one minute wake-up at no design cost. |
| Primary LLM | Gemini free tier, Groq free tier | Decide from the benchmark: the one that meets the text and voice budgets with tool calls. Keep the other as the fallback. |
| Does Deepgram's free credit cover TTS | Yes, no, unclear in its own pricing page | Test one TTS call on day one. If it is not covered, use browser speechSynthesis for the demo and keep Deepgram for STT only. |
| Groq free-tier daily cap after 14 December 2026 | Unchanged, or cut to a low number as one article reports | Check the limits page in the Groq console before relying on it. The fallback role is safe either way. |
| Orchestration library | Own loop, LangGraph for the confirm and resume state only | Own loop. Revisit only if pending-action state becomes hard to reason about, and then justify it in the write-up. |
| Voice quality | Deepgram Aura-2, browser speech | Deepgram for the demo. Browser speech stays as the fallback and the offline option. |
| Where data lives | Supabase for everything, or SQLite for the mocks and Supabase for API data | Supabase for everything. One storage style and one seed script, and audit data persists. The extra network hop is measured and reported in the benchmark. |
| Login method | Supabase Auth with seeded email and password users, an own cookie session, or no login | Supabase Auth: no custom auth code, and the login page shows the demo credentials. The API verifies the token and derives the customer id. |
