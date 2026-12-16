import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { mkdirSync } from 'node:fs';

export interface Db {
  readonly kind: 'pglite' | 'pg';
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const isoTs = (v: string) => new Date(v).toISOString();
const PARSERS = { 20: (v: string) => Number(v), 1700: (v: string) => Number(v), 1082: (v: string) => v, 1184: isoTs, 1114: isoTs };

class PgliteDb implements Db {
  readonly kind = 'pglite' as const;
  constructor(private readonly pg: PGlite, private readonly root: PGlite | null = null) {}
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const r = await this.pg.query<T>(sql, params as any[]);
    return r.rows;
  }
  async exec(sql: string) {
    await this.pg.exec(sql);
  }
  async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    if (this.root) return fn(this); // already inside a transaction
    return (this.pg as PGlite).transaction(async (t) => fn(new PgliteDb(t as unknown as PGlite, this.pg)));
  }
  async close() {
    if (!this.root) await this.pg.close();
  }
}

class PgDb implements Db {
  readonly kind = 'pg' as const;
  constructor(private readonly target: pg.Pool | pg.PoolClient, private readonly pool: pg.Pool | null) {}
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const r = await this.target.query(sql, params as any[]);
    return r.rows as T[];
  }
  async exec(sql: string) {
    await this.target.query(sql);
  }
  async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    if (!this.pool) return fn(this);
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      const out = await fn(new PgDb(c, null));
      await c.query('commit');
      return out;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
  async close() {
    if (this.pool) await this.pool.end();
  }
}

export interface DbOptions {
  /** Postgres connection string (Supabase pooled string). When absent, an embedded PGlite is used. */
  databaseUrl?: string;
  /** Directory for PGlite files. Use 'memory://' for an in-memory database. */
  pgliteDir?: string;
  poolMax?: number;
}

export async function openDb(opts: DbOptions = {}): Promise<Db> {
  if (opts.databaseUrl) {
    pg.types.setTypeParser(20, PARSERS[20]);
    pg.types.setTypeParser(1700, PARSERS[1700]);
    pg.types.setTypeParser(1082, PARSERS[1082]);
    pg.types.setTypeParser(1184, PARSERS[1184]);
    pg.types.setTypeParser(1114, PARSERS[1114]);
    const pool = new pg.Pool({
      connectionString: opts.databaseUrl,
      max: opts.poolMax ?? 5,
      ssl: /localhost|127\.0\.0\.1/.test(opts.databaseUrl) ? undefined : { rejectUnauthorized: false },
    });
    return new PgDb(pool, pool);
  }
  const dir = opts.pgliteDir ?? 'memory://';
  if (!dir.includes('://')) mkdirSync(dir, { recursive: true });
  const client = new PGlite(dir, { parsers: PARSERS as any });
  await client.waitReady;
  return new PgliteDb(client);
}
