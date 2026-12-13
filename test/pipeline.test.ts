/** "My companies": which companies are mine, and the numbers read from a company sheet (never written). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companyPipeline, readCompanyTab, summarise, verdictOf } from '../src/server/pipeline';
import { expectOk, world } from './helpers';

test('verdictOf reads the words people type in a round column', () => {
  assert.equal(verdictOf('Selected'), 'selected');
  assert.equal(verdictOf('Rejected'), 'rejected');
  assert.equal(verdictOf('Not Selected'), 'rejected');
  assert.equal(verdictOf('No Show'), 'noshow');
  assert.equal(verdictOf('Completed & Waiting for Results'), 'pending');
  assert.equal(verdictOf(''), '');
  assert.equal(verdictOf('Screening Reject'), 'rejected');
  assert.equal(verdictOf('Assessment cleared'), 'selected');
  assert.equal(verdictOf('Did not complete'), 'noshow');
  assert.equal(verdictOf('Requirement Closed'), 'pending');
});

const HEAD = ['', 'Full Name', 'Mobile Number', 'Bachelors College Name', 'TR Round 1', 'TR Round 2', 'HR Round', 'Final Status', 'TR1 Recording Link'];
const ROWS = [HEAD,
  ['', 'A', '9000000001', 'IIT', 'Selected', 'Selected', 'Selected', 'Hired', 'http://x'],
  ['', 'B', '9000000002', 'NIT', 'Selected', '', '', '', ''],
  ['', 'C', '9000000003', 'NIT', 'Rejected', '', '', '', ''],
  ['', 'D', '9000000004', 'NIT', 'Selected', 'Rejected', '', '', '']];

test('company tab: rounds, labels, hires and rejects; links are not rounds', () => {
  const r = readCompanyTab('Batch 1', ROWS)!;
  assert.equal(r.people.length, 4);
  assert.ok(!r.rounds.some((x) => /recording/i.test(x)));
  const s = summarise([{ title: 'Batch 1', values: ROWS }], new Map([['9000000001', 'edge'], ['9000000002', 'academy']]));
  const by = (n: string) => s.rounds.find((x) => x.name === n)!;
  assert.deepEqual([by('TR Round 1').selected, by('TR Round 1').rejected], [3, 1]);
  assert.equal(by('TR Round 2').selected, 1, 'only the round columns count, never a label column');
  assert.equal(by('TR Round 2').rejected, 1);
  assert.equal(s.hired.length, 1);
  assert.deepEqual([s.batches[0].name, s.batches[0].candidates, s.batches[0].hired.length, s.batches[0].rejected.length], ['Batch 1', 4, 1, 2], 'each batch has its own numbers');
  assert.deepEqual(s.rejected.map((x) => [x.name, x.round]), [['C', 'TR Round 1'], ['D', 'TR Round 2']]);
  assert.deepEqual([s.inProcess.edge, s.inProcess.academy, s.inProcess.unknown], [1, 1, 2]);
});

test('companyPipeline reads the sheets, caches, and never writes; my ISE comes from pc_names', async () => {
  const w = await world();
  const SHEET = 'companysheet_pipeline_000000000000000000';
  await w.sql(`insert into psm_tracker.crp_companies (key, row_no, company, role, job_id, ise, stage, links) values ('k1', 5, 'Acme', 'SDE', 'J1', 'Akanksha', 'Interview in progress', $1)`,
    [JSON.stringify({ company: `https://docs.google.com/spreadsheets/d/${SHEET}/edit` })]);
  await w.sql(`update psm_tracker.users set pc_names = 'Akanksha' where email = 'psm1@example.com'`);
  w.src.add(SHEET, [{ title: 'Batch 1', values: ROWS }]);
  const mine = await expectOk(w.api('psm1@example.com', 'GET', 'mycompanies'));
  assert.deepEqual(mine.mine, ['Akanksha']);
  const a = await expectOk(w.api('psm1@example.com', 'GET', 'crp/k1/pipeline'));
  assert.equal(a.sheet.candidates, 4);
  assert.equal(a.sheet.hired.length, 1);
  const b = await companyPipeline('k1', { src: w.src });
  assert.equal(b.checkedAt, a.checkedAt, 'served from the cache');
  assert.equal(w.src.writes.length, 0);
});
