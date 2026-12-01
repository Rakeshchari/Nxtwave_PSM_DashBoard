/**
 * Applies db/migrations/*.sql in order, once each, recorded in psm_tracker.schema_migrations.
 * Uses DIRECT_URL (Supabase direct/session connection) — run locally before deploying:
 *   npm run db:migrate            apply pending migrations
 *   npm run db:migrate -- --status   list applied / pending
 */
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

async function main() {
  const url = (process.env.DIRECT_URL || process.env.DATABASE_URL || '').trim();
  if (!url) throw new Error('Set DIRECT_URL (or DATABASE_URL) in the environment.');
  const client = new Client({ connectionString: url, ssl: /sslmode=disable/.test(url) ? false : { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query(`create schema if not exists psm_tracker`);
    await client.query(`create table if not exists psm_tracker.schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
    const applied = new Set((await client.query(`select name from psm_tracker.schema_migrations`)).rows.map((r) => r.name));
    const dir = path.join(__dirname, '..', 'db', 'migrations');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    if (process.argv.includes('--status')) {
      files.forEach((f) => console.log(`${applied.has(f) ? 'applied ' : 'PENDING '} ${f}`));
      return;
    }
    for (const f of files) {
      if (applied.has(f)) continue;
      const sql = fs.readFileSync(path.join(dir, f), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query(`insert into psm_tracker.schema_migrations (name) values ($1)`, [f]);
        await client.query('commit');
        console.log('applied', f);
      } catch (e) {
        await client.query('rollback');
        throw new Error(`${f} failed: ${(e as Error).message}`);
      }
    }
    console.log('Database is up to date.');
  } finally {
    await client.end();
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
