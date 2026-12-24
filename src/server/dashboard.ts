/**
 * Dashboard data for one caller. Rows are pre-filtered in SQL to the caller's scope, then shaped by the
 * tested core functions (which filter again). Other PSMs' data never leaves the server.
 */
import {
  buildCandidateHistory, buildDashboardData, dashboardScope, formatTimestamp, normalizeMobile, type Caller, type Row,
} from '@/core';
import { isNoMobile } from '@/core';
import { q } from './db';
import { badRequest } from './errors';
import { ACTIVITY, COMPANY, RULE, SNAPSHOT, SYNC_RUN, fromDb, notificationFromDb, studentFromDb } from './mappers';
import { hireKey, hiredList, hiredMap } from './hired';
import { S, getSetting } from './settings';

async function rules() {
  const r = await q(`select * from psm_tracker.stage_rules order by ord`);
  return r.rows.map((x) => fromDb(RULE, x));
}

async function users() {
  const r = await q(`select * from psm_tracker.users`);
  return r.rows.map((u) => ({ Email: u.email, Name: u.name, Role: u.role, Active: u.active ? 'TRUE' : 'FALSE' }));
}

async function students(scope: string | null) {
  const r = await q(
    `select c.id, c.code, c.name, c.mobile, c.email, c.psm_email, c.active, u.name as psm_name from psm_tracker.candidates c left join psm_tracker.users u on u.email = c.psm_email
      where c.active = true ${scope === null ? '' : 'and c.psm_email = $1'} order by c.id`, scope === null ? [] : [scope]);
  return r.rows.map((c, i) => ({ ...studentFromDb(c), _row: i + 2 }));
}

/** Every company column the dashboard uses. The long setup notes are left in the database (only failures are shown). */
const COMPANIES = `select ${COMPANY.map(([, col]) => col).filter((col) => col !== 'notes' && col !== 'auto_setup').join(', ')},
  case when auto_setup like 'FAILED%' then auto_setup else '' end as auto_setup from psm_tracker.companies order by id`;

export async function getDashboard(caller: Caller, viewAs?: string | null) {
  const scope = dashboardScope(caller, caller.role === 'ADMIN' ? viewAs : null);
  const isAdmin = caller.role === 'ADMIN';
  const { taskSummary } = await import('./tasks');
  const { prepSummary } = await import('./prep');
  // all at once: one after another, every query adds its own trip to the database
  const [stu, snaps, notes, unreadAll, companyRows, syncRows, userRows, ruleRows, tasks, prep, lastSyncAt, hired] = await Promise.all([
    students(scope),
    scope === null
      ? q(`select * from psm_tracker.snapshots`)
      : q(`select s.* from psm_tracker.snapshots s join psm_tracker.candidates c on c.mobile = s.mobile
            where c.active = true and c.psm_email = $1`, [scope]),
    scope === null
      ? q(`select * from psm_tracker.notifications order by created_at desc, id desc limit 500`)
      : q(`select * from psm_tracker.notifications where psm_email = $1 order by created_at desc, id desc limit 500`, [scope]),
    scope === null
      ? q(`select count(*)::int as n from psm_tracker.notifications where read_at = ''`)
      : q(`select count(*)::int as n from psm_tracker.notifications where psm_email = $1 and read_at = ''`, [scope]),
    q(COMPANIES),
    isAdmin ? q(`select * from psm_tracker.sync_runs order by id desc limit 500`) : null,
    users(),
    rules(),
    taskSummary(scope),
    prepSummary(scope),
    getSetting(S.LAST_POLL_AT),
    hiredList({ scope, followed: true }),
  ]);
  const companies = companyRows.rows.map((c) => fromDb(COMPANY, c));
  const sync = syncRows ? syncRows.rows.reverse().map((s) => fromDb(SYNC_RUN, s)) : [];
  const t = {
    students: stu,
    snapshot: snaps.rows.map((s) => fromDb(SNAPSHOT, s)),
    notifications: notes.rows.map((n, i) => ({ ...notificationFromDb(n), _row: 100000 - i })),
    unmapped: [], sync, companies, users: userRows, rules: ruleRows,
  };
  const data = buildDashboardData(t, caller, { viewAs: scope });
  data.unreadCount = unreadAll.rows[0].n;
  // Phase 2: shortlisting-task notifications open the task (event id TASK:<task key>:<email>).
  const taskOf = new Map(notes.rows.filter((n) => n.type === 'TASK_ASSIGNED').map((n) => [n.id, String(n.event_id).replace(/^TASK:/, '').replace(/:[^:]*$/, '').replace(/@\d*$/, '')]));
  for (const n of data.notifications) if (taskOf.has(n.id)) n.taskKey = taskOf.get(n.id);
  // Phase 3: interview-prep notifications open the prep row (event id PREP:<row key>@<born>:<email>,
  // or PREP_RESCHED:<row key>@<new interview ms>:<email> for a changed interview date).
  const prepOf = new Map(notes.rows.filter((n) => n.type === 'PREP_ASSIGNED' || n.type === 'PREP_RESCHEDULED')
    .map((n) => [n.id, String(n.event_id).replace(/^PREP(_RESCHED)?:/, '').replace(/:[^:]*$/, '').replace(/@[^:]*$/, '')]));
  for (const n of data.notifications) if (prepOf.has(n.id)) n.prepKey = prepOf.get(n.id);
  data.tasks = tasks;
  // who is hired where (company sheets' Final Status): marked on the candidate rows so the page can filter on it
  const hiredAt = new Set(hired.map((h) => hireKey(h.mobile, h.company)));
  for (const r of data.candidates ?? []) r.hired = hiredAt.has(hireKey(String(r.mobile), String(r.company ?? '')));
  data.hires = hired.map((h) => ({ mobile: h.mobile, name: h.name, psm: h.psmName, company: h.company, role: h.role, tab: h.tab, foundAt: h.foundAt, month: h.month, mine: h.mine }));
  data.hiredCount = new Set(hired.map((h) => h.mobile)).size;
  data.prep = prep;
  data.lastSyncAt = lastSyncAt;
  if (isAdmin) {
    const [un, taskIssues, imported] = await Promise.all([
      q(`select count(*)::int as n from psm_tracker.candidates where active = true and psm_email is null`),
      q(`select company_name, job_id, assigned_psm from psm_tracker.tasks where present = true and not ignored and psm_email is null and assigned_psm <> '' order by company_name`),
      q(`select id from psm_tracker.companies where created_by = 'main-sheet-import'`),
    ]);
    data.admin.unassigned = un.rows[0].n;
    // Unassigned candidates are summed up in that one line, not listed one by one.
    if (Array.isArray(data.admin.dataIssues)) data.admin.dataIssues = data.admin.dataIssues.filter((m: string) => !/: no Assigned_PSM$/.test(m));
    // Companies that could not be set up (e.g. sheet not shared) — never synced, so not in syncHealth.
    data.admin.taskIssues = taskIssues.rows.map((r) => ({ company: r.company_name || r.job_id, psm: r.assigned_psm }));
    // Companies once imported from the internal sheet are paused (only Company Sheet Links are watched): not "attention".
    const legacy = new Set(imported.rows.map((r) => r.id));
    if (Array.isArray(data.admin.syncHealth)) data.admin.syncHealth = data.admin.syncHealth.filter((h: any) => !legacy.has(h.companyId));
    data.admin.setupFailures = companies
      .filter((c) => !legacy.has(c.Company_ID) && /^FAILED/i.test(String(c.Auto_Setup ?? '')))
      .map((c) => ({ companyId: c.Company_ID, company: c.Company_Name, reason: String(c.Auto_Setup).replace(/^FAILED:\s*/i, '') }));
  }
  return data;
}

