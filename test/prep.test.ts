/**
 * Phase 3: the "Edge Team drill down" tab (made-up people, real column layout, shortened).
 * ISE picks a PSM in "Prep given by" → that PSM is notified once; the PSM records the prep / drilldown / RSA details in the
 * portal → exactly those cells are written to the row found again by candidate + mobile + company.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync } from '../src/server/sync';
import { dateSerial, parseInterviewDate, parsePrepSheet, showTime, timeFraction, toDateInput, toTimeInput } from '../src/server/prep';
import { expectOk, world } from './helpers';

const SHEET = 'psm_sheet_000000000000000000000000000000';
const TAB = 'Edge Team drill down';
const _d = new Date(Date.now() + 86_400_000); // tomorrow, so the interview is always "upcoming" whenever the tests run
const SOON = `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][_d.getMonth()]} ${_d.getDate()}, ${_d.getFullYear()}`;
const HEADER = ['Product', 'Date of entry', 'PC', 'Interview Date', 'Interview Timings', 'Job ID', 'Company Name', 'Candidate Name', 'Candidate\nMobile No',
  'Candidate Resume', 'Round Category', 'za', "Candidate's Status", 'Prep Given', 'Prep given by', 'Prep Date', 'Prep Time', 'Prep Document', 'Remarks',
  'HubSpot Link', '', 'Company Interview Mode', 'Meeting link ', 'Interview Recording Link', 'Transcript Link', 'Drilldown link', 'Completion Date & Time',
  'Drilldown by', 'Call Remarks', 'Remarks', 'Master Sheet Updation', 'RSA CALL by', 'Call Remarks on RSA', 'RSA Remarks', 'Links ', 'PC', 'CRM'];
const COL = (h: string, nth = 0) => HEADER.map((x, i) => [x.replace(/\s+/g, ' ').trim(), i] as const).filter(([x]) => x === h).map(([, i]) => i)[nth];

function row(candidate: string, mobile: string, company: string, by = '', extra: Record<string, string> = {}) {
  const r = HEADER.map(() => '');
  const set = (h: string, v: string, nth = 0) => { r[COL(h, nth)] = v; };
  set('Product', 'Edge'); set('Date of entry', 'Dec 2, 2026'); set('Interview Date', SOON); set('Interview Timings', '16:00 - 17:00');
  set('Company Name', company); set('Candidate Name', candidate); set('Candidate Mobile No', mobile); set('Round Category', 'TR2');
  set('za', 'TR1, TR2, HR'); set("Candidate's Status", 'Selected for Next round'); set('Prep given by', by);
  for (const [h, v] of Object.entries(extra)) set(h, v);
  return r;
}
async function setup(rows: string[][]) {
  const w = await world();
  await w.sql(`insert into psm_tracker.settings (key, value) values ('task_sheet_id', $1)`, [SHEET]);
  w.src.add(SHEET, [{ title: TAB, values: [HEADER, ...rows] }]);
  return w;
}
const prepNotes = (w: any, email: string) =>
  w.sql(`select candidate_name, mobile, company_name, stage_name, new_status, message from psm_tracker.notifications where type = 'PREP_ASSIGNED' and psm_email = $1 order by id`, [email]);
const K = (n: number) => encodeURIComponent('P:' + n);

test('parse: duplicate "Remarks" columns, multi-line headers, spacer rows', () => {
  const p = parsePrepSheet([HEADER, row('A', '9876500001', 'Acme', 'RAKESH'), HEADER.map(() => '')]);
  assert.equal(p.rows.length, 1);
  assert.equal(p.cols.prepRemarks, COL('Remarks', 0));
  assert.equal(p.cols.ddRemarks, COL('Remarks', 1));
  assert.equal(p.cols.mobile, COL('Candidate Mobile No'));
  assert.equal(p.cols.links, COL('Links'));
  assert.equal(p.rows[0].key, 'P:2');
  assert.equal(p.rows[0].v.prepBy, 'RAKESH');
  assert.deepEqual(p.warnings, []);
});

test('dates and times: the sheet formats, serial numbers, input values', () => {
  assert.equal(dateSerial('02-12-2026'), 46358);
  assert.equal(dateSerial('2026-12-02'), 46358);
  assert.equal(toDateInput('02-12-2026'), '2026-12-02');
  assert.equal(Math.round(timeFraction('6:05 PM')! * 1440), 18 * 60 + 5);
  assert.equal(showTime('18:05'), '6:05 PM');
  assert.equal(toTimeInput('6:05 PM'), '18:05');
  assert.equal(new Date(parseInterviewDate('Dec 4, 2026')!).toISOString(), '2026-12-03T18:30:00.000Z');
  assert.equal(parseInterviewDate('04-12-2026'), parseInterviewDate('Dec 4, 2026'));
});

test('first read is history; a later "Prep given by" notifies that PSM once, with the candidate details', async () => {
  const w = await setup([row('Old One', '9876500001', 'Acme', 'PSM 1'), row('Pending', '9876500002', 'Acme', '')]);
  const r0 = await runSync({ mode: 'full' });
  assert.equal(r0.prep?.notified, 0, 'history');
  assert.equal(r0.prep?.rows, 2);
  assert.deepEqual(await prepNotes(w, 'psm1@example.com'), []);

  // ISE assigns the pending row to PSM 2 ("PSM 2" is how the sheet spells it)
  w.at(5); w.edit(SHEET, TAB, [HEADER, row('Old One', '9876500001', 'Acme', 'PSM 1'), row('Pending', '9876500002', 'Acme', 'PSM 2')]);
  const r1 = await runSync({ mode: 'quick' });
  assert.equal(r1.prep?.notified, 1);
  const n = await prepNotes(w, 'psm2@example.com');
  assert.equal(n.length, 1);
  assert.deepEqual([n[0].candidate_name, n[0].mobile, n[0].company_name, n[0].stage_name, n[0].new_status], ['Pending', '9876500002', 'Acme', 'TR2', 'Selected for Next round']);
  assert.ok(n[0].message.includes(`Pending (9876500002) · Acme — TR2 on ${SOON} 16:00 - 17:00 · rounds: TR1, TR2, HR · status: Selected for Next round`), n[0].message);

  // nothing repeats on later checks
  for (let i = 1; i <= 3; i++) { w.at(5 + i); await runSync({ mode: 'full' }); }
  assert.equal((await prepNotes(w, 'psm2@example.com')).length, 1);

  // a second PSM added to the same row is notified; the first is not notified again
  w.at(20); w.edit(SHEET, TAB, [HEADER, row('Old One', '9876500001', 'Acme', 'PSM 1'), row('Pending', '9876500002', 'Acme', 'PSM 2, PSM 3')]);
  await runSync({ mode: 'quick' });
  assert.equal((await prepNotes(w, 'psm3@example.com')).length, 1);
  assert.equal((await prepNotes(w, 'psm2@example.com')).length, 1);

  // a new row at the bottom, assigned at once; a row whose prep is already marked given stays silent
  w.at(30); w.edit(SHEET, TAB, [HEADER, row('Old One', '9876500001', 'Acme', 'PSM 1'), row('Pending', '9876500002', 'Acme', 'PSM 2, PSM 3'),
    row('Fresh', '9876500004', 'Beta', 'PSM 1'), row('Done', '9876500005', 'Beta', 'PSM 1', { 'Prep Given': 'Yes' })]);
  await runSync({ mode: 'quick' });
  assert.deepEqual((await prepNotes(w, 'psm1@example.com')).map((x: any) => x.candidate_name), ['Fresh']);
  // the dashboard link: notification → prep row key
  const d = await expectOk(w.api('psm1@example.com', 'GET', 'dashboard'));
  assert.equal(d.notifications.find((x: any) => x.type === 'PREP_ASSIGNED')?.prepKey, 'P:4');
  assert.equal(d.prep.open, 2, 'Old One and Fresh still need prep; Done is marked given');
});

test('a row inserted in the middle shifts a later row into an already-scanned slot: the new occupant is never lost', async () => {
  const w = await setup([row('A', '9876500001', 'Co1', 'PSM 1'), row('B', '9876500002', 'Co1', 'PSM 2')]);
  await runSync({ mode: 'full' }); // baseline: both already counted as told
  assert.deepEqual((await prepNotes(w, 'psm2@example.com')).length, 0);

  // a new row is inserted between A and B: B shifts from row 3 into what used to be its own slot one row down
  w.at(5); w.edit(SHEET, TAB, [HEADER, row('A', '9876500001', 'Co1', 'PSM 1'), row('C', '9876500003', 'Co1', 'PSM 3'), row('B', '9876500002', 'Co1', 'PSM 2')]);
  const r1 = await runSync({ mode: 'quick' });
  assert.ok(r1.prep!.warnings.some((w2) => /rows were moved/.test(w2)), r1.prep!.warnings.join(' | '));

  // C (the new occupant of row 3) is not silently dropped
  assert.equal((await prepNotes(w, 'psm3@example.com')).length, 1);
  const all = await expectOk(w.api('admin@example.com', 'GET', 'prep'));
  assert.deepEqual(all.rows.map((x: any) => x.candidate).sort(), ['A', 'B', 'C']);
  // B is still tracked (now under row 4's key), not lost — even if it costs one repeat notice
  assert.equal((await prepNotes(w, 'psm2@example.com')).length, 1);
});

const reschedNotes = (w: any, email: string) =>
  w.sql(`select candidate_name, company_name, message from psm_tracker.notifications where type = 'PREP_RESCHEDULED' and psm_email = $1 order by id`, [email]);

test('interview date rescheduled after the PSM was already notified: notified again, with the new date; prep already given stays silent', async () => {
  const w = await setup([row('Cand', '9876500001', 'Acme', 'PSM 1', { 'Interview Date': 'Dec 17, 2099', 'Interview Timings': '10:00 - 11:00' })]);
  await runSync({ mode: 'full' }); // history: PSM 1 is already assigned, so counted as told from the start
  assert.deepEqual(await reschedNotes(w, 'psm1@example.com'), []);

  // the ISE moves the interview to the 19th: the same PSM is told again, this time with the new date
  w.at(10); w.edit(SHEET, TAB, [HEADER, row('Cand', '9876500001', 'Acme', 'PSM 1', { 'Interview Date': 'Dec 19, 2099', 'Interview Timings': '14:00 - 15:00' })]);
  const r1 = await runSync({ mode: 'quick' });
  assert.equal(r1.prep?.notified, 1);
  let resched = await reschedNotes(w, 'psm1@example.com');
  assert.equal(resched.length, 1);
  assert.ok(resched[0].message.includes('Dec 19, 2099, 14:00 - 15:00'), resched[0].message);
  assert.deepEqual(await prepNotes(w, 'psm1@example.com'), [], 'the one-time "assigned" notification never fires for a row known since history');

  // checking again with nothing changed never repeats it
  w.at(15); await runSync({ mode: 'full' });
  assert.equal((await reschedNotes(w, 'psm1@example.com')).length, 1);

  // moved again, to the 25th: a second, separate reschedule notification
  w.at(20); w.edit(SHEET, TAB, [HEADER, row('Cand', '9876500001', 'Acme', 'PSM 1', { 'Interview Date': 'Dec 25, 2099', 'Interview Timings': '14:00 - 15:00' })]);
  await runSync({ mode: 'quick' });
  resched = await reschedNotes(w, 'psm1@example.com');
  assert.equal(resched.length, 2);

  // once prep is marked given, a further date change is not reported
  w.at(25); w.edit(SHEET, TAB, [HEADER, row('Cand', '9876500001', 'Acme', 'PSM 1', { 'Interview Date': 'Dec 25, 2099', 'Interview Timings': '14:00 - 15:00', 'Prep Given': 'Yes' })]);
  await runSync({ mode: 'quick' });
  w.at(30); w.edit(SHEET, TAB, [HEADER, row('Cand', '9876500001', 'Acme', 'PSM 1', { 'Interview Date': 'Dec 26, 2099', 'Interview Timings': '14:00 - 15:00', 'Prep Given': 'Yes' })]);
  await runSync({ mode: 'quick' });
  assert.equal((await reschedNotes(w, 'psm1@example.com')).length, 2, 'prep already given: no reschedule notice');
});

test('PSM submits prep: exactly those cells are written, formats right, and nobody is notified for it', async () => {
  const w = await setup([row('Cand', '9876500001', 'Acme', 'PSM 1', { 'Remarks': 'ISE note', 'Job ID': 'j1' })]);
  await runSync({ mode: 'full' });
  w.at(5); w.edit(SHEET, TAB, [HEADER, row('Cand', '9876500001', 'Acme', 'PSM 1', { 'Remarks': 'ISE note', 'Job ID': 'j1' }), row('Other', '9876500009', 'Acme', 'PSM 1')]);
  await runSync({ mode: 'quick' });
  const before = JSON.stringify(w.src.files.get(SHEET)!.tabs[0].values);

  const res = await expectOk(w.api('psm1@example.com', 'POST', `prep/${K(2)}/submit`, {
    prepGiven: 'yes', prepBy: 'psm 1', prepDate: '2026-12-02', prepTime: '18:05', prepDoc: 'https://docs.google.com/document/d/abc', prepRemarks: '=cmd|calc',
  }));
  assert.equal(res.row.write.status, 'WRITTEN');
  const sheet = w.src.files.get(SHEET)!.tabs[0].values as string[][];
  const r = sheet[1];
  assert.equal(r[COL('Prep Given')], 'Yes');
  assert.equal(r[COL('Prep given by')], 'PSM 1');
  assert.equal(r[COL('Prep Date')], '46358');           // a real date number (the account writer also sets dd-mm-yyyy)
  assert.equal(Number(r[COL('Prep Time')]).toFixed(6), (1085 / 1440).toFixed(6)); // 6:05 PM as a fraction of a day
  assert.equal(r[COL('Prep Document')], 'https://docs.google.com/document/d/abc');
  assert.equal(r[COL('Remarks', 0)], '=cmd|calc');       // prep remarks (first "Remarks")
  assert.equal(r[COL('Remarks', 1)], '');                // drilldown remarks untouched
  // only the cells that differ were written (Prep given by was already PSM 1)
  const after = JSON.parse(JSON.stringify(sheet)); const was = JSON.parse(before);
  const diff: string[] = [];
  after.forEach((rr: string[], i: number) => rr.forEach((v, j) => { if (v !== (was[i]?.[j] ?? '')) diff.push(`${i + 1}:${HEADER[j]}`); }));
  assert.deepEqual(diff.sort(), ['2:Prep Date', '2:Prep Document', '2:Prep Given', '2:Prep Time', '2:Remarks']);
  assert.equal((await prepNotes(w, 'psm1@example.com')).length, 1, 'only the Other row notified; the row written from the portal is silent');
  // history of the row
  const g = await expectOk(w.api('psm1@example.com', 'GET', `prep/${K(2)}`));
  assert.equal(g.row.prepGiven, 'Yes');
  assert.deepEqual(g.audit.map((a: any) => a.action), ['WRITTEN', 'SUBMIT']);
});

test('drilldown + RSA fields; a wrong dropdown value is refused; another PSM may still open the row by key and submit for it, but it stays off their own "mine" list', async () => {
  const w = await setup([row('Cand', '9876500001', 'Acme', 'PSM 1')]);
  await runSync({ mode: 'full' });
  const ok = await expectOk(w.api('psm1@example.com', 'POST', `prep/${K(2)}/submit`, {
    ddLink: 'https://docs.google.com/document/d/dd', ddDoneAt: 'Dec 4 & 18.00', ddBy: 'Rakesh', ddCallRemarks: 'Call Done', ddRemarks: 'Went well',
    rsaBy: 'Gaurav', rsaCallRemarks: 'Didn\'t respond', rsaRemarks: 'retry', links: 'https://x.y/z',
  }));
  assert.equal(ok.row.write.status, 'WRITTEN');
  const r = (w.src.files.get(SHEET)!.tabs[0].values as string[][])[1];
  assert.deepEqual([r[COL('Drilldown link')], r[COL('Completion Date & Time')], r[COL('Drilldown by')], r[COL('Call Remarks')], r[COL('Remarks', 1)]],
    ['https://docs.google.com/document/d/dd', 'Dec 4 & 18.00', 'Rakesh', 'Call Done', 'Went well']);
  assert.deepEqual([r[COL('RSA CALL by')], r[COL('Call Remarks on RSA')], r[COL('RSA Remarks')], r[COL('Links')]], ['Gaurav', "Didn't respond", 'retry', 'https://x.y/z']);

  const bad = await w.api('psm1@example.com', 'POST', `prep/${K(2)}/submit`, { prepGiven: 'maybe' });
  assert.equal(bad.status, 400);
  // psm2 picks it up from Total: can open it by key and submit, even though it was never assigned to them...
  assert.equal((await w.api('psm2@example.com', 'GET', `prep/${K(2)}`)).status, 200);
  const given = await expectOk(w.api('psm2@example.com', 'POST', `prep/${K(2)}/submit`, { prepGiven: 'Yes' }));
  assert.equal(given.row.prepGiven, 'Yes');
  // ...but "Prep given by" already said "PSM 1" (from the sheet), so psm2 submitting does not relabel it as theirs
  assert.equal(given.row.prepBy, 'PSM 1');
  const mine = await expectOk(w.api('psm2@example.com', 'GET', 'prep'));
  assert.equal(mine.rows.length, 0, 'their default "mine" list is unaffected');
  const total = await expectOk(w.api('psm2@example.com', 'GET', 'prep?total=1'));
  assert.equal(total.rows.length, 1, 'but Total shows every interview');
  const admin = await expectOk(w.api('admin@example.com', 'GET', 'prep'));
  assert.equal(admin.rows.length, 1);
});

test('a candidate nobody has claimed yet: "Prep given by" is credited to whoever submits first, then the row is theirs', async () => {
  const w = await setup([row('Unclaimed', '9876500009', 'Acme', '')]); // no ISE has picked a PSM yet
  await runSync({ mode: 'full' });
  const before = await expectOk(w.api('psm2@example.com', 'GET', `prep/${K(2)}`));
  assert.equal(before.row.prepBy, '');
  const after = await expectOk(w.api('psm2@example.com', 'POST', `prep/${K(2)}/submit`, { ddBy: 'Rakesh' }));
  assert.equal(after.row.prepBy, 'PSM 2', 'credited to whoever picked it up');
  const r = (w.src.files.get(SHEET)!.tabs[0].values as string[][])[1];
  assert.equal(r[COL('Prep given by')], 'PSM 2');
  const mine = await expectOk(w.api('psm2@example.com', 'GET', 'prep'));
  assert.equal(mine.rows.length, 1, 'now shows on their own "mine" list too, via the normal assigned_emails match');
  // a second submission by someone else does not relabel it again
  const other = await expectOk(w.api('psm1@example.com', 'POST', `prep/${K(2)}/submit`, { ddRemarks: 'also helped' }));
  assert.equal(other.row.prepBy, 'PSM 2');
});

test('Completion Date & Time is stamped automatically the first time a drill-down detail is saved, and never overwritten after', async () => {
  const w = await setup([row('Cand', '9876500001', 'Acme', 'PSM 1'), row('Other', '9876500002', 'Acme', 'PSM 1')]);
  await runSync({ mode: 'full' });
  const a = await expectOk(w.api('psm1@example.com', 'POST', `prep/${K(2)}/submit`, { ddBy: 'Rakesh' }));
  const stamped = a.row.values.ddDoneAt;
  assert.ok(/^\d{1,2}-\d{1,2}-\d{4} \d{1,2}:\d{2}(AM|PM)$/.test(stamped), `expected a stamped date-time, got "${stamped}"`);
  // editing another drilldown detail later does not move the stamp
  const b = await expectOk(w.api('psm1@example.com', 'POST', `prep/${K(2)}/submit`, { ddRemarks: 'added more detail' }));
  assert.equal(b.row.values.ddDoneAt, stamped);
  // a value the PSM gave themselves is kept as-is, never replaced
  const c = await expectOk(w.api('psm1@example.com', 'POST', `prep/${K(3)}/submit`, { ddBy: 'Rakesh', ddDoneAt: 'Dec 4 & 18.00' }));
  assert.equal(c.row.values.ddDoneAt, 'Dec 4 & 18.00');
});

test('the standalone RSA tab: every row (not scoped to a PSM), latest interview first; any PSM may fill in the RSA fields', async () => {
  const w = await setup([
    row('Earlier', '9876500001', 'Acme', 'PSM 1', { 'Interview Date': 'Dec 1, 2099' }),
    row('Later', '9876500002', 'Beta', 'PSM 2', { 'Interview Date': 'Dec 20, 2099' }),
  ]);
  await runSync({ mode: 'full' });

  // psm2 is not assigned this prep row (it wouldn't show on their default /prep list), but RSA calls cut across every row
  assert.equal((await w.api('psm2@example.com', 'GET', `prep/${K(2)}`)).status, 200);
  const list = await expectOk(w.api('psm2@example.com', 'GET', 'rsa'));
  assert.deepEqual(list.rows.map((r: any) => r.candidate), ['Later', 'Earlier']); // latest interview first

  const res = await expectOk(w.api('psm2@example.com', 'POST', `rsa/${K(2)}/submit`, { rsaBy: 'Rakesh', rsaCallRemarks: 'Call Done', rsaRemarks: 'all good', links: 'https://x.y/z' }));
  assert.equal(res.write.write_status, 'WRITTEN');
  const r = (w.src.files.get(SHEET)!.tabs[0].values as string[][])[1]; // row 2 = Earlier
  assert.deepEqual([r[COL('RSA CALL by')], r[COL('Call Remarks on RSA')], r[COL('RSA Remarks')], r[COL('Links')]], ['Rakesh', 'Call Done', 'all good', 'https://x.y/z']);
  // only the RSA fields may be written through this endpoint
  assert.equal((await w.api('psm2@example.com', 'POST', `rsa/${K(3)}/submit`, { prepGiven: 'Yes' })).status, 400);
});

test('the row is found again after the sheet changed (row inserted above); a moved-away row fails clearly', async () => {
  const w = await setup([row('Cand', '9876500001', 'Acme', 'PSM 1')]);
  await runSync({ mode: 'full' });
  w.at(5); w.edit(SHEET, TAB, [HEADER, row('Newcomer', '9876500008', 'Zed', ''), row('Cand', '9876500001', 'Acme', 'PSM 1')]); // someone inserted a row above
  const ok = await expectOk(w.api('psm1@example.com', 'POST', `prep/${K(2)}/submit`, { prepGiven: 'Yes', prepRemarks: 'done' }));
  assert.equal(ok.row.write.status, 'WRITTEN');
  const v = w.src.files.get(SHEET)!.tabs[0].values as string[][];
  assert.equal(v[2][COL('Prep Given')], 'Yes');
  assert.equal(v[1][COL('Prep Given')], '', 'the inserted row is untouched');

  w.edit(SHEET, TAB, [HEADER, row('Newcomer', '9876500008', 'Zed', '')]); // the candidate's row is gone
  const gone = await expectOk(w.api('psm1@example.com', 'POST', `prep/${K(2)}/submit`, { prepGiven: 'DNP' }));
  assert.equal(gone.row.write.status, 'FAILED');
  assert.match(gone.row.write.error, /no longer in the sheet/);
});

test('no write access yet: the update is kept as PENDING and written by a later check', async () => {
  const w = await setup([row('Cand', '9876500001', 'Acme', 'PSM 1')]);
  await runSync({ mode: 'full' });
  w.src.canWrite = false;
  const res = await expectOk(w.api('psm1@example.com', 'POST', `prep/${K(2)}/submit`, { prepGiven: 'Yes', prepRemarks: 'later' }));
  assert.equal(res.row.write.status, 'PENDING');
  assert.equal(res.row.prepGiven, 'Yes', 'the pending value is what the PSM sees');
  assert.equal((w.src.files.get(SHEET)!.tabs[0].values as string[][])[1][COL('Prep Given')], '');
  w.src.canWrite = true; w.at(5);
  await runSync({ mode: 'quick' });
  assert.equal((w.src.files.get(SHEET)!.tabs[0].values as string[][])[1][COL('Prep Given')], 'Yes');
  const g = await expectOk(w.api('psm1@example.com', 'GET', `prep/${K(2)}`));
  assert.equal(g.row.write.status, 'WRITTEN');
});

test('a row typed cell by cell (company and "Prep given by" filled after the name) still notifies', async () => {
  const w = await setup([row('Old One', '9876500001', 'Acme', 'PSM 1')]);
  await w.sql(`update psm_tracker.users set aliases = 'RAKESH' where email = 'psm1@example.com'`);
  await runSync({ mode: 'full' });                                              // baseline
  w.at(10); w.edit(SHEET, TAB, [HEADER, row('Old One', '9876500001', 'Acme', 'PSM 1'), row('Ketan', '8955051159', '')]);
  await runSync({ mode: 'quick' });                                             // first seen with the company still blank
  assert.equal((await prepNotes(w, 'psm1@example.com')).length, 0);
  w.at(12); w.edit(SHEET, TAB, [HEADER, row('Old One', '9876500001', 'Acme', 'PSM 1'), row('Ketan', '8955051159', 'NxtWave - AI Product Engineer', 'RAKESH')]);
  await runSync({ mode: 'quick' });
  const n = await prepNotes(w, 'psm1@example.com');
  assert.equal(n.length, 1);
  assert.equal(n[0].candidate_name, 'Ketan');
  const rows = await w.sql(`select present, company_name from psm_tracker.prep_rows where candidate_name = 'Ketan'`);
  assert.deepEqual(rows.map((r: any) => [r.present, r.company_name]), [[true, 'NxtWave - AI Product Engineer']]);
});
