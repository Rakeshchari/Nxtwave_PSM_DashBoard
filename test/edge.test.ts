/**
 * Edge cases end to end (runSync + the API), with made-up people and numbers only.
 * Covers: mobile formats, status text variations, duplicates, deleted/re-added rows, layout changes,
 * pool changes, unreachable sheets, Main-Spreadsheet quirks, concurrency, API access edges, and the link reader.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync } from '../src/server/sync';
import { LinkSheetSource, parseCsv } from '../src/server/sheets';
import { A, B, HEADER_A, expectOk, world } from './helpers';

type W = Awaited<ReturnType<typeof world>>;

/** Notifications of one candidate (default: Company A only — Rakesh is also in Company B). */
const notes = (w: W, mobile: string, company: string | null = 'Company A') => w.sql(
  `select type, stage_name, previous_status, new_status, psm_email, company_name from psm_tracker.notifications
    where mobile = $1 ${company ? 'and company_name = $2' : ''} order by created_at, stage_name`, company ? [mobile, company] : [mobile]);
const events = (w: W, mobile: string, company = 'CMP-0001') => w.sql(
  `select event_type, stage_name, previous_status, new_status from psm_tracker.activity_log
    where mobile = $1 and company_id = $2 order by detected_at, event_type, stage_name`, [mobile, company]);
const snapStages = async (w: W, mobile: string, company = 'CMP-0001') => {
  const r = await w.sql(`select stage_status, source_present from psm_tracker.snapshots where mobile = $1 and company_id = $2`, [mobile, company]);
  return r[0] ? { stages: JSON.parse(r[0].stage_status), present: r[0].source_present } : null;
};
const counts = async (w: W) => [(await w.sql(`select event_id from psm_tracker.activity_log`)).length,
  (await w.sql(`select id from psm_tracker.notifications`)).length, (await w.sql(`select application_id from psm_tracker.snapshots`)).length];

/** Edits Company A (header + rows) at minute `t`, then runs a check one minute later. */
function stepper(w: W, mode: 'quick' | 'full' = 'full') {
  let t = 0;
  return async (values: any[][], tab = 'Tracker', id = A) => {
    t += 10; w.at(t); w.edit(id, tab, values); w.at(t + 1);
    return runSync({ mode });
  };
}
const rowA = (name: string, mobile: string | number, screening = '', tr1 = '', tr2 = '') => [name, mobile, screening, tr1, tr2];

// ================================================================== mobile formats
test('mobile formats in a company sheet all match the pool owner; invalid ones are skipped without failing', async () => {
  const w = await world();
  for (let i = 7; i <= 9; i++) {
    await w.sql(`insert into psm_tracker.candidates (code, name, mobile, psm_email, active) values ($1, $2, $3, 'psm1@example.com', true)`,
      [`CAND-00${10 + i}`, `Extra ${i}`, `987650000${i}`]);
  }
  w.edit(A, 'Tracker', [HEADER_A,
    rowA('Rakesh', '+91 98765 00001', 'Selected'),
    rowA('Suresh', '098765 00002', 'Selected'),
    rowA('Rahul', '91-9876500003', 'Selected'),
    rowA('Priya', 9876500004, 'Selected'),                 // numeric cell
    rowA('Kiran', '9876500005.0', 'Selected'),             // went through a float
    rowA('Sai', ' 98765\n00006 ', 'Selected'),             // spaces + newline inside the cell
    rowA('Extra 7', 919876500007, 'Selected'),             // numeric with country code
    rowA('Extra 8', '9876500008 / 9000000000', 'Selected'), // two numbers: the first is used (warning)
    rowA('Extra 9', '9.876500009E+09', 'Selected'),        // scientific text: digits are lost → skipped (warning)
    rowA('No mobile', '', 'Selected'),
    rowA('Junk', 'call me', 'Selected'),
    rowA('Short', '12345', 'Selected'),
    rowA('Abroad', '+44 20 7946 0000', 'Selected'),        // valid international, not in the pool → ignored
  ]);
  const r = await runSync({ mode: 'full' });
  const a = r.companies.find((c) => c.companyId === 'CMP-0001')!;
  assert.equal(a.status, 'SUCCESS_WITH_WARNINGS');
  assert.equal(a.records, 8);
  assert.equal(a.ignored, 1);
  assert.ok(a.warnings.some((x) => /several numbers/.test(x)));
  assert.ok(a.warnings.some((x) => /invalid mobile "9\.876500009E\+09"/.test(x)));
  assert.ok(a.warnings.some((x) => /missing mobile/.test(x)));
  const got = await w.sql(`select mobile, psm_email from psm_tracker.notifications where company_name = 'Company A' order by mobile`);
  assert.deepEqual(got, [
    { mobile: '9876500001', psm_email: 'psm1@example.com' }, { mobile: '9876500002', psm_email: 'psm1@example.com' },
    { mobile: '9876500003', psm_email: 'psm2@example.com' }, { mobile: '9876500004', psm_email: 'psm2@example.com' },
    { mobile: '9876500005', psm_email: 'psm3@example.com' }, { mobile: '9876500006', psm_email: 'psm3@example.com' },
    { mobile: '9876500007', psm_email: 'psm1@example.com' }, { mobile: '9876500008', psm_email: 'psm1@example.com' }]);
  assert.equal((await w.sql(`select * from psm_tracker.snapshots where mobile like '+%'`)).length, 0);

  // The ISE retypes the numbers in another format: same candidates, nothing new.
  const before = await counts(w);
  w.at(30); w.edit(A, 'Tracker', [HEADER_A, rowA('Rakesh', '9876500001', 'Selected'), rowA('Suresh', '+919876500002', 'Selected'),
    rowA('Rahul', '9876500003', 'Selected'), rowA('Priya', '98765 00004', 'Selected'), rowA('Kiran', 9876500005, 'Selected'),
    rowA('Sai', '9876500006', 'Selected'), rowA('Extra 7', '9876500007', 'Selected'), rowA('Extra 8', '9876500008', 'Selected')]);
  await runSync({ mode: 'full' });
  assert.deepEqual(await counts(w), before);
});

