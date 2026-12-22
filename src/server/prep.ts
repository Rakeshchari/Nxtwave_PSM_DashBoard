/**
 * Phase 3 — interview prep from the "Edge Team drill down" tab of the PSM sheet.
 *
 *  1. ISEs add a row per interview (candidate, company, date, round…) and pick a PSM in "Prep given by".
 *  2. The portal reads the tab. The first read is history (nothing notified). After that, every PSM named in "Prep given by"
 *     on a row — new, or an old row that is assigned later — is notified ONCE (event id PREP:<row>@<born>:<email>).
 *     Rows whose prep is already marked given are never notified.
 *  3. The PSM records the prep in the portal (Prep Given, Prep given by, Prep Date, Prep Time, Prep Document, Remarks) and,
 *     when needed, the drilldown call and RSA call details. "Update the sheet" writes exactly the cells that were filled in
 *     to that row. The row is found again at write time (identity = candidate + mobile + company), so sorting is safe.
 *     If writing is not possible yet the submission stays PENDING and is retried on every check.
 */
import crypto from 'node:crypto';
import { cellText, formatTimestamp, normalizeMobile, type Caller, type Values } from '@/core';
import { q } from './db';
import { badRequest, notFound } from './errors';
import { S, getSetting, setSetting } from './settings';
import { accountWriter, type AccountSheetWriter } from './google-account';
import { SheetAccessError, sheetSource, type CellWrite, type SheetSource, type Tab } from './sheets';
import { parseSheetDate, taskSheet } from './tasks';

// ------------------------------------------------------------------ layout

interface Spec { names: string[]; nth?: number }
const spec = (names: string[], nth = 0): Spec => ({ names, nth });
export const PREP_COLUMNS = {
  dateOfEntry: spec(['date of entry']), interviewDate: spec(['interview date']), interviewTime: spec(['interview timings', 'interview timing', 'interview time']),
  pc: spec(['pc']), product: spec(['product']), jobId: spec(['job id']), company: spec(['company name']), candidate: spec(['candidate name']),
  mobile: spec(['candidate mobile no', 'candidate mobile', 'candidate mobile number', 'mobile']), resume: spec(['candidate resume']),
  round: spec(['round category']), za: spec(['za']), status: spec(["candidate's status", 'candidates status', 'candidate status']),
  prepGiven: spec(['prep given']), prepBy: spec(['prep given by']), prepDate: spec(['prep date']), prepTime: spec(['prep time']),
  prepDoc: spec(['prep document']), prepRemarks: spec(['remarks'], 0),
  hubspot: spec(['hubspot link']), mode: spec(['company interview mode']), meeting: spec(['meeting link']),
  recording: spec(['interview recording link']), transcript: spec(['transcript link']),
  ddLink: spec(['drilldown link']), ddDoneAt: spec(['completion date & time', 'completion date and time']), ddBy: spec(['drilldown by']),
  ddCallRemarks: spec(['call remarks']), ddRemarks: spec(['remarks'], 1),
  rsaBy: spec(['rsa call by']), rsaCallRemarks: spec(['call remarks on rsa']), rsaRemarks: spec(['rsa remarks']), links: spec(['links']),
} as const;
export type PrepField = keyof typeof PREP_COLUMNS;

/** What a PSM may fill in, per group. Nothing else is ever written. */
export const PREP_GROUPS = {
  prep: ['prepGiven', 'prepBy', 'prepDate', 'prepTime', 'prepDoc', 'prepRemarks'],
  drilldown: ['ddLink', 'ddDoneAt', 'ddBy', 'ddCallRemarks', 'ddRemarks'],
  rsa: ['rsaBy', 'rsaCallRemarks', 'rsaRemarks', 'links'],
} as const satisfies Record<string, readonly PrepField[]>;
export const EDITABLE: PrepField[] = [...PREP_GROUPS.prep, ...PREP_GROUPS.drilldown, ...PREP_GROUPS.rsa];
/** The dropdown of the "Prep Given" column in the sheet. */
export const PREP_GIVEN_OPTIONS = ['Yes', 'Missed', 'Candidate was busy', 'DNP', 'Not informed to PSM priorly', 'duplicate entry', 'Not needed', 'Rescheduled', 'Cancled'];

const norm = (h: unknown) => cellText(h).toLowerCase().replace(/\s+/g, ' ').replace(/\s*&\s*/g, ' & ').trim();

export interface PrepRow { key: string; row: number; v: Record<PrepField, string> }
export interface ParsedPrep { headerRow: number; cols: Partial<Record<PrepField, number>>; rows: PrepRow[]; warnings: string[] }

export const prepKeyForRow = (row: number) => 'P:' + row;

