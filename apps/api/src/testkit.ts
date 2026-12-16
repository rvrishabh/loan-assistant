import type { ServerEvent } from '@loan/contracts';
import { loadConfig } from './core/config';
import type { Principal } from './core/auth';
import { Session } from './core/session';
import { TurnRunner } from './orchestrator/turnRunner';
import { buildServices, type Services } from './services';
import type { LlmAdapter } from './llm/types';

/** A full in-memory app for tests: embedded DB, six real mock HTTP servers, the real pipeline and tools. */
export async function makeApp(env: Record<string, string> = {}) {
  const cfg = loadConfig({
    ...process.env, PGLITE_DIR: 'memory://', DATABASE_URL: '', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', LLM_PROVIDER: 'replay',
    GEMINI_API_KEY: '', GROQ_API_KEY: '', DEEPGRAM_API_KEY: '', INTERNAL_TOKEN: 'test-internal-token', LOAN_CACHE_MS: '0', ...env,
  });
  const s = await buildServices(cfg, () => undefined);
  const as = async (email: string): Promise<Principal> => {
    const { accessToken } = await s.auth.localLogin(email, 'LoanDemo!2026');
    return s.auth.verify(accessToken);
  };
  return { s, as };
}

export async function ask(s: Services, principal: Principal, text: string, opts: { session?: Session; llm?: LlmAdapter } = {}) {
  const session = opts.session ?? new Session(principal, '127.0.0.1');
  const events: ServerEvent[] = [];
  const trace = s.telemetry.start(principal.customerId);
  const runner = opts.llm ? new TurnRunner(opts.llm, s.tools) : s.turns;
  await s.telemetry.run(trace, () => runner.run({
    session, text, turnId: trace.traceId, trace, signal: new AbortController().signal, send: (e) => events.push(e), today: s.today(),
  }));
  const spoken = events.filter((e): e is Extract<ServerEvent, { type: 'text.delta' }> => e.type === 'text.delta');
  return {
    session, events,
    text: spoken.map((e) => e.sentence).join(' '),
    replaced: spoken.some((e) => !e.verified),
    tools: events.filter((e) => e.type === 'tool.status' && e.state !== 'running').map((e) => (e as any).tool as string),
    prepared: events.find((e) => e.type === 'action.prepared') as any,
    stepUp: events.find((e) => e.type === 'action.step_up') as any,
  };
}

export async function balanceOf(s: Services, principal: Principal, loanNumber: string) {
  s.scope.invalidate(principal.customerId);
  const loans = await s.scope.list(principal.customerId);
  return loans.find((l) => l.loanNumber === loanNumber)!.principalBalanceCents;
}

/** Walks the whole guarded path: prepare, one-time code, confirm. */
export async function payExtra(s: Services, p: Principal, text: string) {
  const turn = await ask(s, p, text);
  if (!turn.prepared) return { turn };
  let card = turn.prepared;
  if (turn.stepUp) {
    const code = /Demo code: (\d+)/.exec(turn.stepUp.hint)![1];
    const v = await s.pipeline.verify(p.customerId, card.actionId, turn.stepUp.challengeId, code);
    if (v.kind !== 'verified') throw new Error('step-up failed');
    card = v.card;
  }
  const result = await s.pipeline.confirm(p.customerId, card.actionId, card.confirmToken, { issuedAt: p.issuedAt });
  return { turn, card, result };
}
