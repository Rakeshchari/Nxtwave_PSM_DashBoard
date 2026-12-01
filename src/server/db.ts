/**
 * Postgres access. Production: Supabase through the transaction pooler (no session state, so every
 * multi-statement change goes through tx(), which runs BEGIN…COMMIT on one connection).
 * Demo mode (no DATABASE_URL): an in-memory Postgres (pg-mem) with the real migrations and sample data.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { env } from './env';

type Db = { pool: Pool; demo: boolean; ready: Promise<void> };
const g = globalThis as unknown as { __psmDb?: Db };

export interface Q { query<T extends QueryResultRow = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number | null }> }

function migrationsSql(): string[] {
  const dir = path.join(process.cwd(), 'db', 'migrations');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
}

/** Statements pg-mem cannot run (row-level security) are marked "-- pgmem:skip" in the migrations. */
export function forPgMem(sql: string): string {
  const kept = sql.split('\n').filter((l) => !/--\s*pgmem:skip/.test(l)).join('\n');
  return kept.replace(/--.*$/gm, '').trim() ? kept : 'select 1';
}

function create(): Db {
  if (env.demoMode) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { newDb } = require('pg-mem');
    const mem = newDb();
    migrationsSql().forEach((sql) => mem.public.none(forPgMem(sql)));
    const { Pool: MemPool } = mem.adapters.createPg();
    const pool = new MemPool() as Pool;
    const db: Db = { pool, demo: true, ready: Promise.resolve() };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    db.ready = require('./demo').seedDemo(pool);
    return db;
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Pool: PgPool } = require('pg');
  const pool: Pool = new PgPool({
    connectionString: env.databaseUrl,
    ssl: /[?&]sslmode=disable/.test(env.databaseUrl) ? false : { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 60_000,
    application_name: 'psm-tracker',
  });
  pool.on('error', (err) => console.warn('[db] idle client error:', err.message));
  return { pool, demo: false, ready: Promise.resolve() };
}

function db(): Db {
  if (!g.__psmDb) g.__psmDb = create();
  return g.__psmDb;
}

/** Tests inject their own pool here. */
export function setPoolForTests(pool: Pool) {
  g.__psmDb = { pool, demo: true, ready: Promise.resolve() };
}

export const isDemo = () => db().demo;

export async function q<T extends QueryResultRow = any>(sql: string, params: unknown[] = []) {
  const d = db();
  await d.ready;
  return d.pool.query<T>(sql, params);
}

/** Runs fn inside one transaction: all of it is saved, or none of it. */
export async function tx<T>(fn: (c: Q) => Promise<T>): Promise<T> {
  const d = db();
  await d.ready;
  const client: PoolClient = await d.pool.connect();
  try {
    await client.query('begin');
    const out = await fn(client as unknown as Q);
    await client.query('commit');
    return out;
  } catch (e) {
    try { await client.query('rollback'); } catch { /* ignore */ }
    throw e;
  } finally {
    client.release();
  }
}

/** A database failure as a sentence for the screen (never the connection string or SQL). */
export function describeDbError(err: unknown): string {
  const e = err as { code?: string; message?: string };
  if (e?.code === '28P01') return 'The database rejected the login — check DATABASE_URL.';
  if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT'].includes(e?.code ?? '') || /timeout|terminated|ECONNRESET/i.test(e?.message ?? '')) {
    return "Can't reach the database right now — try again.";
  }
  return 'The database returned an error — try again.';
}
