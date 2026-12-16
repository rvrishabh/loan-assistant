import { z } from 'zod';
import { uuid5 } from '@loan/db';
import { HttpError, idempotentPost, notFound, type MockContext } from './shared';

const mapT = (r: any) => ({ id: r.id, loanId: r.loan_id, paymentMethodId: r.payment_method_id, amountCents: r.amount_cents, status: r.status, requestedAt: r.requested_at, settledAt: r.settled_at });

export function registerPayments(ctx: MockContext) {
  const { app, db } = ctx;

  app.get('/payment-methods', async (req) => {
    const rows = await db.query<any>(`select id, bank_name, account_last4, nickname, verified from payments.payment_methods where customer_id = $1 order by nickname`, [req.customerId]);
    return { items: rows.map((r) => ({ id: r.id, bankName: r.bank_name, accountLast4: r.account_last4, nickname: r.nickname, verified: r.verified })) };
  });

  app.get('/transfers', async (req) => {
    const loanId = (req.query as any).loanId as string | undefined;
    // Settlement is asynchronous: a pending transfer settles a few seconds after it was requested.
    await db.query(`update payments.ach_transfers set status = 'settled', settled_at = now() where customer_id = $1 and status = 'pending' and requested_at < now() - interval '5 seconds'`, [req.customerId]);
    const rows = await db.query<any>(
      `select * from payments.ach_transfers where customer_id = $1 and ($2::uuid is null or loan_id = $2::uuid) order by requested_at desc limit 20`, [req.customerId, loanId ?? null]);
    return { items: rows.map(mapT) };
  });

  const body = z.object({ loanId: z.string().uuid(), paymentMethodId: z.string().uuid(), amountCents: z.number().int().positive() });
  idempotentPost(ctx, '/transfers', body, async (t, req, b) => {
    const method = (await t.query<any>(`select id, verified from payments.payment_methods where id = $1 and customer_id = $2`, [b.paymentMethodId, req.customerId]))[0];
    if (!method) throw notFound('Payment method');
    if (!method.verified) throw new HttpError(409, 'method_unverified', 'Payment method is not verified');
    const id = uuid5(`transfer:${req.headers['x-idempotency-key']}`);
    await t.query(
      `insert into payments.ach_transfers (id, customer_id, loan_id, payment_method_id, amount_cents, status, idempotency_key) values ($1,$2,$3,$4,$5,'pending',$6)`,
      [id, req.customerId, b.loanId, b.paymentMethodId, b.amountCents, String(req.headers['x-idempotency-key'])]);
    return { status: 201, body: { id, status: 'pending', amountCents: b.amountCents, confirmationNumber: `ACH-${id.slice(0, 8).toUpperCase()}` } };
  });

  idempotentPost(ctx, '/transfers/:id/reverse', z.object({}), async (t, req) => {
    const { id } = req.params as any;
    const r = await t.query(`update payments.ach_transfers set status = 'reversed' where id = $1 and customer_id = $2 returning id`, [id, req.customerId]);
    if (!r[0]) throw notFound('Transfer');
    return { body: { id, status: 'reversed' } };
  });
}
