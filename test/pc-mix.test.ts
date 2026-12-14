/** A PSM hears about stage changes on their PC's companies; applicant counts by product. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countApplicants, groupOf } from '../src/server/applicant-mix';
import { matchesPc } from '../src/server/pc';
import { runSync } from '../src/server/sync';
import { A, companyA, expectOk, world } from './helpers';

test('products are grouped by the team rule, and each person is counted once', () => {
  assert.deepEqual(['NXTWAVE_EDGE', 'CCBP_ACADEMY_SMART', '["CCBP_ACADEMY_GENIUS"]', 'CCBP_ACADEMY_EDGE', 'CCBP_ACADEMY_SMART_CAREER_PLUS', 'CCBP_ACADEMY_GENIUS_CAREER_PLUS', 'TR1_CLEARED_EDGE_COLLEGE_AND_ACADEMY', 'ASSESSMENT_CLEARED_EDGE_COLLEGE_AND_COLLEGE', 'NXTWAVE_EXTERNAL_JOB_PORTAL', 'SOMETHING'].map(groupOf),
    ['edge', 'academy', 'academy', 'academy', 'academy', 'academy', 'academy', 'academy', 'edge', 'external']);
  const head = ['User Id', 'Job Id', 'Product', 'Phone Number'];
  const mix = countApplicants([
    { title: 'Applied Users', values: [head, ['u1', 'J1', 'NXTWAVE_EDGE', '9876500001'], ['u2', 'J1', 'CCBP_ACADEMY_SMART', '9876500002'], ['u3', 'J1', 'OTHER', '9876500003'], ['u9', 'J2', 'NXTWAVE_EDGE', '9876500009']] },
    { title: 'Launchpad applied', values: [['Mobile Number', 'Product'], ['9876500001', 'NXTWAVE_EDGE'], ['9876500004', 'CCBP_ACADEMY_GENIUS']] },
  ], 'J1');
  assert.deepEqual([mix.edge, mix.academy, mix.external, mix.total], [1, 2, 1, 4]);
});

test('PC names match however they are spelt', () => {
  assert.ok(matchesPc('Cheeli Vishaal', 'Vishal'));
  assert.ok(matchesPc('Akanksha, Padmavathi', 'akanksha'));
  assert.ok(!matchesPc('Sneha Padi', 'Akanksha'));
});

test('the PSM following the PC is told about stage changes of candidates outside their pool, not about history', async () => {
  const w = await world();
  await w.sql(`insert into psm_tracker.crp_companies (key, row_no, company, job_id, ise) values ('job-a1', 2, 'Company A', 'JOB-A1', 'Akanksha')`);
  await expectOk(w.api('admin@example.com', 'PATCH', 'admin/users/psm3@example.com', { pcNames: 'Akanksha' }));
  const mine = () => w.sql(`select candidate_name, stage_name, new_status from psm_tracker.notifications where type = 'PC_STAGE' and psm_email = 'psm3@example.com' order by candidate_name`);
  await runSync({ mode: 'full', src: w.src });
  assert.deepEqual(await mine(), []);

  const next = companyA(1);
  next[5] = ['Outsider', '9000000009', 'Selected', 'Selected', 'Rejected'];
  next[4] = ['Kiran', '+919876500005', 'Rejected', 'Selected', '']; // psm3's own candidate: reported by pool tracking only
  w.at(10);
  w.src.edit(A, 'Tracker', next);
  await runSync({ mode: 'quick', src: w.src });
  await runSync({ mode: 'full', src: w.src });
  assert.deepEqual((await mine()).map((n) => `${n.candidate_name} ${n.stage_name} ${n.new_status}`).sort(), ['Outsider TR1 Selected', 'Outsider TR2 Rejected']);
  assert.equal(w.src.writes.length, 0);
});
