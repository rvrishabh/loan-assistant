import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, openDb, seed, uuid5, type Db } from '@loan/db';
import { startMocks, type MocksHandle } from './index';

let db: Db;
let mocks: MocksHandle;
const TOKEN = 'test-token-test-token';
const maya = uuid5('customer:maya.rao@example.com');
const dev = uuid5('customer:dev.malhotra@example.com');
const mayaHome = uuid5('loan:LN-100231');

const call = async (system: keyof MocksHandle['urls'], path: string, o: { customer?: string; method?: string; body?: unknown; key?: string; token?: string | null } = {}) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.token !== null) headers['x-internal-token'] = o.token ?? TOKEN;
  headers['x-customer-id'] = o.customer ?? maya;
  if (o.key) headers['x-idempotency-key'] = o.key;
  const r = await fetch(mocks.urls[system] + path, { method: o.method ?? 'GET', headers, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => null)) as any, headers: r.headers };
};

beforeAll(async () => {
  db = await openDb({ pgliteDir: 'memory://' });
  await migrate(db);
  await seed(db);
  mocks = await startMocks({ db, token: TOKEN });
});
afterAll(async () => {
  await mocks.close();
  await db.close();
});

describe('shared behaviour', () => {
  it('rejects a missing or wrong internal token', async () => {
    expect((await call('loan_core', '/loans', { token: null })).status).toBe(401);
    expect((await call('loan_core', '/loans', { token: 'nope' })).status).toBe(401);
  });
  it('healthz needs no token', async () => {
    const r = await fetch(mocks.urls.crm + '/healthz');
    expect(r.status).toBe(200);
  });
  it('returns only the calling customer\'s loans', async () => {
    const r = await call('loan_core', '/loans');
    expect(r.json.items.map((l: any) => l.loanNumber)).toEqual(['LN-100231', 'LN-100488']);
  });
  it('answers 404 for another customer\'s loan, the same as a missing one', async () => {
    const other = await call('loan_core', `/loans/${mayaHome}`, { customer: dev });
    const missing = await call('loan_core', `/loans/${uuid5('nothing')}`, { customer: dev });
    expect(other.status).toBe(404);
    expect(other.json).toEqual(missing.json);
  });
  it('validates bodies with 422', async () => {
    const r = await call('loan_core', `/loans/${mayaHome}/principal-payments`, { method: 'POST', key: 'key-validate-1', body: { amountCents: -5 } });
    expect(r.status).toBe(422);
  });
  it('requires an idempotency key on writes', async () => {
    const r = await call('loan_core', `/loans/${mayaHome}/principal-payments`, { method: 'POST', body: { amountCents: 100 } });
    expect(r.status).toBe(400);
  });
});

describe('idempotent writes', () => {
  it('replays the first result and refuses a different body with 409', async () => {
    const path = `/loans/${mayaHome}/principal-payments`;
    const before = (await call('loan_core', `/loans/${mayaHome}`)).json.principalBalanceCents;
    const a = await call('loan_core', path, { method: 'POST', key: 'idem-key-0001', body: { amountCents: 50_000 } });
    const b = await call('loan_core', path, { method: 'POST', key: 'idem-key-0001', body: { amountCents: 50_000 } });
    const c = await call('loan_core', path, { method: 'POST', key: 'idem-key-0001', body: { amountCents: 60_000 } });
    expect(a.status).toBe(200);
    expect(b.json).toEqual(a.json);
    expect(b.headers.get('x-idempotent-replay')).toBe('true');
    expect(c.status).toBe(409);
    const after = (await call('loan_core', `/loans/${mayaHome}`)).json.principalBalanceCents;
    expect(after).toBe(before - 50_000); // applied once
    // compensation restores the balance
    const rev = await call('loan_core', `${path}/${a.json.paymentId}/reverse`, { method: 'POST', key: 'idem-rev-0001', body: {} });
    expect(rev.json.balanceCents).toBe(before);
  });
  it('payments mock stores the transfer once per key', async () => {
    const methods = (await call('payments', '/payment-methods')).json.items;
    const body = { loanId: mayaHome, paymentMethodId: methods[0].id, amountCents: 12_300 };
    const a = await call('payments', '/transfers', { method: 'POST', key: 'transfer-key-1', body });
    const b = await call('payments', '/transfers', { method: 'POST', key: 'transfer-key-1', body });
    expect(a.status).toBe(201);
    expect(b.json).toEqual(a.json);
    const list = (await call('payments', `/transfers?loanId=${mayaHome}`)).json.items;
    expect(list.filter((t: any) => t.amountCents === 12_300)).toHaveLength(1);
  });
  it('refuses a payment method that belongs to someone else', async () => {
    const devMethods = (await call('payments', '/payment-methods', { customer: dev })).json.items;
    const r = await call('payments', '/transfers', { method: 'POST', key: 'transfer-key-2', body: { loanId: mayaHome, paymentMethodId: devMethods[0].id, amountCents: 100 } });
    expect(r.status).toBe(404);
  });
});

describe('identity', () => {
  it('verifies the right code and locks after three wrong ones', async () => {
    const c = await call('identity', '/otp/challenges', { method: 'POST', key: 'otp-key-0001', body: {} });
    expect(c.status).toBe(201);
    const ok = await call('identity', `/otp/challenges/${c.json.challengeId}/verify`, { method: 'POST', body: { code: c.json.devCode } });
    expect(ok.json.verified).toBe(true);
    const c2 = await call('identity', '/otp/challenges', { method: 'POST', key: 'otp-key-0002', body: {} });
    const wrong = c2.json.devCode === '111111' ? '222222' : '111111';
    for (let i = 0; i < 3; i++) expect((await call('identity', `/otp/challenges/${c2.json.challengeId}/verify`, { method: 'POST', body: { code: wrong } })).status).toBe(403);
    const after = await call('identity', `/otp/challenges/${c2.json.challengeId}/verify`, { method: 'POST', body: { code: c2.json.devCode } });
    expect(after.status).toBe(403);
  });
});

describe('fault injection', () => {
  it('returns 503 when the fault rate is 1', async () => {
    mocks.setFaults('crm', { faultRate: 1 });
    expect((await call('crm', '/cases')).status).toBe(503);
    mocks.setFaults('crm', { faultRate: 0 });
    expect((await call('crm', '/cases')).status).toBe(200);
  });
});
