/**
 * Phase 2 — shortlisting tasks from the "Edge Team PC || PSM Task Coordination" sheet.
 *
 *  1. ISEs add a NEW ROW AT THE BOTTOM of the sheet for every request (a company that comes again gets another
 *     row) and pick a PSM in "Task Done by (PSM)".
 *  2. The portal remembers the last row it has seen (setting task_last_row). Rows below it are new requests and
 *     become tasks keyed N:<row>; rows above it are history and are ignored. Rows are re-read for edits only
 *     while they are tasks.
 *  3. The picked PSM gets ONE notification per task (event id TASK:<key>:<email>, unique in the database).
 *     Re-assigning to another PSM notifies the new PSM. Rows that are already delivered never notify.
 *  4. The PSM fills Input / Output / Shortlisting Logic / Delivered in the portal and clicks "Update the sheet".
 *     The portal finds the row again by Job ID (sorting the sheet is safe) and writes exactly those 4 cells.
 *     If writing is not possible yet (no service account / no Editor access) the submission is kept as
 *     PENDING and retried on every check — nothing is lost.
 */
import crypto from 'node:crypto';
import { cellText, clock, formatTimestamp, parseSheetLink, type Caller } from '@/core';
import { q } from './db';
import { badRequest, conflict, notFound } from './errors';
import { S, getSetting, setSetting } from './settings';
import { accountWriter } from './google-account';
import { SheetAccessError, sheetSource, type CellWrite, type SheetSource, type Tab } from './sheets';
import type { Values } from '@/core';

/** Whatever can read the task sheet fresh and write cells: a connected Google account first, else the source itself. */
interface Writer { readonly accountEmail: string; tabs(id: string): Promise<Tab[]>; values(id: string, tab: string): Promise<Values>; writeCells(id: string, tab: string, cells: CellWrite[]): Promise<void> }
export async function resolveWriter(src: SheetSource = sheetSource()): Promise<Writer | null> {
  const acc = await accountWriter();
  if (acc) return acc;
  return src.canWrite ? src : null;
}
const NO_WRITER = 'Waiting for sheet access: connect a Google account that can edit the task sheet (Admin → Settings & imports). Saved updates are written automatically once it is connected.';

// ------------------------------------------------------------------ sheet layout

export const TASK_FIELDS = {
  listedDate: ['date', 'listed date'],
  jobId: ['job id', 'jobid', 'job-id'],
  product: ['product'],
  company: ['company name', 'company'],
  pc: ['pc'],
  crm: ['crm'],
  tech: ['tech stack', 'techstack', 'skills'],
  hubspot: ['hubspot link', 'hubspot'],
  remarks: ['company remarks/shortlisting remarks', 'company remarks', 'company remarks/ shortlisting remarks'],
  internal: ['internal sheets', 'internal sheet', 'internal sheet link'],
  jd: ['jd', 'job description', 'jd link'],
  assignedAt: ['assigned date & time', 'assigned date and time', 'assigned date', 'assigned on'],
  deadline: ['expected deadline (timeline)', 'expected deadline', 'deadline'],
  openings: ['no. of openings (ise/pc)', 'no. of openings', 'no of openings', 'openings'],
  profiles: ['no. of profiles required', 'no of profiles required', 'profiles required'],
  mechanism: ['proposed shortlisting mechanism', 'shortlisting mechanism'],
  psm: ['task done by (psm)', 'task done by', 'psm'],
  input: ['input (unique applications)', 'input', 'unique applications'],
  output: ['output (shortlisted)', 'output', 'shortlisted'],
  logic: ['shortlisting logic/waterfall', 'shortlisting logic', 'waterfall'],
  delivered: ['task delivered date & time', 'task delivered date and time', 'delivered date & time', 'task delivered'],
} as const;
export type TaskField = keyof typeof TASK_FIELDS;
/** The only columns the portal ever writes. */
export const WRITE_FIELDS: TaskField[] = ['input', 'output', 'logic', 'delivered'];

const normHeader = (h: unknown) => cellText(h).toLowerCase().replace(/\s+/g, ' ').replace(/\s*\/\s*/g, '/').trim();

export interface ParsedTask {
  key: string; row: number; values: Record<TaskField, string>; other: Record<string, string>;
}
export interface ParsedSheet { headerRow: number; cols: Partial<Record<TaskField, number>>; tasks: ParsedTask[]; warnings: string[] }

