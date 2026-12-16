# PRD: AI loan servicing assistant (text and voice PoC)

Dec 11, 2026 · @Rishabh

## Overview

This PRD defines a three-day proof of concept: an AI loan-servicing assistant that answers customer-specific questions and completes account actions through text chat and live voice, on top of mock enterprise systems. The brief says assessors weigh engineering decisions and what fits in limited time, so the scope is a thin, real vertical slice with measured performance, not broad feature coverage.

**Product in one line.** A borrower signs in, asks about their loan by typing or speaking, and gets an accurate answer or a completed, audited action.

**What the brief asks for, and how this PRD answers it**

| Required item | Answer in this PRD |
| --- | --- |
| Working app, text and live voice | React web app with chat and hands-free voice sharing one session |
| Functional backend | NestJS API with a query engine, an action pipeline and six mock systems |
| Reusable component | Guarded action pipeline, shown in a payment flow and a hardship flow |
| Performance evidence | Per-stage spans and a benchmark CLI reporting p50, p95 and p99 |
| Technical explanation | A two-page ARCHITECTURE.md covering decisions and trade-offs |
| Source code | Monorepo, one-command start, seeded data, tests |

**Design principles**

- One brain, two channels. A single orchestrator serves text and voice. Voice only adds audio transport.
- Facts from systems, math from code. The model chooses tools and phrases answers. Balances, payoff quotes and dates come from deterministic functions over system data.
- Not an LLM on a vector database. Answers rest on structured, customer-scoped queries and calculations. Document retrieval is limited to a small policy lookup.
- Every write is gated. One pipeline handles verification, validation, confirmation, execution and audit.
- Measure everything. Each turn emits spans, so latency claims come from data.

## Goals, non-goals and success criteria

The PoC succeeds if five journeys work end to end in both channels, the answers are provably correct for the signed-in customer, and the second workflow reuses the first workflow's pipeline unchanged.

**Goals**

- Demonstrate five real customer journeys in text and in voice.
- Show answers that are correct for this customer, with evidence a reviewer can inspect.
- Show write actions that are safe: verified, confirmed, idempotent and audited.
- Prove reuse by running a second workflow through the same pipeline with no change to its core code.
- Back every latency statement with measurements from the repo's own benchmark.

**Non-goals**

- Production authentication, real banking integrations or real personal data.
- Regulatory completeness. The PoC shows guardrails and disclaimers, not compliance.
- Multiple languages, telephony or native mobile apps.
- Model fine-tuning or a generic retrieval platform.

**Success criteria** (latency figures are targets until the benchmark reports measured values)

| Criterion | Target | How it is verified |
| --- | --- | --- |
| Core journeys complete | 5 of 5 in text, 5 of 5 in voice | Playwright scripts and a recorded demo |
| Numeric exactness | 100% of balances, dates and payoff amounts match the calculators | Golden set of about 40 utterances |
| Customer isolation | 0 cross-customer reads | Adversarial tests with forged ids and prompt injection |
| Write safety | 0 writes without verification and explicit confirmation | Pipeline tests and audit log checks |
| Reuse | Second workflow added with 0 edits to pipeline core | Git diff stat reported in the README |
| Voice latency | End of speech to first audio: p50 under 1.5 s, p95 under 2.5 s | Benchmark CLI on recorded audio fixtures |
| Text latency | First token p50 under 1.2 s | Benchmark CLI |
| Setup | Clean clone runs with one command and documented env keys | Fresh-machine test |

## Personas and customer journeys

Five core journeys cover reads, computed answers, explanations and two write actions, which is enough to exercise every layer without spreading the build thin.

**Primary persona: the borrower.** Maya Rao (synthetic) has a 30-year home loan with escrow and an auto loan with the same lender. She wants quick answers and small account changes without a call queue, and often asks while driving or cooking, which is why voice matters.

**Secondary persona: the servicing reviewer.** The assessor who opens the inspector to see which tools ran, what evidence backed each answer and how long each stage took.

