import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { dateTime } from '../lib/format';
import { useToken } from '../lib/useToken';
import { Icon } from '../components/Icon';

interface Msg { id: string; channel: 'email' | 'sms'; template: string; payload: Record<string, unknown>; status: string; createdAt?: string; sentAt?: string }

export function OutboxPage() {
  const { token } = useToken();
  const q = useQuery({ queryKey: ['outbox'], enabled: !!token, refetchInterval: 5000, queryFn: () => api<{ items: Msg[] }>('/outbox', token) });
  return (
    <div className="scroll-y h-full p-4 md:p-8">
      <div className="mx-auto max-w-[820px]">
        <h1 className="text-xl font-semibold text-ink">Outbox</h1>
        <p className="mb-4 text-muted">The messages this demo would send by email or text, including one-time codes. Nothing leaves your machine.</p>
        {q.isLoading && <p className="text-muted">Loading…</p>}
        {q.isSuccess && q.data.items.length === 0 && <div className="card p-8 text-center text-muted">No messages yet.</div>}
        <ul className="space-y-2">
          {q.data?.items.map((m) => (
            <li key={m.id} className="card p-3">
              <div className="flex items-center gap-2"><Icon name={m.channel === 'sms' ? 'sms' : 'mail'} className="text-primary" /><span className="font-medium capitalize text-ink">{m.template.replace(/_/g, ' ')}</span><span className="ml-auto text-xs text-muted">{m.createdAt ? dateTime(m.createdAt) : ''}</span></div>
              <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 text-[13px]">
                {Object.entries(m.payload).map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k.replace(/([A-Z])/g, ' $1').toLowerCase()}</dt><dd className={`num text-ink ${k === 'code' ? 'mono font-medium tracking-widest' : ''}`}>{String(v)}</dd></div>)}
              </dl>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
