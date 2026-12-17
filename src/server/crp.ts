/**
 * The "All companies" tab: a read-only mirror of the Main spreadsheet's job list (company, role, CTC, openings,
 * links ...). A row that ISE edits (or adds) is stamped with the time we noticed, and the list shows those first.
 * Nothing here ever writes to a sheet.
 */
import crypto from 'node:crypto';
import { cellText, formatTimestamp } from '@/core';
import { q } from './db';
import { notFound } from './errors';
import { followers, followersOf } from './pc';
import { S, getSetting, setSetting } from './settings';
import type { SheetSource } from './sheets';

const norm = (v: unknown) => cellText(v).toLowerCase().replace(/\s+/g, ' ').trim();
const URL_RE = /^https?:\/\//i;
const CRP_MODIFIED = 'crp_modified';
const CRP_CHECKED = 'crp_checked';

/** header -> typed column */
const FIELD: Record<string, string> = {
  'company name': 'company', role: 'role', 'job id': 'job_id', ctc: 'ctc', 'no of openings': 'openings', 'crp month': 'month', 'crp week': 'week',
  'job type': 'job_type', 'pass out year': 'pass_out', 'tech stack': 'tech_stack', ise: 'ise', crm: 'crm',
  'current stage of interview': 'stage', 'final status': 'final_status', 'company id status': 'id_status',
};
const LINK: Record<string, string> = { 'hubspot link': 'hubspot', jd: 'jd', 'internal sheet link': 'internal', 'company sheet link': 'company' };

export interface CrpRow { key: string; row_no: number; data: Record<string, string>; links: Record<string, string>; typed: Record<string, string> }

/** Pure: Main-sheet values (+ the hyperlink behind each cell) -> rows with stable keys. */
export function parseCrp(values: unknown[][], hyperlinks: string[][] = []): CrpRow[] {
  const hr = values.findIndex((r) => (r ?? []).some((c) => norm(c) === 'company name'));
  if (hr < 0) throw new Error('Main Spreadsheet: no "Company Name" header row');
  const head = (values[hr] as unknown[]).map((h) => cellText(h).replace(/\s+/g, ' ').trim());
  const seen = new Map<string, number>();
  const out: CrpRow[] = [];
  let lastCompany = '';
  for (let i = hr + 1; i < values.length; i++) {
    const r = values[i] ?? [];
    const data: Record<string, string> = {}, links: Record<string, string> = {}, typed: Record<string, string> = {};
    head.forEach((h, c) => {
      if (!h) return;
      const v = cellText(r[c]);
      const k = norm(h);
      const shown = /^#(REF|N\/A|VALUE|ERROR|NAME)/i.test(v) ? '' : v; // broken formulas are not data
      if (shown) data[h] = shown;
      if (LINK[k]) {
        const url = URL_RE.test(shown) ? shown : (hyperlinks[i]?.[c] || '');
        if (URL_RE.test(url)) links[LINK[k]] = url;
      }
      if (FIELD[k]) typed[FIELD[k]] = shown;
    });
    if (!typed.company && (typed.role || typed.job_id)) typed.company = lastCompany; // the name is blank under the first row of a company
    if (!typed.company && !typed.role && !typed.job_id) continue;
    if (typed.company) lastCompany = typed.company;
    if (typed.company && !data['Company Name']) data['Company Name'] = typed.company;
    const base = (typed.job_id || `${typed.company}|${typed.role}`).toLowerCase().replace(/\s+/g, ' ').trim();
    const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
    out.push({ key: n === 1 ? base : `${base}#${n}`, row_no: i + 1, data, links, typed });
  }
  return out;
}

const hashOf = (r: CrpRow) => crypto.createHash('sha1').update(JSON.stringify([r.data, r.links])).digest('hex');
const TYPED = ['company', 'role', 'job_id', 'ctc', 'openings', 'month', 'week', 'job_type', 'pass_out', 'tech_stack', 'ise', 'crm', 'stage', 'final_status', 'id_status'];

