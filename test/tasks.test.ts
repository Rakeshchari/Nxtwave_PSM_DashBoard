/**
 * Phase 2: the "Edge Team PC || PSM Task Coordination" sheet (made-up companies, real column layout).
 * ISE adds a row + picks a PSM → that PSM is notified once; the PSM submits Input/Output/Logic/Delivered in the
 * portal → exactly those 4 cells are written to the row found by Job ID; everything else is untouched.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync } from '../src/server/sync';
import { parseSheetDate, parseTaskSheet, safeCell, taskStatus } from '../src/server/tasks';
import { world } from './helpers';

const TASKS = 'task_sheet_0000000000000000000000000000';
const HEADER = ['Date', 'Job ID', 'Product', 'Company Name', 'PC', 'CRM', 'Tech Stack', 'Hubspot Link', 'Company remarks/Shortlisting remarks ',
  'Internal Sheets', 'JD', 'Assigned Date & Time', 'Expected Deadline (Timeline)', 'No. of Openings (ISE / PC)', 'No. of Profiles Required',
  'Proposed Shortlisting Mechanism', 'Task Done by (PSM)', 'Input (Unique Applications)', 'Output (Shortlisted)', 'Shortlisting Logic / Waterfall',
  'Task Delivered Date & Time', 'Actual TAT (hours)', 'SLA Available (hours)', 'SLA Status', 'SLA Variance (hours)', 'Profiles Shared %',
  'Shortlisting Status', 'Shortlisting Remarks (Optional)', 'Reason for Shortfall', 'Employer Accepted Profiles', 'Employer Acceptance %',
  'Process Status', 'Process Remarks (Optional)', 'Selects', 'Shortlisting Check', 'Process Check'];
const COL = (name: string) => HEADER.indexOf(name);

function row(job: string, company: string, psm: string, extra: Partial<Record<string, string>> = {}) {
  const r = HEADER.map(() => '');
  const set = (h: string, v: string) => { r[COL(h)] = v; };
  set('Date', '30 Nov 2026'); set('Job ID', job); set('Product', 'Edge , Academy'); set('Company Name', company);
  set('Tech Stack', 'Python, FastAPI, MySQL'); set('Hubspot Link', 'https://app.hubspot.com/x/' + job);
  set('Company remarks/Shortlisting remarks ', 'Share IIT/NIT profiles'); set('Internal Sheets', 'https://docs.google.com/spreadsheets/d/internal_' + job);
  set('JD', 'https://docs.google.com/document/d/jd_' + job); set('Assigned Date & Time', '11/26/2026');
  set('Expected Deadline (Timeline)', '11/27/2026 16:00:00'); set('No. of Openings (ISE / PC)', '2'); set('No. of Profiles Required', '15');
  set('Task Done by (PSM)', psm); set('Actual TAT (hours)', '=IF(U2="","",(U2-L2)*24)'); set('Process Status', 'Open / not completed');
  for (const [h, v] of Object.entries(extra)) set(h, v!);
  return r;
}

async function setup(rows: string[][]) {
  const w = await world();
  // the header is row 1: every row below it counts as a new request
  await w.sql(`insert into psm_tracker.settings (key, value) values ('task_sheet_id', $1), ('task_last_row', '1')`, [TASKS]);
  w.src.add(TASKS, [{ title: 'Sheet1', values: [HEADER, ...rows] }]);
  return w;
}
const taskNotes = (w: any, email: string) =>
  w.sql(`select company_name, message from psm_tracker.notifications where type = 'TASK_ASSIGNED' and psm_email = $1 order by company_name, id`, [email]);
const K = (rowNumber: number) => encodeURIComponent('N:' + rowNumber);

test('parse: the real header, focus fields and the other columns', () => {
  const p = parseTaskSheet([HEADER, row('job-1', 'ABC', 'PSM 1'), HEADER.map(() => '')]);
  assert.equal(p.tasks.length, 1);
  const t = p.tasks[0];
  assert.equal(t.key, 'N:2');
  assert.equal(t.row, 2);
  assert.equal(t.values.company, 'ABC');
  assert.equal(t.values.remarks, 'Share IIT/NIT profiles');
  assert.equal(t.values.openings, '2');
  assert.equal(t.values.profiles, '15');
  assert.equal(t.values.psm, 'PSM 1');
  assert.equal(t.other['Process Status'], 'Open / not completed');
  assert.deepEqual(p.warnings, []);
  assert.equal(p.cols.input, COL('Input (Unique Applications)'));
  assert.equal(p.cols.delivered, COL('Task Delivered Date & Time'));
  // the same company / Job ID on two rows = two requests
  const two = parseTaskSheet([HEADER, row('job-1', 'ABC', 'PSM 1'), row('job-1', 'ABC', 'PSM 1', { 'Date': '2 Dec 2026' })]);
  assert.deepEqual(two.tasks.map((x) => x.key), ['N:2', 'N:3']);
});

test('dates and status: US dates from the sheet, ISO, "30 Nov 2026", date-only = end of day', () => {
  const ist = (s: string) => new Date(parseSheetDate(s)!).toISOString();
  assert.equal(ist('11/30/2026 16:00:00'), '2026-11-30T10:30:00.000Z');
  assert.equal(ist('2026-11-30 16:00'), '2026-11-30T10:30:00.000Z');
  assert.equal(ist('30 Nov 2026'), '2026-11-30T18:29:59.000Z');
  assert.equal(ist('30/11/2026 4:00 pm'), '2026-11-30T10:30:00.000Z');
  assert.equal(parseSheetDate('next week'), null);
  const now = Date.parse('2026-11-30T09:30:00Z'); // 15:00 IST
  assert.equal(taskStatus('', '11/30/2026 16:00:00', now), 'DUE_SOON');
  assert.equal(taskStatus('', '11/30/2026 14:00:00', now), 'OVERDUE');
  assert.equal(taskStatus('', '12/05/2026', now), 'OPEN');
  assert.equal(taskStatus('2026-11-30 12:00:00', '11/30/2026 14:00:00', now), 'DELIVERED');
  assert.equal(taskStatus('', '', now), 'OPEN');
});

test('safeCell: typed text can never become a formula', () => {
  assert.equal(safeCell('=IMPORTRANGE("x")'), "'=IMPORTRANGE(\"x\")");
  assert.equal(safeCell('-python first'), "'-python first");
  assert.equal(safeCell('+91 only'), "'+91 only");
  assert.equal(safeCell('-5'), '-5');
  assert.equal(safeCell('180'), '180');
  assert.equal(safeCell('Python, FastAPI'), 'Python, FastAPI');
});

test('a new row at the bottom notifies its PSM once; a company that comes again on a NEW row (same Job ID) notifies again', async () => {
  const w = await setup([row('job-1', 'ABC', 'PSM 1')]);
  await runSync({ mode: 'quick' });
  const n1 = await taskNotes(w, 'psm1@example.com');
  assert.equal(n1.length, 1);
  assert.match(n1[0].message, /New shortlisting task: ABC — Python, FastAPI, MySQL · deadline 11\/27\/2026 16:00:00/);
  assert.equal((await taskNotes(w, 'psm2@example.com')).length, 0, 'only the picked PSM');

  await runSync({ mode: 'quick' });
  await runSync({ mode: 'full' });
  assert.equal((await taskNotes(w, 'psm1@example.com')).length, 1, 're-checks never duplicate');

  // ISE appends two rows: a new company for PSM 2, and ABC again (same Job ID) for PSM 3
  w.at(10);
  w.edit(TASKS, 'Sheet1', [HEADER, row('job-1', 'ABC', 'PSM 1'), row('job-2', 'XYZ', 'PSM 2'),
    row('job-1', 'ABC', 'PSM 3', { 'Date': '2 Dec 2026', 'Assigned Date & Time': '12/2/2026', 'Expected Deadline (Timeline)': '12/3/2026 13:00:00' })]);
  await runSync({ mode: 'quick' });
  assert.deepEqual((await taskNotes(w, 'psm2@example.com')).map((n: any) => n.company_name), ['XYZ']);
  const again = await taskNotes(w, 'psm3@example.com');
  assert.equal(again.length, 1, 'the repeat request notifies the PSM picked on the new row');
  assert.match(again[0].message, /ABC.*deadline 12\/3\/2026 13:00:00/);
  assert.equal((await taskNotes(w, 'psm1@example.com')).length, 1, 'the old row does not notify again');
  assert.equal((await w.sql(`select count(*)::int as n from psm_tracker.tasks`))[0].n, 3);
});

test('the PSM is picked after the row appears: notified when the dropdown is filled, once', async () => {
  const w = await setup([]);
  w.at(1); w.edit(TASKS, 'Sheet1', [HEADER, row('job-5', 'LateCo', '')]);
  await runSync({ mode: 'quick' });
  assert.equal((await w.sql(`select count(*)::int as n from psm_tracker.notifications where type = 'TASK_ASSIGNED'`))[0].n, 0);
  w.at(2); w.edit(TASKS, 'Sheet1', [HEADER, row('job-5', 'LateCo', 'PSM 2')]);
  await runSync({ mode: 'quick' });
  assert.deepEqual((await taskNotes(w, 'psm2@example.com')).map((n: any) => n.company_name), ['LateCo']);
  w.at(3); await runSync({ mode: 'full' });
  assert.equal((await taskNotes(w, 'psm2@example.com')).length, 1);
});

test('re-assigning in the dropdown notifies the new PSM once; the PSM sees only their own tasks', async () => {
  const w = await setup([row('job-1', 'ABC', 'PSM 1')]);
  await runSync({ mode: 'quick' });
  w.at(5); w.edit(TASKS, 'Sheet1', [HEADER, row('job-1', 'ABC', 'psm 2')]); // case does not matter
  await runSync({ mode: 'quick' });
  assert.equal((await taskNotes(w, 'psm2@example.com')).length, 1);
  assert.equal((await taskNotes(w, 'psm1@example.com')).length, 1, 'PSM 1 keeps the old one, gets nothing new');

  const mine = await w.api('psm2@example.com', 'GET', 'tasks');
  assert.equal(mine.status, 200);
  assert.deepEqual((mine.body as any).tasks.map((t: any) => t.company), ['ABC']);
  const theirs = await w.api('psm1@example.com', 'GET', 'tasks');
  assert.deepEqual((theirs.body as any).tasks, [], 'PSM 1 no longer sees it');
  assert.equal((await w.api('psm1@example.com', 'GET', 'tasks/' + K(2))).status, 404, "another PSM's task looks like a missing one");
  assert.equal(((await w.api('admin@example.com', 'GET', 'tasks')).body as any).tasks.length, 1);
  // the notification opens the task
  const dash = await w.api('psm2@example.com', 'GET', 'dashboard');
  const note = (dash.body as any).notifications.find((n: any) => n.type === 'TASK_ASSIGNED');
  assert.equal(note.taskKey, 'N:2');
  assert.equal((dash.body as any).tasks.open, 1);
});

test('already-delivered rows do not notify; unknown dropdown names wait for the user to be added', async () => {
  const w = await setup([
    row('old-1', 'Delivered Co', 'PSM 1', { 'Task Delivered Date & Time': '11/20/2026 10:00:00', 'Output (Shortlisted)': '5' }),
    row('job-9', 'NewCo', 'Gaurav'),
  ]);
  await runSync({ mode: 'quick' });
  assert.equal((await taskNotes(w, 'psm1@example.com')).length, 0);
  const dash = await w.api('admin@example.com', 'GET', 'dashboard');
  assert.deepEqual((dash.body as any).admin.taskIssues, [{ company: 'NewCo', psm: 'Gaurav' }]);

  const add = await w.api('admin@example.com', 'POST', 'admin/users', { email: 'gaurav@example.com', name: 'Gaurav', role: 'PSM' });
  assert.equal(add.status, 200);
  await runSync({ mode: 'quick' });
  assert.deepEqual((await taskNotes(w, 'gaurav@example.com')).map((n: any) => n.company_name), ['NewCo']);
  await runSync({ mode: 'quick' });
  assert.equal((await taskNotes(w, 'gaurav@example.com')).length, 1);
});

test('submit → exactly the 4 PSM cells are written to THAT row (a repeat company on another row is untouched)', async () => {
  const w = await setup([row('job-1', 'ABC', 'PSM 1'), row('job-1', 'ABC', 'PSM 1', { 'Date': '2 Dec 2026', 'Assigned Date & Time': '12/2/2026' })]);
  await runSync({ mode: 'quick' });
  const before = JSON.parse(JSON.stringify((w.src as any).files.get(TASKS).tabs[0].values));

  const r = await w.api('psm1@example.com', 'POST', 'tasks/' + K(3) + '/submit',
    { input: '180', output: '6', logic: '=python + fastapi first, then mysql', delivered: '2026-11-26T15:30' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const task = (r.body as any).task;
  assert.equal(task.write.status, 'WRITTEN');
  assert.equal(task.status, 'DELIVERED');

  const after = (w.src as any).files.get(TASKS).tabs[0].values;
  assert.equal(after[2][COL('Input (Unique Applications)')], '180');
  assert.equal(after[2][COL('Output (Shortlisted)')], '6');
  assert.equal(after[2][COL('Shortlisting Logic / Waterfall')], "'=python + fastapi first, then mysql");
  assert.equal(after[2][COL('Task Delivered Date & Time')], '2026-11-26 15:30:00');
  const changed: string[] = [];
  after.forEach((rw: string[], i: number) => rw.forEach((v, j) => { if ((before[i]?.[j] ?? '') !== v) changed.push(`${i + 1}:${HEADER[j]}`); }));
  assert.deepEqual(changed.sort(), ['3:Input (Unique Applications)', '3:Output (Shortlisted)', '3:Shortlisting Logic / Waterfall', '3:Task Delivered Date & Time']);
  assert.equal(w.src.writes.length, 1);

  // edit later, update again
  const r2 = await w.api('psm1@example.com', 'POST', 'tasks/' + K(3) + '/submit', { input: '180', output: '8', logic: 'python', delivered: '2026-11-26T16:00' });
  assert.equal((r2.body as any).task.write.status, 'WRITTEN');
  assert.equal(after[2][COL('Output (Shortlisted)')], '8');
  assert.deepEqual((r2.body as any).audit.map((a: any) => a.action), ['WRITTEN', 'SUBMIT', 'WRITTEN', 'SUBMIT']);

  assert.equal((await w.api('psm2@example.com', 'POST', 'tasks/' + K(3) + '/submit', { input: '1' })).status, 404);
  const adm = await w.api('admin@example.com', 'POST', 'tasks/' + K(3) + '/submit', { input: '181', output: '8', logic: 'python' });
  assert.equal((adm.body as any).task.write.status, 'WRITTEN');
  assert.equal((await w.api('psm1@example.com', 'POST', 'tasks/' + K(3) + '/submit', { delivered: '2026-11-26T16:00' })).status, 400, 'empty submission refused');
  assert.equal((await taskNotes(w, 'psm1@example.com')).length, 2, 'the write did not trigger new notifications');
});

test('the sheet was re-sorted before the update: the row is found again by company + Job ID + assigned time', async () => {
  const w = await setup([row('job-1', 'ABC', 'PSM 1'), row('job-2', 'XYZ', 'PSM 2')]);
  await runSync({ mode: 'quick' });
  w.at(5); w.edit(TASKS, 'Sheet1', [HEADER, row('job-2', 'XYZ', 'PSM 2'), row('job-1', 'ABC', 'PSM 1')]); // ABC moved from row 2 to row 3
  const r = await w.api('psm1@example.com', 'POST', 'tasks/' + K(2) + '/submit', { input: '50', output: '5', logic: 'python' });
  assert.equal((r.body as any).task.write.status, 'WRITTEN');
  const after = (w.src as any).files.get(TASKS).tabs[0].values;
  assert.equal(after[2][COL('Input (Unique Applications)')], '50', 'written to ABC, now on row 3');
  assert.equal(after[1][COL('Input (Unique Applications)')] ?? '', '', 'XYZ untouched');
  assert.equal((r.body as any).task.row, 3);
  // and the re-sorted sheet never overwrites ABC's task with XYZ's details
  await runSync({ mode: 'quick' });
  const list = await w.api('admin@example.com', 'GET', 'tasks');
  assert.deepEqual((list.body as any).tasks.map((t: any) => t.company).sort(), ['ABC', 'XYZ']);
});

test('no write access yet → kept as PENDING, shown, and written automatically once access exists', async () => {
  const w = await setup([row('job-1', 'ABC', 'PSM 1')]);
  await runSync({ mode: 'quick' });
  w.src.readOnly.add(TASKS); // service account is only a Viewer
  const r = await w.api('psm1@example.com', 'POST', 'tasks/' + K(2) + '/submit', { input: '180', output: '6', logic: 'python' });
  const t = (r.body as any).task;
  assert.equal(t.write.status, 'PENDING');
  assert.match(t.write.error, /Editor access/);
  assert.equal(t.status, 'DELIVERED', "the PSM's delivery counts even before the sheet is written");
  await runSync({ mode: 'quick' });
  assert.equal((await w.sql(`select write_status from psm_tracker.tasks`))[0].write_status, 'PENDING');

  w.src.readOnly.delete(TASKS); // Editor access granted
  w.at(3);
  const s = await runSync({ mode: 'quick' });
  assert.equal(s.tasks?.writes, 1);
  const [row2] = (w.src as any).files.get(TASKS).tabs[0].values.slice(1);
  assert.equal(row2[COL('Input (Unique Applications)')], '180');
  assert.equal((await w.sql(`select write_status from psm_tracker.tasks`))[0].write_status, 'WRITTEN');
  w.src.canWrite = false;
  const r3 = await w.api('psm1@example.com', 'POST', 'tasks/' + K(2) + '/submit', { input: '190', output: '6', logic: 'python' });
  assert.match((r3.body as any).task.write.error, /Waiting for sheet access/);
});

test('row deleted from the sheet before the write → FAILED with a clear reason, task hidden', async () => {
  const w = await setup([row('job-1', 'ABC', 'PSM 1'), row('job-2', 'XYZ', 'PSM 1')]);
  await runSync({ mode: 'quick' });
  w.at(5); w.edit(TASKS, 'Sheet1', [HEADER, row('job-2', 'XYZ', 'PSM 1')]);
  const r = await w.api('psm1@example.com', 'POST', 'tasks/' + K(2) + '/submit', { input: '1', output: '1', logic: 'x' });
  assert.equal((r.body as any).task.write.status, 'FAILED');
  assert.match((r.body as any).task.write.error, /no longer in the sheet/);
  const sync = await runSync({ mode: 'quick' });
  assert.ok(sync.tasks?.warnings.some((x) => /rows were moved/.test(x)), 'moved rows are reported, never mixed up');
});

test('settings: admins set the task sheet; a missing header is reported, not crashed on', async () => {
  const w = await setup([row('job-1', 'ABC', 'PSM 1')]);
  const s = await w.api('admin@example.com', 'PUT', 'admin/settings', { taskSheet: 'https://docs.google.com/spreadsheets/d/other_task_sheet_000000000000000000/edit', taskTab: '' });
  assert.equal(s.status, 200);
  assert.equal((s.body as any).task_sheet_id, 'other_task_sheet_000000000000000000');
  w.src.add('other_task_sheet_000000000000000000', [{ title: 'Sheet1', values: [['just', 'junk']] }]);
  const r = await runSync({ mode: 'quick' });
  assert.ok(r.setupErrors.some((e) => /Task sheet: .*no header row/.test(e)), JSON.stringify(r.setupErrors));
  const psm = await w.api('psm1@example.com', 'PUT', 'admin/settings', { taskSheet: 'x' });
  assert.equal(psm.status, 403);
});

test('connecting the real task sheet: everything already in it is history; only rows added at the bottom afterwards count', async () => {
  const w = await setup([row('demo-1', 'Old Demo Co', 'PSM 1')]);
  await runSync({ mode: 'quick' });
  assert.equal((await taskNotes(w, 'psm1@example.com')).length, 1);

  // admin switches to the original sheet, which already holds two rows (one still open, one for PSM 2)
  const REAL = 'real_task_sheet_000000000000000000000000';
  w.src.add(REAL, [{ title: 'Sheet1', values: [HEADER, row('old-1', 'Existing One', 'PSM 1'), row('old-2', 'Existing Two', 'PSM 2')] }]);
  const save = await w.api('admin@example.com', 'PUT', 'admin/settings', { taskSheet: REAL, taskTab: '' });
  assert.equal(save.status, 200);
  assert.equal((await w.sql(`select value from psm_tracker.settings where key = 'task_last_row'`))[0].value, '3');

  await runSync({ mode: 'full' });
  const visible = async (email: string) => ((await w.api(email, 'GET', 'tasks')).body as any).tasks.map((t: any) => t.company);
  assert.deepEqual(await visible('psm1@example.com'), [], 'old demo task and existing rows are not tasks');
  assert.deepEqual(await visible('admin@example.com'), []);
  assert.equal((await taskNotes(w, 'psm2@example.com')).length, 0, 'no notification for history');
  assert.equal((await taskNotes(w, 'psm1@example.com')).length, 1, 'only the earlier demo notification remains');

  // an ISE edits an old row, then appends a repeat of "Existing One" (same Job ID) for PSM 1 and a brand-new company
  w.at(10);
  w.edit(REAL, 'Sheet1', [HEADER, row('old-1', 'Existing One', 'PSM 2'), row('old-2', 'Existing Two', 'PSM 2'),
    row('old-1', 'Existing One', 'PSM 1', { 'Date': '2 Dec 2026' })]);
  await runSync({ mode: 'quick' });
  assert.deepEqual(await visible('psm1@example.com'), ['Existing One'], 'the repeat request on the new row is a task');
  assert.deepEqual(await visible('psm2@example.com'), [], 'the edited old row stays history');
  assert.equal((await taskNotes(w, 'psm1@example.com')).length, 2);
  assert.equal((await taskNotes(w, 'psm2@example.com')).length, 0);

  w.at(20);
  w.edit(REAL, 'Sheet1', [HEADER, row('old-1', 'Existing One', 'PSM 2'), row('old-2', 'Existing Two', 'PSM 2'),
    row('old-1', 'Existing One', 'PSM 1', { 'Date': '2 Dec 2026' }), row('new-1', 'Fresh Co', 'PSM 3')]);
  await runSync({ mode: 'quick' });
  assert.deepEqual((await taskNotes(w, 'psm3@example.com')).map((n: any) => n.company_name), ['Fresh Co']);
  assert.equal(((await w.api('admin@example.com', 'GET', 'dashboard')).body as any).tasks.total, 2);
});

test('rows deleted from the bottom: a row added later on the same row number is still new', async () => {
  const w = await setup([row('a-1', 'AlphaCo', 'PSM 1'), row('b-1', 'BetaCo', 'PSM 2')]);
  await runSync({ mode: 'quick' });
  w.at(5); w.edit(TASKS, 'Sheet1', [HEADER, row('a-1', 'AlphaCo', 'PSM 1')]); // BetaCo row deleted
  await runSync({ mode: 'quick' });
  w.at(10); w.edit(TASKS, 'Sheet1', [HEADER, row('a-1', 'AlphaCo', 'PSM 1'), row('c-1', 'GammaCo', 'PSM 3')]);
  await runSync({ mode: 'quick' });
  assert.deepEqual((await taskNotes(w, 'psm3@example.com')).map((n: any) => n.company_name), ['GammaCo']);
});

test('aliases: "Faraz" in the sheet reaches the PSM named Faraaz; an alias can never belong to two people', async () => {
  const w = await setup([]);
  const add = await w.api('admin@example.com', 'POST', 'admin/users', { email: 'faraaz@example.com', name: 'Faraaz', aliases: 'Faraz, Farhaz', role: 'PSM' });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.deepEqual((add.body as any).user.aliases, ['Faraz', 'Farhaz']);
  // an alias (or name) that already belongs to someone else is refused
  const clash = await w.api('admin@example.com', 'POST', 'admin/users', { email: 'other@example.com', name: 'Faraz', role: 'PSM' });
  assert.equal(clash.status, 409);
  assert.match((clash.body as any).error, /already belongs to Faraaz/);
  const clash2 = await w.api('admin@example.com', 'PATCH', 'admin/users/psm1%40example.com', { aliases: 'faraaz' });
  assert.equal(clash2.status, 409);

  w.at(1);
  w.edit(TASKS, 'Sheet1', [HEADER, row('f-1', 'Co One', 'Faraz'), row('f-2', 'Co Two', 'Faraaz'), row('f-3', 'Co Three', 'Farazz')]);
  await runSync({ mode: 'quick' });
  assert.deepEqual((await taskNotes(w, 'faraaz@example.com')).map((n: any) => n.company_name), ['Co One', 'Co Two']);
  const dash = await w.api('admin@example.com', 'GET', 'dashboard');
  assert.deepEqual((dash.body as any).admin.taskIssues, [{ company: 'Co Three', psm: 'Farazz' }], 'a typo is never guessed');

  // changing aliases later is picked up by the next check even though the sheet did not change
  await w.api('admin@example.com', 'PATCH', 'admin/users/faraaz%40example.com', { aliases: 'Faraz, Farazz' });
  w.at(2);
  await runSync({ mode: 'quick' });
  assert.equal((await taskNotes(w, 'faraaz@example.com')).length, 3);
  const users = await w.api('admin@example.com', 'GET', 'admin/users');
  assert.deepEqual((users.body as any).users.find((u: any) => u.email === 'faraaz@example.com').aliases, ['Faraz', 'Farazz']);
});

test('aliases also work for the assigned-candidates import (mentor column)', async () => {
  const w = await world();
  await w.api('admin@example.com', 'POST', 'admin/users', { email: 'faraaz@example.com', name: 'Faraaz', aliases: 'Faraz', role: 'PSM' });
  const SHEET = 'alias_assign_sheet_000000000000000000000';
  w.src.add(SHEET, [{ title: 'PSM wise', values: [['Name', 'Mobile Number', 'Assigned Mentor'], ['A', '9111111111', 'Faraz'], ['B', '9222222222', 'Faraaz'], ['C', '9333333333', 'Nobody']] }]);
  const prev = await w.api('admin@example.com', 'GET', `admin/import/assignments/preview?link=${SHEET}&tab=PSM%20wise`);
  assert.deepEqual((prev.body as any).unknownMentors, ['Nobody']);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('assignment_sheet_id', $1), ('assignment_sheet_tab', 'PSM wise')`, [SHEET]);
  const r = await w.api('admin@example.com', 'POST', 'admin/import/assignments', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = await w.sql(`select mobile, psm_email from psm_tracker.candidates where mobile in ('9111111111','9222222222','9333333333') order by mobile`);
  assert.deepEqual(rows.map((x: any) => [x.mobile, x.psm_email]), [['9111111111', 'faraaz@example.com'], ['9222222222', 'faraaz@example.com'], ['9333333333', null]]);
});
