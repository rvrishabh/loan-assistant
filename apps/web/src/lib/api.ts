import type { ErrorBody } from '@loan/contracts';

export const API_URL = (import.meta.env.VITE_API_URL ?? `${location.protocol}//${location.hostname}:8787`).replace(/\/$/, '');
export const WS_URL = API_URL.replace(/^http/, 'ws') + '/ws';

export class ApiError extends Error {
  constructor(public body: ErrorBody, public status: number) { super(body.message); }
}

export interface AppConfig {
  authMode: 'local' | 'supabase';
  llm: string;
  voice: { stt: string; tts: string };
  demoFaults: boolean;
  today: string;
  demoAccounts?: { email: string; name: string; password: string; note: string }[];
}

export async function api<T>(path: string, token?: string | null, init?: RequestInit & { json?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_URL + path, {
      ...init,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init?.json !== undefined ? { 'content-type': 'application/json' } : {}), ...init?.headers },
      body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
    });
  } catch {
    throw new ApiError({ code: 'upstream_unavailable', message: 'Cannot reach the server. Check your connection and try again.', retryable: true, requestId: '' }, 0);
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(data?.error ?? { code: 'internal', message: 'Something went wrong.', retryable: true, requestId: '' }, res.status);
  return data as T;
}

let cfgPromise: Promise<AppConfig> | null = null;
export const getConfig = () => (cfgPromise ??= api<AppConfig>('/config').catch((e) => { cfgPromise = null; throw e; }));

/** The free Render tier sleeps. Hit /healthz as soon as the page loads so the first message is not the slow one. */
export function warmUp() { void fetch(API_URL + '/healthz').catch(() => undefined); }
