import { useSyncExternalStore } from 'react';
import type { ActionPrepared, ActionResult, ClientEvent, Evidence, ServerEvent, Timings } from '@loan/contracts';
import { api, WS_URL } from './api';
import { MicCapture, PcmPlayer } from './voice';

export interface Sentence { text: string; verified: boolean }
export interface ChatMsg {
  id: string;
  kind: 'user' | 'assistant' | 'action' | 'notice';
  text?: string;
  channel?: 'text' | 'voice';
  turnId?: string;
  sentences?: Sentence[];
  evidence?: Evidence[];
  done?: boolean;
  timings?: Timings;
  actionId?: string;
}
export interface ActionView { card: ActionPrepared; stepUp?: { challengeId: string; hint?: string }; result?: ActionResult; busy?: boolean; notice?: string }
export interface ToolLine { tool: string; state: 'running' | 'done' | 'failed'; label?: string }
export interface VoiceView { on: boolean; state: 'idle' | 'listening' | 'speech_started' | 'speaking'; partial: string; mode: 'server' | 'browser'; error?: string }

export interface ChatState {
  conn: 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';
  llm: string;
  voiceCaps: { stt: string; tts: string };
  messages: ChatMsg[];
  busy: boolean;
  tools: ToolLine[];
  actions: Record<string, ActionView>;
  voice: VoiceView;
  lastTurnId?: string;
  lastTimings?: Timings;
  authLost: boolean;
}

const initial = (): ChatState => ({
  conn: 'idle', llm: '', voiceCaps: { stt: 'browser', tts: 'browser' }, messages: [], busy: false, tools: [], actions: {},
  voice: { on: false, state: 'idle', partial: '', mode: 'browser' }, authLost: false,
});

let uid = 0;
const newId = () => `${Date.now().toString(36)}-${(uid++).toString(36)}`;

class ChatStore {
  private state: ChatState = initial();
  private listeners = new Set<() => void>();
  private ws?: WebSocket;
  private token: string | null = null;
  private retry = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private wantOpen = false;
  private turnActions: string[] = [];
  private mic = new MicCapture();
  private player = new PcmPlayer();
  private recog: any;
  private speakThisTurn = false;

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  getSnapshot = () => this.state;
  private set(patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) {
    this.state = { ...this.state, ...(typeof patch === 'function' ? patch(this.state) : patch) };
    this.listeners.forEach((l) => l());
  }

