import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, migrate, seed, type Db } from './index';

let db: Db;
beforeAll(async () => {
  db = await openDb({ pgliteDir: 'memory://' });
  await migrate(db);
  await seed(db);
});
afterAll(() => db.close());

describe('migrate and seed', () => {
  it('is idempotent', async () => {
    expect(await migrate(db)).toEqual([]);
  });
  it('creates the four demo customers and five loans', async () => {
    expect((await db.query('select 1 from loan_core.customers')).length).toBe(4);
    expect((await db.query('select 1 from loan_core.loans')).length).toBe(5);
  });
  it('keeps loan balance equal to the newest ledger balance', async () => {
    const rows = await db.query<{ loan_number: string; principal_balance_cents: number; after: number }>(
      `select l.loan_number, l.principal_balance_cents,
        (select balance_after_cents from loan_core.transactions t where t.loan_id = l.id and t.type in ('payment','extra_principal') order by posted_at desc limit 1) as after
       from loan_core.loans l`);
    for (const r of rows) expect(r.principal_balance_cents).toBe(r.after);
  });
  it('marks Dev late and Maya current, and Elena has a shortage', async () => {
    const s = Object.fromEntries((await db.query<{ loan_number: string; status: string }>('select loan_number, status from loan_core.loans')).map((r) => [r.loan_number, r.status]));
    expect(s['LN-100307']).toBe('late');
    expect(s['LN-100231']).toBe('current');
    const e = await db.query<{ shortage_cents: number }>(`select shortage_cents from loan_core.escrow_accounts e join loan_core.loans l on l.id = e.loan_id where l.loan_number = 'LN-100562'`);
    expect(e[0].shortage_cents).toBeGreaterThan(0);
    const m = await db.query<{ shortage_cents: number }>(`select shortage_cents from loan_core.escrow_accounts e join loan_core.loans l on l.id = e.loan_id where l.loan_number = 'LN-100231'`);
    expect(m[0].shortage_cents).toBe(0);
  });
  it('turns row level security on for every table', async () => {
    const r = await db.query<{ n: number }>(`select count(*)::int as n from pg_tables t join pg_class c on c.relname = t.tablename
      where t.schemaname in ('loan_core','payments','crm','notifications','identity','documents','api') and not c.relrowsecurity`);
    expect(r[0].n).toBe(0);
  });
});
