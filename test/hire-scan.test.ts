/** The hire scan: every company sheet of every month, pool candidates only, read-only, quota-friendly. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findHires, hireScanStatus, scanHires } from '../src/server/hired-scan';
import { hiredList } from '../src/server/hired';
import { formatTimestamp } from '../src/core';
import { expectOk, world } from './helpers';

const S1 = 'oldcompany_sheet_one_0000000000000000000';
const S2 = 'oldcompany_sheet_two_0000000000000000000';
const HEAD = ['Name', 'Mobile Number', 'Alternate Mobile', 'TR1', 'Final Status'];

test('findHires: finds the header, the mobile and the final-status columns; ignores outsiders and non-hires', () => {
  const pool = new Set(['9876500001', '9876500002']);
  const values = [['Company X tracker'], HEAD,
    ['Rakesh', '98765 00001', '9999999999', 'Selected', 'Hired'],
    ['Suresh', '9876500002', '', 'Selected', 'Rejected'],
    ['Outsider', '9000000009', '', 'Selected', 'Hired']];
  assert.deepEqual(findHires(values, pool), [{ mobile: '9876500001', status: 'Hired', row: 3 }]);
  assert.deepEqual(findHires([['Name', 'Notes'], ['x', 'Hired']], pool), [], 'no mobile column: nothing to match');
});

async function setup() {
  const w = await world();
  const add = (key: string, company: string, id: string, month: string) => w.sql(
    `insert into psm_tracker.crp_companies (key, row_no, company, role, job_id, month, links) values ($1, 5, $2, 'SDE', $3, $4, $5)`,
    [key, company, 'J-' + key, month, JSON.stringify({ company: `https://docs.google.com/spreadsheets/d/${id}/edit` })]);
  await add('c1', 'Old Company One', S1, 'Aug');
  await add('c2', 'Old Company Two', S2, 'Oct');
  w.src.add(S1, [{ title: 'Batch 1', values: [HEAD, ['Rakesh', '9876500001', '', 'Selected', 'Hired'], ['Outsider', '9000000009', '', 'Selected', 'Hired']] }]);
  w.src.add(S2, [{ title: 'Batch 1', values: [HEAD, ['Rahul', '9876500003', '', 'Selected', 'Offer pending']] }]);
  return w;
}

test('first pass is history; a hire found later notifies the PSM once; sheets are never written', async () => {
  const w = await setup();
  const a = await scanHires({ src: w.src });
  assert.equal(a.scanned, 2);
  assert.equal(a.found, 1);
  assert.deepEqual((await hiredList({ scope: 'psm1@example.com' })).map((h) => [h.name, h.company, h.source]), [['Rakesh', 'Old Company One', 'scan']]);
  assert.deepEqual(await w.sql(`select * from psm_tracker.notifications where type = 'HIRED'`), [], 'the first full pass is silent');
  assert.equal((await hireScanStatus()).firstPassDone, true);

  assert.equal((await scanHires({ src: w.src })).scanned, 0, 'nothing is due again within a day');
  w.src.edit(S2, 'Batch 1', [HEAD, ['Rahul', '9876500003', '', 'Selected', 'Hired']]);
  w.at(25 * 60);
  const b = await scanHires({ src: w.src });
  assert.equal(b.found, 1);
  const n = await w.sql(`select psm_email, company_name, message from psm_tracker.notifications where type = 'HIRED'`);
  assert.deepEqual(n.map((x) => [x.psm_email, x.company_name]), [['psm2@example.com', 'Old Company Two']]);
  assert.equal((await scanHires({ src: w.src })).found, 0);
  assert.equal((await w.sql(`select * from psm_tracker.notifications where type = 'HIRED'`)).length, 1, 'never twice');
  assert.equal(w.src.writes.length, 0);
});

test('reads per run are limited, and the hired list reaches the dashboard, scoped to the owner', async () => {
  const w = await setup();
  const part = await scanHires({ src: w.src, maxReads: 2 });
  assert.equal(part.scanned, 1);
  assert.equal(part.stoppedBy, 'reads');
  assert.equal(part.remaining, 1);
  assert.equal((await hireScanStatus()).firstPassDone, false);
  await scanHires({ src: w.src, maxReads: 20 });

  const mine = await expectOk(w.api('psm1@example.com', 'GET', 'dashboard'));
  assert.deepEqual(mine.hires.map((h: any) => [h.name, h.company]), [['Rakesh', 'Old Company One']]);
  const other = await expectOk(w.api('psm2@example.com', 'GET', 'dashboard'));
  assert.deepEqual(other.hires, []);
  const h = await expectOk(w.api('psm1@example.com', 'GET', 'history?mobile=9876500001'));
  assert.deepEqual(h.hired.map((x: any) => x.company), ['Old Company One']);
  const pool = (await expectOk(w.api('psm1@example.com', 'GET', 'pool'))).candidates;
  assert.deepEqual(pool.find((c: any) => c.mobile === '9876500001').hiredAt, ['Old Company One']);
  assert.equal((await w.api('psm1@example.com', 'POST', 'admin/hires')).status, 403);
  assert.equal((await expectOk(w.api('admin@example.com', 'GET', 'admin/hires'))).sheets, 2);
});

test('findAllHires: includes people outside every pool and reads their name', async () => {
  const { findAllHires } = await import('../src/server/hired-scan');
  assert.deepEqual(findAllHires([HEAD, ['Rakesh', '9876500001', '', 'Selected', 'Hired'], ['Outsider', '9000000009', '', 'Selected', 'Joined'], ['No', '9000000008', '', '', 'Rejected']])
    .map((h) => [h.name, h.mobile]), [['Rakesh', '9876500001'], ['Outsider', '9000000009']]);
});

test('a company in progress is checked every run: a hire nobody owns reaches the ISE follower, an unchanged sheet is not re-read, sheets stay unwritten', async () => {
  const w = await world();
  const S3 = 'inprogress_company_sheet_000000000000000';
  await w.sql(`update psm_tracker.users set pc_names = 'Akanksha' where email = 'psm3@example.com'`);
  await w.sql(`insert into psm_tracker.crp_companies (key, row_no, company, role, job_id, month, stage, ise, links) values ('c3', 5, 'Calix', 'Business Analyst', 'J-c3', 'Dec', 'Interview in progress', 'Akanksha', $1)`,
    [JSON.stringify({ company: `https://docs.google.com/spreadsheets/d/${S3}/edit` })]);
  w.src.add(S3, [{ title: 'JD-1', values: [HEAD, ['Loghashri', '9361354678', '', 'Selected', 'Selected']] }], new Date('2026-11-26T03:30:00Z'));

  await scanHires({ src: w.src });                       // first pass: history, silent
  assert.deepEqual(await w.sql(`select * from psm_tracker.notifications where type = 'HIRED'`), []);

  const reads = w.src.reads[S3];
  assert.equal((await scanHires({ src: w.src })).scanned, 0, 'unchanged: only the cheap modified-time check');
  assert.equal(w.src.reads[S3], reads, 'its tabs were not read again');

  w.src.edit(S3, 'JD-1', [HEAD, ['Loghashri', '9361354678', '', 'Selected', 'Hired']], new Date('2026-11-26T03:34:00Z'));
  const r = await scanHires({ src: w.src });               // minutes later, not a day later
  assert.equal(r.found, 1);
  const n = await w.sql(`select psm_email, company_name, candidate_name, message from psm_tracker.notifications where type = 'HIRED'`);
  assert.deepEqual(n.map((x) => [x.psm_email, x.company_name, x.candidate_name]), [['psm3@example.com', 'Calix', 'Loghashri']]);

  assert.equal((await scanHires({ src: w.src })).found, 0);
  assert.equal((await w.sql(`select * from psm_tracker.notifications where type = 'HIRED'`)).length, 1, 'never twice');
  assert.equal(w.src.writes.length, 0);
});

test('catch-up: a hire already on record with no alert reaches the ISE follower once, for a recently changed company only', async () => {
  const w = await world();
  const NEW = 'recent_company_sheet_0000000000000000000', OLD = 'stale_company_sheet_00000000000000000000';
  await w.sql(`update psm_tracker.users set pc_names = 'Akanksha' where email = 'psm3@example.com'`);
  const now = formatTimestamp();
  const add = (key: string, id: string, cols: string, changed: string) => w.sql(
    `insert into psm_tracker.crp_companies (key, row_no, company, role, job_id, month, stage, ise, links, changed_at, changed_cols) values ($1, 5, $2, 'BA', $3, 'Dec', 'Interview Done', 'Akanksha', $4, $5, $6)`,
    [key, key === 'n' ? 'Calix' : 'Stale Co', 'J-' + key, JSON.stringify({ company: `https://docs.google.com/spreadsheets/d/${id}/edit` }), changed, cols]);
  await add('n', NEW, 'Final Status', now);
  await add('o', OLD, 'Final Status', '2026-01-01 10:00:00');
  w.src.add(NEW, [{ title: 'JD-1', values: [HEAD, ['Loghashri', '9361354678', '', 'Selected', 'Hired']] }]);
  w.src.add(OLD, [{ title: 'JD-1', values: [HEAD, ['Someone', '9361354679', '', 'Selected', 'Hired']] }]);
  await w.sql(`insert into psm_tracker.candidates (code, name, mobile, psm_email, active) values ('CAND-0209', 'Loghashri C', '9361354678', null, true), ('CAND-0210', 'Someone', '9361354679', null, true)`);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('hire_scan_baseline', '1') on conflict (key) do update set value = '1'`);
  for (const [m, s, c] of [['9361354678', NEW, 'Calix'], ['9361354679', OLD, 'Stale Co']])
    await w.sql(`insert into psm_tracker.hires (mobile, sheet_id, company, role, tab, status, found_at) values ($1,$2,$3,'BA','JD-1','Hired',$4)`, [m, s, c, now]);
  await w.sql(`insert into psm_tracker.hire_scan (sheet_id, company, scanned_at, tabs, hires, error) values ($1,'Calix',$3,1,1,''), ($2,'Stale Co',$3,1,1,'')`, [NEW, OLD, now]);

  await scanHires({ src: w.src });
  const n = await w.sql(`select psm_email, company_name from psm_tracker.notifications where type = 'HIRED'`);
  assert.deepEqual(n.map((x) => [x.psm_email, x.company_name]), [['psm3@example.com', 'Calix']], 'only the recently changed company is caught up');
  await scanHires({ src: w.src });
  assert.equal((await w.sql(`select * from psm_tracker.notifications where type = 'HIRED'`)).length, 1, 'never twice');
  assert.equal(w.src.writes.length, 0);
});

test('hired list: a hire at a company whose ISE I follow shows for me (labelled, with its month), also when nobody owns the candidate', async () => {
  const w = await world();
  const SH = 'followed_company_sheet_00000000000000000';
  await w.sql(`update psm_tracker.users set pc_names = 'Akanksha' where email = 'psm3@example.com'`);
  await w.sql(`insert into psm_tracker.crp_companies (key, row_no, company, role, job_id, month, ise, links) values ('k', 5, 'Calix', 'Business Analyst', 'J-k', 'Dec', 'Akanksha', $1)`,
    [JSON.stringify({ company: `https://docs.google.com/spreadsheets/d/${SH}/edit` })]);
  await w.sql(`insert into psm_tracker.candidates (code, name, mobile, psm_email, active) values ('CAND-0209', 'Loghashri C', '9361354678', null, true)`);
  await w.sql(`insert into psm_tracker.hires (mobile, sheet_id, company, role, tab, status, found_at) values ('9361354678', $1, 'Calix', 'Business Analyst', 'JD-1', 'Hired', '2026-12-24 11:22:35')`, [SH]);

  const mine = await hiredList({ scope: 'psm3@example.com', followed: true });
  assert.deepEqual(mine.map((h) => [h.name, h.company, h.month, h.mine]), [['Loghashri C', 'Calix', 'Dec', false]]);
  assert.deepEqual(await hiredList({ scope: 'psm3@example.com' }), [], 'without following, an unowned candidate is not mine');
  assert.deepEqual(await hiredList({ scope: 'psm1@example.com', followed: true }), [], 'a PSM who does not follow this ISE sees nothing');
  assert.equal((await hiredList({ scope: null })).length, 1, 'the team view sees everyone');
});

test('a company the Main sheet just marked finished is read at once and everyone hired there is alerted, even if the sheet was never seen', async () => {
  const w = await world();
  const SH = 'finished_company_sheet_00000000000000000';
  await w.sql(`update psm_tracker.users set pc_names = 'Akanksha' where email = 'psm3@example.com'`);
  const now = formatTimestamp();
  await w.sql(`insert into psm_tracker.crp_companies (key, row_no, company, role, job_id, month, stage, ise, links, changed_at, changed_cols) values ('f', 5, 'Calix', 'BA', 'J-f', 'Oct', 'Interview Done', 'Akanksha', $1, $2, 'ID Status')`,
    [JSON.stringify({ company: `https://docs.google.com/spreadsheets/d/${SH}/edit` }), now]);
  w.src.add(SH, [{ title: 'JD-1', values: [HEAD, ['Loghashri', '9361354678', '', 'Selected', 'Hired']] }]);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('hire_scan_baseline', '1') on conflict (key) do update set value = '1'`);
  await w.sql(`insert into psm_tracker.hire_scan (sheet_id, company, scanned_at, tabs, hires, error) values ($1,'Calix','2026-12-20 10:00:00',1,0,'')`, [SH]); // read before the change
  await scanHires({ src: w.src });
  assert.deepEqual((await w.sql(`select psm_email, company_name from psm_tracker.notifications where type = 'HIRED'`)).map((x) => [x.psm_email, x.company_name]), [['psm3@example.com', 'Calix']]);
  assert.equal((await scanHires({ src: w.src })).found, 0, 'read once, not again');
  assert.equal(w.src.writes.length, 0);
});

test('a hire is filed under the month the status last changed, not the month the company started', async () => {
  const w = await world();
  const A = 'calix_like_sheet_000000000000000000000', B = 'old_company_sheet_00000000000000000000';
  const add = (key: string, id: string, month: string, changedAt: string, cols: string) => w.sql(
    `insert into psm_tracker.crp_companies (key, row_no, company, role, job_id, month, ise, links, changed_at, changed_cols) values ($1, 5, $2, 'BA', $3, $4, 'Akanksha', $5, $6, $7)`,
    [key, 'Co ' + key, 'J-' + key, month, JSON.stringify({ company: `https://docs.google.com/spreadsheets/d/${id}/edit` }), changedAt, cols]);
  await add('a', A, 'Oct', '2026-12-23 18:59:47', 'Current Stage of Interview, Final Status');   // started Oct, finished Dec
  await add('b', B, 'Jul', '2026-12-23 18:59:47', 'Openings');                                    // changed, but not its status
  await w.sql(`insert into psm_tracker.candidates (code, name, mobile, psm_email, active) values ('C1', 'Loghashri C', '9361354678', null, true), ('C2', 'Old Hire', '9361354679', null, true)`);
  for (const [m, s, c] of [['9361354678', A, 'Co a'], ['9361354679', B, 'Co b']])
    await w.sql(`insert into psm_tracker.hires (mobile, sheet_id, company, role, tab, status, found_at) values ($1,$2,$3,'BA','JD-1','Hired','2026-12-24 11:22:35')`, [m, s, c]);
  const rows = await hiredList({ scope: null });
  assert.deepEqual(rows.map((h) => [h.company, h.month]).sort(), [['Co a', 'Dec'], ['Co b', 'Jul']]);
});
