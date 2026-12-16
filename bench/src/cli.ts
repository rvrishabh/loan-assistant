import { createServer } from 'node:http';
import { cpus, platform, release } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { loadConfig } from '../../apps/api/src/core/config';
import { buildServices, type Services } from '../../apps/api/src/services';
import { Gateway } from '../../apps/api/src/transport/gateway';

/**
 * Latency benchmark. Replays scripted text turns over the real WebSocket and reports p50, p95 and p99.
 *
 *   pnpm bench                      runs in-process: embedded DB, real mock HTTP servers, the configured LLM
 *   BENCH_API_URL=https://... pnpm bench   drives a deployed API instead (local-auth demo accounts only)
 *   BENCH_N=50 pnpm bench           iterations per scenario (default 30, after 3 warm-up turns)
 *
 * Text only. Voice latency needs audio fixtures and a Deepgram key, so it is read from the live Latency page.
 */

interface Scenario { name: string; email: string; text: string; /** a follow-up that cancels the prepared action so runs stay independent */ cleanup?: boolean }

const SCENARIOS: Scenario[] = [
  { name: 'balance_and_due_date', email: 'maya.rao@example.com', text: 'What is my balance on the home loan?' },
  { name: 'payoff_quote', email: 'maya.rao@example.com', text: 'What would I owe to pay off my home loan on Jan 31?' },
  { name: 'escrow_increase', email: 'elena.park@example.com', text: 'Why did my payment go up?' },
  { name: 'extra_payment_prepare', email: 'sam.okafor@example.com', text: 'Pay an extra $250 toward the principal from checking', cleanup: true },
];

const N = Number(process.env.BENCH_N ?? 30);
const WARM = 3;
const MOCK_DELAYS = (process.env.BENCH_MOCK_DELAYS ?? '0,80').split(',').map(Number);

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] * 10) / 10 : 0; };
const stats = (xs: number[]) => ({ p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), max: Math.round(Math.max(...xs, 0) * 10) / 10 });

class Client {
  private ws!: WebSocket;
  private q: any[] = [];
  private wake?: () => void;
  constructor(private url: string) {}
  async open(token: string) {
    this.ws = new WebSocket(this.url);
    this.ws.on('message', (d, bin) => { if (!bin) { this.q.push(JSON.parse(d.toString())); this.wake?.(); } });
    await new Promise<void>((res, rej) => { this.ws.once('open', () => res()); this.ws.once('error', rej); });
    this.ws.send(JSON.stringify({ type: 'auth', token }));
    await this.until((e) => e.type === 'auth.ok');
  }
  private async until(pred: (e: any) => boolean, ms = 30_000) {
    const t0 = Date.now();
    for (;;) {
      const i = this.q.findIndex(pred);
      if (i >= 0) return this.q.splice(i, 1)[0];
      if (Date.now() - t0 > ms) throw new Error('timed out waiting for an event');
      await new Promise<void>((r) => { this.wake = r; setTimeout(r, 100); });
    }
  }
  /** One turn. Returns client-side milliseconds to the first sentence and to turn.done, plus the server's own numbers. */
  async turn(text: string, id: string) {
    const t0 = performance.now();
    this.ws.send(JSON.stringify({ type: 'chat.message', clientMessageId: id, text }));
    let first: number | null = null;
    let prepared: any = null;
    for (;;) {
      const e = await this.until(() => true);
      if (e.type === 'text.delta' && first === null) first = performance.now() - t0;
      if (e.type === 'action.prepared') prepared = e;
      if (e.type === 'error') throw new Error(`${e.error.code}: ${e.error.message}`);
      if (e.type === 'turn.done') return { first: first ?? performance.now() - t0, total: performance.now() - t0, server: e.timings, prepared };
    }
  }
  cancel(actionId: string) { this.ws.send(JSON.stringify({ type: 'action.cancel', actionId })); return this.until((e) => e.type === 'action.result'); }
  close() { this.ws.close(); }
}

