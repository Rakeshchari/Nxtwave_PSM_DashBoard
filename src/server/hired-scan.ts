/**
 * The hire scan. The portal only watches the company sheets of the current months, but people are hired in older
 * companies too. This opens every company sheet of every month (read-only), a few per minute so Google's read limit is
 * never in danger, and notes which pool candidates have Hired / Joined / Placed in a Final Status-like column.
 * Each sheet is scanned again after a day. The first full pass is history: only hires found after it notify the PSM.
 */
import crypto from 'node:crypto';
import { cellText, formatTimestamp, isNoMobile, normalizeMobile, parseSheetLink, type Values } from '@/core';
import { q, tx } from './db';
import { withAccountFallback } from './fallback-source';
import { HIRED } from './hired';
import { S, acquireLease, getSetting, releaseLease, setSetting } from './settings';
import { sheetSource, type SheetSource } from './sheets';

const MOBILE_HEADER = /mobile|phone|contact/;
const NOT_THE_CANDIDATE = /alt|parent|guardian|emergency|whatsapp|referr/;
const STATUS_HEADER = /final|offer|hire|join|placement|status|stage|result/;
const DAY_MS = 86_400_000;

/** Pure: the pool candidates in one tab whose final-status-like cell says hired. */
export function findHires(values: Values, pool: Set<string>): { mobile: string; status: string; row: number }[] {
  for (let r = 0; r < Math.min(values.length, 12); r++) {
    const head = (values[r] ?? []).map((c) => cellText(c).toLowerCase());
    const mobile = head.findIndex((h) => MOBILE_HEADER.test(h) && !NOT_THE_CANDIDATE.test(h));
    if (mobile < 0) continue;
    const statusCols = head.map((h, i) => (i !== mobile && STATUS_HEADER.test(h) ? i : -1)).filter((i) => i >= 0);
    if (!statusCols.length) continue;
    const out: { mobile: string; status: string; row: number }[] = [];
    for (let i = r + 1; i < values.length; i++) {
      const row = values[i] ?? [];
      const m = normalizeMobile(row[mobile]).value;
      if (!m || !pool.has(m)) continue;
      const hit = statusCols.map((c) => cellText(row[c])).find((v) => HIRED.test(v));
      if (hit) out.push({ mobile: m, status: hit, row: i + 1 });
    }
    return out;
  }
  return [];
}

const istMs = (ts: string) => Date.parse(ts.replace(' ', 'T') + '+05:30');

interface SheetJob { id: string; company: string; role: string }

/** Every distinct company sheet in the Main sheet's list, whatever its month. */
async function companySheets(): Promise<SheetJob[]> {
  const rows = (await q(`select company, role, links from psm_tracker.crp_companies where present = true and links like '%"company"%' order by row_no`)).rows;
  const byId = new Map<string, SheetJob>();
  for (const r of rows) {
    let link = '';
    try { link = JSON.parse(r.links || '{}').company ?? ''; } catch { /* ignore */ }
    const id = parseSheetLink(link).id;
    if (id && !byId.has(id)) byId.set(id, { id, company: cellText(r.company), role: cellText(r.role) });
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
    const sheets = await companySheets();
    if (!sheets.length) return out;
    const pool = new Set((await q(`select mobile from psm_tracker.candidates where active = true`)).rows.map((r) => String(r.mobile)).filter((m) => !isNoMobile(m)));
    const state = new Map((await q(`select sheet_id, scanned_at, error from psm_tracker.hire_scan`)).rows.map((r) => [String(r.sheet_id), r]));
    const now = formatTimestamp(), nowMs = istMs(now);
    const baseline = (await getSetting(S.HIRE_BASELINE)) === '1';
    // never scanned first, then the longest ago; a sheet that failed is tried again after 6 hours, a good one after a day
    const due = sheets.filter((s) => { const t = state.get(s.id); return !t || nowMs - istMs(String(t.scanned_at)) > (t.error ? 6 : 24) * 3_600_000; })
      .sort((a, b) => istMs(String(state.get(a.id)?.scanned_at ?? '1970-01-01 00:00:00')) - istMs(String(state.get(b.id)?.scanned_at ?? '1970-01-01 00:00:00')));
    const src = opts.src ?? await withAccountFallback(sheetSource());

    for (const sheet of due) {
      if (out.reads >= maxReads) { out.stoppedBy = 'reads'; break; }
      if (Date.now() - started > budget) { out.stoppedBy = 'time'; break; }
      try {
        out.reads++;
        const tabs = await src.tabs(sheet.id);
        const hits: { mobile: string; status: string; tab: string }[] = [];
        for (const t of tabs.slice(0, 8)) {
          out.reads++;
          hits.push(...findHires(await src.values(sheet.id, t.title), pool).map((h) => ({ mobile: h.mobile, status: h.status, tab: t.title })));
        }
        const before = new Set((await q(`select mobile from psm_tracker.hires where sheet_id = $1`, [sheet.id])).rows.map((r) => String(r.mobile)));
        const unique = [...new Map(hits.map((h) => [h.mobile, h])).values()];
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
        out.scanned++;
        for (const h of unique.filter((x) => !before.has(x.mobile))) { out.found++; if (baseline) await notifyHire(h.mobile, sheet, now); }
      } catch (e: any) {
        const msg = String(e?.message ?? e);
        if (/quota|rate limit|429|too many/i.test(msg)) { out.stoppedBy = 'quota'; break; } // not the sheet's fault: try again next minute
        await q(`insert into psm_tracker.hire_scan (sheet_id, company, scanned_at, error) values ($1,$2,$3,$4)
                 on conflict (sheet_id) do update set scanned_at = excluded.scanned_at, error = excluded.error`, [sheet.id, sheet.company, now, msg.slice(0, 300)]);
      }
    }
    const left = (await q(`select count(*)::int as n from psm_tracker.hire_scan`)).rows[0].n as number;
    out.remaining = Math.max(0, due.length - out.scanned);
    if (!baseline && left >= sheets.length) await setSetting(S.HIRE_BASELINE, '1'); // the first full pass is done: from now on a new hire notifies
    return out;
  } finally {
    await releaseLease(lease, S.HIRE_LEASE);
  }
}

async function notifyHire(mobile: string, sheet: SheetJob, now: string) {
  const c = (await q(`select name, psm_email, code from psm_tracker.candidates where mobile = $1 and active = true`, [mobile])).rows[0];
  if (!c?.psm_email) return;
  const eventId = `HIRED:${mobile}:${sheet.id}`;
  const id = 'HN-' + crypto.createHash('sha1').update(eventId).digest('hex').slice(0, 14);
  await q(
    `insert into psm_tracker.notifications (id, event_id, psm_email, assigned_psm, candidate_code, candidate_name, mobile, company_name, role,
       stage_name, previous_status, new_status, message, type, created_at, read_at)
     values ($1,$2,$3,'',$4,$5,$6,$7,$8,'Final Status','', 'Hired', $9, 'HIRED', $10, '') on conflict (event_id) do nothing`,
    [id, eventId, c.psm_email, c.code ?? '', c.name, mobile, sheet.company, sheet.role, `${c.name} was hired at ${sheet.company}`, now]);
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
