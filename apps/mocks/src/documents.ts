import { notFound, type MockContext } from './shared';

const map = (r: any) => ({ id: r.id, loanId: r.loan_id, kind: r.kind, period: r.period, title: r.title, source: r.source });

export function registerDocuments(ctx: MockContext) {
  const { app, db } = ctx;
  app.get('/documents', async (req) => {
    const loanId = (req.query as any).loanId as string | undefined;
    const rows = await db.query<any>(
      `select * from documents.documents where customer_id = $1 and ($2::uuid is null or loan_id = $2::uuid) order by period desc, kind limit 20`, [req.customerId, loanId ?? null]);
    return { items: rows.map(map) };
  });
  app.get('/documents/:id', async (req) => {
    const r = (await db.query<any>(`select * from documents.documents where id = $1 and customer_id = $2`, [(req.params as any).id, req.customerId]))[0];
    if (!r) throw notFound('Document');
    return map(r);
  });
}