| ID | Journey | Example utterance | Kind | Systems touched | Priority |
| --- | --- | --- | --- | --- | --- |
| J1 | Balance and next payment | "What do I owe, and when is my next payment due?" | Read | Loan core | Core |
| J2 | Payoff quote for a date | "What would it take to pay off the home loan on January 15?" | Computed read | Loan core, payoff calculator | Core |
| J3 | One-time principal payment | "Pay 500 extra toward principal from my checking account." | Action | Identity, Payments, Loan core, Notifications | Core, workflow 1 |
| J4 | Escrow and payment change | "Why did my monthly payment go up?" | Explanation | Loan core, policy lookup | Core |
| J5 | Hardship request | "I lost my job and might miss next month's payment." | Action with eligibility | CRM and cases, Loan core, Notifications, Identity | Core, workflow 2 |
| J6 | Change due date | "Move my due date to the 20th." | Action | Loan core, Notifications | Stretch, third reuse |
| J7 | Hand off to a person | "Let me talk to someone." | Handoff | CRM and cases | Stretch |

**Behaviors every journey must handle**

- Ambiguity: when Maya has two loans, the assistant asks which one before answering.
- Unauthorized requests: a question about someone else's loan is refused without revealing whether it exists.
- Out of scope: legal or tax advice gets a short refusal and an offer to hand off.
- Downstream failure: a mock system outage produces an honest status message and a retry offer, never an invented answer.
- Interruption in voice: the user can cut in mid-sentence and the assistant stops speaking within a few hundred milliseconds.

## Functional requirements

P0 items are required for the submission; P1 items are built only if the gates below pass on time.

| ID | Requirement | Priority |
| --- | --- | --- |
| T1 | Text: stream tokens over WebSocket with tool-activity status such as "Checking your loan record" | P0 |
| T2 | Text: render balances, payoff quotes and confirmations as cards built from evidence objects, not parsed from prose | P0 |
| T3 | Text: keep session memory so "that loan" and "the same amount" resolve | P0 |
| T4 | Text: inspector drawer per turn with tool calls, evidence, verifier result and latency waterfall | P0 |
| V1 | Voice: hands-free mode with browser mic capture, streaming audio upload and server-side end-of-speech detection | P0 |
| V2 | Voice: streaming speech-to-text with a live partial transcript | P0 |
| V3 | Voice: streaming text-to-speech that starts at the first complete clause | P0 |
| V4 | Voice: barge-in, where user speech stops playback and cancels in-flight generation | P0 |
| V5 | Voice: spoken-friendly output with natural numbers and dates, long lists summarized and details pushed to the chat | P1 |
| V6 | Voice: push-to-talk fallback, and typed input during a voice session shares one transcript | P1 |
| Q1 | Query: semantic layer of named deterministic metrics (balance, payoff as of a date, next due date, year-to-date interest, escrow change) | P0 |
| Q2 | Query: customer id comes from the session and is enforced in the data layer, and the model never supplies it | P0 |
| Q3 | Query: tools have zod schemas and validated arguments, and invalid calls return typed errors to the model | P0 |
| Q4 | Query: disambiguate when a customer has more than one loan | P0 |
| Q5 | Query: per-sentence verifier requiring every number and date in a reply to appear in tool evidence, else the sentence is regenerated or replaced by a template | P0 |
| Q6 | Query: policy lookup over about 15 snippets for explanation questions, with source labels | P1 |
| A1 | Actions: declared as config with schema, risk tier, allowed loan states, confirmation template, executors and compensation | P0 |
| A2 | Actions: run the six-stage pipeline described under the reusable capability | P0 |
| A3 | Actions: idempotency key on every write so a repeated Confirm click or a retry never double-charges | P0 |
| A4 | Actions: retries with backoff and a circuit breaker per downstream system | P1 |
| A5 | Actions: append-only audit log with actor, action, inputs, evidence, outcome and trace id | P0 |
| I1 | Integrations: six mock systems behind HTTP APIs with their own data stores | P0 |
| I2 | Integrations: configurable latency and fault injection per system | P1 |
| O1 | Observability: a span for every stage, including STT final, LLM first token, each tool call, verifier and TTS first byte | P0 |
| O2 | Observability: benchmark CLI that replays scripted turns and writes a markdown and CSV report | P0 |
| O3 | Observability: live latency strip in the UI | P1 |

