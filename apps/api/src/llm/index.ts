import type { Config } from '../core/config';
import { FallbackLlm } from './fallback';
import { GeminiAdapter } from './gemini';
import { OpenAiCompatAdapter } from './openaiCompat';
import { ReplayAdapter } from './replay';
import type { LlmAdapter } from './types';

export function buildLlm(cfg: Config): FallbackLlm {
  const make = (p: string | undefined): LlmAdapter | undefined => {
    if (p === 'gemini' && cfg.geminiKey) return new GeminiAdapter(cfg.geminiKey, cfg.geminiModel);
    if (p === 'groq' && cfg.groqKey) return new OpenAiCompatAdapter(cfg.groqKey, cfg.groqModel);
    if (p === 'replay') return new ReplayAdapter(Number(process.env.REPLAY_LATENCY_MS ?? 0));
    return undefined;
  };
  const primary = make(cfg.llmProvider) ?? new ReplayAdapter();
  const fb = cfg.llmFallback && cfg.llmFallback !== cfg.llmProvider ? make(cfg.llmFallback) : undefined;
  return new FallbackLlm(primary, fb);
}
export * from './types';
