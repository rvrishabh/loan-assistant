import { openDb, migrate, seed, SEED_TODAY, type Db } from '@loan/db';
import { startMocks, type MocksHandle } from '@loan/mocks';
import type { IsoDate } from '@loan/domain';
import { registry } from './actions/registry';
import { ActionStore } from './actions/pipeline/store';
import { PipelineRunner } from './actions/pipeline/runner';
import { AuditService } from './core/audit';
import { AuthService } from './core/auth';
import type { Config } from './core/config';
import { Integrations } from './core/integrations';
import { DailyCap, RateLimiter } from './core/rateLimit';
import { Telemetry, timedDb } from './core/telemetry';
import { buildLlm } from './llm';
import type { FallbackLlm } from './llm/fallback';
import { ToolRegistry } from './orchestrator/tools';
import { TurnRunner } from './orchestrator/turnRunner';
import { LoanScope } from './query/scope';
import { QueryEngine } from './query/engine';
import { DeepgramTts } from './voice/tts';

/** Everything the transports need, built once. Plain objects, no framework magic. */
export interface Services {
  cfg: Config;
  rawDb: Db;
  db: Db;
  telemetry: Telemetry;
  mocks: MocksHandle;
  integ: Integrations;
  scope: LoanScope;
  engine: QueryEngine;
  audit: AuditService;
  store: ActionStore;
  pipeline: PipelineRunner;
  tools: ToolRegistry;
  llm: FallbackLlm;
  turns: TurnRunner;
  auth: AuthService;
  tts?: DeepgramTts;
  today: () => IsoDate;
  limits: { ip: RateLimiter; customer: RateLimiter; rest: RateLimiter; daily: DailyCap };
  close(): Promise<void>;
}

export async function buildServices(cfg: Config, log: (m: string) => void = console.log): Promise<Services> {
  const rawDb = await openDb({ databaseUrl: cfg.databaseUrl, pgliteDir: cfg.pgliteDir });
  log(`database: ${rawDb.kind === 'pglite' ? `embedded Postgres (PGlite) at ${cfg.pgliteDir}` : 'Postgres via DATABASE_URL'}`);
  await migrate(rawDb, (m) => log(`[db] ${m}`));

  // The demo clock. Seed data is built around this date, so the app and the mocks both use it.
  const todayStr = (cfg.appToday ?? SEED_TODAY) as IsoDate;
  process.env.APP_TODAY = todayStr;

  const has = await rawDb.query<{ n: number }>('select count(*)::int as n from loan_core.customers');
  if (has[0].n === 0) {
    if (!cfg.autoSeed) throw new Error('Database is empty. Run `pnpm seed`, or leave AUTO_SEED on.');
    log('seeding demo customers');
    await seed(rawDb, {
      log: (m) => log(`[seed] ${m}`), today: todayStr,
      supabase: cfg.authMode === 'supabase' ? { url: cfg.supabaseUrl!, serviceRoleKey: cfg.supabaseServiceRoleKey! } : undefined,
    });
  }

  const telemetry = new Telemetry(rawDb, cfg.repoRoot);
  const db = timedDb(rawDb, telemetry);
  const mocks = await startMocks({ db, token: cfg.internalToken, delayMs: cfg.mockDelayMs, faultRate: cfg.mockFaultRate, exposeOtp: cfg.exposeOtp });
  log(`mock systems up: ${Object.entries(mocks.urls).map(([k, v]) => `${k}=${v}`).join(' ')}`);

  const today = () => todayStr;
  const integ = new Integrations(mocks);
  const scope = new LoanScope(integ, cfg.loanCacheMs);
  const engine = new QueryEngine(integ, scope, today);
  const audit = new AuditService(db);
  const store = new ActionStore(db);
  const pipeline = new PipelineRunner({ store, audit, integ, loans: scope, registry, today, exposeOtp: cfg.exposeOtp });
  const tools = new ToolRegistry(engine, pipeline);
  const llm = buildLlm(cfg);
  const turns = new TurnRunner(llm, tools);
  const auth = new AuthService(cfg, db);
  const tts = cfg.deepgramKey ? new DeepgramTts(cfg.deepgramKey, cfg.ttsModel) : undefined;
  await telemetry.purgeOld();

  return {
    cfg, rawDb, db, telemetry, mocks, integ, scope, engine, audit, store, pipeline, tools, llm, turns, auth, tts, today,
    limits: {
      ip: new RateLimiter(cfg.perIpTurnsPerMinute, 60_000),
      customer: new RateLimiter(cfg.perCustomerMessagesPerMinute, 60_000),
      rest: new RateLimiter(cfg.restPerMinute, 60_000),
      daily: new DailyCap(cfg.dailyTurnCap),
    },
    async close() {
      telemetry.stop();
      await telemetry.flush();
      await mocks.close();
      await rawDb.close();
    },
  };
}
