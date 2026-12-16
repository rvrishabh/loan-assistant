import { randomUUID } from 'node:crypto';
import type { AuditRow } from '@loan/contracts';
import type { Db } from '@loan/db';

export type Actor = 'customer' | 'assistant' | 'system';

/** Append-only. There is no update or delete here, and no REST route can write. */
export class AuditService {
  constructor(private readonly db: Db) {}

  async record(e: { customerId: string; actor: Actor; event: string; entityType: string; entityId: string; detail?: Record<string, unknown>; traceId?: string }, db: Db = this.db) {
    await db.query(
      `insert into api.audit_log (id, customer_id, actor, event, entity_type, entity_id, detail, trace_id) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), e.customerId, e.actor, e.event, e.entityType, e.entityId, JSON.stringify(e.detail ?? {}), e.traceId ?? null]);
  }

  async list(customerId: string, limit = 20, before?: string): Promise<{ items: AuditRow[]; nextBefore: string | null }> {
    const lim = Math.min(Math.max(limit, 1), 100);
    const rows = await this.db.query<any>(
      `select id, at, actor, event, entity_type, entity_id, detail from api.audit_log
       where customer_id = $1 and ($2::timestamptz is null or at < $2::timestamptz) order by at desc, id desc limit $3`, [customerId, before ?? null, lim + 1]);
    const page = rows.slice(0, lim);
    return {
      items: page.map((r) => ({ id: r.id, at: r.at, actor: r.actor, event: r.event, entityType: r.entity_type, entityId: r.entity_id, detail: r.detail ?? {} })),
      nextBefore: rows.length > lim ? page[page.length - 1].at : null,
    };
  }
}
