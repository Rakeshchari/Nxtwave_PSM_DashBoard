/** Drill-downs tab: nothing the AI says is shown unless it is word for word in the notes; counts come from the portal. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyseDrilldowns, isExcerpt, parseTitle, remarksOf } from '../src/server/drillview';
import { setDocReader } from '../src/server/drilldowns';
import { expectOk, world } from './helpers';

const DOC = 'doc_simplismart_000000000000000000000000';

test('titles, remarks and excerpt checks', () => {
  assert.deepEqual(parseTitle('Yamanoorappa - TR2'), { candidate: 'Yamanoorappa', round: 'TR2' });
  assert.deepEqual(parseTitle('MOHD ADNAN KHAN - TR 1'), { candidate: 'MOHD ADNAN KHAN', round: 'TR1' });
  assert.deepEqual(parseTitle('Asha_TR1'), { candidate: 'Asha', round: 'TR1' });
  assert.deepEqual(parseTitle('Notes - random heading text'), { candidate: 'Notes - random heading text', round: '' });
  assert.equal(remarksOf('Topic\n- Q1\n\nRemarks -\n\nGood flow\nNo AI'), 'Good flow\nNo AI');
  assert.equal(remarksOf('no remarks heading here'), '');
  assert.equal(isExcerpt('- Design a URL shortener, please.', 'design a URL shortener'), true);
  assert.equal(isExcerpt('- Design a URL shortener', 'Design a rate limiter'), false);
});

test('two JDs at the same company get two separate drill-down buckets, never merged', async () => {
  const w = await world();
  const DOC2 = 'doc_apmoller_jd2_0000000000000000000000000';
  await w.sql(`insert into psm_tracker.prep_rows (row_key, sheet_row, present, company_name, candidate_name, assigned_emails, fields_json) values
    ('P:10', 10, true, 'AP Moller', 'A', ',', $1), ('P:11', 11, true, 'AP Moller (JD2)', 'B', ',', $2)`,
    [JSON.stringify({ jobId: 'JD1', ddLink: `https://docs.google.com/document/d/${DOC}/edit?tab=t.0` }),
      JSON.stringify({ jobId: 'JD2', ddLink: `https://docs.google.com/document/d/${DOC2}/edit?tab=t.0` })]);
  setDocReader(async (id) => ({ title: id === DOC ? 'AP Moller - Drilldowns' : 'AP Moller (JD2) - Drilldowns', tabs: [{ id: 't.0', title: 'X - TR1', text: 'note ' + id }] }));
  try {
    const list = await expectOk(w.api('psm1@example.com', 'GET', 'drilldowns'));
    const apMoller = list.companies.filter((c: any) => /ap moller/i.test(c.name));
    assert.equal(apMoller.length, 2, 'the two JDs are not combined into one entry');
    assert.deepEqual(apMoller.map((c: any) => c.docs).sort(), [1, 1], 'each JD keeps only its own document');
    assert.deepEqual(apMoller.map((c: any) => c.name).sort(), ['AP Moller', 'AP Moller (JD2)']);
    const v1 = await expectOk(w.api('psm1@example.com', 'GET', `drilldowns/${apMoller.find((c: any) => c.name === 'AP Moller').key}`));
    assert.equal(v1.docs.length, 1); assert.equal(v1.docs[0].docId, DOC);
    const v2 = await expectOk(w.api('psm1@example.com', 'GET', `drilldowns/${apMoller.find((c: any) => c.name === 'AP Moller (JD2)').key}`));
    assert.equal(v2.docs.length, 1); assert.equal(v2.docs[0].docId, DOC2);
  } finally { setDocReader(null); }
});

test('analysis: invented questions are dropped, repeats are counted by the portal, sheets and docs are not written', async () => {
  const w = await world();
  await w.sql(`insert into psm_tracker.prep_rows (row_key, sheet_row, present, company_name, candidate_name, assigned_emails, fields_json) values ('P:5', 5, true, 'Simplismart', 'x', ',', $1)`,
    [JSON.stringify({ ddLink: `https://docs.google.com/document/d/${DOC}/edit?tab=t.0` })]);
  const notes: Record<string, string> = {
    't.0': 'Basics\n- Tell me about yourself\n- What is a closure?\nRemarks -\nWent well',
    't.1': 'Intro\n- Tell me about yourself (introduction)\nDesign\n- Design a URL shortener',
  };
  setDocReader(async () => ({ title: 'Simplismart - Drilldowns', tabs: [{ id: 't.0', title: 'Asha - TR2', text: notes['t.0'] }, { id: 't.1', title: 'Ravi - TR2', text: notes['t.1'] }] }));
  let calls = 0;
  const fake = (async (_u: any, init: any) => {
    calls++;
    const body = JSON.parse(init.body);
    const input: string = body.messages[1].content;
    const system: string = body.messages[0].content;
    let answer: any;
    if (system.includes('ONE interview note')) {
      answer = input.includes('closure')
        ? { questions: [{ topic: 'Basics', text: 'Tell me about yourself' }, { topic: 'Basics', text: 'What is a closure?' }, { topic: 'Basics', text: 'Explain the event loop in depth' }] }
        : { questions: [{ topic: 'Intro', text: 'Tell me about yourself (introduction)' }, { topic: 'Design', text: 'Design a URL shortener' }] };
    } else {
      answer = { groups: [{ label: 'Introduction', ids: [1, 3] }], categories: { 1: 'Behavioural / HR', 2: 'Programming language / framework', 3: 'Behavioural / HR', 4: 'High-level design' } };
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '```json\n' + JSON.stringify(answer) + '\n```' } }] }), { status: 200 });
  }) as typeof fetch;
  process.env.MISTRAL_API_KEY = 'm-key';
  try {
    const list = await expectOk(w.api('psm1@example.com', 'GET', 'drilldowns'));
    assert.deepEqual(list.companies.map((c: any) => [c.key, c.name]), [['simplismart', 'Simplismart']]);
    const view = await expectOk(w.api('psm2@example.com', 'GET', 'drilldowns/simplismart'));
    assert.deepEqual(view.rounds, ['TR2']);
    assert.equal(view.tabs[0].remarks, 'Went well');
    assert.ok(view.tabs[0].link.includes('?tab=t.0'));

    const a = await analyseDrilldowns('simplismart', { tabs: view.tabs.map((t: any) => t.key) }, fake);
    assert.equal(a.total, 4, 'the invented event-loop question is gone');
    assert.equal(a.dropped, 1);
    assert.equal(a.repeated.length, 1);
    assert.equal(a.repeated[0].count, 2);
    assert.equal(a.repeated[0].text, 'Tell me about yourself (introduction)');
    assert.equal(a.byCategory.reduce((n, c) => n + c.items.length, 0), 3);
    assert.equal(a.pattern.find((p) => p.category === 'Behavioural / HR')!.candidates, 2);
    const before = calls;
    assert.deepEqual((await analyseDrilldowns('simplismart', { tabs: view.tabs.map((t: any) => t.key) }, fake)).total, 4);
    assert.equal(calls, before, 'the same selection is answered from the saved analysis');
    assert.equal((await w.api('psm1@example.com', 'POST', 'drilldowns/simplismart/analyse', { tabs: [] })).status, 400);
    assert.equal((await w.api('psm1@example.com', 'GET', 'drilldowns/nothere')).status, 404);
    assert.equal(w.src.writes.length, 0);
  } finally {
    setDocReader(null);
    delete process.env.MISTRAL_API_KEY;
  }
});