/** "Requirement Closed", "Position closed from NxtWave", "Position closed from Other Sources" — a hired-elsewhere
 *  close must read differently from a close through us, so the PSM knows whether their candidates lost out. */
function closedOutcome(status: string): '' | 'nxtwave' | 'other' | 'unspecified' {
  if (!/closed/i.test(status)) return '';
  if (/nxtwave/i.test(status)) return 'nxtwave';
  if (/other/i.test(status)) return 'other';
  return 'unspecified';
}

/** The position just closed: tell every PSM with a candidate who applied there, and whoever follows the ISE. */
async function notifyCompanyClosed(key: string, jobId: string, company: string, role: string, status: string, now: string): Promise<number> {
  const outcome = closedOutcome(status);
  if (!outcome) return 0;
  const byApplicant = (await q(
    `select distinct c.psm_email as email, u.name from psm_tracker.job_applications a
       join psm_tracker.candidates c on c.mobile = a.mobile and c.active = true and c.psm_email is not null
       join psm_tracker.users u on u.email = c.psm_email and u.active = true
      where ($1 <> '' and a.job_id = $1) or lower(a.company) = lower($2)`,
    [jobId, company])).rows;
  const byFollow = jobId ? await followersOf(jobId, await followers()) : [];
  const to = new Map<string, string>();
  for (const r of byApplicant) to.set(String(r.email), String(r.name ?? ''));
  for (const f of byFollow) to.set(f.email, f.name);
  if (!to.size) return 0;
  const said = outcome === 'nxtwave' ? 'closed — hired through NxtWave' : outcome === 'other'
    ? 'closed — hired from other sources, not through NxtWave' : `closed (${status})`;
  let sent = 0;
  for (const [email, name] of to) {
    const eventId = 'CLOSED:' + crypto.createHash('sha1').update([key, status, email].join('|')).digest('hex').slice(0, 24);
    const r = await q(
      `insert into psm_tracker.notifications (id, event_id, psm_email, assigned_psm, candidate_code, candidate_name, mobile, company_name, role, stage_name, previous_status, new_status, message, type, created_at, read_at)
       values ($1,$2,$3,$4,'','','',$5,$6,'','',$7,$8,'COMPANY_CLOSED',$9,'') on conflict (event_id) do nothing returning id`,
      ['NTF-' + eventId.slice(7), eventId, email, name, company, role, status, `${company}${role ? ' – ' + role : ''} ${said}.`, now]);
    sent += r.rows.length;
  }
  return sent;
}

