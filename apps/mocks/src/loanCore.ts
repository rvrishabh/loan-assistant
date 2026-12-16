import { z } from 'zod';
import { uuid5 } from '@loan/db';
import { addMonths, compareIso, daysBetween, parseIso, todayIso } from '@loan/domain';
import { HttpError, idempotentPost, notFound, parse, type MockContext } from './shared';

const loanSelect = `
  select l.id, l.loan_number, l.loan_type, l.property_address, l.status, l.principal_balance_cents, l.interest_rate_bps,
         l.monthly_pi_cents, l.next_due_date, l.outstanding_fees_cents, l.original_principal_cents, l.term_months, l.first_payment_date,
         e.balance_cents as esc_balance, e.monthly_escrow_cents as esc_monthly, e.shortage_cents as esc_shortage, e.cushion_target_cents as esc_cushion
  from loan_core.loans l left join loan_core.escrow_accounts e on e.loan_id = l.id`;

const mapLoan = (r: any) => ({
  id: r.id, loanNumber: r.loan_number, loanType: r.loan_type, propertyAddress: r.property_address, status: r.status,
  principalBalanceCents: r.principal_balance_cents, interestRateBps: r.interest_rate_bps, monthlyPrincipalInterestCents: r.monthly_pi_cents,
  nextDueDate: r.next_due_date, outstandingFeesCents: r.outstanding_fees_cents,
  originalPrincipalCents: r.original_principal_cents, termMonths: r.term_months, firstPaymentDate: r.first_payment_date,
  escrow: r.esc_balance === null ? null : { balanceCents: r.esc_balance, monthlyEscrowCents: r.esc_monthly, shortageCents: r.esc_shortage, cushionTargetCents: r.esc_cushion },
});

