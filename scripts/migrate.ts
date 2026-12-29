/**
 * Applies prisma/migrations/*.sql in order, exactly once, each in its own transaction.
 * Safe to run from several instances: a PostgreSQL advisory lock serialises them.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

export async function migrate(connectionString: string, dir = path.resolve(process.cwd(), 'prisma/migrations')) {
  const db = new Client({ connectionString });
  await db.connect();
  try {
    await db.query('SELECT pg_advisory_lock(727001)');
    await db.query('CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Map((await db.query('SELECT name, checksum FROM _migrations')).rows.map((r) => [r.name, r.checksum]));
    const names = readdirSync(dir).filter((n) => existsSync(path.join(dir, n, 'migration.sql'))).sort();
    for (const name of names) {
      const sql = readFileSync(path.join(dir, name, 'migration.sql'), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const known = applied.get(name);
      if (known === checksum) continue;
      if (known) throw new Error(`Migration ${name} was modified after it had been applied`);
      await db.query('BEGIN');
      try {
        await db.query(sql);
        await db.query('INSERT INTO _migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
        await db.query('COMMIT');
        console.log(`applied ${name}`);
      } catch (e) {
        await db.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  migrate(url).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
