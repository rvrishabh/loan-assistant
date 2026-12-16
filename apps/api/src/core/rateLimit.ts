/** Sliding-window limiter, in memory. Enough for one API instance. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}
  /** Returns 0 when allowed, otherwise the milliseconds to wait. */
  take(key: string, now = Date.now()): number {
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.limit) { this.hits.set(key, arr); return this.windowMs - (now - arr[0]); }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 5000) this.hits.clear();
    return 0;
  }
}

export class DailyCap {
  private day = '';
  private n = 0;
  constructor(private readonly cap: number) {}
  take(): boolean {
    const d = new Date().toISOString().slice(0, 10);
    if (d !== this.day) { this.day = d; this.n = 0; }
    if (this.n >= this.cap) return false;
    this.n += 1;
    return true;
  }
}
