import {
  addDays, addMonths, analyzeEscrow, formatUsd, monthlyInterest, monthlyPayment, type IsoDate,
} from '@loan/domain';
import type { Db } from './db';
import { uuid5 } from './ids';

export const DEMO_PASSWORD = 'LoanDemo!2026';
export const SEED_TODAY: IsoDate = '2026-12-15';

interface EscrowPlan {
  balanceCents: number;
  monthlyAt: (due: IsoDate) => number;
  items: { kind: string; due: IsoDate; amount: number }[]; // upcoming 2027 items; last year's are generated as paid
}

interface LoanSeed {
  number: string;
  type: 'mortgage' | 'auto';
  address: string;
  originalCents: number;
  bps: number;
  term: number;
  first: IsoDate;
  lastPaid: IsoDate;
  extras?: { index: number; cents: number }[];
  lateFeeCents?: number;
  escrow?: EscrowPlan;
}

interface CustomerSeed {
  name: string;
  email: string;
  banks: { bank: string; last4: string; nickname: string }[];
  loans: LoanSeed[];
  hardshipCase?: boolean;
}

const flat = (c: number) => () => c;

export const CUSTOMERS: CustomerSeed[] = [
  {
    name: 'Maya Rao', email: 'maya.rao@example.com',
    banks: [{ bank: 'First Meridian Bank', last4: '4417', nickname: 'Checking' }, { bank: 'First Meridian Bank', last4: '9021', nickname: 'Savings' }],
    loans: [
      {
        number: 'LN-100231', type: 'mortgage', address: '418 Oakridge Ave, Austin, TX 78704', originalCents: 32_500_000, bps: 612, term: 360,
        first: '2023-02-01', lastPaid: '2026-12-01',
        escrow: { balanceCents: 481_230, monthlyAt: flat(41_250), items: [{ kind: 'property_tax', due: '2027-01-31', amount: 330_000 }, { kind: 'hazard_insurance', due: '2027-04-01', amount: 165_000 }] },
      },
      { number: 'LN-100488', type: 'auto', address: '2022 Honda CR-V (auto loan)', originalCents: 2_850_000, bps: 749, term: 60, first: '2024-02-15', lastPaid: '2026-12-15' },
    ],
  },
  {
    name: 'Dev Malhotra', email: 'dev.malhotra@example.com',
    banks: [{ bank: 'Summit Credit Union', last4: '5532', nickname: 'Checking' }],
    loans: [{
      number: 'LN-100307', type: 'mortgage', address: '77 Birchwood Ln, Denver, CO 80206', originalCents: 25_500_000, bps: 650, term: 360,
      first: '2024-06-10', lastPaid: '2026-10-10', lateFeeCents: 7500,
      escrow: { balanceCents: 210_000, monthlyAt: flat(38_000), items: [{ kind: 'property_tax', due: '2027-01-31', amount: 310_000 }, { kind: 'hazard_insurance', due: '2027-04-01', amount: 145_000 }] },
    }],
  },
  {
    name: 'Elena Park', email: 'elena.park@example.com',
    banks: [{ bank: 'Lakeshore Bank', last4: '3308', nickname: 'Checking' }],
    hardshipCase: true,
    loans: [{
      number: 'LN-100562', type: 'mortgage', address: '1209 Willow Court, Madison, WI 53703', originalCents: 41_000_000, bps: 625, term: 360,
      first: '2022-09-01', lastPaid: '2026-12-01',
      escrow: { balanceCents: 420_000, monthlyAt: (d) => (d >= '2026-12-01' ? 73_500 : 52_000), items: [{ kind: 'property_tax', due: '2027-01-31', amount: 590_000 }, { kind: 'hazard_insurance', due: '2027-04-01', amount: 180_000 }] },
    }],
  },
  {
    name: 'Sam Okafor', email: 'sam.okafor@example.com',
    banks: [{ bank: 'Harbor Savings', last4: '7714', nickname: 'Checking' }],
    loans: [{
      number: 'LN-100745', type: 'mortgage', address: '5 Harbor View, Seattle, WA 98101', originalCents: 24_000_000, bps: 575, term: 180,
      first: '2024-01-01', lastPaid: '2026-12-01',
      extras: [5, 11, 17, 23, 29].map((index) => ({ index, cents: 100_000 })),
    }],
  },
];

async function bulk(db: Db, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const params: unknown[] = [];
    const tuples = chunk.map((r) => `(${r.map((v) => { params.push(v); return `$${params.length}`; }).join(',')})`);
    await db.query(`insert into ${table} (${cols.join(',')}) values ${tuples.join(',')}`, params);
  }
}

export interface SeedOptions {
  today?: IsoDate;
  supabase?: { url: string; serviceRoleKey: string };
  log?: (m: string) => void;
}

