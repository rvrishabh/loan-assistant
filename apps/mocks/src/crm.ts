import { z } from 'zod';
import { uuid5 } from '@loan/db';
import { HttpError, idempotentPost, notFound, type MockContext } from './shared';

const mapCase = (r: any) => ({ id: r.id, loanId: r.loan_id, type: r.type, status: r.status, summary: r.summary, openedAt: r.opened_at, closedAt: r.closed_at });

export function registerCrm(ctx: MockContext) {
  const { app, db } = ctx;

  const events = async (customerId: string, caseId: string) =>
    (await db.query<any>(`select at, actor, kind, note from crm.case_events where case_id = $1 and customer_id = $2 order by at desc limit 5`, [caseId, customerId]))
      .map((e) => ({ at: e.at, actor: e.actor, kind: e.kind, note: e.note }));

  app.get('/cases', async (req) => {
    const status = (req.query as any).status as string | undefined;
    const rows = await db.query<any>(
      `select * from crm.cases where customer_id = $1 and ($2::text is null or status = $2::text) order by opened_at desc`, [req.customerId, status ?? null]);
    const items = [];
    for (const r of rows) {
      const plans = await db.query<any>(`select id, plan_type, months, reduced_payment_cents, start_date, status from crm.hardship_plans where case_id = $1 and customer_id = $2`, [r.id, req.customerId]);
      items.push({ ...mapCase(r), events: await events(req.customerId, r.id), hardshipPlans: plans.map((p) => ({ id: p.id, planType: p.plan_type, months: p.months, reducedPaymentCents: p.reduced_payment_cents, startDate: p.start_date, status: p.status })) });
    }
    return { items };
  });

  app.get('/cases/:id', async (req) => {
    const r = (await db.query<any>(`select * from crm.cases where id = $1 and customer_id = $2`, [(req.params as any).id, req.customerId]))[0];
    if (!r) throw notFound('Case');
    return { ...mapCase(r), events: await events(req.customerId, r.id) };
  });

  const caseBody = z.object({ loanId: z.string().uuid(), type: z.enum(['general', 'dispute', 'hardship']), summary: z.string().min(3).max(500) });
  idempotentPost(ctx, '/cases', caseBody, async (t, req, b) => {
    const id = uuid5(`case:${req.headers['x-idempotency-key']}`);
    await t.query(`insert into crm.cases (id, customer_id, loan_id, type, status, summary) values ($1,$2,$3,$4,'open',$5)`, [id, req.customerId, b.loanId, b.type, b.summary]);
    await t.query(`insert into crm.case_events (id, case_id, customer_id, actor, kind, note) values ($1,$2,$3,'assistant','opened','Case opened from the servicing assistant after customer confirmation.')`, [uuid5(`ce:${id}`), id, req.customerId]);
    return { status: 201, body: { id, status: 'open', caseNumber: `CASE-${id.slice(0, 6).toUpperCase()}` } };
  });

  idempotentPost(ctx, '/cases/:id/close', z.object({ note: z.string().optional() }), async (t, req, b) => {
    const { id } = req.params as any;
    const r = await t.query(`update crm.cases set status = 'closed', closed_at = now() where id = $1 and customer_id = $2 returning id`, [id, req.customerId]);
    if (!r[0]) throw notFound('Case');
    await t.query(`insert into crm.case_events (id, case_id, customer_id, actor, kind, note) values ($1,$2,$3,'system','closed',$4)`, [uuid5(`ceclose:${id}:${req.headers['x-idempotency-key']}`), id, req.customerId, b.note ?? 'Case closed.']);
    return { body: { id, status: 'closed' } };
  });

  const planBody = z.object({
    caseId: z.string().uuid(), loanId: z.string().uuid(), planType: z.enum(['forbearance', 'repayment', 'deferral']),
    months: z.number().int().min(1).max(12), reducedPaymentCents: z.number().int().min(0), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  });
  idempotentPost(ctx, '/hardship-plans', planBody, async (t, req, b) => {
    const c = (await t.query<any>(`select id from crm.cases where id = $1 and customer_id = $2`, [b.caseId, req.customerId]))[0];
    if (!c) throw notFound('Case');
    const id = uuid5(`plan:${req.headers['x-idempotency-key']}`);
    await t.query(
      `insert into crm.hardship_plans (id, case_id, customer_id, loan_id, plan_type, months, reduced_payment_cents, start_date, idempotency_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, b.caseId, req.customerId, b.loanId, b.planType, b.months, b.reducedPaymentCents, b.startDate, String(req.headers['x-idempotency-key'])]);
    await t.query(`update crm.cases set status = 'in_review' where id = $1`, [b.caseId]);
    await t.query(`insert into crm.case_events (id, case_id, customer_id, actor, kind, note) values ($1,$2,$3,'assistant','plan_requested',$4)`, [uuid5(`cepl:${id}`), b.caseId, req.customerId, `Requested a ${b.planType} plan for ${b.months} months. A specialist will review it.`]);
    return { status: 201, body: { id, caseId: b.caseId, status: 'requested', planNumber: `HP-${id.slice(0, 6).toUpperCase()}` } };
  });

  idempotentPost(ctx, '/hardship-plans/:id/cancel', z.object({}), async (t, req) => {
    const { id } = req.params as any;
    const r = await t.query<any>(`update crm.hardship_plans set status = 'cancelled' where id = $1 and customer_id = $2 returning case_id`, [id, req.customerId]);
    if (!r[0]) throw notFound('Plan');
    return { body: { id, status: 'cancelled' } };
  });
  void HttpError;
}
