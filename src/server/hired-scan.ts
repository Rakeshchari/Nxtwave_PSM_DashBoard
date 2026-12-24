/**
 * The hire scan. Companies still to start, in progress, or changed in the last few days are checked on every run; the rest once a day. A recorded hire that never produced an alert is caught up. A new hire notifies
 * the candidate's PSM and whoever follows the company's ISE, even when nobody owns the candidate. Sheets are only ever read.
 * The portal only watches the company sheets of the current months, but people are hired in older
 * companies too. This opens every company sheet of every month (read-only), a few per minute so Google's read limit is
 * never in danger, and notes which pool candidates have Hired / Joined / Placed in a Final Status-like column.
 * Each sheet is scanned again after a day. The first full pass is history: only hires found after it notify the PSM.
 */
import crypto from 'node:crypto';
import { cellText, formatTimestamp, isNoMobile, normalizeMobile, parseSheetLink, type Values } from '@/core';
import { q, tx } from './db';
import { withAccountFallback } from './fallback-source';
import { HIRED } from './hired';
import { followers, followersOf } from './pc';
import { S, acquireLease, getSetting, releaseLease, setSetting } from './settings';
import { sheetSource, type SheetSource } from './sheets';

const MOBILE_HEADER = /mobile|phone|contact/;
const NOT_THE_CANDIDATE = /alt|parent|guardian|emergency|whatsapp|referr/;
const STATUS_HEADER = /final|offer|hire|join|placement|status|stage|result/;
const DAY_MS = 86_400_000;

const NAME_HEADER = /name/;
const NOT_A_NAME = /college|company|course|department|father|mother|parent|school|institute|branch|degree/;
const ACTIVE_STAGE = /yet to start|in progress/i;
const WATCH_PER_RUN = 12;

export interface HireRow { mobile: string; status: string; row: number; name: string }

/** Pure: everyone in one tab whose final-status-like cell says hired, whether or not they are in a PSM's pool. */
export function findAllHires(values: Values): HireRow[] {
  for (let r = 0; r < Math.min(values.length, 12); r++) {
    const head = (values[r] ?? []).map((c) => cellText(c).toLowerCase());
    const mobile = head.findIndex((h) => MOBILE_HEADER.test(h) && !NOT_THE_CANDIDATE.test(h));
    if (mobile < 0) continue;
    const statusCols = head.map((h, i) => (i !== mobile && STATUS_HEADER.test(h) ? i : -1)).filter((i) => i >= 0);
    if (!statusCols.length) continue;
    const nameCol = head.findIndex((h, i) => i !== mobile && NAME_HEADER.test(h) && !NOT_A_NAME.test(h));
    const out: HireRow[] = [];
    for (let i = r + 1; i < values.length; i++) {
      const row = values[i] ?? [];
      const m = normalizeMobile(row[mobile]).value;
      if (!m) continue;
      const hit = statusCols.map((c) => cellText(row[c])).find((v) => HIRED.test(v));
      if (hit) out.push({ mobile: m, status: hit, row: i + 1, name: nameCol >= 0 ? cellText(row[nameCol]) : '' });
    }
    return out;
  }
  return [];
}

/** Pure: the pool candidates in one tab whose final-status-like cell says hired. */
export function findHires(values: Values, pool: Set<string>): { mobile: string; status: string; row: number }[] {
  return findAllHires(values).filter((h) => pool.has(h.mobile)).map(({ mobile, status, row }) => ({ mobile, status, row }));
}

const istMs = (ts: string) => Date.parse(ts.replace(' ', 'T') + '+05:30');

interface SheetJob { id: string; company: string; role: string; jobId: string; active: boolean; recent: boolean; changedAt: string }

/** A company whose Final Status or ID Status in the Main sheet changed in the last few days (e.g. just closed or marked hired) is still worth watching. */
const RECENT_MS = 3 * DAY_MS;
/** Hires older than this are history and are never caught up. */
const CATCH_UP_MS = 14 * DAY_MS;

