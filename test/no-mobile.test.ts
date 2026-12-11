/** Assignment import: rows without a mobile or a mentor are added, and the number can be filled in later. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importAssignments } from '../src/server/pool';
import { expectOk, world } from './helpers';

const ADMIN = { email: 'admin@example.com', name: 'Admin', role: 'ADMIN' as const };
const HEAD = ['UID', 'Name', 'Mobile Number', 'Email', 'Mentor', 'Resume'];
const sheet = (krishMobile = '') => [HEAD,
  ['u1', 'Krish', krishMobile, 'krish@x.com', 'PSM 1', 'https://r.example.com/krish'],
  ['u2', 'Vishnu', '', '', '', ''],
  ['u3', 'Nobody Yet', '9876511111', '', '', ''],
  ['', '#N/A', '', '', '', '']];

test('rows without a mobile or a mentor are imported once, unassigned ones go to the admin', async () => {
  const w = await world();
  const r = await importAssignments(ADMIN, sheet());
  assert.deepEqual([r.added, r.unassigned, r.noMentor, r.noMobile.length, r.invalid.length], [3, 2, 2, 2, 1]);
  const again = await importAssignments(ADMIN, sheet());
  assert.deepEqual([again.added, again.alreadyPresent], [0, 3]);

  const un = (await expectOk(w.api(ADMIN.email, 'GET', 'pool?scope=unassigned'))).candidates;
  assert.deepEqual(un.map((c: any) => c.name).sort(), ['Nobody Yet', 'Vishnu']);
  const mine = (await expectOk(w.api('psm1@example.com', 'GET', 'pool'))).candidates.find((c: any) => c.name === 'Krish');
  assert.match(mine.mobile, /^nomobile-/);
  assert.equal((await expectOk(w.api('psm1@example.com', 'GET', `pool/${mine.id}`))).candidate.resume.url, 'https://r.example.com/krish');
  await expectOk(w.api('psm1@example.com', 'GET', `history?mobile=${mine.mobile}`));
  const dash = await expectOk(w.api(ADMIN.email, 'GET', 'dashboard'));
  assert.deepEqual(dash.admin.dataIssues, []);
});

test('the number filled in later (sheet or portal) updates the same candidate', async () => {
  const w = await world();
  await importAssignments(ADMIN, sheet());
  const r = await importAssignments(ADMIN, sheet('9876522222'));
  assert.deepEqual([r.added, r.mobilesAdded], [0, 1]);
  assert.equal((await w.sql(`select mobile from psm_tracker.candidates where name = 'Krish'`))[0].mobile, '9876522222');

  const v = (await w.sql(`select id from psm_tracker.candidates where name = 'Vishnu'`))[0];
  await expectOk(w.api(ADMIN.email, 'PATCH', `pool/${v.id}`, { name: 'Vishnu', mobile: '' })); // other edits work while it is blank
  await expectOk(w.api(ADMIN.email, 'PATCH', `pool/${v.id}`, { mobile: '9876533333' }));
  assert.equal((await importAssignments(ADMIN, sheet('9876522222'))).added, 0); // sheet still blank: no duplicate
});
