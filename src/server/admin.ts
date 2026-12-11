/** Admin-only services: users & access, companies, settings, imports, sync health. */
import { CONFIG, cellText, formatId, formatTimestamp, parseSheetLink, type Caller, type Row } from '@/core';
import { q } from './db';
import { badRequest, conflict, forbidden, notFound } from './errors';
import { COMPANY, toDb, insertSql } from './mappers';
import { importAssignments, matchingUsers } from './pool';
import { S, getSetting, setSetting } from './settings';
import { sheetSource } from './sheets';
import { MONTHS, monthIndex, monthInWindow, nextCompanyNumber, syncCompanySheets } from './sync';
import { withAccountFallback } from './fallback-source';

export function requireAdmin(caller: Caller) {
  if (caller.role !== 'ADMIN') throw forbidden('Admins only.');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ------------------------------------------------------------------ users

/** "Faraz, Farhaan" → ["Faraz", "Farhaan"] (trimmed, no empties, no duplicates, at most 10). */
export function parseAliases(v: unknown): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const part of String(v ?? '').split(/[,;\n]/)) {
    const a = cellText(part).slice(0, 80);
    if (a && !seen.has(a.toLowerCase())) { seen.add(a.toLowerCase()); out.push(a); }
  }
  return out.slice(0, 10);
}

/** An alias must not be another person's name, alias or email — otherwise a sheet name could mean two people. */
async function checkAliases(email: string, name: string, aliases: string[]) {
  const others = (await q(`select email, name, aliases from psm_tracker.users where email <> $1`, [email])).rows;
  const taken = new Map<string, string>();
  for (const o of others) {
    taken.set(String(o.email).toLowerCase(), o.name);
    taken.set(cellText(o.name).toLowerCase(), o.name);
    parseAliases(o.aliases).forEach((a) => taken.set(a.toLowerCase(), o.name));
  }
  for (const a of [name, ...aliases]) {
    const owner = taken.get(a.toLowerCase());
    if (owner) throw conflict(`"${a}" already belongs to ${owner}. Each name or alias can match only one person.`);
  }
}

export async function listUsers(caller: Caller) {
  requireAdmin(caller);
  const r = await q(`select email, name, aliases, pc_names, role, active, created_at, created_by, last_login_at from psm_tracker.users order by active desc, role, name`);
  const sizes = await q(`select psm_email, count(*)::int as n from psm_tracker.candidates where active = true and psm_email is not null group by psm_email`);
  const size = new Map(sizes.rows.map((s) => [s.psm_email, s.n]));
  return r.rows.map((u) => ({
    email: u.email, name: u.name, aliases: parseAliases(u.aliases), pcNames: parseAliases(u.pc_names), role: u.role, active: u.active, poolSize: size.get(u.email) ?? 0,
    createdBy: u.created_by ?? '', lastLoginAt: u.last_login_at ? new Date(u.last_login_at).toISOString() : '',
  }));
}

export async function addUser(caller: Caller, input: { email?: string; name?: string; role?: string; aliases?: string }) {
  requireAdmin(caller);
  const email = cellText(input.email).toLowerCase();
  const name = cellText(input.name);
  const role = cellText(input.role).toUpperCase() === 'ADMIN' ? 'ADMIN' : 'PSM';
  if (!EMAIL_RE.test(email)) throw badRequest('Enter a valid email address.');
  if (!name) throw badRequest('Name is required.');
  const aliases = parseAliases(input.aliases);
  const existing = (await q(`select * from psm_tracker.users where email = $1`, [email])).rows[0];
  if (existing?.active) throw conflict(`${email} already has access.`);
  await checkAliases(email, name, aliases);
  if (existing) {
    await q(`update psm_tracker.users set active = true, name = $2, role = $3, aliases = $4 where email = $1`, [email, name, role, aliases.join(', ')]);
  } else {
    await q(`insert into psm_tracker.users (email, name, aliases, role, active, created_by) values ($1, $2, $3, $4, true, $5)`, [email, name, aliases.join(', '), role, caller.email]);
  }
  return { email, name, aliases, role, active: true };
}

