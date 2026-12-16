import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import { clientEvent, type ActionResult, type ServerEvent } from '@loan/contracts';
import { AppError } from '../core/errors';
import { Session } from '../core/session';
import type { Services } from '../services';
import { DeepgramStt } from '../voice/stt';
import { SpeechQueue } from '../voice/tts';

const AUTH_TIMEOUT_MS = 5000;

/**
 * One WebSocket carries chat, voice and actions. The first message must be `auth`. After that, the customer id
 * comes from the verified token, never from a message.
 */
export class Gateway {
  private wss?: WebSocketServer;
  constructor(private readonly s: Services) {}

  attach(server: Server) {
    this.wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1 << 20 });
    this.wss.on('connection', (ws, req) => {
      const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
      new Connection(this.s, ws, fwd || req.socket.remoteAddress || 'unknown');
    });
  }

  close() { this.wss?.close(); }
}

class Connection {
  private session?: Session;
  private token = '';
  private authTimer: NodeJS.Timeout;
  private stt?: DeepgramStt;
  private warmTimer?: NodeJS.Timeout;
  private noiseTimer?: NodeJS.Timeout;
  private speech?: SpeechQueue;
  private turnPromise: Promise<unknown> = Promise.resolve();
  private utteranceStartedAt: number | null = null;

  constructor(private readonly s: Services, private readonly ws: WebSocket, private readonly ip: string) {
    this.authTimer = setTimeout(() => { this.sendError(new AppError('auth_invalid', 'Please sign in again.')); ws.close(4401, 'auth timeout'); }, AUTH_TIMEOUT_MS);
    ws.on('message', (data, isBinary) => void this.onMessage(data, isBinary));
    ws.on('close', () => this.cleanup());
    ws.on('error', () => this.cleanup());
  }