export function parsePrepSheet(values: Values): ParsedPrep {
  let headerRow = -1;
  let cols: Partial<Record<PrepField, number>> = {};
  for (let r = 0; r < Math.min(values.length, 10); r++) {
    const h = (values[r] ?? []).map(norm);
    const found: Partial<Record<PrepField, number>> = {};
    for (const f of Object.keys(PREP_COLUMNS) as PrepField[]) {
      const { names, nth = 0 } = PREP_COLUMNS[f];
      let seen = 0;
      for (let i = 0; i < h.length; i++) if (names.includes(h[i]) && seen++ === nth) { found[f] = i; break; }
    }
    if (found.company !== undefined && found.prepBy !== undefined) { headerRow = r; cols = found; break; }
  }
  if (headerRow < 0) throw new Error('Drill-down tab: no header row with both "Company Name" and "Prep given by" in the first 10 rows.');
  const warnings: string[] = [];
  const missing = EDITABLE.filter((f) => cols[f] === undefined);
  if (missing.length) warnings.push(`Columns not found (cannot be updated from the portal): ${missing.join(', ')}`);
  const rows: PrepRow[] = [];
  for (let r = headerRow + 1; r < values.length; r++) {
    const raw = values[r] ?? [];
    const v = {} as Record<PrepField, string>;
    for (const f of Object.keys(PREP_COLUMNS) as PrepField[]) v[f] = cols[f] !== undefined ? cellText(raw[cols[f]!]) : '';
    if (!v.company && !v.candidate && !v.mobile) continue; // spacer / pre-formatted empty row
    rows.push({ key: prepKeyForRow(r + 1), row: r + 1, v });
  }
  return { headerRow, cols, rows, warnings };
}

// ------------------------------------------------------------------ dates & names

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "Dec 4, 2026", "04-12-2026", "2026-12-04", "4 Dec 2026" → epoch ms (start of that day, IST); null when unreadable. */
export function parseInterviewDate(text: string): number | null {
  const t = cellText(text);
  if (!t) return null;
  let m = t.match(/^([A-Za-z]{3,})\.?\s*(\d{1,2})(?:st|nd|rd|th)?\s*,?\s*(\d{4})/);
  if (m) {
    const mo = MON.indexOf(m[1].slice(0, 3).toLowerCase());
    if (mo >= 0) return Date.UTC(+m[3], mo, +m[2]) - 330 * 60_000;
  }
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) { // the prep columns show dd-mm-yyyy
    const a = +m[1], b = +m[2];
    const [d, mo] = a > 12 ? [a, b] : b > 12 ? [b, a] : [a, b];
    return Date.UTC(+m[3], mo - 1, d) - 330 * 60_000;
  }
  const ms = parseSheetDate(t);
  return ms === null ? null : ms - (23 * 3600 + 59 * 60 + 59) * 1000;
}

