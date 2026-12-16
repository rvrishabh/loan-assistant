# Database design: AI loan servicing assistant

Dec 14, 2026 · @Rishabh

## Summary

One Supabase Postgres project holds all data in seven schemas: six for the mock enterprise systems and one for the API. Each mock system owns its schema, the API owns the `api` schema, and login lives in Supabase Auth. This document is the data layer for the [system design](https://claude.ai/artifact/MM3UvqvR6PQ5y5iMsYc3HU) and covers an assessment build, not production.

The design guarantees four things:

- **Accurate numbers.** Money is stored as integer cents, and anything that can be calculated (amortization, payoff) is computed, not stored.
- **Customer isolation.** Every customer-owned table carries `customer_id`, and the API adds it to every query. The browser has no route to the data schemas.
- **Safe writes.** Every write path has a unique idempotency key, so a retry cannot pay twice.
- **Traceable actions.** Each action keeps its state, its steps and an audit trail in the `api` schema, so a half finished action survives a restart.

## Design principles

Six rules apply to every table in every schema.

1. **Money is `bigint` cents.** No floats, no `numeric` for amounts. Interest rates are integer basis points (612 means 6.12%).
2. **Time is UTC.** Instants are `timestamptz`. Calendar facts such as a due date are `date`.
3. **Ids are `uuid`.** Seeded rows use deterministic ids (a name hashed into a version 5 uuid), so a reset recreates the same ids and saved links keep working.
4. **Scope by customer.** Every customer-owned table has a `customer_id` column, even when it could be reached through a join. A tool query then filters on one column and cannot forget to.
5. **No foreign keys between schemas.** The mock systems stand in for separate enterprise systems, and real systems share no foreign keys. The API checks that ids exist. The only cross-schema link is `loan_core.customers.auth_user_id` to `auth.users`.
6. **Retries must be safe.** Each table that records a write has a unique `idempotency_key`. A repeated request returns the first result instead of writing again.

Calculated values stay out of the tables. Amortization schedules, payoff amounts and interest accrued since the last payment come from the deterministic calculators in `packages/domain`, which read balances and rates from here.

## Schema map

Each schema belongs to one mock HTTP server, except `api`, which belongs to the API. A mock reads and writes only its own schema. The API reaches the mocks over HTTP, never through their tables, except for the `api` schema.

| Schema | Stands in for | Owner | Read tools that depend on it |
| --- | --- | --- | --- |
| `loan_core` | Loan servicing system | Loan servicing mock | `get_loan_summary`, `get_payment_history`, `get_payoff_quote`, `get_amortization_preview`, `get_escrow_analysis` |
| `payments` | Payments and ACH processor | Payments mock | `get_payment_history` (pending transfers) |
| `crm` | Case and hardship system | CRM mock | `get_open_cases` |
| `notifications` | Email and SMS outbox | Notifications mock | none (written by actions) |
| `identity` | OTP and step-up service | Identity mock | none (used by the Verify stage) |
| `documents` | Document repository | Documents mock | `get_documents` |
| `api` | The assistant itself | API | none (actions, audit, traces) |

Supabase Auth owns `auth.users`. It is not edited by hand: the seed script creates demo users through the admin API.

## Entity map

*Diagram: Every other schema points at loan\_core by id, and only customers links to Auth (entity map · 7 schemas, 17 tables, 1 link to Auth)*

`loan_core.loans` is the hub. Every other mock stores a `loan_id` or `customer_id` that refers to it by value, and the API checks that the id exists before it writes.

## Tables by schema

Every table also has `created_at timestamptz default now()`, left out below. Money columns end in `_cents`. Primary keys are `id uuid` unless noted.

### loan\_core

| Table | Columns | Keys and checks |
| --- | --- | --- |
| `customers` | id, auth\_user\_id, full\_name, email | `auth_user_id` unique, not null, references `auth.users` on delete cascade |
| `loans` | id, customer\_id, loan\_number, property\_address, original\_principal\_cents, principal\_balance\_cents, interest\_rate\_bps, term\_months, first\_payment\_date, next\_due\_date, monthly\_pi\_cents, outstanding\_fees\_cents, status | `customer_id` references `customers`. `loan_number` unique. `principal_balance_cents >= 0`. `status` in current, late, paid\_off |
| `transactions` | id, loan\_id, customer\_id, posted\_at, type, amount\_cents, principal\_cents, interest\_cents, escrow\_cents, fee\_cents, balance\_after\_cents, external\_ref | `loan_id` references `loans`. `type` in payment, extra\_principal, late\_fee, escrow\_disbursement, adjustment. Rows are never updated, only appended |
| `escrow_accounts` | loan\_id (primary key), customer\_id, balance\_cents, monthly\_escrow\_cents, cushion\_target\_cents, shortage\_cents, last\_analysis\_date | `loan_id` references `loans`. One row per escrowed loan |
| `escrow_items` | id, loan\_id, customer\_id, kind, due\_date, amount\_cents, paid\_on | `kind` in property\_tax, hazard\_insurance, mortgage\_insurance. `paid_on` is null until paid |

The ledger in `transactions` is the source of truth for history. `loans.principal_balance_cents` is the current balance and must equal the `balance_after_cents` of the newest transaction. The seed script checks that.

### payments

| Table | Columns | Keys and checks |
| --- | --- | --- |
| `payment_methods` | id, customer\_id, kind, bank\_name, account\_last4, verified | `kind` is ach. Only the last four digits are stored, never a full account number |
| `ach_transfers` | id, customer\_id, loan\_id, payment\_method\_id, amount\_cents, status, requested\_at, settled\_at, failure\_code, idempotency\_key | `idempotency_key` unique. `amount_cents > 0`. `status` in pending, settled, failed, reversed. `payment_method_id` references `payment_methods` |

### crm

| Table | Columns | Keys and checks |
| --- | --- | --- |
| `cases` | id, customer\_id, loan\_id, type, status, summary, opened\_at, closed\_at | `type` in general, dispute, hardship. `status` in open, in\_review, closed |
| `case_events` | id, case\_id, customer\_id, at, actor, kind, note | `case_id` references `cases`. Appended, never updated |
| `hardship_plans` | id, case\_id, customer\_id, loan\_id, plan\_type, months, reduced\_payment\_cents, start\_date, status, idempotency\_key | `idempotency_key` unique. `plan_type` in forbearance, repayment, deferral. `months` between 1 and 12 |

### notifications, identity and documents

| Table | Columns | Keys and checks |
| --- | --- | --- |
| `notifications.outbox` | id, customer\_id, channel, template, payload (jsonb), status, sent\_at, dedupe\_key | `dedupe_key` unique, so a retried action sends one message. `channel` in email, sms. `status` in queued, sent, failed |
| `identity.otp_challenges` | id, customer\_id, action\_id, code\_hash, expires\_at, attempts, max\_attempts, status | Only a hash of the code is stored. `status` in issued, verified, failed, expired. `attempts <= max_attempts` |
| `documents.documents` | id, customer\_id, loan\_id, kind, period, title, storage\_path, source | `kind` in statement, escrow\_analysis, payoff\_letter, form\_1098. `source` in seeded, generated |

## API schema

The `api` schema holds what the assistant needs to run actions safely and to be inspected afterwards. It replaces the in-memory pending action and the local `api.db` file from the earlier design.

| Table | Columns | Keys and checks |
| --- | --- | --- |
| `pending_actions` | id, customer\_id, loan\_id, action\_type, args (jsonb), risk\_tier, state, confirm\_token\_hash, expires\_at, idempotency\_key, result (jsonb), failure\_reason, updated\_at | `idempotency_key` unique. `action_type` in make\_principal\_payment, request\_hardship\_plan, change\_due\_date. `risk_tier` in low, medium, high. Only a hash of the confirm token is stored |
| `action_steps` | id, action\_id, seq, system, operation, status, request (jsonb), response (jsonb), started\_at, finished\_at, compensated\_at | `action_id` references `pending_actions`. Unique on (action\_id, seq). `status` in pending, ok, failed, compensated |
| `audit_log` | id, at, customer\_id, actor, event, entity\_type, entity\_id, detail (jsonb) | `actor` in customer, assistant, system. Appended, never updated or deleted |
| `spans` | trace\_id, span\_id, parent\_span\_id, name, started\_at, duration\_ms, customer\_id, attrs (jsonb) | Primary key (trace\_id, span\_id). Names follow `pipeline.<stage>`, `mock.<system>` and `db.<schema>` |

`pending_actions.state` follows the action pipeline and takes these values:

- Active: `prepared`, `authorized`, `validated`, `awaiting_stepup`, `awaiting_confirm`, `executing`.
- Finished well: `completed`.
- Finished without effect: `rejected`, `stepup_failed`, `declined`, `expired`.
- Compensation: `compensating`, `compensated`, `failed`.

The API moves an action forward with a conditional update, `update ... set state = $new where id = $id and state = $old`. If no row changes, another request got there first and the call stops. That makes a double click on Confirm safe without a lock.

The `action_steps` rows are the step log. On a failure the executor reads them in reverse order and compensates every step with status `ok`. The `customer_id` on `spans` lets the audit view show a customer only their own traces.

## Login and customer link

A customer logs in with a seeded email and password through Supabase Auth. The API turns the verified token into a customer id with one lookup.

1. The seed script creates each demo user with the Supabase admin API (`auth.admin.createUser`, email already confirmed) and gets back the auth user id.
2. It inserts a `loan_core.customers` row with that id in `auth_user_id`.
3. The browser signs in with `supabase-js` and receives an access token.
4. The API verifies the token and runs `select id from loan_core.customers where auth_user_id = $sub`. The result is the customer id for the whole connection.

The customer id never comes from the browser or the model. Deleting an auth user deletes the matching customer row through `on delete cascade`, which keeps a reset clean.

The login page shows the demo credentials, so anyone with the link can sign in as a demo customer. The demo data is synthetic, so this exposes nothing real.

## Access control

The browser can sign in and nothing else. All data access goes through the API, which checks the customer on every call. Two layers enforce this, so a mistake in one does not expose data.

1. **No route from the browser.** None of the seven schemas is added to the Data API's exposed schemas in the Supabase project settings, so Supabase's own REST endpoint does not serve them. The browser holds only the public anon key, which can reach Auth and nothing in these schemas.
2. **Row level security on every table, with no policies.** If a schema were exposed by mistake, the `anon` and `authenticated` roles would read zero rows. The API connects with a server-side credential that bypasses row level security, so it is unaffected.

The database connection string and the service role key exist only as environment variables on the Render service. They never reach Vercel or the browser.

Within the API, the tool registry adds `customer_id = $1` to every query on a customer-owned table, taking the value from the verified session. Per-schema database roles for each mock are possible hardening and are listed under open decisions.

## Indexes and query patterns

Each read tool maps to one query shape and one index. The data is small, so the indexes exist to document intent and keep the benchmark honest, not to rescue slow scans.

| Read tool | Query shape | Index |
| --- | --- | --- |
| `get_loan_summary` | loans for a customer, joined to `escrow_accounts` | `loans (customer_id)` |
| `get_payment_history` | newest transactions for a loan, plus pending rows in `payments.ach_transfers` | `transactions (loan_id, posted_at desc)`, `ach_transfers (loan_id, requested_at desc)` |
| `get_payoff_quote` | one loan row, then the calculator adds interest accrued since the last payment | primary key |
| `get_amortization_preview` | one loan row, then the calculator builds the schedule | primary key |
| `get_escrow_analysis` | escrow account and its items for a loan | `escrow_items (loan_id, due_date)` |
| `get_open_cases` | open cases with the latest event and any hardship plan | `cases (customer_id, status)` |
| `get_documents` | documents for a loan, newest first | `documents (customer_id, loan_id, period desc)` |

Indexes on the `api` schema:

- `pending_actions (customer_id, state)` as a partial index on the active states, to find a customer's open action.
- `audit_log (customer_id, at desc)` for the audit view.
- `spans (trace_id)` and `spans (started_at)` for the trace view and for cleanup.

Each mock endpoint runs one SQL statement, using a join where it needs two tables of its own schema, so an endpoint costs one database round trip. A tool that needs two systems, such as \`get\_payment\_history\`, calls both mocks in parallel. Independent tools in the same turn also run in parallel.

## Seed data and reset

One script, `pnpm seed`, builds the same data every time. It uses a fixed random seed and deterministic ids, so the benchmark, the tests and the demo all see identical customers. Running it again deletes the data schemas' rows and the demo auth users, then recreates them. Nothing else is touched.

The demo set is small and chosen so each workflow and each failure path has a customer to try it on:

| Demo customer | Situation | What it exercises |
| --- | --- | --- |
| Current, escrowed | Paid on time, one loan with escrow | Summary, payment history, payoff quote, escrow analysis |
| Paid ahead | History with extra principal payments | Amortization preview, payoff quote after curtailments |
| One payment late | Late fee posted, next due date past | Late fee explanation, hardship request |
| Escrow shortage | Tax bill raised the escrow shortage | Escrow analysis with a shortage and a new payment amount |
| Open case | Hardship case in review | `get_open_cases`, a refused duplicate hardship request |
| Two loans | One customer, two loans | Loan scoping, asking which loan a question means |

History runs for several years of monthly payments per loan, so the whole data set stays at a few thousand rows. The seed script checks its own work before it exits:

- Each loan's `principal_balance_cents` equals the `balance_after_cents` of its newest transaction.
- Each transaction's principal, interest, escrow and fee parts add up to `amount_cents`.
- Every `customer_id` on a child row matches the `customer_id` of its parent loan.

The seed script writes nothing to the `api` schema except to clear it.

## Migrations and environments

The schema lives in plain SQL files in the repository, `db/migrations/0001_*.sql` and so on, applied in order by `pnpm db:migrate`. The script records applied files in a small table, so running it twice does nothing the second time. A migration creates the schemas, tables, constraints, indexes and the row level security statements together.

The free plan allows two active projects, which gives two environments:

| Environment | Supabase project | Use |
| --- | --- | --- |
| Development | A second free project | Local work, tests and the benchmark |
| Demo | The project the reviewers use | Hosted app, seeded before the link is shared |

The same migrations and the same seed script run against both, selected by the connection string in `.env`. Tests and the benchmark reset the development project with `pnpm seed` before each run.

## Latency and free tier limits

Every query is now a network hop between Render and Supabase, which the earlier SQLite design did not have. The design keeps that hop small and measurable.

- **Region.** Create the Supabase project in the region nearest the Render service. A same-region hop is the cheapest one available.
- **One statement per endpoint.** See the query patterns above.
- **Pooled connection.** The API and the mocks use Supabase's pooled connection string. The free plan lists no connection limit, so the pool is still kept small, with a maximum of 5 connections per process as a starting value to tune.
- **A visible span.** Each query is wrapped in a `db.<schema>` span, nested under its `mock.<system>` span. The benchmark reports database time separately from mock and model time, so the cost of the hop is a number, not a guess.

Limits on the Supabase free plan, checked on 14 December 2026: 500 MB of database per project, 50,000 monthly active users, 2 active projects, and projects pause after 1 week of inactivity. The seed data uses a small fraction of the 500 MB. The `spans` table is the only one that grows with use, so the seed script and the API on boot delete spans older than 7 days. The `/healthz` warm-up call runs a trivial query, which also counts as activity against the pause.

## Open decisions

| Decision | Options | Leaning |
| --- | --- | --- |
| Database access for the mocks | One shared credential on the API service, or one database role per schema | One shared credential for the assessment. Per-schema roles are a small later hardening step, and the pooler's handling of custom roles is unchecked |
| Conversation transcripts | Keep only the last 12 messages in memory, or store transcripts in the `api` schema | In memory. Stored transcripts add privacy questions that the assessment does not reward |
| OTP delivery in the demo | Show the code in the Notifications outbox view, or accept a fixed demo code | Outbox view, so the step-up flow looks real without sending anything |
| Cross-schema integrity | No foreign keys, with checks in the API and the seed script, or foreign keys between schemas | No foreign keys, because the mocks stand in for separate systems |
| Database region | Any Supabase region | The one nearest the Render service. Pick both together |
