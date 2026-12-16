# API design: AI loan servicing assistant

Dec 15, 2026 · @Rishabh

## Summary

The NestJS API exposes two public surfaces: one WebSocket for chat, voice and action decisions, and a small REST API for reads and health. Every call is authenticated with the customer's Supabase token. This document defines both surfaces and the error model. The [system design](https://claude.ai/artifact/MM3UvqvR6PQ5y5iMsYc3HU) explains why they exist, and the [database design](https://claude.ai/artifact/8S4vNt2kdXexJhxLzawGV6) defines the data behind them.

Three rules shape the design:

- **The browser never writes data directly.** Changes happen only through a prepared action that the customer confirms on the WebSocket. There is no REST endpoint that moves money.
- **The customer id is never a parameter.** The API derives it from the verified token. A request cannot name another customer.
- **One schema per message.** Each REST body and WebSocket event is a zod schema in `packages/contracts`, used by both the API and the web client.

The internal calls from the API to the mock systems are a separate, private surface and are listed in the system design.

## Conventions

The same conventions apply to every REST body and WebSocket event.

| Topic | Rule |
| --- | --- |
| Base URL | The Render service URL, set in the web client as `VITE_API_URL`. REST uses `https://`, and the WebSocket uses `wss://` on the same host at `/ws` |
| Versioning | No version prefix. The web client and API ship from one repository and deploy together |
| Format | JSON with `camelCase` keys. Audio frames are the only binary payload |
| Ids | `uuid` strings |
| Money | Integer cents in fields that end in `Cents`, for example `amountCents`. The client formats dollars for display |
| Time | ISO 8601 strings in UTC, such as `2026-12-15T06:30:00Z`. Calendar dates such as a due date are `YYYY-MM-DD` |
| Auth header | `Authorization: Bearer <Supabase access token>` on every REST call except `/healthz` |
| Request id | The API returns `x-request-id` on every response and puts the same id on the trace |
| Lists | Lists that can grow accept `limit` (default 20, maximum 100) and `before` (a cursor from the previous page) |
| CORS | Only the Vercel origin in `CORS_ORIGIN` is allowed |

## Authentication

There are no cookies and no custom sessions. The browser signs in with `supabase-js` against the seeded demo credentials and receives a short-lived access token. The API accepts only that token.

**REST.** The client sends `Authorization: Bearer <token>`. A guard verifies the signature and expiry, then looks up the customer with `select id from loan_core.customers where auth_user_id = $sub`. The guard puts the customer id on the request, and handlers read it from there. A missing, invalid or expired token returns 401 with the code `auth_invalid`.

**WebSocket.** Browsers cannot set headers on a WebSocket, so the token travels in the first message:

```json
{ "type": "auth", "token": "<Supabase access token>" }
```

1. The API accepts the connection but ignores every other event until `auth` succeeds.
2. On success it replies `auth.ok` and builds the connection state for that customer.
3. On failure it sends an `error` event with `auth_invalid` and closes the socket.
4. A connection that sends no `auth` event within 5 seconds is closed. The 5 seconds is a starting value.

**Token expiry.** The token is short-lived, so a long session outlives it. The client refreshes it with `supabase-js` and sends a new `auth` event. The API accepts the new token only if it belongs to the same user. The API also checks that the token is still valid when it receives `action.confirm`, so an expired session cannot approve an action.

## REST endpoints

REST serves the side panel, the audit and latency views, and health checks. All endpoints are reads. All need the bearer token except `/healthz`. `GET /me` and `GET /actions/pending` are additions to the list in the system design.

