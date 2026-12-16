import type { Db } from '@loan/db';
import { registerCrm } from './crm';
import { registerDocuments } from './documents';
import { registerIdentity } from './identity';
import { registerLoanCore } from './loanCore';
import { registerNotifications } from './notifications';
import { registerPayments } from './payments';
import { createMock, type MockFaults } from './shared';

export const SYSTEMS = ['loan_core', 'payments', 'crm', 'notifications', 'identity', 'documents'] as const;
export type SystemName = (typeof SYSTEMS)[number];

export interface MocksHandle {
  urls: Record<SystemName, string>;
  token: string;
  setFaults(system: SystemName | 'all', f: Partial<MockFaults>): void;
  getFaults(): Record<SystemName, MockFaults>;
  close(): Promise<void>;
}

export interface StartMocksOptions {
  db: Db;
  token: string;
  delayMs?: number;
  faultRate?: number;
  exposeOtp?: boolean;
  host?: string;
}

/** Starts six small Fastify servers on ephemeral localhost ports. They are real HTTP servers. */
export async function startMocks(o: StartMocksOptions): Promise<MocksHandle> {
  const host = o.host ?? '127.0.0.1';
  const faults = { delayMs: o.delayMs ?? 0, faultRate: o.faultRate ?? 0 };
  const make = (name: SystemName, register: (c: ReturnType<typeof createMock>) => void) => {
    const m = createMock({ name, schema: name, db: o.db, token: o.token, faults });
    register(m);
    return m;
  };
  const mocks = {
    loan_core: make('loan_core', registerLoanCore),
    payments: make('payments', registerPayments),
    crm: make('crm', registerCrm),
    notifications: make('notifications', registerNotifications),
    identity: make('identity', (c) => registerIdentity(c, { exposeOtp: o.exposeOtp ?? true })),
    documents: make('documents', registerDocuments),
  } as Record<SystemName, ReturnType<typeof createMock>>;

  const urls = {} as Record<SystemName, string>;
  for (const s of SYSTEMS) {
    await mocks[s].app.listen({ port: 0, host });
    const addr = mocks[s].app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('mock failed to bind');
    urls[s] = `http://${host}:${addr.port}`;
  }
  return {
    urls,
    token: o.token,
    setFaults(system, f) {
      for (const s of system === 'all' ? SYSTEMS : [system]) Object.assign(mocks[s].faults, f);
    },
    getFaults: () => Object.fromEntries(SYSTEMS.map((s) => [s, { ...mocks[s].faults }])) as Record<SystemName, MockFaults>,
    async close() {
      await Promise.all(SYSTEMS.map((s) => mocks[s].app.close()));
    },
  };
}
export type { MockFaults };