/** The page's 15-second "anything new?" call. */
export async function getUpdates(caller: Caller, since: string, viewAs?: string | null) {
  const scope = dashboardScope(caller, caller.role === 'ADMIN' ? viewAs : null);
  const where = scope === null ? '' : 'and psm_email = $2';
  const params = scope === null ? [since || ''] : [since || '', scope];
  const fresh = await q(`select message from psm_tracker.notifications where created_at > $1 ${where} order by created_at`, params);
  const unread = scope === null
    ? await q(`select count(*)::int as n from psm_tracker.notifications where read_at = ''`)
    : await q(`select count(*)::int as n from psm_tracker.notifications where read_at = '' and psm_email = $1`, [scope]);
  return {
    newCount: fresh.rows.length, latest: fresh.rows.slice(-5).map((r) => r.message), unreadCount: unread.rows[0].n,
    lastSyncAt: await getSetting(S.LAST_POLL_AT), serverTime: formatTimestamp(),
  };
}

export async function getHistory(caller: Caller, mobileInput: string) {
  const mobile = isNoMobile(mobileInput) ? mobileInput : normalizeMobile(mobileInput).value;
  if (!mobile) throw badRequest('Invalid mobile number.');
  const stu = await q(
    `select c.*, u.name as psm_name from psm_tracker.candidates c left join psm_tracker.users u on u.email = c.psm_email
      where c.mobile = $1 and c.active = true`, [mobile]);
  const snaps = await q(`select * from psm_tracker.snapshots where mobile = $1`, [mobile]);
  const acts = await q(`select * from psm_tracker.activity_log where mobile = $1`, [mobile]);
  const t: Row = {
    students: stu.rows.map(studentFromDb), snapshot: snaps.rows.map((s) => fromDb(SNAPSHOT, s)),
    activity: acts.rows.map((a) => fromDb(ACTIVITY, a)), rules: await rules(),
  };
  const history = buildCandidateHistory(t, caller, mobile); // throws "Access denied" if not the caller's candidate
  const { candidateApplications } = await import('./applications');
  const hired = (await hiredMap({ mobile })).get(mobile) ?? [];
  const where = new Set(hired.map((h) => h.company.trim().toLowerCase()));
  return {
    ...history, applied: await candidateApplications(mobile), hired,
    applications: (history.applications ?? []).map((a: any) => ({ ...a, hired: where.has(String(a.company ?? '').trim().toLowerCase()) })),
  };
}

/** ids: notification IDs, or 'ALL' (the caller's own). A PSM can never mark another PSM's notification. */
export async function markRead(caller: Caller, ids: string[] | 'ALL') {
  const now = formatTimestamp();
  if (ids === 'ALL') {
    const r = await q(`update psm_tracker.notifications set read_at = $2 where psm_email = $1 and read_at = '' returning id`, [caller.email, now]);
    return r.rows.length;
  }
  if (!Array.isArray(ids) || ids.length > 500) throw badRequest('Invalid notification list.');
  let n = 0;
  for (const id of ids) {
    const r = caller.role === 'ADMIN'
      ? await q(`update psm_tracker.notifications set read_at = $2 where id = $1 and read_at = '' returning id`, [String(id), now])
      : await q(`update psm_tracker.notifications set read_at = $3 where id = $1 and psm_email = $2 and read_at = '' returning id`, [String(id), caller.email, now]);
    n += r.rows.length;
  }
  return n;
}