// ================================================================== status text
test('status text: case and spaces are ignored; changed and changed back notifies each real change once', async () => {
  const w = await world();
  const step = stepper(w);
  const R = '9876500001';
  await step([HEADER_A, rowA('Rakesh', R, 'Selected')]);
  await step([HEADER_A, rowA('Rakesh', R, ' SELECTED ')]);
  await step([HEADER_A, rowA('Rakesh', R, 'selected')]);
  assert.equal((await notes(w, R)).length, 1, 'case/space variations are the same status');

  await step([HEADER_A, rowA('Rakesh', R, 'Rejected')]);
  await step([HEADER_A, rowA('Rakesh', R, 'Selected')]);
  await step([HEADER_A, rowA('Rakesh', R, 'Selected')]);
  assert.deepEqual((await notes(w, R)).map((n) => [n.previous_status, n.new_status]),
    [['', 'Selected'], ['selected', 'Rejected'], ['Rejected', 'Selected']]); // the sheet's latest text is shown
});

test('status cleared then restored: logged as STATUS_CLEARED / STATUS_RESTORED, never re-notified', async () => {
  const w = await world();
  const step = stepper(w);
  const R = '9876500001';
  await step([HEADER_A, rowA('Rakesh', R, 'Selected', 'Selected')]);
  assert.equal((await notes(w, R)).length, 2);
  await step([HEADER_A, rowA('Rakesh', R, 'Selected', '')]);     // TR1 erased
  for (let i = 0; i < 3; i++) await step([HEADER_A, rowA('Rakesh', R, 'Selected', '')]);
  await step([HEADER_A, rowA('Rakesh', R, 'Selected', 'selected')]); // restored (other case)
  assert.equal((await notes(w, R)).length, 2, 'no fresh notification for a restored status');
  const ev = (await events(w, R)).filter((e) => e.stage_name === 'TR1').map((e) => e.event_type);
  assert.deepEqual(ev, ['STAGE_CHANGE', 'STATUS_CLEARED', 'STATUS_RESTORED']);
  assert.equal((await snapStages(w, R))!.stages.TR1, 'selected');

  // Cleared, then a DIFFERENT value: that is a real change and is notified.
  await step([HEADER_A, rowA('Rakesh', R, 'Selected', '')]);
  await step([HEADER_A, rowA('Rakesh', R, 'Selected', 'Rejected')]);
  const n = await notes(w, R);
  assert.equal(n.length, 3);
  assert.deepEqual([n[2].stage_name, n[2].previous_status, n[2].new_status], ['TR1', '', 'Rejected']);
});

test('status decorated with an emoji/punctuation counts as different text (documented): one notification per edit, never repeated', async () => {
  const w = await world();
  const step = stepper(w);
  const R = '9876500001';
  await step([HEADER_A, rowA('Rakesh', R, 'Selected')]);
  await step([HEADER_A, rowA('Rakesh', R, 'Selected ✅')]);
  for (let i = 0; i < 3; i++) await step([HEADER_A, rowA('Rakesh', R, 'Selected ✅')]);
  assert.deepEqual((await notes(w, R)).map((n) => n.new_status), ['Selected', 'Selected ✅']);
});

// ================================================================== duplicates / several companies
test('the same candidate twice in one sheet: the first row is used, with a warning, and nothing flaps', async () => {
  const w = await world();
  const step = stepper(w);
  const R = '9876500001';
  let r = await step([HEADER_A, rowA('Rakesh', R, 'Selected'), rowA('Rakesh again', '+91 98765 00001', 'Rejected')]);
  assert.ok(r.companies[0].warnings.some((x) => /already on row 2/.test(x)));
  for (let i = 0; i < 3; i++) r = await step([HEADER_A, rowA('Rakesh', R, 'Selected'), rowA('Rakesh again', '+91 98765 00001', 'Rejected')]);
  assert.deepEqual((await notes(w, R)).map((n) => n.new_status), ['Selected']);
  assert.equal((await w.sql(`select * from psm_tracker.snapshots where mobile = $1 and company_id = 'CMP-0001'`, [R])).length, 1);
});