| Endpoint | Purpose | Response |
| --- | --- | --- |
| `GET /healthz` | Liveness for Render and the browser's warm-up call. Runs a light database query | `{ status, db, at }` |
| `GET /me` | The signed-in customer, for the header | `{ customerId, fullName, email }` |
| `GET /loans` | Loans for the signed-in customer | `{ items: LoanSummary[] }` |
| `GET /loans/:id` | One loan with its escrow summary. 404 if it is not the customer's | `LoanSummary` |
| `GET /actions/pending` | The customer's open action, if any, so the confirm card reappears after a reconnect | `PendingAction` or 204 |
| `GET /audit` | Audit rows for the customer, newest first. Accepts `limit` and `before` | `{ items: AuditRow[], nextBefore }` |
| `GET /traces/:turnId` | Spans for one turn, for the latency overlay. 404 for another customer's turn | `{ turnId, spans: Span[] }` |
| `GET /metrics/latency` | p50, p95 and p99 per span name, from the latest benchmark run and the live session | `{ run, live }` |

Shape of `LoanSummary`:

```json
{
  "id": "a2b4c6d8-0000-0000-0000-000000000001",
  "loanNumber": "LN-100231",
  "propertyAddress": "12 Example Street",
  "status": "current",
  "principalBalanceCents": 21450000,
  "interestRateBps": 612,
  "monthlyPrincipalInterestCents": 163200,
  "nextDueDate": "2027-01-01",
  "escrow": { "balanceCents": 240000, "monthlyEscrowCents": 40000, "shortageCents": 0 }
}
```

`escrow` is null for a loan without an escrow account. The values are illustrative. There is no endpoint for payment history, payoff quotes or amortization, because those are answers the assistant gives through its tools, with evidence, and not screens the client fetches.

## Action messages

Actions run on the WebSocket and not on REST, because they start inside a conversation and their state changes while the customer watches. The model can only prepare an action. Only the customer's confirm event executes it.

| Step | Direction | Event | Payload |
| --- | --- | --- | --- |
| 1. Prepared | Server to client | `action.prepared` | `actionId`, `actionType`, `readBack` text, `riskTier`, `confirmToken`, `expiresAt` |
| 2. Step-up, if the risk tier needs it | Server to client | `action.step_up` | `actionId`, `challengeId` |
|  | Client to server | `action.verify` | `actionId`, `challengeId`, `code` |
| 3. Decision | Client to server | `action.confirm` | `actionId`, `confirmToken` |
|  | Client to server | `action.cancel` | `actionId` |
| 4. Outcome | Server to client | `action.result` | `actionId`, `status`, `receipt` or `reason` |

`action.verify` is an addition to the event table in the system design, since the client has to send the OTP somewhere.

Rules the API enforces on every action event:

- **Owner.** The action must belong to the signed-in customer, or the API answers `action_not_found`.
- **State.** `action.verify` is accepted only in `awaiting_stepup`, and `action.confirm` only in `awaiting_confirm`. Anything else returns `action_wrong_state`.
- **Token.** The `confirmToken` must match the stored hash and must not be expired. The token is single use.
- **Double click.** A second `action.confirm` for the same action returns the first `action.result` and does not execute again.
- **Fresh login.** The access token must still be valid when `action.confirm` arrives.

Example `action.prepared` message:

```json
{
  "type": "action.prepared",
  "actionId": "b7e1c3d5-0000-0000-0000-000000000002",
  "actionType": "make_principal_payment",
  "readBack": "Pay $500.00 extra principal on loan LN-100231 from the account ending 4417.",
  "riskTier": "medium",
  "confirmToken": "<one-time token>",
  "expiresAt": "2026-12-15T06:45:00Z"
}
```

The `status` in `action.result` is one of `completed`, `rejected`, `stepup_failed`, `declined`, `expired` or `failed`. These match the finished states in the database design. A `receipt` carries the confirmation number and the new balance, and a `reason` carries a customer-safe message.

## WebSocket protocol

The browser keeps one WebSocket open to `/ws`. The diagram shows one text turn that ends in an action. A turn with no action stops after the last `text.delta`. A voice turn adds the voice and audio events listed below.

*Diagram: Only the customer's confirm event executes an action (one turn over the WebSocket, text with a prepared action)*

**Client to server events**

