import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './db';

const here = dirname(fileURLToPath(import.meta.url));

/** Applies plain SQL files in order. Applied files are recorded, so a second run does nothing. */
export async function migrate(db: Db, log: (m: string) => void = () => {}): Promise<string[]> {
  await db.exec(`create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
  const done = new Set((await db.query<{ name: string }>('select name from public.schema_migrations')).map((r) => r.name));
  const dir = join(here, '..', 'migrations');
  const applied: string[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    await db.exec(readFileSync(join(dir, f), 'utf8'));
    await db.query('insert into public.schema_migrations(name) values ($1)', [f]);
    applied.push(f);
    log(`applied ${f}`);
  }
  return applied;
}