async function main() {
  const remote = process.env.BENCH_API_URL?.replace(/\/$/, '');
  let services: Services | undefined;
  let http: ReturnType<typeof createServer> | undefined;
  let base: string;
  let login: (email: string) => Promise<string>;

  if (remote) {
    base = remote;
    login = async (email) => (await (await fetch(`${remote}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'LoanDemo!2026' }) })).json() as any).accessToken;
  } else {
    const cfg = loadConfig({
      ...process.env, PGLITE_DIR: 'memory://', DATABASE_URL: '', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '',
      LOAN_CACHE_MS: process.env.LOAN_CACHE_MS ?? '0', // no cache: every turn reads the mock systems
      CUSTOMER_MESSAGES_PER_MINUTE: '1000000', PER_IP_TURNS_PER_MINUTE: '1000000', DAILY_TURN_CAP: '1000000',
    });
    services = await buildServices(cfg, () => undefined);
    http = createServer();
    new Gateway(services).attach(http);
    await new Promise<void>((r) => http!.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(http.address() as any).port}`;
    login = async (email) => (await services!.auth.localLogin(email, 'LoanDemo!2026')).accessToken;
  }
  const wsUrl = base.replace(/^http/, 'ws') + '/ws';
  const llm = services?.llm.name ?? 'remote';
  console.log(`bench: ${remote ? 'remote ' + remote : 'in-process'}, llm=${llm}, n=${N}, mock delays=${MOCK_DELAYS.join('/')} ms`);

  const rows: any[] = [];
  const csv = ['scenario,mock_delay_ms,n,first_p50,first_p95,first_p99,total_p50,total_p95,total_p99,server_total_p50,tool_p50'];
  for (const delay of remote ? [Number.NaN] : MOCK_DELAYS) {
    if (services) services.mocks.setFaults('all', { delayMs: delay, faultRate: 0 });
    for (const sc of SCENARIOS) {
      const c = new Client(wsUrl);
      await c.open(await login(sc.email));
      const first: number[] = [], total: number[] = [], srv: number[] = [], tool: number[] = [];
      for (let i = 0; i < N + WARM; i++) {
        const r = await c.turn(sc.text, `b-${sc.name}-${delay}-${i}`);
        if (sc.cleanup && r.prepared) await c.cancel(r.prepared.actionId);
        if (i < WARM) continue;
        first.push(r.first); total.push(r.total); srv.push(r.server.totalMs); tool.push(r.server.toolMs);
      }
      c.close();
      const label = Number.isNaN(delay) ? sc.name : `${sc.name} @ mocks +${delay}ms`;
      const row = { name: label, n: N, firstToken: stats(first), total: stats(total), serverTotal: stats(srv), tools: stats(tool) };
      rows.push(row);
      csv.push([sc.name, delay, N, row.firstToken.p50, row.firstToken.p95, row.firstToken.p99, row.total.p50, row.total.p95, row.total.p99, row.serverTotal.p50, row.tools.p50].join(','));
      console.log(`  ${label.padEnd(44)} first ${row.firstToken.p50}/${row.firstToken.p95} ms   total ${row.total.p50}/${row.total.p95}/${row.total.p99} ms`);
    }
  }

  const env = { node: process.version, os: `${platform()} ${release()}`, cpu: `${cpus()[0]?.model} x${cpus().length}`, llm, db: services?.rawDb.kind ?? 'remote', transport: 'WebSocket text turns', note: llm.includes('replay') ? 'Replay LLM: measures orchestrator, tools, mocks and verifier. It is not model latency.' : 'Live model latency included.' };
  const out = { generatedAt: new Date().toISOString(), env, iterations: N, scenarios: rows };
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(out, null, 2));
  writeFileSync(join(dir, 'latest.csv'), csv.join('\n') + '\n');
  const md = [
    '# Latency benchmark', '', `Generated ${out.generatedAt}`, '',
    `- Node ${env.node} on ${env.os}, ${env.cpu}`, `- LLM: ${env.llm}. ${env.note}`, `- Loan cache off, so every turn reads the mock systems`, `- ${N} timed turns per scenario after ${WARM} warm-up turns`, '',
    '| Scenario | First sentence p50 / p95 / p99 (ms) | Whole turn p50 / p95 / p99 (ms) | Tools p50 (ms) |', '|---|---|---|---|',
    ...rows.map((r) => `| ${r.name} | ${r.firstToken.p50} / ${r.firstToken.p95} / ${r.firstToken.p99} | ${r.total.p50} / ${r.total.p95} / ${r.total.p99} | ${r.tools.p50} |`), '',
    'Times are measured by the client from sending the message to the first sentence and to turn.done. Voice is not covered here because it needs audio fixtures and a Deepgram key; the Latency page shows live STT and TTS spans.', '',
  ].join('\n');
  writeFileSync(join(dir, 'latest.md'), md);
  console.log(`\nwrote ${join(dir, 'latest.json')} (and .md, .csv)`);

  http?.close();
  await services?.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
