/**
 * Phase 5 — daily work log ("Day plan").
 *
 * Each PSM logs entries for TODAY in the portal: task type, company, count, a note and a start/end time. The portal keeps
 * ONE row per person per day in the team's day-plan sheet (tab "> 8", columns Date · Start & Finish time · Owner ·
 * Company Name · Agenda · Any other details · Completion Status · Completion Remarks):
 *   - Agenda  : one line per entry ("Mock interview – NK Securities – 3 candidates"), in time order
 *   - Time    : one line per entry with the DURATION of that entry ("1h", "2h"), aligned with the Agenda lines
 *   - Company : the companies of the day, comma separated
 *   - Status / Remarks: written when the PSM presses "Day done"
 * The row of the person+day is found again on every write (rows may be sorted or inserted by hand); if there is none, one is
 * appended at the bottom. Text somebody typed into the cells by hand is kept: the portal only replaces the lines it wrote.
 * Nothing else in the sheet is touched. If writing is not possible (no sheet / no Editor access) the entries are kept
 * and written automatically on a later check.
 */
import crypto from 'node:crypto';
import { cellText, formatTimestamp, parseSheetLink, type Caller } from '@/core';
import { q } from './db';
import { badRequest, forbidden, notFound } from './errors';
import { S, getSetting } from './settings';
import { accountWriter, type TypedWrite } from './google-account';
import { sheetSource, type SheetSource, type Tab } from './sheets';
import { dateSerial } from './prep';
import type { Values } from '@/core';

export const KINDS = ['Mock interview', 'Shortlisting', 'Prep call', 'Screening calls', 'RSA', 'Drilldown call', 'Resume / profile review', 'Other'] as const;
const UNITS: Record<string, [string, string]> = {
  'Mock interview': ['candidate', 'candidates'], 'Prep call': ['candidate', 'candidates'], 'Screening calls': ['call', 'calls'],
  'Drilldown call': ['candidate', 'candidates'], RSA: ['candidate', 'candidates'], 'Resume / profile review': ['candidate', 'candidates'],
};
export const DAY_STATUSES = ['Done', 'Partially done', 'Not done'] as const;
const DATE_PATTERN = 'd"-"mmm"-"yyyy';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ------------------------------------------------------------------ small helpers

export const today = () => formatTimestamp().slice(0, 10); // IST yyyy-mm-dd