  /* ---------- connection ---------- */
  connect(token: string) {
    this.token = token;
    this.wantOpen = true;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      if (this.ws.readyState === WebSocket.OPEN) this.raw({ type: 'auth', token }); // refreshed token
      return;
    }
    this.open();
  }

  private open() {
    this.set({ conn: this.retry ? 'reconnecting' : 'connecting' });
    const ws = new WebSocket(WS_URL);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => this.raw({ type: 'auth', token: this.token! });
    ws.onmessage = (m) => {
      if (typeof m.data !== 'string') { this.player.enqueue(m.data as ArrayBuffer); this.set((s) => ({ voice: { ...s.voice, state: 'speaking' } })); return; }
      this.onEvent(JSON.parse(m.data) as ServerEvent);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.stopVoice(false);
      if (e.code === 4401 || e.code === 4403) { this.set({ conn: 'closed', authLost: true, busy: false }); return; }
      this.set({ conn: 'reconnecting', busy: false });
      if (!this.wantOpen) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++) + Math.random() * 300;
      this.retryTimer = setTimeout(() => this.open(), delay);
    };
    ws.onerror = () => ws.close();
  }

  disconnect() {
    this.wantOpen = false;
    clearTimeout(this.retryTimer);
    this.stopVoice(false);
    this.ws?.close();
    this.ws = undefined;
    this.retry = 0;
    this.state = initial();
    this.listeners.forEach((l) => l());
  }

  private raw(ev: ClientEvent) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(ev)); }

  /* ---------- server events ---------- */
  private lastAssistant(s: ChatState) { for (let i = s.messages.length - 1; i >= 0; i--) if (s.messages[i].kind === 'assistant') return i; return -1; }
  private patchAssistant(turnId: string, fn: (m: ChatMsg) => ChatMsg) {
    this.set((s) => ({ messages: s.messages.map((m) => (m.kind === 'assistant' && m.turnId === turnId ? fn(m) : m)) }));
  }

  private onEvent(e: ServerEvent) {
    switch (e.type) {
      case 'auth.ok':
        this.retry = 0;
        this.set({ conn: 'open', llm: e.llm, voiceCaps: e.voice, authLost: false });
        void this.restorePending();
        break;
      case 'turn.started':
        this.turnActions = [];
        this.set((s) => ({
          busy: true, tools: [],
          messages: [...s.messages, { id: `a-${e.turnId}`, kind: 'assistant', turnId: e.turnId, sentences: [], evidence: [], done: false }],
        }));
        break;
      case 'tool.status':
        this.set((s) => ({ tools: [...s.tools.filter((t) => t.tool !== e.tool || t.state !== 'running'), { tool: e.tool, state: e.state, label: e.label }].slice(-4) }));
        break;
      case 'evidence':
        this.patchAssistant(e.turnId, (m) => ({ ...m, evidence: [...(m.evidence ?? []), ...e.items] }));
        break;
      case 'text.delta':
        this.patchAssistant(e.turnId, (m) => ({ ...m, sentences: [...(m.sentences ?? []), { text: e.sentence, verified: e.verified }] }));
        if (this.speakThisTurn && this.state.voice.mode === 'browser' && e.verified) this.say(e.sentence);
        break;
      case 'action.prepared': {
        const { type: _t, turnId: _id, ...card } = e;
        this.set((s) => ({ actions: { ...s.actions, [card.actionId]: { ...s.actions[card.actionId], card: card as ActionPrepared, busy: false, notice: undefined, stepUp: card.needsStepUp ? s.actions[card.actionId]?.stepUp : undefined } } }));
        if (!this.turnActions.includes(card.actionId)) this.turnActions.push(card.actionId);
        this.ensureActionMessage(card.actionId, !!e.turnId);
        break;
      }
      case 'action.step_up':
        this.set((s) => s.actions[e.actionId] ? { actions: { ...s.actions, [e.actionId]: { ...s.actions[e.actionId], stepUp: { challengeId: e.challengeId, hint: e.hint } } } } : {});
        break;
      case 'action.result': {
        const { type: _t, turnId: _id, ...result } = e;
        this.set((s) => {
          const cur = s.actions[result.actionId];
          return cur ? { actions: { ...s.actions, [result.actionId]: { ...cur, result: result as ActionResult, busy: false } } } : {};
        });
        break;
      }
      case 'transcript.partial':
        this.set((s) => ({ voice: { ...s.voice, partial: e.text } }));
        break;
      case 'transcript.final':
        this.speakThisTurn = true;
        this.set((s) => ({ voice: { ...s.voice, partial: '' }, messages: [...s.messages, { id: newId(), kind: 'user', text: e.text, channel: 'voice' }] }));
        break;
      case 'voice.state':
        if (e.state === 'speech_started') this.player.stop();
        this.set((s) => ({ voice: { ...s.voice, on: e.state === 'stopped' ? false : s.voice.on, state: e.state === 'stopped' ? 'idle' : e.state === 'speech_started' ? 'speech_started' : e.state === 'listening' ? (this.player.playing ? 'speaking' : 'listening') : s.voice.state } }));
        break;
      case 'audio.end':
        this.set((s) => ({ voice: { ...s.voice, state: s.voice.on ? 'listening' : 'idle' } }));
        break;
      case 'turn.done':
        this.patchAssistant(e.turnId, (m) => ({ ...m, done: true, timings: e.timings }));
        for (const id of this.turnActions) this.ensureActionMessage(id, false);
        this.turnActions = [];
        this.set({ busy: false, lastTurnId: e.turnId, lastTimings: e.timings });
        if (!this.state.voice.on) this.speakThisTurn = false;
        break;
      case 'error': {
        const err = e.error;
        if (err.code === 'auth_invalid') { this.set({ authLost: true, busy: false }); break; }
        const open = Object.values(this.state.actions).find((a) => !a.result);
        if (err.code === 'stepup_failed' && open) {
          this.set((s) => ({ actions: { ...s.actions, [open.card.actionId]: { ...open, busy: false, notice: err.message } } }));
          break;
        }
        if (open && ['action_wrong_state', 'action_token_invalid'].includes(err.code)) {
          this.set((s) => ({ actions: { ...s.actions, [open.card.actionId]: { ...open, busy: false, notice: err.message } } }));
          void this.restorePending();
          break;
        }
        this.set((s) => ({
          busy: false,
          messages: [...s.messages.filter((m) => !(m.kind === 'assistant' && !m.done && !m.sentences?.length)), { id: newId(), kind: 'notice', text: err.message }],
        }));
        break;
      }
    }
  }

  private ensureActionMessage(actionId: string, defer: boolean) {
    if (defer) return; // placed after the assistant's text, at turn.done
    this.set((s) => (s.messages.some((m) => m.kind === 'action' && m.actionId === actionId) ? {} : { messages: [...s.messages, { id: `c-${actionId}`, kind: 'action', actionId }] }));
  }

  /** After a reload or reconnect, an open request comes back as a card with a fresh single-use token. */
  async restorePending() {
    if (!this.token) return;
    try {
      const r = await api<{ action: ActionPrepared | null }>('/actions/pending', this.token);
      if (!r.action) return;
      const a = r.action;
      this.set((s) => ({ actions: { ...s.actions, [a.actionId]: { ...s.actions[a.actionId], card: a, stepUp: a.needsStepUp && a.challengeId ? { challengeId: a.challengeId, hint: s.actions[a.actionId]?.stepUp?.hint } : undefined, busy: false } } }));
      this.ensureActionMessage(a.actionId, false);
    } catch { /* the card is a convenience, not a requirement */ }
  }

  /* ---------- client actions ---------- */
  send(text: string, channel: 'text' | 'voice' = 'text') {
    const t = text.trim();
    if (!t || this.state.busy || this.state.conn !== 'open') return false;
    this.speakThisTurn = channel === 'voice';
    this.set((s) => ({ messages: [...s.messages, { id: newId(), kind: 'user', text: t, channel }], busy: true }));
    this.raw({ type: 'chat.message', clientMessageId: newId(), text: t, channel });
    return true;
  }

  private markBusy(actionId: string, busy: boolean) {
    this.set((s) => s.actions[actionId] ? { actions: { ...s.actions, [actionId]: { ...s.actions[actionId], busy, notice: busy ? undefined : s.actions[actionId].notice } } } : {});
  }
  verify(actionId: string, challengeId: string, code: string) { this.markBusy(actionId, true); this.raw({ type: 'action.verify', actionId, challengeId, code }); }
  confirm(actionId: string, confirmToken: string) { this.markBusy(actionId, true); this.raw({ type: 'action.confirm', actionId, confirmToken }); }
  cancel(actionId: string) { this.markBusy(actionId, true); this.raw({ type: 'action.cancel', actionId }); }

  /* ---------- voice ---------- */
  async startVoice() {
    const server = this.state.voiceCaps.stt !== 'browser';
    this.set((s) => ({ voice: { ...s.voice, on: true, mode: server ? 'server' : 'browser', state: 'listening', partial: '', error: undefined } }));
    try {
      if (server) {
        const rate = await this.mic.start((pcm) => { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(pcm); });
        this.raw({ type: 'voice.start', sampleRate: rate });
      } else {
        this.startRecognition();
      }
    } catch (e) {
      this.set((s) => ({ voice: { ...s.voice, on: false, state: 'idle', error: (e as Error).name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in the browser address bar, or type your question.' : (e as Error).message } }));
    }
  }

  stopVoice(notify = true) {
    if (notify && this.state.voice.mode === 'server') this.raw({ type: 'voice.stop' });
    this.mic.stop();
    this.player.stop();
    try { this.recog?.stop(); } catch { /* not running */ }
    this.recog = undefined;
    window.speechSynthesis?.cancel();
    this.speakThisTurn = false;
    this.set((s) => ({ voice: { ...s.voice, on: false, state: 'idle', partial: '' } }));
  }

  /** Tap while the assistant is talking. */
  interrupt() {
    this.player.stop();
    window.speechSynthesis?.cancel();
    this.raw({ type: 'voice.interrupt' });
  }

  private startRecognition() {
    const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!SR) throw new Error('This browser has no speech recognition. Use Chrome or Edge, or type your question.');
    const r = new SR();
    r.lang = 'en-US'; r.interimResults = true; r.continuous = false;
    r.onspeechstart = () => { window.speechSynthesis?.cancel(); if (this.state.busy) this.raw({ type: 'voice.interrupt' }); this.set((s) => ({ voice: { ...s.voice, state: 'speech_started' } })); };
    r.onresult = (ev: any) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res.isFinal) { this.set((s) => ({ voice: { ...s.voice, partial: '' } })); this.send(res[0].transcript, 'voice'); } else interim += res[0].transcript;
      }
      if (interim) this.set((s) => ({ voice: { ...s.voice, partial: interim } }));
    };
    r.onend = () => { if (this.state.voice.on && this.recog === r) { try { r.start(); } catch { /* restart race */ } } };
    r.onerror = (ev: any) => { if (ev.error === 'not-allowed') this.stopVoice(false); };
    this.recog = r;
    r.start();
  }

  private say(text: string) {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const u = new SpeechSynthesisUtterance(text);
    u.onstart = () => this.set((s) => ({ voice: { ...s.voice, state: 'speaking' } }));
    u.onend = () => { if (!synth.speaking) this.set((s) => ({ voice: { ...s.voice, state: s.voice.on ? 'listening' : 'idle' } })); };
    synth.speak(u);
  }
}

export const chat = new ChatStore();
export const useChat = () => useSyncExternalStore(chat.subscribe, chat.getSnapshot);
