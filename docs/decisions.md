# Decision log: AI loan servicing assistant

This file records each important decision taken while designing the assessment app, why it was taken, and what was given up. Every time a decision is made or changed, a new entry is added here and the change log at the bottom is updated. Old entries are not deleted. A reversed decision stays and gets the status "Replaced by D-nn".

Related docs: PRD, system design, database design, API design (Claude Docs in this project).

## How to read an entry

Each entry has a status, the choice, the reason, the alternative that was not taken and its cost, and the doc where the detail lives.

## Scope

### D-01 Assessment scope only, no production path
- Date: 2026-12-14. Status: Accepted.
- Choice: Design and build for the take-home assessment. Do not design a production migration path or scaling plan inside these docs.
- Why: The brief is a working proof of concept in about 3 days, judged on engineering decisions. Production concerns would add work and hide the decisions that matter.
- Alternative: A production-path section in every doc. Rejected for now. It can be added later if the work continues past the assessment.
- Detail: System design.

## Architecture

### D-02 One orchestrator for text and voice
- Date: 2026-12-14. Status: Accepted.
- Choice: A single TurnRunner handles every turn, text or voice. It runs a loop of at most 5 iterations: model call, tool calls, answer.
- Why: Text and voice then share the same tools, the same checks and the same action rules. There is one place to test and one place to trace.
- Alternative: Separate paths for text and voice. Rejected because the two would drift apart and double the testing.
- Detail: System design.

### D-03 The model can only prepare an action, never execute it
- Date: 2026-12-14. Status: Accepted.
- Choice: The model has exactly one write tool, `prepare_action`. Execution needs the customer's own Confirm click with a one-time server-side token.
- Why: A loan servicing assistant that moves money must not be able to do so because of a wrong or manipulated model output. The customer's click is the authority.
- Cost: One extra step for the customer on every action.
- Detail: System design, API design (Action messages).

### D-04 The customer id comes from the verified token, never from the model
- Date: 2026-12-14. Status: Accepted.
- Choice: The tool registry injects the customer id taken from the verified Supabase token. No tool accepts a customer id from the model, and no REST endpoint accepts one as a parameter.
- Why: This makes it impossible for a prompt or a request to ask for another customer's data.
- Detail: System design, API design (Authentication).

### D-05 Cascaded voice (speech to text, orchestrator, text to speech)
- Date: 2026-12-14. Status: Accepted.
- Choice: Deepgram speech to text feeds the same orchestrator, and Deepgram Aura-2 speaks the answer, with sentence chunking and barge-in. The browser's Web Speech API is the fallback.
- Why: The same tools, checks and action rules serve voice and text, and each sentence can be checked before it is spoken.
- Alternative: A single speech to speech model. Rejected because the checks and tool control would sit inside a model we cannot inspect.
- Open point: Confirm that the Deepgram free credit covers text to speech. Test on day one.
- Detail: System design.

### D-06 Check each sentence before it is sent
- Date: 2026-12-14. Status: Accepted.
- Choice: Numbers and claims in each assistant sentence are checked against the evidence objects before the sentence goes to the customer. The `text.delta` event carries a `verified` flag.
- Why: Answers must be accurate for the specific customer. Checking per sentence keeps streaming possible and stops a wrong figure before it is shown or spoken.
- Detail: System design, API design (WebSocket protocol).

### D-07 Free models: Gemini primary, Groq fallback
- Date: 2026-12-14. Status: Accepted.
- Choice: Use free tiers, with Gemini as the main model and Groq as the fallback.
- Why: The user's own keys, no spend, and a fallback if one free tier rate limits.
- Detail: System design.

## Data and auth

### D-08 Supabase for everything (Postgres and Auth)
- Date: 2026-12-14. Status: Accepted.
- Choice: One Supabase project holds the mock systems' data and the API's own tables, and Supabase Auth handles login. SQLite was rejected.
- Why: One storage system to set up, seed and explain, instead of two. Free tier is enough for the assessment.
- Cost: The free project pauses after a week of inactivity. The health check runs a light query to keep it awake.
- Detail: System design, database design.

### D-09 Supabase Auth with seeded users, no custom sessions
- Date: 2026-12-14. Status: Accepted.
- Choice: Demo customers are seeded with email and password. The browser signs in with `supabase-js` and sends the token to the API. No cookies and no custom session store.
- Why: Anyone with the seeded credentials can sign in, and there is no auth code to build or break.
- Detail: API design (Authentication).