/** One task per sheet row: the row number is its identity (a company can come again on a later row, same Job ID). */
export const taskKeyForRow = (row: number) => 'N:' + row;

/** Finds the header (first 10 rows, needs "Company Name" + "Task Done by (PSM)") and returns one task per row. */
export function parseTaskSheet(values: unknown[][]): ParsedSheet {
  let headerRow = -1;
  let cols: Partial<Record<TaskField, number>> = {};
  for (let r = 0; r < Math.min(values.length, 10); r++) {
    const h = (values[r] ?? []).map(normHeader);
    const found: Partial<Record<TaskField, number>> = {};
    (Object.keys(TASK_FIELDS) as TaskField[]).forEach((f) => {
      const aliases = TASK_FIELDS[f].map(normHeader);
      const i = h.findIndex((x) => aliases.includes(x));
      if (i >= 0) found[f] = i;
    });
    if (found.company !== undefined && found.psm !== undefined) { headerRow = r; cols = found; break; }
  }
  if (headerRow < 0) throw new Error('Task sheet: no header row with both "Company Name" and "Task Done by (PSM)" in the first 10 rows.');
  const header = values[headerRow] ?? [];
  const mapped = new Set(Object.values(cols));
  const warnings: string[] = [];
  const missing = WRITE_FIELDS.filter((f) => cols[f] === undefined);
  if (missing.length) warnings.push(`Columns not found (cannot be updated from the portal): ${missing.join(', ')}`);

  const tasks: ParsedTask[] = [];
  for (let r = headerRow + 1; r < values.length; r++) {
    const row = values[r] ?? [];
    const get = (f: TaskField) => (cols[f] !== undefined ? cellText(row[cols[f]!]) : '');
    const v = Object.fromEntries((Object.keys(TASK_FIELDS) as TaskField[]).map((f) => [f, get(f)])) as Record<TaskField, string>;
    if (!v.company && !v.jobId) continue; // empty / spacer row
    const key = taskKeyForRow(r + 1);
    const other: Record<string, string> = {};
    header.forEach((h, i) => { const t = cellText(row[i]); if (!mapped.has(i) && cellText(h) && t) other[cellText(h)] = t; });
    tasks.push({ key, row: r + 1, values: v, other });
  }
  return { headerRow, cols, tasks, warnings };
}

// ------------------------------------------------------------------ dates & status

/** Sheet date text → epoch ms (IST). Accepts 2026-11-30 16:00, 11/30/2026 16:00:00, 30 Nov 2026. Date only = end of day. */
export function parseSheetDate(text: string): number | null {
  const t = cellText(text);
  if (!t) return null;
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  let y = 0, mo = 0, d = 0, rest = '';
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](.*))?$/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; rest = m[4] ?? ''; }
  else if ((m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ ,]+(.*))?$/))) {
    const a = +m[1], b = +m[2];
    if (a > 12) { d = a; mo = b; } else { mo = a; d = b; } // the sheet shows US dates (M/D/YYYY)
    y = +m[3]; rest = m[4] ?? '';
  } else if ((m = t.match(/^(\d{1,2})[ -]([A-Za-z]{3,})[ -,]*(\d{4})(?:[ ,]+(.*))?$/))) {
    d = +m[1]; mo = MON.indexOf(m[2].slice(0, 3).toLowerCase()) + 1; y = +m[3]; rest = m[4] ?? '';
  } else return null;
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  let h = 23, mi = 59, s = 59;
  const tm = rest.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?$/i);
  if (tm) {
    h = +tm[1]; mi = +tm[2]; s = tm[3] ? +tm[3] : 0;
    if (tm[4]) { const pm = /p/i.test(tm[4]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  }
  return Date.UTC(y, mo - 1, d, h, mi, s) - 330 * 60_000;
}

export type TaskStatus = 'DELIVERED' | 'OVERDUE' | 'DUE_SOON' | 'OPEN';
export function taskStatus(delivered: string, deadline: string, now = clock.now().getTime()): TaskStatus {
  if (cellText(delivered)) return 'DELIVERED';
  const due = parseSheetDate(deadline);
  if (due === null) return 'OPEN';
  if (due < now) return 'OVERDUE';
  if (due - now < 12 * 3600_000) return 'DUE_SOON';
  return 'OPEN';
}

/** A value typed in the portal, made safe to write: text starting with = + - @ is never run as a formula. */
export function safeCell(v: string): string {
  const t = cellText(v);
  return /^[=+\-@]/.test(t) && !/^[+-]?\d+(\.\d+)?$/.test(t) ? "'" + t : t;
}

/** "2026-11-30T15:30" (browser) → "2026-11-30 15:30:00" (Sheets reads it as a date in every locale). Other text is kept. */
export function deliveredText(v: string): string {
  const t = cellText(v);
  const m = t.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?/);
  return m ? `${m[1]} ${m[2]}:${m[3] ?? '00'}` : t;
}

