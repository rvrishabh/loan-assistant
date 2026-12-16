import { useInfiniteQuery } from '@tanstack/react-query';
import type { AuditRow } from '@loan/contracts';
import { api } from '../lib/api';
import { dateTime } from '../lib/format';
import { useToken } from '../lib/useToken';
import { Icon } from '../components/Icon';

const ICON: Record<string, string> = { prepared: 'edit_note', confirmed: 'touch_app', completed: 'check_circle', failed: 'error', rejected: 'block', declined: 'do_not_disturb_on', expired: 'timer_off', stepup_verified: 'lock_open', stepup_failed: 'lock', step_ok: 'done', step_failed: 'close', step_compensated: 'undo' };
const WHO = { customer: 'You', assistant: 'Assistant', system: 'System' } as const;
const label = (e: string) => e.replace(/^action\./, '').replace(/_/g, ' ');

export function AuditPage() {
  const { token } = useToken();
  const q = useInfiniteQuery({
    queryKey: ['audit'], enabled: !!token, initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api<{ items: AuditRow[]; nextBefore: string | null }>(`/audit?limit=20${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`, token),
    getNextPageParam: (p) => p.nextBefore ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="scroll-y h-full p-4 md:p-8">
      <div className="mx-auto max-w-[820px]">
        <h1 className="text-xl font-semibold text-ink">Activity</h1>
        <p className="mb-4 text-muted">Everything the assistant prepared or did on your account. Entries cannot be edited.</p>
        {q.isLoading && <p className="text-muted">Loading…</p>}
        {q.isError && <p role="alert" className="text-bad">Could not load activity. <button className="underline" onClick={() => q.refetch()}>Try again</button></p>}
        {q.isSuccess && rows.length === 0 && <div className="card p-8 text-center text-muted">Nothing yet. Ask the assistant to make a payment or change something, and it will appear here.</div>}
        <ol className="space-y-2">
          {rows.map((r) => {
            const k = r.event.replace(/^action\./, '');
            const bad = /fail|reject|expired/.test(k);
            return (
              <li key={r.id} className="card flex gap-3 p-3">
                <Icon name={ICON[k] ?? 'history'} className={bad ? 'text-bad' : k === 'completed' ? 'text-ok' : 'text-primary'} filled />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2"><span className="font-medium capitalize text-ink">{label(r.event)}</span><span className="text-xs text-muted">{WHO[r.actor]} · {dateTime(r.at)}</span></div>
                  <Detail d={r.detail} />
                </div>
                <span className="mono hidden self-start text-[11px] text-muted sm:block">{r.entityId.slice(0, 8)}</span>
              </li>
            );
          })}
        </ol>
        {q.hasNextPage && <button className="btn mx-auto mt-4 block" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Load more'}</button>}
      </div>
    </div>
  );
}

function Detail({ d }: { d: Record<string, unknown> }) {
  const parts = Object.entries(d).filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean').slice(0, 4);
  if (!parts.length) return null;
  return <div className="mt-0.5 text-[13px] text-body">{parts.map(([k, v]) => <span key={k} className="mr-3">{k.replace(/([A-Z])/g, ' $1').toLowerCase()}: <span className="text-ink">{String(v)}</span></span>)}</div>;
}