## Reusable platform capability

The pick is the guarded action pipeline: every write the assistant performs, in any workflow, runs through the same sequence of stages, and a new workflow is a declarative action definition rather than new pipeline code.

**Options considered** (effort figures are estimates)

| Option | What it is | Why it earns its place | Effort | Verdict |
| --- | --- | --- | --- | --- |
| Guarded action pipeline | Config-driven write path with verification and confirmation | Shows safety engineering and clear reuse across payment and hardship | About 1 day | Primary pick |
| Customer-scoped semantic layer | Named metrics and scoped data access shared by every read tool | Shows query reuse across loans, escrow and payoff | About 0.5 day | Built anyway, cited as supporting reuse |
| Voice step-up verification | Spoken read-back of the action, with the one-time code and the Confirm click on screen | Shows channel-aware design | About 0.5 day | Folded into the pipeline's verify stage |

**Pipeline stages**

| Stage | What it does | Configured per action |
| --- | --- | --- |
| 1. Authorize | Checks the session, loan ownership and that the action is allowed in the loan's current state | Allowed loan states |
| 2. Validate | Parses arguments with a zod schema and applies business rules such as amount limits and date windows | Schema, rules |
| 3. Verify | Step-up by risk tier: low needs nothing, medium needs an OTP, high needs an OTP plus a recent login | Risk tier |
| 4. Confirm | Reads back exactly what will happen in speech-friendly wording and requires the customer to press Confirm on screen, with a one-time token, so a spoken or typed yes alone never executes | Confirmation template |
| 5. Execute | Calls downstream systems with an idempotency key, retries, a circuit breaker and compensation on partial failure | Executors, compensation |
| 6. Audit and notify | Writes an append-only audit record linked to the trace id and sends a confirmation message | Notification template |

**Reuse demonstration**

| Workflow | Action definition | Risk tier | Executors | What differs |
| --- | --- | --- | --- | --- |
| W1: make a payment | makePrincipalPayment | Medium | Payments, Loan core, Notifications | Amount limits, source account |
| W2: hardship request | requestHardshipPlan | Medium | CRM case and hardship plan, Notifications | Eligibility rules, required disclosures |
| W3 (stretch): change due date | changeDueDate | Medium | Loan core, Notifications | Allowed date window |

The proof is a git diff stat in the README: adding W2 touches only new files under the hardship action folder and the seed data, and no file under the pipeline folder. The conversation orchestrator is a second reuse, since the same code path serves text and voice.

## Architecture

Text and voice share one orchestrator, one query engine and one action pipeline; the only voice-specific code is audio capture, speech services and playback control.

*Diagram: Text and voice share one orchestrator, one query engine and one action pipeline (system architecture · browser, API, hosted AI, 6 mock systems)*

Only the orchestrator calls the LLM, the gateway relays audio to the speech services, reads go through the query engine, and writes go through the action pipeline.

**Stack choices**

| Layer | Choice | Why | Alternative considered |
| --- | --- | --- | --- |
| Frontend | React, Vite, TanStack Router and Query, Zod | Familiar stack, so time goes to the problem; AudioWorklet for mic capture | Next.js, but server rendering is not needed |
| Backend | NestJS with a WebSocket gateway | Modules map to gateway, orchestrator, query engine, pipeline and mocks; dependency injection keeps mocks swappable | Plain Fastify: lighter, less structure |
| Data | Supabase Postgres, one schema per mock system | One storage system, one seed script and real SQL boundaries, with login from Supabase Auth | SQLite per mock: simpler setup, but a second store and a custom login |
| LLM | Behind an LlmClient interface, fast-tier model for voice turns, prompt caching for system prompt and tool schemas | Low latency and easy to swap providers | One large model for every turn: slower |
| Shared code | packages/domain (schemas, calculators) and packages/telemetry | Same types in web and API, one source of truth for math | Duplicated types drift |
| Tests | Vitest and Playwright | Fast unit tests and real browser journeys | Cypress |

