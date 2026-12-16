import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRootRoute, createRoute, createRouter, Outlet, redirect, RouterProvider } from '@tanstack/react-router';
import { warmUp } from './lib/api';
import { getToken } from './lib/auth';
import { AuditPage } from './pages/AuditPage';
import { ChatPage } from './pages/ChatPage';
import { LatencyPage } from './pages/LatencyPage';
import { LoginPage } from './pages/LoginPage';
import { OutboxPage } from './pages/OutboxPage';
import { Shell } from './pages/Shell';

warmUp();

const root = createRootRoute({ component: Outlet });
const index = createRoute({ getParentRoute: () => root, path: '/', beforeLoad: () => { throw redirect({ to: '/chat' }); } });
const login = createRoute({ getParentRoute: () => root, path: '/login', component: LoginPage });
const app = createRoute({
  getParentRoute: () => root, id: 'app', component: Shell,
  beforeLoad: async () => { if (!(await getToken().catch(() => null))) throw redirect({ to: '/login' }); },
});
const routeTree = root.addChildren([
  index, login,
  app.addChildren([
    createRoute({ getParentRoute: () => app, path: '/chat', component: ChatPage }),
    createRoute({ getParentRoute: () => app, path: '/audit', component: AuditPage }),
    createRoute({ getParentRoute: () => app, path: '/latency', component: LatencyPage }),
    createRoute({ getParentRoute: () => app, path: '/outbox', component: OutboxPage }),
  ]),
]);
const router = createRouter({ routeTree, defaultPreload: 'intent' });
declare module '@tanstack/react-router' { interface Register { router: typeof router } }

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider></StrictMode>,
);
