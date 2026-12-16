import type { Evidence, ServerEvent, Timings } from '@loan/contracts';
import { TOOL_LABELS } from '@loan/contracts';
import { isAbort } from '../core/errors';
import type { Session } from '../core/session';
import type { Trace } from '../core/telemetry';
import { LlmError, type LlmAdapter, type Message, type ToolCall } from '../llm/types';
import { SYSTEM_PROMPT } from './prompt';
import type { ToolRegistry } from './tools';
import { evidenceTokens, extract, mergeTokens, SentenceSplitter, UNVERIFIED_REPLACEMENT, verifySentence } from './verifier';

const MAX_ITERATIONS = 5;

export interface TurnOptions {
  session: Session;
  text: string;
  turnId: string;
  clientMessageId?: string;
  trace: Trace;
  signal: AbortSignal;
  send(ev: ServerEvent): void;
  /** Called with each sentence that passed the verifier, so voice can start speaking it. */
  onSentence?(sentence: string): void;
  today: string;
}

/**
 * One orchestrator for text and voice. Loop: ask the model, run the tools it asks for, ask again, up to five times.
 * Every sentence the model writes is checked against this turn's evidence before it reaches the customer.
 */
export class TurnRunner {
  constructor(private readonly llm: LlmAdapter, private readonly tools: ToolRegistry) {}

  async run(o: TurnOptions): Promise<Timings> {
    const { session, trace, send, signal } = o;
    const evidence: Evidence[] = [];
    const said = mergeTokens(extract(o.text), ...session.history.filter((m) => m.role === 'user').map((m) => extract((m as { text: string }).text)));
    const messages: Message[] = [...session.history, { role: 'user', text: o.text }];
    const spoken: string[] = [];
    let firstTokenMs: number | null = null;
    let firstSentenceMs: number | null = null;
    let toolMs = 0;
    let verifierMs = 0;
    let interrupted = false;

    const emitSentence = (sentence: string) => {
      const t0 = performance.now();
      const verdict = verifySentence(sentence, evidenceTokens(evidence), said);
      const dt = performance.now() - t0;
      verifierMs += dt;
      trace.add('verifier.sentence', new Date().toISOString(), dt, { ok: verdict.ok, unmatched: verdict.unmatched.length });
      const out = verdict.ok ? sentence : UNVERIFIED_REPLACEMENT;
      if (firstSentenceMs === null) { firstSentenceMs = trace.elapsed(); trace.mark('first_sentence'); }
      spoken.push(out);
      send({ type: 'text.delta', turnId: o.turnId, sentence: out, verified: verdict.ok });
      if (verdict.ok) o.onSentence?.(out);
    };

    send({ type: 'turn.started', turnId: o.turnId, clientMessageId: o.clientMessageId });
    try {
      for (let iter = 1; iter <= MAX_ITERATIONS; iter++) {
        const splitter = new SentenceSplitter();
        const calls: ToolCall[] = [];
        let text = '';
        const llmStart = performance.now();
        const wall = new Date().toISOString();
        let gotFirst = false;
        // The last pass has no tools, so the model has to answer with what it has.
        const toolSpecs = iter === MAX_ITERATIONS ? [] : this.tools.specs();
        for await (const e of this.llm.stream({ system: SYSTEM_PROMPT(o.today, session.principal.fullName), messages, tools: toolSpecs, signal, hints: { lastLoanNumber: session.lastLoanNumber, today: o.today } })) {
          if (e.type === 'text_delta') {
            if (!gotFirst) {
              gotFirst = true;
              if (firstTokenMs === null) { firstTokenMs = trace.elapsed(); trace.mark('llm.first_token'); }
              trace.add('llm.first_token', wall, performance.now() - llmStart, { iteration: iter });
            }
            text += e.text;
            for (const s of splitter.push(e.text)) emitSentence(s);
          } else if (e.type === 'tool_call') calls.push(e.call);
        }
        const rest = splitter.flush();
        if (rest) emitSentence(rest);
        trace.add('llm.call', wall, performance.now() - llmStart, { iteration: iter, toolCalls: calls.length });

        if (calls.length === 0) {
          if (!text.trim() && spoken.length === 0) emitSentence('I could not put an answer together. Please try asking in a different way.');
          break;
        }

        messages.push({ role: 'assistant', text: text || undefined, toolCalls: calls });
        const outcomes = await Promise.all(calls.map(async (call) => {
          send({ type: 'tool.status', turnId: o.turnId, tool: call.name, state: 'running', label: TOOL_LABELS[call.name] });
          const t0 = performance.now();
          const out = await this.tools.execute(call.name, call.args, { customerId: session.customerId, session, trace, signal });
          toolMs += performance.now() - t0;
          send({ type: 'tool.status', turnId: o.turnId, tool: call.name, state: out.failed ? 'failed' : 'done', label: TOOL_LABELS[call.name] });
          return { call, out };
        }));
        for (const { call, out } of outcomes) {
          if (out.evidence.length) {
            evidence.push(...out.evidence);
            send({ type: 'evidence', turnId: o.turnId, items: out.evidence });
          }
          if (out.prepared) {
            send({ type: 'action.prepared', turnId: o.turnId, ...out.prepared.card });
            if (out.prepared.stepUp) send({ type: 'action.step_up', actionId: out.prepared.card.actionId, challengeId: out.prepared.stepUp.challengeId, hint: out.prepared.stepUp.hint });
          }
          messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: JSON.stringify(out.result) });
        }
        if (iter === MAX_ITERATIONS) emitSentence('That took more steps than I can do in one go. Please ask again with a more specific question.');
      }
    } catch (e) {
      if (isAbort(e) || signal.aborted) interrupted = true;
      else {
        const msg = e instanceof LlmError
          ? 'I am having trouble reaching my language service right now. Nothing was changed. Please try again in a moment.'
          : 'Something went wrong on my side. Nothing was changed. Please try again.';
        console.error('[turn]', e);
        send({ type: 'error', error: { code: 'upstream_unavailable', message: msg, retryable: true, requestId: trace.traceId } });
      }
    }

    if (!interrupted && spoken.length) {
      session.remember({ role: 'user', text: o.text });
      session.remember({ role: 'assistant', text: spoken.join(' ') });
    }
    const totalMs = trace.elapsed();
    trace.add('orchestrator.total', new Date().toISOString(), totalMs);
    const timings: Timings = {
      totalMs: Math.round(totalMs), firstTokenMs: firstTokenMs === null ? null : Math.round(firstTokenMs),
      firstSentenceMs: firstSentenceMs === null ? null : Math.round(firstSentenceMs), toolMs: Math.round(toolMs), verifierMs: Math.round(verifierMs * 10) / 10,
      llmProvider: (this.llm as { lastUsed?: string }).lastUsed || this.llm.name,
    };
    send({ type: 'turn.done', turnId: o.turnId, timings, interrupted: interrupted || undefined });
    return timings;
  }
}
