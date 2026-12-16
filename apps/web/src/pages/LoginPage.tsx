import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ApiError, getConfig, type AppConfig } from '../lib/api';
import { signIn } from '../lib/auth';
import { Icon } from '../components/Icon';

const schema = z.object({ email: z.string().min(1, 'Enter your email').email('That does not look like an email'), password: z.string().min(1, 'Enter your password') });
type Form = z.infer<typeof schema>;

export function LoginPage() {
  const nav = useNavigate();
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const f = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } });

  useEffect(() => { getConfig().then(setCfg).catch(() => setLoadErr(true)); }, []);

  const submit = f.handleSubmit(async (v) => {
    setErr(null);
    try { await signIn(v.email, v.password); await nav({ to: '/chat' }); }
    catch (e) { setErr(e instanceof ApiError || e instanceof Error ? e.message : 'Could not sign in.'); }
  });

  return (
    <div className="flex min-h-dvh items-center justify-center bg-surface-2 p-4">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-primary text-white"><Icon name="account_balance" className="!text-[26px]" /></div>
          <h1 className="text-[22px] font-semibold text-ink">Loan Assistant</h1>
          <p className="text-muted">Ask about your loan by text or voice.</p>
        </div>
        <form className="card space-y-4 p-6" onSubmit={submit} noValidate>
          <div>
            <label htmlFor="email" className="mb-1 block text-[13px] font-medium text-ink">Email</label>
            <input id="email" type="email" autoComplete="username" className="field" aria-invalid={!!f.formState.errors.email} {...f.register('email')} />
            {f.formState.errors.email && <p role="alert" className="mt-1 text-xs text-bad">{f.formState.errors.email.message}</p>}
          </div>
          <div>
            <label htmlFor="password" className="mb-1 block text-[13px] font-medium text-ink">Password</label>
            <input id="password" type="password" autoComplete="current-password" className="field" aria-invalid={!!f.formState.errors.password} {...f.register('password')} />
            {f.formState.errors.password && <p role="alert" className="mt-1 text-xs text-bad">{f.formState.errors.password.message}</p>}
          </div>
          {err && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad">{err}</p>}
          {loadErr && <p role="alert" className="rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">The server is not answering yet. The free host may be waking up. Try again in about 30 seconds.</p>}
          <button className="btn btn-primary w-full" disabled={f.formState.isSubmitting}>{f.formState.isSubmitting ? 'Signing in…' : 'Sign in'}</button>
        </form>

        {cfg?.demoAccounts && (
          <div className="card mt-4 p-4">
            <div className="mb-2 flex items-center gap-1.5 text-[13px] font-medium text-ink"><Icon name="science" className="!text-[18px] text-primary" />Demo accounts (synthetic data)</div>
            <ul className="space-y-1">
              {cfg.demoAccounts.map((a) => (
                <li key={a.email}>
                  <button type="button" className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-surface-3" onClick={() => { f.setValue('email', a.email); f.setValue('password', a.password); void submit(); }}>
                    <div className="text-[13px] font-medium text-ink">{a.name}</div>
                    <div className="text-xs text-muted">{a.note}</div>
                  </button>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-muted">Click one to sign in. Shared password: <span className="mono">LoanDemo!2026</span></p>
          </div>
        )}
      </div>
    </div>
  );
}
