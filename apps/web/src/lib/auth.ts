import type { SupabaseClient } from '@supabase/supabase-js';
import { api, getConfig } from './api';

const KEY = 'loan.token';
let sb: SupabaseClient | null = null;
const listeners = new Set<(token: string | null) => void>();

async function supabase() {
  if (sb) return sb;
  const url = import.meta.env.VITE_SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supabase is not configured for the web app. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  const { createClient } = await import('@supabase/supabase-js');
  sb = createClient(url, key);
  sb.auth.onAuthStateChange((_e, s) => listeners.forEach((l) => l(s?.access_token ?? null)));
  return sb;
}

export function onTokenChange(fn: (t: string | null) => void) { listeners.add(fn); return () => listeners.delete(fn); }

export async function getToken(): Promise<string | null> {
  const cfg = await getConfig();
  if (cfg.authMode === 'supabase') return (await (await supabase()).auth.getSession()).data.session?.access_token ?? null;
  return sessionStorage.getItem(KEY);
}

export async function signIn(email: string, password: string): Promise<void> {
  const cfg = await getConfig();
  if (cfg.authMode === 'supabase') {
    const { error } = await (await supabase()).auth.signInWithPassword({ email, password });
    if (error) throw new Error('That email and password did not work.');
    return;
  }
  const r = await api<{ accessToken: string }>('/auth/login', null, { method: 'POST', json: { email, password } });
  sessionStorage.setItem(KEY, r.accessToken);
  listeners.forEach((l) => l(r.accessToken));
}

export async function signOut() {
  const cfg = await getConfig();
  if (cfg.authMode === 'supabase') await (await supabase()).auth.signOut();
  sessionStorage.removeItem(KEY);
  listeners.forEach((l) => l(null));
}
