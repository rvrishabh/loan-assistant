import { resolve } from 'node:path';
import { openDb } from './db';
import { migrate } from './migrate';
import { seed } from './seed';

const cmd = process.argv[2];
const db = await openDb({
  databaseUrl: process.env.DATABASE_URL || undefined,
  pgliteDir: process.env.PGLITE_DIR ? resolve(process.env.PGLITE_DIR) : resolve(process.cwd(), '../../.data/pglite'),
});
const log = (m: string) => console.log(`[db] ${m}`);
try {
  if (cmd === 'migrate' || cmd === 'seed') await migrate(db, log);
  if (cmd === 'seed') {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    await seed(db, { log, supabase: url && key ? { url, serviceRoleKey: key } : undefined, today: process.env.SEED_TODAY || undefined });
  }
  if (cmd !== 'migrate' && cmd !== 'seed') console.log('usage: cli.ts migrate | seed');
} finally {
  await db.close();
}
