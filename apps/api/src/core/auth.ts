import { createHash } from 'node:crypto';
import { DEMO_ACCOUNTS } from '@loan/contracts';
import type { Db } from '@loan/db';
import { SignJWT, jwtVerify, decodeJwt } from 'jose';
import type { Config } from './config';
import { AppError } from './errors';

export interface Principal {
  sub: string;
  issuedAt: number; // seconds
  customerId: string;
  fullName: string;
  email: string;
}

/**
 * Verifies the Supabase access token (or the local demo token) and maps it to a customer with one lookup.
 * The customer id never comes from the browser or the model.
 */
export class AuthService {
  private cache = new Map<string, { sub: string; iat: number; exp: number; checkedAt: number }>();
  private supabase: any;

  constructor(private readonly cfg: Config, private readonly db: Db) {}

  private async sb() {
    if (!this.supabase) {
      const { createClient } = await import('@supabase/supabase-js');
      this.supabase = createClient(this.cfg.supabaseUrl!, this.cfg.supabaseServiceRoleKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    }
    return this.supabase;
  }

  async verify(token: string): Promise<Principal> {
    let sub: string, iat: number;
    try {
      if (this.cfg.authMode === 'local') {
        const { payload } = await jwtVerify(token, new TextEncoder().encode(this.cfg.localJwtSecret), { issuer: 'loan-assistant-local' });
        sub = String(payload.sub);
        iat = Number(payload.iat);
      } else {
        const key = createHash('sha256').update(token).digest('hex');
        const hit = this.cache.get(key);
        if (hit && Date.now() - hit.checkedAt < 60_000 && hit.exp * 1000 > Date.now()) {
          ({ sub, iat } = hit);
        } else {
          const { data, error } = await (await this.sb()).auth.getUser(token);
          if (error || !data?.user) throw new Error(error?.message ?? 'no user');
          const claims = decodeJwt(token);
          sub = data.user.id;
          iat = Number(claims.iat ?? Math.floor(Date.now() / 1000));
          this.cache.set(key, { sub, iat, exp: Number(claims.exp ?? 0), checkedAt: Date.now() });
          if (this.cache.size > 500) this.cache.clear();
        }
      }
    } catch {
      throw new AppError('auth_invalid', 'Please sign in again.');
    }
    const rows = await this.db.query<{ id: string; full_name: string; email: string }>(
      'select id, full_name, email from loan_core.customers where auth_user_id = $1', [sub]);
    if (!rows[0]) throw new AppError('auth_invalid', 'Please sign in again.');
    return { sub, issuedAt: iat, customerId: rows[0].id, fullName: rows[0].full_name, email: rows[0].email };
  }

  /** Local demo login, only when Supabase is not configured. */
  async localLogin(email: string, password: string): Promise<{ accessToken: string; expiresIn: number }> {
    if (this.cfg.authMode !== 'local') throw new AppError('not_found', 'Not found');
    const acct = DEMO_ACCOUNTS.find((a) => a.email.toLowerCase() === email.toLowerCase());
    if (!acct || acct.password !== password) throw new AppError('auth_invalid', 'That email and password do not match a demo account.');
    const rows = await this.db.query<{ auth_user_id: string }>('select auth_user_id from loan_core.customers where email = $1', [acct.email]);
    if (!rows[0]) throw new AppError('auth_invalid', 'Demo data is not seeded yet.');
    const accessToken = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(rows[0].auth_user_id).setIssuer('loan-assistant-local')
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(this.cfg.localJwtSecret));
    return { accessToken, expiresIn: 3600 };
  }
}
