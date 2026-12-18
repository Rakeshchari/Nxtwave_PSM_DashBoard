/** Transcript → drill-down: only the company's PSM, only transcript-backed items, one new tab, only the link cell written. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectList, createDrilldownTab, draftFromTranscript, setTabWriter } from '../src/server/collect';
import { setDocReader } from '../src/server/drilldowns';
import { docTabPlan } from '../src/server/google-account';
import { runSync } from '../src/server/sync';
import { expectOk, world } from './helpers';

const SHEET = 'psm_sheet_000000000000000000000000000000';
const TAB = 'Edge Team drill down';
const DOC = 'doc_simplismart_000000000000000000000000';
const HEADER = ['Product', 'Date of entry', 'PC', 'Interview Date', 'Interview Timings', 'Job ID', 'Company Name', 'Candidate Name', 'Candidate\nMobile No',
  'Candidate Resume', 'Round Category', 'za', "Candidate's Status", 'Prep Given', 'Prep given by', 'Prep Date', 'Prep Time', 'Prep Document', 'Remarks',
  'HubSpot Link', '', 'Company Interview Mode', 'Meeting link ', 'Interview Recording Link', 'Transcript Link', 'Drilldown link', 'Completion Date & Time',
  'Drilldown by', 'Call Remarks', 'Remarks', 'Master Sheet Updation', 'RSA CALL by', 'Call Remarks on RSA', 'RSA Remarks', 'Links ', 'PC', 'CRM'];
const at = (h: string) => HEADER.findIndex((x) => x.replace(/\s+/g, ' ').trim() === h);
function row(candidate: string, mobile: string, status: string, link = '', by = '') {
  const r = HEADER.map(() => '');
  const set = (h: string, v: string) => { r[at(h)] = v; };
  set('Interview Date', 'Dec 4, 2026'); set('Company Name', 'Simplismart'); set('Candidate Name', candidate); set('Candidate Mobile No', mobile); set('Round Category', 'TR2');
  set("Candidate's Status", status); set('PC', 'Akanksha'); set('Drilldown link', link); set('Prep given by', by);
  return r;
}
const TRANSCRIPT = 'PSM: So what did they ask you in the second round? Candidate: First they asked me to design an order management system for a restaurant and write the code. '
  + 'Then they asked how I would count orders by pincode. Overall I finished the first task but not the second one, and they did not allow any AI tools during the round. '.repeat(1);

test('only the company PSM; invented items are dropped; one new tab; only the link is written', async () => {
  const w = await world();
  await w.sql(`insert into psm_tracker.settings (key, value) values ('task_sheet_id', $1)`, [SHEET]);
  w.src.add(SHEET, [{ title: TAB, values: [HEADER, row('Asha', '9876500001', 'Rejected'), row('Ravi', '9876500002', 'Rejected', `https://docs.google.com/document/d/${DOC}/edit?tab=t.0`), row('Meena', '9876500003', 'Selected')] }]);
  await runSync({ mode: 'full' });
  await w.sql(`update psm_tracker.users set pc_names = 'Akanksha' where email = 'psm1@example.com'`);
  setDocReader(async () => ({ title: 'Simplismart - Drilldowns', tabs: [{ id: 't.0', title: 'Ravi - TR2', text: 'x'.repeat(60) }] }));
  const added: any[] = [];
  setTabWriter({
    addTab: async (docId, title, lines) => { added.push({ docId, title, lines }); return { tabId: 't.new', url: `https://docs.google.com/document/d/${docId}/edit?tab=t.new` }; },
    newDoc: async () => { throw new Error('should not create a new document'); },
  });
  process.env.MISTRAL_API_KEY = 'm-key';
  const fake = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
    interviewDate: '',
    topics: [{ topic: 'Low-Level Design (LLD) & Coding', questions: [
      { text: 'Design and code an order management system for a restaurant.', quote: 'design an order management system for a restaurant and write the code' },
      { text: 'Design a parking lot.', quote: 'design a parking lot with elevators' }] },
    { topic: 'Follow-up', questions: [{ text: 'How would you count orders by pincode?', quote: 'how I would count orders by pincode' }] }],
    flow: [], performance: [{ text: 'AI tools were not allowed.', quote: 'they did not allow any AI tools during the round' }],
  }) } }] }), { status: 200 })) as typeof fetch;
  const me = { email: 'psm1@example.com', name: 'PSM 1', role: 'PSM' } as any;
  const other = { email: 'psm2@example.com', name: 'PSM 2', role: 'PSM' } as any;
  try {
    const list = await collectList(me);
    assert.deepEqual(list.rows.map((r) => [r.candidate, r.rejected, !!r.ddLink]).sort(), [['Asha', true, false], ['Meena', false, false], ['Ravi', true, true]]);
    assert.deepEqual((await collectList(other)).rows, []);
    assert.equal((await expectOk(w.api('psm1@example.com', 'GET', 'drilldowns/collect'))).rows.length, 3);

    const key = list.rows.find((r) => r.candidate === 'Asha')!.key;
    await assert.rejects(draftFromTranscript(other, key, { transcript: TRANSCRIPT }, fake), /do not follow/);
    await assert.rejects(draftFromTranscript(me, key, { transcript: 'too short' }, fake), /transcript/);
    const d = await draftFromTranscript(me, key, { transcript: TRANSCRIPT }, fake);
    assert.equal(d.dropped, 1, 'the parking lot has no quote in the transcript');
    assert.equal(d.title, 'Asha - TR2');
    assert.ok(d.text.includes('Interview Date: Dec 4, 2026') && d.text.includes('- How would you count orders by pincode?') && !/parking/i.test(d.text));
    assert.ok(d.text.includes('Performance:'));

    await assert.rejects(createDrilldownTab(other, key, { text: d.text }, w.src), /do not follow/);
    const done = await createDrilldownTab(me, key, { text: d.text }, w.src);
    assert.equal(added.length, 1);
    assert.equal(added[0].docId, DOC);
    assert.equal(added[0].title, 'Asha - TR2');
    assert.equal(done.url, `https://docs.google.com/document/d/${DOC}/edit?tab=t.new`);
    assert.equal(done.sheet.status, 'WRITTEN');
    const cells = w.src.writes.flatMap((x: any) => x.cells ?? [x]);
    assert.equal(cells.length, 2, 'the Drilldown link cell, plus a first-time Completion Date & Time stamp');
    assert.equal(String(cells.find((c: any) => c.col === at('Drilldown link') + 1)?.value), done.url);
    assert.ok(cells.some((c: any) => c.col === at('Completion Date & Time') + 1), 'Completion Date & Time was stamped');
    // the interview already has a drill-down link: adding another call does not refuse — it adds a second tab
    // and points the Drilldown link cell at the newest one, leaving the first tab untouched
    const again = await createDrilldownTab(me, key, { text: d.text }, w.src);
    assert.equal(added.length, 2, 'adds a second tab instead of refusing');
    assert.equal(again.sheet.status, 'WRITTEN');
  } finally {
    setTabWriter(null); setDocReader(null); delete process.env.MISTRAL_API_KEY;
  }
});

test('two JDs at the same company: a new drill-down call goes into THAT JD\'s own document, never the other JD\'s', async () => {
  const w = await world();
  const DOC2 = 'doc_apmoller_jd2_0000000000000000000000000';
  await w.sql(`insert into psm_tracker.crp_companies (key, row_no, company, role, job_id) values
    ('job-jd1', 1, 'AP Moller', 'Fullstack Developer', 'JD1'), ('job-jd2', 2, 'AP Moller', 'Data Analyst', 'JD2')`);
  await w.sql(`insert into psm_tracker.prep_rows (row_key, sheet_row, present, company_name, candidate_name, assigned_emails, fields_json) values
    ('P:20', 20, true, 'AP Moller', 'Seen1', ',', $1),
    ('P:21', 21, true, 'AP Moller', 'Seen2', ',', $2),
    ('P:22', 22, true, 'AP Moller', 'NewCand', ',', $3)`,
    [JSON.stringify({ jobId: 'JD1', round: 'TR1', ddLink: `https://docs.google.com/document/d/${DOC}/edit?tab=t.0` }),
      JSON.stringify({ jobId: 'JD2', round: 'TR1', ddLink: `https://docs.google.com/document/d/${DOC2}/edit?tab=t.0` }),
      JSON.stringify({ jobId: 'JD2', round: 'TR1' })]);
  setDocReader(async (id) => ({ title: id, tabs: [{ id: 't.0', title: 'X - TR1', text: 'note' }] }));
  const added: any[] = [];
  setTabWriter({
    addTab: async (docId, title, lines) => { added.push({ docId, title, lines }); return { tabId: 't.new', url: `https://docs.google.com/document/d/${docId}/edit?tab=t.new` }; },
    newDoc: async () => { throw new Error('should not create a new document: JD2 already has one'); },
  });
  const admin = { email: 'admin@example.com', name: 'Admin', role: 'ADMIN' } as any;
  try {
    const done = await createDrilldownTab(admin, 'P:22', { text: 'x'.repeat(25) });
    assert.equal(added.length, 1);
    assert.equal(added[0].docId, DOC2, "went into JD2's own document, not JD1's");
    assert.equal(done.url, `https://docs.google.com/document/d/${DOC2}/edit?tab=t.new`);
  } finally { setDocReader(null); setTabWriter(null); }
});

test('a row assigned to a PSM shows in their call list even when they do not follow that company\'s ISE', async () => {
  const w = await world();
  await w.sql(`insert into psm_tracker.settings (key, value) values ('task_sheet_id', $1)`, [SHEET]);
  // "Zeta" has an ISE psm1 does not follow (psm1 follows 'Akanksha', not 'Priya'), but psm1 is named "Prep given by"
  const zeta = HEADER.map(() => '');
  const set = (h: string, v: string) => { zeta[at(h)] = v; };
  set('Interview Date', 'Dec 4, 2026'); set('Company Name', 'Zeta'); set('Candidate Name', 'Nitin'); set('Candidate Mobile No', '9876500009');
  set('Round Category', 'TR2'); set("Candidate's Status", 'Rejected'); set('PC', 'Priya'); set('Prep given by', 'PSM 1');
  w.src.add(SHEET, [{ title: TAB, values: [HEADER, zeta] }]);
  await runSync({ mode: 'full' });
  await w.sql(`update psm_tracker.users set pc_names = 'Akanksha' where email = 'psm1@example.com'`);
  const me = { email: 'psm1@example.com', name: 'PSM 1', role: 'PSM' } as any;
  const other = { email: 'psm2@example.com', name: 'PSM 2', role: 'PSM' } as any;
  assert.deepEqual((await collectList(me)).rows.map((r) => r.candidate), ['Nitin']);
  assert.deepEqual((await collectList(other)).rows, []);
});

test('docTabPlan: one insert, bold headings, bullets', () => {
  const r = docTabPlan(['Interview Date: Dec 4', '# LLD', '- Design X', '- Design Y'], 't.9');
  assert.equal(r[0].insertText.text, 'Interview Date: Dec 4\nLLD\nDesign X\nDesign Y\n');
  assert.equal(r[0].insertText.location.tabId, 't.9');
  assert.deepEqual(r.slice(1).map((x: any) => Object.keys(x)[0]), ['updateTextStyle', 'createParagraphBullets', 'createParagraphBullets']);
  assert.equal(r[1].updateTextStyle.range.startIndex, 23);
});
