/**
 * Dashboard data for one caller. Rows are pre-filtered in SQL to the caller's scope, then shaped by the
 * tested core functions (which filter again). Other PSMs' data never leaves the server.
 */
import {
  buildCandidateHistory, buildDashboardData, dashboardScope, formatTimestamp, normalizeMobile, type Caller, type Row,
} from '@/core';
import { q } from './db';
import { badRequest } from './errors';
import { ACTIVITY, COMPANY, RULE, SNAPSHOT, SYNC_RUN, fromDb, notificationFromDb, studentFromDb } from './mappers';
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
    `select c.*, u.name as psm_name from psm_tracker.candidates c left join psm_tracker.users u on u.email = c.psm_email
      where c.active = true ${scope === null ? '' : 'and c.psm_email = $1'} order by c.id`, scope === null ? [] : [scope]);
  return r.rows.map((c, i) => ({ ...studentFromDb(c), _row: i + 2 }));
}

export async function getDashboard(caller: Caller, viewAs?: string | null) {
  const scope = dashboardScope(caller, caller.role === 'ADMIN' ? viewAs : null);
  const stu = await students(scope);
  const snaps = scope === null
    ? await q(`select * from psm_tracker.snapshots`)
    : await q(`select s.* from psm_tracker.snapshots s join psm_tracker.candidates c on c.mobile = s.mobile
                where c.active = true and c.psm_email = $1`, [scope]);
  const notes = scope === null
    ? await q(`select * from psm_tracker.notifications order by created_at desc, id desc limit 500`)
    : await q(`select * from psm_tracker.notifications where psm_email = $1 order by created_at desc, id desc limit 500`, [scope]);
  const unreadAll = scope === null
    ? await q(`select count(*)::int as n from psm_tracker.notifications where read_at = ''`)
    : await q(`select count(*)::int as n from psm_tracker.notifications where psm_email = $1 and read_at = ''`, [scope]);
  const isAdmin = caller.role === 'ADMIN';
  const companies = (await q(`select * from psm_tracker.companies order by id`)).rows.map((c) => fromDb(COMPANY, c));
  const sync = isAdmin
    ? (await q(`select * from psm_tracker.sync_runs order by id desc limit 500`)).rows.reverse().map((s) => fromDb(SYNC_RUN, s))
    : [];
  const t = {
    students: stu,
    snapshot: snaps.rows.map((s) => fromDb(SNAPSHOT, s)),
    notifications: notes.rows.map((n, i) => ({ ...notificationFromDb(n), _row: 100000 - i })),
    unmapped: [], sync, companies, users: await users(), rules: await rules(),
  };
  const data = buildDashboardData(t, caller, { viewAs: scope });
  data.unreadCount = unreadAll.rows[0].n;
  // The complete company list (everyone sees every company; links only for admins). Candidate counts are the caller's own scope.
  const mine = new Map<string, number>();
  for (const a of data.companies as any[]) mine.set(String(a.company).toLowerCase(), (mine.get(String(a.company).toLowerCase()) ?? 0) + a.candidates);
  data.directory = (await q(`select id, name, role, job_id, handling_psm, enabled, created_by, last_checked_at, last_sync_status, notes, company_sheet_link from psm_tracker.companies where name <> '' order by lower(name), id`)).rows.map((c) => ({
    id: c.id, name: c.name, role: c.role || '', jobId: c.job_id || '', handlingPsm: c.handling_psm || '', notes: c.notes || '',
    watched: c.created_by !== 'main-sheet-import' && c.enabled === true, fromMainSheet: c.created_by === 'main-sheet-import',
    lastChecked: c.last_checked_at || '', lastSync: c.last_sync_status || '', hasSheet: !!c.company_sheet_link,
    sheetLink: isAdmin ? c.company_sheet_link || '' : '', candidates: mine.get(String(c.name).toLowerCase()) ?? 0,
  }));
  // Phase 2: shortlisting-task notifications open the task (event id TASK:<task key>:<email>).
  const taskOf = new Map(notes.rows.filter((n) => n.type === 'TASK_ASSIGNED').map((n) => [n.id, String(n.event_id).replace(/^TASK:/, '').replace(/:[^:]*$/, '').replace(/@\d*$/, '')]));
  for (const n of data.notifications) if (taskOf.has(n.id)) n.taskKey = taskOf.get(n.id);
  // Phase 3: interview-prep notifications open the prep row (event id PREP:<row key>@<born>:<email>).
  const prepOf = new Map(notes.rows.filter((n) => n.type === 'PREP_ASSIGNED').map((n) => [n.id, String(n.event_id).replace(/^PREP:/, '').replace(/:[^:]*$/, '').replace(/@\d*$/, '')]));
  for (const n of data.notifications) if (prepOf.has(n.id)) n.prepKey = prepOf.get(n.id);
  const { taskSummary } = await import('./tasks');
  data.tasks = await taskSummary(scope);
  data.prep = await (await import('./prep')).prepSummary(scope);
  data.lastSyncAt = await getSetting(S.LAST_POLL_AT);
  if (isAdmin) {
    const un = await q(`select count(*)::int as n from psm_tracker.candidates where active = true and psm_email is null`);
    data.admin.unassigned = un.rows[0].n;
    // Companies that could not be set up (e.g. sheet not shared) — never synced, so not in syncHealth.
    data.admin.taskIssues = (await q(
      `select company_name, job_id, assigned_psm from psm_tracker.tasks where present = true and not ignored and psm_email is null and assigned_psm <> '' order by company_name`)).rows
      .map((r) => ({ company: r.company_name || r.job_id, psm: r.assigned_psm }));
    // Companies once imported from the internal sheet are paused (only Company Sheet Links are watched): not "attention".
    const legacy = new Set((await q(`select id from psm_tracker.companies where created_by = 'main-sheet-import'`)).rows.map((r) => r.id));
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
  const mobile = normalizeMobile(mobileInput).value;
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
  return buildCandidateHistory(t, caller, mobile); // throws "Access denied" if not the caller's candidate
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
