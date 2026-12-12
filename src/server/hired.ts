/**
 * Who is hired. Two sources, both read-only copies of the company sheets:
 *  - the applications the portal tracks (Final Status / final stage says Hired, Joined or Placed), and
 *  - the hire scan (src/server/hired-scan.ts), which looks at every company sheet of every month.
 */
import { q } from './db';

export interface Hire { company: string; role: string }
export interface HiredRow {
  mobile: string; name: string; psmEmail: string; psmName: string; company: string; role: string; source: 'tracked' | 'scan'; tab: string; foundAt: string;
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
export async function hiredList(opts: { scope?: string | null; mobile?: string } = {}): Promise<HiredRow[]> {
  const where = ['c.active = true'];
  const params: unknown[] = [];
  if (opts.scope) { params.push(opts.scope); where.push(`c.psm_email = $${params.length}`); }
  if (opts.mobile) { params.push(opts.mobile); where.push(`x.mobile = $${params.length}`); }
  const who = `c.name, c.psm_email, u.name as psm_name from `;
  const join = `join psm_tracker.candidates c on c.mobile = x.mobile left join psm_tracker.users u on u.email = c.psm_email`;
  const [tracked, scanned] = await Promise.all([
    q(`select x.mobile, x.company_name, x.role, x.current_stage, x.current_status, x.stage_status, ${who} psm_tracker.snapshots x ${join}
        where ${where.join(' and ')} and (x.stage_status ilike '%hired%' or x.stage_status ilike '%joined%' or x.stage_status ilike '%placed%'
          or x.current_stage ilike '%hired%' or x.current_status ilike '%hired%' or x.current_status ilike '%joined%' or x.current_status ilike '%placed%')`, params),
    q(`select x.mobile, x.company, x.role, x.tab, x.found_at, ${who} psm_tracker.hires x ${join} where ${where.join(' and ')}`, params),
  ]);
  const out = new Map<string, HiredRow>();
  const put = (r: any, company: string, role: string, source: 'tracked' | 'scan', tab: string, foundAt: string) => {
    const key = hireKey(r.mobile, company);
    if (!out.has(key)) out.set(key, { mobile: r.mobile, name: String(r.name ?? ''), psmEmail: r.psm_email ?? '', psmName: r.psm_name ?? '', company, role, source, tab, foundAt });
  };
  for (const s of tracked.rows) if (isHired(s)) put(s, String(s.company_name ?? ''), String(s.role ?? ''), 'tracked', '', '');
  for (const h of scanned.rows) put(h, String(h.company ?? ''), String(h.role ?? ''), 'scan', String(h.tab ?? ''), String(h.found_at ?? ''));
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Hires by mobile number. */
export async function hiredMap(opts: { scope?: string | null; mobile?: string } = {}): Promise<Map<string, Hire[]>> {
  const map = new Map<string, Hire[]>();
  for (const h of await hiredList(opts)) map.set(h.mobile, [...(map.get(h.mobile) ?? []), { company: h.company, role: h.role }]);
  return map;
}
