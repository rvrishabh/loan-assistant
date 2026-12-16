import { LlmError, type LlmAdapter, type LlmEvent, type LlmRequest, type Message } from './types';
import { sseData } from './sse';

/** OpenAI-compatible chat completions streaming (used for Groq). Not exercised without a key. */
export class OpenAiCompatAdapter implements LlmAdapter {
  readonly name: string;
  constructor(private readonly key: string, private readonly model: string, private readonly baseUrl = 'https://api.groq.com/openai/v1', label = 'groq') {
    this.name = `${label}:${model}`;
  }

  private messages(system: string, messages: Message[]) {
    const out: any[] = [{ role: 'system', content: system }];
    for (const m of messages) {
      if (m.role === 'user') out.push({ role: 'user', content: m.text });
      else if (m.role === 'assistant') {
        out.push({
          role: 'assistant', content: m.text ?? null,
          ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}),
        });
      } else out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    }
    return out;
  }

  async *stream(req: LlmRequest): AsyncGenerator<LlmEvent> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
      body: JSON.stringify({
        model: this.model, stream: true, temperature: 0.2, max_tokens: 700,
        messages: this.messages(req.system, req.messages),
        tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
      }),
      signal: req.signal,
    });
    if (!res.ok || !res.body) {
      const t = await res.text().catch(() => '');
      throw new LlmError(`LLM ${res.status}: ${t.slice(0, 200)}`, res.status, res.status === 429 || res.status >= 500);
    }
    const calls = new Map<number, { id: string; name: string; args: string }>();
    for await (const data of sseData(res.body)) {
      if (data === '[DONE]') break;
      let j: any;
      try { j = JSON.parse(data); } catch { continue; }
      const d = j.choices?.[0]?.delta;
      if (d?.content) yield { type: 'text_delta', text: d.content };
      for (const tc of d?.tool_calls ?? []) {
        const cur = calls.get(tc.index ?? 0) ?? { id: tc.id ?? `call_${Date.now()}_${tc.index ?? 0}`, name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        calls.set(tc.index ?? 0, cur);
      }
      if (j.usage) yield { type: 'usage', inputTokens: j.usage.prompt_tokens, outputTokens: j.usage.completion_tokens };
    }
    for (const c of calls.values()) {
      let args: Record<string, unknown> = {};
      try { args = c.args ? JSON.parse(c.args) : {}; } catch { /* invalid JSON becomes empty args and fails validation as a typed error */ }
      yield { type: 'tool_call', call: { id: c.id, name: c.name, args } };
    }
    yield { type: 'done' };
  }
}
