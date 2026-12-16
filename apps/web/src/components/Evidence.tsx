import { useState } from 'react';
import type { Evidence } from '@loan/contracts';
import { time } from '../lib/format';
import { Icon } from './Icon';

/** Source chips under an answer. They show where each figure came from. */
export function EvidenceChips({ items }: { items: Evidence[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!items.length) return null;
  const sel = items.find((i) => i.id === open);
  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-1.5">
        {items.map((i) => (
          <button key={i.id} className="chip hover:bg-line" aria-expanded={open === i.id} onClick={() => setOpen(open === i.id ? null : i.id)}>
            <Icon name="verified" className="!text-[14px] text-ok" filled />
            {i.source.system}
            <span className="mono text-[11px] text-muted">{i.source.recordId.length > 14 ? i.source.recordId.slice(0, 12) + '…' : i.source.recordId}</span>
          </button>
        ))}
      </div>
      {sel && (
        <div className="mt-2 rounded-lg border border-line bg-surface-2 p-3 text-[13px]">
          <div className="font-medium text-ink">{sel.label}</div>
          <div className="mt-0.5 text-body">{sel.value}</div>
          <div className="mt-1 text-xs text-muted">As of {time(sel.asOf)} from {sel.source.system}</div>
        </div>
      )}
    </div>
  );
}
