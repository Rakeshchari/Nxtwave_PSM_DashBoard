/** Company sheets: only the Company Sheet Link of rows in the CRP Month window; every readable tab (batch) is monitored. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync, monthInWindow } from '../src/server/sync';
import { world } from './helpers';

const MAIN = 'cs_main_sheet_0000000000000000000000000';
const HEADER = ['Company Name', 'Role', 'JOB ID', 'CRP Month', 'Internal sheet Link', 'Company Sheet Link'];
const link = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`;
const COLS = ['Full Name', 'Mobile Number', 'Resume Shortlisted', 'TR Round 1', 'MR Round'];

async function setup(rows: string[][]) {
  const w = await world();
  await w.sql(`delete from psm_tracker.companies`);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('main_spreadsheet_id', $1), ('main_sheet_name', 'Sheet1')`, [MAIN]);
  w.src.add(MAIN, [{ title: 'Sheet1', values: [HEADER, ...rows] }]);
  return w;
}
const mine = (w: any, mobile = '9876500001') => w.sql(
  `select company_name, role, stage_name, new_status, psm_email from psm_tracker.notifications where mobile = $1 order by created_at, stage_name`, [mobile]);

test('month window: the chosen month and the three after it', () => {
  assert.deepEqual(['Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', '', 'December'].map((m) => monthInWindow(m, 'Dec')),
    [false, true, true, true, true, false, false, true]);
});

test('only the Company Sheet Link is read, only for the December window; the internal sheet is never opened', async () => {
  const COMP = 'cs_company_0000000000000000000000000000';
  const INTERNAL = 'cs_internal_00000000000000000000000000000';
  const OLD = 'cs_old_nov_00000000000000000000000000000';
  const w = await setup([
    ['NewCo', 'SDE', 'j1', 'Dec', link(INTERNAL), link(COMP)],
    ['OldCo', 'SDE', 'j2', 'Nov', '', link(OLD)],
    ['NoLinkCo', 'SDE', 'j3', 'Dec', link(INTERNAL), ''],
  ]);
  w.src.add(COMP, [{ title: 'Sheet1', values: [COLS, ['Rakesh', '9876500001', 'Yes', 'Selected', '']] }]);
  w.src.add(INTERNAL, [{ title: 'Sheet1', values: [COLS, ['Rakesh', '9876500001', 'Yes', 'Rejected', '']] }]);
  w.src.add(OLD, [{ title: 'Sheet1', values: [COLS, ['Rakesh', '9876500001', 'Yes', 'Selected', '']] }]);
  await runSync({ mode: 'quick' });
  assert.deepEqual((await w.sql(`select name, spreadsheet_id, enabled from psm_tracker.companies`)).map((c) => [c.name, c.spreadsheet_id, c.enabled]), [['NewCo', COMP, true]]);
  assert.equal(w.src.reads[INTERNAL] ?? 0, 0);
  assert.equal(w.src.reads[OLD] ?? 0, 0);
  assert.deepEqual((await mine(w)).map((n: any) => [n.company_name, n.stage_name, n.new_status, n.psm_email]),
    [['NewCo', 'Resume Shortlisted', 'Yes', 'psm1@example.com'], ['NewCo', 'TR1', 'Selected', 'psm1@example.com']]);
});

test('every batch tab is its own application; a Batch 2 tab added later is picked up and notified', async () => {
  const COMP = 'cs_company_batches_000000000000000000000';
  const w = await setup([['BatchCo', 'SDE', 'j9', 'Dec', '', link(COMP)]]);
  w.src.add(COMP, [{ title: 'Batch 1', values: [COLS, ['Rakesh', '9876500001', 'Yes', 'Selected', '']] },
    { title: 'Applied Users', values: [['Applied Datetime', 'User Id', 'Name', 'Phone Number'], ['2026-12-02', 'u1', 'Rakesh', '9876500001']] }]);
  await runSync({ mode: 'quick' });
  let cos = await w.sql(`select role, sheet_name, enabled from psm_tracker.companies order by id`);
  assert.deepEqual(cos.map((c) => [c.sheet_name, c.enabled]), [['Batch 1', true]], 'raw applicant tab without stages is skipped');
  assert.equal((await mine(w)).length, 2);

  // the company comes again: the ISE adds a "Batch 2" tab with the same candidate in a new round
  w.at(10);
  w.src.add(COMP, [{ title: 'Batch 1', values: [COLS, ['Rakesh', '9876500001', 'Yes', 'Selected', '']] },
    { title: 'Batch 2', values: [COLS, ['Rakesh', '9876500001', 'Yes', '', '']] }]);
  await runSync({ mode: 'full' });
  cos = await w.sql(`select role, sheet_name from psm_tracker.companies order by id`);
  assert.deepEqual(cos.map((c) => c.sheet_name), ['Batch 1', 'Batch 2']);
  assert.match(cos[1].role, /Batch 2/);
  const n = await mine(w);
  assert.equal(n.length, 3);
  assert.deepEqual(n[2].stage_name, 'Resume Shortlisted');
  assert.match(n[2].role, /Batch 2/);

  // a later update on that tab notifies the mentor with the new stage; nothing repeats on re-checks
  w.at(20);
  w.edit(COMP, 'Batch 2', [COLS, ['Rakesh', '9876500001', 'Yes', 'Selected', '']]);
  await runSync({ mode: 'full' });
  await runSync({ mode: 'full' });
  const n2 = await mine(w);
  assert.equal(n2.length, 4);
  assert.deepEqual([n2[3].stage_name, n2[3].new_status], ['TR1', 'Selected']);
});
