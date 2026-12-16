import type { ErrorBody, ErrorCode } from '@loan/contracts';
import { randomUUID } from 'node:crypto';

/** One error shape for REST and WebSocket. The message is always safe to show to the customer. */
export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public retryable = false,
    public status = defaultStatus(code),
    public extra: { details?: unknown; retryAfterMs?: number } = {},
  ) {
    super(message);
  }
  toBody(requestId: string = randomUUID()): ErrorBody {
    return { code: this.code, message: this.message, retryable: this.retryable, requestId, ...this.extra };
  }
}

function defaultStatus(code: ErrorCode): number {
  switch (code) {
    case 'auth_invalid': return 401;
    case 'not_found': case 'action_not_found': return 404;
    case 'validation_failed': return 422;
    case 'turn_in_progress': case 'action_wrong_state': return 409;
    case 'action_token_invalid': case 'stepup_failed': return 403;
    case 'rate_limited': return 429;
    case 'upstream_unavailable': return 503;
    default: return 500;
  }
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });

export const isAbort = (e: unknown) => e instanceof Error && (e.name === 'AbortError' || (e as any).code === 'ABORT_ERR');
