/**
 * The Drill-downs tab. Lists every company that has drill-down Docs, shows one candidate's note, and merges a whole round
 * into one overview: the repeated questions, the pattern of topics and a final question list.
 *
 * Nothing is invented: the AI only POINTS at text. Every question it returns must be an exact excerpt of the note it came
 * from (checked here in code; anything that is not is thrown away), repeats are groups of those excerpts, and every count is
 * counted here, not by the AI. The Docs are only read.
 */
import crypto from 'node:crypto';
import { formatTimestamp } from '@/core';
import { generateText } from './ai';
import { q } from './db';
import { badRequest, notFound } from './errors';
import { allCompanyDocs, readCompanyDocs, redact, type DocTab } from './drilldowns';

// ------------------------------------------------------------------ titles
/** "Yamanoorappa - TR2" → candidate + round. */
export function parseTitle(title: string): { candidate: string; round: string } {
  const t = title.replace(/\s*›\s*/g, ' › ').trim();
  const m = t.match(/^(.*\S)\s*[-–—_]\s*([A-Za-z]{1,12}[\s-]?\d{0,2}|[A-Za-z ]{2,14})\s*$/);
  if (!m) return { candidate: t, round: '' };
  const round = m[2].trim().toUpperCase().replace(/[\s-]+/g, '');
  return /^(TR\d?|HR|MR|R\d|ROUND\d|L\d|MANAGERIAL|TECHNICAL|ASSESSMENT|SCREENING|ASSIGNMENT|FINAL|CULTURAL|BARRAISER|CODING|DSA|LLD|HLD)$/.test(round) ? { candidate: m[1].trim(), round } : { candidate: t, round: '' };
}