// ------------------------------------------------------------------ settings

export async function taskSheet(): Promise<{ id: string; tab: string }> {
  return { id: await getSetting(S.TASK_SHEET_ID), tab: await getSetting(S.TASK_SHEET_TAB) };
}
async function resolveTab(src: { tabs(id: string): Promise<Tab[]> }, id: string, tab: string) {
  if (tab) return tab;
  const tabs = await src.tabs(id);
  if (!tabs.length) throw new SheetAccessError(`Spreadsheet ${id} has no tabs.`);
  return tabs[0].title;
}
export const taskSheetIdOf = (v: string) => parseSheetLink(v).id || cellText(v);

// ------------------------------------------------------------------ sync (called from runSync, inside the lease)

export interface TaskSyncResult { read: boolean; tasks: number; added: number; notified: number; unmatched: string[]; warnings: string[]; writes: number; error?: string }

export async function syncTasks(src: SheetSource = sheetSource(), force = false): Promise<TaskSyncResult> {
  const out: TaskSyncResult = { read: false, tasks: 0, added: 0, notified: 0, unmatched: [], warnings: [], writes: 0 };
  const { id, tab: tabSetting } = await taskSheet();
  if (!id) return out;
  try {
    // Re-read when the sheet changed OR the user list changed (a newly added PSM may match a dropdown name).
    const userRows = (await q(`select email, name, aliases from psm_tracker.users where active = true order by email`)).rows;
    const usersKey = crypto.createHash('sha1').update(userRows.map((u) => `${u.email}=${cellText(u.name).toLowerCase()}|${cellText(u.aliases).toLowerCase()}`).join(',')).digest('hex').slice(0, 12);
    const modified = (await src.modifiedAt(id)) + '|' + usersKey;
    const pending = (await q(`select count(*)::int as n from psm_tracker.tasks where write_status = 'PENDING'`)).rows[0].n;
    if (pending && (await resolveWriter(src))) out.writes = await retryPendingWrites(src);
    if (!force && !out.writes && modified === (await getSetting(S.TASK_SHEET_MODIFIED))) return out;

    const tab = await resolveTab(src, id, tabSetting);
    const parsed = parseTaskSheet(await src.values(id, tab));
    out.read = true;
    out.tasks = parsed.tasks.length;
    out.warnings = parsed.warnings;
    const now = formatTimestamp();

    const byName = new Map<string, string>(), byEmail = new Set<string>();
    userRows.forEach((u) => {
      byEmail.add(u.email); byName.set(cellText(u.name).toLowerCase(), u.email);
      String(u.aliases ?? '').split(/[,;\n]/).map((a) => a.trim().toLowerCase()).filter(Boolean).forEach((a) => { if (!byName.has(a)) byName.set(a, u.email); });
    });
    const match = (name: string) => {
      const n = cellText(name).toLowerCase();
      if (!n) return null;
      return byEmail.has(n) ? n : byName.get(n) ?? null;
    };

    const existing = new Map((await q(`select task_key, psm_email, write_status, ignored, company_name, first_seen_at from psm_tracker.tasks`)).rows.map((r) => [r.task_key, r]));
    // The last row of the sheet that has content = "where we are". Rows below it, later, are new requests.
    const maxRow = parsed.tasks.length ? Math.max(...parsed.tasks.map((x) => x.row)) : parsed.headerRow + 1;
    let last = Number(await getSetting(S.TASK_LAST_ROW)) || 0;
    if (!last) last = (await q(`select coalesce(max(sheet_row), 0)::int as n from psm_tracker.tasks where ignored = true`)).rows[0].n; // starting point taken by an earlier version
    // Just after a (new) task sheet was saved (or nothing known yet): everything already in it is history.
    const baseline = (await getSetting(S.TASK_BASELINE_PENDING)) === '1' || !last;
    if (baseline) {
      await setSetting(S.TASK_LAST_ROW, String(maxRow));
      await setSetting(S.TASK_BASELINE_PENDING, '');
      const still = new Set<string>();
      for (const k of existing.keys()) if (!still.has(k)) await q(`update psm_tracker.tasks set present = false where task_key = $1 and present = true`, [k]);
      await setSetting(S.TASK_SHEET_MODIFIED, modified);
      await setSetting(S.TASK_LAST_READ, now);
      await setSetting(S.TASK_LAST_ERROR, '');
      return out;
    }
    if (maxRow < last) last = maxRow; // rows were deleted from the bottom: new rows reuse those numbers
    const present: string[] = [];
    for (const t of parsed.tasks) {
      const v = t.values;
      let prev = existing.get(t.key);
      const isNew = t.row > last;
      if (!isNew && (!prev || prev.ignored)) continue; // old history row: never a task, whatever happens to it later
      // A row below the last-seen row that reuses the number of a task whose company is different: that row was
      // deleted and another request added in its place — replace the old task (its history stays in the audit log).
      if (prev && isNew && prev.company_name && v.company && prev.company_name.toLowerCase() !== v.company.toLowerCase()) {
        await q(`delete from psm_tracker.tasks where task_key = $1`, [t.key]);
        existing.delete(t.key);
        prev = undefined;
      }
      const email = match(v.psm);
      if (v.psm && !email) out.unmatched.push(`${v.company || v.jobId}: "${v.psm}"`);
      present.push(t.key);
      // Rows were inserted/moved/sorted above: this row number now shows another company — don't mix them up.
      if (prev && prev.company_name && v.company && prev.company_name.toLowerCase() !== v.company.toLowerCase()) {
        out.warnings.push(`Row ${t.row} now shows "${v.company}" but was "${prev.company_name}" — rows were moved; not updated.`);
        continue;
      }
      const row = {
        job_id: v.jobId, sheet_row: t.row, present: true, listed_date: v.listedDate, product: v.product, company_name: v.company,
        pc: v.pc, crm: v.crm, tech_stack: v.tech, hubspot_link: v.hubspot, remarks: v.remarks, internal_sheet: v.internal, jd: v.jd,
        assigned_at: v.assignedAt, deadline: v.deadline, openings: v.openings, profiles_required: v.profiles, mechanism: v.mechanism,
        assigned_psm: v.psm, psm_email: email, sheet_input: v.input, sheet_output: v.output, sheet_logic: v.logic,
        sheet_delivered: v.delivered, other_json: JSON.stringify(t.other), updated_at: now,
      };
      const cols = Object.keys(row);
      if (!prev) {
        await q(`insert into psm_tracker.tasks (task_key, first_seen_at, ${cols.join(', ')}) values ($1, $2, ${cols.map((_, i) => '$' + (i + 3)).join(', ')})
                 on conflict (task_key) do nothing`, [t.key, now, ...Object.values(row)]);
        out.added++;
      } else {
        await q(`update psm_tracker.tasks set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} where task_key = $1`, [t.key, ...Object.values(row)]);
      }
      // Notify the picked PSM once — new task, or re-assigned to someone else. Already-delivered rows never notify.
      const delivered = !!v.delivered;
      if (email && !delivered && (!prev || prev.psm_email !== email)) {
        if (await notifyTask(t.key, email, v, now, prev ? String(prev.first_seen_at) : now)) out.notified++;
      }
    }
    const still = new Set(present);
    for (const k of existing.keys()) {
      if (!still.has(k)) await q(`update psm_tracker.tasks set present = false where task_key = $1 and present = true`, [k]);
    }
    await setSetting(S.TASK_LAST_ROW, String(Math.max(last, maxRow)));
    await setSetting(S.TASK_SHEET_MODIFIED, modified);
    await setSetting(S.TASK_LAST_READ, now);
    await setSetting(S.TASK_LAST_ERROR, '');
  } catch (e: any) {
    out.error = e?.message ?? String(e);
    await setSetting(S.TASK_LAST_ERROR, `${formatTimestamp()} ${out.error}`);
    await setSetting(S.TASK_SHEET_MODIFIED, ''); // re-read on the next check
  }
  return out;
}