  private send = (ev: ServerEvent) => { if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(ev)); };
  private sendAudio = (b: Buffer) => { if (this.ws.readyState === this.ws.OPEN) this.ws.send(b, { binary: true }); };
  private sendError(e: unknown, requestId?: string) {
    const err = e instanceof AppError ? e : new AppError('internal', 'Something went wrong. Nothing was changed.', true, 500);
    if (!(e instanceof AppError)) console.error('[ws]', e);
    this.send({ type: 'error', error: err.toBody(requestId) });
  }

  private cleanup() {
    clearTimeout(this.authTimer);
    this.session?.currentTurn?.abort.abort();
    this.speech?.abort();
    this.stt?.close(); clearInterval(this.warmTimer); clearTimeout(this.noiseTimer);
  }

  private async onMessage(data: RawData, isBinary: boolean) {
    try {
      if (isBinary) {
        if (this.session?.voiceActive) this.stt?.sendAudio(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        return;
      }
      let json: unknown;
      try { json = JSON.parse(data.toString()); } catch { throw new AppError('validation_failed', 'That message was not valid JSON.'); }
      const parsed = clientEvent.safeParse(json);
      if (!parsed.success) throw new AppError('validation_failed', 'That message was not understood.');
      const ev = parsed.data;

      if (ev.type === 'auth') return await this.onAuth(ev.token);
      if (!this.session) throw new AppError('auth_invalid', 'Please sign in first.');

      switch (ev.type) {
        case 'chat.message': return this.onChat(ev.clientMessageId, ev.text, ev.channel ?? 'text');
        case 'voice.start': return this.voiceStart(ev.sampleRate);
        case 'voice.stop': return this.voiceStop();
        case 'voice.interrupt': return this.interrupt();
        case 'action.verify': return await this.onVerify(ev.actionId, ev.challengeId, ev.code);
        case 'action.confirm': return await this.onConfirm(ev.actionId, ev.confirmToken);
        case 'action.cancel': return await this.onCancel(ev.actionId);
      }
    } catch (e) {
      this.sendError(e);
    }
  }

  /* ---------- auth ---------- */
  private async onAuth(token: string) {
    const principal = await this.s.auth.verify(token);
    if (this.session) {
      // A refreshed token must belong to the same user. The original sign-in time stays, so step-up freshness is not reset.
      if (principal.sub !== this.session.principal.sub) { this.ws.close(4403, 'identity changed'); throw new AppError('auth_invalid', 'Please sign in again.'); }
      this.token = token;
      return;
    }
    clearTimeout(this.authTimer);
    this.token = token;
    this.session = new Session(principal, this.ip);
    const cfg = this.s.cfg;
    this.send({
      type: 'auth.ok', customerId: principal.customerId, llm: this.s.llm.name,
      voice: { stt: cfg.deepgramKey ? `deepgram:${cfg.sttModel}` : 'browser', tts: cfg.deepgramKey ? `deepgram:${cfg.ttsModel}` : 'browser' },
    });
  }

  /* ---------- chat and turns ---------- */
  private onChat(clientMessageId: string, text: string, channel: 'text' | 'voice') {
    const session = this.session!;
    if (session.seenMessageIds.has(clientMessageId)) return; // a resend after reconnect
    const limits = this.s.limits;
    const wait = Math.max(limits.ip.take(this.ip), limits.customer.take(session.customerId));
    if (wait > 0) throw new AppError('rate_limited', 'You are sending messages too quickly. Please wait a moment.', true, 429, { retryAfterMs: wait });
    if (!limits.daily.take()) throw new AppError('rate_limited', 'The demo has reached its daily limit. Please try again tomorrow.', false, 429);
    if (session.currentTurn) throw new AppError('turn_in_progress', 'I am still answering your last message.', true, 409);
    session.seenMessageIds.add(clientMessageId);
    if (session.seenMessageIds.size > 200) session.seenMessageIds.delete(session.seenMessageIds.values().next().value!);
    this.startTurn(text.trim(), channel, clientMessageId);
  }

  private startTurn(text: string, channel: 'text' | 'voice', clientMessageId?: string, sttFinalMs?: number) {
    const session = this.session!;
    const trace = this.s.telemetry.start(session.customerId);
    const abort = new AbortController();
    session.currentTurn = { id: trace.traceId, abort, startedAt: Date.now() };
    const speak = channel === 'voice' && this.session!.voiceActive && this.s.tts;
    if (speak) this.speech = new SpeechQueue(this.s.tts!, this.sendAudio, trace, (m) => this.send({ type: 'error', error: { code: 'internal', message: m, retryable: true, requestId: trace.traceId } }));
    const speech = speak ? this.speech : undefined;
    if (sttFinalMs !== undefined) trace.add('stt.final', new Date().toISOString(), sttFinalMs);

    this.turnPromise = this.s.telemetry.run(trace, () => this.s.turns.run({
      session, text, turnId: trace.traceId, clientMessageId, trace, signal: abort.signal, send: this.send,
      onSentence: speech ? (sentence) => speech.push(sentence) : undefined, today: this.s.today(),
    })).then(async (t) => {
      if (speech) { await speech.drained(); if (!abort.signal.aborted) this.send({ type: 'audio.end', turnId: trace.traceId }); }
      return t;
    }).catch((e) => this.sendError(e)).finally(() => {
      this.s.telemetry.finish(trace);
      session.currentTurn = undefined;
      if (this.session?.voiceActive) this.send({ type: 'voice.state', state: 'listening' });
    });
  }

  private interrupt() {
    const t = this.session?.currentTurn;
    if (t) t.abort.abort();
    this.speech?.abort();
  }

  /* ---------- voice ---------- */
  private voiceStart(sampleRate?: number) {
    const session = this.session!;
    const key = this.s.cfg.deepgramKey;
    if (!key) throw new AppError('validation_failed', 'Server voice is not configured. The browser microphone fallback is in use.');
    this.stt?.close();
    session.voiceActive = true;
    this.stt = new DeepgramStt(key, this.s.cfg.sttModel, {
      onPartial: (text) => {
        clearTimeout(this.noiseTimer);
        this.utteranceStartedAt ??= performance.now();
        // Barge-in needs real words. A noise blip or a breath must not cancel the answer that is being prepared.
        const words = text.split(/\s+/).filter(Boolean).length;
        if ((session.currentTurn || this.speech?.busy) && words >= 3) this.interrupt();
        this.send({ type: 'transcript.partial', text });
      },
      onSpeechStarted: () => {
        this.utteranceStartedAt = performance.now();
        if (!session.currentTurn && !this.speech?.busy) this.send({ type: 'voice.state', state: 'speech_started' });
        // A click or a breath starts the voice detector but never produces words. Do not stay in "speaking" for it.
        clearTimeout(this.noiseTimer);
        this.noiseTimer = setTimeout(() => {
          this.utteranceStartedAt = null;
          if (!session.currentTurn && !this.speech?.busy) this.send({ type: 'voice.state', state: 'listening' });
        }, 2500);
      },
      onSpeechEnded: () => {
        clearTimeout(this.noiseTimer);
        this.utteranceStartedAt = null;
        if (!session.currentTurn && !this.speech?.busy) this.send({ type: 'voice.state', state: 'listening' });
      },
      onFinal: (text) => {
        clearTimeout(this.noiseTimer);
        const sttMs = this.utteranceStartedAt ? performance.now() - this.utteranceStartedAt : undefined;
        this.utteranceStartedAt = null;
        this.send({ type: 'transcript.final', text });
        void this.turnPromise.then(() => {
          try {
            if (session.currentTurn) return;
            const wait = Math.max(this.s.limits.ip.take(this.ip), this.s.limits.customer.take(session.customerId));
            if (wait > 0 || !this.s.limits.daily.take()) throw new AppError('rate_limited', 'You are speaking too quickly. Please wait a moment.', true, 429);
            this.startTurn(text, 'voice', undefined, sttMs);
          } catch (e) { this.sendError(e); }
        });
      },
      onError: (m) => this.send({ type: 'error', error: { code: 'upstream_unavailable', message: m, retryable: true, requestId: randomUUID() } }),
      onClose: () => { clearInterval(this.warmTimer); clearTimeout(this.noiseTimer); session.voiceActive = false; this.send({ type: 'voice.state', state: 'stopped' }); },
    });
    this.stt.start(sampleRate ?? 16000);
    // Keep the TTS connection warm while the microphone is open; the first spoken sentence is otherwise slow.
    clearInterval(this.warmTimer); clearTimeout(this.noiseTimer);
    this.s.tts?.warm();
    this.warmTimer = setInterval(() => this.s.tts?.warm(), 3000);
    this.send({ type: 'voice.state', state: 'listening' });
  }

  private voiceStop() {
    this.interrupt();
    this.stt?.close();
    this.stt = undefined;
    clearInterval(this.warmTimer); clearTimeout(this.noiseTimer);
    if (this.session) this.session.voiceActive = false;
    this.send({ type: 'voice.state', state: 'stopped' });
  }

  /* ---------- actions ---------- */
  private async onVerify(actionId: string, challengeId: string, code: string) {
    const session = this.session!;
    const out = await this.s.pipeline.verify(session.customerId, actionId, challengeId, code);
    if (out.kind === 'verified') this.send({ type: 'action.prepared', ...out.card });
    else if (out.kind === 'retry') this.send({ type: 'error', error: { code: 'stepup_failed', message: out.message, retryable: true, requestId: randomUUID() } });
    else this.finish(out.result);
  }

  private async onConfirm(actionId: string, confirmToken: string) {
    const session = this.session!;
    // The token is checked again here, so a session that expired mid-conversation cannot confirm a change.
    const principal = await this.s.auth.verify(this.token);
    if (principal.customerId !== session.customerId) throw new AppError('auth_invalid', 'Please sign in again.');
    const result = await this.s.pipeline.confirm(session.customerId, actionId, confirmToken, { issuedAt: session.principal.issuedAt });
    this.finish(result);
  }

  private async onCancel(actionId: string) {
    this.finish(await this.s.pipeline.cancel(this.session!.customerId, actionId));
  }

  private finish(result: ActionResult) {
    this.send({ type: 'action.result', ...result });
    // So a follow-up question such as "what is my balance now" has context.
    const line = result.status === 'completed'
      ? `The customer confirmed and the request completed. Confirmation ${result.receipt?.confirmationNumber}.`
      : `The request ended with status ${result.status}. ${result.reason ?? ''}`.trim();
    this.session?.remember({ role: 'assistant', text: line });
  }
}
