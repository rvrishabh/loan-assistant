import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

export interface Config {
  port: number;
  corsOrigins: string[];
  databaseUrl?: string;
  pgliteDir: string;
  supabaseUrl?: string;
  supabaseServiceRoleKey?: string;
  authMode: 'supabase' | 'local';
  localJwtSecret: string;
  llmProvider: 'gemini' | 'groq' | 'replay';
  llmFallback?: 'gemini' | 'groq' | 'replay';
  geminiKey?: string;
  geminiModel: string;
  groqKey?: string;
  groqModel: string;
  deepgramKey?: string;
  sttModel: string;
  ttsModel: string;
  internalToken: string;
  mockDelayMs: number;
  mockFaultRate: number;
  exposeOtp: boolean;
  dailyTurnCap: number;
  perIpTurnsPerMinute: number;
  perCustomerMessagesPerMinute: number;
  restPerMinute: number;
  appToday?: string;
  loanCacheMs: number;
  demoFaults: boolean;
  autoSeed: boolean;
  repoRoot: string;
}

const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const opt = (v: string | undefined) => (v && v.trim() !== '' ? v.trim() : undefined);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const geminiKey = opt(env.GEMINI_API_KEY);
  const groqKey = opt(env.GROQ_API_KEY);
  const supabaseUrl = opt(env.SUPABASE_URL);
  const serviceKey = opt(env.SUPABASE_SERVICE_ROLE_KEY);
  const pick = (v: string | undefined) => (v === 'gemini' || v === 'groq' || v === 'replay' ? v : undefined);
  const llmProvider = pick(env.LLM_PROVIDER) ?? (geminiKey ? 'gemini' : groqKey ? 'groq' : 'replay');
  const fallbackDefault = llmProvider === 'gemini' && groqKey ? 'groq' : llmProvider === 'groq' && geminiKey ? 'gemini' : undefined;
  return {
    port: num(env.PORT, 8787),
    corsOrigins: (env.CORS_ORIGIN ?? 'http://localhost:5173,http://127.0.0.1:5173').split(',').map((s) => s.trim()).filter(Boolean),
    databaseUrl: opt(env.DATABASE_URL),
    pgliteDir: env.PGLITE_DIR ? (env.PGLITE_DIR.startsWith('memory://') ? 'memory://' : resolve(env.PGLITE_DIR)) : resolve(process.cwd(), '../../.data/pglite'),
    supabaseUrl,
    supabaseServiceRoleKey: serviceKey,
    authMode: supabaseUrl && serviceKey ? 'supabase' : 'local',
    localJwtSecret: opt(env.LOCAL_JWT_SECRET) ?? 'local-dev-secret-change-me-local-dev-secret',
    llmProvider,
    llmFallback: pick(env.LLM_FALLBACK) ?? fallbackDefault,
    geminiKey,
    geminiModel: opt(env.GEMINI_MODEL) ?? 'gemini-3.5-flash-lite',
    groqKey,
    groqModel: opt(env.GROQ_MODEL) ?? 'openai/gpt-oss-120b',
    deepgramKey: opt(env.DEEPGRAM_API_KEY),
    sttModel: opt(env.DEEPGRAM_STT_MODEL) ?? 'nova-3',
    ttsModel: opt(env.DEEPGRAM_TTS_MODEL) ?? 'aura-2-thalia-en',
    internalToken: opt(env.INTERNAL_TOKEN) ?? randomBytes(24).toString('hex'),
    mockDelayMs: num(env.MOCK_DELAY_MS, 0),
    mockFaultRate: num(env.MOCK_FAULT_RATE, 0),
    exposeOtp: env.MOCK_EXPOSE_OTP !== '0',
    dailyTurnCap: num(env.DAILY_TURN_CAP, 2000),
    perIpTurnsPerMinute: num(env.PER_IP_TURNS_PER_MINUTE, 60),
    perCustomerMessagesPerMinute: num(env.CUSTOMER_MESSAGES_PER_MINUTE, 30),
    restPerMinute: num(env.REST_PER_MINUTE, 120),
    appToday: opt(env.APP_TODAY),
    loanCacheMs: num(env.LOAN_CACHE_MS, 15_000),
    demoFaults: env.DEMO_FAULTS === 'on',
    autoSeed: env.AUTO_SEED !== '0',
    repoRoot: resolve(process.cwd(), '../..'),
  };
}
