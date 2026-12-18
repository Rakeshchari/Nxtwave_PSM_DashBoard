/** Prep documents: only the company's own drill-down tabs, Gemini with Mistral as backup, readable by everyone. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companyKey, generatePrepDoc, redact, setDocPublisher, setDocReader, setDocTrasher } from '../src/server/drilldowns';
import { docTabs } from '../src/server/google-account';
import { guideBlocks, guideDocx } from '../src/server/prep-docx';
import { expectOk, world } from './helpers';

const OWN = 'doc_simplismart_000000000000000000000000';
const OTHER = 'doc_cashfree_00000000000000000000000000';
const link = (id: string) => `https://docs.google.com/document/d/${id}/edit?tab=t.0`;

test('company names and personal details are normalised', () => {
  assert.equal(companyKey('PharmEasy - Backend role'), companyKey('pharmeasy'));
  assert.equal(companyKey('Stan- frontend batch-2'), 'stan');
  assert.equal(companyKey('Neurealm(New JD)'), 'neurealm');
  assert.equal(redact('call 98765 00001 or +91 9876500002, a.b@x.co.in'), 'call [phone] or [phone], [email]');
});

test('a guide becomes a Word file: title, facts table, boxes, ruled sections and bullets', async () => {
  const md = '# TR2 ROUND\n## Intern — Guide\n*Based on 2*\n\n| The round | Technical |\n| --- | --- |\n\n> **START HERE**\n> **Lead.** text\n\n## 1. Project · HIGHEST PRIORITY\n### Prepare\n- **A** — b\n- c';
  assert.equal(guideBlocks(md).length, 11); // 3 title lines, table+gap, box+gap, section, label, 2 bullets
  const file = guideDocx(md);
  assert.equal(file.subarray(0, 2).toString(), 'PK');
});

test('docTabs reads every tab, child tabs and tables included', () => {
  const para = (t: string) => ({ paragraph: { elements: [{ textRun: { content: t } }] } });
  const tabs = docTabs({ tabs: [{ tabProperties: { tabId: 't.0', title: 'Asha_TR1' }, documentTab: { body: { content: [para('Q1\n'), { table: { tableRows: [{ tableCells: [{ content: [para('a')] }, { content: [para('b')] }] }] } }] } },
    childTabs: [{ tabProperties: { tabId: 't.1', title: 'Code' }, documentTab: { body: { content: [para('x\n')] } } }] }] });
  assert.deepEqual(tabs.map((t) => t.title), ['Asha_TR1', 'Asha_TR1 › Code']);
  assert.equal(tabs[0].text, 'Q1\na | b\n');
});

test('generate: any signed-in PSM, own company tabs only, backup model, everyone can read', async () => {
  const w = await world();
  const add = (key: string, row: number, company: string, doc: string, emails: string, round = 'TR1') =>
    w.sql(`insert into psm_tracker.prep_rows (row_key, sheet_row, present, company_name, candidate_name, assigned_emails, fields_json) values ($1, $2, true, $3, 'Rakesh', $4, $5)`,
      [key, row, company, emails, JSON.stringify({ company, round, ddLink: link(doc) })]);
  await add('P:5', 5, 'Simplismart', OWN, ',psm1@example.com,');
  await add('P:6', 6, 'Cashfree', OTHER, ',psm2@example.com,');
  await add('P:7', 7, 'Cashfree', OTHER, ',');
  await add('P:8', 8, 'Simplismart', OTHER, ','); // wrong link pasted on one row
  setDocReader(async (id) => ({ title: id === OWN ? 'Simplismart - Drilldowns' : 'Cashfree', tabs: [{ id: 't.0', title: 'Asha_TR1', text: 'Asked about closures and the event loop. Phone 9876500009 ' + id }] }));
  const made: string[] = [];
  setDocPublisher(async (title) => { made.push(title); return { url: 'https://docs.google.com/document/d/new/edit', shared: 'anyone' }; });
  const sent: { url: string; body: string }[] = [];
  const fakeFetch = (async (url: any, init: any) => {
    sent.push({ url: String(url), body: init.body });
    return String(url).includes('googleapis')
      ? new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 429 })
      : new Response(JSON.stringify({ choices: [{ message: { content: '# Prep\n- closures' } }] }), { status: 200 });
  }) as typeof fetch;
  process.env.GEMINI_API_KEY = 'g-key';
  process.env.MISTRAL_API_KEY = 'm-key';
  try {
    const opts = await expectOk(w.api('psm1@example.com', 'GET', 'prep/P%3A5/drilldowns'));
    assert.deepEqual(opts.docs.map((d: any) => d.docId), [OWN]);
    // not assigned to this row, but can still open it (e.g. picked up from Total) — still only ITS OWN company's docs
    assert.deepEqual((await expectOk(w.api('psm2@example.com', 'GET', 'prep/P%3A5/drilldowns'))).docs.map((d: any) => d.docId), [OWN]);

    const me = { email: 'psm1@example.com', name: 'PSM 1', role: 'PSM' } as any;
    await assert.rejects(generatePrepDoc(me, 'P:5', { tabs: [`${OTHER}/t.0`] }, fakeFetch));
    assert.equal(sent.length, 0);
    const doc = await generatePrepDoc(me, 'P:5', { tabs: [`${OWN}/t.0`] }, fakeFetch);
    assert.equal(doc.content, '# Prep\n- closures');
    assert.deepEqual(doc.sources, ['Asha_TR1']);
    assert.equal(doc.docUrl, 'https://docs.google.com/document/d/new/edit');
    assert.deepEqual(made, ['Simplismart - TR1 - Interview prep']);
    await expectOk(w.api('psm1@example.com', 'POST', `prepdocs/${doc.id}/googledoc`));
    assert.equal(made.length, 1); // never created twice
    assert.equal(sent.length, 2); // Gemini failed, Mistral answered
    assert.ok(sent[1].body.includes('event loop') && !sent[1].body.includes('9876500009'));

    assert.equal((await expectOk(w.api('psm3@example.com', 'GET', 'prepdocs'))).docs.length, 1);
    assert.equal((await expectOk(w.api('psm3@example.com', 'GET', `prepdocs/${doc.id}`))).content, doc.content);
    assert.equal((await w.api(null, 'GET', 'prepdocs')).status, 401);
    assert.equal(w.src.writes.length, 0);

    // delete: only whoever made it or an admin; the Google Doc goes to the bin
    const trashed: string[] = [];
    setDocTrasher(async (url) => { trashed.push(url); return true; });
    assert.equal((await w.api('psm3@example.com', 'DELETE', `prepdocs/${doc.id}`)).status, 403);
    assert.equal((await expectOk(w.api('psm1@example.com', 'GET', 'prep/P%3A5/drilldowns'))).saved[0].canDelete, true);
    assert.equal((await expectOk(w.api('psm1@example.com', 'DELETE', `prepdocs/${doc.id}`))).trashed, true);
    assert.deepEqual(trashed, ['https://docs.google.com/document/d/new/edit']);
    assert.equal((await w.api('psm1@example.com', 'GET', `prepdocs/${doc.id}`)).status, 404);

    assert.equal((await w.api('psm1@example.com', 'PUT', 'admin/prep-prompt', { prompt: 'x' })).status, 403);
    await expectOk(w.api('admin@example.com', 'PUT', 'admin/prep-prompt', { prompt: 'Write it in five lines.' }));
    await generatePrepDoc(me, 'P:5', { tabs: [`${OWN}/t.0`] }, fakeFetch);
    assert.ok(sent[sent.length - 1].body.includes('Write it in five lines.'));
  } finally {
    setDocReader(null);
    setDocPublisher(null);
    setDocTrasher(null);
    delete process.env.GEMINI_API_KEY;
    delete process.env.MISTRAL_API_KEY;
  }
});