/** Every distinct company sheet in the Main sheet's list, whatever its month. */
async function companySheets(nowMs = istMs(formatTimestamp())): Promise<SheetJob[]> {
  const rows = (await q(`select company, role, job_id, stage, final_status, links, changed_at, changed_cols from psm_tracker.crp_companies where present = true and links like '%"company"%' order by row_no`)).rows;
  const byId = new Map<string, SheetJob>();
  for (const r of rows) {
    let link = '';
    try { link = JSON.parse(r.links || '{}').company ?? ''; } catch { /* ignore */ }
    const id = parseSheetLink(link).id;
    if (!id) continue;
    // a company still to start or in progress is watched all day; a sheet shared by several rows is watched if any of them is
    const open = ACTIVE_STAGE.test(cellText(r.stage)) && !/closed/i.test(cellText(r.final_status));
    const changed = cellText(r.changed_at), recent = /final status|id status/i.test(cellText(r.changed_cols)) && !!changed && nowMs - istMs(changed) <= RECENT_MS;
    const active = open || recent;
    const seen = byId.get(id);
    const at = recent ? changed : '';
    if (seen) { seen.active ||= active; seen.recent ||= recent; if (at > seen.changedAt) seen.changedAt = at; }
    else byId.set(id, { id, company: cellText(r.company), role: cellText(r.role), jobId: cellText(r.job_id), active, recent, changedAt: at });
  }
  return [...byId.values()];
}

export interface ScanResult { skipped: boolean; scanned: number; reads: number; found: number; remaining: number; stoppedBy: '' | 'reads' | 'time' | 'quota' }