### D-10 Six mock systems, each with its own schema, no foreign keys between schemas
- Date: 2026-12-15. Status: Accepted.
- Choice: Seven schemas: `loan_core`, `payments`, `crm`, `notifications`, `identity`, `documents` and `api`. Foreign keys exist inside a schema. There are none between schemas. The one link is `loan_core.customers.auth_user_id` to `auth.users`.
- Why: It models one bank with separate internal systems, which is the situation the assignment describes. The API and the seed script check ids across systems, as a real integration would.
- Alternative: One schema with real foreign keys. Simpler, but it hides the integration boundary. The user chose separate systems.
- Detail: Database design.

### D-11 Money as integer cents, rates as basis points, time in UTC
- Date: 2026-12-15. Status: Accepted.
- Choice: Money is `bigint` cents, rates are integer basis points, timestamps are `timestamptz` in UTC, calendar facts are `date`, ids are `uuid`.
- Why: No rounding errors in money, and no timezone surprises in due dates and receipts.
- Detail: Database design, API design (Conventions).

### D-12 `customer_id` on every customer-owned table
- Date: 2026-12-15. Status: Accepted.
- Choice: Every table that belongs to a customer carries `customer_id`, even when it could be reached by a join.
- Why: Every tool query filters on one column, so a missing filter is easy to spot and a cross-customer leak is hard to write.
- Detail: Database design.

### D-13 RLS on with no policies, schemas not exposed
- Date: 2026-12-15. Status: Accepted.
- Choice: Row level security is enabled on every table with no policies. The schemas are not added to the Data API. The service role key and connection string live only on Render.
- Why: The browser can only reach data through our API, never directly.
- Detail: Database design.

## Hosting

### D-14 Vercel for the web app, Render for the API, Supabase for data
- Date: 2026-12-14. Status: Accepted.
- Choice: Vercel serves the static Vite app. Render runs the NestJS API, including the WebSocket. The browser connects straight to the Render `wss://` URL.
- Why: All three have free tiers and fit the stack.
- Cost: Render free spins down after 15 minutes idle and takes about a minute to wake. The browser calls `/healthz` as a warm-up when the login page loads.
- Detail: System design.

### D-15 Mock systems run as child processes of the API
- Date: 2026-12-15. Status: Accepted.
- Choice: Six small Fastify servers start as child processes of the API on localhost ports. They are real HTTP servers, with a shared token, customer header, validation, idempotency and fault injection.
- Why: Calls cross a real network boundary, so retries, timeouts and the circuit breaker are exercised for real, while staying on one free Render service.
- Detail: System design (Mock endpoints).

## Actions

### D-16 One reusable action pipeline
- Date: 2026-12-14. Status: Accepted.
- Choice: Every write goes through one pipeline: Prepared, Authorize, Validate, Verify (one-time code by risk tier), Confirm, Execute, Audit and notify. Each workflow is an `ActionDefinition`. The first two are making a principal payment and requesting a hardship plan.
- Why: The brief asks for at least one reusable platform capability shown working in a second workflow. This is it.
- Detail: System design, API design (Action messages).

### D-17 Safe state changes, idempotency and compensation
- Date: 2026-12-14. Status: Accepted.
- Choice: States advance with a conditional update, so a double Confirm is safe. Each write to a mock carries an idempotency key. Retries happen only on timeouts and 5xx. If a later step fails, earlier steps are reversed in reverse order.
- Why: Money movement must never happen twice, and a failure must never leave a half finished change.
- Detail: Database design, API design (Idempotency, retries and limits).

## Public API

### D-18 WebSocket for chat, voice and actions. REST for reads only
- Date: 2026-12-15. Status: Accepted.
- Choice: One WebSocket carries chat, voice and action decisions. REST serves the side panel, audit, traces, latency and health. No REST endpoint can change data.
- Why: Actions begin inside a conversation, and their state changes while the customer watches. Keeping decisions on the same channel means the result comes back to the same place.
- Alternative: REST endpoints for confirm and decline. Easier to test with curl, but the result then needs a second channel. Recorded as an open decision in the API design.

### D-19 Token in the first WebSocket message
- Date: 2026-12-15. Status: Accepted.
- Choice: The client sends `{ type: "auth", token }` as the first message. The API ignores everything else until it succeeds and closes the socket after 5 seconds without it.
- Why: Browsers cannot set headers on a WebSocket, and putting a token in the URL leaks it into logs.
- Detail: API design (Authentication).

### D-20 One error shape, no version prefix
- Date: 2026-12-15. Status: Accepted.
- Choice: Every REST and WebSocket error uses `{ error: { code, message, retryable, requestId } }`. There is no `/v1` prefix.
- Why: One shape is easy for the client to handle. The client and API deploy together from one repository, so versioning adds nothing yet.
- Detail: API design (Errors, Conventions).

## Build decisions (made while implementing)

