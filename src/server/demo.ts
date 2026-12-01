/**
 * DEMO MODE ONLY (no DATABASE_URL): sample users, pools and in-memory "company sheets", plus scripted
 * "ISE edits" so the live updates can be seen without any credentials. All names/numbers are made up.
 */
import type { Pool } from 'pg';
import { cellText, formatTimestamp, parseSheetLink, type Caller } from '@/core';
import { env } from './env';
import { MemorySheetSource, setSheetSource, sheetSource } from './sheets';
import { S } from './settings';

export const DEMO = {
  users: [
    ['admin@example.com', 'Demo Admin', 'ADMIN'],
    ['rakesh@example.com', 'Rakesh', 'PSM'],
    ['kasif@example.com', 'Kasif', 'PSM'],
    ['faraaz@example.com', 'Faraaz', 'PSM'],
  ],
  // name, mobile, PSM
  candidates: [
    ['Arun Kumar', '9000010001', 'rakesh@example.com'], ['Divya Sri', '9000010002', 'rakesh@example.com'],
    ['Manoj Reddy', '9000010003', 'rakesh@example.com'], ['Ananya K', '9000010004', 'rakesh@example.com'],
    ['Vikas G', '9000010005', 'kasif@example.com'], ['Harish P', '9000010006', 'kasif@example.com'],
    ['Nithin M', '9000010007', 'faraaz@example.com'], ['Priya S', '9000010008', 'faraaz@example.com'],
  ],
  MAIN: 'demo_main_sheet_000000000000000000000000',
  RAPYUTA: 'demo_rapyuta_sheet_0000000000000000000000',
  ACME: 'demo_acme_sheet_00000000000000000000000000',
  ZEN: 'demo_zen_sheet_000000000000000000000000000',
};

const MULTI_HEADER = ['Full Name', 'Mobile Number', 'Email Id', 'Resume Shortlisted', 'TR Round 1', 'MR Round', 'HR Round', 'Final Status'];
const rapyuta = (tr1Arun = '', mrManoj = '') => [MULTI_HEADER,
  ['Arun Kumar', '9000010001', 'a@example.com', 'Yes', tr1Arun, '', '', ''],
  ['Divya Sri', '+91 90000 10002', 'd@example.com', 'No', 'Rejected', '', '', ''],
  ['Manoj Reddy', '9000010003', 'm@example.com', 'Yes', 'Selected', mrManoj, '', ''],
  ['Vikas G', '9000010005', 'v@example.com', 'Yes', '', '', '', ''],
  ['Outside Candidate', '9111111111', 'x@example.com', 'Yes', 'Selected', '', '', ''],
];
const acme = (priyaStage = 'Internal Screening Selected') => [['Candidate Name', 'Phone Number', 'Stage'],
  ['Priya S', '9000010008', priyaStage], ['Ananya K', '919000010004', 'Internal Screening Selected'], ['Someone Else', '9222222222', 'TR1 Selected']];
const zen = (arun = 'Assessment Cleared') => [['Name', 'Contact Number', 'Current Stage'], ['Arun Kumar', '9000010001', arun], ['Harish P', '9000010006', 'Assessment Cleared']];
const mainRows = (withZen: boolean) => [['Company Name', 'Role', 'JOB ID', 'CRP Month', 'Internal sheet Link', 'Company Sheet Link'],
  ['Rapyuta Robotics', 'Robotics System Engineer', 'JOB-RR-1', 'Nov', `https://docs.google.com/spreadsheets/d/${DEMO.RAPYUTA}/edit#gid=0`, ''],
  ...(withZen ? [['Zen Labs', 'Backend Engineer', 'JOB-ZL-7', 'Nov', `https://docs.google.com/spreadsheets/d/${DEMO.ZEN}/edit#gid=0`, '']] : [])];

let src: MemorySheetSource | null = null;
let step = 0;

/** Which kind of demo is running: made-up in-memory sheets, or real link-shared sheets. */
export const demoSheets = () => (env.sheetSource === 'link' ? 'link' : 'memory');

/**
 * Demo database + REAL sheets (SHEET_SOURCE=link): a demo admin, one PSM per mentor named in the assignment
 * sheet (real email from DEMO_MENTOR_EMAILS, else <name>@example.com), every mentor's pool imported, the Main
 * Spreadsheet connected. Companies are then discovered, set up and monitored by the normal background checker.
 */