export function registerLoanCore(ctx: MockContext) {
  const { app, db } = ctx;

  const ownedLoan = async (req: any, id: string) => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Loan');
    const rows = await db.query(`${loanSelect} where l.id = $1 and l.customer_id = $2`, [id, req.customerId]);
    if (!rows[0]) throw notFound('Loan'); // another customer's loan looks exactly like a missing one
    return rows[0];
  };

  app.get('/loans', async (req) => ({ items: (await db.query(`${loanSelect} where l.customer_id = $1 order by l.loan_number`, [req.customerId])).map(mapLoan) }));

  app.get('/loans/:id', async (req) => mapLoan(await ownedLoan(req, (req.params as any).id)));

  app.get('/loans/:id/transactions', async (req) => {
    const { id } = req.params as any;
    await ownedLoan(req, id);
    const limit = Math.min(Number((req.query as any).limit ?? 12), 100);
    const rows = await db.query(
      `select id, posted_at, type, amount_cents, principal_cents, interest_cents, escrow_cents, fee_cents, balance_after_cents, external_ref
       from loan_core.transactions where loan_id = $1 and customer_id = $2 order by posted_at desc limit $3`, [id, req.customerId, limit]);
    return { items: rows.map((r: any) => ({
      id: r.id, postedAt: r.posted_at, type: r.type, amountCents: r.amount_cents, principalCents: r.principal_cents, interestCents: r.interest_cents,
      escrowCents: r.escrow_cents, feeCents: r.fee_cents, balanceAfterCents: r.balance_after_cents, externalRef: r.external_ref })) };
  });

  app.get('/loans/:id/escrow', async (req) => {
    const { id } = req.params as any;
    const loan = await ownedLoan(req, id);
    if (loan.esc_balance === null) return { account: null, items: [] };
    const items = await db.query(`select id, kind, due_date, amount_cents, paid_on from loan_core.escrow_items where loan_id = $1 and customer_id = $2 order by due_date`, [id, req.customerId]);
    const lastTwo = await db.query<{ escrow_cents: number; posted_at: string }>(
      `select escrow_cents, posted_at from loan_core.transactions where loan_id = $1 and customer_id = $2 and type = 'payment' order by posted_at desc limit 2`, [id, req.customerId]);
    return {
      account: { balanceCents: loan.esc_balance, monthlyEscrowCents: loan.esc_monthly, shortageCents: loan.esc_shortage, cushionTargetCents: loan.esc_cushion },
      previousMonthlyEscrowCents: lastTwo[1]?.escrow_cents ?? null,
      lastPaymentEscrowCents: lastTwo[0]?.escrow_cents ?? null,
      items: items.map((r: any) => ({ id: r.id, kind: r.kind, dueDate: r.due_date, amountCents: r.amount_cents, paidOn: r.paid_on })),
    };
  });

  const principalBody = z.object({ amountCents: z.number().int().positive(), source: z.string().default('ach'), externalRef: z.string().optional() });
  idempotentPost(ctx, '/loans/:id/principal-payments', principalBody, async (t, req, body) => {
    const { id } = req.params as any;
    const loan = (await t.query<any>(`select * from loan_core.loans where id = $1 and customer_id = $2 for update`.replace(' for update', ''), [id, req.customerId]))[0];
    if (!loan) throw notFound('Loan');
    if (loan.status === 'paid_off') throw new HttpError(409, 'loan_state', 'Loan is already paid off');
    if (body.amountCents > loan.principal_balance_cents) throw new HttpError(422, 'validation_failed', 'Payment is more than the principal balance');
    const newBal = loan.principal_balance_cents - body.amountCents;
    const paymentId = uuid5(`principal:${req.headers['x-idempotency-key']}`);
    const confirmation = `CNF-${paymentId.slice(0, 8).toUpperCase()}`;
    await t.query(
      `insert into loan_core.transactions (id, loan_id, customer_id, posted_at, type, amount_cents, principal_cents, balance_after_cents, external_ref)
       values ($1,$2,$3, now(), 'extra_principal', $4, $4, $5, $6)`, [paymentId, id, req.customerId, body.amountCents, newBal, confirmation]);
    await t.query(`update loan_core.loans set principal_balance_cents = $1::bigint, status = case when $1::bigint = 0 then 'paid_off' else status end where id = $2`, [newBal, id]);
    return { body: { paymentId, confirmationNumber: confirmation, newBalanceCents: newBal, amountCents: body.amountCents } };
  });

  idempotentPost(ctx, '/loans/:id/principal-payments/:paymentId/reverse', z.object({}), async (t, req) => {
    const { id, paymentId } = req.params as any;
    const tx = (await t.query<any>(`select * from loan_core.transactions where id = $1 and loan_id = $2 and customer_id = $3 and type = 'extra_principal'`, [paymentId, id, req.customerId]))[0];
    if (!tx) throw notFound('Payment');
    const loan = (await t.query<any>(`select principal_balance_cents from loan_core.loans where id = $1`, [id]))[0];
    const restored = loan.principal_balance_cents + tx.amount_cents;
    await t.query(
      `insert into loan_core.transactions (id, loan_id, customer_id, posted_at, type, amount_cents, principal_cents, balance_after_cents, external_ref)
       values ($1,$2,$3, now(), 'adjustment', $4, $5, $6, $7)`, [uuid5(`rev:${paymentId}`), id, req.customerId, tx.amount_cents, -tx.amount_cents, restored, `REV-${tx.external_ref}`]);
    await t.query(`update loan_core.loans set principal_balance_cents = $1, status = case when status = 'paid_off' then 'current' else status end where id = $2`, [restored, id]);
    return { body: { reversed: true, balanceCents: restored } };
  });

  const dueBody = z.object({ newDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
  idempotentPost(ctx, '/loans/:id/due-date-changes', dueBody, async (t, req, body) => {
    const { id } = req.params as any;
    const loan = (await t.query<any>(`select * from loan_core.loans where id = $1 and customer_id = $2`, [id, req.customerId]))[0];
    if (!loan) throw notFound('Loan');
    const { day } = parseIso(body.newDueDate);
    if (loan.status !== 'current') throw new HttpError(409, 'loan_state', 'Due date can only change on a current loan');
    if (day < 1 || day > 28) throw new HttpError(422, 'validation_failed', 'New due day must be between the 1st and the 28th');
    if (compareIso(body.newDueDate, todayIso(process.env.APP_TODAY)) <= 0) throw new HttpError(422, 'validation_failed', 'New due date must be in the future');
    if (Math.abs(daysBetween(loan.next_due_date, body.newDueDate)) > 45) throw new HttpError(422, 'validation_failed', 'New due date is too far from the current one');
    const changeId = uuid5(`due:${req.headers['x-idempotency-key']}`);
    await t.query(`insert into loan_core.due_date_changes (id, loan_id, customer_id, old_due_date, new_due_date) values ($1,$2,$3,$4,$5)`, [changeId, id, req.customerId, loan.next_due_date, body.newDueDate]);
    await t.query(`update loan_core.loans set next_due_date = $1 where id = $2`, [body.newDueDate, id]);
    return { body: { changeId, confirmationNumber: `CNF-${changeId.slice(0, 8).toUpperCase()}`, oldDueDate: loan.next_due_date, newDueDate: body.newDueDate } };
  });

  idempotentPost(ctx, '/loans/:id/due-date-changes/:changeId/reverse', z.object({}), async (t, req) => {
    const { id, changeId } = req.params as any;
    const ch = (await t.query<any>(`select * from loan_core.due_date_changes where id = $1 and loan_id = $2 and customer_id = $3`, [changeId, id, req.customerId]))[0];
    if (!ch) throw notFound('Change');
    await t.query(`update loan_core.loans set next_due_date = $1 where id = $2`, [ch.old_due_date, id]);
    await t.query(`update loan_core.due_date_changes set reversed = true where id = $1`, [changeId]);
    return { body: { reversed: true, dueDate: ch.old_due_date } };
  });
  void addMonths; void parse;
}
