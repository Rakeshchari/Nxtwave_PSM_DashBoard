/**
 * Prep documents. Every company has a Google Doc of drill-downs with one tab per candidate and round
 * (linked in the "Drilldown link" column). The PSM ticks past tabs of the same company and the portal writes
 * a prep document from them with the admin's prompt. The Docs are only ever read; no sheet is written.
 */
import crypto from 'node:crypto';
import { cellText, formatTimestamp, type Caller } from '@/core';
import { aiReady, generateText } from './ai';
import { q } from './db';
import { badRequest, forbidden, notFound } from './errors';
import { accountWriter } from './google-account';
import { guideDocx } from './prep-docx';
import { loadRow } from './prep';
import { S, getSetting, setSetting } from './settings';

export interface DocTab { id: string; title: string; text: string }
export interface DrillDoc { title: string; tabs: DocTab[] }
export type DocReader = (docId: string) => Promise<DrillDoc>;

const defaultReader: DocReader = async (docId) => {
  const acc = await accountWriter();
  if (!acc) throw badRequest('Connect a Google account first (Admin → Settings & imports).');
  return acc.document(docId);
};
let reader = defaultReader;
const recent = new Map<string, { at: number; doc: Promise<DrillDoc> }>();
/** A Doc was just changed: read it again next time. */
export function forgetDoc(id: string) { recent.delete(id); }
/** Tests only. */
export function setDocReader(r: DocReader | null) { reader = r ?? defaultReader; recent.clear(); }

/** A Doc read in the last two minutes is not read again (opening the list, then generating). */
function readDoc(id: string): Promise<DrillDoc> {
  const hit = recent.get(id);
  if (hit && Date.now() - hit.at < 120_000) return hit.doc;
  const doc = reader(id);
  recent.set(id, { at: Date.now(), doc });
  doc.catch(() => recent.delete(id));
  return doc;
}

export type DocPublisher = (title: string, docx: Buffer) => Promise<{ url: string; shared: string }>;
const defaultPublisher: DocPublisher = async (title, docx) => {
  const acc = await accountWriter();
  if (!acc) throw badRequest('Connect a Google account first (Admin → Settings & imports).');
  return acc.createSharedDoc(title, docx);
};
let publisher = defaultPublisher;
/** Tests only. */
export function setDocPublisher(p: DocPublisher | null) { publisher = p ?? defaultPublisher; }

export type DocTrasher = (url: string) => Promise<boolean>;
const defaultTrasher: DocTrasher = async (url) => (await accountWriter())?.trashDoc(url) ?? false;
let trasher = defaultTrasher;
/** Tests only. */
export function setDocTrasher(t: DocTrasher | null) { trasher = t ?? defaultTrasher; }

export const DEFAULT_PROMPT = `You are preparing a candidate for an upcoming interview.
You are given drill-downs (notes of what was asked) from earlier interviews at the same company.

Write a preparation document in Markdown with these sections:
1. Interview overview: the rounds and what each one checks.
2. Most asked questions, grouped by topic. Mark the ones that came up more than once.
3. Coding / practical questions, with a short approach for each.
4. Project and HR questions.
5. Preparation plan: what to revise first.

Use only what is in the drill-downs. Do not invent questions the company asked. Do not name the earlier candidates.
However many drill-downs you are given, synthesize: group repeated questions together instead of listing every
occurrence, and keep the whole document to roughly 5-7 pages. Prefer naming a pattern ("asked in 6 of 9 drill-downs")
over quoting every instance of it.`;

export async function getPrompt() {
  const saved = await getSetting(S.PREP_PROMPT);
  return { prompt: saved || DEFAULT_PROMPT, custom: !!saved, updatedAt: await getSetting(S.PREP_PROMPT_AT), aiReady: aiReady() };
}

export async function savePrompt(caller: Caller, prompt: unknown) {
  const text = String(prompt ?? '').trim();
  if (text.length > 100_000) throw badRequest('The prompt is too long (1,00,000 characters at most, reference documents included).');
  await setSetting(S.PREP_PROMPT, text); // blank = back to the default
  await setSetting(S.PREP_PROMPT_AT, text ? `${formatTimestamp()} by ${caller.email}` : '');
  return getPrompt();
}