export async function scanHires(opts: { src?: SheetSource; maxReads?: number; budgetMs?: number } = {}): Promise<ScanResult> {
  const out: ScanResult = { skipped: false, scanned: 0, reads: 0, found: 0, remaining: 0, stoppedBy: '' };
  const lease = await acquireLease(4 * 60, S.HIRE_LEASE);
  if (!lease) return { ...out, skipped: true };
  try {
    const maxReads = opts.maxReads ?? 25, budget = opts.budgetMs ?? 40_000, started = Date.now();
    const now = formatTimestamp(), nowMs = istMs(now);
    const sheets = await companySheets(nowMs);
    if (!sheets.length) return out;
    const pool = new Set((await q(`select mobile from psm_tracker.candidates where active = true`)).rows.map((r) => String(r.mobile)).filter((m) => !isNoMobile(m)));
    const state = new Map((await q(`select sheet_id, scanned_at, error from psm_tracker.hire_scan`)).rows.map((r) => [String(r.sheet_id), r]));
    const baseline = (await getSetting(S.HIRE_BASELINE)) === '1';
    // never scanned first, then the longest ago; a sheet that failed is tried again after 6 hours, a good one after a day
    // A company the Main sheet just marked finished (Final Status / ID Status changed) is read again at once if it was last read before that change.
    const due = sheets.filter((s) => { const t = state.get(s.id); return !t || nowMs - istMs(String(t.scanned_at)) > (t.error ? 6 : 24) * 3_600_000
      || (s.recent && s.changedAt > String(t.scanned_at)); })
      .sort((a, b) => istMs(String(state.get(a.id)?.scanned_at ?? '1970-01-01 00:00:00')) - istMs(String(state.get(b.id)?.scanned_at ?? '1970-01-01 00:00:00')));
    const src = opts.src ?? await withAccountFallback(sheetSource());

    // Companies still to start or in progress are looked at on every run, oldest look first; a sheet that has not changed
    // costs one small read. Everything else follows the slow once-a-day rotation above.
    const g = globalThis as unknown as { __psmHireMod?: Map<string, string>; __psmHireLooked?: Map<string, number> };
    const seenMod = (g.__psmHireMod ??= new Map()), looked = (g.__psmHireLooked ??= new Map());
    const dueIds = new Set(due.map((s) => s.id));
    const watch = sheets.filter((s) => s.active && !dueIds.has(s.id)).sort((a, b) => (looked.get(a.id) ?? 0) - (looked.get(b.id) ?? 0)).slice(0, WATCH_PER_RUN);
    const order = [...due.filter((s) => s.active), ...watch, ...due.filter((s) => !s.active)];

    for (const sheet of order) {
      if (out.reads >= maxReads) { out.stoppedBy = 'reads'; break; }
      if (Date.now() - started > budget) { out.stoppedBy = 'time'; break; }
      try {
        out.reads++;
        const mod = await src.modifiedAt(sheet.id).catch(() => '');
        looked.set(sheet.id, Date.now());
        if (!dueIds.has(sheet.id) && mod && seenMod.get(sheet.id) === mod) continue; // watched and unchanged
        out.reads++;
        const tabs = await src.tabs(sheet.id);
        const rows: (HireRow & { tab: string })[] = [];
        for (const t of tabs.slice(0, 8)) {
          out.reads++;
          rows.push(...findAllHires(await src.values(sheet.id, t.title)).map((h) => ({ ...h, tab: t.title })));
        }
        const hits = rows.filter((h) => pool.has(h.mobile));
        const before = new Set((await q(`select mobile from psm_tracker.hires where sheet_id = $1`, [sheet.id])).rows.map((r) => String(r.mobile)));
        const unique = [...new Map(hits.map((h) => [h.mobile, h])).values()];
        // people hired in this sheet who are nobody's pool candidate: remembered here so only a NEW one notifies
        // (a company the Main sheet has just marked finished and that was never seen before alerts for everyone hired)
        const outsiders = [...new Map(rows.filter((h) => !pool.has(h.mobile)).map((h) => [h.mobile, h])).values()];
        const seenKey = 'hire_seen:' + sheet.id, seenRaw = await getSetting(seenKey);
        const known = new Set<string>(seenRaw ? JSON.parse(seenRaw) : []);
        await tx(async (db) => {
          await db.query(`delete from psm_tracker.hires where sheet_id = $1`, [sheet.id]);
          for (const h of unique) {
            await db.query(`insert into psm_tracker.hires (mobile, sheet_id, company, role, tab, status, found_at) values ($1,$2,$3,$4,$5,$6,$7)`,
              [h.mobile, sheet.id, sheet.company, sheet.role, h.tab, h.status, now]);
          }
          await db.query(`insert into psm_tracker.hire_scan (sheet_id, company, scanned_at, tabs, hires, error) values ($1,$2,$3,$4,$5,'')
                          on conflict (sheet_id) do update set company = excluded.company, scanned_at = excluded.scanned_at, tabs = excluded.tabs, hires = excluded.hires, error = ''`,
            [sheet.id, sheet.company, now, tabs.length, unique.length]);
        });
        await setSetting(seenKey, JSON.stringify(outsiders.map((h) => h.mobile)));
        seenMod.set(sheet.id, mod);
        out.scanned++;
        const fresh = [...unique.filter((x) => !before.has(x.mobile)), ...(seenRaw || sheet.recent ? outsiders.filter((x) => !known.has(x.mobile)) : [])];
        for (const h of fresh) { out.found++; if (baseline) await notifyHire(h, sheet, now); }
      } catch (e: any) {
        const msg = String(e?.message ?? e);
        if (/quota|rate limit|429|too many/i.test(msg)) { out.stoppedBy = 'quota'; break; } // not the sheet's fault: try again next minute
        await q(`insert into psm_tracker.hire_scan (sheet_id, company, scanned_at, error) values ($1,$2,$3,$4)
                 on conflict (sheet_id) do update set scanned_at = excluded.scanned_at, error = excluded.error`, [sheet.id, sheet.company, now, msg.slice(0, 300)]);
      }
    }
    if (baseline) out.found += await catchUpHires(sheets, now, nowMs);
    const left = (await q(`select count(*)::int as n from psm_tracker.hire_scan`)).rows[0].n as number;
    out.remaining = Math.max(0, due.length - out.scanned);
    if (!baseline && left >= sheets.length) await setSetting(S.HIRE_BASELINE, '1'); // the first full pass is done: from now on a new hire notifies
    return out;
  } finally {
    await releaseLease(lease, S.HIRE_LEASE);
  }
}

