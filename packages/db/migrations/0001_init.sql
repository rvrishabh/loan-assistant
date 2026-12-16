-- Seven schemas: six mock systems plus the API. No foreign keys between schemas.
-- Money is bigint cents, rates are integer basis points, instants are timestamptz (UTC), calendar facts are date.

create schema if not exists loan_core;
create schema if not exists payments;
create schema if not exists crm;
create schema if not exists notifications;
create schema if not exists identity;
create schema if not exists documents;
create schema if not exists api;

/* ---------------- loan_core ---------------- */
create table loan_core.customers (
  id uuid primary key,
  auth_user_id uuid not null unique,
  full_name text not null,
  email text not null,
  created_at timestamptz not null default now()
);

create table loan_core.loans (
  id uuid primary key,
  customer_id uuid not null references loan_core.customers(id),
  loan_number text not null unique,
  loan_type text not null default 'mortgage' check (loan_type in ('mortgage','auto')),
  property_address text not null,
  original_principal_cents bigint not null,
  principal_balance_cents bigint not null check (principal_balance_cents >= 0),
  interest_rate_bps integer not null,
  term_months integer not null,
  first_payment_date date not null,
  next_due_date date not null,
  monthly_pi_cents bigint not null,
  outstanding_fees_cents bigint not null default 0,
  status text not null check (status in ('current','late','paid_off')),
  created_at timestamptz not null default now()
);
create index loans_customer_idx on loan_core.loans (customer_id);

create table loan_core.transactions (
  id uuid primary key,
  loan_id uuid not null references loan_core.loans(id),
  customer_id uuid not null,
  posted_at timestamptz not null,
  type text not null check (type in ('payment','extra_principal','late_fee','escrow_disbursement','adjustment')),
  amount_cents bigint not null,
  principal_cents bigint not null default 0,
  interest_cents bigint not null default 0,
  escrow_cents bigint not null default 0,
  fee_cents bigint not null default 0,
  balance_after_cents bigint not null,
  external_ref text,
  created_at timestamptz not null default now()
);
create index transactions_loan_idx on loan_core.transactions (loan_id, posted_at desc);

create table loan_core.escrow_accounts (
  loan_id uuid primary key references loan_core.loans(id),
  customer_id uuid not null,
  balance_cents bigint not null,
  monthly_escrow_cents bigint not null,
  cushion_target_cents bigint not null,
  shortage_cents bigint not null default 0,
  last_analysis_date date not null,
  created_at timestamptz not null default now()
);

create table loan_core.escrow_items (
  id uuid primary key,
  loan_id uuid not null references loan_core.loans(id),
  customer_id uuid not null,
  kind text not null check (kind in ('property_tax','hazard_insurance','mortgage_insurance')),
  due_date date not null,
  amount_cents bigint not null,
  paid_on date,
  created_at timestamptz not null default now()
);
create index escrow_items_loan_idx on loan_core.escrow_items (loan_id, due_date);

create table loan_core.due_date_changes (
  id uuid primary key,
  loan_id uuid not null references loan_core.loans(id),
  customer_id uuid not null,
  old_due_date date not null,
  new_due_date date not null,
  reversed boolean not null default false,
  created_at timestamptz not null default now()
);

create table loan_core.idempotency_keys (
  key text primary key,
  request_hash text not null,
  response jsonb not null,
  created_at timestamptz not null default now()
);

/* ---------------- payments ---------------- */
create table payments.payment_methods (
  id uuid primary key,
  customer_id uuid not null,
  kind text not null default 'ach' check (kind = 'ach'),
  bank_name text not null,
  account_last4 text not null,
  nickname text not null default 'Checking',
  verified boolean not null default true,
  created_at timestamptz not null default now()
);
create index payment_methods_customer_idx on payments.payment_methods (customer_id);

create table payments.ach_transfers (
  id uuid primary key,
  customer_id uuid not null,
  loan_id uuid not null,
  payment_method_id uuid not null references payments.payment_methods(id),
  amount_cents bigint not null check (amount_cents > 0),
  status text not null check (status in ('pending','settled','failed','reversed')),
  requested_at timestamptz not null default now(),
  settled_at timestamptz,
  failure_code text,
  idempotency_key text unique,
  created_at timestamptz not null default now()
);
create index ach_transfers_loan_idx on payments.ach_transfers (loan_id, requested_at desc);

create table payments.idempotency_keys (
  key text primary key, request_hash text not null, response jsonb not null, created_at timestamptz not null default now()
);

/* ---------------- crm ---------------- */
create table crm.cases (
  id uuid primary key,
  customer_id uuid not null,
  loan_id uuid not null,
  type text not null check (type in ('general','dispute','hardship')),
  status text not null check (status in ('open','in_review','closed')),
  summary text not null,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  created_at timestamptz not null default now()
);
create index cases_customer_idx on crm.cases (customer_id, status);