**Voice transport options**

| Option | How it works | Pros | Cons | Verdict |
| --- | --- | --- | --- | --- |
| A. Cascaded pipeline | Streaming STT, then orchestrator, then streaming TTS | One orchestrator for both channels, per-stage timings, full control of grounding and the verifier | More moving parts, and stage latencies add up | Pick |
| B. Speech-to-speech realtime API | One model takes audio in and returns audio, calling tools | Lowest latency, built-in turn detection | Harder to verify each sentence, weaker per-stage metrics, vendor lock-in | Stretch, behind the same transport interface |
| C. Browser Web Speech API | Browser-native STT and TTS | No cost or keys | Inconsistent quality, no timing control, browser-specific | Offline fallback for demos |

**Anatomy of a voice turn**

1. The browser captures mic audio in an AudioWorklet and streams 16 kHz PCM frames over the WebSocket.
2. Streaming STT emits partial transcripts for the UI and a final transcript when it detects end of speech.
3. The orchestrator loads session memory and calls the LLM with the tool schemas, streaming its output.
4. Tool calls run in parallel through the query engine or the action pipeline, and their results become evidence objects.
5. The verifier checks each sentence against the evidence before releasing it.
6. A sentence chunker feeds approved sentences to streaming TTS, and audio frames play as they arrive.
7. If the user speaks during playback, the client sends an interrupt, and the server cancels the LLM stream and TTS and flushes queued audio.

Text turns skip steps 1, 2, 6 and 7 and send verified sentences straight to the chat.

## Hosting and keys

The assessors will use a hosted URL that runs on the team's own API keys, so deployment is part of the design and part of the latency evidence.

- Web client: static build on Vercel. HTTPS is required for microphone access.
- API and mock systems: one Render web service with WebSocket support, with the mock systems running as child processes of the API. Serverless functions cut long-lived connections, and the free Render tier sleeps when idle, so the client calls a health endpoint on page load to wake it.
- Keys: STT, LLM and TTS keys live in server-side environment variables and never reach the browser. Each provider account gets a spend cap.
- Public exposure: seeded customers behind a Supabase Auth login only, with per-IP rate limits and a maximum session length, so an open URL cannot drain the key budget.
- Region: run the API near the speech and LLM providers, and record the region in the benchmark report.
- Measurements: the benchmark runs against the hosted deployment as well as locally, and the report states which is which.

## Mock enterprise systems and synthetic data

Six mock systems run as separate HTTP servers, each owning its own Supabase schema, latency and failure modes, so the integration code is exercised the way a real enterprise integration would be.

| System | Owns | Example endpoints | Injected behavior |
| --- | --- | --- | --- |
| Loan servicing core | Loans, schedules, escrow, balances, payment history | GET /loans/:id, GET /loans/:id/transactions, POST /loans/:id/principal-payments | Configurable latency, occasional 503 |
| Payments (ACH) | Funding accounts, payment instructions | POST /transfers, GET /transfers?loanId= | Asynchronous settlement status, idempotency enforced |
| CRM and cases | Customer profile, cases, hardship requests | POST /cases, POST /hardship-plans, GET /cases?status= | Slower responses |
| Notifications | Email and SMS outbox | POST /messages | Always accepts, outbox visible in the UI |
| Identity and OTP | OTP challenges and verification | POST /otp/challenges, POST /otp/challenges/:id/verify | OTP printed to the dev console for demos |
| Documents | Seeded statements, notices and payoff letters | GET /documents?loanId=, GET /documents/:id | Slower responses, read only |