/** "PharmEasy - Backend role", "Stan- frontend batch-2", "Neurealm(New JD)" → "PharmEasy", "Stan", "Neurealm" (case kept, for display). */
export const baseName = (name: unknown) => cellText(name).split(/\||\(|\s[-–]|[-–]\s/)[0].trim();
/** → "pharmeasy", "stan", "neurealm" (for matching). */
export const companyKey = (name: unknown) => baseName(name).toLowerCase().replace(/[^a-z0-9]/g, '');
const roleKeyOf = (role: string) => role.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The role the CRP sheet has against a Job ID. This, not the Job ID itself, is what really tells two JDs of the
 * same company apart: a role that gets reposted later under a brand new Job ID is still the same JD, so grouping
 * by the raw Job ID (a per-posting id) was splitting one JD into several. A Job ID with no role on record yet
 * (or none at all) falls back to the company's one bucket, same as when there is no Job ID at all. */
const roleCache = new Map<string, { at: number; role: Promise<string> }>();
function roleOfJobId(jobId: unknown): Promise<string> {
  const jid = cellText(jobId).trim().toLowerCase();
  if (!jid) return Promise.resolve('');
  const hit = roleCache.get(jid);
  if (hit && Date.now() - hit.at < 120_000) return hit.role;
  const p = q(`select role from psm_tracker.crp_companies where lower(job_id) = $1 and role <> '' limit 1`, [jid]).then((r) => cellText(r.rows[0]?.role));
  roleCache.set(jid, { at: Date.now(), role: p });
  p.catch(() => roleCache.delete(jid));
  return p;
}
/** Tests only. */
export function forgetRoles() { roleCache.clear(); }

/** Same company, different JD (a different role) → kept apart, never merged into one drill-down bucket. */
export async function docGroupKey(name: unknown, jobId: unknown): Promise<string> {
  const base = companyKey(name);
  const role = roleKeyOf(await roleOfJobId(jobId));
  return role ? `${base}|${role}` : base;
}

const docIdOf = (link: unknown) => String(link ?? '').match(/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([\w-]{20,})/)?.[1] ?? '';

export interface DocGroup { name: string; companyKey: string; companyName: string; ids: string[]; interviews: number }

/** Every company+JD that has drill-down Docs: the Docs its interview rows link. A Doc that another JD's rows link
 * more often is a pasting mistake and is left out. */
export async function allCompanyDocs(): Promise<Map<string, DocGroup>> {
  const rows = (await q(`select company_name, fields_json from psm_tracker.prep_rows where present = true order by sheet_row desc`)).rows;
  const parsed = rows.map((r) => {
    let fields: Record<string, string> = {}; try { fields = JSON.parse(r.fields_json || '{}'); } catch { /* ignore */ }
    return { company: r.company_name as string, fields };
  });
  const jobIds = [...new Set(parsed.map((p) => cellText(p.fields.jobId).trim().toLowerCase()).filter(Boolean))];
  const roleRows = jobIds.length ? (await q(`select lower(job_id) as job_id, role from psm_tracker.crp_companies where lower(job_id) = any($1) and role <> ''`, [jobIds])).rows : [];
  const roleByJobId = new Map<string, string>(roleRows.map((r: any) => [String(r.job_id), String(r.role)]));

  const uses = new Map<string, Map<string, number>>();
  const names = new Map<string, Map<string, number>>();
  const companyNames = new Map<string, Map<string, number>>();
  const interviews = new Map<string, number>();
  const companyOf = new Map<string, string>();
  for (const { company, fields } of parsed) {
    const base = companyKey(company);
    if (!base) continue;
    const roleRaw = roleByJobId.get(cellText(fields.jobId).trim().toLowerCase()) ?? '';
    const role = roleKeyOf(roleRaw);
    const k = role ? `${base}|${role}` : base;
    companyOf.set(k, base);
    interviews.set(k, (interviews.get(k) ?? 0) + 1);
    const bn = baseName(company);
    const cn = companyNames.get(base) ?? new Map<string, number>(); cn.set(bn, (cn.get(bn) ?? 0) + 1); companyNames.set(base, cn);
    const id = docIdOf(fields.ddLink);
    if (!id) continue;
    const by = uses.get(id) ?? new Map<string, number>();
    by.set(k, (by.get(k) ?? 0) + 1);
    uses.set(id, by);
    const nm = names.get(k) ?? new Map<string, number>();
    const shown = role ? roleRaw : bn;
    nm.set(shown, (nm.get(shown) ?? 0) + 1);
    names.set(k, nm);
  }
  const topOf = (m: Map<string, number> | undefined, fallback: string) => (m && m.size ? [...m].sort((a, b) => b[1] - a[1])[0][0] : fallback);
  const out = new Map<string, DocGroup>();
  for (const [id, by] of uses) {
    const top = Math.max(...by.values());
    for (const [k, n] of by) {
      if (n < top) continue;
      const base = companyOf.get(k) ?? k;
      const e = out.get(k) ?? { name: topOf(names.get(k), k), companyKey: base, companyName: topOf(companyNames.get(base), base), ids: [], interviews: interviews.get(k) ?? 0 };
      if (e.ids.length < 6) e.ids.push(id);
      out.set(k, e);
    }
  }
  return out;
}

async function companyDocIds(company: string, jobId?: unknown): Promise<string[]> {
  const key = await docGroupKey(company, jobId);
  return key ? (await allCompanyDocs()).get(key)?.ids ?? [] : [];
}

export async function readCompanyDocs(company: string, idsGiven?: string[], jobId?: unknown) {
  const ids = idsGiven ?? await companyDocIds(company, jobId);
  const results = await Promise.allSettled(ids.map((id) => readDoc(id)));
  const docs: (DrillDoc & { docId: string })[] = [];
  const problems: string[] = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') docs.push({ docId: ids[i], ...r.value });
    else problems.push(String(r.reason?.message ?? r.reason));
  });
  return { docs, problems: Array.from(new Set(problems)), linked: ids.length };
}

