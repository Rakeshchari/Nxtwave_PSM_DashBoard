/**
 * How many applicants of a company are Edge, Academy or external: the "Product" column of the internal sheet's
 * "Applied Users" and Launchpad tabs, each person counted once. Read-only.
 */
import { cellText, formatTimestamp, normalizeMobile, type Values } from '@/core';
import { isAppliedTab } from './applications';
import { q } from './db';
import { withAccountFallback } from './fallback-source';
import { sheetSource } from './sheets';

const norm = (v: unknown) => cellText(v).toLowerCase().replace(/\s+/g, ' ').trim();
export type Group = 'edge' | 'academy' | 'external';

/** NXTWAVE_EDGE and NXTWAVE_EXTERNAL_JOB_PORTAL = Edge; CCBP_ACADEMY_SMART / _GENIUS (also the _CAREER_PLUS ones), CCBP_ACADEMY_EDGE and the *_CLEARED_EDGE_COLLEGE_AND_(COLLEGE|ACADEMY) products = Academy; anything else = external. */
export function groupOf(product: string): Group {
  const p = product.toUpperCase();
  if (/NXTWAVE_EDGE(?![A-Z_])/.test(p) || /NXTWAVE_EXTERNAL_JOB_PORTAL(?![A-Z_])/.test(p)) return 'edge';
  if (/CCBP_ACADEMY_(SMART|GENIUS|EDGE)(_CAREER_PLUS)?(?![A-Z_])/.test(p) || /_CLEARED_EDGE_COLLEGE_AND_(COLLEGE|ACADEMY)(?![A-Z_])/.test(p)) return 'academy';
  return 'external';
}

export interface Mix { edge: number; academy: number; external: number; unknown: number; total: number; externalProducts: [string, number][]; tabs: string[] }

const RANK = { edge: 3, academy: 2, external: 1, unknown: 0 } as const;

/** Pure: the applied tabs → counts. A tab that lists several jobs is narrowed to this job. */
export function countApplicants(tabs: { title: string; values: Values }[], jobId: string): Mix {
  type Person = { group: keyof typeof RANK; product: string };
  const people: Person[] = [];
  const byKey = new Map<string, Person>();
  for (const tab of tabs) {
    const hr = tab.values.slice(0, 6).findIndex((r) => (r ?? []).some((c) => /^(phone|mobile)( ?number| ?no)?\b/.test(norm(c)) || /^user[ _]?id$/.test(norm(c))));
    if (hr < 0) continue;
    const head = (tab.values[hr] ?? []).map(norm);
    const find = (re: RegExp) => head.findIndex((h) => re.test(h));
    const C = { mobile: find(/^(phone|mobile)( ?number| ?no)?\b/), uid: find(/^user[ _]?id$/), job: find(/^job[ _]?id$/), product: find(/^product/), interested: find(/^are you interested/) };
    let rows = tab.values.slice(hr + 1).filter(Boolean);
    const mine = jobId && C.job >= 0 ? rows.filter((r) => norm(r[C.job]) === norm(jobId)) : [];
    if (mine.length) rows = mine;
    for (const r of rows) {
      const get = (i: number) => (i >= 0 ? cellText(r[i]) : '');
      if (/^no\b/i.test(get(C.interested))) continue;
      const mobile = normalizeMobile(get(C.mobile)).value, uid = get(C.uid).toLowerCase();
      const keys = [uid && 'u:' + uid, mobile && 'm:' + mobile].filter(Boolean) as string[];
      if (!keys.length) continue;
      const product = get(C.product);
      const group = product ? groupOf(product) : 'unknown';
      let p = keys.map((k) => byKey.get(k)).find(Boolean);
      if (!p) { p = { group, product }; people.push(p); }
      else if (RANK[group] > RANK[p.group]) { p.group = group; p.product = product; }
      keys.forEach((k) => byKey.set(k, p!));
    }
  }
  const n = (g: string) => people.filter((p) => p.group === g).length;
  const other = new Map<string, number>();
  people.filter((p) => p.group === 'external').forEach((p) => other.set(p.product, (other.get(p.product) ?? 0) + 1));
  return { edge: n('edge'), academy: n('academy'), external: n('external'), unknown: n('unknown'), total: people.length,
    externalProducts: [...other].sort((a, b) => b[1] - a[1]), tabs: tabs.map((t) => t.title) };
}

const FRESH_MIN = 10;

export async function applicantMix(sheetId: string, jobId: string): Promise<{ mix: Mix | null; checkedAt: string; error: string }> {
  if (!sheetId) return { mix: null, checkedAt: '', error: 'This task has no internal sheet link.' };
  const key = `v2|${sheetId}|${jobId}`, now = formatTimestamp();
  const old = (await q(`select data, checked_at from psm_tracker.applicant_mix where mix_key = $1`, [key])).rows[0];
  const cached = old ? { mix: JSON.parse(String(old.data)) as Mix, checkedAt: String(old.checked_at), error: '' } : null;
  if (cached && (Date.parse(now.replace(' ', 'T')) - Date.parse(cached.checkedAt.replace(' ', 'T'))) / 60_000 < FRESH_MIN) return cached;
  try {
    const src = await withAccountFallback(sheetSource());
    const tabs: { title: string; values: Values }[] = [];
    for (const t of (await src.tabs(sheetId)).filter((x) => isAppliedTab(x.title))) tabs.push({ title: t.title, values: await src.values(sheetId, t.title) });
    if (!tabs.length) return { mix: null, checkedAt: now, error: 'The internal sheet has no “Applied Users” or Launchpad tab yet.' };
    const mix = countApplicants(tabs, jobId);
    await q(`insert into psm_tracker.applicant_mix (mix_key, data, checked_at) values ($1,$2,$3)
             on conflict (mix_key) do update set data = excluded.data, checked_at = excluded.checked_at`, [key, JSON.stringify(mix), now]);
    return { mix, checkedAt: now, error: '' };
  } catch (e: any) {
    // An older count is still useful when Google is slow or the read limit is hit.
    return cached ?? { mix: null, checkedAt: now, error: String(e?.message ?? e) };
  }
}