create table crm.case_events (
  id uuid primary key,
  case_id uuid not null references crm.cases(id),
  customer_id uuid not null,
  at timestamptz not null default now(),
  actor text not null,
  kind text not null,
  note text not null,
  created_at timestamptz not null default now()
);

create table crm.hardship_plans (
  id uuid primary key,
  case_id uuid not null references crm.cases(id),
  customer_id uuid not null,
  loan_id uuid not null,
  plan_type text not null check (plan_type in ('forbearance','repayment','deferral')),
  months integer not null check (months between 1 and 12),
  reduced_payment_cents bigint not null,
  start_date date not null,
  status text not null default 'requested',
  idempotency_key text unique,
  created_at timestamptz not null default now()
);

create table crm.idempotency_keys (
  key text primary key, request_hash text not null, response jsonb not null, created_at timestamptz not null default now()
);

/* ---------------- notifications ---------------- */
create table notifications.outbox (
  id uuid primary key,
  customer_id uuid not null,
  channel text not null check (channel in ('email','sms')),
  template text not null,
  payload jsonb not null,
  status text not null default 'queued' check (status in ('queued','sent','failed')),
  sent_at timestamptz,
  dedupe_key text unique,
  created_at timestamptz not null default now()
);
create index outbox_customer_idx on notifications.outbox (customer_id, created_at desc);

create table notifications.idempotency_keys (
  key text primary key, request_hash text not null, response jsonb not null, created_at timestamptz not null default now()
);

/* ---------------- identity ---------------- */
create table identity.otp_challenges (
  id uuid primary key,
  customer_id uuid not null,
  action_id uuid,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  max_attempts integer not null default 3,
  status text not null default 'issued' check (status in ('issued','verified','failed','expired')),
  created_at timestamptz not null default now(),
  check (attempts <= max_attempts)
);

create table identity.idempotency_keys (
  key text primary key, request_hash text not null, response jsonb not null, created_at timestamptz not null default now()
);

/* ---------------- documents ---------------- */
create table documents.documents (
  id uuid primary key,
  customer_id uuid not null,
  loan_id uuid not null,
  kind text not null check (kind in ('statement','escrow_analysis','payoff_letter','form_1098')),
  period text not null,
  title text not null,
  storage_path text not null,
  source text not null default 'seeded' check (source in ('seeded','generated')),
  created_at timestamptz not null default now()
);
create index documents_idx on documents.documents (customer_id, loan_id, period desc);

/* ---------------- api ---------------- */
create table api.pending_actions (
  id uuid primary key,
  customer_id uuid not null,
  loan_id uuid,
  action_type text not null check (action_type in ('make_principal_payment','request_hardship_plan','change_due_date')),
  args jsonb not null,
  risk_tier text not null check (risk_tier in ('low','medium','high')),
  state text not null,
  confirm_token_hash text not null,
  expires_at timestamptz not null,
  idempotency_key text not null unique,
  challenge_id uuid,
  stepup_verified boolean not null default false,
  read_back text,
  result jsonb,
  failure_reason text,
  trace_id text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index pending_actions_open_idx on api.pending_actions (customer_id, state)
  where state in ('prepared','authorized','validated','awaiting_stepup','awaiting_confirm','executing');

create table api.action_steps (
  id uuid primary key,
  action_id uuid not null references api.pending_actions(id),
  seq integer not null,
  system text not null,
  operation text not null,
  status text not null check (status in ('pending','ok','failed','compensated')),
  request jsonb,
  response jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  compensated_at timestamptz,
  unique (action_id, seq)
);

create table api.audit_log (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  customer_id uuid not null,
  actor text not null check (actor in ('customer','assistant','system')),
  event text not null,
  entity_type text not null,
  entity_id text not null,
  detail jsonb not null default '{}'::jsonb,
  trace_id text
);
create index audit_customer_idx on api.audit_log (customer_id, at desc);

create table api.spans (
  trace_id text not null,
  span_id text not null,
  parent_span_id text,
  name text not null,
  started_at timestamptz not null,
  duration_ms double precision not null,
  customer_id uuid,
  attrs jsonb not null default '{}'::jsonb,
  primary key (trace_id, span_id)
);
create index spans_started_idx on api.spans (started_at);

/* ---------------- row level security: on everywhere, no policies ---------------- */
do $$
declare r record;
begin
  for r in select schemaname, tablename from pg_tables
           where schemaname in ('loan_core','payments','crm','notifications','identity','documents','api')
  loop
    execute format('alter table %I.%I enable row level security', r.schemaname, r.tablename);
  end loop;
end $$;

/* The one cross-schema link, only when Supabase Auth is present. */
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'auth' and table_name = 'users') then
    alter table loan_core.customers
      add constraint customers_auth_user_fk foreign key (auth_user_id) references auth.users(id) on delete cascade;
  end if;
end $$;