export function parseHM(v: unknown): number {
  const m = String(v ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m || +m[1] > 23 || +m[2] > 59) throw badRequest('Enter the time as hours and minutes, e.g. 15:30.');
  return +m[1] * 60 + +m[2];
}
export const showHM = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export function showDuration(min: number): string {
  const h = Math.floor(min / 60), m = min % 60;
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

/** "1-Oct-2026", "2026-10-01", "01-10-2026" or a date serial → "2026-10-01" ('' when it is not a date). */
export function dayOfCell(cell: unknown): string {
  const t = cellText(cell);
  let m: RegExpMatchArray | null;
  if (/^\d{5}$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000).toISOString().slice(0, 10);
  if ((m = t.match(/^(\d{1,2})[-\s/.]+([A-Za-z]{3,})\.?[-\s/.,]+(\d{4})/))) {
    const mo = MON.findIndex((x) => x.toLowerCase() === m![2].slice(0, 3).toLowerCase());
    if (mo >= 0) return `${m[3]}-${String(mo + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  if ((m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}

const norm = (s: unknown) => cellText(s).toLowerCase().replace(/\s+/g, ' ').trim();
const tokens = (s: unknown) => norm(s).split(' ').filter(Boolean).sort().join(' ');

export interface DayCols { header: number; date: number; time: number; owner: number; company: number; agenda: number; details: number; status: number; remarks: number }
/** Finds the header row and the 8 columns by their titles (1-based columns, -1 = not found). */
export function findDayCols(values: Values): DayCols | null {
  for (let r = 0; r < Math.min(values.length, 8); r++) {
    const h = (values[r] ?? []).map(norm);
    const at = (re: RegExp) => h.findIndex((x) => re.test(x));
    const date = at(/^date\b/), owner = at(/\bowner\b/), agenda = at(/agenda|task|initiative/);
    if (date >= 0 && owner >= 0 && agenda >= 0) {
      const c = (i: number) => (i < 0 ? -1 : i + 1);
      return { header: r + 1, date: c(date), owner: c(owner), agenda: c(agenda), time: c(at(/start|finish|time/)), company: c(at(/company/)),
        details: c(at(/other details|details/)), status: c(at(/completion status|status/)), remarks: c(at(/completion remark|remark/)) };
    }
  }
  return null;
}

// ------------------------------------------------------------------ the cell text built from the entries

interface Entry { id: string; email: string; day: string; kind: string; company: string; item_count: number | null; note: string; start_min: number | null; end_min: number | null }

export function entryLine(e: Pick<Entry, 'kind' | 'company' | 'item_count' | 'note'>): string {
  const unit = UNITS[e.kind];
  const count = e.item_count ? `${e.item_count}${unit ? ' ' + unit[e.item_count === 1 ? 0 : 1] : ''}` : '';
  return [e.kind, cellText(e.company), count, cellText(e.note).replace(/\s*\n+\s*/g, ' ')].filter(Boolean).join(' – ');
}

const uniq = (list: string[]) => { const seen = new Set<string>(); return list.filter((x) => { const k = x.toLowerCase(); if (!x || seen.has(k)) return false; seen.add(k); return true; }); };
const splitCompanies = (t: string) => cellText(t).split(/\s*,\s*/).filter(Boolean);
const lines = (t: string) => cellText(t) === '' ? [] : String(t).replace(/\r/g, '').split('\n');

/** What the cell must contain: the text somebody typed by hand (kept) followed by the lines the portal writes. */
export function mergeCell(current: string, lastWritten: string, mine: string[]): { manual: string; value: string } {
  const NL = '\n';
  const cur = String(current ?? '').replace(/\r/g, '').trim().split(NL);
  const prevText = String(lastWritten ?? '').replace(/\r/g, '').trim();
  const prev = prevText === '' ? [] : prevText.split(NL);
  let manual = cur;
  if (prev.length) {
    for (let i = 0; i + prev.length <= cur.length; i++) {
      if (prev.every((l, k) => cur[i + k] === l)) { manual = [...cur.slice(0, i), ...cur.slice(i + prev.length)]; break; }
    }
  }
  const text = manual.join(NL).trim();
  return { manual: text, value: [text, ...mine].filter(Boolean).join(NL) };
}

// ------------------------------------------------------------------ settings & writer

export interface DayWriter {
  readonly accountEmail: string; tabs(id: string): Promise<Tab[]>; values(id: string, tab: string): Promise<Values>;
  write(id: string, tab: string, cells: TypedWrite[]): Promise<void>; ensureRows?(id: string, tab: string, rows: number): Promise<void>;
}
export async function dayWriter(src: SheetSource = sheetSource()): Promise<DayWriter | null> {
  const acc = await accountWriter();
  if (acc) return { accountEmail: acc.accountEmail, tabs: (i) => acc.tabs(i), values: (i, t) => acc.values(i, t), write: (i, t, c) => acc.writeTyped(i, t, c), ensureRows: (i, t, n) => acc.ensureRows(i, t, n) };
  if (src.canWrite) {
    return { accountEmail: src.accountEmail, tabs: (i) => src.tabs(i), values: (i, t) => src.values(i, t),
      write: (i, t, c) => src.writeCells(i, t, c.map((x) => ({ row: x.row, col: x.col, value: String(x.value) }))) };
  }
  return null;
}
export async function dayTarget() {
  const link = await getSetting(S.DAYPLAN_SHEET_ID);
  return { id: parseSheetLink(link).id || cellText(link), tab: (await getSetting(S.DAYPLAN_TAB)) || '> 8' };
}
const NO_WRITER = 'Waiting for sheet access: connect a Google account that can edit the day-plan sheet (Admin → Settings & imports). Your entries are saved and written automatically once it is connected.';
const NOT_SET = 'The day-plan sheet is not set yet (Admin → Settings & imports). Your entries are saved and written once it is.';

// ------------------------------------------------------------------ writing one person's day to the sheet

const chains = new Map<string, Promise<unknown>>();
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn);
  chains.set(key, run.catch(() => undefined));
  return run;
}

async function loadUser(email: string) {
  const u = (await q(`select email, name, aliases from psm_tracker.users where lower(email) = lower($1)`, [email])).rows[0];
  if (!u) throw notFound('User not found.');
  const names = [cellText(u.name), ...String(u.aliases ?? '').split(/[,;\n]/).map((a) => a.trim()), String(u.email).split('@')[0]].filter(Boolean);
  return { email: String(u.email), name: cellText(u.name), match: new Set(names.map(tokens)) };
}

export interface DayWrite { status: 'WRITTEN' | 'PENDING' | 'FAILED'; error: string; row: number | null }

export function writeDay(email: string, day: string, src?: SheetSource): Promise<DayWrite> {
  return serial(`${email.toLowerCase()}|${day}`, () => doWriteDay(email, day, src));
}

async function save(email: string, day: string, w: DayWrite, extra: Record<string, unknown> = {}) {
  await q(`insert into psm_tracker.day_logs (email, day) values ($1, $2) on conflict do nothing`, [email.toLowerCase(), day]);
  const cols = { write_status: w.status, write_error: w.error, sheet_row: w.row, written_at: w.status === 'WRITTEN' ? formatTimestamp() : '', ...extra };
  const keys = Object.keys(cols);
  await q(`update psm_tracker.day_logs set ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} where email = $1 and day = $2`, [email.toLowerCase(), day, ...keys.map((k) => (cols as any)[k])]);
}

async function doWriteDay(email: string, day: string, src?: SheetSource): Promise<DayWrite> {
  const key = email.toLowerCase();
  try {
    const { id, tab } = await dayTarget();
    if (!id) { const w: DayWrite = { status: 'PENDING', error: NOT_SET, row: null }; await save(key, day, w); return w; }
    const writer = await dayWriter(src);
    if (!writer) { const w: DayWrite = { status: 'PENDING', error: NO_WRITER, row: null }; await save(key, day, w); return w; }

    await q(`insert into psm_tracker.day_logs (email, day) values ($1, $2) on conflict do nothing`, [key, day]);
    const log = (await q(`select * from psm_tracker.day_logs where email = $1 and day = $2`, [key, day])).rows[0];
    const entries: Entry[] = (await q(`select * from psm_tracker.day_entries where email = $1 and day = $2 order by coalesce(start_min, 99999), coalesce(end_min, 99999), created_at`, [key, day])).rows;
    const user = await loadUser(key);
    const wantStatus = cellText(log.status) !== '' || cellText(log.remarks) !== '';
    if (!entries.length && !wantStatus) { // nothing to show — and no row to create
      const existing = await findRow(writer, id, tab, user, day);
      if (!existing.row) { const w: DayWrite = { status: 'WRITTEN', error: '', row: null }; await save(key, day, w); return w; }
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      const state = await findRow(writer, id, tab, user, day);
      const cols = state.cols;
      const cell = (r: number, c: number) => (r && c > 0 ? String((state.values[r - 1] ?? [])[c - 1] ?? '') : '');
      const cells: TypedWrite[] = [];
      const put = (row: number, col: number, value: string, current: string) => { if (col > 0 && String(value).trim() !== String(current ?? '').trim()) cells.push({ row, col, kind: 'text', value }); };

      let row = state.row;
      const isNew = !row;
      if (!row) {
        row = state.appendAt;
        if (writer.ensureRows) await writer.ensureRows(id, tab, row);
        cells.push({ row, col: cols.date, kind: 'date', value: dateSerial(day) ?? 0, pattern: DATE_PATTERN });
        cells.push({ row, col: cols.owner, kind: 'text', value: state.ownerText || user.name });
      }
      const agendaMine = entries.map(entryLine);
      // entries without times show a dash so the lines stay level with the Agenda lines; no times at all = nothing written
      const timeMine = entries.some((e) => e.start_min != null && e.end_min != null) ? entries.map((e) => (e.start_min != null && e.end_min != null ? showDuration(e.end_min - e.start_min) : '–')) : [];
      const companyMine = uniq(entries.map((e) => cellText(e.company)));

      const agenda = mergeCell(isNew ? '' : cell(row, cols.agenda), log.written_agenda, agendaMine);
      const timePrev = String(log.written_time ?? '');
      const curTime = isNew ? '' : cell(row, cols.time);
      let timeManual = mergeCell(curTime, timePrev, []).manual;
      if (!timeManual && agenda.manual) timeManual = lines(agenda.manual).map(() => '').join('\n'); // keep the time lines level with the agenda lines
      const timeValue = [...(timeManual === '' && !agenda.manual ? [] : [timeManual]), ...timeMine].join('\n');

      const prevCompanies = splitCompanies(log.written_company).map((x) => x.toLowerCase());
      const heldByHand = splitCompanies(isNew ? '' : cell(row, cols.company)).filter((x) => !prevCompanies.includes(x.toLowerCase()));
      const companyValue = uniq([...heldByHand, ...companyMine]).join(', ');

      if (agendaMine.length || agenda.manual || !isNew) {
        put(row, cols.agenda, agenda.value, cell(row, cols.agenda));
        if (cols.time > 0) put(row, cols.time, timeValue, cell(row, cols.time));
        if (cols.company > 0) put(row, cols.company, companyValue, cell(row, cols.company));
      }
      if (cellText(log.status)) put(row, cols.status, cellText(log.status), cell(row, cols.status));
      if (cellText(log.remarks)) put(row, cols.remarks, cellText(log.remarks), cell(row, cols.remarks));

      if (cells.length) await writer.write(id, tab, cells);

      // somebody else may have taken the same empty row at the same moment — check it is still ours
      const after = await writer.values(id, tab);
      const owner = norm((after[row - 1] ?? [])[cols.owner - 1]);
      if (user.match.has(tokens(owner)) && dayOfCell((after[row - 1] ?? [])[cols.date - 1]) === day) {
        const w: DayWrite = { status: 'WRITTEN', error: '', row };
        await save(key, day, w, { written_agenda: agendaMine.join('\n'), written_time: timeMine.join('\n'), written_company: companyMine.join(', ') });
        return w;
      }
    }
    throw new Error('The sheet kept changing while writing — it will be tried again automatically.');
  } catch (e: any) {
    const w: DayWrite = { status: /kept changing|needs to be connected|cannot|Waiting/i.test(e?.message ?? '') ? 'PENDING' : 'FAILED', error: String(e?.message ?? e), row: null };
    await save(key, day, w).catch(() => undefined);
    return w;
  }
}

async function findRow(writer: DayWriter, id: string, tab: string, user: { name: string; match: Set<string> }, day: string) {
  const tabs = await writer.tabs(id);
  if (!tabs.some((t) => t.title === tab)) throw new Error(`Tab "${tab}" was not found in the day-plan sheet. Tabs: ${tabs.map((t) => t.title).join(', ')} — choose it in Settings.`);
  const values = await writer.values(id, tab);
  const cols = findDayCols(values);
  if (!cols) throw new Error('The day-plan tab needs a header row with Date, Owner and Agenda columns.');
  let row = 0, last = cols.header, ownerText = '';
  for (let r = cols.header; r < values.length; r++) {
    const cells = values[r] ?? [];
    if (cells.slice(0, 8).some((c) => cellText(c))) last = r + 1;
    const own = cellText(cells[cols.owner - 1]);
    if (user.match.has(tokens(own))) {
      ownerText = own;                                                // the spelling this person already uses in the sheet
      if (!row && dayOfCell(cells[cols.date - 1]) === day) row = r + 1;
    }
  }
  return { values, cols, row, appendAt: last + 1, ownerText };
}

/** Retries entries that could not be written yet (no access / sheet not set / failed earlier). Called by every sheet check. */
export async function retryPendingDay(src?: SheetSource, limit = 20): Promise<number> {
  const since = new Date(Date.parse(today() + 'T00:00:00Z') - 4 * 86_400_000).toISOString().slice(0, 10);
  const rows = (await q(`select email, day from psm_tracker.day_logs where write_status = 'PENDING' and day >= $1 order by day desc limit $2`, [since, limit])).rows;
  let done = 0;
  for (const r of rows) if ((await writeDay(r.email, r.day, src)).status === 'WRITTEN') done++;
  return done;
}

// ------------------------------------------------------------------ portal API

const shape = (e: any) => { const t = e.start_min != null && e.end_min != null; return { id: e.id, kind: e.kind, company: e.company, count: e.item_count, note: e.note, start: t ? showHM(e.start_min) : '', end: t ? showHM(e.end_min) : '', minutes: t ? e.end_min - e.start_min : 0, line: entryLine(e) }; };

function clean(input: any) {
  const kind = cellText(input?.kind);
  if (!(KINDS as readonly string[]).includes(kind)) throw badRequest('Choose what you worked on.');
  const hasS = cellText(input?.start) !== '', hasE = cellText(input?.end) !== '';
  if (hasS !== hasE) throw badRequest('Give both the start and the finish time, or leave both empty.');
  const start = hasS ? parseHM(input?.start) : null, end = hasE ? parseHM(input?.end) : null;
  if (start !== null && end !== null && end <= start) throw badRequest('The end time must be after the start time.');
  const count = input?.count === '' || input?.count == null ? null : Math.floor(Number(input.count));
  if (count !== null && !(count >= 0 && count <= 999)) throw badRequest('The number must be between 0 and 999.');
  return { kind, company: cellText(input?.company).slice(0, 80), count: count || null, note: cellText(input?.note).slice(0, 300), start, end };
}

const canEditDay = (caller: Caller, day: string) => caller.role === 'ADMIN' || day === today();

export async function getDayPlan(caller: Caller, opts: { viewAs?: string | null } = {}) {
  const day = today();
  const admin = caller.role === 'ADMIN';
  const scope = admin ? (opts.viewAs ? opts.viewAs.toLowerCase() : null) : caller.email.toLowerCase();
  const target = await dayTarget();
  const writer = await dayWriter();
  const sheet = { configured: !!target.id, link: target.id ? `https://docs.google.com/spreadsheets/d/${target.id}/edit` : '', tab: target.tab, canWrite: !!writer };
  const options = {
    kinds: KINDS, statuses: DAY_STATUSES,
    companies: (await q(`select distinct name from psm_tracker.companies where coalesce(created_by, '') <> 'main-sheet-import' and name <> '' order by name limit 400`)).rows.map((r) => String(r.name)),
  };
  if (scope === null) { // admin overview: everyone's day
    const rows = (await q(`select e.email, coalesce(u.name, e.email) as name, count(*)::int as n, sum(e.end_min - e.start_min)::int as minutes
      from psm_tracker.day_entries e left join psm_tracker.users u on lower(u.email) = e.email where e.day = $1 group by e.email, u.name order by name`, [day])).rows;
    const logs = new Map((await q(`select * from psm_tracker.day_logs where day = $1`, [day])).rows.map((l) => [String(l.email), l]));
    const people = (await q(`select lower(email) as email, name from psm_tracker.users where active = true and role = 'PSM' order by name`)).rows;
    const have = new Map(rows.map((r) => [String(r.email).toLowerCase(), r]));
    return { day, scope, canEdit: false, sheet, options, team: people.map((p) => {
      const r = have.get(String(p.email)); const l = logs.get(String(p.email));
      return { email: p.email, name: p.name, entries: r?.n ?? 0, minutes: r?.minutes ?? 0, status: l?.status ?? '', write: l?.write_status ?? '' };
    }) };
  }
  const entries = (await q(`select * from psm_tracker.day_entries where email = $1 and day = $2 order by coalesce(start_min, 99999), coalesce(end_min, 99999), created_at`, [scope, day])).rows.map(shape);
  const log = (await q(`select * from psm_tracker.day_logs where email = $1 and day = $2`, [scope, day])).rows[0];
  const recent = (await q(`select e.day, count(*)::int as n, sum(e.end_min - e.start_min)::int as minutes from psm_tracker.day_entries e where e.email = $1 and e.day < $2 group by e.day order by e.day desc limit 7`, [scope, day])).rows;
  return {
    day, scope, canEdit: !admin || scope === caller.email.toLowerCase(), sheet, options, entries,
    totalMinutes: entries.reduce((s, e) => s + e.minutes, 0),
    done: { status: log?.status ?? '', remarks: log?.remarks ?? '' },
    write: { status: log?.write_status ?? '', error: log?.write_error ?? '', row: log?.sheet_row ?? null, at: log?.written_at ?? '' },
    recent: recent.map((r) => ({ day: r.day, entries: r.n, minutes: r.minutes })),
  };
}

async function afterChange(caller: Caller, day: string) {
  const write = await writeDay(caller.email, day);
  return { ...(await getDayPlan(caller)), saved: true, writeResult: write };
}

export async function addEntry(caller: Caller, input: any) {
  const c = clean(input);
  const id = 'DE-' + crypto.randomBytes(6).toString('hex');
  const now = formatTimestamp();
  await q(`insert into psm_tracker.day_entries (id, email, day, kind, company, item_count, note, start_min, end_min, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`,
    [id, caller.email.toLowerCase(), today(), c.kind, c.company, c.count, c.note, c.start, c.end, now]);
  return afterChange(caller, today());
}

async function ownEntry(caller: Caller, id: string) {
  const e = (await q(`select * from psm_tracker.day_entries where id = $1`, [id])).rows[0];
  if (!e || (caller.role !== 'ADMIN' && e.email !== caller.email.toLowerCase())) throw notFound('Entry not found.');
  if (!canEditDay(caller, e.day)) throw forbidden('Only today’s entries can be changed.');
  return e;
}

export async function updateEntry(caller: Caller, id: string, input: any) {
  const e = await ownEntry(caller, id);
  const c = clean(input);
  await q(`update psm_tracker.day_entries set kind=$2, company=$3, item_count=$4, note=$5, start_min=$6, end_min=$7, updated_at=$8 where id=$1`,
    [id, c.kind, c.company, c.count, c.note, c.start, c.end, formatTimestamp()]);
  const w = await writeDay(e.email, e.day);
  return { ...(await getDayPlan(caller)), saved: true, writeResult: w };
}

export async function deleteEntry(caller: Caller, id: string) {
  const e = await ownEntry(caller, id);
  await q(`delete from psm_tracker.day_entries where id = $1`, [id]);
  const w = await writeDay(e.email, e.day);
  return { ...(await getDayPlan(caller)), saved: true, writeResult: w };
}

/** "Day done": Completion Status + Remarks for today's row. */
export async function finishDay(caller: Caller, input: any) {
  const status = cellText(input?.status);
  if (!(DAY_STATUSES as readonly string[]).includes(status)) throw badRequest('Choose the completion status.');
  const day = today(), key = caller.email.toLowerCase();
  await q(`insert into psm_tracker.day_logs (email, day) values ($1, $2) on conflict do nothing`, [key, day]);
  await q(`update psm_tracker.day_logs set status = $3, remarks = $4 where email = $1 and day = $2`, [key, day, status, cellText(input?.remarks).slice(0, 500)]);
  return afterChange(caller, day);
}

export async function retryDay(caller: Caller) {
  const w = await writeDay(caller.email, today());
  return { ...(await getDayPlan(caller)), saved: true, writeResult: w };
}