/** Pure: the part of a note after "Remarks" (the interview flow and performance), word for word. */
export function remarksOf(text: string): string {
  const m = text.match(/^[ \t]*remarks?\s*[:\-–—]?.*$/im);
  if (!m || m.index === undefined) return '';
  return text.slice(m.index).replace(/^[ \t]*remarks?\s*[:\-–—]?[ \t]*/i, '').trim();
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Pure: is this excerpt really in the note? (ignoring case, bullets, quotes and spacing) */
export function isExcerpt(source: string, excerpt: string): boolean {
  const e = norm(excerpt);
  return e.length >= 8 && norm(source).includes(e);
}

// ------------------------------------------------------------------ lists
/** One card per company (never per JD): companies with more than one JD are opened through drillCompanyJds first. */
export async function drillCompanies() {
  const all = await allCompanyDocs();
  const byCompany = new Map<string, { key: string; name: string; docIds: Set<string>; interviews: number; jds: Set<string> }>();
  for (const [k, v] of all) {
    const e = byCompany.get(v.companyKey) ?? { key: v.companyKey, name: v.companyName, docIds: new Set<string>(), interviews: 0, jds: new Set<string>() };
    v.ids.forEach((id) => e.docIds.add(id));
    e.interviews += v.interviews;
    e.jds.add(k);
    byCompany.set(v.companyKey, e);
  }
  const companies = [...byCompany.values()]
    .map((e) => ({ key: e.key, name: e.name, docs: e.docIds.size, interviews: e.interviews, jds: e.jds.size }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { companies };
}

/** The JDs of one company (its drill-down documents are never merged across them). */
export async function drillCompanyJds(companyKey: string) {
  const all = await allCompanyDocs();
  const matches = [...all].filter(([, v]) => v.companyKey === companyKey);
  if (!matches.length) throw notFound('This company has no drill-down document yet.');
  const jds = matches.map(([k, v]) => ({ key: k, label: v.name, interviews: v.interviews, docs: v.ids.length }))
    .sort((a, b) => b.interviews - a.interviews || a.label.localeCompare(b.label));
  return { key: companyKey, name: matches[0][1].companyName, jds };
}

const MAX_SHOWN = 30_000;

export async function drillCompany(key: string) {
  const entry = (await allCompanyDocs()).get(key);
  if (!entry) throw notFound('This company has no drill-down document yet.');
  const { docs, problems, linked } = await readCompanyDocs(entry.name, entry.ids);
  const tabs = docs.flatMap((d) => d.tabs.map((t) => {
    const p = parseTitle(t.title);
    return {
      key: `${d.docId}/${t.id}`, title: t.title, candidate: p.candidate, round: p.round, docTitle: d.title,
      link: `https://docs.google.com/document/d/${d.docId}/edit?tab=${encodeURIComponent(t.id)}`, empty: t.text.trim().length < 40,
      text: t.text.trim().slice(0, MAX_SHOWN), remarks: remarksOf(t.text).slice(0, 4000),
    };
  }));
  const rounds = [...new Set(tabs.map((t) => t.round).filter(Boolean))].sort();
  return { key, name: entry.name, linked, problems, docs: docs.map((d) => ({ docId: d.docId, title: d.title, link: `https://docs.google.com/document/d/${d.docId}/edit` })), rounds, tabs };
}

// ------------------------------------------------------------------ the AI steps (they only point at text)
interface Item { tab: number; topic: string; text: string }

const EXTRACT = `You list the questions asked in ONE interview note.
Rules:
- Copy each question or task EXACTLY as written in the note (copy-paste, same words). Never paraphrase, shorten, translate, merge or add anything.
- One item per question or task. A heading with several questions below it is several items.
- "topic" is the heading of the note that the question sits under, copied as written. If there is no heading, use "General".
- Ignore the date, names, links and the remarks / performance part.
- If the note contains no question, return an empty list.
Answer with JSON only, in this shape: {"questions":[{"topic":"","text":""}]}`;

const CATEGORIES = ['Data structures & algorithms', 'Low-level design', 'High-level design', 'Projects & resume', 'Programming language / framework', 'Databases / SQL', 'Operating systems / networks', 'AI / ML', 'Behavioural / HR', 'Other'];

const GROUP = `You are given numbered interview questions (id | note | topic | question) copied from several interview notes of one company.
Do two things:
1. "groups": find questions that ask the SAME thing (the same problem, concept or project question), even if the words differ. Only list groups with two or more ids from different notes. Never group questions that are merely about the same broad topic. Each id belongs to at most one group. "label" is a short name (max 8 words) for what is asked.
2. "categories": for EVERY id, pick exactly one category from: ${CATEGORIES.map((c) => `"${c}"`).join(', ')}.
Answer with JSON only: {"groups":[{"label":"","ids":[1,2]}],"categories":{"1":"Low-level design"}}`;

function jsonOf(text: string): any {
  const t = text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('The AI did not answer in the expected form.');
  return JSON.parse(t.slice(a, b + 1));
}

const sha = (s: string) => crypto.createHash('sha1').update(s).digest('hex');

async function extractOne(text: string, f?: typeof fetch): Promise<{ items: { topic: string; text: string }[]; dropped: number; model: string }> {
  const h = sha('x1|' + text);
  const hit = (await q(`select items, model from psm_tracker.drill_extracts where text_hash = $1`, [h])).rows[0];
  if (hit) { const v = JSON.parse(String(hit.items)); return { items: v.items, dropped: v.dropped ?? 0, model: String(hit.model) }; }
  const out = await generateText(EXTRACT, redact(text), f);
  const parsed = jsonOf(out.text);
  const raw: any[] = Array.isArray(parsed.questions) ? parsed.questions : [];
  const items = raw.map((x) => ({ topic: String(x?.topic ?? 'General').trim().slice(0, 120) || 'General', text: String(x?.text ?? '').trim().slice(0, 700) }))
    .filter((x) => isExcerpt(text, x.text));
  const seen = new Set<string>();
  const unique = items.filter((x) => { const k = norm(x.text); if (seen.has(k)) return false; seen.add(k); return true; });
  const dropped = raw.length - items.length;
  await q(`insert into psm_tracker.drill_extracts (text_hash, items, model, created_at) values ($1,$2,$3,$4) on conflict (text_hash) do nothing`,
    [h, JSON.stringify({ items: unique, dropped }), out.model, formatTimestamp()]);
  return { items: unique, dropped, model: out.model };
}

/** Plain word-overlap grouping, used only when the AI cannot be reached for the grouping step. */
function overlapGroups(items: Item[]): number[][] {
  const bag = items.map((i) => new Set(norm(i.text).split(' ').filter((w) => w.length > 2)));
  const groups: number[][] = [];
  const used = new Set<number>();
  for (let a = 0; a < items.length; a++) {
    if (used.has(a)) continue;
    const g = [a];
    for (let b = a + 1; b < items.length; b++) {
      if (used.has(b) || items[b].tab === items[a].tab) continue;
      const inter = [...bag[a]].filter((w) => bag[b].has(w)).length;
      if (inter >= 3 && inter / (bag[a].size + bag[b].size - inter) >= 0.6) g.push(b);
    }
    if (g.length > 1 && new Set(g.map((i) => items[i].tab)).size > 1) { g.forEach((i) => used.add(i)); groups.push(g); }
  }
  return groups;
}

export interface Analysis {
  company: string; round: string; candidates: { key: string; candidate: string; round: string; link: string; questions: number; remarks: string }[];
  total: number; repeatedCount: number; dropped: number; grouping: 'ai' | 'words'; model: string; generatedAt: string;
  pattern: { category: string; candidates: number; questions: number }[];
  repeated: { label: string; count: number; of: number; category: string; text: string; asked: { candidate: string; text: string }[] }[];
  byCategory: { category: string; items: { text: string; count: number; candidates: string[] }[] }[];
}

const MAX_TABS = 25;

export async function analyseDrilldowns(key: string, body: any, f?: typeof fetch): Promise<Analysis> {
  const wanted: string[] = Array.isArray(body?.tabs) ? Array.from(new Set<string>(body.tabs.map(String))) : [];
  if (!wanted.length) throw badRequest('Tick at least one drill-down.');
  if (wanted.length > MAX_TABS) throw badRequest(`Tick at most ${MAX_TABS} drill-downs at a time.`);
  const view = await drillCompany(key);
  const raw = new Map<string, DocTab & { docId: string }>();
  // the full text (not the clipped display text) is analysed
  const entry = (await allCompanyDocs()).get(key)!;
  const read = await readCompanyDocs(entry.name, entry.ids);
  read.docs.forEach((d) => d.tabs.forEach((t) => raw.set(`${d.docId}/${t.id}`, { ...t, docId: d.docId })));
  const picked = wanted.map((k) => ({ k, t: raw.get(k), meta: view.tabs.find((x) => x.key === k) })).filter((x) => x.t && x.meta) as { k: string; t: DocTab; meta: (typeof view.tabs)[number] }[];
  if (picked.length !== wanted.length) throw badRequest('A selected drill-down is no longer in the document. Close this and open the company again.');

  const cacheKey = sha('a1|' + key + '|' + picked.map((p) => sha(p.t.text)).sort().join(','));
  const cached = (await q(`select data from psm_tracker.drill_analyses where analysis_hash = $1`, [cacheKey])).rows[0];
  if (cached) return JSON.parse(String(cached.data));

  // 1. the questions of every note, each one an exact excerpt
  const extracted: Awaited<ReturnType<typeof extractOne>>[] = [];
  const queue = picked.map((p, i) => i);
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let i = queue.shift(); i !== undefined; i = queue.shift()) extracted[i] = await extractOne(picked[i].t.text, f);
  }));
  const items: Item[] = [];
  extracted.forEach((e, tab) => e.items.forEach((x) => items.push({ tab, topic: x.topic, text: x.text })));
  if (!items.length) throw badRequest('No questions could be found in the selected drill-downs.');

  // 2. which of them ask the same thing, and which category each belongs to
  let groups: { label: string; ids: number[] }[] = [];
  let category = new Map<number, string>();
  let grouping: Analysis['grouping'] = 'ai', model = extracted[0]?.model ?? '';
  try {
    const list = items.map((it, i) => `${i + 1} | note ${it.tab + 1} | ${it.topic} | ${it.text.replace(/\s+/g, ' ')}`).join('\n');
    const out = await generateText(GROUP, list, f);
    model = out.model;
    const j = jsonOf(out.text);
    const taken = new Set<number>();
    for (const g of Array.isArray(j.groups) ? j.groups : []) {
      const ids = (Array.isArray(g?.ids) ? g.ids : []).map((n: any) => Number(n) - 1).filter((n: number) => Number.isInteger(n) && n >= 0 && n < items.length && !taken.has(n));
      if (new Set(ids.map((n: number) => items[n].tab)).size < 2) continue; // a repeat needs two different notes
      ids.forEach((n: number) => taken.add(n));
      groups.push({ label: String(g?.label ?? '').trim().slice(0, 90), ids });
    }
    for (const [k, v] of Object.entries(j.categories ?? {})) {
      const n = Number(k) - 1, c = String(v);
      if (n >= 0 && n < items.length) category.set(n, CATEGORIES.includes(c) ? c : 'Other');
    }
  } catch (e: any) {
    console.warn('[drill] grouping by AI failed, using word overlap:', e?.message ?? e);
    grouping = 'words';
    groups = overlapGroups(items).map((ids) => ({ label: '', ids }));
  }
  const catOf = (i: number) => category.get(i) ?? (grouping === 'words' ? items[i].topic : 'Other');

  // 3. everything below is counted here
  const who = (tab: number) => picked[tab].meta.candidate || `Note ${tab + 1}`;
  const grouped = new Set(groups.flatMap((g) => g.ids));
  const longest = (ids: number[]) => ids.reduce((a, b) => (items[b].text.length > items[a].text.length ? b : a), ids[0]);
  const repeated = groups.map((g) => {
    const rep = longest(g.ids);
    const tabs = new Set(g.ids.map((i) => items[i].tab));
    return { label: g.label || items[rep].text.slice(0, 80), count: tabs.size, of: picked.length, category: catOf(rep), text: items[rep].text,
      asked: g.ids.map((i) => ({ candidate: who(items[i].tab), text: items[i].text })) };
  }).sort((a, b) => b.count - a.count);

  const finalItems = [
    ...repeated.map((r) => ({ category: r.category, text: r.text, count: r.count, candidates: [...new Set(r.asked.map((a) => a.candidate))] })),
    ...items.map((it, i) => ({ it, i })).filter(({ i }) => !grouped.has(i)).map(({ it, i }) => ({ category: catOf(i), text: it.text, count: 1, candidates: [who(it.tab)] })),
  ];
  const cats = [...new Set(finalItems.map((x) => x.category))];
  const byCategory = cats.map((c) => ({ category: c, items: finalItems.filter((x) => x.category === c).sort((a, b) => b.count - a.count) }))
    .sort((a, b) => b.items.reduce((s, x) => s + x.count, 0) - a.items.reduce((s, x) => s + x.count, 0));
  const pattern = cats.map((c) => ({
    category: c, questions: items.filter((_, i) => catOf(i) === c).length,
    candidates: new Set(items.map((it, i) => ({ it, i })).filter(({ i }) => catOf(i) === c).map(({ it }) => it.tab)).size,
  })).sort((a, b) => b.candidates - a.candidates || b.questions - a.questions);

  const result: Analysis = {
    company: view.name, round: [...new Set(picked.map((p) => p.meta.round).filter(Boolean))].join(', ') || 'Selected drill-downs',
    candidates: picked.map((p, i) => ({ key: p.k, candidate: p.meta.candidate, round: p.meta.round, link: p.meta.link, questions: extracted[i].items.length, remarks: p.meta.remarks })),
    total: items.length, repeatedCount: repeated.length, dropped: extracted.reduce((s, e) => s + e.dropped, 0), grouping, model, generatedAt: formatTimestamp(),
    pattern, repeated, byCategory,
  };
  await q(`insert into psm_tracker.drill_analyses (analysis_hash, data, created_at) values ($1,$2,$3) on conflict (analysis_hash) do update set data = excluded.data, created_at = excluded.created_at`,
    [cacheKey, JSON.stringify(result), result.generatedAt]);
  return result;
}
