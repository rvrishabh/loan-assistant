import { useEffect, useState } from 'react';
import { getToken, onTokenChange } from './auth';

/** The current access token, kept fresh when Supabase refreshes it. */
export function useToken() {
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void getToken().then((t) => { if (live) { setToken(t); setReady(true); } });
    const off = onTokenChange((t) => live && setToken(t));
    return () => { live = false; off(); };
  }, []);
  return { token, ready };
}
