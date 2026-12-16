# User flows: AI loan servicing assistant

This file describes what the customer does and what the system does at each step. When a flow changes, this file is updated in the same change and the change log at the bottom gets a line. Decisions behind the flows are in `decisions.md`.

Message names refer to the API design doc.

## Flow 1: Sign in and open the workspace

1. The customer opens the web app. The browser calls `GET /healthz` in the background to wake the API.
2. The customer enters email and password from the demo accounts.
3. `supabase-js` signs in and returns an access token.
4. The browser opens the WebSocket and sends `auth` with the token.
5. The API verifies the token, finds the customer through `auth_user_id`, and replies `auth.ok`.
6. The browser loads the side panel with `GET /me` and `GET /loans`, and checks `GET /actions/pending` for an open action.

Failure: a bad password stays on the sign in screen with a clear message. A bad or expired token closes the socket and returns the customer to sign in.

## Flow 2: Ask a question by text

1. The customer types a question, for example "Why did my escrow payment go up?".
2. The browser sends `chat.message`.
3. The API replies `turn.started` and the orchestrator runs.
4. The model calls read tools such as `get_escrow_analysis`. The browser shows `tool.status` ("Checking escrow...").
5. The API sends `evidence` for the records used.
6. Each answer sentence is checked, then sent as `text.delta`. Source chips appear under the answer.
7. The API sends `turn.done` with timings, and the latency overlay updates.

Failure: if a system does not answer, the assistant says it could not check and shows no made up figure. `tool.status` shows `failed`.

## Flow 3: Ask a question by voice

1. The customer presses the microphone. The browser sends `voice.start` and streams `voice.frame` audio.
2. Live captions appear from `transcript.partial` and `transcript.final`.
3. The final transcript runs through the same steps as Flow 2.
4. Verified sentences are spoken as `audio.chunk`, sentence by sentence.
5. If the customer speaks while the assistant is talking, the browser sends `voice.interrupt`. The assistant stops and the new speech becomes the next turn.
6. The customer ends voice with `voice.stop`.

Fallback: if the speech services fail, the browser's Web Speech API is used.

## Flow 4: Make an extra principal payment (action)

1. The customer says or types "Pay an extra $500 toward principal".
2. The orchestrator calls `prepare_action`. The model cannot execute anything.
3. The API sends `action.prepared` with the read-back text, risk tier, one-time token and expiry. The confirm card appears.
4. If the risk tier needs it, the API sends `action.step_up`. The customer enters the one-time code and the browser sends `action.verify`.
5. The customer presses Confirm. The browser sends `action.confirm` with the token.
6. The API runs the steps in order with an idempotency key: Payments transfer, Loan servicing principal payment, then a notification.
7. The API sends `action.result` with a receipt. The audit view gets a new row.

Exits:
- The customer presses Cancel, or the card expires after 5 minutes: `action.result` with status `declined` or `expired`. Nothing changes.
- The code is wrong 3 times: `stepup_failed`. Nothing changes.
- A step fails after an earlier step succeeded: the executor reverses the earlier steps, and `action.result` reports the final state with "No changes were made".
- A second Confirm for the same action returns the first result and does not run again.

## Flow 5: Request a hardship plan (second workflow)

1. The customer says they are struggling to pay.
2. The assistant reads the loan, payment history and open cases, then prepares a `requestHardshipPlan` action.
3. Steps 3 to 7 of Flow 4 follow, with the CRM system creating the case and the plan, and a notification sent.
4. If a later step fails, the plan is cancelled through the CRM compensation call.

This flow runs through the same pipeline as Flow 4. Only the action definition differs, which shows the pipeline is reusable.

## Flow 6: Reconnect after a dropped connection

1. The browser reconnects with backoff and sends `auth` again.
2. A turn that was running is not replayed.
3. The browser calls `GET /actions/pending`. If an action is open, the confirm card is shown again.

## Flow 7: Review audit and latency

1. The customer opens the audit view. The browser calls `GET /audit` and shows actions with their steps.
2. The customer or reviewer opens the latency overlay. The browser calls `GET /traces/:turnId` for one turn, and `GET /metrics/latency` for p50, p95 and p99.

## Change log

| Date | Flow | Change |
| --- | --- | --- |
| 2026-12-15 | Flows 1 to 7 | File created from the current system and API design |