const summary = (d: any) => {
  let sources: string[] = [];
  try { sources = JSON.parse(d.sources || '[]'); } catch { /* ignore */ }
  return { id: String(d.id), company: String(d.company_name), candidate: String(d.candidate_name), round: String(d.round), sources, model: String(d.model), createdBy: String(d.created_by), createdAt: String(d.created_at), docUrl: String(d.doc_url ?? ''), shared: String(d.shared ?? '') };
};

/** What the PSM can pick from, plus the documents already generated for this company. */
export async function drillOptions(caller: Caller, rowKey: string) {
  const row = await loadRow(caller, rowKey);
  let fields: Record<string, string> = {}; try { fields = JSON.parse(row.fields_json || '{}'); } catch { /* ignore */ }
  const { docs, problems, linked } = await readCompanyDocs(row.company_name, undefined, fields.jobId);
  const saved = await q(`select * from psm_tracker.prep_docs where company_key = $1 order by created_at desc limit 20`, [await docGroupKey(row.company_name, fields.jobId)]);
  return {
    company: cellText(row.company_name), linked, problems, aiReady: aiReady(),
    docs: docs.map((d) => ({
      docId: d.docId, title: d.title, link: `https://docs.google.com/document/d/${d.docId}/edit`,
      tabs: d.tabs.map((t) => ({ key: `${d.docId}/${t.id}`, title: t.title, empty: t.text.trim().length < 40 })),
    })),
    saved: saved.rows.map((d) => ({ ...summary(d), canDelete: caller.role === 'ADMIN' || caller.email === d.created_by })),
  };
}