test('the same candidate in two companies, and two companies in one file (two tabs): separate histories', async () => {
  const w = await world();
  const TWO = 'two_tabs_file_000000000000000000000000';
  w.src.add(TWO, [{ title: 'Alpha', values: [HEADER_A, rowA('Rakesh', '9876500001', 'Selected', 'Selected')] },
    { title: 'Beta', values: [HEADER_A, rowA('Rakesh', '9876500001', 'Rejected')] }]);
  await w.sql(`insert into psm_tracker.companies (id, name, role, job_id, spreadsheet_id, sheet_name, source_type, enabled)
               values ('CMP-0003', 'Alpha Co', 'SDE', 'JOB-AL', $1, 'Alpha', 'MULTI_STAGE', true),
                      ('CMP-0004', 'Beta Co', 'SDE', 'JOB-BE', $1, 'Beta', 'MULTI_STAGE', true)`, [TWO]);
  await runSync({ mode: 'full' });
  const n = await w.sql(`select company_name, stage_name, new_status from psm_tracker.notifications where mobile = '9876500001'
                          and company_name in ('Alpha Co', 'Beta Co') order by company_name, stage_name`);
  assert.deepEqual(n.map((x) => [x.company_name, x.stage_name, x.new_status]),
    [['Alpha Co', 'Screening', 'Selected'], ['Alpha Co', 'TR1', 'Selected'], ['Beta Co', 'Screening', 'Rejected']]);
  w.at(10); w.src.edit(TWO, 'Beta', [HEADER_A, rowA('Rakesh', '9876500001', 'Selected')]); w.at(11);
  await runSync({ mode: 'quick' });
  assert.deepEqual((await snapStages(w, '9876500001', 'CMP-0003'))!.stages, { Screening: 'Selected', TR1: 'Selected', TR2: '' });
  assert.deepEqual((await snapStages(w, '9876500001', 'CMP-0004'))!.stages, { Screening: 'Selected', TR1: '', TR2: '' });
  const h = await expectOk(w.api('psm1@example.com', 'GET', 'history?mobile=9876500001'));
  assert.deepEqual(h.applications.map((a: any) => a.company).sort(), ['Alpha Co', 'Beta Co', 'Company A', 'Company B']);
});

// ================================================================== rows and layout
test('row deleted then re-added: logged, stages kept while absent, no repeated notification', async () => {
  const w = await world();
  const step = stepper(w);
  const R = '9876500001';
  await step([HEADER_A, rowA('Rakesh', R, 'Selected', 'Selected'), rowA('Rahul', '9876500003', 'Selected')]);
  await step([HEADER_A, rowA('Rahul', '9876500003', 'Selected')]);
  assert.deepEqual(await snapStages(w, R), { stages: { Screening: 'Selected', TR1: 'Selected', TR2: '' }, present: false });
  const h = await expectOk(w.api('psm1@example.com', 'GET', `history?mobile=${R}`));
  assert.ok(JSON.stringify(h).includes('Selected'), 'history kept while the row is missing');
  await step([HEADER_A, rowA('Rahul', '9876500003', 'Selected'), rowA('Rakesh', R, 'Selected', 'Selected')]);
  assert.equal((await notes(w, R)).length, 2);
  assert.deepEqual((await events(w, R)).map((e) => e.event_type).filter((t) => t !== 'STAGE_CHANGE' && t !== 'NEW_APPLICATION'),
    ['REMOVED_FROM_SHEET', 'REAPPEARED_IN_SHEET']);
  await step([HEADER_A, rowA('Rahul', '9876500003', 'Selected'), rowA('Rakesh', R, 'Selected', 'Selected', 'Selected')]);
  assert.deepEqual((await notes(w, R)).map((n) => n.stage_name), ['Screening', 'TR1', 'TR2']);
});

test('whole sheet emptied: header only → candidates marked absent; no rows at all → company fails; refilled → no duplicates', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const before = (await w.sql(`select id from psm_tracker.notifications`)).length;
  const step = stepper(w);
  let r = await step([HEADER_A]);
  assert.equal(r.companies[0].status, 'SUCCESS');
  assert.equal((await w.sql(`select * from psm_tracker.snapshots where company_id = 'CMP-0001' and source_present = true`)).length, 0);
  r = await step([]);
  assert.equal(r.companies[0].status, 'FAILED');
  assert.match(r.companies[0].errors, /Sheet is empty/);
  await step([['Company A — ISE tracker', '', '', '', ''], HEADER_A, rowA('Rakesh', '98765 00001', 'Selected'),
    rowA('Rahul', '9876500003', 'Selected'), rowA('Kiran', '+919876500005', 'Rejected')]);
  assert.equal((await w.sql(`select id from psm_tracker.notifications`)).length, before);
  assert.equal((await w.sql(`select * from psm_tracker.snapshots where company_id = 'CMP-0001' and source_present = true`)).length, 3);
});

