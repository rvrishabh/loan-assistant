import WebSocket from 'ws';

export interface SttHandlers {
  onPartial(text: string): void;
  onFinal(text: string): void;
  onSpeechStarted(): void;
  onError(message: string): void;
  onClose(): void;
}

/**
 * Deepgram streaming speech to text over one WebSocket per voice session. Audio is 16 kHz mono PCM16.
 * Partial results update the screen, and a final transcript starts a turn.
 */
export class DeepgramStt {
  private ws?: WebSocket;
  private segments: string[] = [];
  private keepAlive?: NodeJS.Timeout;
  private ready: Promise<void> = Promise.resolve();
  private queue: Buffer[] = [];
  private open = false;
  private closed = false;

  constructor(private readonly key: string, private readonly model: string, private readonly h: SttHandlers) {}

  start(sampleRate = 16000) {
    const q = new URLSearchParams({
      model: this.model, encoding: 'linear16', sample_rate: String(sampleRate), channels: '1', language: 'en',
      interim_results: 'true', endpointing: '300', utterance_end_ms: '1000', vad_events: 'true', smart_format: 'true', punctuate: 'true',
    });
    const ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${q}`, { headers: { Authorization: `Token ${this.key}` } });
    this.ws = ws;
    this.ready = new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
    ws.on('open', () => {
      this.open = true;
      for (const b of this.queue.splice(0)) ws.send(b);
      this.keepAlive = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'KeepAlive' })); }, 5000);
    });
    ws.on('message', (raw) => this.onMessage(raw.toString()));
    ws.on('error', (e) => { if (!this.closed) this.h.onError(`Speech recognition error: ${(e as Error).message}`); });
    ws.on('close', () => { clearInterval(this.keepAlive); this.open = false; if (!this.closed) this.h.onClose(); });
    this.ready.catch(() => undefined);
  }

  private flushFinal() {
    const text = this.segments.join(' ').replace(/\s+/g, ' ').trim();
    this.segments = [];
    if (text) this.h.onFinal(text);
  }

  private onMessage(raw: string) {
    let m: any;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'SpeechStarted') { this.h.onSpeechStarted(); return; }
    if (m.type === 'UtteranceEnd') { this.flushFinal(); return; }
    if (m.type !== 'Results') return;
    const text = String(m.channel?.alternatives?.[0]?.transcript ?? '').trim();
    if (!text) { if (m.speech_final) this.flushFinal(); return; }
    if (m.is_final) {
      this.segments.push(text);
      if (m.speech_final) this.flushFinal();
      else this.h.onPartial(this.segments.join(' '));
    } else {
      this.h.onPartial([...this.segments, text].join(' '));
    }
  }

  sendAudio(chunk: Buffer) {
    if (this.closed) return;
    if (this.open && this.ws?.readyState === WebSocket.OPEN) this.ws.send(chunk);
    else if (this.queue.length < 100) this.queue.push(chunk);
  }

  close() {
    this.closed = true;
    clearInterval(this.keepAlive);
    try {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'CloseStream' }));
      this.ws?.close();
    } catch { /* already closed */ }
  }
}
