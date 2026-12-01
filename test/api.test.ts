/** The API end to end (router level): access control, pool editing rules, admin, dashboard isolation. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signSession, verifySession } from '../src/server/auth';
import { runSync } from '../src/server/sync';
import { A, B, companyB, expectOk, world } from './helpers';

// ------------------------------------------------------------------ access control
test('not signed in → 401; tampered or expired session → 401', async () => {
  const w = await world();
  assert.equal((await w.api(null, 'GET', 'dashboard')).status, 401);
  const token = signSession('psm1@example.com');
  assert.equal((await w.api(null, 'GET', 'dashboard', undefined, { cookie: token.slice(0, -2) + 'xx' })).status, 401);
  assert.equal(verifySession(signSession('psm1@example.com', Date.now() - 8 * 86400_000)), null);
});

test('state-changing requests without the X-PSM-Request header are refused (CSRF)', async () => {
  const w = await world();
  const r = await w.api('psm1@example.com', 'POST', 'pool', { name: 'X', mobile: '9000012345' }, { noHeader: true });
  assert.equal(r.status, 403);
});

test('an admin removing someone\'s access takes effect immediately, even with a valid cookie', async () => {
  const w = await world();
  await expectOk(w.api('psm2@example.com', 'GET', 'me'));
  await expectOk(w.api('admin@example.com', 'PATCH', 'admin/users/psm2@example.com', { active: false }));
  assert.equal((await w.api('psm2@example.com', 'GET', 'me')).status, 401);
});

test('PSMs cannot use admin endpoints', async () => {
  const w = await world();
  for (const [m, p] of [['GET', 'admin/users'], ['POST', 'admin/sync'], ['GET', 'admin/companies'], ['PUT', 'admin/settings']]) {
    assert.equal((await w.api('psm1@example.com', m, p, {})).status, 403, p);
  }
});

test('there is no demo sign-in: only Google sign-in exists', async () => {
  const w = await world();
  const r = await w.api(null, 'POST', 'auth/demo', { email: 'psm1@example.com' });
  assert.equal(r.status, 404);
  const cfg = await w.api(null, 'GET', 'auth/config');
  assert.deepEqual(Object.keys(cfg.body as any).sort(), ['googleClientId', 'problem']);
});

// ------------------------------------------------------------------ dashboard isolation
test('PSM 1 sees only their own candidates, notifications and history', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const d = await expectOk(w.api('psm1@example.com', 'GET', 'dashboard'));
  assert.deepEqual([...new Set(d.candidates.map((c: any) => c.name))].sort(), ['Rakesh', 'Suresh']);
  assert.ok(!/Rahul|Priya|Kiran|Sai|9876500003/.test(JSON.stringify(d)));
  assert.ok(d.notifications.every((n: any) => n.candidate === 'Rakesh'));
  assert.equal(d.admin, undefined);
  const h = (await w.api('psm1@example.com', 'GET', 'history?mobile=9876500003'));
  assert.equal(h.status, 403);
  const own = await expectOk(w.api('psm1@example.com', 'GET', 'history?mobile=%2B91%2098765%2000001'));
  assert.deepEqual(own.applications.map((a: any) => a.company).sort(), ['Company A', 'Company B']);
});

test('a PSM passing viewAs still sees only their own data; an admin can view as any PSM', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const d = await expectOk(w.api('psm1@example.com', 'GET', 'dashboard?viewAs=psm2@example.com'));
  assert.deepEqual([...new Set(d.candidates.map((c: any) => c.name))].sort(), ['Rakesh', 'Suresh']);
  const a = await expectOk(w.api('admin@example.com', 'GET', 'dashboard?viewAs=psm2@example.com'));
  assert.deepEqual([...new Set(a.candidates.map((c: any) => c.name))].sort(), ['Priya', 'Rahul']);
});

test('live updates: the 15-second check reports new notifications since the page loaded', async () => {
  const w = await world();
  await runSync({ mode: 'quick' });
  const d = await expectOk(w.api('psm1@example.com', 'GET', 'dashboard'));
  w.at(3); w.edit(B, 'Candidates', companyB(2)); w.at(4);
  await runSync({ mode: 'quick' });
  const u = await expectOk(w.api('psm1@example.com', 'GET', `updates?since=${encodeURIComponent(d.generatedAt)}`));
  assert.equal(u.newCount, 1);
  assert.match(u.latest[0], /Rakesh · Company B – Data Analyst · Overall Stage: Internal Screening Selected → TR1 Selected/);
  const u2 = await expectOk(w.api('psm3@example.com', 'GET', `updates?since=${encodeURIComponent(d.generatedAt)}`));
  assert.equal(u2.newCount, 0);
});

test('mark as read: own only; "all" marks only the caller\'s', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const p2 = await w.sql(`select id from psm_tracker.notifications where psm_email = 'psm2@example.com'`);
  const r = await expectOk(w.api('psm1@example.com', 'POST', 'notifications/read', { ids: [p2[0].id] }));
  assert.equal(r.marked, 0);
  await expectOk(w.api('psm1@example.com', 'POST', 'notifications/read', { ids: 'ALL' }));
  const left = await w.sql(`select psm_email from psm_tracker.notifications where read_at = '' order by psm_email`);
  assert.ok(left.length > 0 && left.every((x) => x.psm_email !== 'psm1@example.com'));
});

test('"Refresh" (check now) runs a quick check, at most once every 30 seconds', async () => {
  const w = await world();
  const r1 = await expectOk(w.api('psm1@example.com', 'POST', 'sync/check'));
  assert.equal(r1.status, 'COMPLETED');
  const r2 = await expectOk(w.api('psm2@example.com', 'POST', 'sync/check'));
  assert.equal(r2.status, 'RECENT');
});

// ------------------------------------------------------------------ pool management
test('PSM adds a candidate to their pool → tracked from the next check, with an audit entry', async () => {
  const w = await world();
  await runSync({ mode: 'quick' });
  w.src.edit(A, 'Tracker', [['Name', 'Mobile Number', 'Screening', 'TR1', 'TR2'], ['New Person', '9000077777', 'Selected', '', '']]);
  const add = await expectOk(w.api('psm1@example.com', 'POST', 'pool', { name: 'New Person', mobile: '+91 90000 77777', email: 'np@example.com' }));
  assert.deepEqual([add.candidate.code, add.candidate.mobile, add.candidate.psm_email], ['CAND-0007', '9000077777', 'psm1@example.com']);
  w.at(2);
  await runSync({ mode: 'quick' });
  const n = await w.sql(`select psm_email, stage_name, new_status from psm_tracker.notifications where mobile = '9000077777'`);
  assert.deepEqual(n, [{ psm_email: 'psm1@example.com', stage_name: 'Screening', new_status: 'Selected' }]);
  const audit = await expectOk(w.api('psm1@example.com', 'GET', `pool/${add.candidate.id}/audit`));
  assert.deepEqual(audit.audit.map((x: any) => [x.action, x.by]), [['ADD', 'psm1@example.com']]);
});

test('a candidate owned by another PSM cannot be added (no double ownership)', async () => {
  const w = await world();
  const r = await w.api('psm1@example.com', 'POST', 'pool', { name: 'Rahul again', mobile: '9876500003' });
  assert.equal(r.status, 409);
  assert.match((r.body as any).error, /already in PSM 2's pool\. Ask an admin to transfer/);
});

test('invalid input is refused with a clear message', async () => {
  const w = await world();
  const bad = [[{ mobile: '9000012345' }, /Name is required/], [{ name: 'X', mobile: '12345' }, /not a valid mobile/],
    [{ name: 'X', mobile: '9000012345 / 9000054321' }, /one mobile number only/], [{ name: 'X', mobile: '9000012345', email: 'nope' }, /Email address is not valid/]] as const;
  for (const [body, msg] of bad) {
    const r = await w.api('psm1@example.com', 'POST', 'pool', body);
    assert.equal(r.status, 400);
    assert.match((r.body as any).error, msg);
  }
});

test('PSM can edit and remove only their own candidates', async () => {
  const w = await world();
  const list = await expectOk(w.api('psm1@example.com', 'GET', 'pool'));
  assert.deepEqual(list.candidates.map((c: any) => c.name), ['Rakesh', 'Suresh']);
  const suresh = list.candidates.find((c: any) => c.name === 'Suresh');
  await expectOk(w.api('psm1@example.com', 'PATCH', `pool/${suresh.id}`, { name: 'Suresh Kumar', notes: 'Prefers backend roles' }));
  const rahulId = (await w.sql(`select id from psm_tracker.candidates where name = 'Rahul'`))[0].id;
  assert.equal((await w.api('psm1@example.com', 'PATCH', `pool/${rahulId}`, { name: 'Hacked' })).status, 403);
  assert.equal((await w.api('psm1@example.com', 'PATCH', `pool/${rahulId}`, { action: 'remove' })).status, 403);
  await expectOk(w.api('psm1@example.com', 'PATCH', `pool/${suresh.id}`, { action: 'remove' }));
  const after = await w.sql(`select name, active from psm_tracker.candidates where id = $1`, [suresh.id]);
  assert.deepEqual(after, [{ name: 'Suresh Kumar', active: false }]);
});

test('mobile is locked once company activity is tracked; editable before that', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const rakesh = (await w.sql(`select id from psm_tracker.candidates where name = 'Rakesh'`))[0].id;
  const r = await w.api('psm1@example.com', 'PATCH', `pool/${rakesh}`, { mobile: '9000088888' });
  assert.equal(r.status, 409);
  const suresh = (await w.sql(`select id from psm_tracker.candidates where name = 'Suresh'`))[0].id;
  await expectOk(w.api('psm1@example.com', 'PATCH', `pool/${suresh}`, { mobile: '9000088888' }));
  const taken = await w.api('psm1@example.com', 'PATCH', `pool/${suresh}`, { mobile: '9876500003' });
  assert.equal(taken.status, 409);
});

test('removed from the pool → tracking stops; added back → restored with the same code', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const rakesh = (await w.sql(`select id from psm_tracker.candidates where name = 'Rakesh'`))[0].id;
  await expectOk(w.api('psm1@example.com', 'PATCH', `pool/${rakesh}`, { action: 'remove' }));
  w.at(10); w.edit(B, 'Candidates', companyB(2)); w.at(11);
  await runSync({ mode: 'quick' });
  assert.equal((await w.sql(`select * from psm_tracker.notifications where new_status = 'TR1 Selected'`)).length, 0);
  const back = await expectOk(w.api('psm1@example.com', 'POST', 'pool', { name: 'Rakesh', mobile: '9876500001' }));
  assert.equal(back.candidate.code, 'CAND-0001');
});

test('admin transfers a candidate → new owner gets updates and the full earlier history', async () => {
  const w = await world();
  await runSync({ mode: 'full' });
  const rakesh = (await w.sql(`select id from psm_tracker.candidates where name = 'Rakesh'`))[0].id;
  assert.equal((await w.api('psm1@example.com', 'PATCH', `pool/${rakesh}`, { action: 'transfer', psmEmail: 'psm3@example.com' })).status, 403);
  await expectOk(w.api('admin@example.com', 'PATCH', `pool/${rakesh}`, { action: 'transfer', psmEmail: 'psm3@example.com' }));
  const h = await expectOk(w.api('psm3@example.com', 'GET', 'history?mobile=9876500001'));
  assert.equal(h.applications.length, 2);
  assert.equal((await w.api('psm1@example.com', 'GET', 'history?mobile=9876500001')).status, 403);
  w.at(10); w.edit(B, 'Candidates', companyB(2)); w.at(11);
  await runSync({ mode: 'quick' });
  const n = await w.sql(`select psm_email from psm_tracker.notifications where new_status = 'TR1 Selected'`);
  assert.deepEqual(n, [{ psm_email: 'psm3@example.com' }]);
});

test('an unassigned candidate can be claimed by a PSM', async () => {
  const w = await world();
  await w.sql(`insert into psm_tracker.candidates (code, name, mobile, psm_email, active) values ('CAND-0050', 'Floating', '9000055555', null, true)`);
  const r = await expectOk(w.api('psm2@example.com', 'POST', 'pool', { name: 'Floating', mobile: '9000055555' }));
  assert.deepEqual([r.candidate.code, r.candidate.psm_email], ['CAND-0050', 'psm2@example.com']);
});

// ------------------------------------------------------------------ admin
test('admin user management: add, cannot remove the last admin or themselves', async () => {
  const w = await world();
  await expectOk(w.api('admin@example.com', 'POST', 'admin/users', { email: 'New.PSM@Example.com', name: 'New PSM', role: 'PSM' }));
  const users = await expectOk(w.api('admin@example.com', 'GET', 'admin/users'));
  assert.ok(users.users.some((u: any) => u.email === 'new.psm@example.com' && u.role === 'PSM'));
  assert.equal((await w.api('admin@example.com', 'PATCH', 'admin/users/admin@example.com', { active: false })).status, 400);
  const off = await expectOk(w.api('admin@example.com', 'PATCH', 'admin/users/psm1@example.com', { active: false }));
  assert.match(off.user.warning, /still owns 2 candidate/);
});

test('admin adds a company by pasting a link → set up automatically on the next check', async () => {
  const w = await world();
  const NEW = 'pasted_sheet_00000000000000000000000000';
  w.src.add(NEW, [{ title: 'Round status', values: [['Candidate Name', 'Mobile', 'Stage'], ['Suresh', '9876500002', 'Online Assessment Cleared']] }]);
  const r = await expectOk(w.api('admin@example.com', 'POST', 'admin/companies', {
    name: 'PasteCo', role: 'QA', link: `https://docs.google.com/spreadsheets/d/${NEW}/edit#gid=0` }));
  assert.equal(r.id, 'CMP-0003');
  await runSync({ mode: 'quick' });
  const list = await expectOk(w.api('admin@example.com', 'GET', 'admin/companies'));
  const c = list.companies.find((x: any) => x.id === 'CMP-0003');
  assert.deepEqual([c.enabled, c.sourceType, c.sheetName], [true, 'OVERALL_STAGE', 'Round status']);
  const n = await w.sql(`select psm_email from psm_tracker.notifications where company_name = 'PasteCo'`);
  assert.deepEqual(n, [{ psm_email: 'psm1@example.com' }]);
});

test('admin imports the mentor-wise assignment sheet: new mobiles added, owned ones never moved', async () => {
  const w = await world();
  const AS = 'assign_sheet_00000000000000000000000000';
  w.src.add(AS, [{ title: 'Sheet1', values: [['UID', 'Name', 'Email Address', 'StudentNumber', 'MENTOR'],
    ['u1', 'Fresh One', 'f1@example.com', '9000066661', 'PSM 2'], ['u2', 'Rakesh', 'r@example.com', '9876500001', 'PSM 3'],
    ['u3', 'Unknown Mentor Kid', '', '9000066663', 'Zed'], ['u4', 'No Mentor', '', '9000066664', '']] }]);
  await expectOk(w.api('admin@example.com', 'PUT', 'admin/settings', { assignmentSheet: `https://docs.google.com/spreadsheets/d/${AS}/edit` }));
  const r = await expectOk(w.api('admin@example.com', 'POST', 'admin/import/assignments', {}));
  assert.deepEqual([r.added, r.noMentor, r.unknownMentors], [2, 1, ['Zed']]);
  assert.match(r.conflicts[0], /9876500001 \(Rakesh\): Student_Master says PSM 1, assignment sheet says PSM 3/);
  const rows = await w.sql(`select name, psm_email, external_id from psm_tracker.candidates where mobile in ('9000066661', '9000066663', '9876500001') order by name`);
  assert.deepEqual(rows, [{ name: 'Fresh One', psm_email: 'psm2@example.com', external_id: 'u1' },
    { name: 'Rakesh', psm_email: 'psm1@example.com', external_id: null },
    { name: 'Unknown Mentor Kid', psm_email: null, external_id: 'u3' }]);
});

test('admin preview shows the mapping and how many pool candidates are in the sheet', async () => {
  const w = await world();
  const p = await expectOk(w.api('admin@example.com', 'GET', 'admin/companies/CMP-0001/preview'));
  assert.deepEqual([p.preview.headerRow, p.preview.mode, p.preview.candidates, p.preview.inPool], [2, 'MULTI', 4, 3]);
  assert.deepEqual(p.preview.stages.map((s: any) => s.stage), ['Screening', 'TR1', 'TR2']);
});
