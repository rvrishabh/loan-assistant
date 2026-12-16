import { useEffect, useState } from 'react';
import { chat, type ActionView } from '../lib/chat';
import { Icon } from './Icon';

const TITLES: Record<string, string> = {
  make_principal_payment: 'Extra principal payment',
  request_hardship_plan: 'Hardship plan request',
  change_due_date: 'Change payment due date',
};

function useCountdown(iso: string) {
  const [left, setLeft] = useState(() => Math.max(0, new Date(iso).getTime() - Date.now()));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, new Date(iso).getTime() - Date.now())), 1000);
    return () => clearInterval(t);
  }, [iso]);
  return left;
}

/** Shows one pending or finished action: confirm card, one-time code card, or result card. */
export function ActionCard({ view }: { view: ActionView }) {
  if (view.result) return <ResultCard view={view} />;
  return view.card.state === 'awaiting_stepup' && view.stepUp ? <StepUpCard view={view} /> : <ConfirmCard view={view} />;
}

function Shell({ tone, children, label }: { tone: 'primary' | 'ok' | 'bad' | 'warn'; children: React.ReactNode; label: string }) {
  const border = { primary: 'border-line', ok: 'border-ok/40', bad: 'border-bad/40', warn: 'border-warn/40' }[tone];
  return <section aria-label={label} className={`card border ${border} p-4 shadow-[0_1px_2px_rgba(15,23,42,.04)]`}>{children}</section>;
}

function ConfirmCard({ view }: { view: ActionView }) {
  const c = view.card;
  const left = useCountdown(c.expiresAt);
  const expired = left <= 0;
  const mins = Math.floor(left / 60000), secs = Math.floor((left % 60000) / 1000);
  return (
    <Shell tone="primary" label="Confirm this request">
      <div className="flex items-start gap-2">
        <Icon name="fact_check" className="mt-0.5 text-primary" />
        <div className="flex-1">
          <div className="font-semibold text-ink">{TITLES[c.actionType] ?? 'Review this request'}</div>
          <div className="text-xs text-muted">Nothing happens until you press Confirm.</div>
        </div>
        <span className={`chip ${expired ? '!border-bad/40 !text-bad' : ''}`}>
          <Icon name="timer" className="!text-[14px]" />
          <span className="num">{expired ? 'Expired' : `${mins}:${String(secs).padStart(2, '0')}`}</span>
        </span>
      </div>
      <dl className="mt-3 divide-y divide-line rounded-lg border border-line bg-surface-2 text-[13px]">
        {c.summary.map((r) => (
          <div key={r.label} className="flex justify-between gap-4 px-3 py-2">
            <dt className="text-muted">{r.label}</dt>
            <dd className="num text-right font-medium text-ink">{r.value}</dd>
          </div>
        ))}
      </dl>
      {c.riskTier === 'high' && <p className="mt-2 flex items-center gap-1 text-xs text-warn"><Icon name="shield" className="!text-[16px]" /> Large request. You may be asked to sign in again.</p>}
      {view.notice && <p role="alert" className="mt-2 text-[13px] text-bad">{view.notice}</p>}
      <div className="mt-3 flex gap-2">
        <button className="btn btn-primary flex-1" disabled={view.busy || expired} onClick={() => chat.confirm(c.actionId, c.confirmToken)}>
          {view.busy ? 'Working…' : 'Confirm'}
        </button>
        <button className="btn" disabled={view.busy} onClick={() => chat.cancel(c.actionId)}>Cancel</button>
      </div>
    </Shell>
  );
}

function StepUpCard({ view }: { view: ActionView }) {
  const [code, setCode] = useState('');
  const c = view.card;
  const su = view.stepUp!;
  return (
    <Shell tone="primary" label="Enter your one-time code">
      <div className="flex items-start gap-2">
        <Icon name="lock" className="mt-0.5 text-primary" />
        <div>
          <div className="font-semibold text-ink">Confirm it is you</div>
          <div className="text-xs text-muted">We sent a one-time code to your phone. It works once and expires in 5 minutes.</div>
        </div>
      </div>
      <p className="mt-2 rounded-lg bg-surface-3 px-3 py-2 text-[13px]">{c.readBack}</p>
      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (code.length >= 4) chat.verify(c.actionId, su.challengeId, code); }}>
        <input className="field mono num tracking-[0.3em]" inputMode="numeric" autoComplete="one-time-code" maxLength={8} placeholder="6-digit code" aria-label="One-time code"
          value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
        <button className="btn btn-primary" disabled={view.busy || code.length < 4}>{view.busy ? 'Checking…' : 'Verify'}</button>
      </form>
      {su.hint && <p className="mt-2 text-xs text-muted"><Icon name="science" className="!text-[14px] align-[-3px]" /> {su.hint}</p>}
      {view.notice && <p role="alert" className="mt-2 text-[13px] text-bad">{view.notice}</p>}
      <button className="mt-2 text-xs text-muted underline" disabled={view.busy} onClick={() => chat.cancel(c.actionId)}>Cancel this request</button>
    </Shell>
  );
}

function ResultCard({ view }: { view: ActionView }) {
  const r = view.result!;
  const ok = r.status === 'completed';
  const pending = ok && r.receipt?.lines.some((l) => /pending review/i.test(l.value));
  const tone = ok ? (pending ? 'warn' : 'ok') : r.status === 'declined' || r.status === 'expired' ? 'warn' : 'bad';
  const icon = ok ? (pending ? 'hourglass_top' : 'check_circle') : r.status === 'declined' ? 'do_not_disturb_on' : r.status === 'expired' ? 'timer_off' : 'error';
  const title = ok ? (pending ? 'Request sent' : 'Done') : r.status === 'declined' ? 'Cancelled' : r.status === 'expired' ? 'Expired' : r.status === 'stepup_failed' ? 'Verification failed' : r.status === 'rejected' ? 'Not allowed' : 'Could not complete';
  const color = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', primary: 'text-primary' }[tone];
  return (
    <Shell tone={tone} label={title}>
      <div className="flex items-center gap-2">
        <Icon name={icon} filled className={`${color} !text-[24px]`} />
        <div className="font-semibold text-ink">{title}</div>
        {r.receipt && <span className="chip mono ml-auto">{r.receipt.confirmationNumber}</span>}
      </div>
      {r.reason && <p className="mt-2 text-[13px]">{r.reason}</p>}
      {r.receipt && (
        <dl className="mt-3 divide-y divide-line rounded-lg border border-line text-[13px]">
          {r.receipt.lines.map((l) => (
            <div key={l.label} className="flex justify-between gap-4 px-3 py-2"><dt className="text-muted">{l.label}</dt><dd className="num text-right font-medium text-ink">{l.value}</dd></div>
          ))}
        </dl>
      )}
      {r.steps && r.steps.length > 0 && !ok && (
        <ul className="mt-3 space-y-1 text-xs text-muted">
          {r.steps.map((s, i) => <li key={i}>{s.system}: {s.operation.replace(/_/g, ' ')} <span className="font-medium">{s.status}</span></li>)}
        </ul>
      )}
    </Shell>
  );
}