### D-21 Embedded Postgres when no database URL is set
- Date: 2026-12-15. Status: Accepted.
- Choice: Without `DATABASE_URL` the API runs PGlite, a WebAssembly Postgres, stored in `.data/pglite`. With it, the same code runs on Supabase Postgres through `pg`. One `Db` interface hides the difference.
- Why: A reviewer can run `pnpm dev` with no account and no Docker. Same SQL, same migrations.
- Alternative: SQLite for local runs. Rejected: D-08 chose Postgres, and two dialects would hide bugs.

### D-22 Mock systems run inside the API process, on real HTTP ports
- Date: 2026-12-15. Status: Accepted.
- Choice: The six mocks are Fastify servers on ephemeral 127.0.0.1 ports, started by the API. The API calls them over HTTP with the internal token and `x-customer-id`.
- Why: Keeps the integration boundary real (timeouts, retries, 404 for other customers, idempotency conflicts) while staying one deployable on a free tier. PGlite cannot be shared across processes, so separate mock processes would need a server database.
- Alternative: Separate services. Cleaner story, but five more deployments for a PoC.

### D-23 Offline "replay" model and local sign-in
- Date: 2026-12-15. Status: Accepted.
- Choice: `LLM_PROVIDER=replay` is a deterministic adapter that maps utterances to tool calls and phrases answers from tool results. It is the default when no key is set. Without Supabase keys, `POST /auth/login` issues an HS256 token for four demo accounts.
- Why: Tests, benchmarks and first runs need to work offline and give the same answer twice. Replay still goes through the real orchestrator, tools, calculators, mocks and verifier. It does not measure model quality or model latency, and the docs say so.

### D-24 Plain service classes, Nest only for REST
- Date: 2026-12-15. Status: Accepted.
- Choice: `services.ts` builds every service by hand. Nest hosts only the read-only REST controller. The WebSocket gateway attaches to the same HTTP server.
- Why: The orchestrator and pipeline have no framework dependency, so tests and the benchmark build the whole app in one call.

### D-25 Idempotency keys per step, authorize and validate at prepare time
- Date: 2026-12-15. Status: Accepted.
- Choice: Step n of an action sends key `<actionKey>:<n>`. Its undo sends `<actionKey>:<n>:undo`. Stages 1 and 2 (authorize, validate) run when the action is prepared, so `authorized` and `validated` are not stored as separate states. They are audited as part of `prepared`.
- Why: A retry always repeats the same key. Checking before showing the read-back means the customer never confirms something that cannot run. The state machine in the database design still holds; two states are simply passed through in one step.
- Also: execution re-reads the loan before it starts, so a system outage at that moment leaves the action waiting for Confirm instead of stuck in `executing`.

### D-26 Demo clock, demo OTP, fault injection
- Date: 2026-12-15. Status: Accepted.
- Choice: App and mocks read "today" from `APP_TODAY` (default 2026-12-15) because the seed data is built around that date. The one-time code is shown on the card and in the Outbox page as a demo hint (`MOCK_EXPOSE_OTP=0` removes it). `DEMO_FAULTS=on` shows fault buttons on the Latency page; writes can fail separately from reads (`writeFaultRate`) to demonstrate compensation.
- Why: A reviewer must be able to see step-up, failure and rollback without real SMS or real outages.

### D-27 Refreshed tokens keep their original sign-in time
- Date: 2026-12-15. Status: Accepted.
- Choice: A refreshed WebSocket token keeps `issuedAt` from the first sign-in. A high-risk confirm needs a sign-in less than 15 minutes old.
- Why: Otherwise a silent refresh would reset the freshness check and make it meaningless.

## Change log

| Date | Entry | Change |
| --- | --- | --- |
| 2026-12-15 | D-01 to D-20 | File created from the design discussion so far |
| 2026-12-15 | D-08, D-10, D-18, D-20 | Alignment check across PRD, system design, database design and API design. PRD updated from SQLite and a mock login to Supabase Postgres and Supabase Auth, and the persona line, hosting and mock descriptions fixed. System design updated for table names, timestamptz, risk tiers (low, medium, high), idempotency key derivation, no version field and the final error codes. API design updated so idempotency keys match the system design. No decision changed |
| 2026-12-15 | D-03, D-16 | Second alignment pass. PRD confirm wording changed from a spoken yes to the Confirm click with a one-time token, matching D-03. PRD mock endpoints and the hardship workflow executors (CRM and notifications, no documents or loan core write) now match the system design. Documents mock is read only |
| 2026-12-15 | D-21 to D-27 | Added while building the PoC: embedded Postgres, in-process mocks, replay model, plain services, per-step keys, demo clock and OTP, token freshness |