export async function syncCrp(src: SheetSource, opts: { force?: boolean } = {}): Promise<{ rows: number; changed: number; skipped: boolean }> {
  const id = await getSetting(S.MAIN_SPREADSHEET_ID), tab = await getSetting(S.MAIN_SHEET_NAME);
  if (!id || !tab) return { rows: 0, changed: 0, skipped: true };
  const modified = await src.modifiedAt(id).catch(() => '');
  const have = Number((await q(`select count(*)::int as n from psm_tracker.crp_companies`)).rows[0].n);
  if (!opts.force && have && modified && modified === (await getSetting(CRP_MODIFIED))) return { rows: have, changed: 0, skipped: true };

  const values = await src.values(id, tab);
  const links = await src.hyperlinks(id, tab).catch(() => [] as string[][]);
  const rows = parseCrp(values, links);
  const now = formatTimestamp();
  const baseline = have === 0; // first import: nothing counts as "updated by ISE"
  const stored = new Map((await q(`select key, row_hash, data, final_status from psm_tracker.crp_companies`)).rows.map((r) => [String(r.key), r]));
  const n = TYPED.length;
  let changed = 0;
  for (const r of rows) {
    const h = hashOf(r), old = stored.get(r.key);
    const cols = TYPED.map((c) => r.typed[c] ?? '');
    const status = r.typed.final_status ?? '';
    if (!old) {
      await q(`insert into psm_tracker.crp_companies (key,row_no,${TYPED.join(',')},data,links,row_hash,first_seen_at,changed_at,changed_cols,present)
               values ($1,$2,${TYPED.map((_, i) => `$${i + 3}`).join(',')},$${n + 3},$${n + 4},$${n + 5},$${n + 6},$${n + 7},$${n + 8},true)`,
        [r.key, r.row_no, ...cols, JSON.stringify(r.data), JSON.stringify(r.links), h, now, baseline ? '' : now, baseline ? '' : 'New company']);
      if (!baseline) { changed++; await notifyCompanyClosed(r.key, r.typed.job_id ?? '', r.typed.company ?? '', r.typed.role ?? '', status, now); }
    } else if (old.row_hash !== h) {
      let before: Record<string, string> = {}; try { before = JSON.parse(old.data); } catch { /* keep empty */ }
      const names = [...new Set([...Object.keys(before), ...Object.keys(r.data)])].filter((k) => (before[k] ?? '') !== (r.data[k] ?? ''));
      await q(`update psm_tracker.crp_companies set row_no=$2,${TYPED.map((c, i) => `${c}=$${i + 3}`).join(',')},data=$${n + 3},links=$${n + 4},row_hash=$${n + 5},changed_at=$${n + 6},changed_cols=$${n + 7},present=true where key=$1`,
        [r.key, r.row_no, ...cols, JSON.stringify(r.data), JSON.stringify(r.links), h, now, names.slice(0, 12).join(', ')]);
      changed++;
      if (!baseline && status !== String(old.final_status ?? '')) await notifyCompanyClosed(r.key, r.typed.job_id ?? '', r.typed.company ?? '', r.typed.role ?? '', status, now);
    } else {
      await q(`update psm_tracker.crp_companies set row_no=$2, present=true where key=$1 and (row_no<>$2 or not present)`, [r.key, r.row_no]);
    }
  }
  const keys = rows.map((r) => r.key);
  if (keys.length) await q(`update psm_tracker.crp_companies set present=false where present and not (key = any($1::text[]))`, [keys]);
  await setSetting(CRP_MODIFIED, modified);
  await setSetting(CRP_CHECKED, now);
  return { rows: rows.length, changed, skipped: false };
}

const J = (s: unknown) => { try { return JSON.parse(String(s || '{}')); } catch { return {}; } };

/** The list: ISE-updated companies first, then the sheet's newest rows (bottom of the sheet) first. */
export async function crpList() {
  const r = await q(`select key,row_no,company,role,job_id,ctc,openings,month,week,job_type,pass_out,tech_stack,ise,crm,stage,final_status,id_status,changed_at,changed_cols,links
                       from psm_tracker.crp_companies where present order by changed_at desc, row_no desc`);
  return {
    checkedAt: (await getSetting(CRP_CHECKED)) || '',
    companies: r.rows.map((c) => ({
      key: c.key, row: c.row_no, company: c.company, role: c.role, jobId: c.job_id, ctc: c.ctc, openings: c.openings, month: c.month, week: c.week, jobType: c.job_type,
      passOut: c.pass_out, tech: c.tech_stack, ise: c.ise, crm: c.crm, stage: c.stage, finalStatus: c.final_status, idStatus: c.id_status,
      updatedAt: c.changed_at, updatedWhat: c.changed_cols, links: J(c.links),
    })),
  };
}

export async function crpDetail(key: string) {
  const c = (await q(`select * from psm_tracker.crp_companies where key = $1`, [key])).rows[0];
  if (!c) throw notFound('Company not found.');
  const same = (await q(`select key, role, openings, ctc, final_status from psm_tracker.crp_companies where present and lower(company) = lower($1) and key <> $2 order by row_no desc`, [c.company, key])).rows;
  return {
    key: c.key, company: c.company, role: c.role, jobId: c.job_id, data: J(c.data), links: J(c.links), firstSeenAt: c.first_seen_at,
    updatedAt: c.changed_at, updatedWhat: c.changed_cols, row: c.row_no,
    otherRoles: same.map((o) => ({ key: o.key, role: o.role, openings: o.openings, ctc: o.ctc, status: o.final_status })),
  };
}