test('sanity guard: a big pool suddenly missing from the sheet is refused, then recovers with no duplicates', async () => {
  const w = await world();
  const step = stepper(w);
  const six = [rowA('Rakesh', '9876500001', 'Selected'), rowA('Suresh', '9876500002', 'Selected'), rowA('Rahul', '9876500003', 'Selected'),
    rowA('Priya', '9876500004', 'Selected'), rowA('Kiran', '9876500005', 'Selected'), rowA('Sai', '9876500006', 'Selected')];
  await step([HEADER_A, ...six]);
  const before = await counts(w);
  const r = await step([HEADER_A, six[0]]);
  assert.equal(r.companies[0].status, 'FAILED');
  assert.match(r.companies[0].errors, /Sanity guard/);
  assert.deepEqual(await counts(w), before);
  await step([HEADER_A, ...six]);
  assert.deepEqual(await counts(w), before);
});

test('layout changes: title rows above the header, columns reordered, a new stage column added mid-way', async () => {
  const w = await world();
  const step = stepper(w);
  const R = '9876500001';
  await step([HEADER_A, rowA('Rakesh', R, 'Selected', 'Selected')]);
  // header pushed down by title rows, and columns reordered
  let r = await step([['ISE tracker'], ['updated daily', ''], [], ['TR2', 'TR1', 'Mobile Number', 'Name', 'Screening'], ['', 'Selected', R, 'Rakesh', 'Selected']]);
  assert.equal(r.companies[0].status, 'SUCCESS');
  assert.equal((await notes(w, R)).length, 2);
  // a new "Assessment" column inserted between Screening and TR1
  r = await step([['Name', 'Mobile Number', 'Screening', 'Assessment', 'TR1', 'TR2'], ['Rakesh', R, 'Selected', 'Cleared', 'Selected', '']]);
  assert.deepEqual((await notes(w, R)).map((n) => n.stage_name), ['Screening', 'TR1', 'Assessment']);
  assert.deepEqual(Object.keys((await snapStages(w, R))!.stages).sort(), ['Assessment', 'Screening', 'TR1', 'TR2']);
});

test('a renamed stage column: its last value is kept, nothing is notified, and renaming it back changes nothing', async () => {
  const w = await world();
  const step = stepper(w);
  const R = '9876500001';
  await step([HEADER_A, rowA('Rakesh', R, 'Selected', 'Selected')]);
  await step([['Name', 'Mobile Number', 'Screening', 'Tech Interview X', 'TR2'], rowA('Rakesh', R, 'Selected', 'Rejected')]);
  assert.equal((await snapStages(w, R))!.stages.TR1, 'Selected');
  await step([HEADER_A, rowA('Rakesh', R, 'Selected', 'Selected')]);
  assert.equal((await notes(w, R)).length, 2);
});

test('a renamed mobile column fails that company cleanly (others still sync); renaming it back recovers with no duplicates', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const before = await counts(w);
  w.at(10); w.edit(A, 'Tracker', [['Name', 'Reach me at', 'Screening', 'TR1', 'TR2'], rowA('Rakesh', '9876500001', 'Selected', 'Selected')]);
  w.edit(B, 'Candidates', [['Candidate Name', 'Phone Number', 'Stage'], ['Priya', '9876500004', 'TR1 Selected']]);
  w.at(11);
  let r = await runSync({ mode: 'quick' });
  assert.deepEqual(r.companies.map((c) => [c.companyId, c.status]), [['CMP-0001', 'FAILED'], ['CMP-0002', 'SUCCESS']]);
  assert.match(r.companies[0].errors, /Header row not found|Mobile_Number/);
  const afterB = await counts(w);
  assert.equal(afterB[1], before[1] + 1, 'Company B change notified');
  w.at(20); w.edit(A, 'Tracker', [['Company A — ISE tracker', '', '', '', ''], HEADER_A, rowA('Rakesh', '98765 00001', 'Selected'),
    rowA('Rahul', '9876500003', 'Selected'), rowA('Kiran', '+919876500005', 'Rejected')]);
  w.at(21);
  r = await runSync({ mode: 'quick' });
  assert.equal(r.companies[0].status, 'SUCCESS');
  assert.equal((await counts(w))[1], afterB[1]);
});

// ================================================================== pool changes
test('added to the pool after statuses already exist: each existing status notified once, then never again', async () => {
  const w = await world();
  const NEW = '9000077777';
  w.edit(A, 'Tracker', [HEADER_A, rowA('Late Joiner', NEW, 'Selected', 'Rejected')]);
  await runSync({ mode: 'quick' });
  assert.equal((await w.sql(`select * from psm_tracker.snapshots where mobile = $1`, [NEW])).length, 0, 'not tracked before joining the pool');
  await expectOk(w.api('psm2@example.com', 'POST', 'pool', { name: 'Late Joiner', mobile: '+91 90000 77777' }));
  for (let i = 1; i <= 3; i++) { w.at(i); await runSync({ mode: 'quick' }); await runSync({ mode: 'full' }); }
  assert.deepEqual((await notes(w, NEW)).map((n) => [n.type, n.stage_name, n.new_status, n.psm_email]),
    [['STAGE_CHANGE', 'Screening', 'Selected', 'psm2@example.com'], ['STAGE_CHANGE', 'TR1', 'Rejected', 'psm2@example.com']]);
});

