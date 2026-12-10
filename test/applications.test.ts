/** Applications from the internal sheets (read-only), "not shortlisted" after a company publishes its list, resume replace. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markNotShortlisted, parseApplied, recordListSize, syncApplications } from '../src/server/applications';
import { formatTimestamp } from '../src/core';
import { runSync } from '../src/server/sync';
import { expectOk, world } from './helpers';

const INTERNAL = 'internal_sheet_00000000000000000000000000';
const HEAD = ['Applied Datetime', 'User Id', 'Job Id', 'Name', 'Phone Number', 'Resume Link'];
const FORM = ['Timestamp', 'Your Name', 'Mobile Number\n\n(10 digits)', 'Alternate Mobile Number', 'Are you interested in this company opportunity?'];
const row = (mobile: string) => ['2026-12-01 10:00', 'u-' + mobile, 'JOB-A1', 'x', mobile, ''];

test('parseApplied: reads the platform tab and the launchpad form, skipping "not interested"', () => {
  assert.equal(parseApplied([HEAD, row('9876500001')])[0].mobiles[0], '9876500001');
  const f = parseApplied([FORM, ['t', 'A', '9876500003', '', 'Yes'], ['t', 'B', '9876500004', '', 'No']]);
  assert.deepEqual(f.map((a) => a.mobiles[0]), ['9876500003']);
});

async function setup() {
  const w = await world();
  await w.sql(`insert into psm_tracker.crp_companies (key, row_no, company, role, job_id, month, links) values ('job-a1', 2, 'Company A', 'SDE', 'JOB-A1', 'Dec', $1)`,
    [JSON.stringify({ internal: `https://docs.google.com/spreadsheets/d/${INTERNAL}/edit` })]);
  return w;
}

test('first read is history (one summary per PSM); later applications notify the owning PSM once', async () => {
  const w = await setup();
  w.src.add(INTERNAL, [{ title: 'Applied Users', values: [HEAD, row('9876500001'), row('9000000009')] }]);
  const a = await syncApplications(w.src);
  assert.equal(a.added, 1); // the outsider is ignored
  assert.deepEqual((await w.sql(`select psm_email, type from psm_tracker.notifications`)).map((n) => `${n.psm_email} ${n.type}`), ['psm1@example.com APPLIED_SUMMARY']);

  w.src.edit(INTERNAL, 'Applied Users', [HEAD, row('9876500001'), row('9876500003')]);
  assert.equal((await syncApplications(w.src, { force: true })).notified, 1);
  assert.equal((await syncApplications(w.src, { force: true })).notified, 0);
  const n = await w.sql(`select psm_email from psm_tracker.notifications where type = 'APPLIED'`);
  assert.deepEqual(n.map((x) => x.psm_email), ['psm2@example.com']);
  assert.equal(w.src.writes.length, 0);

  const page = await expectOk(w.api('psm1@example.com', 'GET', 'applications'));
  assert.equal(page.total, 1);
  assert.equal(page.candidates.length, 2); // only their own pool
  assert.deepEqual(page.candidates[0].applications.map((x: any) => x.company), ['Company A']);
});

test('applicants missing from the company list are "not shortlisted" only after it has been stable for a day', async () => {
  const w = await setup();
  w.src.add(INTERNAL, [{ title: 'Applied Users', values: [HEAD, row('9876500001'), row('9876500002')] }]);
  await syncApplications(w.src);
  await runSync({ mode: 'full', src: w.src }); // Company A's sheet lists Rakesh (…001), not Suresh (…002)
  await recordListSize('CMP-0001', 4, formatTimestamp());
  assert.equal(await markNotShortlisted(), 0);
  w.at(25 * 60);
  assert.equal(await markNotShortlisted(), 1);
  assert.equal(await markNotShortlisted(), 0);
  const n = await w.sql(`select candidate_name, psm_email from psm_tracker.notifications where type = 'NOT_SHORTLISTED'`);
  assert.deepEqual(n.map((x) => x.candidate_name), ['Suresh']);
});

test('resume: only the owner or an admin can replace it, and the old link is kept', async () => {
  const w = await world();
  const id = (await w.sql(`select id from psm_tracker.candidates where mobile = '9876500001'`))[0].id;
  assert.equal((await w.api('psm2@example.com', 'PATCH', `pool/${id}`, { action: 'resume', url: 'https://drive.google.com/a' })).status, 403);
  assert.equal((await w.api('psm1@example.com', 'PATCH', `pool/${id}`, { action: 'resume', url: 'javascript:alert(1)' })).status, 400);
  await expectOk(w.api('psm1@example.com', 'PATCH', `pool/${id}`, { action: 'resume', url: 'https://drive.google.com/a' }));
  w.at(5);
  await expectOk(w.api('psm1@example.com', 'PATCH', `pool/${id}`, { action: 'resume', url: 'https://drive.google.com/b' }));
  const c = (await expectOk(w.api('psm1@example.com', 'GET', `pool/${id}`))).candidate;
  assert.equal(c.resume.url, 'https://drive.google.com/b');
  assert.equal(c.resume.previousUrl, 'https://drive.google.com/a');
});