export async function seed(db: Db, opts: SeedOptions = {}) {
  const log = opts.log ?? (() => {});
  const today = opts.today ?? SEED_TODAY;

  // 1. clear (children first; truncate cascade keeps it short)
  await db.exec(`
    truncate table loan_core.due_date_changes, loan_core.escrow_items, loan_core.escrow_accounts, loan_core.transactions,
      loan_core.loans, loan_core.customers, loan_core.idempotency_keys,
      payments.ach_transfers, payments.payment_methods, payments.idempotency_keys,
      crm.hardship_plans, crm.case_events, crm.cases, crm.idempotency_keys,
      notifications.outbox, notifications.idempotency_keys, identity.otp_challenges, identity.idempotency_keys,
      documents.documents, api.action_steps, api.pending_actions, api.audit_log, api.spans cascade`);

  // 2. auth users
  const authIds = new Map<string, string>();
  if (opts.supabase) {
    const { createClient } = await import('@supabase/supabase-js');
    const sb = createClient(opts.supabase.url, opts.supabase.serviceRoleKey, { auth: { persistSession: false } });
    const { data: existing, error: listErr } = await sb.auth.admin.listUsers({ perPage: 1000 });
    if (listErr) throw listErr;
    const emails = new Set(CUSTOMERS.map((c) => c.email));
    for (const u of existing.users) if (u.email && emails.has(u.email)) await sb.auth.admin.deleteUser(u.id);
    for (const c of CUSTOMERS) {
      const { data, error } = await sb.auth.admin.createUser({ email: c.email, password: DEMO_PASSWORD, email_confirm: true });
      if (error) throw error;
      authIds.set(c.email, data.user.id);
    }
    log(`created ${CUSTOMERS.length} Supabase Auth users`);
  } else {
    for (const c of CUSTOMERS) authIds.set(c.email, uuid5(`auth:${c.email}`));
  }

  // 3. data
  for (const c of CUSTOMERS) {
    const customerId = uuid5(`customer:${c.email}`);
    await db.query('insert into loan_core.customers (id, auth_user_id, full_name, email) values ($1,$2,$3,$4)', [customerId, authIds.get(c.email), c.name, c.email]);

    const methodIds = c.banks.map((b) => uuid5(`pm:${c.email}:${b.last4}`));
    await bulk(db, 'payments.payment_methods', ['id', 'customer_id', 'bank_name', 'account_last4', 'nickname'],
      c.banks.map((b, i) => [methodIds[i], customerId, b.bank, b.last4, b.nickname]));

    for (const l of c.loans) {
      const loanId = uuid5(`loan:${l.number}`);
      const pi = monthlyPayment(l.originalCents, l.bps, l.term);

      // ledger
      type Tx = { at: string; type: string; amount: number; principal: number; interest: number; escrow: number; fee: number; after: number; ref: string };
      const txs: Tx[] = [];
      let bal = l.originalCents;
      const pastItems = l.escrow
        ? [{ kind: 'property_tax', due: '2026-01-31', amount: l.escrow.items[0].amount - 15_000 }, { kind: 'hazard_insurance', due: '2026-04-01', amount: l.escrow.items[1].amount - 5_000 }]
        : [];
      const flushed = new Set<string>();
      const flush = (before: IsoDate) => {
        for (const it of pastItems) {
          if (!flushed.has(it.kind) && it.due < before && it.due >= l.first) {
            flushed.add(it.kind);
            txs.push({ at: `${it.due}T12:00:00Z`, type: 'escrow_disbursement', amount: it.amount, principal: 0, interest: 0, escrow: it.amount, fee: 0, after: bal, ref: `ESC-${l.number}-${it.kind}-${it.due}` });
          }
        }
      };
      let i = 0;
      let due = l.first;
      let lastDue = l.first;
      while (due <= l.lastPaid) {
        flush(due);
        const interest = monthlyInterest(bal, l.bps);
        let principal = pi - interest;
        if (principal > bal) principal = bal;
        bal -= principal;
        const esc = l.escrow ? l.escrow.monthlyAt(due) : 0;
        txs.push({ at: `${due}T09:00:00Z`, type: 'payment', amount: principal + interest + esc, principal, interest, escrow: esc, fee: 0, after: bal, ref: `PMT-${l.number}-${String(i + 1).padStart(3, '0')}` });
        const extra = l.extras?.find((e) => e.index === i);
        if (extra) {
          bal -= extra.cents;
          txs.push({ at: `${addDays(due, 1)}T10:00:00Z`, type: 'extra_principal', amount: extra.cents, principal: extra.cents, interest: 0, escrow: 0, fee: 0, after: bal, ref: `XTRA-${l.number}-${i + 1}` });
        }
        lastDue = due;
        i += 1;
        due = addMonths(l.first, i);
      }
      flush(addDays(today, 1));
      if (l.lateFeeCents) {
        const feeDate = addDays(addMonths(lastDue, 1), 15);
        txs.push({ at: `${feeDate}T06:00:00Z`, type: 'late_fee', amount: l.lateFeeCents, principal: 0, interest: 0, escrow: 0, fee: l.lateFeeCents, after: bal, ref: `FEE-${l.number}` });
      }
      txs.sort((a, b) => (a.at < b.at ? -1 : 1));
      const nextDue = addMonths(lastDue, 1);
      const status = nextDue < today ? 'late' : 'current';

      await db.query(
        `insert into loan_core.loans (id, customer_id, loan_number, loan_type, property_address, original_principal_cents, principal_balance_cents,
           interest_rate_bps, term_months, first_payment_date, next_due_date, monthly_pi_cents, outstanding_fees_cents, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [loanId, customerId, l.number, l.type, l.address, l.originalCents, bal, l.bps, l.term, l.first, nextDue, pi, l.lateFeeCents ?? 0, status]);

      await bulk(db, 'loan_core.transactions',
        ['id', 'loan_id', 'customer_id', 'posted_at', 'type', 'amount_cents', 'principal_cents', 'interest_cents', 'escrow_cents', 'fee_cents', 'balance_after_cents', 'external_ref'],
        txs.map((t) => [uuid5(`tx:${t.ref}`), loanId, customerId, t.at, t.type, t.amount, t.principal, t.interest, t.escrow, t.fee, t.after, t.ref]));

      if (l.escrow) {
        const monthly = l.escrow.monthlyAt(nextDue);
        const upcoming = l.escrow.items.map((it) => ({ kind: it.kind, dueDate: it.due, amountCents: it.amount, paidOn: null as string | null }));
        const cushion = monthly * 2;
        const a = analyzeEscrow({ balanceCents: l.escrow.balanceCents, monthlyEscrowCents: monthly, cushionTargetCents: cushion, items: upcoming, asOf: today });
        await db.query(
          `insert into loan_core.escrow_accounts (loan_id, customer_id, balance_cents, monthly_escrow_cents, cushion_target_cents, shortage_cents, last_analysis_date)
           values ($1,$2,$3,$4,$5,$6,$7)`, [loanId, customerId, l.escrow.balanceCents, monthly, cushion, a.shortageCents, '2026-11-01']);
        await bulk(db, 'loan_core.escrow_items', ['id', 'loan_id', 'customer_id', 'kind', 'due_date', 'amount_cents', 'paid_on'], [
          ...pastItems.map((it) => [uuid5(`esc:${l.number}:${it.kind}:${it.due}`), loanId, customerId, it.kind, it.due, it.amount, it.due]),
          ...upcoming.map((it) => [uuid5(`esc:${l.number}:${it.kind}:${it.dueDate}`), loanId, customerId, it.kind, it.dueDate, it.amountCents, null]),
        ]);
      }

      // documents
      const docs: unknown[][] = [];
      for (const p of ['2026-12', '2026-11', '2026-10']) {
        docs.push([uuid5(`doc:${l.number}:stmt:${p}`), customerId, loanId, 'statement', p, `Monthly statement ${p} · ${l.number}`, `seed/${l.number}/statement-${p}.pdf`, 'seeded']);
      }
      if (l.escrow) {
        docs.push([uuid5(`doc:${l.number}:esc`), customerId, loanId, 'escrow_analysis', '2026-11', `Annual escrow analysis · ${l.number}`, `seed/${l.number}/escrow-2026.pdf`, 'seeded']);
        docs.push([uuid5(`doc:${l.number}:1098`), customerId, loanId, 'form_1098', '2025', `Form 1098 for 2025 · ${l.number}`, `seed/${l.number}/1098-2025.pdf`, 'seeded']);
      }
      await bulk(db, 'documents.documents', ['id', 'customer_id', 'loan_id', 'kind', 'period', 'title', 'storage_path', 'source'], docs);

      if (c.hardshipCase && l.type === 'mortgage') {
        const caseId = uuid5(`case:${l.number}:hardship`);
        await db.query(
          `insert into crm.cases (id, customer_id, loan_id, type, status, summary, opened_at) values ($1,$2,$3,'hardship','in_review',$4,$5)`,
          [caseId, customerId, loanId, 'Hardship request after reduced work hours', '2026-12-01T15:00:00Z']);
        await bulk(db, 'crm.case_events', ['id', 'case_id', 'customer_id', 'at', 'actor', 'kind', 'note'], [
          [uuid5(`ce:${caseId}:1`), caseId, customerId, '2026-12-01T15:00:00Z', 'customer', 'opened', 'Customer asked for help with the monthly payment.'],
          [uuid5(`ce:${caseId}:2`), caseId, customerId, '2026-12-03T10:30:00Z', 'agent', 'note', 'Documents received. A specialist is reviewing the request.'],
        ]);
      }

      // self-checks
      const last = txs.filter((t) => t.type !== 'escrow_disbursement' && t.type !== 'late_fee').at(-1)!;
      if (last.after !== bal) throw new Error(`seed check failed for ${l.number}: balance ${bal} vs ledger ${last.after}`);
      for (const t of txs) {
        if (t.type === 'payment' && t.principal + t.interest + t.escrow + t.fee !== t.amount) throw new Error(`seed check failed: parts of ${t.ref}`);
      }
      log(`${c.name} ${l.number}: balance ${formatUsd(bal)}, next due ${nextDue}, status ${status}, ${txs.length} transactions`);
    }
  }
  log('seed complete');
}