test('transfer: no re-notification, the new PSM gets future updates and the old notifications, the old PSM keeps nothing', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const R = '9876500001';
  const oldNotes = (await notes(w, R, null)).length;
  assert.ok(oldNotes > 0);
  const id = (await w.sql(`select id from psm_tracker.candidates where mobile = $1`, [R]))[0].id;
  await expectOk(w.api('admin@example.com', 'PATCH', `pool/${id}`, { action: 'transfer', psmEmail: 'psm3@example.com' }));
  w.at(5); await runSync({ mode: 'quick' });
  assert.equal((await notes(w, R, null)).length, oldNotes, 'transfer re-reads every sheet but re-notifies nothing');

  const d1 = await expectOk(w.api('psm1@example.com', 'GET', 'dashboard'));
  assert.ok(!JSON.stringify(d1).includes(R), 'the old PSM no longer sees the candidate anywhere');
  const u1 = await expectOk(w.api('psm1@example.com', 'GET', 'updates?since='));
  assert.equal(u1.unreadCount, 0);
  const d3 = await expectOk(w.api('psm3@example.com', 'GET', 'dashboard'));
  assert.equal(d3.notifications.filter((n: any) => n.mobile === R).length, oldNotes);

  w.at(10); w.edit(A, 'Tracker', [HEADER_A, rowA('Rakesh', R, 'Selected', 'Selected'), rowA('Rahul', '9876500003', 'Selected'),
    rowA('Kiran', '9876500005', 'Rejected')]); w.at(11);
  await runSync({ mode: 'quick' });
  const fresh = await w.sql(`select psm_email from psm_tracker.notifications where mobile = $1 and stage_name = 'TR1'`, [R]);
  assert.deepEqual(fresh, [{ psm_email: 'psm3@example.com' }]);
});

test('removed then restored: nothing while removed; on restore only what changed meanwhile is notified, once', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const R = '9876500001';
  const id = (await w.sql(`select id from psm_tracker.candidates where mobile = $1`, [R]))[0].id;
  await expectOk(w.api('psm1@example.com', 'PATCH', `pool/${id}`, { action: 'remove' }));
  w.at(10); w.edit(A, 'Tracker', [HEADER_A, rowA('Rakesh', R, 'Selected', 'Selected'), rowA('Rahul', '9876500003', 'Selected'),
    rowA('Kiran', '9876500005', 'Rejected')]); w.at(11);
  await runSync({ mode: 'quick' });
  assert.equal((await w.sql(`select * from psm_tracker.notifications where mobile = $1 and stage_name = 'TR1'`, [R])).length, 0);
  assert.equal((await w.api('psm1@example.com', 'GET', `history?mobile=${R}`)).status, 403, 'a removed candidate is not shown');

  await expectOk(w.api('psm1@example.com', 'POST', 'pool', { name: 'Rakesh', mobile: R }));
  for (let i = 0; i < 3; i++) { w.at(20 + i); await runSync({ mode: 'quick' }); await runSync({ mode: 'full' }); }
  const n = await w.sql(`select stage_name, previous_status, new_status from psm_tracker.notifications where mobile = $1 and company_name = 'Company A'`, [R]);
  assert.deepEqual(n.map((x) => x.stage_name).sort(), ['Screening', 'TR1']);
});

test('a deactivated PSM: checks keep running and their candidates keep their history (documented: notifications wait for the admin to transfer)', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  await expectOk(w.api('admin@example.com', 'PATCH', 'admin/users/psm1@example.com', { active: false }));
  w.at(10); w.edit(A, 'Tracker', [HEADER_A, rowA('Rakesh', '9876500001', 'Selected', 'Selected')]); w.at(11);
  const r = await runSync({ mode: 'quick' });
  assert.equal(r.status, 'COMPLETED');
  assert.equal((await w.api('psm1@example.com', 'GET', 'dashboard')).status, 401);
  const a = await expectOk(w.api('admin@example.com', 'GET', 'dashboard'));
  assert.ok(a.admin.dataIssues.some((x: string) => /psm1@example\.com .* not an active user/.test(x)), JSON.stringify(a.admin.dataIssues));
});

// ================================================================== unreachable sheets
test('a sheet unshared mid-way: reported as failed (even by the quick check), data kept, recovers without duplicates', async () => {
  const w = await world();
  await runSync({ mode: 'quick' });
  const before = await counts(w);
  w.src.hidden.add(A);
  w.at(5);
  let r = await runSync({ mode: 'quick' });
  const a = r.companies.find((c) => c.companyId === 'CMP-0001');
  assert.equal(a?.status, 'FAILED', 'quick check reports the lost access');
  assert.match(a!.errors, /not shared/);
  for (let i = 6; i < 9; i++) { w.at(i); r = await runSync({ mode: 'quick' }); }
  assert.equal(r.companies.length, 0, 'not retried every minute while still unreachable');
  assert.equal((await w.sql(`select count(*)::int as n from psm_tracker.sync_runs where company_id = 'CMP-0001' and status = 'FAILED'`))[0].n, 1);
  w.at(10); await runSync({ mode: 'full' });
  assert.deepEqual(await counts(w), before, 'data kept');

  w.src.hidden.delete(A); // shared again, nothing edited meanwhile
  w.at(15);
  r = await runSync({ mode: 'quick' });
  assert.deepEqual(r.companies.map((c) => [c.companyId, c.status]), [['CMP-0001', 'SUCCESS']]);
  assert.deepEqual(await counts(w), before);
  const st = (await w.sql(`select last_sync_status from psm_tracker.companies where id = 'CMP-0001'`))[0].last_sync_status;
  assert.match(st, /^SUCCESS/);
});

