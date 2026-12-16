import type { Trace } from '../core/telemetry';

/** Deepgram Aura-2 text to speech over REST, one request per sentence. Output is raw PCM16 at 24 kHz. */
export class DeepgramTts {
  constructor(private readonly key: string, private readonly model: string) {}

  /** Opens (or keeps open) the HTTPS connection, so the first sentence does not pay for the TLS handshake. */
  warm() {
    fetch('https://api.deepgram.com/v1/speak', { method: 'OPTIONS', headers: { Authorization: `Token ${this.key}` }, signal: AbortSignal.timeout(4000) })
      .then((r) => r.body?.cancel()).catch(() => undefined);
  }

  async *synthesize(text: string, signal: AbortSignal): AsyncGenerator<Buffer> {
    const url = `https://api.deepgram.com/v1/speak?model=${encodeURIComponent(this.model)}&encoding=linear16&sample_rate=24000&container=none`;
    const res = await fetch(url, {
      method: 'POST', signal,
      headers: { Authorization: `Token ${this.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok || !res.body) throw new Error(`TTS failed with HTTP ${res.status}`);
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.length) yield Buffer.from(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
}

/**
 * Speaks verified sentences in order. The next sentence is fetched while the current one plays out, because the
 * client buffers PCM. Aborting drops everything queued, which is what barge-in needs.
 */
export class SpeechQueue {
  private chain: Promise<void> = Promise.resolve();
  private ctl = new AbortController();
  private pending = 0;
  private firstAudioAt: number | null = null;

  constructor(private readonly tts: DeepgramTts, private readonly sendAudio: (b: Buffer) => void, private readonly trace: Trace, private readonly onError: (m: string) => void) {}

  get firstAudioMs() { return this.firstAudioAt; }

  push(sentence: string) {
    this.pending += 1;
    const signal = this.ctl.signal;
    this.chain = this.chain.then(async () => {
      if (signal.aborted) return;
      const t0 = performance.now();
      const wall = new Date().toISOString();
      let first = true;
      try {
        for await (const chunk of this.tts.synthesize(sentence, signal)) {
          if (signal.aborted) return;
          if (first) {
            first = false;
            this.trace.add('tts.first_byte', wall, performance.now() - t0);
            if (this.firstAudioAt === null) { this.firstAudioAt = this.trace.elapsed(); this.trace.mark('tts.first_audio'); }
          }
          this.sendAudio(chunk);
        }
      } catch (e) {
        if (!signal.aborted) this.onError(`Voice playback failed: ${(e as Error).message}`);
      } finally {
        this.pending -= 1;
      }
    });
  }

  /** Resolves when everything pushed so far has been sent. */
  drained() { return this.chain; }
  get busy() { return this.pending > 0; }
  abort() { this.ctl.abort(); this.ctl = new AbortController(); this.chain = Promise.resolve(); this.pending = 0; }
}