/** event id = TASK:<row key>@<when the task was created>:<email> — a row number reused later by another request notifies again. */
async function notifyTask(key: string, email: string, v: Record<TaskField, string>, now: string, born: string): Promise<boolean> {
  const eventId = `TASK:${key}@${born.replace(/\D/g, '')}:${email}`;
  const id = 'TN-' + crypto.createHash('sha1').update(eventId).digest('hex').slice(0, 14);
  const message = `New shortlisting task: ${v.company || v.jobId}${v.tech ? ' — ' + v.tech : ''}${v.deadline ? ' · deadline ' + v.deadline : ''}`;
  const r = await q(
    `insert into psm_tracker.notifications (id, event_id, psm_email, assigned_psm, candidate_code, candidate_name, mobile, company_name, role,
       stage_name, previous_status, new_status, message, type, created_at, read_at)
     values ($1, $2, $3, $4, '', '', '', $5, $6, 'Shortlisting task', '', $7, $8, 'TASK_ASSIGNED', $9, '')
     on conflict (event_id) do nothing returning id`,
    [id, eventId, email, v.psm, v.company || v.jobId, v.tech, v.deadline, message, now]);
  return r.rows.length > 0;
}

// ------------------------------------------------------------------ read

const ACCESS = (caller: Caller) => (caller.role === 'ADMIN' ? null : caller.email);