**Seeded customers** (all synthetic)

| Customer | Situation | Used to test |
| --- | --- | --- |
| Maya Rao | Home loan with escrow and an auto loan, both current | Disambiguation, J1 to J4 |
| Dev Malhotra | Home loan 35 days past due | Hardship eligibility, late fee explanation |
| Elena Park | Escrow shortage after a tax increase | J4 explanation |
| Sam Okafor | Single loan, paid ahead | Payoff and next-due edge cases |

The domain package holds the amortization, payoff (including per-diem interest) and escrow calculators, with unit tests. No number the assistant speaks or shows comes from the model.

## Latency targets and measurement plan

Latency is a designed budget, not an afterthought: the targets below are what the build aims at, and the submission reports measured values, including any misses.

| Metric | Definition | Target p50 | Target p95 |
| --- | --- | --- | --- |
| Voice response | End of user speech to first audio byte | 1.5 s | 2.5 s |
| STT finalization | End of speech to final transcript | 0.4 s | 0.7 s |
| Text first token | Message sent to first streamed token | 1.2 s | 2.5 s |
| Text full answer | Message sent to last token, one tool call | 3 s | 5 s |
| Read tool | Orchestrator call to evidence returned, excluding injected mock delay | 60 ms | 150 ms |
| Action pipeline | Confirm click to audited result, mocks at default latency | 1.2 s | 2.5 s |
| Barge-in | User speech start to playback stopped | 250 ms | 400 ms |

**How it is measured**

- Every turn gets a trace id, and each stage records a span in a local store that the inspector displays.
- A benchmark CLI (`pnpm bench`) replays 50 scripted turns per journey in text and 30 recorded-audio turns per voice journey, discards warm-up runs, and writes p50, p95 and p99 to a markdown report and a CSV.
- A load run at 1, 10 and 25 concurrent text sessions shows backend behavior under load.
- Results are reported twice, once with mocks at zero delay and once with default injected delay, so the cost of our own code is visible apart from simulated systems.
- Every report states the machine, region, model names and network conditions.

**Techniques used to hit the budget**

- Stream at every hop: STT partials, LLM tokens and TTS audio.
- Release the first sentence to TTS at the first clause boundary.
- Run independent tool calls in parallel.
- Use a fast-tier model for voice turns, with prompt caching for the system prompt and tool schemas.
- Keep upstream connections warm and run the API near the providers.
- Speak a short acknowledgement only when a tool call runs longer than about 700 ms.
- Cache immutable reads, such as the amortization schedule, per session.

## Safety, access control and audit

A financial-services reviewer will test trust before features, so the PoC enforces scope and write safety in code paths the model cannot bypass.

**Identity and scope**

- Supabase Auth signs the customer in. The API verifies the token and looks up the customer id, and every tool reads that id from the verified session, never from model output.
- The data layer checks loan ownership on every query, so a forged loan id returns the same answer as a missing one.

**Write safety**

- Actions are classified by risk tier, and medium and high tiers require an OTP step-up.
- Confirmation reads back the amount, account and date, and only the customer's Confirm click proceeds. The one-time code for a step-up is typed into the confirm card.
- Idempotency keys and per-action limits prevent double payments and absurd amounts.
- Every outcome, including refusals, lands in the append-only audit log.

**Model safety**

- Tool results are typed data and are never treated as instructions, and free-text fields such as case notes are delimited and covered by injection tests.
- The model cannot run free-form SQL. It can only call registered tools with validated arguments.
- The verifier blocks any figure that is not backed by evidence.

**Privacy and honesty**

- Account numbers are masked to the last four digits in prompts, logs and UI.
- Only synthetic data is used, and transcripts stay in the local store.
- The assistant never promises hardship approval or gives financial advice, and it hands off when it is unsure.

## Evaluation and testing

Correctness and safety are gated by hard thresholds, and everything runs from one command so a reviewer can reproduce it.

