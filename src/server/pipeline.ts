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
const IN_PIPELINE = /^(yet to start|interview in progress)$/i;

/** The saved-numbers key of a company: its company sheet, internal sheet and job. '' when it has no company sheet. */
function pipeKey(c: { links?: unknown; job_id?: unknown }) {
  let links: Record<string, string> = {}; try { links = JSON.parse(String(c.links || '{}')); } catch { /* none */ }
  const company = parseSheetLink(links.company ?? '').id, internal = parseSheetLink(links.internal ?? '').id;
  return company ? `pipe5|${company}|${internal}|${c.job_id}` : '';
}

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
  if (/no[- ]?show|absent|did not (attend|join|complete)|not attended/.test(t)) return 'noshow';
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
  tab: string; mobile: string; email: string; keys: string[]; name: string; college: string; verdicts: { round: string; value: string; verdict: Verdict }[]; hired: boolean;
}

/** Pure: one company tab → one entry per candidate (null when the tab has no candidate table). */
export function readCompanyTab(tab: string, values: Values): { people: TabPeople[]; rounds: string[] } | null {
  const hr = values.slice(0, 12).findIndex((r) => (r ?? []).some((c) => MOBILE.test(norm(c))));
  if (hr < 0) return null;
  const head = (values[hr] ?? []).map((c) => cellText(c).replace(/\s+/g, ' ').trim());
  const mobileCol = head.findIndex((h) => MOBILE.test(norm(h)) && !/alt|parent|guardian|whatsapp/.test(norm(h)));
  const nameCol = head.findIndex((h) => /^(full ?name|name|candidate( name)?)\b/.test(norm(h)));
  const emailCol = head.findIndex((h) => /^(e-?mail|mail)( ?id)?\b/.test(norm(h)) && !/alt/.test(norm(h)));
  const collegeCol = head.findIndex((h) => /^bachelors? college|^college/.test(norm(h)));
  const roundCols = head.map((h, i) => (h && ROUND_HEAD.test(norm(h)) && !NOT_ROUND.test(norm(h)) ? i : -1)).filter((i) => i >= 0);
  if (mobileCol < 0 || !roundCols.length) return null;
  const people: TabPeople[] = [];
  for (const row of values.slice(hr + 1)) {
    if (!row) continue;
    const raw = cellText(row[mobileCol]);
    const mobile = normalizeMobile(raw).value || (raw.match(/\d{10}/)?.[0] ?? '');
    const name = nameCol >= 0 ? cellText(row[nameCol]) : '';
    if (!mobile && !name) continue;
    // a value that just repeats the header is not an answer
    const verdicts = roundCols.map((c) => ({ round: head[c], value: cellText(row[c]), verdict: norm(row[c]) === norm(head[c]) ? '' : verdictOf(cellText(row[c])) })).filter((x) => x.verdict) as TabPeople['verdicts'];
    const email = emailCol >= 0 ? cellText(row[emailCol]).trim().toLowerCase() : '';
    // a cell may hold two numbers ("8708092140/ 9416250394"): every one of them is a way to find the person
    const keys = [...new Set([...(raw.replace(/\D+/g, ' ').match(/\d{10,12}/g) ?? []).map((d) => d.slice(-10)), mobile, email ? 'e:' + email : ''].filter(Boolean))];
    people.push({ tab, mobile, email, keys, name, college: collegeCol >= 0 ? cellText(row[collegeCol]) : '', verdicts, hired: roundCols.some((c) => HIRED.test(cellText(row[c]))) });
  }
  return { people, rounds: roundCols.map((c) => head[c]) };
}

type Person = TabPeople & { batch: string };

