/** The sheet checker against the database: detection, pool-only, idempotency, quick reads, auto-setup. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync } from '../src/server/sync';
import { A, B, companyA, companyB, world } from './helpers';

test('day 1 / day 4 / day 5: one event per real change, none for unchanged statuses', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const e1 = await w.sql(`select stage_name, previous_status, new_status, psm_email from psm_tracker.activity_log
                           where mobile = '9876500001' and company_id = 'CMP-0001' and event_type = 'STAGE_CHANGE'`);
  assert.deepEqual(e1, [{ stage_name: 'Screening', previous_status: '', new_status: 'Selected', psm_email: 'psm1@example.com' }]);
  const n1 = (await w.sql(`select * from psm_tracker.activity_log`)).length;

  w.at(60 * 24 * 3); w.edit(A, 'Tracker', companyA(4));
  await runSync({ mode: 'full' });
  const fresh = await w.sql(`select candidate_name, stage_name, new_status from psm_tracker.activity_log where detected_at > '2026-11-27'`);
  assert.deepEqual(fresh, [{ candidate_name: 'Rakesh', stage_name: 'TR1', new_status: 'Selected' }]);

  w.at(60 * 24 * 4);
  await runSync({ mode: 'full' });
  assert.equal((await w.sql(`select * from psm_tracker.activity_log`)).length, n1 + 1);
});

test('only the assigned pool is tracked: the outsider in Company A leaves no trace', async () => {
  const w = await world();
  const r = await runSync({ mode: 'full' });
  assert.deepEqual(r.companies.map((c) => [c.companyId, c.records, c.ignored]), [['CMP-0001', 3, 1], ['CMP-0002', 3, 0]]);
  assert.equal((await w.sql(`select * from psm_tracker.snapshots where mobile = '9000000009'`)).length, 0);
  assert.equal((await w.sql(`select * from psm_tracker.activity_log where mobile = '9000000009'`)).length, 0);
});

test('ownership by mobile: Rakesh\'s Company B update (handled by PSM 2) notifies PSM 1 only', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const n = await w.sql(`select psm_email, company_name, new_status from psm_tracker.notifications where mobile = '9876500001' order by company_name`);
  assert.deepEqual(n.map((x) => x.psm_email), ['psm1@example.com', 'psm1@example.com']);
  const ev = await w.sql(`select handling_psm from psm_tracker.activity_log where mobile = '9876500001' and company_id = 'CMP-0002' limit 1`);
  assert.equal(ev[0].handling_psm, 'PSM 2');
});

test('re-running 5 times creates no duplicate events, notifications or snapshots', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const counts = async () => [(await w.sql(`select * from psm_tracker.activity_log`)).length,
    (await w.sql(`select * from psm_tracker.notifications`)).length, (await w.sql(`select * from psm_tracker.snapshots`)).length];
  const before = await counts();
  for (let i = 1; i <= 5; i++) { w.at(i * 10); await runSync({ mode: 'full' }); }
  assert.deepEqual(await counts(), before);
});

test('quick check reads only sheets edited since the last read', async () => {
  const w = await world();
  await runSync({ mode: 'quick' });
  const readsA = w.src.reads[A], readsB = w.src.reads[B];
  w.at(5);
  const r1 = await runSync({ mode: 'quick' });
  assert.deepEqual([r1.companies.length, r1.unchanged, w.src.reads[A], w.src.reads[B]], [0, 2, readsA, readsB]);

  w.at(7); w.edit(B, 'Candidates', companyB(2));
  w.at(8);
  const r2 = await runSync({ mode: 'quick' });
  assert.deepEqual(r2.companies.map((c) => [c.companyId, c.changes]), [['CMP-0002', 2]]);
  assert.equal(w.src.reads[A], readsA);
  const n = await w.sql(`select psm_email, previous_status, new_status from psm_tracker.notifications where new_status = 'TR1 Selected'`);
  assert.deepEqual(n, [{ psm_email: 'psm1@example.com', previous_status: 'Internal Screening Selected', new_status: 'TR1 Selected' }]);
});

test('a company that fails (renamed column) changes nothing and is reported; others still sync', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const snapBefore = await w.sql(`select application_id, last_checked_at from psm_tracker.snapshots where company_id = 'CMP-0002' order by 1`);
  w.at(10); w.edit(B, 'Candidates', [['Candidate Name', 'Phone Number', 'Current Round'], ['Rakesh', '9876500001', 'HR Selected']]);
  w.edit(A, 'Tracker', companyA(4));
  const r = await runSync({ mode: 'full' });
  assert.deepEqual(r.companies.map((c) => c.status), ['SUCCESS', 'FAILED']);
  assert.match(r.companies[1].errors, /Stage: no matching column/);
  assert.deepEqual(await w.sql(`select application_id, last_checked_at from psm_tracker.snapshots where company_id = 'CMP-0002' order by 1`), snapBefore);
  const log = await w.sql(`select status from psm_tracker.sync_runs where company_id = 'CMP-0002' order by id desc limit 1`);
  assert.equal(log[0].status, 'FAILED');
});

test('two syncs at the same time: the second is skipped (database lease)', async () => {
  await world();
  const [r1, r2] = await Promise.all([runSync({ mode: 'full' }), runSync({ mode: 'full' })]);
  assert.deepEqual([r1.status, r2.status].sort(), ['COMPLETED', 'SKIPPED_LOCKED']);
});

test('a new company row in the Main Spreadsheet is imported, set up and notified in one check', async () => {
  const w = await world();
  await runSync({ mode: 'quick' });
  const MAIN = 'main_sheet_00000000000000000000000000000';
  const NEW = 'newco_sheet_0000000000000000000000000000';
  w.src.add(NEW, [{ title: 'Sheet1', values: [['Full Name', 'Mobile Number', 'Resume Shortlisted', 'TR Round 1', 'MR Round'],
    ['Suresh K', '9876500002', 'Yes', 'Selected', ''], ['Stranger', '9111122222', 'Yes', '', '']] }]);
  w.src.add(MAIN, [{ title: 'Sheet1', values: [['Company Name', 'Role', 'JOB ID', 'Internal sheet Link', 'Company Sheet Link'],
    ['NewCo', 'SDE', 'JOB-N1', `https://docs.google.com/spreadsheets/d/${NEW}/edit#gid=0`, '']] }]);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('main_spreadsheet_id', $1), ('main_sheet_name', 'Sheet1')`, [MAIN]);
  w.at(5);
  const r = await runSync({ mode: 'quick' });
  const c = (await w.sql(`select id, sheet_name, source_type, enabled, auto_setup from psm_tracker.companies where name = 'NewCo'`))[0];
  assert.deepEqual([c.id, c.sheet_name, c.source_type, c.enabled], ['CMP-0003', 'Sheet1', 'MULTI_STAGE', true]);
  assert.match(c.auto_setup, /^DONE .* MULTI_STAGE: Resume Shortlisted, TR1, MR$/);
  assert.equal(r.onboarded.length, 1);
  const n = await w.sql(`select stage_name, new_status, psm_email from psm_tracker.notifications where company_name = 'NewCo' order by stage_name`);
  assert.deepEqual(n, [{ stage_name: 'Resume Shortlisted', new_status: 'Yes', psm_email: 'psm1@example.com' },
    { stage_name: 'TR1', new_status: 'Selected', psm_email: 'psm1@example.com' }]);
});

test('a company whose format cannot be detected stays off with the reason', async () => {
  const w = await world();
  const ODD = 'odd_sheet_000000000000000000000000000000';
  w.src.add(ODD, [{ title: 'Sheet1', values: [['Name', 'Phone', 'Remarks'], ['A', '9876500002', 'ok']] }]);
  await w.sql(`insert into psm_tracker.companies (id, name, spreadsheet_id) values ('CMP-0009', 'OddCo', $1)`, [ODD]);
  await runSync({ mode: 'quick' });
  const c = (await w.sql(`select enabled, auto_setup from psm_tracker.companies where id = 'CMP-0009'`))[0];
  assert.equal(c.enabled, false);
  assert.match(c.auto_setup, /^FAILED: "Sheet1": Could not detect the sheet format/);
});
