/**
 * Who is hired. Two sources, both read-only copies of the company sheets:
 *  - the applications the portal tracks (Final Status / final stage says Hired, Joined or Placed), and
 *  - the hire scan (src/server/hired-scan.ts), which looks at every company sheet of every month.
 */
import { parseSheetLink } from '@/core';
import { q } from './db';
import { matchesPc } from './pc';

export interface Hire { company: string; role: string }
export interface HiredRow {
  mobile: string; name: string; psmEmail: string; psmName: string; company: string; role: string; source: 'tracked' | 'scan'; tab: string; foundAt: string;
  /** The month of the company in the Main sheet ("Dec"), or '' when it is not listed there. */
  month: string;
  /** true: the candidate is in this PSM's own pool. false: a hire at a company whose ISE this PSM follows. */
  mine: boolean;
}

export const HIRED = /^\s*(hired|joined|placed)\b/i;

/** Pure: does this stored application show the candidate as hired? */
export function isHired(s: { current_stage?: string; current_status?: string; stage_status?: string }): boolean {
  if (HIRED.test(s.current_stage ?? '') || HIRED.test(s.current_status ?? '')) return true;
  let stages: Record<string, unknown> = {};
  try { stages = JSON.parse(s.stage_status || '{}'); } catch { /* not JSON */ }
  return Object.entries(stages).some(([k, v]) => /final|offer/i.test(k) && HIRED.test(String(v ?? '')));
}

export const hireKey = (mobile: string, company: string) => `${mobile}|${company.trim().toLowerCase()}`;

/**
 * Everyone hired, one row per candidate and company. `scope` limits it to one PSM's candidates, `mobile` to one candidate.
 * Both sources only fetch what mentions hired/joined/placed, so this stays small.
 */
export async function hiredList(opts: { scope?: string | null; mobile?: string; followed?: boolean } = {}): Promise<HiredRow[]> {
  // The Main sheet's companies: month of each sheet, and which of them belong to an ISE this PSM follows.
  const crp = (await q(`select company, month, ise, links, changed_at, changed_cols from psm_tracker.crp_companies where present = true`)).rows;
  const pcs = opts.scope && opts.followed
    ? String((await q(`select pc_names from psm_tracker.users where email = $1 and active = true`, [opts.scope])).rows[0]?.pc_names ?? '').split(',').map((v) => v.trim()).filter(Boolean)
    : [];
  const monthOfSheet = new Map<string, string>(), monthOfCompany = new Map<string, string>(), followedSheets = new Set<string>();
  const latest = new Map<string, string>(); // key (sheet id or company) -> change time of the row that set its month
  const setMonth = (map: Map<string, string>, key: string, month: string, at: string) => {
    if (!map.has(key) || at > (latest.get(key) ?? '')) { map.set(key, month); latest.set(key, at); }
  };
  for (const r of crp) {
    const month = hireMonth(r);
    const at = String(r.changed_at ?? '');
    setMonth(monthOfCompany, 'c:' + String(r.company ?? '').trim().toLowerCase(), month, at);
    let link = '';
    try { link = JSON.parse(r.links || '{}').company ?? ''; } catch { /* ignore */ }
    const id = parseSheetLink(link).id;
    if (!id) continue;
    setMonth(monthOfSheet, id, month, at);
    if (pcs.some((p) => matchesPc(String(r.ise ?? ''), p))) followedSheets.add(id);
  }
  const where = ['c.active = true'];
  const params: unknown[] = [];
  if (opts.scope) { params.push(opts.scope); where.push(`c.psm_email = $${params.length}`); }
  if (opts.mobile) { params.push(opts.mobile); where.push(`x.mobile = $${params.length}`); }
  // the scan also lists hires at the companies of the ISE I follow, whoever owns the candidate
  const scanWhere = [...where];
  const scanParams = [...params];
  if (opts.scope && followedSheets.size) {
    scanParams.push([...followedSheets]);
    scanWhere[where.indexOf(`c.psm_email = $1`)] = `(c.psm_email = $1 or x.sheet_id = any($${scanParams.length}))`;
  }
  const who = `c.name, c.psm_email, u.name as psm_name from `;
  const join = `join psm_tracker.candidates c on c.mobile = x.mobile left join psm_tracker.users u on u.email = c.psm_email`;
  const [tracked, scanned] = await Promise.all([
    q(`select x.mobile, x.company_name, x.role, x.current_stage, x.current_status, x.stage_status, ${who} psm_tracker.snapshots x ${join}
        where ${where.join(' and ')} and (x.stage_status ilike '%hired%' or x.stage_status ilike '%joined%' or x.stage_status ilike '%placed%'
          or x.current_stage ilike '%hired%' or x.current_status ilike '%hired%' or x.current_status ilike '%joined%' or x.current_status ilike '%placed%')`, params),
    q(`select x.mobile, x.company, x.role, x.tab, x.found_at, x.sheet_id, ${who} psm_tracker.hires x ${join} where ${scanWhere.join(' and ')}`, scanParams),
  ]);
  const out = new Map<string, HiredRow>();
  const put = (r: any, company: string, role: string, source: 'tracked' | 'scan', tab: string, foundAt: string) => {
    const key = hireKey(r.mobile, company);
    const mine = !opts.scope || String(r.psm_email ?? '') === opts.scope;
    const month = monthOfSheet.get(String(r.sheet_id ?? '')) ?? monthOfCompany.get('c:' + company.trim().toLowerCase()) ?? '';
    const seen = out.get(key);
    if (seen) { seen.mine ||= mine; return; }
    out.set(key, { mobile: r.mobile, name: String(r.name ?? ''), psmEmail: r.psm_email ?? '', psmName: r.psm_name ?? '', company, role, source, tab, foundAt, month, mine });
  };
  for (const s of tracked.rows) if (isHired(s)) put(s, String(s.company_name ?? ''), String(s.role ?? ''), 'tracked', '', '');
  for (const h of scanned.rows) put(h, String(h.company ?? ''), String(h.role ?? ''), 'scan', String(h.tab ?? ''), String(h.found_at ?? ''));
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** "Dec", "December" and "dec" are all "Dec". */
export function monthName(v: unknown): string {
  const m = String(v ?? '').trim().slice(0, 3).toLowerCase();
  return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].includes(m) ? m[0].toUpperCase() + m.slice(1) : '';
}

/**
 * The month a hire belongs to: when the Main sheet's Final Status or ID Status last changed (that is when the hiring was done),
 * not the month the company started. A company whose status never changed since the portal first saw it keeps its listed month.
 */
export function hireMonth(r: { month?: unknown; changed_at?: unknown; changed_cols?: unknown }): string {
  const changed = String(r.changed_at ?? '');
  if (/final status|id status/i.test(String(r.changed_cols ?? '')) && /^\d{4}-\d{2}/.test(changed)) {
    return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(changed.slice(5, 7)) - 1] ?? monthName(r.month);
  }
  return monthName(r.month);
}

/** Hires by mobile number. */
export async function hiredMap(opts: { scope?: string | null; mobile?: string } = {}): Promise<Map<string, Hire[]>> {
  const map = new Map<string, Hire[]>();
  for (const h of await hiredList(opts)) map.set(h.mobile, [...(map.get(h.mobile) ?? []), { company: h.company, role: h.role }]);
  return map;
}