/** Pure: the numbers of a set of people (one batch, or the whole sheet). */
function tally(people: Person[], roundNames: string[], groups: Map<string, string>) {
  const stat = new Map<string, RoundStat>();
  roundNames.forEach((n) => { if (!stat.has(norm(n))) stat.set(norm(n), { name: n, selected: 0, rejected: 0, noShow: 0, pending: 0 }); });
  for (const p of people) for (const v of p.verdicts) {
    const s = stat.get(norm(v.round));
    if (!s) continue;
    if (v.verdict === 'selected') s.selected++; else if (v.verdict === 'rejected') s.rejected++; else if (v.verdict === 'noshow') s.noShow++; else s.pending++;
  }
  const group = (p: TabPeople): string => { for (const k of p.keys) { const g = groups.get(k); if (g) return g; } return 'unknown'; };
  const count = (g: string) => people.filter((p) => group(p) === g).length;
  return {
    candidates: people.length,
    rounds: [...stat.values()],
    inProcess: { edge: count('edge'), academy: count('academy'), launchpad: count('launchpad'), external: count('external'), unknown: count('unknown') },
    hired: people.filter((p) => p.hired).map((p) => ({ name: p.name, mobile: p.mobile, batch: p.batch, group: group(p) })),
    rejected: people.filter((p) => p.verdicts.some((v) => v.verdict === 'rejected') && !p.hired).map((p) => {
      const last = [...p.verdicts].reverse().find((v) => v.verdict === 'rejected')!;
      return { name: p.name, mobile: p.mobile, batch: p.batch, round: last.round, group: group(p) };
    }),
  };
}

