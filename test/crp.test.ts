/** "All companies": the Main sheet's job list; companies ISE edits or adds jump to the top; the sheet is never written. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crpDetail, crpList, parseCrp, syncCrp } from '../src/server/crp';
import { world } from './helpers';

const MAIN = 'crp_main_sheet_000000000000000000000000000';
const HEAD = ['Company Name', 'Role', 'JOB ID', 'CRP Month', 'No of openings', 'CTC', 'Hubspot link', 'JD', 'Internal sheet Link', 'Company Sheet Link', 'ISE', 'Final Status'];
const row = (co: string, role: string, id: string, open: string, ctc: string, extra: string[] = []) => [co, role, id, 'Dec', open, ctc, 'https://hub/' + id, '#REF!', '', 'https://docs.google.com/spreadsheets/d/' + id + '/edit', 'Asha', ...extra];

test('parseCrp: blank company name continues the one above, broken formulas are dropped, links are read', () => {
  const r = parseCrp([HEAD, row('Acme', 'SDE', 'j1', '2', '10-12'), row('', 'QA', 'j2', '1', '8')]);
  assert.equal(r.length, 2);
  assert.equal(r[1].typed.company, 'Acme');
  assert.equal(r[0].links.hubspot, 'https://hub/j1');
  assert.equal(r[0].links.jd, undefined);
  assert.equal(r[0].data.JD, undefined);
});

test('sync: first import is the baseline, later edits and new rows come first', async () => {
  const w = await world();
  await w.sql(`insert into psm_tracker.settings (key, value) values ('main_spreadsheet_id', $1), ('main_sheet_name', 'CRPs') on conflict (key) do update set value = excluded.value`, [MAIN]);
  const rows = [HEAD, row('Acme', 'SDE', 'j1', '2', '10-12'), row('Beta', 'QA', 'j2', '1', '8'), row('Gamma', 'Ops', 'j3', '3', '6')];
  w.src.add(MAIN, [{ title: 'CRPs', values: rows }]);
  const before = JSON.stringify(rows);
  const a = await syncCrp(w.src);
  assert.deepEqual([a.rows, a.changed], [3, 0]);
  assert.deepEqual((await crpList()).companies.map((c) => c.company), ['Gamma', 'Beta', 'Acme']); // newest row first, nothing "updated" yet
  assert.equal((await crpList()).companies.every((c) => !c.updatedAt), true);

  w.src.edit(MAIN, 'CRPs', [HEAD, row('Acme', 'SDE', 'j1', '5', '10-12'), row('Beta', 'QA', 'j2', '1', '8'), row('Gamma', 'Ops', 'j3', '3', '6'), row('Delta', 'ML', 'j4', '1', '20')], new Date(Date.now() + 60_000));
  const b = await syncCrp(w.src);
  assert.equal(b.changed, 2);
  const names = (await crpList()).companies.map((c) => c.company);
  assert.deepEqual(names.slice(0, 2).sort(), ['Acme', 'Delta']);
  const acme = (await crpList()).companies.find((c) => c.company === 'Acme')!;
  assert.match(acme.updatedWhat, /No of openings/);
  assert.equal((await crpDetail('j1')).data['No of openings'], '5');
  assert.equal(JSON.stringify(rows), before); // our copy of the sheet untouched
  assert.equal(w.src.writes.length, 0);

  assert.equal((await syncCrp(w.src)).skipped, true); // sheet unchanged → no re-read
});

const closedNotes = (w: any) =>
  w.sql(`select psm_email, company_name, new_status, message from psm_tracker.notifications where type = 'COMPANY_CLOSED' order by id`);

test('"Final Status" turning to closed tells the PSM whose candidate applied there, and distinguishes who hired', async () => {
  const w = await world();
  await w.sql(`insert into psm_tracker.settings (key, value) values ('main_spreadsheet_id', $1), ('main_sheet_name', 'CRPs') on conflict (key) do update set value = excluded.value`, [MAIN]);
  // Rakesh (9876500001) is already psm1's pool candidate, from world()'s default pool
  await w.sql(`insert into psm_tracker.job_applications (mobile, job_key, company, role, job_id) values ('9876500001', 'j1', 'Simplismart', 'SDE', 'j1')`);
  w.src.add(MAIN, [{ title: 'CRPs', values: [HEAD, row('Simplismart', 'SDE', 'j1', '2', '10-12')] }]);
  await syncCrp(w.src); // baseline: open position, nothing to report
  assert.deepEqual(await closedNotes(w), []);

  w.src.edit(MAIN, 'CRPs', [HEAD, row('Simplismart', 'SDE', 'j1', '2', '10-12', ['Position closed from Other Sources'])], new Date(Date.now() + 60_000));
  await syncCrp(w.src);
  let notes = await closedNotes(w);
  assert.equal(notes.length, 1);
  assert.deepEqual([notes[0].psm_email, notes[0].company_name], ['psm1@example.com', 'Simplismart']);
  assert.match(notes[0].message, /hired from other sources, not through NxtWave/);

  // re-reading the same closed status never repeats the notification
  w.src.edit(MAIN, 'CRPs', [HEAD, row('Beta', 'QA', 'j9', '1', '8'), row('Simplismart', 'SDE', 'j1', '2', '10-12', ['Position closed from Other Sources'])], new Date(Date.now() + 120_000));
  await syncCrp(w.src);
  assert.equal((await closedNotes(w)).length, 1);

  // a different company closing, hired through us: a second, distinct notification
  await w.sql(`insert into psm_tracker.job_applications (mobile, job_key, company, role, job_id) values ('9876500001', 'j9', 'Beta', 'QA', 'j9')`);
  w.src.edit(MAIN, 'CRPs', [HEAD, row('Beta', 'QA', 'j9', '1', '8', ['Position closed from NxtWave']), row('Simplismart', 'SDE', 'j1', '2', '10-12', ['Position closed from Other Sources'])], new Date(Date.now() + 180_000));
  await syncCrp(w.src);
  notes = await closedNotes(w);
  assert.equal(notes.length, 2);
  assert.match(notes.find((n: any) => n.company_name === 'Beta')!.message, /hired through NxtWave/);
});
