/** "Create new sheet": one new, empty, uniquely named tab in a task's internal sheet; a name is never issued twice. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync } from '../src/server/sync';
import { subsheetName } from '../src/server/tasks';
import { expectOk, world } from './helpers';

const TASKS = 'sub_task_sheet_0000000000000000000000000';
const INTERNAL = 'sub_internal_sheet_00000000000000000000000';
const HEADER = ['Date', 'Job ID', 'Company Name', 'Internal Sheets', 'Task Done by (PSM)', 'Input (Unique Applications)', 'Output (Shortlisted)', 'Shortlisting Logic / Waterfall', 'Task Delivered Date & Time'];
const link = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`;
const row = (job: string, company: string, internal: string, psm = 'PSM 1') => ['30 Nov 2026', job, company, internal, psm, '', '', '', ''];
const K = (n: number) => encodeURIComponent('N:' + n);

async function setup(rows: string[][]) {
  const w = await world();
  await w.sql(`insert into psm_tracker.settings (key, value) values ('task_sheet_id', $1), ('task_last_row', '1')`, [TASKS]);
  w.src.add(TASKS, [{ title: 'Sheet1', values: [HEADER, ...rows] }]);
  w.src.add(INTERNAL, [{ title: 'Existing', values: [['x']] }]);
  await runSync({ mode: 'full' });
  return w;
}

test('name: company + date + code, only safe characters', () => {
  assert.equal(subsheetName('Acme Corp', 'k7x2', '2026-12-04'), 'Acme-Corp_2026-12-04_k7x2');
  assert.match(subsheetName('Zoho/Pvt [Ltd] ?*', 'ab12', '2026-12-04'), /^[\w-]+$/);
  assert.equal(subsheetName('', 'ab12', '2026-12-04'), 'Task_2026-12-04_ab12');
  assert.ok(subsheetName('x'.repeat(200), 'ab12', '2026-12-04').length < 60);
});

test('one empty tab per task, recorded and shown; a second click is refused; the existing tab is untouched', async () => {
  const w = await setup([row('j1', 'Acme Corp', link(INTERNAL))]);
  const r = await expectOk(w.api('psm1@example.com', 'POST', `tasks/${K(2)}/subsheet`));
  const sub = r.task.subsheet;
  assert.match(sub.tab, /^Acme-Corp_\d{4}-\d{2}-\d{2}_[a-z0-9]{4}$/);
  assert.match(sub.url, new RegExp(`/d/${INTERNAL}/edit#gid=`));
  const tabs = w.src.files.get(INTERNAL)!.tabs;
  assert.deepEqual(tabs.map((t: any) => t.title), ['Existing', sub.tab]);
  assert.deepEqual(tabs[1].values, [], 'the new tab is empty');
  assert.deepEqual(tabs[0].values, [['x']]);
  assert.equal((await w.api('psm1@example.com', 'POST', `tasks/${K(2)}/subsheet`)).status, 409);
  const g = await expectOk(w.api('psm1@example.com', 'GET', `tasks/${K(2)}`));
  assert.equal(g.task.subsheet.tab, sub.tab);
  assert.ok(g.audit.some((a: any) => a.action === 'SUBSHEET_CREATED'));
});

test('the same company again (new task row, same internal sheet) never gets a name used before', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => row('j' + (i + 1), 'Acme Corp', link(INTERNAL)));
  const w = await setup(rows);
  const names: string[] = [];
  for (let n = 2; n <= 13; n++) {
    const r = await expectOk(w.api('psm1@example.com', 'POST', `tasks/${K(n)}/subsheet`));
    names.push(r.task.subsheet.tab);
  }
  assert.equal(new Set(names.map((x) => x.toLowerCase())).size, 12, 'all different');
  const issued = await w.sql(`select name from psm_tracker.sheet_names order by name`);
  assert.deepEqual(issued.map((x) => x.name), [...names].sort(), 'every name is remembered');
  // even if a tab is deleted from the sheet later, its name stays burned in the registry
  const before = names[0];
  w.src.files.get(INTERNAL)!.tabs = w.src.files.get(INTERNAL)!.tabs.filter((t: any) => t.title !== before);
  assert.equal((await w.sql(`select name_key from psm_tracker.sheet_names where name_key = $1`, [before.toLowerCase()])).length, 1);
});

test('no internal link, wrong PSM, no write access: clear refusals and nothing is left half-done', async () => {
  const w = await setup([row('j1', 'NoLink Co', ''), row('j2', 'Acme', link(INTERNAL))]);
  assert.equal((await w.api('psm1@example.com', 'POST', `tasks/${K(2)}/subsheet`)).status, 400);
  assert.equal((await w.api('psm2@example.com', 'POST', `tasks/${K(3)}/subsheet`)).status, 404);
  w.src.canWrite = false;
  const denied = await w.api('psm1@example.com', 'POST', `tasks/${K(3)}/subsheet`);
  assert.equal(denied.status, 400);
  assert.equal((await w.sql(`select sub_tab from psm_tracker.tasks where task_key = 'N:3'`))[0].sub_tab, '', 'the claim is released');
  w.src.canWrite = true;
  assert.equal((await w.api('admin@example.com', 'POST', `tasks/${K(3)}/subsheet`)).status, 200, 'admins may create it too');
});