export async function updateUser(caller: Caller, email: string, input: { name?: string; role?: string; active?: boolean; aliases?: string; pcNames?: string }) {
  requireAdmin(caller);
  const target = (await q(`select * from psm_tracker.users where email = $1`, [email.toLowerCase()])).rows[0];
  if (!target) throw notFound('User not found.');
  const next = { name: input.name !== undefined ? cellText(input.name) : target.name,
    role: input.role !== undefined ? (cellText(input.role).toUpperCase() === 'ADMIN' ? 'ADMIN' : 'PSM') : target.role,
    active: input.active !== undefined ? !!input.active : target.active };
  if (!next.name) throw badRequest('Name cannot be empty.');
  const aliases = input.aliases !== undefined ? parseAliases(input.aliases) : parseAliases(target.aliases);
  if (input.aliases !== undefined || input.name !== undefined) await checkAliases(target.email, next.name, aliases);
  if (target.email === caller.email && (!next.active || next.role !== 'ADMIN')) throw badRequest('You cannot remove your own admin access.');
  if (target.role === 'ADMIN' && (next.role !== 'ADMIN' || !next.active)) {
    const admins = (await q(`select count(*)::int as n from psm_tracker.users where role = 'ADMIN' and active = true`)).rows[0].n;
    if (admins <= 1) throw badRequest('There must always be at least one active admin.');
  }
  await q(`update psm_tracker.users set name = $2, role = $3, active = $4, aliases = $5 where email = $1`, [target.email, next.name, next.role, next.active, aliases.join(', ')]);
  if (input.pcNames !== undefined) await q(`update psm_tracker.users set pc_names = $2 where email = $1`, [target.email, parseAliases(input.pcNames).join(', ')]);
  let warning = '';
  if (!next.active) {
    const n = (await q(`select count(*)::int as n from psm_tracker.candidates where psm_email = $1 and active = true`, [target.email])).rows[0].n;
    if (n) warning = `${target.name} still owns ${n} candidate(s). Transfer them to another PSM so someone receives their updates.`;
  }
  return { email: target.email, ...next, aliases, warning };
}

// ------------------------------------------------------------------ companies

const EDITABLE: Record<string, string> = {
  name: 'Company_Name', role: 'Role', jobId: 'JOB_ID', sheetName: 'Sheet_Name', sourceType: 'Source_Type',
  candidateNameColumn: 'Candidate_Name_Column', mobileNumberColumn: 'Mobile_Number_Column', emailColumn: 'Email_Column',
  userIdColumn: 'User_ID_Column', stageColumn: 'Stage_Column', statusColumn: 'Status_Column', stageColumns: 'Stage_Columns',
  finalStatusColumn: 'Final_Status_Column', headerRow: 'Header_Row', sourceTimestampColumn: 'Source_Timestamp_Column',
  handlingPsm: 'Handling_PSM', enabled: 'Monitoring_Enabled', autoSetup: 'Auto_Setup', notes: 'Notes',
};

export async function listCompanies(caller: Caller) {
  requireAdmin(caller);
  const r = await q(`select * from psm_tracker.companies order by (created_by = 'main-sheet-import'), id desc`);
  const runs = await q(`select * from psm_tracker.sync_runs order by id desc`);
  const last = new Map<string, Row>();
  runs.rows.forEach((s) => { if (!last.has(s.company_id)) last.set(s.company_id, s); });
  return r.rows.map((c) => {
    const s = last.get(c.id);
    return {
      id: c.id, name: c.name, role: c.role, jobId: c.job_id, spreadsheetId: c.spreadsheet_id, sheetName: c.sheet_name,
      sourceType: c.source_type, candidateNameColumn: c.candidate_name_column, mobileNumberColumn: c.mobile_number_column,
      emailColumn: c.email_column, userIdColumn: c.user_id_column, stageColumn: c.stage_column, statusColumn: c.status_column,
      stageColumns: c.stage_columns, finalStatusColumn: c.final_status_column, headerRow: c.header_row,
      sourceTimestampColumn: c.source_timestamp_column, handlingPsm: c.handling_psm, link: c.company_sheet_link || c.internal_sheet_link,
      legacy: c.created_by === 'main-sheet-import',
      enabled: c.enabled, autoSetup: c.auto_setup, lastCheckedAt: c.last_checked_at, lastSyncStatus: c.last_sync_status, notes: c.notes,
      lastRun: s ? { at: s.started_at, status: s.status, records: s.records_read, ignored: s.records_ignored, changes: s.changes, errors: s.errors, warnings: s.warnings } : null,
    };
  });
}

