import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '@loan/db';
import type { LatencyStat, Span } from '@loan/contracts';

export interface TraceSpan extends Span {
  customerId?: string;
}

export class Trace {
  readonly spans: TraceSpan[] = [];
  readonly startedAt = performance.now();
  private marks = new Map<string, number>();
  constructor(readonly traceId: string, readonly customerId: string | undefined, private readonly rec: Telemetry) {}

  /** Time a block and record it as a span with a fixed name. */
  async span<T>(name: string, fn: () => Promise<T>, attrs?: Record<string, unknown>): Promise<T> {
    const t0 = performance.now();
    const wall = new Date().toISOString();
    try {
      return await fn();
    } finally {
      this.add(name, wall, performance.now() - t0, attrs);
    }
  }

  add(name: string, startedAt: string, durationMs: number, attrs?: Record<string, unknown>) {
    const s: TraceSpan = { traceId: this.traceId, spanId: randomUUID().slice(0, 8), parentSpanId: null, name, startedAt, durationMs: Math.round(durationMs * 100) / 100, attrs, customerId: this.customerId };
    this.spans.push(s);
    this.rec.observe(name, s.durationMs);
  }

  /** Milliseconds since the trace began. */
  elapsed() { return performance.now() - this.startedAt; }
  mark(name: string) { if (!this.marks.has(name)) this.marks.set(name, this.elapsed()); }
  markValue(name: string): number | null { return this.marks.get(name) ?? null; }
}

const als = new AsyncLocalStorage<Trace>();
export const currentTrace = () => als.getStore();

/** Keeps recent traces in memory, writes spans to the api schema in batches, and answers percentile queries. */
export class Telemetry {
  private traces = new Map<string, Trace>();
  private pending: TraceSpan[] = [];
  private samples = new Map<string, number[]>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly db: Db | null, private readonly repoRoot: string) {
    this.timer = setInterval(() => void this.flush(), 2000);
    this.timer.unref();
  }

  start(customerId?: string, traceId: string = randomUUID()): Trace {
    const t = new Trace(traceId, customerId, this);
    this.traces.set(traceId, t);
    if (this.traces.size > 400) this.traces.delete(this.traces.keys().next().value!);
    return t;
  }

  run<T>(trace: Trace, fn: () => Promise<T>): Promise<T> {
    return als.run(trace, fn);
  }

  get(traceId: string) { return this.traces.get(traceId); }

  observe(name: string, ms: number) {
    const arr = this.samples.get(name) ?? [];
    arr.push(ms);
    if (arr.length > 2000) arr.shift();
    this.samples.set(name, arr);
  }

  /** Called when a trace is finished so its spans are persisted. */
  finish(trace: Trace) {
    this.pending.push(...trace.spans);
  }

  async flush() {
    if (!this.db || this.pending.length === 0) return;
    const batch = this.pending.splice(0, 200);
    try {
      const params: unknown[] = [];
      const tuples = batch.map((s) => {
        params.push(s.traceId, s.spanId, s.parentSpanId, s.name, s.startedAt, s.durationMs, s.customerId ?? null, JSON.stringify(s.attrs ?? {}));
        const n = params.length;
        return `($${n - 7},$${n - 6},$${n - 5},$${n - 4},$${n - 3},$${n - 2},$${n - 1},$${n})`;
      });
      await this.db.query(`insert into api.spans (trace_id, span_id, parent_span_id, name, started_at, duration_ms, customer_id, attrs) values ${tuples.join(',')} on conflict do nothing`, params);
    } catch {
      /* telemetry must never break a turn */
    }
  }

  async spansFor(traceId: string, customerId: string): Promise<Span[] | null> {
    const t = this.traces.get(traceId);
    if (t) return t.customerId === customerId ? t.spans : null;
    if (!this.db) return null;
    const rows = await this.db.query<any>(`select * from api.spans where trace_id = $1 and customer_id = $2 order by started_at`, [traceId, customerId]);
    if (!rows.length) return null;
    return rows.map((r) => ({ traceId: r.trace_id, spanId: r.span_id, parentSpanId: r.parent_span_id, name: r.name, startedAt: r.started_at, durationMs: r.duration_ms, attrs: r.attrs }));
  }

  stats(): LatencyStat[] {
    return [...this.samples.entries()].map(([name, a]) => ({ name, count: a.length, ...percentiles(a) })).sort((x, y) => x.name.localeCompare(y.name));
  }

  latestBenchmark(): unknown {
    const f = join(this.repoRoot, 'bench', 'results', 'latest.json');
    if (!existsSync(f)) return null;
    try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; }
  }

  async purgeOld() {
    if (this.db) await this.db.query(`delete from api.spans where started_at < now() - interval '7 days'`).catch(() => {});
  }

  stop() { if (this.timer) clearInterval(this.timer); }
}

export function percentiles(values: number[]) {
  if (!values.length) return { p50: 0, p95: 0, p99: 0 };
  const s = [...values].sort((a, b) => a - b);
  const at = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
  const r = (n: number) => Math.round(n * 10) / 10;
  return { p50: r(at(50)), p95: r(at(95)), p99: r(at(99)) };
}

/** Wraps a Db so every statement is timed as db.<schema>. Used for the mocks and the API alike. */
export function timedDb(db: Db, telemetry: Telemetry): Db {
  const schemaOf = (sql: string) => /\b(loan_core|payments|crm|notifications|identity|documents|api)\./.exec(sql)?.[1] ?? 'other';
  const wrap = (d: Db): Db => ({
    kind: d.kind,
    async query(sql, params) {
      const t0 = performance.now();
      try { return await d.query(sql, params); } finally {
        const ms = performance.now() - t0;
        const name = `db.${schemaOf(sql)}`;
        telemetry.observe(name, ms);
        currentTrace()?.add(name, new Date().toISOString(), ms);
      }
    },
    exec: (sql) => d.exec(sql),
    tx: (fn) => d.tx((t) => fn(wrap(t))),
    close: () => d.close(),
  });
  return wrap(db);
}
