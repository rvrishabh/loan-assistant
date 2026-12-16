import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '@loan/db';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export const notFound = (what = 'Record') => new HttpError(404, 'not_found', `${what} not found`);

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(422, 'validation_failed', 'Request did not match its schema', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}

export interface MockFaults {
  delayMs: number;
  faultRate: number;
  /** Extra failure rate for POST requests only, so a demo can break a write after the reads succeeded. */
  writeFaultRate?: number;
}

export interface MockContext {
  app: FastifyInstance;
  db: Db;
  schema: string;
  faults: MockFaults;
}

declare module 'fastify' {
  interface FastifyRequest {
    customerId: string;
  }
}

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One small server per mock system, built from this shared plugin so all six behave alike:
 * token check, customer scope header, zod validation, idempotent writes and fault injection.
 */
export function createMock(opts: { name: string; schema: string; db: Db; token: string; faults?: Partial<MockFaults> }): MockContext {
  const app = Fastify({ logger: false });
  const faults: MockFaults = { delayMs: opts.faults?.delayMs ?? 0, faultRate: opts.faults?.faultRate ?? 0 };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    const e = err as { statusCode?: number; code?: string; message: string };
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: { code: 'bad_request', message: e.message } });
    if (process.env.MOCK_DEBUG) console.error(`[mock ${opts.name}]`, err);
    return reply.status(500).send({ error: { code: 'internal', message: 'Mock system error' } });
  });

  app.get('/healthz', async () => {
    await opts.db.query(`select 1 as ok from ${opts.schema}.idempotency_keys limit 1`).catch(() => opts.db.query('select 1'));
    return { status: 'ok', system: opts.name };
  });

  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/healthz') return;
    if (req.headers['x-internal-token'] !== opts.token) {
      return reply.status(401).send({ error: { code: 'unauthorized', message: 'Missing or wrong internal token' } });
    }
    const cid = req.headers['x-customer-id'];
    if (typeof cid !== 'string' || !uuidRe.test(cid)) {
      return reply.status(400).send({ error: { code: 'validation_failed', message: 'x-customer-id header is required' } });
    }
    req.customerId = cid;
    if (faults.delayMs > 0) await sleep(faults.delayMs);
    const rate = req.method === 'GET' ? faults.faultRate : Math.max(faults.faultRate, faults.writeFaultRate ?? 0);
    if (rate > 0 && Math.random() < rate) {
      return reply.status(503).send({ error: { code: 'upstream_unavailable', message: `${opts.name} is temporarily unavailable` } });
    }
  });

  return { app, db: opts.db, schema: opts.schema, faults };
}

/**
 * Wraps a write handler. The key is stored with a hash of the request in the same transaction as the
 * write, so a replay returns the first result and the same key with another body returns 409.
 */
export function idempotentPost<B extends z.ZodType>(
  ctx: MockContext,
  path: string,
  bodySchema: B,
  handler: (t: Db, req: FastifyRequest<any>, body: z.infer<B>) => Promise<{ status?: number; body: unknown }>,
) {
  ctx.app.post(path, async (req, reply) => {
    const key = req.headers['x-idempotency-key'];
    if (typeof key !== 'string' || key.length < 8) throw new HttpError(400, 'validation_failed', 'x-idempotency-key header is required');
    const body = parse(bodySchema, req.body ?? {});
    const hash = createHash('sha256').update(JSON.stringify([req.url, req.customerId, body])).digest('hex');
    const lookup = async (d: Db) => (await d.query<{ request_hash: string; response: any }>(`select request_hash, response from ${ctx.schema}.idempotency_keys where key = $1`, [key]))[0];
    const replay = (row: { request_hash: string; response: any }) => {
      if (row.request_hash !== hash) throw new HttpError(409, 'idempotency_conflict', 'This idempotency key was used with a different request');
      reply.header('x-idempotent-replay', 'true');
      return reply.status(row.response.status ?? 200).send(row.response.body);
    };
    const existing = await lookup(ctx.db);
    if (existing) return replay(existing);
    try {
      const out = await ctx.db.tx(async (t) => {
        const r = await handler(t, req, body);
        await t.query(`insert into ${ctx.schema}.idempotency_keys (key, request_hash, response) values ($1,$2,$3)`, [key, hash, JSON.stringify({ status: r.status ?? 200, body: r.body })]);
        return r;
      });
      return reply.status(out.status ?? 200).send(out.body);
    } catch (e: any) {
      if (e?.code === '23505') {
        const again = await lookup(ctx.db);
        if (again) return replay(again);
      }
      throw e;
    }
  });
}
