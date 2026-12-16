import { LlmError, type LlmAdapter, type LlmEvent, type LlmRequest, type Message } from './types';
import { sseData } from './sse';

const ALLOWED = new Set(['type', 'format', 'description', 'nullable', 'enum', 'properties', 'required', 'items', 'minimum', 'maximum', 'minItems', 'maxItems', 'anyOf', 'title']);

/** Gemini accepts an OpenAPI subset of JSON Schema. Zod emits keys such as exclusiveMinimum and additionalProperties that it rejects with HTTP 400. */
export function geminiSchema(node: any): any {
  if (Array.isArray(node)) return node.map(geminiSchema);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'properties' && v && typeof v === 'object') out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, geminiSchema(pv)]));
    else if (k === 'exclusiveMinimum' && typeof v === 'number') out.minimum ??= v;
    else if (k === 'exclusiveMaximum' && typeof v === 'number') out.maximum ??= v;
    else if (k === 'const') out.enum = [v];
    else if (k === 'type' && Array.isArray(v)) { out.type = v.find((t) => t !== 'null') ?? 'string'; if (v.includes('null')) out.nullable = true; }
    else if (ALLOWED.has(k)) out[k] = geminiSchema(v);
  }
  return out;
}

/** Gemini REST streaming adapter with function calling. Not exercised without a key; see ARCHITECTURE.md. */
export class GeminiAdapter implements LlmAdapter {
  readonly name: string;
  constructor(private readonly key: string, private readonly model: string) { this.name = `gemini:${model}`; }

  private contents(messages: Message[]) {
    const out: { role: 'user' | 'model'; parts: any[] }[] = [];
    for (const m of messages) {
      if (m.role === 'user') out.push({ role: 'user', parts: [{ text: m.text }] });
      else if (m.role === 'assistant') {
        const parts: any[] = [];
        if (m.text) parts.push({ text: m.text });
        for (const c of m.toolCalls ?? []) {
          const meta = c.providerMeta as { thoughtSignature?: string } | undefined;
          parts.push({ functionCall: { name: c.name, args: c.args }, ...(meta?.thoughtSignature ? { thoughtSignature: meta.thoughtSignature } : {}) });
        }
        if (parts.length) out.push({ role: 'model', parts });
      } else {
        let response: unknown;
        try { response = JSON.parse(m.content); } catch { response = { text: m.content }; }
        const part = { functionResponse: { name: m.name, response: { result: response } } };
        const last = out[out.length - 1];
        if (last && last.role === 'user' && last.parts.every((p) => p.functionResponse)) last.parts.push(part);
        else out.push({ role: 'user', parts: [part] });
      }
    }
    return out;
  }

  async *stream(req: LlmRequest): AsyncGenerator<LlmEvent> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:streamGenerateContent?alt=sse`;
    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: this.contents(req.messages),
      tools: [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: geminiSchema(t.parameters) })) }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 700, ...(this.model.includes('2.5') ? { thinkingConfig: { thinkingBudget: 0 } } : /gemini-3/.test(this.model) ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {}) },
    };
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': this.key }, body: JSON.stringify(body), signal: req.signal });
    if (!res.ok || !res.body) {
      const t = await res.text().catch(() => '');
      throw new LlmError(`Gemini ${res.status}: ${t.slice(0, 200)}`, res.status, res.status === 429 || res.status >= 500);
    }
    let n = 0;
    for await (const data of sseData(res.body)) {
      let j: any;
      try { j = JSON.parse(data); } catch { continue; }
      for (const part of j.candidates?.[0]?.content?.parts ?? []) {
        if (typeof part.text === 'string' && part.text && !part.thought) yield { type: 'text_delta', text: part.text };
        if (part.functionCall) {
          n += 1;
          yield { type: 'tool_call', call: { id: `call_${Date.now()}_${n}`, name: part.functionCall.name, args: part.functionCall.args ?? {}, providerMeta: part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : undefined } };
        }
      }
      if (j.usageMetadata) yield { type: 'usage', inputTokens: j.usageMetadata.promptTokenCount, outputTokens: j.usageMetadata.candidatesTokenCount };
    }
    yield { type: 'done' };
  }
}