/** Pure: merge the tabs of one company sheet into the numbers the pop-up shows (whole sheet + one set per batch tab). */
export function summarise(tabs: { title: string; values: Values }[], groups: Map<string, string>) {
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

// ------------------------------------------------------------------ Edge / Academy / Launchpad of the internal sheet, per person
export type PGroup = Group | 'launchpad';
const PRANK: Record<PGroup, number> = { launchpad: 4, edge: 3, academy: 2, external: 1 };
const LAUNCHPAD_TAB = /launch ?-?pad/, EDGE_FORM_TAB = /\bedge\b.*appl|appl.*\bedge\b/, ELIGIBLE_TAB = /^eligible (students?|users?)$/;
export const isPeopleTab = (title: string) => isAppliedTab(title) || LAUNCHPAD_TAB.test(norm(title)) || EDGE_FORM_TAB.test(norm(title)) || ELIGIBLE_TAB.test(norm(title));

interface Entry { g: PGroup; applied: boolean }
/**
 * Pure: who is Edge / Academy / Launchpad, from the internal sheet's tabs (Applied Users, Edge Applied, Launchpad Applied, Eligible Students).
 * Every mobile number of a row (also the alternate one) and the e-mail find the person. A Launchpad applicant is Launchpad only.
 * `lookup` is for matching the company sheet; `applied` counts only people who really applied.
 */
export function groupsOf(tabs: { title: string; values: Values }[], jobId: string) {
  const lookup = new Map<string, Entry>(), all = new Set<Entry>();
  for (const tab of tabs) {
    const title = norm(tab.title);
    const launchpad = LAUNCHPAD_TAB.test(title), edgeForm = !launchpad && EDGE_FORM_TAB.test(title) && !isAppliedTab(tab.title), eligible = ELIGIBLE_TAB.test(title);
    const hr = tab.values.slice(0, 6).findIndex((r) => (r ?? []).some((c) => /(mobile|phone)/.test(norm(c))));
    if (hr < 0) continue;
    const head = (tab.values[hr] ?? []).map((c) => norm(c).replace(/_/g, ' '));
    const phones = head.map((h, i) => (/(mobile|phone)/.test(h) ? i : -1)).filter((i) => i >= 0);
    const find = (re: RegExp) => head.findIndex((h) => re.test(h));
    const C = { email: find(/^(e-?mail|mail)( ?id)?\b/), job: find(/^job[ _]?id$/), product: find(/^product/), interested: find(/^are you interested/) };
    if (C.product < 0 && !launchpad && !edgeForm) continue;
    let rows = tab.values.slice(hr + 1).filter(Boolean);
    const mine = jobId && C.job >= 0 ? rows.filter((r) => norm(r[C.job]) === norm(jobId)) : [];
    if (mine.length) rows = mine;
    for (const r of rows) {
      if (/^no\b/i.test(cellText(r[C.interested]))) continue;
      const g: PGroup | null = launchpad ? 'launchpad' : edgeForm ? 'edge' : (cellText(r[C.product]) ? groupOf(cellText(r[C.product])) : null);
      if (!g) continue;
      const keys = new Set<string>();
      for (const i of phones) { const m = normalizeMobile(cellText(r[i])).value; if (m) keys.add(m); }
      if (C.email >= 0 && cellText(r[C.email]).includes('@')) keys.add('e:' + cellText(r[C.email]).trim().toLowerCase());
      if (!keys.size) continue;
      const found = [...keys].map((k) => lookup.get(k)).find(Boolean);
      const e: Entry = found ?? { g, applied: !eligible };
      if (found) {
        // people who applied beat people who are only eligible; then Launchpad > Edge > Academy > external
        if ((!eligible && !found.applied) || (!eligible === found.applied && PRANK[g] > PRANK[found.g])) { found.g = g; found.applied = found.applied || !eligible; }
      }
      const ent = found ?? e;
      all.add(ent);
      keys.forEach((k) => { if (!lookup.has(k)) lookup.set(k, ent); });
    }
  }
  const applied = [...all].filter((e) => e.applied);
  const n = (g: PGroup) => applied.filter((e) => e.g === g).length;
  return { groups: new Map([...lookup].map(([k, e]) => [k, e.g] as [string, string])), applicants: { edge: n('edge'), academy: n('academy'), launchpad: n('launchpad'), external: n('external'), total: applied.length } };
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

  const cacheKey = pipeKey(c), now = formatTimestamp();
  const old = (await q(`select data, checked_at from psm_tracker.company_stats where stats_key = $1`, [cacheKey])).rows[0];
  const cached = old ? { info, sheet: JSON.parse(String(old.data)), checkedAt: String(old.checked_at), error: '' } : null;
  const ageMin = (t: string) => (Date.parse(now.replace(' ', 'T')) - Date.parse(t.replace(' ', 'T'))) / 60_000;
  if (cached && !opts.force && opts.stale) return { ...cached, stale: ageMin(cached.checkedAt) >= FRESH_MIN }; // instant: what was saved last, however old
  if (cached && !opts.force && ageMin(cached.checkedAt) < FRESH_MIN) return { ...cached, stale: false };
  try {
    const src = opts.src ?? await withAccountFallback(sheetSource());
    // company tabs and internal sheet tabs are read side by side (a big company used to take half a minute one after the other)
    const readAll = async (id: string, keep: (title: string) => boolean, limit: number) =>
      Promise.all((await src.tabs(id)).filter((t) => keep(t.title)).slice(0, limit).map(async (t) => ({ title: t.title, values: await src.values(id, t.title) })));
    let groups = new Map<string, string>(), applicants: { edge: number; academy: number; launchpad: number; external: number; total: number } | null = null, matchError = '';
    const internalRead = internalSheet ? readAll(internalSheet, isPeopleTab, 8).catch((e: any) => { matchError = String(e?.message ?? e).slice(0, 160); return null; }) : Promise.resolve(null); // the internal sheet is optional here
    const tabs: { title: string; values: Values }[] = await readAll(companySheet, () => true, 12);
    const applied = await internalRead;
    if (applied) { const r = groupsOf(applied, String(c.job_id ?? '')); groups = r.groups; applicants = r.applicants; }
    const modOf = async (id: string) => (id ? await src.modifiedAt(id).catch(() => '') : '');
    const srcMod = { company: await modOf(companySheet), internal: await modOf(internalSheet) }; // lets the background refresh see what changed
    const sheet = { ...summarise(tabs, groups), applicants, matchError, srcMod };
    await q(`insert into psm_tracker.company_stats (stats_key, data, checked_at) values ($1,$2,$3)
             on conflict (stats_key) do update set data = excluded.data, checked_at = excluded.checked_at`, [cacheKey, JSON.stringify(sheet), now]);
    return { info, sheet, checkedAt: now, error: '' };
  } catch (e: any) {
    return cached ? { ...cached, error: 'Showing the last numbers: ' + String(e?.message ?? e).slice(0, 160) } : { info, sheet: null, checkedAt: '', error: String(e?.message ?? e) };
  }
}

// ------------------------------------------------------------------ saved numbers for the list, and the background refresh
/** What the list shows per company, from the saved numbers only (no sheet is read here). */
export async function companyStatsList() {
  const rows = (await q(`select key, links, job_id from psm_tracker.crp_companies where present`)).rows;
  const saved = new Map((await q(`select stats_key, data, checked_at from psm_tracker.company_stats where stats_key like 'pipe5|%'`)).rows.map((r) => [String(r.stats_key), r]));
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    const s = saved.get(pipeKey(r));
    if (!s) continue;
    let d: any; try { d = JSON.parse(String(s.data)); } catch { continue; }
    out[String(r.key)] = { checkedAt: String(s.checked_at), candidates: d.candidates, inProcess: d.inProcess, applicants: d.applicants ?? null, rounds: d.rounds ?? [] };
  }
  return out;
}