/** Add a company from a sheet link. The next check (within a minute) detects its format and switches it on. */
export async function addCompany(caller: Caller, input: Row) {
  requireAdmin(caller);
  const link = cellText(input.link);
  const parsed = parseSheetLink(link);
  if (!parsed.id) throw badRequest('Paste the Google Sheet link (https://docs.google.com/spreadsheets/d/…).');
  if (!cellText(input.name)) throw badRequest('Company name is required.');
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = formatId(CONFIG.ID.COMPANY_PREFIX, await nextCompanyNumber());
    const row = toDb(COMPANY, {
      Company_ID: id, Company_Name: cellText(input.name), Role: cellText(input.role), JOB_ID: cellText(input.jobId),
      Spreadsheet_ID: parsed.id, Internal_Sheet_Link: link, Handling_PSM: cellText(input.handlingPsm),
      Monitoring_Enabled: 'FALSE', Source_Type: '', Notes: parsed.gid ? `gid=${parsed.gid}` : '',
    });
    const [sql, params] = insertSql('companies', { ...row, created_by: caller.email }, 'on conflict (id) do nothing returning id');
    if ((await q(sql, params)).rows.length) return { id };
  }
  throw conflict('Could not allocate a company ID — try again.');
}

export async function updateCompany(caller: Caller, id: string, input: Row) {
  requireAdmin(caller);
  const exists = (await q(`select id from psm_tracker.companies where id = $1`, [id])).rows[0];
  if (!exists) throw notFound('Company not found.');
  const engine: Row = {};
  Object.keys(input).forEach((k) => {
    if (!(k in EDITABLE)) return;
    engine[EDITABLE[k]] = k === 'enabled' ? (input[k] ? 'TRUE' : 'FALSE') : cellText(input[k]);
  });
  if (engine.Source_Type && !CONFIG.SOURCE_TYPES.includes(engine.Source_Type)) throw badRequest('Format must be MULTI_STAGE or OVERALL_STAGE.');
  if (input.link !== undefined && cellText(input.link)) {
    // New sheet (or tab) for this company: point at it and let auto-setup detect tab + format again.
    // Its snapshots stay, so statuses already notified are not notified twice.
    const link = cellText(input.link);
    const parsed = parseSheetLink(link);
    if (!parsed.id) throw badRequest('Paste the Google Sheet link (https://docs.google.com/spreadsheets/d/…).');
    const cur = (await q(`select spreadsheet_id, notes, internal_sheet_link, company_sheet_link from psm_tracker.companies where id = $1`, [id])).rows[0];
    const curGid = parseSheetLink(cur.internal_sheet_link || cur.company_sheet_link).gid || ((cellText(cur.notes).match(/gid=(\d+)/) ?? [])[1] ?? '');
    if (cur.spreadsheet_id !== parsed.id || (parsed.gid && parsed.gid !== curGid)) {
      const notes = cellText(engine.Notes ?? cur.notes).replace(/\s*gid=\d+/g, '').replace(/\s*\[link set by admin\]/g, '');
      Object.assign(engine, {
        Spreadsheet_ID: parsed.id, Internal_Sheet_Link: link, Sheet_Name: '', Source_Type: '', Monitoring_Enabled: 'FALSE',
        Source_Modified_At: '', Auto_Setup: '',
        // the marker keeps the Main Spreadsheet import from switching it back to the link written there
        Notes: `${notes} [link set by admin]${parsed.gid ? ` gid=${parsed.gid}` : ''}`.trim(),
      });
    }
  }
  const cols = toDb(COMPANY, engine);
  const keys = Object.keys(cols);
  if (!keys.length) return { id };
  await q(`update psm_tracker.companies set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [id, ...keys.map((k) => cols[k])]);
  return { id };
}

// ------------------------------------------------------------------ settings & imports

export async function getAdminSettings(caller: Caller) {
  requireAdmin(caller);
  const keys = [S.MAIN_SPREADSHEET_ID, S.MAIN_SHEET_NAME, S.ASSIGNMENT_SHEET_ID, S.ASSIGNMENT_SHEET_TAB, S.TASK_SHEET_ID, S.TASK_SHEET_TAB, S.COMPANY_FROM_MONTH, S.DRILL_TAB, S.DAYPLAN_SHEET_ID, S.DAYPLAN_TAB, S.DRILL_LAST_READ, S.DRILL_LAST_ERROR,
    S.TASK_LAST_READ, S.TASK_LAST_ERROR, S.LAST_POLL_AT, S.LAST_FULL_AT];
  const out: Record<string, string> = {};
  for (const k of keys) out[k] = await getSetting(k);
  const { resolveWriter } = await import('./tasks');
  const { writerAccount } = await import('./google-account');
  const w = await resolveWriter();
  return { ...out, serviceAccountEmail: sheetSource().accountEmail, canWrite: !!w, writeAccount: w?.accountEmail ?? '', googleAccount: await writerAccount() };
}

export async function saveAdminSettings(caller: Caller, input: Record<string, string>) {
  requireAdmin(caller);
  const idOf = (v: string) => parseSheetLink(v).id || cellText(v);
  if (input.mainSpreadsheet !== undefined) await setSetting(S.MAIN_SPREADSHEET_ID, idOf(input.mainSpreadsheet));
  if (input.mainSheetName !== undefined) await setSetting(S.MAIN_SHEET_NAME, cellText(input.mainSheetName));
  if (input.assignmentSheet !== undefined) await setSetting(S.ASSIGNMENT_SHEET_ID, idOf(input.assignmentSheet));
  if (input.assignmentTab !== undefined) await setSetting(S.ASSIGNMENT_SHEET_TAB, cellText(input.assignmentTab));
  if (input.drillTab !== undefined && cellText(input.drillTab) !== (await getSetting(S.DRILL_TAB))) {
    await setSetting(S.DRILL_TAB, cellText(input.drillTab));
    await setSetting(S.DRILL_MODIFIED, ''); // read the newly chosen tab on the next check
    await setSetting(S.DRILL_BASELINE, ''); // a different tab: what is in it now is history
  }
  if (input.dayplanSheet !== undefined) await setSetting(S.DAYPLAN_SHEET_ID, idOf(input.dayplanSheet));
  if (input.dayplanTab !== undefined) await setSetting(S.DAYPLAN_TAB, cellText(input.dayplanTab));
  if (input.companyFromMonth !== undefined) {
    const m = monthIndex(input.companyFromMonth);
    if (m < 0) throw badRequest('Enter a month such as Dec or December.');
    await setSetting(S.COMPANY_FROM_MONTH, MONTHS[m]);
    await setSetting(S.COMPANY_TABS_AT, '');
  }
  const taskChanged = (input.taskSheet !== undefined && idOf(input.taskSheet) !== (await getSetting(S.TASK_SHEET_ID)))
    || (input.taskTab !== undefined && cellText(input.taskTab) !== (await getSetting(S.TASK_SHEET_TAB)));
  if (input.taskSheet !== undefined) await setSetting(S.TASK_SHEET_ID, idOf(input.taskSheet));
  if (input.taskTab !== undefined) await setSetting(S.TASK_SHEET_TAB, cellText(input.taskTab));
  if (taskChanged) {
    // New task sheet/tab: everything already in it is history. Take that starting point right now (so rows an ISE
    // adds a minute later still count as new); if the sheet can't be read yet, the first successful read does it.
    await setSetting(S.TASK_SHEET_MODIFIED, '');
    await setSetting(S.TASK_BASELINE_PENDING, '1');
    const { syncTasks } = await import('./tasks');
    await syncTasks(undefined, true).catch(() => null);
  }
  return getAdminSettings(caller);
}

/** Admin: the tabs of a sheet (link or ID) so the right one can be picked from a dropdown. Reads only. */
export async function listSheetTabs(caller: Caller, link: string) {
  requireAdmin(caller);
  const id = parseSheetLink(link).id || cellText(link);
  if (!id) throw badRequest('Paste a Google Sheets link first.');
  try {
    return { id, tabs: (await sheetSource().tabs(id)).map((t) => t.title) };
  } catch (e: any) {
    throw badRequest(e?.message ?? String(e));
  }
}

/** Admin: what "Import now" WOULD do with this sheet + tab. Plans only — never writes anything. */
export async function previewAssignmentTab(caller: Caller, link: string, tab: string) {
  requireAdmin(caller);
  const id = parseSheetLink(link).id || cellText(link);
  if (!id || !tab) throw badRequest('Choose a sheet and a tab first.');
  let values: any[][];
  try { values = await sheetSource().values(id, tab); } catch (e: any) { throw badRequest(e?.message ?? String(e)); }
  const { planAssignmentImport } = await import('@/core');
  const users = await matchingUsers();
  const { importExisting } = await import('./pool');
  const existing = await importExisting();
  const firstRow = (values[0] ?? []).map((h) => cellText(h)).filter(Boolean).slice(0, 40);
  try {
    const plan = planAssignmentImport(values, existing, users, '', '');
    return {
      ok: true, rows: Math.max(0, values.length - 1), header: (plan.header ?? []).map((h: unknown) => cellText(h)).filter(Boolean).slice(0, 40),
      toAdd: plan.add.length, toFill: plan.fill.length, alreadyPresent: plan.skipped, noMentor: plan.noMentor,
      perMentor: plan.mentors, unknownMentors: Object.keys(plan.unknownMentors), conflicts: plan.conflicts.length, invalid: plan.invalid.length, noMobile: plan.noMobile.length,
    };
  } catch (e: any) {
    return { ok: false, rows: Math.max(0, values.length - 1), header: firstRow, error: e?.message ?? String(e) };
  }
}

/** Admin: can this tab be used as the Main Spreadsheet / PSM task sheet / assignment sheet? Reads only. */
export async function previewSheetTab(caller: Caller, kind: string, link: string, tab: string) {
  if (kind === 'assignment') return previewAssignmentTab(caller, link, tab);
  requireAdmin(caller);
  const id = parseSheetLink(link).id || cellText(link);
  if (!id || !tab) throw badRequest('Choose a sheet and a tab first.');
  let values: any[][];
  try { values = await sheetSource().values(id, tab); } catch (e: any) { throw badRequest(e?.message ?? String(e)); }
  const rows = Math.max(0, values.length - 1);
  const header = (values.find((r) => (r ?? []).some((c) => cellText(c))) ?? []).map((h) => cellText(h)).filter(Boolean).slice(0, 40);
  if (kind !== 'main' && kind !== 'task' && kind !== 'drill') throw badRequest('Unknown sheet kind.');
  try {
    if (kind === 'main') {
      const { planMainSheetImport } = await import('@/core');
      const plan = planMainSheetImport(values, () => '', [], 1, '');
      return { ok: true, rows, header, summary: `${plan.configs.length} compan${plan.configs.length === 1 ? 'y' : 'ies'} found${plan.skipped.length ? `, ${plan.skipped.length} row(s) skipped` : ''}.` };
    }
    if (kind === 'drill') {
      const { parsePrepSheet, userMatcher } = await import('./prep');
      const p = parsePrepSheet(values);
      const who = await userMatcher();
      const unknown = Array.from(new Set(p.rows.flatMap((r) => who.unknown(r.v.prepBy))));
      return { ok: true, rows, header, summary: `${p.rows.length} interview row(s) found; ${p.rows.filter((r) => r.v.prepBy).length} have "Prep given by".`, unknownMentors: unknown.slice(0, 12), warnings: p.warnings.slice(0, 5) };
    }
    const { parseTaskSheet } = await import('./tasks');
    const p = parseTaskSheet(values);
    const users = (await q(`select lower(email) as email, lower(name) as name, aliases from psm_tracker.users where active = true`)).rows;
    const known = new Set(users.flatMap((u) => [u.email, u.name, ...parseAliases(u.aliases).map((a) => a.toLowerCase())]));
    const unknown = Array.from(new Set(p.tasks.map((t) => t.values.psm).filter((n) => n && !known.has(n.toLowerCase()))));
    return { ok: true, rows, header, summary: `${p.tasks.length} task row(s) found.`, unknownMentors: unknown, warnings: p.warnings.slice(0, 5) };
  } catch (e: any) {
    return { ok: false, rows, header, error: e?.message ?? String(e) };
  }
}

export async function runAssignmentImport(caller: Caller, onlyMentor = '') {
  requireAdmin(caller);
  const id = await getSetting(S.ASSIGNMENT_SHEET_ID);
  if (!id) throw badRequest('Set the assignment sheet link in Settings first.');
  const src = sheetSource();
  let tab = await getSetting(S.ASSIGNMENT_SHEET_TAB);
  if (!tab) tab = (await src.tabs(id))[0]?.title ?? '';
  return importAssignments(caller, await src.values(id, tab), onlyMentor);
}

/** Which Main-sheet rows are being watched (CRP Month window), and which are still waiting for a Company Sheet Link. */
export async function companyWatch(caller: Caller) {
  requireAdmin(caller);
  const from = (await getSetting(S.COMPANY_FROM_MONTH)) || 'Dec';
  const mainId = await getSetting(S.MAIN_SPREADSHEET_ID), tab = await getSetting(S.MAIN_SHEET_NAME);
  if (!mainId || !tab) return { from, rows: [], error: 'Set the Main Spreadsheet in Settings first.' };
  try {
    const src = await withAccountFallback(sheetSource());
    const values = await src.values(mainId, tab);
    const links = await src.hyperlinks(mainId, tab).catch(() => [] as string[][]);
    const norm = (v: unknown) => cellText(v).toLowerCase().replace(/\s+/g, ' ');
    const hr = values.findIndex((r) => r.some((c) => norm(c) === 'company name'));
    if (hr < 0) return { from, rows: [], error: 'The Main Spreadsheet has no "Company Name" header row.' };
    const col = (...n: string[]) => values[hr].findIndex((c) => n.includes(norm(c)));
    const C = { name: col('company name'), role: col('role', 'job role', 'designation'), month: col('crp month'), link: col('company sheet link', 'company sheet') };
    const mine = (await q(`select spreadsheet_id, count(*)::int as n, bool_or(enabled) as on_ from psm_tracker.companies where created_by = 'company-sheet-sync' group by 1`)).rows;
    const rows: any[] = [];
    for (let i = hr + 1; i < values.length; i++) {
      const r = values[i];
      if (!cellText(r[C.name]) || !monthInWindow(r[C.month], from)) continue;
      const text = cellText(r[C.link]);
      const id = parseSheetLink(/spreadsheets\/d\//.test(text) ? text : (links[i]?.[C.link] || text)).id;
      const tabs = mine.find((x) => x.spreadsheet_id === id)?.n ?? 0;
      rows.push({ name: cellText(r[C.name]), role: C.role >= 0 ? cellText(r[C.role]) : '', month: cellText(r[C.month]), hasLink: !!id, tabs });
    }
    return { from, rows };
  } catch (e: any) { return { from, rows: [], error: e?.message ?? String(e) }; }
}

export async function runMainImport(caller: Caller) {
  requireAdmin(caller);
  const r = await syncCompanySheets(await withAccountFallback(sheetSource()), true);
  return { message: r.lines[0] ?? 'No new company sheets or tabs found.', errors: r.errors };
}

export async function poolAudit(caller: Caller, limit = 200) {
  requireAdmin(caller);
  const r = await q(
    `select a.action, a.changed_by, a.changed_at, a.before_json, a.after_json, c.name, c.code
       from psm_tracker.pool_audit a left join psm_tracker.candidates c on c.id = a.candidate_id
      order by a.id desc limit ${Math.min(Math.max(1, limit), 1000)}`);
  const parse = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);
  return r.rows.map((a) => ({ action: a.action, by: a.changed_by, at: new Date(a.changed_at).toISOString(), candidate: a.name, code: a.code,
    before: parse(a.before_json), after: parse(a.after_json) }));
}

export const nowIst = () => formatTimestamp();