test('a tab renamed: the company fails with the tab list (others sync); fixed by the admin → no duplicates', async () => {
  // Documented: a renamed tab is NOT followed automatically (Sheet_Name may have been set to a tab other than the
  // link's gid, so following the gid could read the wrong tab and announce its candidates as new).
  const w = await world();
  await runSync({ mode: 'full' });
  const before = await counts(w);
  w.at(10);
  w.src.files.get(A)!.tabs[0].title = 'Tracker – Nov';
  w.src.files.get(A)!.modified = new Date(Date.parse('2026-11-26T03:30:00Z') + 10 * 60_000); // a rename is an edit
  w.at(11);
  let r = await runSync({ mode: 'quick' });
  assert.deepEqual(r.companies.map((c) => [c.companyId, c.status]), [['CMP-0001', 'FAILED']]);
  assert.match(r.companies[0].errors, /Tab "Tracker" not found\. Tabs: Tracker – Nov/);
  w.at(12); r = await runSync({ mode: 'quick' });
  assert.equal(r.companies.length, 0, 'not retried every minute');
  await expectOk(w.api('admin@example.com', 'PATCH', 'admin/companies/CMP-0001', { sheetName: 'Tracker – Nov' }));
  w.at(13); r = await runSync({ mode: 'quick' });
  assert.deepEqual(r.companies.map((c) => [c.companyId, c.status]), [['CMP-0001', 'SUCCESS']]);
  assert.deepEqual(await counts(w), before);
});

// ================================================================== Main Spreadsheet
const MAIN = 'edge_main_sheet_000000000000000000000000';
const MAIN_HEADER = ['Company Name', 'Role', 'JOB ID', 'Internal sheet Link', 'Company Sheet Link'];
const sheetLink = (id: string, gid = '0') => `https://docs.google.com/spreadsheets/d/${id}/edit#gid=${gid}`;

