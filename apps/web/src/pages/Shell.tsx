import { useEffect } from 'react';
import { Link, Outlet, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { signOut } from '../lib/auth';
import { chat, useChat } from '../lib/chat';
import { useToken } from '../lib/useToken';
import { Icon } from '../components/Icon';

const NAV = [
  { to: '/chat', label: 'Assistant', icon: 'chat' },
  { to: '/audit', label: 'Activity', icon: 'receipt_long' },
  { to: '/latency', label: 'Latency', icon: 'speed' },
  { to: '/outbox', label: 'Outbox', icon: 'mark_email_unread' },
] as const;

export function Shell() {
  const { token } = useToken();
  const nav = useNavigate();
  const s = useChat();
  const me = useQuery({ queryKey: ['me'], enabled: !!token, queryFn: () => api<{ fullName: string; email: string }>('/me', token) });

  useEffect(() => { if (token) chat.connect(token); }, [token]);
  useEffect(() => { if (s.authLost) { chat.disconnect(); void signOut().then(() => nav({ to: '/login' })); } }, [s.authLost, nav]);

  const out = async () => { chat.disconnect(); await signOut(); void nav({ to: '/login' }); };
  const dot = s.conn === 'open' ? 'bg-ok' : s.conn === 'closed' ? 'bg-bad' : 'bg-warn';

  return (
    <div className="flex h-dvh flex-col md:flex-row">
      <nav aria-label="Main" className="hidden w-[220px] shrink-0 flex-col border-r border-line bg-surface p-3 md:flex">
        <div className="mb-4 flex items-center gap-2 px-2 pt-1">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-white"><Icon name="account_balance" className="!text-[20px]" /></div>
          <div className="font-semibold text-ink">Loan Assistant</div>
        </div>
        <ul className="flex flex-1 flex-col gap-0.5">
          {NAV.map((n) => (
            <li key={n.to}>
              <Link to={n.to} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-[14px] font-medium text-body hover:bg-surface-3" activeProps={{ className: 'bg-primary-soft !text-primary' }}>
                <Icon name={n.icon} />{n.label}
              </Link>
            </li>
          ))}
        </ul>
        <div className="border-t border-line pt-3">
          <div className="flex items-center gap-2 px-2 text-xs text-muted"><span className={`h-2 w-2 rounded-full ${dot}`} aria-hidden />{s.conn === 'open' ? 'Connected' : s.conn === 'closed' ? 'Offline' : 'Connecting…'}</div>
          <div className="mt-2 truncate px-2 text-[13px] font-medium text-ink">{me.data?.fullName ?? ' '}</div>
          <div className="truncate px-2 text-xs text-muted">{me.data?.email}</div>
          <button className="btn mt-2 !h-9 w-full" onClick={out}><Icon name="logout" className="!text-[18px]" />Sign out</button>
        </div>
      </nav>

      <main className="min-h-0 min-w-0 flex-1 overflow-hidden"><Outlet /></main>

      <nav aria-label="Main" className="flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
        {NAV.map((n) => (
          <Link key={n.to} to={n.to} className="flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-muted" activeProps={{ className: '!text-primary' }}>
            <Icon name={n.icon} />{n.label}
          </Link>
        ))}
        <button className="flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-muted" onClick={out}><Icon name="logout" />Sign out</button>
      </nav>
    </div>
  );
}
