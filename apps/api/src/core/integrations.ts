import type { MocksHandle, SystemName } from '@loan/mocks';
import { AppError, isAbort, sleep } from './errors';
import { currentTrace } from './telemetry';

export class UpstreamHttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

interface Breaker { failures: number[]; openUntil: number }

export interface CallOptions {
  customerId: string;
  body?: unknown;
  /** Required for writes. The same key is sent on every retry. */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

/**
 * HTTP clients for the six mock systems: timeout, bounded retries (reads on anything transient,
 * writes only on timeout or 5xx, always with the same key) and a circuit breaker per system.
 */
export class Integrations {
  private breakers = new Map<SystemName, Breaker>();
  readonly timeoutMs = 3000;
  readonly breakerThreshold = 5;
  readonly breakerWindowMs = 30_000;
  readonly breakerOpenMs = 15_000;

  constructor(private readonly mocks: MocksHandle) {}

  /** Closes every breaker. Used when demo faults are cleared. */
  resetBreakers() { this.breakers.clear(); }

  breakerState() {
    const now = Date.now();
    return Object.fromEntries([...this.breakers.entries()].map(([k, b]) => [k, { open: b.openUntil > now, recentFailures: b.failures.filter((t) => now - t < this.breakerWindowMs).length }]));
  }

  private breaker(sys: SystemName) {
    let b = this.breakers.get(sys);
    if (!b) { b = { failures: [], openUntil: 0 }; this.breakers.set(sys, b); }
    return b;
  }

  async call<T = any>(sys: SystemName, method: 'GET' | 'POST', path: string, o: CallOptions): Promise<T> {
    const isWrite = method !== 'GET';
    if (isWrite && !o.idempotencyKey) throw new Error('writes need an idempotency key');
    const b = this.breaker(sys);
    if (b.openUntil > Date.now()) throw new AppError('upstream_unavailable', 'That system is temporarily unavailable. Nothing was changed.', true);

    const attempts = isWrite ? 2 : 3; // reads: up to 2 retries
    let lastErr: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const t0 = performance.now();
      const wall = new Date().toISOString();
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
        const onAbort = () => ctl.abort();
        o.signal?.addEventListener('abort', onAbort, { once: true });
        let res: Response;
        try {
          res = await fetch(this.mocks.urls[sys] + path, {
            method,
            headers: {
              'content-type': 'application/json',
              'x-internal-token': this.mocks.token,
              'x-customer-id': o.customerId,
              ...(o.idempotencyKey ? { 'x-idempotency-key': o.idempotencyKey } : {}),
            },
            body: o.body === undefined ? undefined : JSON.stringify(o.body),
            signal: ctl.signal,
          });
        } finally {
          clearTimeout(timer);
          o.signal?.removeEventListener('abort', onAbort);
        }
        const json: any = await res.json().catch(() => null);
        currentTrace()?.add(`mock.${sys}`, wall, performance.now() - t0, { path, status: res.status, attempt });
        if (res.status >= 500) throw new UpstreamHttpError(res.status, json?.error?.code ?? 'upstream_error', json?.error?.message ?? 'Upstream error');
        if (!res.ok) throw new UpstreamHttpError(res.status, json?.error?.code ?? 'bad_request', json?.error?.message ?? `HTTP ${res.status}`, json?.error?.details);
        this.recordSuccess(b);
        return json as T;
      } catch (e) {
        if (o.signal?.aborted) throw e;
        lastErr = e;
        const transient = e instanceof UpstreamHttpError ? e.status >= 500 : isAbort(e) || e instanceof TypeError;
        if (!(e instanceof UpstreamHttpError) || e.status >= 500) currentTrace()?.add(`mock.${sys}`, wall, performance.now() - t0, { path, error: String((e as Error).message), attempt });
        if (!transient) throw e; // 4xx is the answer, not an outage
        this.recordFailure(b);
        if (b.openUntil > Date.now() || attempt === attempts) break;
        await sleep(80 * attempt, o.signal).catch(() => {});
      }
    }
    throw new AppError('upstream_unavailable', 'A system I need did not answer in time. Nothing was changed.', true, 503, { details: { system: sys, cause: String((lastErr as Error)?.message ?? lastErr) } });
  }

  get = <T = any>(sys: SystemName, path: string, o: CallOptions) => this.call<T>(sys, 'GET', path, o);
  post = <T = any>(sys: SystemName, path: string, o: CallOptions) => this.call<T>(sys, 'POST', path, o);

  private recordFailure(b: Breaker) {
    const now = Date.now();
    b.failures = b.failures.filter((t) => now - t < this.breakerWindowMs);
    b.failures.push(now);
    if (b.failures.length >= this.breakerThreshold) { b.openUntil = now + this.breakerOpenMs; b.failures = []; }
  }
  private recordSuccess(b: Breaker) { b.failures = []; }
}
