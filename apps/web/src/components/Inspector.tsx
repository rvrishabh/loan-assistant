import { useQuery } from '@tanstack/react-query';
import type { Span } from '@loan/contracts';
import { api } from '../lib/api';
import { ms } from '../lib/format';
import { useToken } from '../lib/useToken';
import { Icon } from './Icon';

const GROUP: [RegExp, string][] = [
  [/^llm|^orchestrator/, 'bg-primary'], [/^tool/, 'bg-ok'], [/^mock|^db/, 'bg-warn'], [/^verifier/, 'bg-[#7C3AED]'], [/^tts|^stt/, 'bg-[#0E7490]'], [/^pipeline/, 'bg-[#BE185D]'],
];
const colorOf = (n: string) => GROUP.find(([re]) => re.test(n))?.[1] ?? 'bg-muted';

/** Per-turn waterfall. It reads the same spans the benchmark reports, so what you see here is what is measured. */
export function Inspector({ turnId, onClose }: { turnId: string; onClose: () => void }) {
  const { token } = useToken();
  const q = useQuery({ queryKey: ['trace', turnId], enabled: !!token, queryFn: () => api<{ spans: Span[] }>(`/traces/${turnId}`, token) });
  const spans = (q.data?.spans ?? []).slice().sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const t0 = spans.length ? Math.min(...spans.map((s) => Date.parse(s.startedAt))) : 0;
  const total = spans.length ? Math.max(...spans.map((s) => Date.parse(s.startedAt) - t0 + s.durationMs)) : 1;
  return (
    <aside role="dialog" aria-label="Latency inspector" className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[460px] flex-col border-l border-line bg-surface shadow-2xl">
      <header className="flex items-center gap-2 border-b border-line px-4 py-3">
        <Icon name="speed" className="text-primary" />
        <div className="flex-1"><div className="font-semibold text-ink">Turn timeline</div><div className="mono text-[11px] text-muted">{turnId}</div></div>
        <button className="btn !h-8 !px-2" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
      </header>
      <div className="scroll-y flex-1 p-4">
        {q.isLoading && <p className="text-muted">Loading…</p>}
        {q.isError && <p className="text-bad">This trace is no longer available.</p>}
        <ul className="space-y-1.5">
          {spans.map((s) => {
            const left = ((Date.parse(s.startedAt) - t0) / total) * 100;
            const width = Math.max(0.8, (s.durationMs / total) * 100);
            return (
              <li key={s.spanId} className="text-xs">
                <div className="flex justify-between"><span className="mono text-ink">{s.name}</span><span className="num text-muted">{ms(s.durationMs)}</span></div>
                <div className="relative mt-0.5 h-2 rounded bg-surface-3">
                  <div className={`absolute h-2 rounded ${colorOf(s.name)}`} style={{ left: `${Math.min(left, 99)}%`, width: `${Math.min(width, 100 - left)}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
        {spans.length > 0 && <p className="mt-4 text-xs text-muted">Total <span className="num font-medium text-ink">{ms(total)}</span>. Bars are scaled to the whole turn.</p>}
      </div>
    </aside>
  );
}