/**
 * A hire that is already on record but never produced an alert (older versions skipped candidates without a PSM, and a
 * hire that is already recorded is not "new" any more). For companies that changed recently, and hires found within the last
 * two weeks, send the alert now. A hire that already has an alert is left alone, so this can run on every scan.
 */
async function catchUpHires(sheets: SheetJob[], now: string, nowMs: number): Promise<number> {
  const recent = new Map(sheets.filter((s) => s.recent).map((s) => [s.id, s]));
  if (!recent.size) return 0;
  const cutoff = formatTimestamp(new Date(nowMs - CATCH_UP_MS));
  const hires = (await q(`select mobile, sheet_id from psm_tracker.hires where found_at >= $1`, [cutoff])).rows.filter((r) => recent.has(String(r.sheet_id)));
  if (!hires.length) return 0;
  const alerted = (await q(`select event_id from psm_tracker.notifications where type = 'HIRED'`)).rows.map((r) => String(r.event_id));
  let sent = 0;
  for (const r of hires) {
    const prefix = `HIRED:${r.mobile}:${r.sheet_id}`;
    if (alerted.some((e) => e.startsWith(prefix))) continue;
    await notifyHire({ mobile: String(r.mobile), name: '' }, recent.get(String(r.sheet_id))!, now);
    sent++;
  }
  return sent;
}

/** Tells the candidate's own PSM and every PSM following this company's ISE; nobody twice, and not at all for the same hire again. */
async function notifyHire(h: { mobile: string; name: string }, sheet: SheetJob, now: string) {
  const c = (await q(`select name, psm_email, code from psm_tracker.candidates where mobile = $1 and active = true`, [h.mobile])).rows[0];
  const name = String(c?.name || h.name || h.mobile);
  const to = new Map<string, string>(); // email -> event suffix ('' keeps the id the owner's alert always had)
  if (c?.psm_email) to.set(String(c.psm_email), '');
  for (const f of await followersOf(sheet.jobId, await followers())) if (!to.has(f.email)) to.set(f.email, ':' + f.email);
  for (const [email, suffix] of to) {
    const eventId = `HIRED:${h.mobile}:${sheet.id}${suffix}`;
    const id = 'HN-' + crypto.createHash('sha1').update(eventId).digest('hex').slice(0, 14);
    await q(
      `insert into psm_tracker.notifications (id, event_id, psm_email, assigned_psm, candidate_code, candidate_name, mobile, company_name, role,
         stage_name, previous_status, new_status, message, type, created_at, read_at)
       values ($1,$2,$3,'',$4,$5,$6,$7,$8,'Final Status','', 'Hired', $9, 'HIRED', $10, '') on conflict (event_id) do nothing`,
      [id, eventId, email, c?.code ?? '', name, h.mobile, sheet.company, sheet.role, `${name} was hired at ${sheet.company}`, now]);
  }
}

/** For the settings page. */
export async function hireScanStatus() {
  const sheets = await companySheets();
  const [scan, people] = await Promise.all([
    q(`select count(*)::int as done, coalesce(sum(case when error <> '' then 1 else 0 end), 0)::int as failed, coalesce(max(scanned_at), '') as last from psm_tracker.hire_scan`),
    q(`select count(distinct mobile)::int as n from psm_tracker.hires`),
  ]);
  const s = scan.rows[0];
  return { sheets: sheets.length, scanned: Math.min(Number(s.done), sheets.length), failed: Number(s.failed), hired: Number(people.rows[0].n), lastScanAt: String(s.last ?? ''), firstPassDone: (await getSetting(S.HIRE_BASELINE)) === '1' };
}
