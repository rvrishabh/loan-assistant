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

  async *stream(req: LlmRequest): AsyncGenerator<LlmEvent> {
    const attempts: LlmAdapter[] = [this.primary, this.primary, ...(this.fallback ? [this.fallback] : [])];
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
        const retryable = !(e instanceof LlmError) || e.retryable || e.status === undefined;
        if (!retryable && !this.fallback) throw e;
        if (i === 0) await sleep(350, req.signal);
      }
    }
    throw lastErr instanceof Error ? lastErr : new LlmError('LLM unavailable', 503, true);
  }
}
