/** Phase 5: the daily work log. One row per person per day in the day-plan sheet; durations per entry; manual text kept. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryLine, mergeCell, dayOfCell, showDuration, retryPendingDay, findDayCols } from '../src/server/dayplan';
import { expectOk, world } from './helpers';

const SHEET = 'dayplan_sheet_0000000000000000000000000000';
const TAB = '> 8';
const HEADER = ['Date', 'Start & Finish time', 'Owner', 'Company Name\n(if applicable)', 'Agenda / Task / Initiative for the day', 'Any other details', 'Completion Status\n(to be filled by EOD)', 'Completion Remarks'];
const E = (kind: string, start: string, end: string, extra: Record<string, unknown> = {}) => ({ kind, start, end, ...extra });

async function setup(rows: string[][] = [], configured = true) {
  const w = await world();
  w.at(60); // 10:00 IST on day 1 (2026-11-26)
  w.src.add(SHEET, [{ title: TAB, values: [HEADER, ...rows] }]);
  if (configured) await w.sql(`insert into psm_tracker.settings (key, value) values ('dayplan_sheet_id', $1), ('dayplan_tab', $2) on conflict (key) do update set value = excluded.value`, [SHEET, TAB]);
  const sheet = () => w.src.files.get(SHEET)!.tabs[0].values as string[][];
  return { w, sheet };
}

test('helpers: lines, durations, dates, header, merge', () => {
  assert.equal(entryLine({ kind: 'Mock interview', company: 'NK Securities', item_count: 3, note: '' }), 'Mock interview – NK Securities – 3 candidates');
  assert.equal(entryLine({ kind: 'Screening calls', company: '', item_count: 1, note: 'late' }), 'Screening calls – 1 call – late');
  assert.equal(entryLine({ kind: 'Other', company: '', item_count: null, note: '1. did X\n2. did Y\n\n3. did Z' }), 'Other – 1. did X, 2. did Y, 3. did Z');
  assert.equal(showDuration(120), '2h'); assert.equal(showDuration(90), '1h 30m'); assert.equal(showDuration(45), '45m');
  assert.equal(dayOfCell('1-Oct-2026'), '2026-10-01'); assert.equal(dayOfCell('2026-10-01'), '2026-10-01'); assert.equal(dayOfCell('46296'), '2026-10-01'); assert.equal(dayOfCell('hello'), '');
  assert.deepEqual(findDayCols([HEADER]), { header: 1, date: 1, time: 2, owner: 3, company: 4, agenda: 5, details: 6, status: 7, remarks: 8 });
  assert.deepEqual(mergeCell('typed by hand', '', ['a', 'b']), { manual: 'typed by hand', value: 'typed by hand\na\nb' });
  assert.deepEqual(mergeCell('a\nb', 'a\nb', ['a', 'b', 'c']), { manual: '', value: 'a\nb\nc' });
  assert.deepEqual(mergeCell('hand\na', 'a', ['a', 'z']), { manual: 'hand', value: 'hand\na\nz' });
});

test('first entry creates the row; the second goes into the same row with its own duration', async () => {
  const { w, sheet } = await setup([['25-Nov-2026', '', 'PSM 2', '', 'Someone else’s work', '', 'Done', '']]);
  const before = JSON.stringify(sheet()[1]);
  const r1 = await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Mock interview', '10:00', '11:00', { company: 'NK Securities', count: 3 })));
  assert.equal(r1.writeResult.status, 'WRITTEN');
  assert.equal(sheet().length, 3);
  assert.deepEqual([sheet()[2][2], sheet()[2][1], sheet()[2][3], sheet()[2][4]], ['PSM 1', '10:00-11:00', 'NK Securities', 'Mock interview – NK Securities – 3 candidates']);

  const r2 = await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Shortlisting', '15:00', '17:00', { company: 'Zoho' })));
  assert.equal(r2.totalMinutes, 180);
  assert.equal(sheet().length, 3, 'same row, no second row');
  assert.equal(sheet()[2][1], '10:00-11:00\n15:00-17:00');
  assert.equal(sheet()[2][3], 'NK Securities, Zoho');
  assert.equal(sheet()[2][4], 'Mock interview – NK Securities – 3 candidates\nShortlisting – Zoho');
  assert.equal(JSON.stringify(sheet()[1]), before, 'another person’s row is untouched');
});

test('an entry logged later in time but earlier in the day sorts into place; edit and delete rewrite the lines', async () => {
  const { w, sheet } = await setup();
  await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Shortlisting', '15:00', '17:00')));
  const r = await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Prep call', '10:00', '10:45', { company: 'Acme', count: 1 })));
  assert.equal(sheet()[1][4], 'Prep call – Acme – 1 candidate\nShortlisting');
  assert.equal(sheet()[1][1], '10:00-10:45\n15:00-17:00');
  const id = r.entries[0].id;
  await expectOk(w.api('psm1@example.com', 'POST', `dayplan/entries/${id}/update`, E('Prep call', '10:00', '11:30', { company: 'Acme', count: 2 })));
  assert.equal(sheet()[1][1], '10:00-11:30\n15:00-17:00');
  assert.equal(sheet()[1][4], 'Prep call – Acme – 2 candidates\nShortlisting');
  await expectOk(w.api('psm1@example.com', 'POST', `dayplan/entries/${id}/delete`));
  assert.equal(sheet()[1][4], 'Shortlisting'); assert.equal(sheet()[1][1], '15:00-17:00'); assert.equal(sheet()[1][3], '');
});

test('text typed by hand in the row is kept; the row is found by name and date', async () => {
  const { w, sheet } = await setup([['26-Nov-2026', '', 'psm 1 ', '', 'Started with a team call', '', '', '']]);
  await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('RSA', '12:00', '13:00', { company: 'Beta', count: 2 })));
  assert.equal(sheet().length, 2, 'used the existing row');
  assert.equal(sheet()[1][4], 'Started with a team call\nRSA – Beta – 2 candidates');
  assert.equal(sheet()[1][1], '\n12:00-13:00');
  await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Other', '14:00', '14:30', { note: 'misc' })));
  assert.equal(sheet()[1][4], 'Started with a team call\nRSA – Beta – 2 candidates\nOther – misc');
});

test('"Day done" writes Completion Status and Remarks; invalid input and other people’s days are refused', async () => {
  const { w, sheet } = await setup();
  await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Other', '10:00', '11:00')));
  await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/done', { status: 'Done', remarks: 'all good' }));
  assert.deepEqual([sheet()[1][6], sheet()[1][7]], ['Done', 'all good']);
  assert.equal((await w.api('psm1@example.com', 'POST', 'dayplan/done', { status: 'Maybe' })).status, 400);
  assert.equal((await w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Other', '11:00', '10:00'))).status, 400);
  assert.equal((await w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Dancing', '10:00', '11:00'))).status, 400);
  const mine = await expectOk(w.api('psm1@example.com', 'GET', 'dayplan'));
  assert.equal((await w.api('psm2@example.com', 'POST', `dayplan/entries/${mine.entries[0].id}/delete`)).status, 404);
});

test('without a sheet the entries are saved, marked pending, and written once the sheet is set', async () => {
  const { w, sheet } = await setup([], false);
  const r = await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Mock interview', '10:00', '11:00', { company: 'Acme' })));
  assert.equal(r.writeResult.status, 'PENDING');
  assert.equal(r.entries.length, 1);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('dayplan_sheet_id', $1), ('dayplan_tab', $2) on conflict (key) do update set value = excluded.value`, [SHEET, TAB]);
  assert.equal(await retryPendingDay(w.src), 1);
  assert.equal(sheet()[1][4], 'Mock interview – Acme');
  const d = await expectOk(w.api('psm1@example.com', 'GET', 'dayplan'));
  assert.equal(d.write.status, 'WRITTEN');
});

test('admin sees everyone’s day; a PSM cannot look at someone else', async () => {
  const { w } = await setup();
  await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Other', '10:00', '12:00')));
  const all = await expectOk(w.api('admin@example.com', 'GET', 'dayplan'));
  assert.equal(all.team.find((t: any) => t.email === 'psm1@example.com').minutes, 120);
  const one = await expectOk(w.api('admin@example.com', 'GET', 'dayplan?viewAs=psm1@example.com'));
  assert.equal(one.entries.length, 1); assert.equal(one.canEdit, false);
  const mine = await expectOk(w.api('psm2@example.com', 'GET', 'dayplan?viewAs=psm1@example.com'));
  assert.equal(mine.entries.length, 0);
});

test('times are optional: entries without times write only the task; a dash keeps lines level when only some have times', async () => {
  const { w, sheet } = await setup();
  const r = await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', { kind: 'RSA', company: 'Beta', count: 2 }));
  assert.equal(r.writeResult.status, 'WRITTEN');
  assert.equal(sheet()[1][4], 'RSA – Beta – 2 candidates');
  assert.equal(sheet()[1][1] ?? '', '');
  await expectOk(w.api('psm1@example.com', 'POST', 'dayplan/entries', E('Shortlisting', '15:00', '17:00')));
  assert.equal(sheet()[1][4], 'Shortlisting\nRSA – Beta – 2 candidates');
  assert.equal(sheet()[1][1], '15:00-17:00\n–');
  assert.equal((await w.api('psm1@example.com', 'POST', 'dayplan/entries', { kind: 'Other', start: '10:00' })).status, 400);
});
