import { sleep } from '../core/errors';
import { LlmError, type LlmAdapter, type LlmEvent, type LlmRequest } from './types';

/**
 * Rate limit or outage on the primary: one retry with backoff, then the fallback provider.
 * Switching happens only before the first event, so a half-spoken answer is never mixed.
 */
export class FallbackLlm implements LlmAdapter {
  constructor(private readonly primary: LlmAdapter, private readonly fallback?: LlmAdapter) {}
  get name() { return this.fallback ? `${this.primary.name}→${this.fallback.name}` : this.primary.name; }
  lastUsed = '';
  private primaryDownUntil = 0;

  async *stream(req: LlmRequest): AsyncGenerator<LlmEvent> {
    // A primary that failed with a config error (bad key, unknown model) is skipped for a while, so each turn
    // does not pay for two failed calls and a backoff before the fallback answers.
    const skipPrimary = !!this.fallback && Date.now() < this.primaryDownUntil;
    const attempts: LlmAdapter[] = skipPrimary ? [this.fallback!] : [this.primary, this.primary, ...(this.fallback ? [this.fallback] : [])];
    let lastErr: unknown;
    for (let i = 0; i < attempts.length; i++) {
      let started = false;
      try {
        for await (const ev of attempts[i].stream(req)) {
          started = true;
          this.lastUsed = attempts[i].name;
          yield ev;
        }
        return;
      } catch (e) {
        if (req.signal.aborted || started) throw e;
        lastErr = e;
        if (attempts[i] === this.primary) {
          const status = e instanceof LlmError ? e.status : undefined;
          console.warn(`[llm] ${this.primary.name} failed: ${(e as Error).message}${status ? ` (HTTP ${status})` : ''}`);
          if (this.fallback && status !== undefined && status >= 400 && status < 500 && status !== 429) this.primaryDownUntil = Date.now() + 5 * 60_000;
        }
        const retryable = !(e instanceof LlmError) || e.retryable || e.status === undefined;
        if (!retryable && !this.fallback) throw e;
        if (i === 0) await sleep(350, req.signal);
      }
    }
    throw lastErr instanceof Error ? lastErr : new LlmError('LLM unavailable', 503, true);
  }
}