let refreshing = false;
/**
 * Keeps the saved numbers up to date without anyone opening a pop-up: companies of the ISEs linked to a user, those in the
 * pipeline first. A company is read again only when its company sheet or internal sheet changed (or was never read), a few
 * per call, so Google's read limit stays far away.
 */
export async function refreshPipelines(src: SheetSource, opts: { budgetMs?: number; max?: number } = {}) {
  if (refreshing) return { read: 0, checked: 0 };
  refreshing = true;
  const t0 = Date.now(), budget = opts.budgetMs ?? 9_000, max = opts.max ?? 4;
  let read = 0, checked = 0;
  try {
    const pcs = (await q(`select pc_names from psm_tracker.users where pc_names <> ''`)).rows.flatMap((u) => String(u.pc_names).split(',').map((x) => x.trim()).filter(Boolean));
    const rows = (await q(`select key, links, job_id, stage, ise from psm_tracker.crp_companies where present`)).rows
      .filter((r) => pipeKey(r) && pcs.some((p) => matchesPc(String(r.ise), p)));
    const saved = new Map((await q(`select stats_key, data, checked_at from psm_tracker.company_stats where stats_key like 'pipe5|%'`)).rows.map((r) => [String(r.stats_key), r]));
    const now = formatTimestamp();
    const age = (t: string) => (Date.parse(now.replace(' ', 'T')) - Date.parse(t.replace(' ', 'T'))) / 60_000;
    const todo = rows.map((r) => ({ r, s: saved.get(pipeKey(r)), hot: IN_PIPELINE.test(String(r.stage).trim()) }))
      .filter((x) => !x.s || age(String(x.s.checked_at)) >= (x.hot ? 2 : 30))
      // never read first, then the pipeline ones, then whoever was checked longest ago
      .sort((a, b) => Number(!!a.s) - Number(!!b.s) || Number(b.hot) - Number(a.hot) || String(a.s?.checked_at ?? '').localeCompare(String(b.s?.checked_at ?? '')));
    for (const x of todo) {
      if (checked >= max || Date.now() - t0 > budget) break;
      checked++;
      try {
        if (x.s) {
          let old: any = {}; try { old = JSON.parse(String(x.s.data)); } catch { /* re-read below */ }
          let links: Record<string, string> = {}; try { links = JSON.parse(String(x.r.links || '{}')); } catch { /* none */ }
          const cid = parseSheetLink(links.company ?? '').id, iid = parseSheetLink(links.internal ?? '').id;
          const [cm, im] = await Promise.all([src.modifiedAt(cid).catch(() => ''), iid ? src.modifiedAt(iid).catch(() => '') : Promise.resolve('')]);
          if (old.srcMod && cm && cm === old.srcMod.company && im === old.srcMod.internal) {
            await q(`update psm_tracker.company_stats set checked_at = $2 where stats_key = $1`, [pipeKey(x.r), now]); // nothing changed
            continue;
          }
        }
        await companyPipeline(String(x.r.key), { src, force: true });
        read++;
      } catch { /* one company never stops the others */ }
    }
  } finally { refreshing = false; }
  return { read, checked };
}
