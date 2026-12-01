/** Settings: list a sheet's tabs, preview a tab for the assignment import — read-only, admin-only. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world } from './helpers';

const SHEET = 'assign_sheet_00000000000000000000000000';
test('tab dropdown + preview: lists tabs, explains a bad tab, previews a good one, writes nothing', async () => {
  const w = await world();
  w.src.add(SHEET, [
    { title: 'Master Sheet', values: [['UID', 'Name', 'Number'], ['u1', 'New Person', '9123456780']] },
    { title: 'PSM wise', values: [['Name', 'Mobile Number', 'Assigned Mentor'], ['New Person', '9123456780', 'PSM 1'], ['Other', '9123456781', 'Nobody']] },
  ]);
  const link = `https://docs.google.com/spreadsheets/d/${SHEET}/edit`;
  const tabs = await w.api('admin@example.com', 'GET', 'admin/sheet-tabs?link=' + encodeURIComponent(link));
  assert.deepEqual((tabs.body as any).tabs, ['Master Sheet', 'PSM wise']);
  assert.equal((await w.api('psm1@example.com', 'GET', 'admin/sheet-tabs?link=' + encodeURIComponent(link))).status, 403);

  const before = (await w.sql(`select count(*)::int n from psm_tracker.candidates`))[0].n;
  const bad = await w.api('admin@example.com', 'GET', `admin/import/assignments/preview?link=${encodeURIComponent(link)}&tab=Master%20Sheet`);
  assert.equal((bad.body as any).ok, false);
  assert.match((bad.body as any).error, /Mentor/);
  assert.deepEqual((bad.body as any).header, ['UID', 'Name', 'Number']);
  const good = await w.api('admin@example.com', 'GET', `admin/import/assignments/preview?link=${encodeURIComponent(link)}&tab=PSM%20wise`);
  assert.equal((good.body as any).ok, true, JSON.stringify(good.body));
  assert.equal((good.body as any).toAdd, 2);
  assert.deepEqual((good.body as any).unknownMentors, ['Nobody']);
  assert.equal((await w.sql(`select count(*)::int n from psm_tracker.candidates`))[0].n, before, 'preview writes nothing');
  const unshared = await w.api('admin@example.com', 'GET', 'admin/sheet-tabs?link=nope_not_a_sheet_000000000000000000');
  assert.equal(unshared.status, 400);
});

test('main + task sheet tab checks: right tab is confirmed, wrong tab explains why, nothing saved', async () => {
  const w = await world();
  const ID = 'multi_tab_sheet_000000000000000000000000';
  w.src.add(ID, [
    { title: 'Notes', values: [['hello']] },
    { title: 'Companies', values: [['Company Name', 'Role', 'JOB ID', 'Internal sheet Link'], ['ABC', 'Dev', 'j1', 'https://docs.google.com/spreadsheets/d/x_0000000000000000000000/edit']] },
    { title: 'Tasks', values: [['Job ID', 'Company Name', 'Task Done by (PSM)'], ['t1', 'ABC', 'PSM 1'], ['t2', 'XYZ', 'Faraaz']] },
  ]);
  const check = async (kind: string, tab: string) => (await w.api('admin@example.com', 'GET', `admin/sheet-preview?kind=${kind}&link=${ID}&tab=${encodeURIComponent(tab)}`)).body as any;
  assert.equal((await check('main', 'Companies')).ok, true);
  assert.match((await check('main', 'Companies')).summary, /1 company found/);
  const badMain = await check('main', 'Notes');
  assert.equal(badMain.ok, false);
  assert.match(badMain.error, /Company Name/);
  const task = await check('task', 'Tasks');
  assert.equal(task.ok, true);
  assert.match(task.summary, /2 task row/);
  assert.deepEqual(task.unknownMentors, ['Faraaz']);
  assert.equal((await check('task', 'Companies')).ok, false);
  assert.equal((await w.api('psm1@example.com', 'GET', `admin/sheet-preview?kind=task&link=${ID}&tab=Tasks`)).status, 403);
  assert.equal((await w.sql(`select count(*)::int n from psm_tracker.tasks`))[0].n, 0, 'nothing saved');
});
