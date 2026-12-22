/**
 * Collecting a drill-down from a call. The company's PSM (the one who follows the ISE of that company) calls a candidate who was
 * rejected, asks what was asked, and pastes the call transcript here. The AI writes the note in the team's drill-down format,
 * the PSM checks and edits it, and the portal adds it as ONE NEW TAB ("Name - TR2") to the company's drill-down Google Doc and
 * puts that tab's link into the "Drilldown link" cell of the interview row (and, the first time, stamps "Completion Date & Time"
 * with now). No existing tab and no other cell is touched.
 *
 * The AI may only use what is in the transcript: every item it returns must carry a quote that really is in the transcript
 * (checked here); anything else is thrown away.
 */
import { cellText, formatTimestamp, type Caller } from '@/core';
import { generateText } from './ai';
import { q } from './db';
import { badRequest, forbidden, notFound } from './errors';
import { allCompanyDocs, companyKey, docGroupKey, forgetDoc, readCompanyDocs, redact } from './drilldowns';
import { isExcerpt } from './drillview';
import { accountWriter } from './google-account';
import { docx, paragraph } from './docx';
import { matchesPc } from './pc';
import { submitPrep } from './prep';
import { sheetSource, type SheetSource } from './sheets';

// ------------------------------------------------------------------ whose companies
async function pcNamesOf(email: string): Promise<string[]> {
  const u = (await q(`select pc_names from psm_tracker.users where lower(email) = $1`, [email.toLowerCase()])).rows[0];
  return String(u?.pc_names ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

async function iseMaps() {
  const rows = (await q(`select job_id, company, ise from psm_tracker.crp_companies where present and ise <> '' order by row_no`)).rows;
  const byJob = new Map<string, string>(), byCompany = new Map<string, string>();
  for (const r of rows) {
    if (r.job_id) byJob.set(String(r.job_id).toLowerCase(), String(r.ise));
    const k = companyKey(r.company);
    if (k && !byCompany.has(k)) byCompany.set(k, String(r.ise));
  }
  return { byJob, byCompany };
}
type Maps = Awaited<ReturnType<typeof iseMaps>>;
const iseOfRow = (f: Record<string, string>, company: string, m: Maps) =>
  cellText(f.pc) || m.byJob.get(cellText(f.jobId).toLowerCase()) || m.byCompany.get(companyKey(company)) || '';

const parse = (s: unknown): Record<string, string> => { try { return JSON.parse(String(s || '{}')); } catch { return {}; } };

/** May this person add a drill-down for this interview row? Admin, the PSM named on the row, or the PSM who follows the company's ISE. */
async function mayCollect(caller: Caller, row: any, m?: Maps): Promise<boolean> {
  if (caller.role === 'ADMIN' || String(row.assigned_emails).includes(`,${caller.email.toLowerCase()},`)) return true;
  const names = await pcNamesOf(caller.email);
  if (!names.length) return false;
  const ise = iseOfRow(parse(row.fields_json), String(row.company_name), m ?? await iseMaps());
  return !!ise && names.some((n) => matchesPc(ise, n));
}

// ------------------------------------------------------------------ the list
const REJECTED = /reject|not selected|not cleared|failed/i;

export async function collectList(caller: Caller, viewAs?: string | null) {
  const target = caller.role === 'ADMIN' && viewAs ? viewAs : caller.role === 'ADMIN' ? '' : caller.email;
  const names = target ? await pcNamesOf(target) : [];
  const maps = await iseMaps();
  const rows = (await q(`select row_key, candidate_name, mobile, company_name, interview_ms, fields_json, assigned_emails from psm_tracker.prep_rows where present = true order by interview_ms desc nulls last, sheet_row desc limit 3000`)).rows;
  const out = [];
  for (const r of rows) {
    const f = parse(r.fields_json);
    const ise = iseOfRow(f, String(r.company_name), maps);
    // a row the caller gave the prep for belongs in their list even when they don't follow that company's ISE
    const assignedToMe = !!target && String(r.assigned_emails ?? '').toLowerCase().includes(`,${target.toLowerCase()},`);
    if (target && !assignedToMe && !(ise && names.some((n) => matchesPc(ise, n)))) continue;
    if (!target && !ise) continue;
    out.push({
      key: String(r.row_key), candidate: cellText(r.candidate_name), mobile: cellText(r.mobile), company: cellText(r.company_name), round: f.round ?? '', interviewDate: f.interviewDate ?? '', status: f.status ?? '',
      rejected: REJECTED.test(f.status ?? ''), ddLink: f.ddLink ?? '', ise, product: f.product ?? '', callBy: f.ddBy ?? '',
    });
    if (out.length >= 1500) break;
  }
  return { ises: names, rows: out };
}

// ------------------------------------------------------------------ transcript → note
const SYSTEM = `You turn the transcript of a phone call into a drill-down note.
In the call, a placement support manager (PSM) asks a candidate, who has just had an interview at a company, what was asked in that interview.
Rules:
- Use ONLY what is said in the transcript. Never add a question, a detail, a guess or advice that is not there.
- Include only questions and tasks the INTERVIEWER asked (as told by the candidate, or confirmed by the PSM). Do not include the PSM's own questions to the candidate.
- Group the questions under short topic headings, for example "Low-Level Design (LLD) & Coding", "High-Level Design (HLD)", "Project discussion", "Follow-up & Cross-Questioning", "Behavioural". Use headings the candidate's account supports.
- Write each question as one clear sentence in the interviewer's voice, keeping the specifics the candidate gave (names, numbers, constraints).
- For EVERY item give "quote": a short exact excerpt (5 to 25 words) copied from the transcript where it was said. If you cannot quote it, leave the item out.
- "flow": short factual lines about how the interview ran (order of parts, format, tools, whether AI or Google was allowed, duration) only if said.
- "performance": how the candidate says it went (what they solved or could not, feedback given) only if said.
- "interviewDate": only if clearly said, exactly as said, otherwise "".
Answer with JSON only: {"interviewDate":"","topics":[{"topic":"","questions":[{"text":"","quote":""}]}],"flow":[{"text":"","quote":""}],"performance":[{"text":"","quote":""}]}`;

function jsonOf(text: string): any {
  const t = text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('The AI did not answer in the expected form.');
  return JSON.parse(t.slice(a, b + 1));
}

export const roundLabel = (r: string) => { const t = cellText(r).replace(/\s+/g, ' ').trim(); return /^tr ?\d$/i.test(t) ? t.replace(/\s+/g, '').toUpperCase() : t; };

async function loadFor(caller: Caller, key: string) {
  const t = (await q(`select * from psm_tracker.prep_rows where row_key = $1`, [key])).rows[0];
  if (!t || !t.present) throw notFound('Interview not found.');
  if (!(await mayCollect(caller, t))) throw forbidden('This interview belongs to a company you do not follow.');
  return { row: t, f: parse(t.fields_json) };
}

const MAX_TRANSCRIPT = 120_000;

export async function draftFromTranscript(caller: Caller, key: string, body: any, f?: typeof fetch) {
  const { row, f: fields } = await loadFor(caller, key);
  const transcript = String(body?.transcript ?? '').trim();
  if (transcript.length < 200) throw badRequest('Paste the call transcript first (it looks too short).');
  if (transcript.length > MAX_TRANSCRIPT) throw badRequest('The transcript is too long. Paste only the part where the interview is discussed.');
  const out = await generateText(SYSTEM, redact(transcript), f);
  const j = jsonOf(out.text);
  let dropped = 0;
  const keep = (x: any) => {
    const text = String(x?.text ?? '').trim().slice(0, 600), quote = String(x?.quote ?? '').trim().slice(0, 400);
    if (!text) return null;
    if (!isExcerpt(transcript, quote)) { dropped++; return null; }
    return { text, quote };
  };
  const topics = (Array.isArray(j.topics) ? j.topics : []).map((t: any) => ({
    topic: String(t?.topic ?? 'General').trim().slice(0, 120) || 'General', questions: (Array.isArray(t?.questions) ? t.questions : []).map(keep).filter(Boolean) as { text: string; quote: string }[],
  })).filter((t: any) => t.questions.length);
  const flow = (Array.isArray(j.flow) ? j.flow : []).map(keep).filter(Boolean) as { text: string; quote: string }[];
  const performance = (Array.isArray(j.performance) ? j.performance : []).map(keep).filter(Boolean) as { text: string; quote: string }[];
  if (!topics.length) throw badRequest('No interview questions could be found in this transcript. Check that it is the call where the candidate tells what was asked.');

  const date = cellText(fields.interviewDate) || cellText(j.interviewDate);
  const lines: string[] = [];
  if (date) lines.push(`Interview Date: ${date}`);
  for (const t of topics) { lines.push(`# ${t.topic}`); t.questions.forEach((x: any) => lines.push(`- ${x.text}`)); }
  if (flow.length || performance.length) {
    lines.push('', '# Remarks -');
    if (flow.length) { lines.push('Interview Flow:'); flow.forEach((x) => lines.push(`- ${x.text}`)); }
    if (performance.length) { lines.push('Performance:'); performance.forEach((x) => lines.push(`- ${x.text}`)); }
  }
  const round = roundLabel(fields.round ?? '');
  return {
    key, candidate: cellText(row.candidate_name), company: cellText(row.company_name), round, title: [cellText(row.candidate_name), round].filter(Boolean).join(' - '),
    text: lines.join('\n'), evidence: [...topics.flatMap((t: any) => t.questions), ...flow, ...performance] as { text: string; quote: string }[], dropped, model: out.model,
  };
}

// ------------------------------------------------------------------ the new tab
export interface TabWriter {
  addTab(docId: string, title: string, lines: string[]): Promise<{ tabId: string; url: string }>;
  newDoc(title: string, intro: string): Promise<{ docId: string }>;
}
const defaultWriter: TabWriter = {
  async addTab(docId, title, lines) {
    const acc = await accountWriter();
    if (!acc) throw badRequest('Connect a Google account first (Settings → Google account).');
    return acc.addDocTab(docId, title, lines);
  },
  async newDoc(title, intro) {
    const acc = await accountWriter();
    if (!acc) throw badRequest('Connect a Google account first (Settings → Google account).');
    const made = await acc.createSharedDoc(title, docx(paragraph([{ text: intro }])));
    const id = made.url.match(/document\/d\/([\w-]+)/)?.[1];
    if (!id) throw new Error('The new document has no id.');
    return { docId: id };
  },
};
let writer = defaultWriter;
/** Tests only. */
export function setTabWriter(w: TabWriter | null) { writer = w ?? defaultWriter; }

export async function createDrilldownTab(caller: Caller, key: string, body: any, src: SheetSource = sheetSource()) {
  const { row, f } = await loadFor(caller, key);
  const text = String(body?.text ?? '').replace(/\r/g, '').trim();
  if (text.length < 20) throw badRequest('The drill-down is empty.');
  if (text.length > 30_000) throw badRequest('The drill-down is too long.');
  const company = cellText(row.company_name);
  const entry = (await allCompanyDocs()).get(await docGroupKey(company, f.jobId));
  let docId = entry?.ids[0] ?? '';
  let title = [cellText(row.candidate_name), roundLabel(f.round ?? '')].filter(Boolean).join(' - ') || cellText(row.candidate_name);
  const lines = text.split('\n').map((l) => l.replace(/\s+$/, ''));
  let made = false;

  if (docId && !body?.newDoc) {
    // a tab with this name may exist already: never overwrite or duplicate it
    const existing = (await readCompanyDocs(company, [docId]).catch(() => null))?.docs[0]?.tabs.map((t) => t.title.toLowerCase()) ?? [];
    let n = 1, t = title;
    while (existing.includes(t.toLowerCase())) t = `${title} (${++n})`;
    title = t;
  } else {
    docId = (await writer.newDoc(`${entry?.name ?? company} - Drilldowns`, `Drill-downs of ${entry?.name ?? company}`)).docId;
    made = true;
  }
  const tab = await writer.addTab(docId, title, lines);
  forgetDoc(docId);

  // the link (and, if given, who did the drilldown call) go into the interview row — the only cells written
  const written: Record<string, string> = { ddLink: tab.url };
  if (cellText(body?.ddBy)) written.ddBy = cellText(body.ddBy);
  let write: any = null;
  try { write = ((await submitPrep(caller, key, written, src, { trusted: true })) as any).write; } catch (e: any) { write = { write_status: 'FAILED', write_error: String(e?.message ?? e) }; }
  return { url: tab.url, title, newDocument: made, sheet: { status: String(write?.write_status ?? ''), error: String(write?.write_error ?? '') }, createdAt: formatTimestamp() };
}