async function seedLinkDemo(pool: Pool) {
  const mainId = parseSheetLink(env.demoMainSheet).id || env.demoMainSheet;
  const assignId = parseSheetLink(env.demoAssignmentSheet).id || env.demoAssignmentSheet;
  if (!mainId || !assignId) throw new Error('SHEET_SOURCE=link demo needs DEMO_MAIN_SHEET and DEMO_ASSIGNMENT_SHEET (links or IDs).');
  const admin: Caller = { email: 'admin@example.com', name: 'Demo Admin', role: 'ADMIN' };
  await pool.query(`insert into psm_tracker.users (email, name, role, active, created_by) values ($1, $2, 'ADMIN', true, 'demo')`, [admin.email, admin.name]);
  await pool.query(`insert into psm_tracker.settings (key, value) values ($1, $2), ($3, $4), ($5, $6)`,
    [S.MAIN_SPREADSHEET_ID, mainId, S.MAIN_SHEET_NAME, 'Sheet1', S.ASSIGNMENT_SHEET_ID, assignId]);
  const taskId = parseSheetLink(env.demoTaskSheet).id || env.demoTaskSheet;
  if (taskId) await pool.query(`insert into psm_tracker.settings (key, value) values ($1, $2)`, [S.TASK_SHEET_ID, taskId]);

  const sheets = sheetSource();
  const tab = (await sheets.tabs(assignId))[0]?.title ?? '';
  const values = await sheets.values(assignId, tab);
  const header = (values[0] ?? []).map((h) => cellText(h).toLowerCase());
  const col = header.findIndex((h) => h === 'mentor' || h === 'mentor name' || h === 'psm');
  const mentors = new Map<string, string>();
  values.slice(1).forEach((r) => { const n = cellText(r[col]); if (n && !mentors.has(n.toLowerCase())) mentors.set(n.toLowerCase(), n); });
  const emails = env.demoMentorEmails;
  for (const [key, name] of mentors) {
    const email = emails[key] ?? `${key.replace(/[^a-z0-9]+/g, '.')}@example.com`;
    await pool.query(`insert into psm_tracker.users (email, name, role, active, created_by) values ($1, $2, 'PSM', true, 'demo')`, [email, name]);
  }
  // Runs after seeding has finished (the import goes through the normal database layer, which waits for it).
  return async () => {
    const { importAssignments } = await import('./pool');
    const r = await importAssignments(admin, values);
    console.log(`[demo] real sheets: ${mentors.size} mentors, ${r.added} candidates imported (per mentor ${JSON.stringify(r.perMentor)}, without mentor ${r.noMentor})`);
  };
}

export async function seedDemo(pool: Pool) {
  if (demoSheets() === 'link') {
    const importPools = await seedLinkDemo(pool);
    setTimeout(() => {
      importPools().then(() => import('./sync')).then((m) => m.runSync({ mode: 'quick' })).catch((e) => console.warn('[demo] first sync', e));
    }, 0);
    return;
  }
  src = new MemorySheetSource();
  setSheetSource(src);
  src.add(DEMO.MAIN, [{ title: 'Sheet1', values: mainRows(false) }]);
  src.add(DEMO.RAPYUTA, [{ title: 'Sheet1', values: rapyuta() }]);
  src.add(DEMO.ACME, [{ title: 'Candidates', values: acme() }]);

  for (const [email, name, role] of DEMO.users) {
    await pool.query(`insert into psm_tracker.users (email, name, role, active, created_by) values ($1, $2, $3, true, 'demo')`, [email, name, role]);
  }
  let i = 0;
  for (const [name, mobile, psm] of DEMO.candidates) {
    i++;
    await pool.query(
      `insert into psm_tracker.candidates (code, name, mobile, mobile_raw, psm_email, active, created_by, updated_by) values ($1, $2, $3, $3, $4, true, 'demo', 'demo')`,
      [`CAND-${String(i).padStart(4, '0')}`, name, mobile, psm]);
  }
  // Rapyuta comes from the Main Spreadsheet (auto-import + auto-setup on the first check);
  // Acme is added directly with just a name and a link (auto-setup too).
  await pool.query(`insert into psm_tracker.settings (key, value) values ($1, $2), ($3, $4)`,
    [S.MAIN_SPREADSHEET_ID, DEMO.MAIN, S.MAIN_SHEET_NAME, 'Sheet1']);
  await pool.query(
    `insert into psm_tracker.companies (id, name, role, job_id, internal_sheet_link, handling_psm, created_by)
     values ('CMP-0001', 'Acme Analytics', 'Data Analyst', 'JOB-AC-3', $1, 'Kasif', 'demo')`,
    [`https://docs.google.com/spreadsheets/d/${DEMO.ACME}/edit`]);

  // First check shortly after start-up (the background worker keeps checking every minute).
  setTimeout(() => { import('./sync').then((m) => m.runSync({ mode: 'quick' })).catch((e) => console.warn('[demo] first sync', e)); }, 0);
}

const STEPS: { label: string; apply: (s: MemorySheetSource) => void }[] = [
  { label: 'ISE marks Arun Kumar "TR Round 1 = Selected" at Rapyuta Robotics', apply: (s) => s.edit(DEMO.RAPYUTA, 'Sheet1', rapyuta('Selected')) },
  { label: 'ISE moves Priya S to "TR1 Selected" at Acme Analytics', apply: (s) => s.edit(DEMO.ACME, 'Candidates', acme('TR1 Selected')) },
  { label: 'ISE marks Manoj Reddy "MR Round = Selected" at Rapyuta Robotics', apply: (s) => s.edit(DEMO.RAPYUTA, 'Sheet1', rapyuta('Selected', 'Selected')) },
  { label: 'A new company, Zen Labs, is added to the Main Spreadsheet', apply: (s) => { s.add(DEMO.ZEN, [{ title: 'Sheet1', values: zen() }]); s.edit(DEMO.MAIN, 'Sheet1', mainRows(true)); } },
  { label: 'ISE moves Arun Kumar to "TR1 Scheduled" at Zen Labs', apply: (s) => s.edit(DEMO.ZEN, 'Sheet1', zen('TR1 Scheduled')) },
];

/** Applies the next scripted ISE edit to the in-memory sheets (demo only). */
export function simulateNextEdit(): { label: string; done: boolean } {
  if (!src) return { label: 'This demo reads the real Google Sheets — edit a company sheet and the portal picks it up within a minute.', done: true };
  if (step >= STEPS.length) return { label: 'All demo edits have been applied. Restart the app to replay them.', done: true };
  const s = STEPS[step++];
  s.apply(src);
  return { label: `${s.label} (${formatTimestamp()})`, done: step >= STEPS.length };
}
