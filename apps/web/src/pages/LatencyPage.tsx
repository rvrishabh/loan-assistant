import { useMutation, useQuery } from '@tanstack/react-query';
import type { LatencyStat } from '@loan/contracts';
import { api, getConfig } from '../lib/api';
import { ms } from '../lib/format';
import { useChat } from '../lib/chat';
import { useToken } from '../lib/useToken';
import { Icon } from '../components/Icon';
import { useEffect, useState } from 'react';

interface Latency {
  stats: LatencyStat[]; breakers: Record<string, { open: boolean; recentFailures: number }>; faults: Record<string, { delayMs: number; faultRate: number }>; llm: string;
  benchmark: null | { generatedAt?: string; env?: Record<string, unknown>; scenarios?: { name: string; n: number; firstToken: Record<string, number>; total: Record<string, number> }[] };
}
const KEY = ['orchestrator.total', 'llm.first_token', 'verifier.sentence', 'tts.first_byte', 'stt.final'];

export function LatencyPage() {
  const { token } = useToken();
  const s = useChat();
  const [demo, setDemo] = useState(false);
  useEffect(() => { void getConfig().then((c) => setDemo(c.demoFaults)); }, []);
  const q = useQuery({ queryKey: ['latency'], enabled: !!token, refetchInterval: 4000, queryFn: () => api<Latency>('/metrics/latency', token) });
  const fault = useMutation({
    mutationFn: (b: { system: string; delayMs?: number; faultRate?: number; writeFaultRate?: number }) => api('/demo/faults', token, { method: 'POST', json: b }),
    onSuccess: () => void q.refetch(),
  });
  const stats = q.data?.stats ?? [];
  const main = KEY.map((k) => stats.find((x) => x.name === k)).filter(Boolean) as LatencyStat[];
  const rest = stats.filter((x) => !KEY.includes(x.name));
  const t = s.lastTimings;
  return (
    <div className="scroll-y h-full p-4 md:p-8">
      <div className="mx-auto max-w-[900px] space-y-5">
        <div><h1 className="text-xl font-semibold text-ink">Latency</h1><p className="text-muted">Live percentiles from this API process since it started. A turn is measured from message received to last sentence.</p></div>

        {t && (
          <div className="card grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
            <Stat k="Last turn" v={ms(t.totalMs)} /><Stat k="First word" v={ms(t.firstSentenceMs)} /><Stat k="Tools" v={ms(t.toolMs)} /><Stat k="Verifier" v={ms(t.verifierMs)} />
          </div>
        )}

        <Table title="Pipeline" rows={main} empty="Send a message to see numbers." />
        {rest.length > 0 && <Table title="Everything else" rows={rest} />}

        <div className="card p-4">
          <h2 className="mb-2 font-semibold text-ink">Circuit breakers and fault injection</h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {Object.entries(q.data?.breakers ?? {}).length === 0 && <li className="text-muted">All systems healthy. No calls have failed.</li>}
            {Object.entries(q.data?.breakers ?? {}).map(([k, b]) => <li key={k} className="flex items-center gap-2 text-[13px]"><span className={`h-2 w-2 rounded-full ${b.open ? 'bg-bad' : 'bg-ok'}`} />{k}: {b.open ? 'open (failing fast)' : 'closed'} <span className="text-muted">{b.recentFailures} recent failures</span></li>)}
          </ul>
          {demo ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <button className="btn" onClick={() => fault.mutate({ system: 'all', delayMs: 800 })}><Icon name="hourglass_top" className="!text-[18px]" />Slow all systems</button>
              <button className="btn" onClick={() => fault.mutate({ system: 'loan_core', writeFaultRate: 1 })}><Icon name="bolt" className="!text-[18px]" />Fail loan writes</button>
              <button className="btn" onClick={() => fault.mutate({ system: 'all', delayMs: 0, faultRate: 0, writeFaultRate: 0 })}>Reset</button>
            </div>
          ) : <p className="mt-2 text-xs text-muted">Fault buttons are hidden. Start the API with DEMO_FAULTS=on to show them.</p>}
        </div>

        {q.data?.benchmark?.scenarios && (
          <div className="card p-4">
            <h2 className="mb-1 font-semibold text-ink">Last benchmark</h2>
            <p className="mb-2 text-xs text-muted">From <span className="mono">pnpm bench</span>{q.data.benchmark.generatedAt ? `, ${new Date(q.data.benchmark.generatedAt).toLocaleString()}` : ''}. Text turns over WebSocket.</p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]"><thead className="text-xs text-muted"><tr><th className="py-1">Scenario</th><th>n</th><th>First token p50 / p95</th><th>Total p50 / p95 / p99</th></tr></thead>
                <tbody>{q.data.benchmark.scenarios.map((b) => <tr key={b.name} className="border-t border-line"><td className="py-1.5 text-ink">{b.name}</td><td className="num">{b.n}</td><td className="num">{ms(b.firstToken.p50)} / {ms(b.firstToken.p95)}</td><td className="num">{ms(b.total.p50)} / {ms(b.total.p95)} / {ms(b.total.p99)}</td></tr>)}</tbody></table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const Stat = ({ k, v }: { k: string; v: string }) => <div><div className="text-xs text-muted">{k}</div><div className="num text-lg font-semibold text-ink">{v}</div></div>;

function Table({ title, rows, empty }: { title: string; rows: LatencyStat[]; empty?: string }) {
  return (
    <div className="card overflow-x-auto p-4">
      <h2 className="mb-2 font-semibold text-ink">{title}</h2>
      {rows.length === 0 ? <p className="text-muted">{empty}</p> : (
        <table className="w-full text-left text-[13px]"><thead className="text-xs text-muted"><tr><th className="py-1">Span</th><th className="text-right">n</th><th className="text-right">p50</th><th className="text-right">p95</th><th className="text-right">p99</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.name} className="border-t border-line"><td className="mono py-1.5 text-ink">{r.name}</td><td className="num text-right">{r.count}</td><td className="num text-right">{ms(r.p50)}</td><td className="num text-right">{ms(r.p95)}</td><td className="num text-right">{ms(r.p99)}</td></tr>)}</tbody></table>
      )}
    </div>
  );
}
