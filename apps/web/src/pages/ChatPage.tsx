import { useEffect, useRef, useState } from 'react';
import { chat, useChat, type ChatMsg } from '../lib/chat';
import { ms } from '../lib/format';
import { ActionCard } from '../components/ActionCards';
import { EvidenceChips } from '../components/Evidence';
import { Icon } from '../components/Icon';
import { Inspector } from '../components/Inspector';
import { LoanPanel } from '../components/LoanPanel';
import { VoiceOverlay } from '../components/VoiceOverlay';

const SUGGESTIONS = [
  'What is my balance and next due date?',
  'Why did my payment go up?',
  'What would I owe to pay off my home loan on Jan 31?',
  'Pay an extra $500 toward the principal on my home loan',
  'Move my due date to the 15th',
];

export function ChatPage() {
  const s = useChat();
  const [text, setText] = useState('');
  const [inspect, setInspect] = useState<string | null>(null);
  const [panel, setPanel] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const empty = s.messages.length === 0;

  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [s.messages, s.tools, s.actions]);

  const submit = () => { if (chat.send(text)) setText(''); };
  const offline = s.conn !== 'open';

  return (
    <div className="flex h-full min-w-0">
      <section className="flex min-w-0 flex-1 flex-col" aria-label="Conversation">
        <div className="border-b border-line bg-surface md:hidden">
          <button className="flex w-full items-center justify-between px-4 py-2.5 text-[13px] font-medium text-ink" aria-expanded={panel} onClick={() => setPanel(!panel)}>
            <span className="flex items-center gap-2"><Icon name="account_balance" className="text-primary" /> My loans</span>
            <Icon name={panel ? 'expand_less' : 'expand_more'} />
          </button>
          {panel && <LoanPanel compact />}
        </div>

        {s.conn !== 'open' && (
          <div role="status" className="flex items-center gap-2 bg-warn-soft px-4 py-2 text-[13px] text-warn">
            <Icon name="sync" className="!text-[18px]" />
            {s.conn === 'closed' ? 'Disconnected.' : 'Connecting…'} Nothing is lost. Your open request will come back.
          </div>
        )}

        <div className="scroll-y flex-1 px-4 py-6">
          <div className="mx-auto flex w-full max-w-[740px] flex-col gap-5">
            {empty && (
              <div className="py-8 text-center">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-primary text-white"><Icon name="support_agent" className="!text-[26px]" /></div>
                <h1 className="text-xl font-semibold text-ink">How can I help with your loan?</h1>
                <p className="mx-auto mt-1 max-w-[460px] text-muted">Ask about balances, payments, escrow or payoff. I can also set up an extra payment, a due date change or a hardship request. You confirm everything before it happens.</p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {SUGGESTIONS.map((q) => <button key={q} className="chip !h-auto !px-3 !py-1.5 text-[13px] hover:bg-line disabled:opacity-50" disabled={offline} onClick={() => chat.send(q)}>{q}</button>)}
                </div>
              </div>
            )}
            {s.messages.map((m) => <Message key={m.id} m={m} onInspect={setInspect} />)}
            {s.busy && (
              <div className="flex items-center gap-2 text-[13px] text-muted" role="status" aria-live="polite">
                <Icon name="progress_activity" className="animate-spin !text-[18px]" />
                {s.tools.filter((t) => t.state === 'running').map((t) => t.label ?? t.tool).join(', ') || 'Thinking…'}
              </div>
            )}
            <div ref={end} />
          </div>
        </div>

        <form className="border-t border-line bg-surface px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="mx-auto flex max-w-[740px] items-center gap-2">
            <input className="field !h-11" placeholder={offline ? 'Connecting…' : 'Ask about your loan'} aria-label="Message" value={text} maxLength={1000}
              onChange={(e) => setText(e.target.value)} disabled={offline} />
            <button type="button" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-primary hover:bg-surface-3" aria-label="Start voice mode" disabled={offline} onClick={() => void chat.startVoice()}>
              <Icon name="mic" />
            </button>
            <button className="btn btn-primary !h-11" disabled={!text.trim() || s.busy || offline}><Icon name="send" className="!text-[18px]" />Send</button>
          </div>
          <p className="mx-auto mt-1.5 max-w-[740px] text-center text-[11px] text-muted">
            {s.llm ? `Model: ${s.llm}${s.llm.includes('replay') ? ' (scripted demo, not a language model)' : ''}. ` : ''}Answers use your loan record. This is a demo with synthetic data.
          </p>
        </form>
      </section>

      <aside className="hidden w-[340px] shrink-0 border-l border-line bg-surface md:block" aria-label="Loan details"><LoanPanel /></aside>
      <VoiceOverlay />
      {inspect && <Inspector turnId={inspect} onClose={() => setInspect(null)} />}
    </div>
  );
}

function Message({ m, onInspect }: { m: ChatMsg; onInspect: (id: string) => void }) {
  const s = useChat();
  if (m.kind === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-white">
          {m.channel === 'voice' && <Icon name="mic" className="mr-1 !text-[15px] align-[-3px] opacity-80" />}{m.text}
        </div>
      </div>
    );
  }
  if (m.kind === 'notice') return <div role="alert" className="mx-auto max-w-[85%] rounded-lg bg-bad-soft px-3 py-2 text-center text-[13px] text-bad">{m.text}</div>;
  if (m.kind === 'action') {
    const v = s.actions[m.actionId!];
    return v ? <div className="max-w-[560px]"><ActionCard view={v} /></div> : null;
  }
  const streaming = !m.done;
  if (!m.sentences?.length && !streaming) return null;
  return (
    <div className="flex gap-3">
      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary"><Icon name="support_agent" className="!text-[18px]" /></div>
      <div className="min-w-0 flex-1">
        <p className={`whitespace-pre-wrap text-[15px] leading-relaxed text-ink ${streaming && m.sentences?.length ? 'cursor' : ''}`}>
          {m.sentences?.map((x, i) => <span key={i} className={x.verified ? '' : 'text-muted italic'}>{i > 0 ? ' ' : ''}{x.text}</span>)}
        </p>
        {m.evidence && m.evidence.length > 0 && <EvidenceChips items={m.evidence} />}
        {m.done && m.timings && (
          <button className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-muted hover:text-primary" onClick={() => onInspect(m.turnId!)} aria-label="Open latency inspector">
            <Icon name="speed" className="!text-[14px]" /><span className="num">{ms(m.timings.totalMs)}</span>{m.timings.firstSentenceMs != null && <span className="num">· first words {ms(m.timings.firstSentenceMs)}</span>}
          </button>
        )}
      </div>
    </div>
  );
}
