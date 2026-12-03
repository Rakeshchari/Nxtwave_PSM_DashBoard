/**
 * The real demo-sheet layout end to end (made-up people): Main Spreadsheet → company tabs → notifications.
 * Covers: two companies in ONE file (different tabs, picked by gid), a private link reported then corrected in
 * the Main Spreadsheet (followed, no duplicate company), "TR1 Selected, days later MR Rejected" giving exactly one
 * notification each, admin link changes, and the credential-free link reader.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync } from '../src/server/sync';
import { LinkSheetSource, parseCsv } from '../src/server/sheets';
import { expectOk, world } from './helpers';

const MAIN = 'real_main_sheet_00000000000000000000000';
const FILE = 'real_company_file_000000000000000000000';  // Rapyuta's company sheet
const QFILE = 'real_quantacus_file_00000000000000000000'; // quantacus.ai's company sheet
const PRIVATE = 'real_private_file_000000000000000000000';
const link = (id: string, gid = '0') => `https://docs.google.com/spreadsheets/d/${id}/edit?gid=${gid}#gid=${gid}`;

const MAIN_HEADER = ['Company Name', 'Role', 'JOB ID', 'CRP Month', 'Internal sheet Link', 'Company Sheet Link'];
const main = (quantacusLink: string, extra: string[][] = []) => [MAIN_HEADER,
  ['Rapyuta Robotics', 'Robotics System Engineer', 'job-rr', 'Dec', '', link(FILE, '0')],
  ['quantacus.ai', 'Backend Engineer Intern', 'job-q', 'Dec', '', quantacusLink], ...extra];

const HEADER = ['Full Name', 'Mobile Number', 'Email Id', 'Resume', 'Resume Shortlisted', 'TR Round 1', 'MR Round', 'HR Round', 'Final Status ', 'Reason for Selection/Rejection'];
const rapyuta = [HEADER,
  ['Outsider One', '6000000001', '', '', '', '', '', '', '', ''],
  ['Rakesh Pool A', '9876500001', '', '', 'Yes', 'Selected', '', '', '', ''],
  ['Rakesh Pool B', '9876500002', '', '', 'No', 'Rejected', '', '', '', '']];
const quantacus = (mr = '') => [HEADER,
  ['Outsider One', '6000000001', '', '', '', '', '', '', '', ''],
  ['Prachi', '9876500003', '', '', 'Yes', 'Selected', mr, '', '', '']];

async function setup() {
  const w = await world();
  await w.sql(`delete from psm_tracker.companies`);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('main_spreadsheet_id', $1), ('main_sheet_name', 'Sheet1')`, [MAIN]);
  w.src.add(MAIN, [{ title: 'Sheet1', values: main(link(PRIVATE)) }]);
  w.src.add(FILE, [{ title: 'Sheet1', values: rapyuta }]);
  w.src.add(QFILE, [{ title: 'quantacus.ai', values: quantacus() }]);
  return w;
}
const prachiNotes = (w: any) => w.sql(`select stage_name, new_status from psm_tracker.notifications where mobile = '9876500003' order by created_at, stage_name`);

test('real layout: a private link is reported, corrected in the Main sheet, then followed without a duplicate company', async () => {
  const w = await setup();
  const r1 = await runSync({ mode: 'quick' });
  const cos = await w.sql(`select id, name, sheet_name, enabled from psm_tracker.companies order by id`);
  assert.deepEqual(cos.map((c) => [c.name, c.sheet_name, c.enabled]), [['Rapyuta Robotics', 'Sheet1', true]]);
  assert.ok(r1.setupErrors.some((e) => /quantacus\.ai: .*not shared/.test(e)), JSON.stringify(r1.setupErrors));
  // Rapyuta: only the 2 pool candidates are tracked, the outsider is ignored
  assert.deepEqual((await w.sql(`select distinct mobile from psm_tracker.snapshots order by mobile`)).map((x) => x.mobile), ['9876500001', '9876500002']);

  // The ISE corrects the link in the Main sheet
  w.at(10); w.edit(MAIN, 'Sheet1', main(link(QFILE, '0')));
  await runSync({ mode: 'full' });
  const after = await w.sql(`select id, spreadsheet_id, sheet_name, enabled from psm_tracker.companies order by id`);
  assert.deepEqual(after.map((c) => [c.spreadsheet_id, c.sheet_name, c.enabled]), [[FILE, 'Sheet1', true], [QFILE, 'quantacus.ai', true]]);
  assert.deepEqual(await prachiNotes(w), [{ stage_name: 'Resume Shortlisted', new_status: 'Yes' }, { stage_name: 'TR1', new_status: 'Selected' }]);
  await runSync({ mode: 'full' });
  assert.equal((await w.sql(`select id from psm_tracker.companies`)).length, 2, 'no duplicate company');
  assert.equal((await w.sql(`select * from psm_tracker.snapshots where mobile = '6000000001'`)).length, 0, 'outsider never stored');
});

test('Prachi: TR1 Selected → checks for 4 days (no repeats) → MR Rejected → exactly one new notification, TR1 kept', async () => {
  const w = await setup();
  w.edit(MAIN, 'Sheet1', main(link(QFILE, '0')));
  await runSync({ mode: 'quick' });
  assert.deepEqual(await prachiNotes(w), [{ stage_name: 'Resume Shortlisted', new_status: 'Yes' }, { stage_name: 'TR1', new_status: 'Selected' }]);

  for (let day = 1; day <= 4; day++) {           // quick checks every day plus the daily full check
    w.at(day * 24 * 60); await runSync({ mode: 'quick' }); await runSync({ mode: 'full' });
  }
  assert.equal((await prachiNotes(w)).length, 2, 'TR1 Selected notified once, not every day');

  w.at(5 * 24 * 60); w.edit(QFILE, 'quantacus.ai', quantacus('Rejected'));
  w.at(5 * 24 * 60 + 1);
  const r = await runSync({ mode: 'quick' });
  assert.equal(r.companies.find((c) => c.companyName === 'quantacus.ai')?.notifications, 1);
  const all = await prachiNotes(w);
  assert.equal(all.length, 3);
  assert.match(all[2].stage_name, /^MR/);
  assert.equal(all[2].new_status, 'Rejected');
  const n = (await w.sql(`select psm_email from psm_tracker.notifications where mobile = '9876500003'`)).map((x) => x.psm_email);
  assert.deepEqual(n, ['psm2@example.com', 'psm2@example.com', 'psm2@example.com'], 'owner by mobile');

  // history still shows every stage
  const snap = await w.sql(`select stage_status from psm_tracker.snapshots where mobile = '9876500003'`);
  const byStage = JSON.parse(snap[0].stage_status);
  assert.equal(byStage['TR1'], 'Selected');
  assert.equal(byStage[all[2].stage_name], 'Rejected');
  const hist = await expectOk(w.api('psm2@example.com', 'GET', 'history?mobile=9876500003'));
  assert.match(JSON.stringify(hist), /TR1[^]*Selected/);
  assert.match(JSON.stringify(hist), /Rejected/);

  w.at(6 * 24 * 60); await runSync({ mode: 'full' });
  assert.equal((await prachiNotes(w)).length, 3, 'no repeat of the MR notification');
});

test('admin changes a company link: set up again on the new sheet', async () => {
  const w = await setup();
  await w.sql(`insert into psm_tracker.companies (id, name, role, job_id, spreadsheet_id) values ('CMP-0050', 'quantacus.ai', 'Backend', 'job-q', $1)`, [PRIVATE]);
  await runSync({ mode: 'quick' });
  const q = 'CMP-0050';
  assert.match((await w.sql(`select auto_setup from psm_tracker.companies where id = $1`, [q]))[0].auto_setup, /^FAILED: .*not shared/);
  await expectOk(w.api('admin@example.com', 'PATCH', `admin/companies/${q}`, { link: link(QFILE, '0') }));
  w.at(5);
  await runSync({ mode: 'quick' });
  const c = (await w.sql(`select spreadsheet_id, sheet_name, enabled from psm_tracker.companies where id = $1`, [q]))[0];
  assert.deepEqual([c.spreadsheet_id, c.sheet_name, c.enabled], [QFILE, 'quantacus.ai', true]);
  assert.equal((await prachiNotes(w)).length, 2);
  // PSMs cannot change links
  const denied = await w.api('psm1@example.com', 'PATCH', `admin/companies/${q}`, { link: link(PRIVATE) });
  assert.equal(denied.status, 403);
});

test('link reader: tabs, CSV, content-hash change detection, private sheets refused, one fetch per check', async () => {
  let content = 'Name,Mobile\n"Doe, Jane",9876500001\n';
  let calls = 0, t = Date.parse('2026-11-26T03:30:00Z');
  const fake = (async (url: string) => {
    calls++;
    const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html' } });
    if (url.includes('PRIVATE')) return url.includes('/export?') ? html('sign in', 401) : html('sign in', 401);
    if (url.endsWith('/htmlview')) return html('items.push({name: "Sheet1", pageUrl: "x", gid: "0",initialSheet: true}); items.push({name: "Q\\x27s tab", pageUrl: "y", gid: "77",initialSheet: false});');
    return new Response(url.includes('gid=77') ? 'a\n1\n' : content, { headers: { 'content-type': 'text/csv' } });
  }) as unknown as typeof fetch;
  const s = new LinkSheetSource(20_000, fake);
  s.clock = () => new Date(t);
  assert.deepEqual(await s.tabs('FILE'), [{ title: 'Sheet1', sheetId: '0' }, { title: "Q's tab", sheetId: '77' }]);
  assert.deepEqual(await s.values('FILE', 'Sheet1'), [['Name', 'Mobile'], ['Doe, Jane', '9876500001']]);
  const m1 = await s.modifiedAt('FILE');
  assert.equal(calls, 3, 'one htmlview + one CSV per tab, then cached');

  t += 60_000; // next check, nothing edited → same "modified" time
  assert.equal(await s.modifiedAt('FILE'), m1);
  t += 60_000; content += 'Prachi,9876500003\n'; // edited
  const m3 = await s.modifiedAt('FILE');
  assert.ok(m3 > m1, `${m3} > ${m1}`);
  await assert.rejects(s.tabs('PRIVATE'), /not shared as "Anyone with the link/);
  assert.deepEqual(parseCsv('a,"b ""c""",\r\n1,2,3'), [['a', 'b "c"', ''], ['1', '2', '3']]);
});

test('admin dashboard lists companies that could not be set up (never synced), PSMs do not get admin data', async () => {
  const w = await setup();
  await w.sql(`insert into psm_tracker.companies (id, name, role, job_id, spreadsheet_id) values ('CMP-0050', 'quantacus.ai', 'Backend', 'job-q', $1)`, [PRIVATE]);
  await runSync({ mode: 'quick' });
  const d = await expectOk(w.api('admin@example.com', 'GET', 'dashboard'));
  assert.deepEqual(d.admin.setupFailures.map((f: any) => f.company), ['quantacus.ai']);
  assert.match(d.admin.setupFailures[0].reason, /not shared/);
  const p = await expectOk(w.api('psm1@example.com', 'GET', 'dashboard'));
  assert.equal(p.admin?.setupFailures, undefined);
});