async function mainWorld() {
  const w = await world();
  await w.sql(`delete from psm_tracker.companies`);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('main_spreadsheet_id', $1), ('main_sheet_name', 'Sheet1')`, [MAIN]);
  return w;
}

test('Main Spreadsheet: duplicate rows give one company, a row without a link is skipped, a removed row keeps its company', async () => {
  const w = await mainWorld();
  const F = 'edge_company_file_0000000000000000000000';
  w.src.add(F, [{ title: 'Sheet1', values: [HEADER_A, rowA('Rakesh', '9876500001', 'Selected')] }]);
  w.src.add(MAIN, [{ title: 'Sheet1', values: [MAIN_HEADER,
    ['DupCo', 'SDE', 'job-d', sheetLink(F), ''], ['DupCo', 'SDE', 'job-d', sheetLink(F), ''],
    ['NoLinkCo', 'QA', 'job-n', '', ''], []] }]);
  await runSync({ mode: 'quick' });
  const cos = await w.sql(`select id, name, enabled from psm_tracker.companies order by id`);
  assert.deepEqual(cos.map((c) => [c.name, c.enabled]), [['DupCo', true]]);
  assert.deepEqual((await notes(w, '9876500001', null)).map((n) => n.company_name), ['DupCo']);

  w.at(10); w.edit(MAIN, 'Sheet1', [MAIN_HEADER]);
  w.at(11); w.edit(F, 'Sheet1', [HEADER_A, rowA('Rakesh', '9876500001', 'Selected', 'Selected')]);
  w.at(12); await runSync({ mode: 'quick' });
  assert.deepEqual((await w.sql(`select name, enabled from psm_tracker.companies`)).map((c) => [c.name, c.enabled]), [['DupCo', true]]);
  assert.equal((await notes(w, '9876500001', 'DupCo')).length, 2, 'still monitored after its Main row was removed');
});

test('Main Spreadsheet: two rows with the same name and role (no JOB ID) on different tabs keep their own sheet when the rows are reordered', async () => {
  const w = await mainWorld();
  const F = 'edge_two_tab_file_0000000000000000000000';
  w.src.add(F, [{ title: 'Batch 1', values: [HEADER_A, rowA('Rakesh', '9876500001', 'Selected')] },
    { title: 'Batch 2', values: [HEADER_A, rowA('Rahul', '9876500003', 'Selected')] }]);
  const r1 = ['SameCo', 'SDE', '', sheetLink(F, '0'), ''], r2 = ['SameCo', 'SDE', '', sheetLink(F, '1'), ''];
  w.src.add(MAIN, [{ title: 'Sheet1', values: [MAIN_HEADER, r1, r2] }]);
  await runSync({ mode: 'quick' });
  const before = await w.sql(`select id, sheet_name, enabled from psm_tracker.companies order by id`);
  assert.deepEqual(before.map((c) => [c.sheet_name, c.enabled]), [['Batch 1', true], ['Batch 2', true]]);
  const n0 = await counts(w);

  w.at(10); w.edit(MAIN, 'Sheet1', [MAIN_HEADER, r2, r1]); // someone sorted the Main Spreadsheet
  w.at(11); const r = await runSync({ mode: 'quick' });
  assert.deepEqual(r.imported, []);
  assert.deepEqual(await w.sql(`select id, sheet_name, enabled from psm_tracker.companies order by id`), before);
  assert.deepEqual(await counts(w), n0);
});

// ================================================================== concurrency
test('quick then full (and both at once) on the same data: no duplicates', async () => {
  const w = await world();
  await runSync({ mode: 'quick' });
  const c1 = await counts(w);
  w.at(1); await runSync({ mode: 'full' });
  assert.deepEqual(await counts(w), c1);
  w.at(2);
  const rs = await Promise.all([runSync({ mode: 'quick' }), runSync({ mode: 'full' })]);
  assert.ok(rs.some((x) => x.status === 'SKIPPED_LOCKED'));
  assert.deepEqual(await counts(w), c1);
  w.at(3); assert.notEqual((await runSync({ mode: 'full' })).status, 'SKIPPED_LOCKED', 'lease released');
});

// ================================================================== API edges
test('API: a PSM cannot reach another PSM\'s data through any route', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const P1 = 'psm1@example.com';
  const rahul = (await w.sql(`select id from psm_tracker.candidates where mobile = '9876500003'`))[0].id;
  // viewAs on the live-updates route
  const u = await expectOk(w.api(P1, 'GET', 'updates?since=&viewAs=psm2@example.com'));
  const own = (await w.sql(`select id from psm_tracker.notifications where psm_email = $1`, [P1])).length;
  assert.equal(u.newCount, own);
  // history with the other PSM's mobile written in another format
  assert.equal((await w.api(P1, 'GET', `history?mobile=${encodeURIComponent('+91 98765 00003')}`)).status, 403);
  assert.equal((await w.api(P1, 'GET', 'history?mobile=garbage')).status, 400);
  // pool: list scope, audit, edit, remove
  const list = await expectOk(w.api(P1, 'GET', 'pool?scope=all'));
  assert.ok(list.candidates.every((c: any) => c.psmEmail === P1));
  assert.equal((await w.api(P1, 'GET', `pool/${rahul}/audit`)).status, 403);
  assert.equal((await w.api(P1, 'PATCH', `pool/${rahul}`, { notes: 'x' })).status, 403);
  assert.equal((await w.api(P1, 'PATCH', `pool/${rahul}`, { action: 'remove' })).status, 403);
  // adding into someone else's pool via psmEmail is ignored for PSMs
  const add = await expectOk(w.api(P1, 'POST', 'pool', { name: 'Self Only', mobile: '9000011111', psmEmail: 'psm2@example.com' }));
  assert.equal(add.candidate.psm_email, P1);
  // mark-read of another PSM's notifications, singly or by list
  const theirs = (await w.sql(`select id from psm_tracker.notifications where psm_email = 'psm2@example.com'`)).map((x) => x.id);
  assert.equal((await expectOk(w.api(P1, 'POST', 'notifications/read', { ids: theirs }))).marked, 0);
  assert.equal((await w.api(P1, 'POST', 'notifications/read', { ids: 'nope' })).status, 400);
  assert.equal((await w.sql(`select * from psm_tracker.notifications where psm_email = 'psm2@example.com' and read_at <> ''`)).length, 0);
  // transfer to an inactive user is refused
  await expectOk(w.api('admin@example.com', 'PATCH', 'admin/users/psm3@example.com', { active: false }));
  assert.equal((await w.api('admin@example.com', 'PATCH', `pool/${rahul}`, { action: 'transfer', psmEmail: 'psm3@example.com' })).status, 400);
});

test('API: CSRF header required on every state change; an inactive user\'s cookie is refused everywhere', async () => {
  const w = await world();
  const P1 = 'psm1@example.com';
  const id = (await w.sql(`select id from psm_tracker.candidates where mobile = '9876500001'`))[0].id;
  for (const [m, p, body] of [['PATCH', `pool/${id}`, { notes: 'x' }], ['POST', 'notifications/read', { ids: 'ALL' }],
    ['POST', 'sync/check', {}], ['POST', 'admin/sync', {}], ['PUT', 'admin/settings', {}], ['POST', 'auth/logout', {}]] as const) {
    const r = await w.api(m === 'POST' && p === 'admin/sync' ? 'admin@example.com' : P1, m, p, body, { noHeader: true });
    assert.equal(r.status, 403, `${m} ${p}`);
  }
  await w.sql(`update psm_tracker.users set active = false where email = $1`, [P1]);
  for (const p of ['dashboard', 'updates?since=', 'history?mobile=9876500001', 'pool', 'me']) {
    assert.equal((await w.api(P1, 'GET', p)).status, 401, p);
  }
  assert.equal((await w.api(P1, 'POST', 'notifications/read', { ids: 'ALL' })).status, 401);
});

// ================================================================== link reader
test('link reader: quoted/unicode tab names, empty tab, CSV with embedded newlines, end to end through a sync', async () => {
  const w = await world();
  const ID = 'link_file_0000000000000000000000000000';
  const csv = 'Name,Mobile Number,Screening,TR1\r\n"Rakesh ""RK""\nKumar","98765\n00001",Selected,\r\n"Doe, Jane",9876500003,"Rejected",\r\n';
  const tabsJs = [['Round \\"A\\" \\u00e9t\\u00e9 \\ud83d\\ude80', '0'], ['Empty', '5'], ['C:\\\\x41 path', '9']]
    .map(([n, g]) => `items.push({name: "${n}", pageUrl: "u", gid: "${g}",initialSheet: false});`).join('\n');
  const fetcher = (async (url: string) => {
    if (url.endsWith('/htmlview')) return new Response(tabsJs, { headers: { 'content-type': 'text/html' } });
    const body = url.includes('gid=0') ? csv : url.includes('gid=9') ? 'x\n1\n' : '';
    return new Response(body, { headers: { 'content-type': 'text/csv' } });
  }) as unknown as typeof fetch;
  const s = new LinkSheetSource(20_000, fetcher);
  const tabs = await s.tabs(ID);
  assert.deepEqual(tabs.map((t) => t.title), ['Round "A" été 🚀', 'Empty', 'C:\\x41 path']);
  assert.deepEqual(await s.values(ID, 'Empty'), []);
  const v = await s.values(ID, tabs[0].title);
  assert.deepEqual(v[1].slice(0, 2), ['Rakesh "RK"\nKumar', '98765\n00001']);
  assert.deepEqual(parseCsv('a\n'), [['a']]);

  await w.sql(`insert into psm_tracker.companies (id, name, role, job_id, spreadsheet_id, sheet_name, source_type, enabled)
               values ('CMP-0005', 'LinkCo', 'SDE', 'JOB-L', $1, $2, 'MULTI_STAGE', true)`, [ID, tabs[0].title]);
  const r = await runSync({ mode: 'full', companyId: 'CMP-0005', src: s });
  assert.equal(r.companies[0].status, 'SUCCESS');
  const n = await w.sql(`select candidate_name, new_status, psm_email from psm_tracker.notifications where company_name = 'LinkCo' order by mobile`);
  // documented: names are kept exactly as written in the sheet (embedded newline included)
  assert.deepEqual(n, [{ candidate_name: 'Rakesh "RK"\nKumar', new_status: 'Selected', psm_email: 'psm1@example.com' },
    { candidate_name: 'Doe, Jane', new_status: 'Rejected', psm_email: 'psm2@example.com' }]);

  await w.sql(`insert into psm_tracker.companies (id, name, spreadsheet_id, sheet_name, source_type, enabled)
               values ('CMP-0006', 'EmptyCo', $1, 'Empty', 'MULTI_STAGE', true)`, [ID]);
  const e = await runSync({ mode: 'full', companyId: 'CMP-0006', src: s });
  assert.equal(e.companies[0].status, 'FAILED');
  assert.match(e.companies[0].errors, /Sheet is empty/);
});

// ================================================================== more: typo in a mobile, one-column (overall stage) sheets
test('a pool candidate whose mobile is mistyped for a while: logged as removed/reappeared, stages kept, nothing re-notified', async () => {
  const w = await world();
  const step = stepper(w);
  const R = '9876500001';
  await step([HEADER_A, rowA('Rakesh', R, 'Selected')]);
  const r = await step([HEADER_A, rowA('Rakesh', '98765 0000', 'Selected')]); // one digit missing
  assert.ok(r.companies[0].warnings.some((x) => /invalid mobile "98765 0000"/.test(x)));
  assert.equal((await snapStages(w, R))!.present, false);
  await step([HEADER_A, rowA('Rakesh', R, 'Selected')]);
  assert.deepEqual((await events(w, R)).map((e) => e.event_type), ['NEW_APPLICATION', 'STAGE_CHANGE', 'REMOVED_FROM_SHEET', 'REAPPEARED_IN_SHEET']);
  assert.equal((await notes(w, R)).length, 1);
});

test('one Stage column (overall): cleared then restored is not re-notified; every value stays in the progression', async () => {
  const w = await world();
  const step = stepper(w);
  const R = '9876500004';
  const b = (stage: string) => [['Candidate Name', 'Phone Number', 'Stage'], ['Priya', R, stage]];
  await step(b('Internal Screening Selected'), 'Candidates', B);
  await step(b('internal screening  selected'), 'Candidates', B);
  await step(b(''), 'Candidates', B);
  await step(b('Internal Screening Selected'), 'Candidates', B);
  await step(b('TR1 Selected'), 'Candidates', B);
  await step(b('TR1 Selected'), 'Candidates', B);
  assert.deepEqual((await notes(w, R, 'Company B')).map((n) => n.new_status), ['Internal Screening Selected', 'TR1 Selected']);
  const h = await expectOk(w.api('psm2@example.com', 'GET', `history?mobile=${R}`));
  const app = h.applications.find((a: any) => a.company === 'Company B');
  assert.deepEqual(app.progression.map((p: any) => p.value), ['Internal Screening Selected', 'Internal Screening Selected', 'TR1 Selected']);
});