/** Phone numbers and email addresses are not needed to prepare anyone, so they are not sent to the AI. */
export const redact = (text: string) => text
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
  .replace(/(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, '[phone]');

// No cap on how many drill-downs can be ticked; MAX_CHARS is only a technical backstop so an extreme
// selection fails with a clear message instead of a slow or broken AI call (Gemini's context window is
// far bigger than this; this just keeps every selection comfortably inside it).
const MAX_CHARS = 900_000;

export async function generatePrepDoc(caller: Caller, rowKey: string, body: any, f?: typeof fetch) {
  const row = await loadRow(caller, rowKey);
  let fields: Record<string, string> = {}; try { fields = JSON.parse(row.fields_json || '{}'); } catch { /* ignore */ }
  const wanted: string[] = Array.isArray(body?.tabs) ? Array.from(new Set<string>(body.tabs.map(String))) : [];
  if (!wanted.length) throw badRequest('Tick at least one past drill-down.');
  const { docs, problems } = await readCompanyDocs(row.company_name, undefined, fields.jobId);
  // only tabs of this company's own Docs (this JD's own, when it has a Job ID) can be picked
  const all = new Map<string, DocTab>();
  docs.forEach((d) => d.tabs.forEach((t) => all.set(`${d.docId}/${t.id}`, t)));
  const picked = wanted.map((k) => all.get(k)).filter(Boolean) as DocTab[];
  if (picked.length !== wanted.length) throw badRequest(problems[0] ?? 'A selected drill-down is no longer there. Close and open the list again.');
  if (picked.every((t) => t.text.trim().length < 40)) throw badRequest('The selected drill-downs are empty.');

  const role = cellText(fields.jobId) ? (await q(`select role from psm_tracker.crp_companies where lower(job_id) = lower($1) and role <> '' limit 1`, [cellText(fields.jobId)])).rows[0]?.role : '';
  const facts = [
    ['Company', row.company_name], ['Role', role], ['Upcoming round', fields.round], ['Number of past drill-downs given', String(picked.length)], ['Round plan', fields.za],
    ['Interview date', fields.interviewDate], ['Candidate being prepared', row.candidate_name],
  ].filter(([, v]) => cellText(v)).map(([k, v]) => `${k}: ${cellText(v)}`);
  const input = redact(`${facts.join('\n')}\n\n${picked.map((t, i) => `===== Past drill-down ${i + 1}: ${t.title} =====\n${t.text.trim()}`).join('\n\n')}`);
  if (input.length > MAX_CHARS) throw badRequest(`The selected drill-downs are too long together (${picked.length} ticked). Tick fewer.`);

  const out = await generateText((await getPrompt()).prompt, input, f);
  const id = 'PD-' + crypto.randomBytes(8).toString('hex');
  await q(
    `insert into psm_tracker.prep_docs (id, row_key, company_key, company_name, candidate_name, round, sources, content, model, created_by, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, rowKey, await docGroupKey(row.company_name, fields.jobId), cellText(row.company_name), cellText(row.candidate_name), cellText(fields.round),
      JSON.stringify(picked.map((t) => t.title)), out.text, out.model, caller.email, formatTimestamp()]);
  // the document is already saved: if Google refuses, it can be created later from the same screen
  try { return await publishPrepDoc(caller, id); } catch (e: any) { return { ...(await getPrepDoc(id)), docError: String(e?.message ?? e) }; }
}

/** Makes the Google Doc of a saved prep document (once). */
export async function publishPrepDoc(caller: Caller, id: string) {
  const d = await getPrepDoc(id);
  if (d.docUrl) return d;
  if (caller.role !== 'ADMIN' && caller.email !== d.createdBy) throw forbidden('Only the person who made this document or an admin can create its Google Doc.');
  const title = [d.company, d.round, 'Interview prep'].filter(Boolean).join(' - ');
  const out = await publisher(title, guideDocx(d.content));
  await q(`update psm_tracker.prep_docs set doc_url = $2, shared = $3 where id = $1`, [id, out.url, out.shared]);
  return getPrepDoc(id);
}

/** Deletes a prep document: its Google Doc goes to the Drive bin. Only whoever made it, or an admin. */
export async function deletePrepDoc(caller: Caller, id: string) {
  const d = await getPrepDoc(id);
  if (caller.role !== 'ADMIN' && caller.email !== d.createdBy) throw forbidden('Only the person who made this document or an admin can delete it.');
  const trashed = d.docUrl ? await trasher(d.docUrl).catch(() => false) : false;
  await q(`delete from psm_tracker.prep_docs where id = $1`, [id]);
  return { deleted: true, trashed };
}

/** Everyone signed in can read every generated document. */
export async function listPrepDocs() {
  const r = await q(`select id, company_name, candidate_name, round, sources, model, created_by, created_at, doc_url, shared from psm_tracker.prep_docs order by created_at desc limit 500`);
  return { docs: r.rows.map(summary) };
}

export async function getPrepDoc(id: string) {
  const d = (await q(`select * from psm_tracker.prep_docs where id = $1`, [id])).rows[0];
  if (!d) throw notFound('Prep document not found.');
  return { ...summary(d), content: String(d.content) };
}
