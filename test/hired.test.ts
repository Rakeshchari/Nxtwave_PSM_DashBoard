/** "Hired" comes from the company sheets' Final Status, for the pool only, and is shown on the lists and the profile. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isHired } from '../src/server/hired';
import { expectOk, world } from './helpers';

test('isHired: Final Status Hired / Joined / Placed, nothing else', () => {
  const s = (stage_status: string, current_stage = '', current_status = '') => ({ stage_status, current_stage, current_status });
  assert.equal(isHired(s('{"TR2":"Selected","Final Status":"Hired"}')), true);
  assert.equal(isHired(s('{"Offer Status":"joined on 1 Jan"}')), true);
  assert.equal(isHired(s('{"Final Status":"Rejected"}')), false);
  assert.equal(isHired(s('{"Final Status":"Not hired"}')), false);
  assert.equal(isHired(s('{"TR1":"Hired"}')), false, 'only a final / offer column counts');
  assert.equal(isHired(s('{}', 'Hired')), true, 'a single-stage sheet that says Hired');
});

test('hired shows on the candidate rows, the pool and the profile of the owner only', async () => {
  const w = await world();
  const add = (id: string, mobile: string, company: string, finalStatus: string) => w.sql(
    `insert into psm_tracker.snapshots (application_id, mobile, candidate_name, company_id, company_name, stage_status) values ($1, $2, 'x', $3, $4, $5)`,
    [id, mobile, 'CMP-' + id, company, JSON.stringify({ TR1: 'Selected', 'Final Status': finalStatus })]);
  await add('1', '9876500001', 'Company A', 'Hired');
  await add('2', '9876500001', 'Company B', 'Rejected');
  await add('3', '9876500003', 'Company A', 'Joined');

  const dash = await expectOk(w.api('psm1@example.com', 'GET', 'dashboard'));
  const mine = dash.candidates.filter((r: any) => r.mobile === '9876500001');
  assert.deepEqual(mine.map((r: any) => [r.company, r.hired]).sort(), [['Company A', true], ['Company B', false]]);
  assert.equal(dash.hiredCount, 1);

  const pool = (await expectOk(w.api('psm1@example.com', 'GET', 'pool'))).candidates;
  assert.deepEqual(pool.find((c: any) => c.mobile === '9876500001').hiredAt, ['Company A']);
  assert.deepEqual(pool.find((c: any) => c.mobile === '9876500002').hiredAt, []);

  const h = await expectOk(w.api('psm1@example.com', 'GET', 'history?mobile=9876500001'));
  assert.deepEqual(h.hired.map((x: any) => x.company), ['Company A']);
  assert.deepEqual(h.applications.map((a: any) => [a.company, a.hired]).sort(), [['Company A', true], ['Company B', false]]);
  assert.equal((await w.api('psm2@example.com', 'GET', 'history?mobile=9876500001')).status, 403); // not their candidate
});
