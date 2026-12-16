import { z } from 'zod';
import { uuid5 } from '@loan/db';
import { idempotentPost, type MockContext } from './shared';

export function registerNotifications(ctx: MockContext) {
  const { app, db } = ctx;

  app.get('/messages', async (req) => {
    const rows = await db.query<any>(
      `select id, channel, template, payload, status, sent_at, created_at from notifications.outbox where customer_id = $1 order by created_at desc limit 50`, [req.customerId]);
    return { items: rows.map((r) => ({ id: r.id, channel: r.channel, template: r.template, payload: r.payload, status: r.status, sentAt: r.sent_at, createdAt: r.created_at })) };
  });

  const body = z.object({ channel: z.enum(['email', 'sms']), template: z.string().min(1), payload: z.record(z.string(), z.unknown()), dedupeKey: z.string().min(8).optional() });
  // Always accepts. The dedupe key makes a retried action send one message.
  idempotentPost(ctx, '/messages', body, async (t, req, b) => {
    const dedupe = b.dedupeKey ?? String(req.headers['x-idempotency-key']);
    const existing = (await t.query<any>(`select id from notifications.outbox where dedupe_key = $1`, [dedupe]))[0];
    if (existing) return { body: { id: existing.id, status: 'sent', deduped: true } };
    const id = uuid5(`msg:${dedupe}`);
    await t.query(`insert into notifications.outbox (id, customer_id, channel, template, payload, status, sent_at, dedupe_key) values ($1,$2,$3,$4,$5,'sent', now(), $6)`,
      [id, req.customerId, b.channel, b.template, JSON.stringify(b.payload), dedupe]);
    return { status: 201, body: { id, status: 'sent' } };
  });
}