const SHEET_EPOCH = Date.UTC(1899, 11, 30);
/** "2026-12-04" or "04-12-2026" → the sheet's date serial number (days since 1899-12-30). */
export function dateSerial(text: string): number | null {
  const t = cellText(text);
  let y = 0, mo = 0, d = 0, m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return Math.round((Date.UTC(y, mo - 1, d) - SHEET_EPOCH) / 86_400_000);
}
/** "18:05", "6:05 PM" → fraction of a day. */
export function timeFraction(text: string): number | null {
  const m = cellText(text).match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?$/i);
  if (!m) return null;
  let h = +m[1]; const mi = +m[2];
  if (m[3]) { const pm = /p/i.test(m[3]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  if (h > 23 || mi > 59) return null;
  return (h * 60 + mi) / 1440;
}
export const showDate = (iso: string) => { const m = cellText(iso).match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : cellText(iso); };
export const showTime = (t: string) => {
  const f = timeFraction(t);
  if (f === null) return cellText(t);
  const mins = Math.round(f * 1440), h = Math.floor(mins / 60) % 24, mi = mins % 60;
  return `${h % 12 || 12}:${String(mi).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
};
/** Sheet text → the value of an <input type=date> / <input type=time>. */
export const toDateInput = (t: string) => { const s = dateSerial(t); return s === null ? '' : new Date(SHEET_EPOCH + s * 86_400_000).toISOString().slice(0, 10); };
export const toTimeInput = (t: string) => { const f = timeFraction(t); if (f === null) return ''; const m = Math.round(f * 1440); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
/** Now, IST wall clock, in the same style the "Completion Date & Time" picker writes ("8-12-2026 2:05PM"). */
export function nowDoneAt(): string {
  const d = new Date(Date.now() + 330 * 60_000);
  const h = d.getUTCHours();
  return `${d.getUTCDate()}-${d.getUTCMonth() + 1}-${d.getUTCFullYear()} ${((h + 11) % 12) + 1}:${String(d.getUTCMinutes()).padStart(2, '0')}${h >= 12 ? 'PM' : 'AM'}`;
}

/** Matches the names in a "Prep given by" cell ("RAKESH", "RAKESH, GAURAV", "Faraaz & Kasif") to portal users. */
export async function userMatcher() {
  const users = (await q(`select email, name, aliases from psm_tracker.users where active = true order by email`)).rows;
  const byName = new Map<string, { email: string; name: string }>();
  for (const u of users) {
    const who = { email: String(u.email), name: cellText(u.name) };
    byName.set(who.email.toLowerCase(), who); byName.set(who.name.toLowerCase(), who);
    String(u.aliases ?? '').split(/[,;\n]/).map((a) => a.trim().toLowerCase()).filter(Boolean).forEach((a) => { if (!byName.has(a)) byName.set(a, who); });
  }
  const key = crypto.createHash('sha1').update(users.map((u) => `${u.email}=${cellText(u.name).toLowerCase()}|${cellText(u.aliases).toLowerCase()}`).join(',')).digest('hex').slice(0, 12);
  const split = (cell: string) => cellText(cell).split(/\s*(?:,|;|&|\/|\band\b|\+)\s*/i).map((x) => x.trim()).filter(Boolean);
  return {
    key,
    emails(cell: string): string[] { return Array.from(new Set(split(cell).map((n) => byName.get(n.toLowerCase())?.email).filter(Boolean) as string[])); },
    unknown(cell: string): string[] { return split(cell).filter((n) => !byName.has(n.toLowerCase())); },
    /** Normalised text for the sheet: known people as UPPERCASE names ("RAKESH, GAURAV"), unknown names kept uppercase. */
    canonical(cell: string): string { return split(cell).map((n) => (byName.get(n.toLowerCase())?.name ?? n).toUpperCase()).join(', '); },
    names: Array.from(new Set(users.map((u) => cellText(u.name).toUpperCase()))),
  };
}
const csv = (list: string[]) => (list.length ? ',' + list.join(',') + ',' : ',');
const unCsv = (t: string) => String(t ?? '').split(',').filter(Boolean);

// ------------------------------------------------------------------ settings & writer

export const DEFAULT_DRILL_TAB = 'Edge Team drill down';
export async function drillTarget() {
  return { id: (await taskSheet()).id, tab: (await getSetting(S.DRILL_TAB)) || DEFAULT_DRILL_TAB };
}
interface PrepWriter {
  readonly accountEmail: string; tabs(id: string): Promise<Tab[]>; values(id: string, tab: string): Promise<Values>;
  write(id: string, tab: string, cells: { row: number; col: number; kind: 'text' | 'date' | 'time'; value: string | number }[]): Promise<void>;
}
export async function prepWriter(src: SheetSource = sheetSource()): Promise<PrepWriter | null> {
  const acc: AccountSheetWriter | null = await accountWriter();
  if (acc) return { accountEmail: acc.accountEmail, tabs: (i) => acc.tabs(i), values: (i, t) => acc.values(i, t), write: (i, t, c) => acc.writeTyped(i, t, c) };
  if (src.canWrite) {
    return {
      accountEmail: src.accountEmail, tabs: (i) => src.tabs(i), values: (i, t) => src.values(i, t),
      write: (i, t, c) => src.writeCells(i, t, c.map((x): CellWrite => ({ row: x.row, col: x.col, value: x.kind === 'text' ? String(x.value) : String(x.value) }))),
    };
  }
  return null;
}
const NO_WRITER = 'Waiting for sheet access: connect a Google account that can edit the PSM sheet (Admin → Settings & imports). Saved updates are written automatically once it is connected.';

// ------------------------------------------------------------------ sync (called from runSync, inside the lease)

export interface PrepSyncResult { read: boolean; rows: number; added: number; notified: number; unmatched: string[]; warnings: string[]; writes: number; error?: string }

const hashOf = (v: Record<string, string>) => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);
const messageFor = (v: Record<PrepField, string>) => {
  const when = [v.interviewDate, v.interviewTime].filter(Boolean).join(' ');
  return `Prep request: ${v.candidate || 'a candidate'}${v.mobile ? ` (${v.mobile})` : ''} · ${v.company || 'company'}${v.round ? ` — ${v.round}` : ''}${when ? ` on ${when}` : ''}${v.za ? ` · rounds: ${v.za}` : ''}${v.status ? ` · status: ${v.status}` : ''}`;
};

export async function syncPrep(src: SheetSource = sheetSource(), force = false): Promise<PrepSyncResult> {
  const out: PrepSyncResult = { read: false, rows: 0, added: 0, notified: 0, unmatched: [], warnings: [], writes: 0 };
  const { id, tab } = await drillTarget();
  if (!id) return out;
  try {
    const who = await userMatcher();
    const modified = (await src.modifiedAt(id)) + '|' + who.key;
    const pending = (await q(`select count(*)::int as n from psm_tracker.prep_rows where write_status = 'PENDING'`)).rows[0].n;
    if (pending && (await prepWriter(src))) out.writes = await retryPendingPrep(src);
    if (!force && !out.writes && modified === (await getSetting(S.DRILL_MODIFIED))) return out;

    const tabs = await src.tabs(id);
    if (!tabs.some((t) => t.title === tab)) throw new SheetAccessError(`Tab "${tab}" not found in the PSM sheet. Tabs: ${tabs.map((t) => t.title).join(', ')} — choose the drill-down tab in Settings.`);
    const parsed = parsePrepSheet(await src.values(id, tab));
    out.read = true; out.rows = parsed.rows.length; out.warnings = parsed.warnings;
    const now = formatTimestamp();
    const baseline = (await getSetting(S.DRILL_BASELINE)) !== '1';
    const existing = new Map((await q(`select row_key, row_hash, candidate_name, mobile, company_name, notified_emails, first_seen_at, present, interview_ms from psm_tracker.prep_rows`)).rows.map((r) => [r.row_key, r]));
    const maxRow = parsed.rows.length ? Math.max(...parsed.rows.map((r) => r.row)) : parsed.headerRow + 1;
    let last = Number(await getSetting(S.DRILL_LAST_ROW)) || 0;
    if (maxRow < last) last = maxRow;
    const seen = new Set<string>();
    const inserts: unknown[][] = [];
    const sameIdentity = (e: any, v: Record<PrepField, string>) => {
      const low = (x: unknown) => cellText(x).toLowerCase();
      // A field that was still blank when the row was first seen (the ISE types the row cell by cell) being filled in is an edit,
      // not a moved row. Only a filled field that changes to something else means the rows were shifted.
      const filled = (before: string, after: string) => before === '' || before === after;
      return filled(low(e.company_name), low(v.company)) && filled(low(e.candidate_name), low(v.candidate))
        && filled(cellText(e.mobile), cellText(normalizeMobile(v.mobile).value || v.mobile));
    };

    for (const r of parsed.rows) {
      const v = r.v;
      const mobile = normalizeMobile(v.mobile).value || cellText(v.mobile);
      let prev = existing.get(r.key);
      if (prev && !sameIdentity(prev, v)) {
        // whoever is really at this row now must never be silently dropped (this used to happen whenever rows were
        // inserted/removed in the middle of the sheet, not just appended at the bottom): adopt it as a fresh row.
        // A pure re-sort of the same candidate can cost one duplicate "assigned" notice — better than going unseen.
        out.warnings.push(`Row ${r.row} now shows another candidate than before — rows were moved; re-read as new.`);
        await q(`delete from psm_tracker.prep_rows where row_key = $1`, [r.key]); existing.delete(r.key); prev = undefined;
      }
      seen.add(r.key);
      const emails = who.emails(v.prepBy);
      who.unknown(v.prepBy).forEach((n) => out.unmatched.push(`${v.company || 'row ' + r.row}: "${n}"`));
      const hash = hashOf(v);
      const cols = {
        sheet_row: r.row, present: true, row_hash: hash, fields_json: JSON.stringify(v), candidate_name: v.candidate, mobile, company_name: v.company,
        interview_ms: parseInterviewDate(v.interviewDate), prep_given: v.prepGiven, prep_by: v.prepBy, assigned_emails: csv(emails), updated_at: now,
      };
      let notified = prev ? unCsv(prev.notified_emails) : [];
      let ins: unknown[] | null = null;
      if (!prev) {
        // first read = history: everything already assigned counts as notified
        notified = baseline ? emails : [];
        ins = [r.key, baseline, csv(notified), now, ...Object.values(cols)];
        inserts.push(ins); // inserted in batches below (the first read has ~2000 rows)
        if (!baseline) out.added++;
      } else if (prev.row_hash !== hash || !prev.present) {
        const keys = Object.keys(cols);
        await q(`update psm_tracker.prep_rows set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where row_key = $1`, [r.key, ...Object.values(cols)]);
      }
      // interview date moved on a row already told about: notify everyone already told, with the new date,
      // however far out it is — a reschedule must never be mistaken for the one-time "assigned" notification.
      const prevMs = prev && prev.interview_ms !== null && prev.interview_ms !== undefined ? Number(prev.interview_ms) : null;
      if (!baseline && prev && !cellText(v.prepGiven) && cols.interview_ms !== null && cols.interview_ms !== prevMs) {
        for (const email of notified) if (await notifyReschedule(r.key, email, v, now, cols.interview_ms)) out.notified++;
      }
      if (!baseline && !cellText(v.prepGiven)) {
        const fresh = emails.filter((e) => !notified.includes(e));
        for (const email of fresh) if (await notifyPrep(r.key, email, v, now, prev ? String(prev.first_seen_at) : now)) out.notified++;
        if (fresh.length && ins) ins[2] = csv([...notified, ...fresh]);
        else if (fresh.length) await q(`update psm_tracker.prep_rows set notified_emails = $2 where row_key = $1`, [r.key, csv([...notified, ...fresh])]);
      } else if (!baseline && emails.some((e) => !notified.includes(e))) {
        // prep already marked given: remember the assignment without notifying
        if (ins) ins[2] = csv(Array.from(new Set([...notified, ...emails])));
        else await q(`update psm_tracker.prep_rows set notified_emails = $2 where row_key = $1`, [r.key, csv(Array.from(new Set([...notified, ...emails])))]);
      }
    }
    const INSERT_COLS = ['row_key', 'baseline', 'notified_emails', 'first_seen_at', 'sheet_row', 'present', 'row_hash', 'fields_json', 'candidate_name', 'mobile', 'company_name', 'interview_ms', 'prep_given', 'prep_by', 'assigned_emails', 'updated_at'];
    for (let i = 0; i < inserts.length; i += 100) {
      const chunk = inserts.slice(i, i + 100);
      await q(`insert into psm_tracker.prep_rows (${INSERT_COLS.join(', ')}) values ${chunk.map((_, j) => `(${INSERT_COLS.map((__, k) => '$' + (j * INSERT_COLS.length + k + 1)).join(', ')})`).join(', ')} on conflict (row_key) do nothing`, chunk.flat());
    }
    for (const k of existing.keys()) if (!seen.has(k)) await q(`update psm_tracker.prep_rows set present = false where row_key = $1 and present = true`, [k]);
    await setSetting(S.DRILL_LAST_ROW, String(Math.max(last, maxRow)));
    if (baseline) await setSetting(S.DRILL_BASELINE, '1');
    await setSetting(S.DRILL_MODIFIED, modified);
    await setSetting(S.DRILL_LAST_READ, now);
    await setSetting(S.DRILL_LAST_ERROR, '');
  } catch (e: any) {
    out.error = e?.message ?? String(e);
    await setSetting(S.DRILL_LAST_ERROR, `${formatTimestamp()} ${out.error}`);
    await setSetting(S.DRILL_MODIFIED, ''); // re-read on the next check
  }
  return out;
}

async function notifyPrep(key: string, email: string, v: Record<PrepField, string>, now: string, born: string): Promise<boolean> {
  const eventId = `PREP:${key}@${born.replace(/\D/g, '')}:${email}`;
  const id = 'PN-' + crypto.createHash('sha1').update(eventId).digest('hex').slice(0, 14);
  const r = await q(
    `insert into psm_tracker.notifications (id, event_id, psm_email, assigned_psm, candidate_code, candidate_name, mobile, company_name, role,
       stage_name, previous_status, new_status, message, type, created_at, read_at)
     values ($1, $2, $3, $4, '', $5, $6, $7, '', $8, '', $9, $10, 'PREP_ASSIGNED', $11, '')
     on conflict (event_id) do nothing returning id`,
    [id, eventId, email, v.prepBy, v.candidate, normalizeMobile(v.mobile).value || v.mobile, v.company, v.round || 'Interview prep', v.status, messageFor(v), now]);
  return r.rows.length > 0;
}

/** A separate event id per (row, new date, PSM): the same row rescheduling twice must notify twice, not dedup against itself. */
async function notifyReschedule(key: string, email: string, v: Record<PrepField, string>, now: string, newMs: number): Promise<boolean> {
  const eventId = `PREP_RESCHED:${key}@${newMs}:${email}`;
  const id = 'PN-' + crypto.createHash('sha1').update(eventId).digest('hex').slice(0, 14);
  const when = [v.interviewDate, v.interviewTime].filter(Boolean).join(', ');
  const message = `Interview date changed: ${v.candidate || 'a candidate'}${v.mobile ? ` (${v.mobile})` : ''} · ${v.company || 'company'}${v.round ? ` — ${v.round}` : ''} — now scheduled ${when || '(see the sheet)'}.`;
  const r = await q(
    `insert into psm_tracker.notifications (id, event_id, psm_email, assigned_psm, candidate_code, candidate_name, mobile, company_name, role,
       stage_name, previous_status, new_status, message, type, created_at, read_at)
     values ($1, $2, $3, $4, '', $5, $6, $7, '', $8, '', $9, $10, 'PREP_RESCHEDULED', $11, '')
     on conflict (event_id) do nothing returning id`,
    [id, eventId, email, v.prepBy, v.candidate, normalizeMobile(v.mobile).value || v.mobile, v.company, v.round || 'Interview prep', v.status, message, now]);
  return r.rows.length > 0;
}

// ------------------------------------------------------------------ read

const DAY = 86_400_000;

function shape(t: any, canWrite: boolean) {
  let f: Record<PrepField, string> = {} as any;
  try { f = JSON.parse(t.fields_json || '{}'); } catch { /* ignore */ }
  let sub: Record<string, string> = {};
  try { sub = JSON.parse(t.sub_json || '{}'); } catch { /* ignore */ }
  const pending = t.write_status === 'PENDING' || t.write_status === 'FAILED';
  const cur = (k: PrepField) => (pending && k in sub ? sub[k] : f[k] ?? '');
  return {
    key: t.row_key, row: t.sheet_row, present: t.present, baseline: t.baseline, interviewMs: t.interview_ms === null ? null : Number(t.interview_ms),
    candidate: f.candidate ?? '', mobile: t.mobile, company: f.company ?? '', jobId: f.jobId ?? '', product: f.product ?? '', pc: f.pc ?? '',
    interviewDate: f.interviewDate ?? '', interviewTime: f.interviewTime ?? '', round: f.round ?? '', za: f.za ?? '', status: f.status ?? '',
    resume: f.resume ?? '', hubspot: f.hubspot ?? '', mode: f.mode ?? '', meeting: f.meeting ?? '', recording: f.recording ?? '', transcript: f.transcript ?? '',
    dateOfEntry: f.dateOfEntry ?? '',
    values: Object.fromEntries(EDITABLE.map((k) => [k, cur(k)])) as Record<PrepField, string>,
    form: { prepDate: toDateInput(cur('prepDate')), prepTime: toTimeInput(cur('prepTime')) },
    prepGiven: cur('prepGiven'), prepBy: cur('prepBy'), assignedEmails: unCsv(t.assigned_emails),
    submission: t.submitted_at ? { fields: sub, by: t.submitted_by, at: t.submitted_at } : null,
    write: { status: t.write_status, error: t.write_error, at: t.written_at, attempts: t.write_attempts, possible: canWrite },
    firstSeenAt: t.first_seen_at,
  };
}
export type PrepView = ReturnType<typeof shape>;

/** Open = assigned, prep not marked, interview not long past. */
export const isOpen = (p: { prepGiven: string; interviewMs: number | null; baseline?: boolean }, now = Date.now()) =>
  !cellText(p.prepGiven) && (p.interviewMs === null ? !p.baseline : p.interviewMs >= now - 2 * DAY); // an unreadable date on an old row is history

export async function listPrep(caller: Caller, opts: { viewAs?: string | null; total?: boolean } = {}) {
  // "Total": every interview, not just the ones assigned to me — to browse and pick up someone else's candidate.
  const scope = opts.total ? null : caller.role === 'ADMIN' ? (opts.viewAs ? opts.viewAs.toLowerCase() : null) : caller.email;
  const [r, w, { id, tab }, who, lastRead, lastError] = await Promise.all([
    q(`select * from psm_tracker.prep_rows where present = true ${opts.total ? '' : scope === null ? `and assigned_emails <> ','` : `and assigned_emails like $1`} order by interview_ms desc nulls last, sheet_row desc limit 1500`,
      scope === null || opts.total ? [] : [`%,${scope},%`]),
    prepWriter(), drillTarget(), userMatcher(), getSetting(S.DRILL_LAST_READ), getSetting(S.DRILL_LAST_ERROR),
  ]);
  const rows = r.rows.map((t) => shape(t, !!w));
  const open = rows.filter((x) => isOpen(x));
  return {
    rows, scope, counts: { open: open.length, done: rows.filter((x) => cellText(x.prepGiven)).length, all: rows.length },
    options: { prepGiven: PREP_GIVEN_OPTIONS, psmNames: who.names },
    sheet: { configured: !!id, link: id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : '', tab, canWrite: !!w, writeAccount: w?.accountEmail ?? '',
      lastRead, lastError },
  };
}

/**
 * All RSA rows for the standalone "RSA" tab — not scoped to a PSM (the RSA callers work across every
 * company), latest interview first. Search (by candidate/company/mobile) is done client-side on this list.
 */
export async function listRsa() {
  const r = await q(`select * from psm_tracker.prep_rows where present = true order by interview_ms desc nulls last, sheet_row desc limit 2000`);
  const w = await prepWriter();
  const rows = r.rows.map((t) => {
    const v = shape(t, !!w);
    return {
      key: v.key, row: v.row, candidate: v.candidate, mobile: v.mobile, company: v.company, round: v.round,
      interviewDate: v.interviewDate, interviewTime: v.interviewTime,
      rsaBy: v.values.rsaBy, rsaCallRemarks: v.values.rsaCallRemarks, rsaRemarks: v.values.rsaRemarks, links: v.values.links,
      write: v.write,
    };
  });
  return { rows, sheet: { configured: !!w, writeAccount: w?.accountEmail ?? '' } };
}

/** Only the RSA group may be written through this endpoint, whoever the caller is (see submitPrep's `trusted`). */
export async function submitRsa(caller: Caller, key: string, body: Record<string, unknown>, src: SheetSource = sheetSource()) {
  const rsaBody: Record<string, unknown> = {};
  for (const k of PREP_GROUPS.rsa) if (k in (body ?? {})) rsaBody[k] = (body as any)[k];
  if (!Object.keys(rsaBody).length) throw badRequest('Nothing to update.');
  return submitPrep(caller, key, rsaBody, src, { trusted: true });
}

/** Any signed-in PSM may open and submit any interview row by key (same as RSA, not scoped to who it is assigned to) —
 * the Prep list itself defaults to "mine", with "Total" to browse and pick up someone else's candidate. */
export async function loadRow(caller: Caller, key: string) {
  const t = (await q(`select * from psm_tracker.prep_rows where row_key = $1`, [key])).rows[0];
  if (!t) throw notFound('Prep row not found.');
  return t;
}

export async function getPrep(caller: Caller, key: string) {
  const t = await loadRow(caller, key);
  const audit = await q(`select action, changed_by, changed_at, detail_json from psm_tracker.prep_audit where row_key = $1 order by id desc limit 50`, [key]);
  return {
    row: shape(t, !!(await prepWriter())),
    options: { prepGiven: PREP_GIVEN_OPTIONS, psmNames: (await userMatcher()).names },
    audit: audit.rows.map((a) => { let d = {}; try { d = JSON.parse(a.detail_json); } catch { /* ignore */ } return { action: a.action, by: a.changed_by, at: a.changed_at, detail: d }; }),
  };
}

export async function prepSummary(scope: string | null) {
  const r = await q(
    `select prep_given, interview_ms, write_status, baseline from psm_tracker.prep_rows where present = true ${scope === null ? `and assigned_emails <> ','` : `and assigned_emails like $1`}`,
    scope === null ? [] : [`%,${scope},%`]);
  const s = { total: 0, open: 0, pendingWrites: 0 };
  for (const t of r.rows) {
    s.total++;
    if (t.write_status === 'PENDING' || t.write_status === 'FAILED') s.pendingWrites++;
    if (isOpen({ prepGiven: t.prep_given, interviewMs: t.interview_ms === null ? null : Number(t.interview_ms), baseline: t.baseline })) s.open++;
  }
  return s;
}

// ------------------------------------------------------------------ submit & write back

const MAX: Partial<Record<PrepField, number>> = { prepRemarks: 5000, ddRemarks: 5000, ddCallRemarks: 2000, rsaRemarks: 5000, rsaCallRemarks: 2000 };

/** Only known, editable fields; values trimmed, checked and put in the sheet's own formats. */
export async function cleanSubmission(body: Record<string, unknown>): Promise<Record<string, string>> {
  const who = await userMatcher();
  const out: Record<string, string> = {};
  for (const k of EDITABLE) {
    if (!(k in body)) continue;
    const raw = cellText(body[k]).slice(0, MAX[k] ?? 500);
    if (k === 'prepGiven') {
      if (raw) {
        const hit = PREP_GIVEN_OPTIONS.find((o) => o.toLowerCase() === raw.toLowerCase());
        if (!hit) throw badRequest(`"Prep Given" must be one of: ${PREP_GIVEN_OPTIONS.join(', ')}.`);
        out[k] = hit;
      } else out[k] = '';
    } else if (k === 'prepBy' || k === 'rsaBy' || k === 'ddBy') {
      out[k] = k === 'prepBy' ? who.canonical(raw) : raw;
    } else if (k === 'prepDate') {
      if (raw && dateSerial(raw) === null) throw badRequest('Prep date is not a valid date.');
      out[k] = raw ? showDate(toDateInput(raw)) : '';
    } else if (k === 'prepTime') {
      if (raw && timeFraction(raw) === null) throw badRequest('Prep time is not a valid time.');
      out[k] = raw ? showTime(raw) : '';
    } else out[k] = raw;
  }
  if (!Object.keys(out).length) throw badRequest('Nothing to update.');
  return out;
}

/** `trusted`: the caller was already checked by the module that asks (e.g. the company PSM adding a drill-down link). */
export async function submitPrep(caller: Caller, key: string, body: Record<string, unknown>, src: SheetSource = sheetSource(), opts: { trusted?: boolean } = {}) {
  const t = opts.trusted ? (await q(`select * from psm_tracker.prep_rows where row_key = $1`, [key])).rows[0] : await loadRow(caller, key);
  if (!t) throw notFound('Prep row not found.');
  const sub = await cleanSubmission(body);
  let f: Record<string, string> = {};
  try { f = JSON.parse(t.fields_json || '{}'); } catch { /* ignore */ }
  // a drill-down detail was given but no completion time yet: stamp it now instead of leaving the column blank
  if (!('ddDoneAt' in sub) && !cellText(f.ddDoneAt) && PREP_GROUPS.drilldown.some((k) => k !== 'ddDoneAt' && sub[k])) sub.ddDoneAt = nowDoneAt();
  // someone picked up a candidate nobody had claimed yet: credit them as who gave the prep, instead of leaving it blank
  if (!opts.trusted && !('prepBy' in sub) && !cellText(f.prepBy)) sub.prepBy = (await userMatcher()).canonical(caller.name);
  const changed = Object.fromEntries(Object.entries(sub).filter(([k, v]) => cellText(f[k]) !== v));
  const now = formatTimestamp();
  await q(`update psm_tracker.prep_rows set sub_json = $2, submitted_by = $3, submitted_at = $4, write_status = 'PENDING', write_error = '', write_attempts = 0 where row_key = $1`,
    [key, JSON.stringify(changed), caller.email, now]);
  await audit(key, 'SUBMIT', caller.email, { fields: changed, before: Object.fromEntries(Object.keys(changed).map((k) => [k, f[k] ?? ''])) });
  if (!Object.keys(changed).length) { // nothing differs from the sheet: done
    await q(`update psm_tracker.prep_rows set write_status = 'WRITTEN', written_at = $2 where row_key = $1`, [key, now]);
  } else await writePrep(key, src);
  if (opts.trusted) return { write: (await q(`select write_status, write_error from psm_tracker.prep_rows where row_key = $1`, [key])).rows[0] };
  return getPrep(caller, key);
}

export async function retryPrepWrite(caller: Caller, key: string, src: SheetSource = sheetSource()) {
  const t = await loadRow(caller, key);
  if (t.write_status !== 'PENDING' && t.write_status !== 'FAILED') throw badRequest('Nothing is waiting to be written for this row.');
  await q(`update psm_tracker.prep_rows set write_status = 'PENDING' where row_key = $1`, [key]);
  await writePrep(key, src);
  return getPrep(caller, key);
}

async function audit(key: string, action: string, by: string, detail: unknown) {
  await q(`insert into psm_tracker.prep_audit (row_key, action, changed_by, changed_at, detail_json) values ($1, $2, $3, $4, $5)`, [key, action, by, formatTimestamp(), JSON.stringify(detail)]);
}

async function retryPendingPrep(src: SheetSource) {
  const r = await q(`select row_key from psm_tracker.prep_rows where write_status = 'PENDING' order by submitted_at limit 50`);
  let n = 0;
  for (const t of r.rows) if (await writePrep(t.row_key, src)) n++;
  return n;
}

/** Writes the stored submission into the sheet. Returns true when written. Never throws. */
export async function writePrep(key: string, src: SheetSource = sheetSource()): Promise<boolean> {
  const t = (await q(`select * from psm_tracker.prep_rows where row_key = $1`, [key])).rows[0];
  if (!t || (t.write_status !== 'PENDING' && t.write_status !== 'FAILED')) return false;
  const fail = async (msg: string, retry: boolean) => {
    const first = t.write_error !== msg;
    await q(`update psm_tracker.prep_rows set write_status = $2, write_error = $3, write_attempts = write_attempts + 1 where row_key = $1`, [key, retry ? 'PENDING' : 'FAILED', msg]);
    if (first) await audit(key, 'WRITE_FAILED', 'system', { error: msg });
    return false;
  };
  const { id, tab } = await drillTarget();
  if (!id) return fail('The PSM sheet is not set (Admin → Settings & imports).', true);
  const w = await prepWriter(src);
  if (!w) return fail(NO_WRITER, true);
  try {
    let sub: Record<string, string> = {};
    try { sub = JSON.parse(t.sub_json || '{}'); } catch { /* ignore */ }
    const parsed = parsePrepSheet(await w.values(id, tab)); // fresh read by the writer: find the row right now
    const low = (x: unknown) => cellText(x).toLowerCase();
    const mob = (x: string) => normalizeMobile(x).value || cellText(x);
    const same = (x: PrepRow) => low(x.v.company) === low(t.company_name) && low(x.v.candidate) === low(t.candidate_name) && mob(x.v.mobile) === cellText(t.mobile);
    let row = parsed.rows.find((x) => x.key === key);
    if (row && !same(row)) row = undefined; // the row number now holds another interview (rows were moved)
    if (!row) {
      let f: Record<string, string> = {};
      try { f = JSON.parse(t.fields_json || '{}'); } catch { /* ignore */ }
      const c = parsed.rows.filter((x) => same(x) && cellText(x.v.interviewDate) === cellText(f.interviewDate) && cellText(x.v.round) === cellText(f.round));
      row = c.length === 1 ? c[0] : undefined;
    }
    if (!row) return fail(`This interview's row (${t.candidate_name || 'candidate'} · ${t.company_name || 'company'}) is no longer in the sheet, or the rows were moved so it can't be told apart.`, false);
    const missing = Object.keys(sub).filter((k) => parsed.cols[k as PrepField] === undefined);
    if (missing.length) return fail(`The sheet has no column for: ${missing.join(', ')}.`, false);
    const cells = Object.entries(sub).map(([k, value]) => {
      const col = parsed.cols[k as PrepField]! + 1;
      if (k === 'prepDate' && value) return { row: row!.row, col, kind: 'date' as const, value: dateSerial(value) ?? 0 };
      if (k === 'prepTime' && value) return { row: row!.row, col, kind: 'time' as const, value: timeFraction(value) ?? 0 };
      return { row: row!.row, col, kind: 'text' as const, value };
    });
    await w.write(id, tab, cells);
    const now = formatTimestamp();
    let f: Record<string, string> = {};
    try { f = JSON.parse(t.fields_json || '{}'); } catch { /* ignore */ }
    const merged = { ...f, ...sub };
    const who = await userMatcher();
    const emails = who.emails(merged.prepBy ?? '');
    // what the portal wrote is not an ISE assignment: nobody is notified for it
    const notified = Array.from(new Set([...unCsv(t.notified_emails), ...emails]));
    await q(
      `update psm_tracker.prep_rows set write_status = 'WRITTEN', write_error = '', written_at = $2, write_attempts = write_attempts + 1, sheet_row = $3,
         fields_json = $4, row_hash = '', prep_given = $5, prep_by = $6, assigned_emails = $7, notified_emails = $8 where row_key = $1`,
      [key, now, row.row, JSON.stringify(merged), merged.prepGiven ?? '', merged.prepBy ?? '', csv(emails), csv(notified)]);
    await audit(key, 'WRITTEN', 'system', { row: row.row, tab, account: w.accountEmail, cells: Object.keys(sub) });
    (src as any).forget?.(id);
    return true;
  } catch (e: any) {
    return fail(e?.message ?? String(e), e instanceof SheetAccessError); // access problems are retried; anything else waits for "Try again"
  }
}