| Event | Payload | Purpose |
| --- | --- | --- |
| `auth` | `token` | First message. Nothing else is accepted before it |
| `chat.message` | `clientMessageId`, `text` | A typed customer turn. The same `clientMessageId` is ignored if it arrives twice |
| `voice.start`, `voice.stop` | none | Open and close the microphone stream |
| `voice.frame` | binary audio | Microphone data, 16 kHz mono PCM in small frames |
| `voice.interrupt` | none | Barge-in. The API stops the current speech and discards unsent sentences |
| `action.verify` | `actionId`, `challengeId`, `code` | The one-time code for a step-up check |
| `action.confirm` | `actionId`, `confirmToken` | The customer approves a prepared action |
| `action.cancel` | `actionId` | The customer declines a prepared action |

**Server to client events**

| Event | Payload | Purpose |
| --- | --- | --- |
| `auth.ok` | `customerId` | The token was accepted |
| `turn.started` | `turnId` | Starts the trace for the turn |
| `transcript.partial`, `transcript.final` | `text` | Live captions of the customer's speech |
| `tool.status` | `turnId`, `tool`, `state` | Shows which lookup is running. `state` is `running`, `done` or `failed` |
| `evidence` | `turnId`, `items` | Evidence objects behind the answer, shown as source chips |
| `text.delta` | `turnId`, `sentence`, `verified` | One sentence of assistant text, sent after it passes the check |
| `action.prepared` | see Action messages | Renders the confirm card |
| `action.step_up` | `actionId`, `challengeId` | Asks for the one-time code |
| `action.result` | `actionId`, `status`, `receipt` or `reason` | Final state of the action |
| `audio.chunk`, `audio.end` | binary audio | Assistant speech |
| `turn.done` | `turnId`, `timings` | Closes the turn and feeds the latency overlay |
| `error` | `code`, `message`, `retryable` | Any failure the customer should see. See Errors |

**Ordering.** Events for one turn arrive in the order shown in the diagram. `text.delta` sentences arrive in order, and `evidence` always arrives before the sentence it supports. One connection runs one turn at a time. A new `chat.message` while a turn is running is rejected with `turn_in_progress`, except `voice.interrupt`, which cancels the running turn.

**Reconnects.** The client reconnects with backoff and sends `auth` again. The API does not replay a lost turn. The client calls `GET /actions/pending` to restore a confirm card that was open when the connection dropped.

## Errors

REST and WebSocket use one error shape, defined once in `packages/contracts`:

```json
{
  "error": {
    "code": "action_wrong_state",
    "message": "This action can no longer be confirmed.",
    "retryable": false,
    "requestId": "c1d2e3f4-0000-0000-0000-000000000003"
  }
}
```

On REST the object is the response body. On the WebSocket it is the payload of an `error` event. The `message` is safe to show to the customer. It never contains a stack trace, a SQL error or a mock system's raw response. The full detail goes to the trace under the same `requestId`.

| Code | HTTP | Retryable | When |
| --- | --- | --- | --- |
| `auth_invalid` | 401 | no | The token is missing, invalid or expired |
| `not_found` | 404 | no | The record does not exist, or it belongs to another customer. Both cases look the same |
| `validation_failed` | 422 | no | The body or query did not match its zod schema. `details` lists the fields |
| `turn_in_progress` | 409 | yes | A turn is still running on this connection |
| `action_not_found` | 404 | no | The action id is unknown or not the customer's |
| `action_wrong_state` | 409 | no | The event does not fit the action's current state |
| `action_token_invalid` | 403 | no | The confirm token is wrong, used or expired |
| `stepup_failed` | 403 | no | The one-time code was wrong, expired or tried too often |
| `rate_limited` | 429 | yes | Too many requests. `retryAfterMs` is included |
| `upstream_unavailable` | 503 | yes | A mock system or the model provider did not answer in time |
| `internal` | 500 | no | Anything unexpected. The customer sees a generic message |

Two rules keep the error model honest. A tool failure never becomes a made up answer: the assistant says that it could not check, and `tool.status` shows `failed`. A failed action step never leaves a half done change: the executor compensates first, and `action.result` reports the final state.

