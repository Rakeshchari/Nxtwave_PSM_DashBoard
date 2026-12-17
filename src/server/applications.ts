/**
 * Applications: which assigned candidates applied to which company. Read from each company's INTERNAL sheet
 * ("Applied Users" and, when present, "Launchpad applied"), matched by user ID or mobile. The owning PSM is notified.
 * Also: once a company has published its shortlist, applicants who are not on it are reported as not shortlisted.
 * Nothing here ever writes to a sheet.
 */
import crypto from 'node:crypto';
import { cellText, formatTimestamp, normalizeMobile, parseSheetLink, type Caller, type Values } from '@/core';
import { q } from './db';
import { S, getSetting, setSetting } from './settings';
import type { SheetSource } from './sheets';
import { MONTHS, monthInWindow, monthIndex } from './sync';

const BASELINE = 'applications_baseline_done';
const RECHECK_MIN = 10;          // each internal sheet is read at most this often
const SETTLE_HOURS = 24;         // a company's shortlist must be unchanged this long before "not shortlisted"
const norm = (v: unknown) => cellText(v).toLowerCase().replace(/\s+/g, ' ').trim();
const ageMin = (ts: string, now: string) => (Date.parse(now.replace(' ', 'T')) - Date.parse(ts.replace(' ', 'T'))) / 60_000;
const hash = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 20);

export const isAppliedTab = (title: string) => /^applied users?$/.test(norm(title)) || /launch ?-?pad.*appli/.test(norm(title));

export interface Applied { mobiles: string[]; uid: string; appliedAt: string; resume: string }

/** Pure: one applied tab → one entry per person. A form answer of "No" to "are you interested" is not an application. */
export function parseApplied(values: Values): Applied[] {
  const hr = values.slice(0, 6).findIndex((r) => (r ?? []).some((c) => /^(phone|mobile)( ?number| ?no)?\b/.test(norm(c)) || /^user[ _]?id$/.test(norm(c))));
  if (hr < 0) return [];
  const head = (values[hr] ?? []).map(norm);
  const find = (re: RegExp) => head.findIndex((h) => re.test(h));
  const C = {
    mobile: find(/^(phone|mobile)( ?number| ?no)?\b/), alt: find(/^alternate (mobile|phone)/), uid: find(/^user[ _]?id$/),
    at: find(/^(applied datetime|applied date|timestamp)$/), resume: find(/resume/), interested: find(/^are you interested/),
  };
  const out: Applied[] = [];
  for (const r of values.slice(hr + 1)) {
    if (!r) continue;
    const get = (i: number) => (i >= 0 ? cellText(r[i]) : '');
    if (/^no\b/i.test(get(C.interested))) continue;
    const mobiles = [get(C.mobile), get(C.alt)].map((m) => normalizeMobile(m).value).filter(Boolean) as string[];
    const uid = get(C.uid).toLowerCase();
    if (mobiles.length || uid) out.push({ mobiles, uid, appliedAt: get(C.at), resume: get(C.resume) });
  }
  return out;
}

interface Cand { mobile: string; name: string; code: string; email: string; psm: string }
async function pool() {
  const rows = (await q(`select c.mobile, c.name, c.code, c.external_id, c.details, c.psm_email, u.name as psm_name
                           from psm_tracker.candidates c left join psm_tracker.users u on u.email = c.psm_email where c.active = true`)).rows;
  const byMobile = new Map<string, Cand>(), byUid = new Map<string, Cand>();
  for (const r of rows) {
    const c = { mobile: String(r.mobile), name: r.name ?? '', code: r.code ?? '', email: r.psm_email ?? '', psm: r.psm_name ?? '' };
    byMobile.set(c.mobile, c);
    let uid = cellText(r.external_id);
    try { uid ||= cellText(JSON.parse(String(r.details || '{}')).uid); } catch { /* no details */ }
    if (uid) byUid.set(uid.toLowerCase(), c);
  }
  return { byMobile, byUid };
}

