import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { formatDate, formatRate, formatUsd } from '../lib/format';
import { chat } from '../lib/chat';
import { useToken } from '../lib/useToken';
import { Icon } from './Icon';

interface Loan {
  id: string; loanNumber: string; loanType: 'mortgage' | 'auto'; propertyAddress: string; status: 'current' | 'late' | 'paid_off';
  principalBalanceCents: number; interestRateBps: number; monthlyPrincipalInterestCents: number; nextDueDate: string; outstandingFeesCents: number;
  escrow: { balanceCents: number; monthlyEscrowCents: number; shortageCents: number } | null;
}

const STATUS = { current: ['Current', 'bg-ok-soft text-ok'], late: ['Past due', 'bg-bad-soft text-bad'], paid_off: ['Paid off', 'bg-surface-3 text-muted'] } as const;

export function LoanPanel({ compact = false }: { compact?: boolean }) {
  const { token } = useToken();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['loans'], enabled: !!token, queryFn: () => api<{ items: Loan[] }>('/loans', token), staleTime: 10_000 });
  const [sel, setSel] = useState(0);
  // A completed action changes balances, so re-read them.
  useEffect(() => {
    let seen = new Set<string>();
    const off = chat.subscribe(() => {
      for (const a of Object.values(chat.getSnapshot().actions)) {
        if (a.result?.status === 'completed' && !seen.has(a.card.actionId)) { seen.add(a.card.actionId); void qc.invalidateQueries({ queryKey: ['loans'] }); }
      }
    });
    return () => { off(); };
  }, [qc]);

  if (q.isLoading) return <div className="p-4 text-muted">Loading your loans…</div>;
  if (q.isError) return <div className="p-4 text-[13px] text-bad">Could not load your loans. <button className="underline" onClick={() => q.refetch()}>Try again</button></div>;
  const loans = q.data?.items ?? [];
  const loan = loans[Math.min(sel, loans.length - 1)];
  if (!loan) return <div className="p-4 text-muted">No loans on this account.</div>;
  const [label, tone] = STATUS[loan.status];
  const total = loan.monthlyPrincipalInterestCents + (loan.escrow?.monthlyEscrowCents ?? 0);

  return (
    <div className={compact ? 'p-3' : 'p-4'}>
      {loans.length > 1 && (
        <div role="tablist" aria-label="Your loans" className="mb-3 flex gap-1 rounded-lg bg-surface-3 p-1">
          {loans.map((l, i) => (
            <button key={l.id} role="tab" aria-selected={i === sel} onClick={() => setSel(i)}
              className={`flex-1 rounded-md px-2 py-1.5 text-[13px] font-medium ${i === sel ? 'bg-surface text-ink shadow-sm' : 'text-muted'}`}>
              {l.loanType === 'mortgage' ? 'Home' : 'Auto'}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center justify-between">
        <div className="mono text-[13px] font-medium text-ink">{loan.loanNumber}</div>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{label}</span>
      </div>
      <div className="mt-0.5 truncate text-xs text-muted">{loan.propertyAddress}</div>
      <div className="mt-3 text-xs text-muted">Principal balance</div>
      <div className="num text-[28px] font-semibold leading-tight text-ink">{formatUsd(loan.principalBalanceCents)}</div>
      <dl className="mt-3 divide-y divide-line text-[13px]">
        <Row k="Interest rate" v={formatRate(loan.interestRateBps)} />
        <Row k={loan.status === 'late' ? 'Overdue since' : 'Next due'} v={formatDate(loan.nextDueDate)} tone={loan.status === 'late' ? 'text-bad' : undefined} />
        <Row k="Monthly payment" v={formatUsd(total)} />
        {loan.escrow && <Row k="Escrow balance" v={formatUsd(loan.escrow.balanceCents)} />}
        {loan.escrow && loan.escrow.shortageCents > 0 && <Row k="Escrow shortage" v={formatUsd(loan.escrow.shortageCents)} tone="text-warn" />}
        {loan.outstandingFeesCents > 0 && <Row k="Fees due" v={formatUsd(loan.outstandingFeesCents)} tone="text-bad" />}
      </dl>
      {!compact && (
        <div className="mt-4 flex items-start gap-2 rounded-lg bg-primary-soft p-3 text-xs text-primary">
          <Icon name="verified_user" className="!text-[18px]" />
          <span>Figures here and in chat come from your loan record. Math is done by code, not by the AI.</span>
        </div>
      )}
    </div>
  );
}

const Row = ({ k, v, tone }: { k: string; v: string; tone?: string }) => (
  <div className="flex justify-between py-2"><dt className="text-muted">{k}</dt><dd className={`num font-medium ${tone ?? 'text-ink'}`}>{v}</dd></div>
);