| Layer | What it checks | Tooling |
| --- | --- | --- |
| Unit | Amortization, payoff and escrow calculators, and each pipeline stage | Vitest |
| Contract | Mock system APIs against shared zod schemas | Vitest and supertest |
| Golden set | About 40 utterances with expected tool calls and exact values | Custom runner in text mode |
| Adversarial | Forged ids, cross-customer asks, prompt injection in free-text fields, writes without confirmation | Custom runner |
| Journey end to end | J1 to J5 in the browser in text | Playwright |
| Voice replay | Recorded audio through STT and TTS with timing assertions | Benchmark CLI |

**Pass conditions:** numeric exactness is 100%, write-safety violations are 0, cross-customer reads are 0, and tool-selection accuracy is reported with its misses listed.

## Three-day build plan

Each day ends at a gate, and the next day starts only if the gate passes or the cut list below is applied.

*Diagram: Each day ends at a gate that must pass before the next day starts (build plan · 3 days, 3 gates)*

Day 3 holds the proof: the hardship flow reuses the pipeline untouched, and the benchmarks and tests produce the evidence.

**Cut order if time slips:** J6 and J7, push-to-talk, the live latency strip, the concurrency run, then option B speech-to-speech. Never cut the verifier, customer scoping, the pipeline gates or the benchmark report. The brief allows asking for more time, so raise it early if gate 2 slips by more than half a day.

## Risks, trade-offs and open questions

The largest risks are voice latency and reviewer setup, and both are handled by measuring early and shipping a fallback.

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Voice latency misses targets | Weak performance evidence | Measure on day 2, keep connections warm, use a fast-tier model and a short first clause, and report honestly |
| Provider outage or exhausted key quota on the hosted demo | Demo fails during review | Own keys held server-side in env, spend caps and rate limits on each provider, a replay mode with recorded fixtures, and a Web Speech fallback |
| Scope creep across journeys | Core flows unfinished | Depth over breadth, and the cut order above |
| Hallucinated figures | Loss of trust | Calculators, per-sentence verifier and golden set |
| Assistant hears its own audio | False interrupts | Echo cancellation constraints on the mic, a tuned VAD threshold and a headphone note |
| Browser audio quirks such as autoplay and AudioWorklet support | Demo failure | Chrome as primary target and documented support |

**Trade-offs taken**

- Cascaded voice over speech-to-speech: more control and better metrics, at some cost in latency.
- Supabase Postgres for everything over SQLite per mock: one store, one seed script and persistent audit data, at the cost of a network hop per query.
- Per-sentence verifier: higher correctness, a few tens of milliseconds per sentence and occasional dropped sentences.
- Separate mock services: honest integration code, at the price of extra build time.

**Open questions**

- [x] Is there a preferred model or voice provider?
- [x] Does the three-day estimate mean calendar days or focused effort?
- [x] Which loan type does the customer have in mind: mortgage, auto or personal?

## Submission checklist

Each of the six required items maps to a concrete artifact in the repository.

- [ ] 1\. Working application: apps/web with text and voice journeys J1 to J5, deployed at a public HTTPS URL, plus a demo video linked in the README
- [ ] 2\. Functional backend: apps/api and six mock systems, with the query engine, action pipeline and integrations demonstrable
- [ ] 3\. Reusable component: the action pipeline used by the payment and hardship flows, with the diff stat in the README
- [ ] 4\. Performance evidence: bench/report.md with p50, p95 and p99, method and environment
- [ ] 5\. Technical explanation: ARCHITECTURE.md, two pages covering decisions and trade-offs
- [ ] 6\. Source code: README, .env.example, seed script, one-command run and passing tests

**Repository layout**

```
apps/web             React client: chat, voice, inspector
apps/api             NestJS: gateway, orchestrator, query engine, action pipeline
apps/mocks           Six mock enterprise systems
packages/domain      Schemas and calculators
packages/telemetry   Spans and trace store
bench                Benchmark CLI and reports
```
