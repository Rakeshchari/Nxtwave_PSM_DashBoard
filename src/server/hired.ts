/**
 * Who is hired. The company sheets have a "Final Status" column (or a final / offer stage); a pool candidate whose
 * Final Status says Hired / Joined / Placed is hired in that company. Read from what the portal already stored.
 */
import { q } from './db';

export interface Hire { company: string; role: string }

const HIRED = /^\s*(hired|joined|placed)\b/i;

/** Pure: does this stored application show the candidate as hired? */
export function isHired(s: { current_stage?: string; current_status?: string; stage_status?: string }): boolean {
  if (HIRED.test(s.current_stage ?? '') || HIRED.test(s.current_status ?? '')) return true;
  let stages: Record<string, unknown> = {};
  try { stages = JSON.parse(s.stage_status || '{}'); } catch { /* not JSON */ }
  return Object.entries(stages).some(([k, v]) => /final|offer/i.test(k) && HIRED.test(String(v ?? '')));
}

export const hireKey = (mobile: string, company: string) => `${mobile}|${company.trim().toLowerCase()}`;

/**
 * Hires by mobile number. `scope` limits it to one PSM's candidates, `mobile` to one candidate; both empty = everyone.
 * Only applications that mention hired/joined/placed are fetched, so this stays small.
 */
export async function hiredMap(opts: { scope?: string | null; mobile?: string } = {}): Promise<Map<string, Hire[]>> {
  const where = ['c.active = true', `(s.stage_status ilike '%hired%' or s.stage_status ilike '%joined%' or s.stage_status ilike '%placed%'
                  or s.current_stage ilike '%hired%' or s.current_status ilike '%hired%' or s.current_status ilike '%joined%' or s.current_status ilike '%placed%')`];
  const params: unknown[] = [];
  if (opts.scope) { params.push(opts.scope); where.push(`c.psm_email = $${params.length}`); }
  if (opts.mobile) { params.push(opts.mobile); where.push(`s.mobile = $${params.length}`); }
  const r = await q(
    `select s.mobile, s.company_name, s.role, s.current_stage, s.current_status, s.stage_status
       from psm_tracker.snapshots s join psm_tracker.candidates c on c.mobile = s.mobile where ${where.join(' and ')}`, params);
  const out = new Map<string, Hire[]>();
  for (const s of r.rows) {
    if (!isHired(s)) continue;
    const list = out.get(s.mobile) ?? [];
    list.push({ company: String(s.company_name ?? ''), role: String(s.role ?? '') });
    out.set(s.mobile, list);
  }
  return out;
}