## Idempotency, retries and limits

The values below are starting points. The benchmark and a real demo run decide the final numbers.

| Topic | Rule |
| --- | --- |
| Chat message | `clientMessageId` is unique per connection. A repeat is ignored, so a retry after a reconnect cannot run a turn twice |
| Action confirm | One conditional state update decides the winner. A second `action.confirm` returns the first result |
| Mock writes | Each write carries `x-idempotency-key`, set to the action's own idempotency key from the pending action. A replay returns the stored result, and the same key with a different body returns 409 |
| Retries | Reads retry up to 2 times with a short backoff. Writes retry only on timeouts and 5xx responses, and always with the same key |
| Circuit breaker | After 5 failures in 30 seconds a mock system is marked open for 15 seconds, and calls fail fast with `upstream_unavailable` |
| Timeouts | 3 seconds per mock call, 20 seconds for a whole turn |
| Rate limits | 30 messages per minute per customer on the WebSocket, and 60 REST calls per minute per customer. The per-IP limit and the daily turn cap from the system design also apply |
| Message size | 4,000 characters of text and 8 KB per audio frame |
| Pending actions | One open action per customer. A new prepare replaces an unconfirmed one. A prepared action expires after 5 minutes |
| Step-up codes | 3 attempts, then `stepup_failed`. A code is valid for 5 minutes |

## Contracts and validation

Every public message is a zod schema in `packages/contracts`. The API and the web client import the same file, so a change to a message is a compile error on both sides.

- **Inbound.** The API parses every REST body, query and WebSocket event with its schema before any handler runs. A failure returns `validation_failed` and the handler never executes.
- **Outbound.** The API builds each response and event through its schema too. A bad shape fails in tests, not in the browser.
- **Evidence.** The `evidence` event uses one schema for all tools: `source` (a system name and record id), `label`, `value` and `asOf`. The verifier checks every number in a sentence against these objects.
- **Discriminated unions.** The WebSocket uses one union keyed on `type` for client events and one for server events, so a handler gets a fully typed payload.
- **Money and dates.** Cents are integers and dates are strings in the formats under Conventions. The schemas reject floats in money fields.

| Package | Holds |
| --- | --- |
| `packages/contracts` | Message schemas, REST DTOs, error codes, evidence object |
| `packages/domain` | Entities and the deterministic calculators for amortization, payoff and escrow |
| `apps/api` | Controllers and the WebSocket gateway, which only parse, call the orchestrator and format |

## Internal APIs

The API calls six mock systems over HTTP on localhost. These calls are private. The browser never reaches them, and they are not part of this public contract. The endpoint list, the shared headers and the fault injection options are in the [system design](https://claude.ai/artifact/MM3UvqvR6PQ5y5iMsYc3HU), under Mock endpoints. The tables behind them are in the [database design](https://claude.ai/artifact/8S4vNt2kdXexJhxLzawGV6).

Two links between the public and private surfaces matter here:

- The customer id from the verified token becomes the `x-customer-id` header on every mock call. The model never supplies it.
- The action's idempotency key is sent as the header `x-idempotency-key`, so a retry of a step cannot repeat its effect.

## Open decisions

| Decision | Current choice | Alternative |
| --- | --- | --- |
| Transport for chat | One WebSocket for text, voice and actions | Server sent events for text with REST for actions. Simpler, but voice would still need a socket |
| Action decisions | On the WebSocket, next to the conversation | REST `POST /actions/:id/confirm`. Easier to test with curl, but the result then needs a second channel back to the chat |
| Pending action lookup | `GET /actions/pending` | Push the open action in `auth.ok`. Fewer calls, but a larger first message |
| API docs format | This document and the zod schemas | Generate an OpenAPI file from the schemas. Worth doing if reviewers ask for it |
| Rate limit numbers | Starting values in this document | Tune after the benchmark run |
| Token refresh on a long socket | Client sends a fresh `auth` event | Close the socket at expiry and reconnect |
