/**
 * "My companies": the companies of the PSM's ISE (Main sheet "ISE" column ↔ users.pc_names) and, for one company, everything
 * the sheets say: per-round selects / rejects (everyone on the company sheet, not only our pool), batches, Edge / Academy / external
 * counts, hires, openings and CTC. Read-only; the numbers are cached for 10 minutes.
 */
import { cellText, formatTimestamp, normalizeMobile, parseSheetLink, type Caller, type Values } from '@/core';
import { isAppliedTab } from './applications';
import { q } from './db';
import { notFound } from './errors';
import { withAccountFallback } from './fallback-source';
import { HIRED } from './hired';
import { matchesPc } from './pc';
import { groupOf, type Group } from './applicant-mix';
import { sheetSource, type SheetSource } from './sheets';

const norm = (v: unknown) => cellText(v).toLowerCase().replace(/\s+/g, ' ').trim();
const FRESH_MIN = 10;

// ------------------------------------------------------------------ which companies are mine
export async function myCompanies(caller: Caller, viewAs?: string | null) {
  const target = caller.role === 'ADMIN' && viewAs ? viewAs.toLowerCase() : caller.email.toLowerCase();
  const u = (await q(`select pc_names from psm_tracker.users where lower(email) = $1`, [target])).rows[0];
  const pcNames = String(u?.pc_names ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const ises = (await q(`select ise, count(*)::int as n from psm_tracker.crp_companies where present and ise <> '' group by ise order by n desc`)).rows;
  const mine = ises.map((r) => String(r.ise)).filter((ise) => pcNames.some((p) => matchesPc(ise, p)));
  return { pcNames, mine, ises: ises.map((r) => ({ name: String(r.ise), companies: Number(r.n) })) };
}

// ------------------------------------------------------------------ reading a company sheet
export type Verdict = 'selected' | 'rejected' | 'noshow' | 'pending';
export function verdictOf(v: string): Verdict | '' {
  const t = norm(v);
  if (!t || t === '-' || t === 'na' || t === 'n/a') return '';
  if (/no[- ]?show|absent|did not (attend|join)|not attended/.test(t)) return 'noshow';
  if (/reject|not selected|not cleared|not qualified|not shortlisted|failed|fail\b|screened out|dropped|declined|offer rejected/.test(t)) return 'rejected';
  if (/^(selected|cleared|clear|qualified|passed|pass|shortlisted|hired|joined|placed|offered|offer (released|given|accepted))\b/.test(t) || /\bcleared\b/.test(t)) return 'selected';
  return 'pending';
}

/** Round columns of a company tab: "Assessment Round", "TR Round 1", "HR Round", "MR Round", "Final Status", "Introductory Call" ... never links, notes or scores. */
const ROUND_HEAD = /round|^tr ?\d|^hr\b|^mr\b|^assessment$|^screening|^assignment|^technical|^introductory|final status|^offer/;
const NOT_ROUND = /link|recording|report|score|remark|note|date|time|feedback|summary|comment|reason|url|signal|skill/;
const MOBILE = /^(phone|mobile)( ?number| ?no)?\b|^contact/;

export interface RoundStat { name: string; selected: number; rejected: number; noShow: number; pending: number }
export interface TabPeople {
  tab: string; mobile: string; name: string; college: string; verdicts: { round: string; value: string; verdict: Verdict }[]; hired: boolean;
}

/** Pure: one company tab → one entry per candidate (null when the tab has no candidate table). */
export function readCompanyTab(tab: string, values: Values): { people: TabPeople[]; rounds: string[] } | null {
  const hr = values.slice(0, 12).findIndex((r) => (r ?? []).some((c) => MOBILE.test(norm(c))));
  if (hr < 0) return null;
  const head = (values[hr] ?? []).map((c) => cellText(c).replace(/\s+/g, ' ').trim());
  const mobileCol = head.findIndex((h) => MOBILE.test(norm(h)) && !/alt|parent|guardian|whatsapp/.test(norm(h)));
  const nameCol = head.findIndex((h) => /^(full ?name|name|candidate( name)?)\b/.test(norm(h)));
  const collegeCol = head.findIndex((h) => /^bachelors? college|^college/.test(norm(h)));
  const roundCols = head.map((h, i) => (h && ROUND_HEAD.test(norm(h)) && !NOT_ROUND.test(norm(h)) ? i : -1)).filter((i) => i >= 0);
  if (mobileCol < 0 || !roundCols.length) return null;
  const labelCols = head.map((h, i) => (!h ? i : -1)).filter((i) => i >= 0 && i < 4);
  const people: TabPeople[] = [];
  for (const row of values.slice(hr + 1)) {
    if (!row) continue;
    const raw = cellText(row[mobileCol]);
    const mobile = normalizeMobile(raw).value || (raw.match(/\d{10}/)?.[0] ?? '');
    const name = nameCol >= 0 ? cellText(row[nameCol]) : '';
    if (!mobile && !name) continue;
    const verdicts = roundCols.map((c) => ({ round: head[c], value: cellText(row[c]), verdict: verdictOf(cellText(row[c])) })).filter((x) => x.verdict) as TabPeople['verdicts'];
    // some sheets also keep a label column without a header: "TR2 CLEARED", "Assessment Cleared"
    for (const c of labelCols) {
      const m = cellText(row[c]).match(/^\s*(tr ?\d|hr|mr|assessment|screening|assignment)\s*(round)?\s*cleared\s*$/i);
      if (!m) continue;
      const want = m[1].toLowerCase().replace(/\s+/g, '');
      const col = roundCols.find((rc) => { const n = norm(head[rc]).replace(/\s+|round/g, ''); return n === want; });
      if (col !== undefined && !verdicts.some((v) => v.round === head[col])) verdicts.push({ round: head[col], value: cellText(row[c]), verdict: 'selected' });
    }
    people.push({ tab, mobile, name, college: collegeCol >= 0 ? cellText(row[collegeCol]) : '', verdicts, hired: roundCols.some((c) => HIRED.test(cellText(row[c]))) });
  }
  return { people, rounds: roundCols.map((c) => head[c]) };
}

type Person = TabPeople & { batch: string };

/** Pure: the numbers of a set of people (one batch, or the whole sheet). */
function tally(people: Person[], roundNames: string[], groups: Map<string, Group>) {
  const stat = new Map<string, RoundStat>();
  roundNames.forEach((n) => { if (!stat.has(norm(n))) stat.set(norm(n), { name: n, selected: 0, rejected: 0, noShow: 0, pending: 0 }); });
  for (const p of people) for (const v of p.verdicts) {
    const s = stat.get(norm(v.round));
    if (!s) continue;
    if (v.verdict === 'selected') s.selected++; else if (v.verdict === 'rejected') s.rejected++; else if (v.verdict === 'noshow') s.noShow++; else s.pending++;
  }
  const group = (p: TabPeople) => groups.get(p.mobile) ?? 'unknown';
  const count = (g: string) => people.filter((p) => group(p) === g).length;
  return {
    candidates: people.length,
    rounds: [...stat.values()],
    inProcess: { edge: count('edge'), academy: count('academy'), external: count('external'), unknown: count('unknown') },
    hired: people.filter((p) => p.hired).map((p) => ({ name: p.name, mobile: p.mobile, batch: p.batch, group: group(p) })),
    rejected: people.filter((p) => p.verdicts.some((v) => v.verdict === 'rejected') && !p.hired).map((p) => {
      const last = [...p.verdicts].reverse().find((v) => v.verdict === 'rejected')!;
      return { name: p.name, mobile: p.mobile, batch: p.batch, round: last.round, group: group(p) };
    }),
  };
}

/** Pure: merge the tabs of one company sheet into the numbers the pop-up shows (whole sheet + one set per batch tab). */
export function summarise(tabs: { title: string; values: Values }[], groups: Map<string, Group>) {
  const rounds: string[] = [];
  const batches: ({ name: string; candidates: number } & Omit<ReturnType<typeof tally>, 'candidates'>)[] = [];
  const seen = new Map<string, Person>();
  for (const t of tabs) {
    const r = readCompanyTab(t.title, t.values);
    if (!r) continue;
    r.rounds.forEach((n) => { if (!rounds.some((x) => norm(x) === norm(n))) rounds.push(n); });
    const mine = r.people.map((p) => ({ ...p, batch: t.title }));
    for (const p of mine) { const key = p.mobile || 'n:' + norm(p.name); if (!seen.has(key)) seen.set(key, p); } // a person in two tabs counts once overall
    batches.push({ name: t.title, ...tally(mine, r.rounds, groups) });
  }
  return { ...tally([...seen.values()], rounds, groups), batches };
}

// ------------------------------------------------------------------ Edge / Academy of the internal sheet, per mobile number
function groupsOf(tabs: { title: string; values: Values }[], jobId: string): Map<string, Group> {
  const out = new Map<string, Group>();
  const RANK: Record<Group, number> = { edge: 3, academy: 2, external: 1 };
  for (const tab of tabs) {
    const hr = tab.values.slice(0, 6).findIndex((r) => (r ?? []).some((c) => /^(phone|mobile)( ?number| ?no)?\b/.test(norm(c)) || /^user[ _]?id$/.test(norm(c))));
    if (hr < 0) continue;
    const head = (tab.values[hr] ?? []).map(norm);
    const find = (re: RegExp) => head.findIndex((h) => re.test(h));
    const C = { mobile: find(/^(phone|mobile)( ?number| ?no)?\b/), job: find(/^job[ _]?id$/), product: find(/^product/), interested: find(/^are you interested/) };
    if (C.mobile < 0 || C.product < 0) continue;
    let rows = tab.values.slice(hr + 1).filter(Boolean);
    const mine = jobId && C.job >= 0 ? rows.filter((r) => norm(r[C.job]) === norm(jobId)) : [];
    if (mine.length) rows = mine;
    for (const r of rows) {
      if (/^no\b/i.test(cellText(r[C.interested]))) continue;
      const m = normalizeMobile(cellText(r[C.mobile])).value;
      const product = cellText(r[C.product]);
      if (!m || !product) continue;
      const g = groupOf(product);
      if (!out.has(m) || RANK[g] > RANK[out.get(m)!]) out.set(m, g);
    }
  }
  return out;
}

// ------------------------------------------------------------------ the pop-up
export async function companyPipeline(key: string, opts: { src?: SheetSource; force?: boolean; stale?: boolean } = {}) {
  const c = (await q(`select * from psm_tracker.crp_companies where key = $1`, [key])).rows[0];
  if (!c) throw notFound('Company not found.');
  let links: Record<string, string> = {}; try { links = JSON.parse(String(c.links || '{}')); } catch { /* none */ }
  let data: Record<string, string> = {}; try { data = JSON.parse(String(c.data || '{}')); } catch { /* none */ }
  const pick = (re: RegExp) => Object.entries(data).find(([k]) => re.test(norm(k)))?.[1] ?? '';
  const info = {
    key: c.key, company: c.company, role: c.role, jobId: c.job_id, ctc: c.ctc, openings: c.openings, month: c.month, week: c.week, jobType: c.job_type,
    passOut: c.pass_out, tech: c.tech_stack, ise: c.ise, crm: c.crm, stage: c.stage, finalStatus: c.final_status, links,
    batch: pick(/^batch$/), placements: pick(/^total placements$/), shared: pick(/^total no\. of profiles shared$/), remarks: pick(/^company feedback - rejection remarks$/),
  };
  const companySheet = parseSheetLink(links.company ?? '').id, internalSheet = parseSheetLink(links.internal ?? '').id;
  if (!companySheet) return { info, sheet: null, checkedAt: '', error: 'This company has no company-sheet link in the Main sheet yet.' };

  const cacheKey = `pipe2|${companySheet}|${internalSheet}|${c.job_id}`, now = formatTimestamp();
  const old = (await q(`select data, checked_at from psm_tracker.company_stats where stats_key = $1`, [cacheKey])).rows[0];
  const cached = old ? { info, sheet: JSON.parse(String(old.data)), checkedAt: String(old.checked_at), error: '' } : null;
  const ageMin = (t: string) => (Date.parse(now.replace(' ', 'T')) - Date.parse(t.replace(' ', 'T'))) / 60_000;
  if (cached && !opts.force && opts.stale) return { ...cached, stale: ageMin(cached.checkedAt) >= FRESH_MIN }; // instant: what was saved last, however old
  if (cached && !opts.force && ageMin(cached.checkedAt) < FRESH_MIN) return { ...cached, stale: false };
  try {
    const src = opts.src ?? await withAccountFallback(sheetSource());
    const tabs: { title: string; values: Values }[] = [];
    for (const t of (await src.tabs(companySheet)).slice(0, 12)) tabs.push({ title: t.title, values: await src.values(companySheet, t.title) });
    let groups = new Map<string, Group>(), applicants: { edge: number; academy: number; external: number; total: number } | null = null;
    if (internalSheet) {
      try {
        const applied: { title: string; values: Values }[] = [];
        for (const t of (await src.tabs(internalSheet)).filter((x) => isAppliedTab(x.title))) applied.push({ title: t.title, values: await src.values(internalSheet, t.title) });
        groups = groupsOf(applied, String(c.job_id ?? ''));
        const all = [...groups.values()];
        applicants = { edge: all.filter((g) => g === 'edge').length, academy: all.filter((g) => g === 'academy').length, external: all.filter((g) => g === 'external').length, total: all.length };
      } catch { /* the internal sheet is optional here */ }
    }
    const sheet = { ...summarise(tabs, groups), applicants };
    await q(`insert into psm_tracker.company_stats (stats_key, data, checked_at) values ($1,$2,$3)
             on conflict (stats_key) do update set data = excluded.data, checked_at = excluded.checked_at`, [cacheKey, JSON.stringify(sheet), now]);
    return { info, sheet, checkedAt: now, error: '' };
  } catch (e: any) {
    return cached ? { ...cached, error: 'Showing the last numbers: ' + String(e?.message ?? e).slice(0, 160) } : { info, sheet: null, checkedAt: '', error: String(e?.message ?? e) };
  }
}