function shape(t: any, canWrite: boolean) {
  const pendingSub = t.write_status === 'PENDING' || t.write_status === 'FAILED';
  const delivered = pendingSub && t.sub_delivered ? t.sub_delivered : t.sheet_delivered;
  let other: Record<string, string> = {};
  try { other = JSON.parse(t.other_json || '{}'); } catch { /* ignore */ }
  return {
    key: t.task_key, jobId: t.job_id, row: t.sheet_row, present: t.present, listedDate: t.listed_date, product: t.product,
    company: t.company_name, pc: t.pc, crm: t.crm, tech: t.tech_stack, hubspot: t.hubspot_link, remarks: t.remarks,
    internalSheet: t.internal_sheet, jd: t.jd, assignedAt: t.assigned_at, deadline: t.deadline, openings: t.openings,
    profilesRequired: t.profiles_required, mechanism: t.mechanism, psmName: t.assigned_psm, psmEmail: t.psm_email ?? '',
    psmUserName: t.psm_user_name ?? '',
    sheet: { input: t.sheet_input, output: t.sheet_output, logic: t.sheet_logic, delivered: t.sheet_delivered },
    submission: t.submitted_at ? { input: t.sub_input, output: t.sub_output, logic: t.sub_logic, delivered: t.sub_delivered, by: t.submitted_by, at: t.submitted_at } : null,
    write: { status: t.write_status, error: t.write_error, at: t.written_at, attempts: t.write_attempts, possible: canWrite },
    status: taskStatus(delivered, t.deadline), deadlineMs: parseSheetDate(t.deadline), deliveredMs: parseSheetDate(delivered), other, firstSeenAt: t.first_seen_at,
    subsheet: t.sub_tab && t.sub_tab !== '(creating)'
      ? { tab: t.sub_tab, gid: t.sub_tab_gid, by: t.sub_tab_by, at: t.sub_tab_at,
          url: `https://docs.google.com/spreadsheets/d/${t.sub_tab_sheet}/edit${t.sub_tab_gid ? '#gid=' + t.sub_tab_gid : ''}` }
      : null,
    internalSheetId: parseSheetLink(t.internal_sheet).id,
  };
}
export type TaskView = ReturnType<typeof shape>;

/** scope: null = everything (admins), otherwise one PSM's email. */
export async function listTasks(caller: Caller, viewAs?: string | null) {
  const scope = caller.role === 'ADMIN' ? (viewAs ? viewAs.toLowerCase() : null) : caller.email;
  const [r, w, { id, tab }, lastRead, lastError] = await Promise.all([
    q(`select t.*, u.name as psm_user_name from psm_tracker.tasks t left join psm_tracker.users u on u.email = t.psm_email
        where t.present = true and not t.ignored ${scope === null ? '' : 'and t.psm_email = $1'} order by t.first_seen_at desc, t.sheet_row desc`,
      scope === null ? [] : [scope]),
    resolveWriter(), taskSheet(), getSetting(S.TASK_LAST_READ), getSetting(S.TASK_LAST_ERROR),
  ]);
  return {
    tasks: r.rows.map((t) => shape(t, !!w)), scope,
    sheet: { configured: !!id, link: id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : '', tab, canWrite: !!w,
      writeAccount: w?.accountEmail ?? '', lastRead, lastError },
  };
}

