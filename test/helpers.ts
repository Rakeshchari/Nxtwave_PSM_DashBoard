/**
 * A complete fresh world for each test: in-memory Postgres with the real migrations, in-memory company
 * sheets, a controllable clock, 1 admin + 3 PSMs, a pool, and two companies with different formats.
 */
import fs from 'node:fs';
import path from 'node:path';
import { newDb } from 'pg-mem';
import { clock } from '../src/core';
import { handleApi } from '../src/server/api';
import { signSession } from '../src/server/auth';
import { forPgMem, setPoolForTests } from '../src/server/db';
import { resetDefaultsCheck } from '../src/server/settings';
import { MemorySheetSource, setSheetSource } from '../src/server/sheets';

export const A = 'companyA_sheet_000000000000000000000000';
export const B = 'companyB_sheet_000000000000000000000000';
export const HEADER_A = ['Name', 'Mobile Number', 'Screening', 'TR1', 'TR2'];

export function companyA(day: 1 | 4) {
  return [['Company A — ISE tracker', '', '', '', ''], HEADER_A,
    ['Rakesh', '98765 00001', 'Selected', day === 4 ? 'Selected' : '', ''],
    ['Rahul', '9876500003', 'Selected', '', ''],
    ['Kiran', '+919876500005', 'Rejected', '', ''],
    ['Outsider', '9000000009', 'Selected', '', '']];
}
export function companyB(step: 1 | 2) {
  return [['Candidate Name', 'Phone Number', 'Stage'],
    ['Rakesh', '919876500001', step === 1 ? 'Internal Screening Selected' : 'TR1 Selected'],
    ['Priya', '9876500004', step === 1 ? 'Internal Screening Selected' : 'Internal Screening Rejected'],
    ['Sai', '9876500006', '']];
}

process.env.SESSION_SECRET ||= 'test-session-secret-0123456789abcdefghijklmnop';
process.env.DATABASE_URL ||= 'postgresql://tests-use-an-in-memory-pool/none';

export async function world() {
  const mem = newDb();
  const dir = path.join(__dirname, '..', 'db', 'migrations');
  fs.readdirSync(dir).sort().forEach((f) => mem.public.none(forPgMem(fs.readFileSync(path.join(dir, f), 'utf8'))));
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  setPoolForTests(pool);
  resetDefaultsCheck();

  let t = new Date('2026-11-26T03:30:00Z').getTime(); // 09:00 IST
  clock.now = () => new Date(t);
  const src = new MemorySheetSource();
  src.clock = () => new Date(t);
  setSheetSource(src);

  const users = [['admin@example.com', 'Admin', 'ADMIN'], ['psm1@example.com', 'PSM 1', 'PSM'], ['psm2@example.com', 'PSM 2', 'PSM'], ['psm3@example.com', 'PSM 3', 'PSM']];
  for (const [e, n, r] of users) await pool.query(`insert into psm_tracker.users (email, name, role, active) values ($1, $2, $3, true)`, [e, n, r]);
  const pool6 = [['Rakesh', '9876500001', 'psm1'], ['Suresh', '9876500002', 'psm1'], ['Rahul', '9876500003', 'psm2'],
    ['Priya', '9876500004', 'psm2'], ['Kiran', '9876500005', 'psm3'], ['Sai', '9876500006', 'psm3']];
  let i = 0;
  for (const [n, m, p] of pool6) {
    i++;
    await pool.query(`insert into psm_tracker.candidates (code, name, mobile, psm_email, active) values ($1, $2, $3, $4, true)`,
      [`CAND-000${i}`, n, m, `${p}@example.com`]);
  }
  src.add(A, [{ title: 'Tracker', values: companyA(1) }]);
  src.add(B, [{ title: 'Other', values: [['x']] }, { title: 'Candidates', values: companyB(1) }]);
  await pool.query(`insert into psm_tracker.companies (id, name, role, job_id, spreadsheet_id, sheet_name, source_type, enabled, handling_psm)
                    values ('CMP-0001', 'Company A', 'Software Engineer', 'JOB-A1', $1, 'Tracker', 'MULTI_STAGE', true, 'PSM 1'),
                           ('CMP-0002', 'Company B', 'Data Analyst', 'JOB-B1', $2, 'Candidates', 'OVERALL_STAGE', true, 'PSM 2')`, [A, B]);

  /** Calls the API as `email` (null = not signed in). */
  async function api(email: string | null, method: string, url: string, body?: unknown, opts: { noHeader?: boolean; cookie?: string } = {}) {
    const u = new URL('http://x/api/' + url.replace(/^\//, ''));
    return handleApi({
      method, path: u.pathname.replace(/^\/api\//, '').split('/').filter(Boolean), query: u.searchParams, body,
      cookie: opts.cookie ?? (email ? signSession(email) : undefined),
      header: (n) => (n.toLowerCase() === 'x-psm-request' && !opts.noHeader ? '1' : null),
    });
  }
  const sql = async (s: string, p: unknown[] = []): Promise<any[]> => (await pool.query(s, p)).rows;
  return {
    pool, src, api, sql,
    /** Move the clock to minutes after 09:00 IST on day 1. */
    at(minutes: number) { t = new Date('2026-11-26T03:30:00Z').getTime() + minutes * 60_000; },
    edit(id: string, tab: string, values: any[][]) { src.edit(id, tab, values); },
  };
}

export async function expectOk(p: Promise<{ status: number; body: any }>) {
  const r = await p;
  if (r.status !== 200) throw new Error(`Expected 200, got ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
}
