import { createHash, randomInt } from 'node:crypto';
import { z } from 'zod';
import { uuid5 } from '@loan/db';
import { HttpError, idempotentPost, notFound, parse, type MockContext } from './shared';

const hashCode = (id: string, code: string) => createHash('sha256').update(`${id}:${code}`).digest('hex');

export function registerIdentity(ctx: MockContext, opts: { exposeOtp: boolean }) {
  const { app, db } = ctx;

  // A challenge is deliberately not replayed: a fresh code is created for every new key.
  idempotentPost(ctx, '/otp/challenges', z.object({ actionId: z.string().uuid().optional() }), async (t, req, b) => {
    const id = uuid5(`otp:${req.headers['x-idempotency-key']}`);
    const code = String(randomInt(100000, 999999));
    await t.query(`insert into identity.otp_challenges (id, customer_id, action_id, code_hash, expires_at) values ($1,$2,$3,$4, now() + interval '5 minutes')`, [id, req.customerId, b.actionId ?? null, hashCode(id, code)]);
    // The code is returned only in demo mode, so the API can place it in the notifications outbox.
    return { status: 201, body: { challengeId: id, expiresInSeconds: 300, ...(opts.exposeOtp ? { devCode: code } : {}) } };
  });

  app.post('/otp/challenges/:id/verify', async (req) => {
    const { id } = req.params as any;
    const { code } = parse(z.object({ code: z.string().min(4).max(10) }), req.body);
    const row = (await db.query<any>(`select * from identity.otp_challenges where id = $1 and customer_id = $2`, [id, req.customerId]))[0];
    if (!row) throw notFound('Challenge');
    if (row.status === 'verified') return { verified: true };
    if (row.status === 'failed') throw new HttpError(403, 'stepup_failed', 'Too many wrong codes');
    if (new Date(row.expires_at).getTime() < Date.now()) {
      await db.query(`update identity.otp_challenges set status = 'expired' where id = $1`, [id]);
      throw new HttpError(403, 'stepup_failed', 'The code has expired');
    }
    const attempts = row.attempts + 1;
    if (hashCode(id, code) === row.code_hash) {
      await db.query(`update identity.otp_challenges set status = 'verified', attempts = $2 where id = $1`, [id, attempts]);
      return { verified: true };
    }
    const failed = attempts >= row.max_attempts;
    await db.query(`update identity.otp_challenges set attempts = $2, status = $3 where id = $1`, [id, attempts, failed ? 'failed' : 'issued']);
    throw new HttpError(403, 'stepup_failed', failed ? 'Too many wrong codes' : 'That code is not correct', { attemptsLeft: row.max_attempts - attempts });
  });
}