interface Job { key: string; company: string; role: string; jobId: string; month: string; sheet: string }
async function jobsInWindow(): Promise<Job[]> {
  const from = (await getSetting(S.COMPANY_FROM_MONTH)) || 'Dec';
  const rows = (await q(`select key, company, role, job_id, month, links from psm_tracker.crp_companies where present order by row_no`)).rows;
  const jobs = new Map<string, Job>();
  for (const r of rows) {
    if (!monthInWindow(r.month, from)) continue;
    const key = String(r.key).replace(/#\d+$/, ''); // the same job listed twice counts once
    let link = ''; try { link = JSON.parse(r.links).internal ?? ''; } catch { /* no links */ }
    const sheet = link ? parseSheetLink(link).id : '';
    const old = jobs.get(key);
    if (!old || (!old.sheet && sheet)) jobs.set(key, { key, company: r.company, role: r.role, jobId: r.job_id, month: r.month, sheet });
  }
  return [...jobs.values()];
}

async function notify(type: string, eventId: string, c: Cand, n: { company?: string; role?: string; message: string; next?: string }, now: string) {
  const r = await q(
    `insert into psm_tracker.notifications (id, event_id, psm_email, assigned_psm, candidate_code, candidate_name, mobile, company_name, role, stage_name, previous_status, new_status, message, type, created_at, read_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'','',$10,$11,$12,$13,'') on conflict (event_id) do nothing returning id`,
    ['NTF-' + hash(eventId), eventId, c.email, c.psm, c.code, c.name, c.mobile, n.company ?? '', n.role ?? '', n.next ?? '', n.message, type, now]);
  return r.rows.length;
}

export interface AppSync { read: number; added: number; notified: number; errors: string[] }

/** Reads a few internal sheets that are due (oldest first), records new applications and notifies the owning PSMs. */
export async function syncApplications(src: SheetSource, opts: { limit?: number; force?: boolean } = {}): Promise<AppSync> {
  const out: AppSync = { read: 0, added: 0, notified: 0, errors: [] };
  const jobs = (await jobsInWindow()).filter((j) => j.sheet);
  if (!jobs.length) return out;
  const now = formatTimestamp();
  const state = new Map((await q(`select * from psm_tracker.job_sheets`)).rows.map((r) => [String(r.job_key), r]));
  const checked = (j: Job) => String(state.get(j.key)?.checked_at ?? '');
  const due = jobs.filter((j) => opts.force || !checked(j) || ageMin(checked(j), now) >= RECHECK_MIN)
    .sort((a, b) => checked(a).localeCompare(checked(b))).slice(0, opts.limit ?? 4);
  const first = (await getSetting(BASELINE)) === '';
  const { byMobile, byUid } = await pool();

  const mark = async (key: string, ok: boolean, error: string) => {
    await q(`insert into psm_tracker.job_sheets (job_key) values ($1) on conflict (job_key) do nothing`, [key]);
    await q(`update psm_tracker.job_sheets set checked_at = $2, error = $3${ok ? ', ok_at = $2' : ''} where job_key = $1`, [key, now, error]);
    state.set(key, { ...(state.get(key) ?? {}), job_key: key, checked_at: now, error, ...(ok ? { ok_at: now } : {}) });
  };

  for (const job of due) {
    try {
      const tabs = (await src.tabs(job.sheet)).filter((t) => isAppliedTab(t.title));
      const have = new Set((await q(`select mobile from psm_tracker.job_applications where job_key = $1`, [job.key])).rows.map((r) => String(r.mobile)));
      for (const tab of tabs) {
        for (const a of parseApplied(await src.values(job.sheet, tab.title))) {
          const c = (a.uid ? byUid.get(a.uid) : undefined) ?? a.mobiles.map((m) => byMobile.get(m)).find(Boolean);
          if (!c || have.has(c.mobile)) continue; // not an assigned candidate, or already recorded
          have.add(c.mobile);
          await q(`insert into psm_tracker.job_applications (mobile, job_key, company, role, job_id, month, source, applied_at, resume_link, first_seen_at)
                   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (mobile, job_key) do nothing`,
            [c.mobile, job.key, job.company, job.role, job.jobId, job.month, tab.title, a.appliedAt, a.resume, now]);
          out.added++;
          if (!first && c.email) {
            out.notified += await notify('APPLIED', `APPLIED:${job.key}:${c.mobile}`, c,
              { company: job.company, role: job.role, message: `${c.name} applied to ${job.company}${job.role ? ' – ' + job.role : ''}.` }, now);
          }
        }
      }
      out.read++;
      await mark(job.key, true, '');
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      out.errors.push(`${job.company}: ${msg}`);
      if (/quota|rate limit/i.test(msg)) break; // Google's read limit: continue on the next pass
      await mark(job.key, false, msg.slice(0, 300));
    }
  }

  // The first time through, everything already applied is history: one summary per PSM instead of a flood.
  const settled = (j: Job) => { const s = state.get(j.key); return !!s && (!!s.ok_at || /cannot|not found|access/i.test(String(s.error))); };
  if (first && jobs.every(settled)) {
    const rows = (await q(`select c.psm_email as email, u.name as psm, count(*)::int as apps, count(distinct a.mobile)::int as people
                             from psm_tracker.job_applications a join psm_tracker.candidates c on c.mobile = a.mobile and c.active = true
                             left join psm_tracker.users u on u.email = c.psm_email where c.psm_email is not null group by c.psm_email, u.name`)).rows;
    for (const r of rows) {
      out.notified += await notify('APPLIED_SUMMARY', `APPLIED_SUMMARY:${r.email}`, { mobile: '', name: '', code: '', email: r.email, psm: r.psm ?? '' },
        { message: `${r.people} of your candidates have made ${r.apps} applications so far. See the Applications tab.` }, now);
    }
    await setSetting(BASELINE, now);
  }
  return out;
}

/** Remembers how many people each company-sheet tab lists, and since when. Called after a tab is read. */
export async function recordListSize(companyId: string, people: number, now: string) {
  const old = (await q(`select people from psm_tracker.company_lists where company_id = $1`, [companyId])).rows[0];
  if (!old) await q(`insert into psm_tracker.company_lists (company_id, people, since) values ($1, $2, $3)`, [companyId, people, now]);
  else if (Number(old.people) !== people) await q(`update psm_tracker.company_lists set people = $2, since = $3 where company_id = $1`, [companyId, people, now]);
}

/**
 * "The rest were rejected": for a job whose company sheet is out (read fine, unchanged for a day, and at least one of
 * our applicants is on it), every other applicant is reported once as not shortlisted.
 */
export async function markNotShortlisted(): Promise<number> {
  const now = formatTimestamp();
  const apps = (await q(`select * from psm_tracker.job_applications where job_id <> ''`)).rows;
  if (!apps.length) return 0;
  const tabs = (await q(`select c.id, c.job_id, c.last_sync_status, l.people, l.since from psm_tracker.companies c
                           left join psm_tracker.company_lists l on l.company_id = c.id
                          where c.enabled = true and c.job_id <> '' and coalesce(c.created_by, '') <> 'main-sheet-import'`)).rows;
  const snaps = (await q(`select mobile, company_id from psm_tracker.snapshots`)).rows;
  const { byMobile } = await pool();
  let sent = 0;
  for (const jobId of new Set(apps.map((a) => String(a.job_id)))) {
    const mine = tabs.filter((t) => t.job_id === jobId);
    if (!mine.length) continue;
    const ids = new Set(mine.map((t) => String(t.id)));
    const listed = new Set(snaps.filter((s) => ids.has(String(s.company_id))).map((s) => String(s.mobile)));
    const applicants = apps.filter((a) => a.job_id === jobId);
    for (const a of applicants) {
      if (a.not_shortlisted_at && listed.has(a.mobile)) await q(`update psm_tracker.job_applications set not_shortlisted_at = '' where mobile = $1 and job_key = $2`, [a.mobile, a.job_key]);
    }
    const ready = mine.every((t) => /^SUCCESS/.test(String(t.last_sync_status)) && t.since && ageMin(String(t.since), now) >= SETTLE_HOURS * 60)
      && mine.some((t) => Number(t.people) > 0) && applicants.some((a) => listed.has(a.mobile));
    if (!ready) continue;
    for (const a of applicants) {
      if (a.not_shortlisted_at || listed.has(a.mobile) || ageMin(String(a.first_seen_at), now) < SETTLE_HOURS * 60) continue;
      await q(`update psm_tracker.job_applications set not_shortlisted_at = $3 where mobile = $1 and job_key = $2`, [a.mobile, a.job_key, now]);
      const c = byMobile.get(String(a.mobile));
      if (c?.email) {
        sent += await notify('NOT_SHORTLISTED', `NOTSHORT:${a.job_key}:${a.mobile}`, c,
          { company: a.company, role: a.role, next: 'Rejected', message: `${c.name} was not shortlisted by ${a.company}${a.role ? ' – ' + a.role : ''} (applied, but not on the company's list).` }, now);
      }
    }
  }
  return sent;
}

const byMonth = (a: string, b: string) => monthIndex(a) - monthIndex(b);

/** One row per assigned candidate in scope: the companies applied to (this month) out of all companies of the month. */
export async function applicationsPage(caller: Caller, opts: { viewAs?: string | null; month?: string | null } = {}) {
  const scope = caller.role === 'ADMIN' ? (opts.viewAs ? opts.viewAs.toLowerCase() : null) : caller.email.toLowerCase();
  const jobs = await jobsInWindow();
  const from = (await getSetting(S.COMPANY_FROM_MONTH)) || 'Dec';
  const months = [...new Set(jobs.map((j) => MONTHS[monthIndex(j.month)]))].sort((a, b) => ((byMonth(a, from) + 12) % 12) - ((byMonth(b, from) + 12) % 12));
  const current = MONTHS[Number(formatTimestamp().slice(5, 7)) - 1];
  const month = opts.month && months.includes(opts.month) ? opts.month : months.includes(current) ? current : months[0] ?? current;
  const monthJobs = jobs.filter((j) => MONTHS[monthIndex(j.month)] === month);
  const keys = new Set(monthJobs.map((j) => j.key));

  const cands = (await q(`select c.mobile, c.name, u.name as psm_name from psm_tracker.candidates c left join psm_tracker.users u on u.email = c.psm_email
                           where c.active = true ${scope === null ? '' : 'and c.psm_email = $1'} order by c.name`, scope === null ? [] : [scope])).rows;
  const apps = (await q(`select * from psm_tracker.job_applications order by first_seen_at desc`)).rows.filter((a) => keys.has(String(a.job_key)));
  const snaps = (await q(`select mobile, job_id, current_stage, current_status from psm_tracker.snapshots where source_present = true and job_id <> ''`)).rows;
  const stage = new Map(snaps.map((s) => [`${s.mobile}|${s.job_id}`, [s.current_stage, s.current_status].filter(Boolean).join(': ') || 'Shortlisted']));
  const per = new Map<string, any[]>();
  // apps is newest-first (first_seen_at desc), so each candidate's list is already most-recently-applied first
  for (const a of apps) {
    const list = per.get(String(a.mobile)) ?? [];
    list.push({ company: a.company, role: a.role, appliedAt: a.applied_at, stage: stage.get(`${a.mobile}|${a.job_id}`) ?? '', notShortlisted: !!a.not_shortlisted_at });
    per.set(String(a.mobile), list);
  }
  const sheets = new Map((await q(`select * from psm_tracker.job_sheets`)).rows.map((r) => [String(r.job_key), r]));
  const unread = monthJobs.filter((j) => !sheets.get(j.key)?.ok_at)
    .map((j) => ({ company: j.company, role: j.role, why: !j.sheet ? 'no internal sheet link in the Main sheet' : sheets.get(j.key)?.error ? 'the sheet could not be opened' : 'not read yet' }));
  return {
    month, months, total: monthJobs.length, unread,
    candidates: cands.map((c) => ({ mobile: c.mobile, name: c.name, psm: c.psm_name ?? '', applications: per.get(String(c.mobile)) ?? [] }))
      .sort((a, b) => b.applications.length - a.applications.length || String(a.name).localeCompare(String(b.name))),
  };
}

/** For the candidate's history window: applications per month. The caller has already been checked for access. */
export async function candidateApplications(mobileInput: string) {
  const mobile = normalizeMobile(mobileInput).value;
  const apps = (await q(`select * from psm_tracker.job_applications where mobile = $1`, [mobile])).rows;
  const jobs = await jobsInWindow();
  const months = [...new Set(apps.map((a) => MONTHS[monthIndex(a.month)]))].sort(byMonth).reverse();
  return months.map((m) => ({
    month: m,
    total: jobs.filter((j) => MONTHS[monthIndex(j.month)] === m).length,
    companies: apps.filter((a) => MONTHS[monthIndex(a.month)] === m)
      .map((a) => ({ company: a.company, role: a.role, appliedAt: a.applied_at, notShortlisted: !!a.not_shortlisted_at })),
  }));
}
