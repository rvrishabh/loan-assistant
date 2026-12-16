import { chat, useChat } from '../lib/chat';
import { Icon } from './Icon';

const LABEL = { idle: 'Tap the mic to start', listening: 'Listening…', speech_started: 'Listening…', speaking: 'Speaking. Talk to interrupt.' } as const;

/** Full-screen voice mode. The transcript streams in, the answer is spoken, and talking over it stops it. */
export function VoiceOverlay() {
  const s = useChat();
  const v = s.voice;
  if (!v.on) return null;
  const last = [...s.messages].reverse().find((m) => m.kind === 'assistant');
  const lastUser = [...s.messages].reverse().find((m) => m.kind === 'user');
  const heard = v.partial || (lastUser?.channel === 'voice' ? lastUser.text : '');
  return (
    <div role="dialog" aria-modal="true" aria-label="Voice mode" className="fixed inset-0 z-50 flex flex-col bg-surface">
      <header className="flex items-center justify-between px-5 py-4">
        <span className="chip"><Icon name={v.mode === 'server' ? 'graphic_eq' : 'language'} className="!text-[14px]" />{v.mode === 'server' ? 'Streaming speech' : 'Browser speech'}</span>
        <button className="btn !h-9" onClick={() => chat.stopVoice()}><Icon name="keyboard" /> Back to typing</button>
      </header>
      <div className="mx-auto flex w-full max-w-[640px] flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
        <button
          aria-label={v.state === 'speaking' ? 'Interrupt' : 'Listening'}
          onClick={() => v.state === 'speaking' && chat.interrupt()}
          className={`flex h-28 w-28 items-center justify-center rounded-full bg-primary text-white ${v.state === 'listening' || v.state === 'speech_started' ? 'pulse' : ''}`}>
          <Icon name={v.state === 'speaking' ? 'volume_up' : 'mic'} className="!text-[44px]" filled />
        </button>
        <div className="text-[15px] font-medium text-ink" aria-live="polite">{s.busy && v.state !== 'speaking' ? 'Thinking…' : LABEL[v.state]}</div>
        {heard && <p className="text-lg text-ink"><span className="text-muted">You: </span>{heard}</p>}
        {last?.sentences?.length ? (
          <p className="text-[15px]" aria-live="polite">{last.sentences.map((x) => x.text).join(' ')}</p>
        ) : null}
        {v.error && <p role="alert" className="text-[13px] text-bad">{v.error}</p>}
      </div>
      <footer className="px-6 pb-6 text-center text-xs text-muted">Spoken answers pass the same figure check as typed ones.</footer>
    </div>
  );
}