async function loadTask(caller: Caller, key: string) {
  const r = await q(`select t.*, u.name as psm_user_name from psm_tracker.tasks t left join psm_tracker.users u on u.email = t.psm_email where t.task_key = $1`, [key]);
  const t = r.rows[0];
  const scope = ACCESS(caller);
  // Another PSM's task looks exactly like a missing one.
  if (!t || t.ignored || (scope !== null && t.psm_email !== scope)) throw notFound('Task not found.');
  return t;
}

export async function getTask(caller: Caller, key: string) {
  const t = await loadTask(caller, key);
  const audit = await q(`select action, changed_by, changed_at, detail_json from psm_tracker.task_audit where task_key = $1 order by id desc limit 50`, [key]);
  return {
    task: shape(t, !!(await resolveWriter())),
    audit: audit.rows.map((a) => { let d = {}; try { d = JSON.parse(a.detail_json); } catch { /* ignore */ } return { action: a.action, by: a.changed_by, at: a.changed_at, detail: d }; }),
  };
}

/** Edge / academy / external applicants of this task's company, from its internal sheet. */
export async function taskApplicants(caller: Caller, key: string) {
  const t = await loadTask(caller, key);
  const { applicantMix } = await import('./applicant-mix');
  return applicantMix(parseSheetLink(t.internal_sheet).id, t.job_id);
}

/** Pending / open counts for the sidebar badge and overview. */
export async function taskSummary(scope: string | null) {
  const r = await q(
    `select sheet_delivered, sub_delivered, write_status, deadline, psm_email, assigned_psm from psm_tracker.tasks
      where present = true and not ignored ${scope === null ? '' : 'and psm_email = $1'}`, scope === null ? [] : [scope]);
  const s = { total: 0, open: 0, dueSoon: 0, overdue: 0, delivered: 0, pendingWrites: 0, unmatched: 0 };
  for (const t of r.rows) {
    s.total++;
    const pending = t.write_status === 'PENDING' || t.write_status === 'FAILED';
    if (pending) s.pendingWrites++;
    if (!t.psm_email && t.assigned_psm) s.unmatched++;
    const st = taskStatus(pending && t.sub_delivered ? t.sub_delivered : t.sheet_delivered, t.deadline);
    if (st === 'DELIVERED') s.delivered++; else { s.open++; if (st === 'OVERDUE') s.overdue++; if (st === 'DUE_SOON') s.dueSoon++; }
  }
  return s;
}

// ------------------------------------------------------------------ submit & write back

export interface TaskInput { input?: string; output?: string; logic?: string; delivered?: string }

export async function submitTask(caller: Caller, key: string, body: TaskInput, src: SheetSource = sheetSource()) {
  const t = await loadTask(caller, key);
  const clean = (v: unknown, max: number) => cellText(v).slice(0, max);
  const sub = {
    input: clean(body.input, 200), output: clean(body.output, 200), logic: clean(body.logic, 5000),
    delivered: deliveredText(clean(body.delivered, 100)) || formatTimestamp(),
  };
  if (!sub.input && !sub.output && !sub.logic) throw badRequest('Fill in at least Input, Output or the shortlisting logic.');
  const now = formatTimestamp();
  await q(
    `update psm_tracker.tasks set sub_input = $2, sub_output = $3, sub_logic = $4, sub_delivered = $5, submitted_by = $6, submitted_at = $7,
       write_status = 'PENDING', write_error = '', write_attempts = 0 where task_key = $1`,
    [key, sub.input, sub.output, sub.logic, sub.delivered, caller.email, now]);
  await audit(key, 'SUBMIT', caller.email, { ...sub, before: { input: t.sheet_input, output: t.sheet_output, logic: t.sheet_logic, delivered: t.sheet_delivered } });
  await writeTask(key, src);
  return getTask(caller, key);
}

/**
 * For a task someone else finished shortlisting (the assigned PSM ran out of time): marks it Delivered right
 * now, without requiring Input / Output / Logic. If nothing was ever submitted, Input/Output/Logic are kept
 * exactly as the sheet already has them (so the write-back touches only the Delivered cell); a submission
 * already waiting to be written is left untouched.
 */
