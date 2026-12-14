/**
 * Database bootstrap. PGlite (embedded Postgres, zero setup) by default; `DATABASE_URL`
 * switches to node-postgres. Both go through the same drizzle `PgDatabase` type, so nothing
 * else in the code base knows which driver is in use. Migrations are applied on boot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql, type SQL } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './schema';
import { ALL_TABLES } from './schema';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
/** A drizzle transaction handle or the database itself. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0] | Db;

export interface DbHandle {
  db: Db;
  driver: 'pglite' | 'pglite-memory' | 'node-postgres';
  close(): Promise<void>;
  /** set when an unreadable embedded store was abandoned at open (path of the old store) */
  recoveredFrom?: string;
}

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

/** Append-only enforcement for the audit log and the reward ledger (TRUNCATE stays possible for a full replay). */
const APPEND_ONLY_SQL = `
CREATE OR REPLACE FUNCTION kintra_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS admin_actions_append_only ON admin_actions;
CREATE TRIGGER admin_actions_append_only BEFORE UPDATE OR DELETE ON admin_actions FOR EACH ROW EXECUTE FUNCTION kintra_append_only();
DROP TRIGGER IF EXISTS reward_ledger_append_only ON reward_ledger;
CREATE TRIGGER reward_ledger_append_only BEFORE UPDATE OR DELETE ON reward_ledger FOR EACH ROW EXECUTE FUNCTION kintra_append_only();
`;

export async function openDb(opts: { databaseUrl?: string | null; dataDir?: string | null }): Promise<DbHandle> {
  if (opts.databaseUrl) {
    const pg = await import('pg');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    const pool = new pg.default.Pool({ connectionString: opts.databaseUrl, max: 10 });
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS });
    await pool.query(APPEND_ONLY_SQL);
    return { db: db as unknown as Db, driver: 'node-postgres', close: () => pool.end() };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  let client: InstanceType<typeof PGlite>;
  let recoveredFrom: string | undefined;
  if (opts.dataDir) {
    fs.mkdirSync(opts.dataDir, { recursive: true });
    // DB_DIR names the live store; it changes only when an unreadable store had to be abandoned
    const pointer = path.join(opts.dataDir, 'DB_DIR');
    const name = fs.existsSync(pointer) ? fs.readFileSync(pointer, 'utf8').trim() || 'pg' : 'pg';
    const dir = path.join(opts.dataDir, name);
    // relaxedDurability: do not fsync after every statement (the ledger is the source of truth; read models are replayable)
    client = new PGlite(dir, { relaxedDurability: true });
    try {
      await client.waitReady;
    } catch {
      // A hard kill can leave the embedded store unreadable, and the failed instance keeps its files
      // locked on Windows, so leave it in place (for inspection) and switch to a fresh directory.
      // Boot then rebuilds from the chain snapshot / seed. Localnet only — never on a real database.
      recoveredFrom = dir;
      try { await client.close(); } catch { /* already broken */ }
      const fresh = `pg-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      fs.writeFileSync(pointer, fresh);
      client = new PGlite(path.join(opts.dataDir, fresh), { relaxedDurability: true });
      await client.waitReady;
    }
  } else {
    client = new PGlite();
    await client.waitReady;
  }
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await client.exec(APPEND_ONLY_SQL);
  return { db: db as unknown as Db, driver: opts.dataDir ? 'pglite' : 'pglite-memory', close: () => client.close(), recoveredFrom };
}

/** Run raw SQL and return its rows (driver-independent). */
export async function rows<T = Record<string, unknown>>(db: Tx, query: SQL): Promise<T[]> {
  const res = (await db.execute(query)) as unknown as { rows?: T[] } | T[];
  return Array.isArray(res) ? res : (res.rows ?? []);
}

export async function truncate(db: Tx, tables: readonly string[]): Promise<void> {
  await db.execute(sql.raw(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`));
}

export async function wipeAll(db: Tx): Promise<void> {
  await truncate(db, ALL_TABLES);
}

export { schema };