export async function markTaskDone(caller: Caller, key: string, src: SheetSource = sheetSource()) {
  const t = await loadTask(caller, key);
  const now = formatTimestamp();
  await q(
    `update psm_tracker.tasks set
       sub_input = coalesce(nullif(sub_input, ''), sheet_input), sub_output = coalesce(nullif(sub_output, ''), sheet_output),
       sub_logic = coalesce(nullif(sub_logic, ''), sheet_logic), sub_delivered = $2,
       submitted_by = $3, submitted_at = $4, write_status = 'PENDING', write_error = '', write_attempts = 0
     where task_key = $1`,
    [key, now, caller.email, now]);
  await audit(key, 'DONE', caller.email, { delivered: now, before: { input: t.sheet_input, output: t.sheet_output, logic: t.sheet_logic, delivered: t.sheet_delivered } });
  await writeTask(key, src);
  return getTask(caller, key);
}

// ------------------------------------------------------------------ unique sub-sheet in the internal sheet

/** "Acme Corp" + 2026-12-04 + code → Acme-Corp_2026-12-04_k7x2 (letters, digits, - and _ only; well under Sheets' 100-character limit). */
export function subsheetName(company: string, code: string, date = formatTimestamp().slice(0, 10)) {
  const slug = cellText(company).normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 30) || 'Task';
  return `${slug}_${date}_${code}`;
}
const randomCode = () => Array.from(crypto.randomBytes(4), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');

/**
 * Creates ONE new, empty tab in the task's internal sheet and remembers it on the task. The name can never repeat: it is checked
 * against the tabs that exist right now AND against every name this portal has ever issued (table sheet_names). A company that
 * comes again later is a new task row, so it gets its own new tab.
 */
export async function createSubsheet(caller: Caller, key: string, src: SheetSource = sheetSource()) {
  const t = await loadTask(caller, key);
  if (t.sub_tab && t.sub_tab !== '(creating)') throw conflict(`A sub-sheet was already created for this task: ${t.sub_tab}.`);
  const id = parseSheetLink(t.internal_sheet).id;
  if (!id) throw badRequest('This task has no internal sheet link in the PSM sheet, so there is nowhere to create the sub-sheet.');
  const claimed = await q(`update psm_tracker.tasks set sub_tab = '(creating)' where task_key = $1 and sub_tab = '' returning task_key`, [key]);
  if (!claimed.rows.length) throw conflict('A sub-sheet is already being created for this task.');
  try {
    const acc: any = (await accountWriter()) ?? (src.canWrite && typeof (src as any).addTab === 'function' ? src : null);
    if (!acc) throw badRequest(NO_WRITER);
    const existing = new Set((await acc.tabs(id)).map((x: Tab) => x.title.toLowerCase()));
    for (let attempt = 0; attempt < 30; attempt++) {
      const name = subsheetName(t.company_name, randomCode());
      if (existing.has(name.toLowerCase())) continue;
      const issued = await q(
        `insert into psm_tracker.sheet_names (name_key, name, spreadsheet_id, task_key, created_by, created_at) values ($1, $2, $3, $4, $5, $6) on conflict (name_key) do nothing returning name_key`,
        [name.toLowerCase(), name, id, key, caller.email, formatTimestamp()]);
      if (!issued.rows.length) continue; // issued before (even for another sheet): never reuse
      let gid = '';
      try { gid = await acc.addTab(id, name); }
      catch (e: any) { if (/already exists/i.test(e?.message ?? '')) { existing.add(name.toLowerCase()); continue; } throw e; }
      const now = formatTimestamp();
      await q(`update psm_tracker.tasks set sub_tab = $2, sub_tab_gid = $3, sub_tab_sheet = $4, sub_tab_by = $5, sub_tab_at = $6 where task_key = $1`, [key, name, gid, id, caller.email, now]);
      await audit(key, 'SUBSHEET_CREATED', caller.email, { tab: name, gid, sheet: id });
      (src as any).forget?.(id);
      return getTask(caller, key);
    }
    throw conflict('Could not find a free name for the sub-sheet — try again.');
  } catch (e) {
    await q(`update psm_tracker.tasks set sub_tab = '' where task_key = $1 and sub_tab = '(creating)'`, [key]);
    throw e;
  }
}

export async function retryWrite(caller: Caller, key: string, src: SheetSource = sheetSource()) {
  const t = await loadTask(caller, key);
  if (t.write_status !== 'PENDING' && t.write_status !== 'FAILED') throw badRequest('Nothing is waiting to be written for this task.');
  await q(`update psm_tracker.tasks set write_status = 'PENDING' where task_key = $1`, [key]);
  await writeTask(key, src);
  return getTask(caller, key);
}

async function audit(key: string, action: string, by: string, detail: unknown) {
  await q(`insert into psm_tracker.task_audit (task_key, action, changed_by, changed_at, detail_json) values ($1, $2, $3, $4, $5)`,
    [key, action, by, formatTimestamp(), JSON.stringify(detail)]);
}

async function retryPendingWrites(src: SheetSource) {
  const r = await q(`select task_key from psm_tracker.tasks where write_status = 'PENDING' order by submitted_at limit 50`);
  let n = 0;
  for (const t of r.rows) if (await writeTask(t.task_key, src)) n++;
  return n;
}

/** Writes the stored submission into the sheet. Returns true when written. Never throws. */
export async function writeTask(key: string, src: SheetSource = sheetSource()): Promise<boolean> {
  const t = (await q(`select * from psm_tracker.tasks where task_key = $1`, [key])).rows[0];
  if (!t || (t.write_status !== 'PENDING' && t.write_status !== 'FAILED')) return false;
  const fail = async (msg: string, retry: boolean) => {
    const first = t.write_error !== msg;
    await q(`update psm_tracker.tasks set write_status = $2, write_error = $3, write_attempts = write_attempts + 1 where task_key = $1`,
      [key, retry ? 'PENDING' : 'FAILED', msg]);
    if (first) await audit(key, 'WRITE_FAILED', 'system', { error: msg });
    return false;
  };
  const { id, tab: tabSetting } = await taskSheet();
  if (!id) return fail('The task sheet is not set (Admin → Settings & imports).', true);
  const w = await resolveWriter(src);
  if (!w) return fail(NO_WRITER, true);
  try {
    const tab = await resolveTab(w, id, tabSetting);
    const parsed = parseTaskSheet(await w.values(id, tab)); // fresh read by the writer: find the row right now
    const low = (x: unknown) => cellText(x).toLowerCase();
    const same = (x: ParsedTask) => low(x.values.company) === low(t.company_name) && low(x.values.jobId) === low(t.job_id);
    let row: ParsedTask | undefined = parsed.tasks.find((x) => x.key === key);
    if (row && !same(row)) row = undefined; // the row number now holds another company (rows were moved)
    if (!row) { // look for the same request elsewhere: same company + Job ID + assigned time (+ listed date)
      const c = parsed.tasks.filter((x) => same(x) && cellText(x.values.assignedAt) === cellText(t.assigned_at));
      const exact = c.filter((x) => cellText(x.values.listedDate) === cellText(t.listed_date));
      row = exact.length === 1 ? exact[0] : c.length === 1 ? c[0] : undefined;
    }
    if (!row) return fail(`This company's row (${t.company_name || t.job_id || 'unknown'}, assigned ${t.assigned_at || '—'}) is no longer in the sheet, or the rows were moved so it can't be told apart.`, false);
    const missing = WRITE_FIELDS.filter((f) => parsed.cols[f] === undefined);
    if (missing.length) return fail(`The sheet has no column for: ${missing.join(', ')}.`, false);
    const sub: Record<string, string> = { input: t.sub_input, output: t.sub_output, logic: t.sub_logic, delivered: t.sub_delivered };
    const cells: CellWrite[] = WRITE_FIELDS.map((f) => ({ row: row.row, col: parsed.cols[f]! + 1, value: safeCell(sub[f]) }));
    await w.writeCells(id, tab, cells);
    const now = formatTimestamp();
    await q(
      `update psm_tracker.tasks set write_status = 'WRITTEN', write_error = '', written_at = $2, write_attempts = write_attempts + 1,
         sheet_input = sub_input, sheet_output = sub_output, sheet_logic = sub_logic, sheet_delivered = sub_delivered, sheet_row = $3
       where task_key = $1`, [key, now, row.row]);
    await audit(key, 'WRITTEN', 'system', { row: row.row, tab, account: w.accountEmail });
    (src as any).forget?.(id);
    return true;
  } catch (e: any) {
    const msg = e?.message ?? String(e);
    return fail(msg, e instanceof SheetAccessError); // access problems are retried; anything else waits for "Try again"
  }
}
