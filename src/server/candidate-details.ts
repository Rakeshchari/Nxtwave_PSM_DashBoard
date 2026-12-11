/**
 * Reads the assessment columns of the assignment sheet ("> 8LPA Assessed Pool" layout) for each candidate:
 * old assessment check, resume, Bucket A/B/C (TR1/TR2 score, status, recording) and the skill blocks
 * (Frontend / DSA / Software / Backend: overall score, verdict band, clearance status, level, recording).
 *
 * The sheet repeats "Overall Score / Verdict Band / Clearance Status" once per skill, so each block is read by
 * position: the three columns just before its "<Skill> Levels" column. Layouts with explicit headers
 * ("DSA Verdict Band", "DSA Clearance", "DSA Level"…) work too.
 */
import { CONFIG, cellText, normalizeMobile } from '@/core';

const norm = (h: unknown) => cellText(h).toLowerCase().replace(/[^a-z0-9]/g, '');

export interface BucketResult { score?: string; status?: string; recording?: string }
export interface SkillResult { overall?: string; verdict?: string; clearance?: string; level?: string; recording?: string }
export interface CandidateDetails {
  uid?: string; yog?: string; resume?: string; oldAssessment?: string; dsaOffline?: string; activePool?: string; techStack?: string; mentor?: string;
  buckets?: Record<string, Record<string, BucketResult>>;      // { A: { tr1: {...}, tr2: {...} }, B: {...}, C: { tr1: {...} } }
  skills?: Record<string, SkillResult>;                         // { dsa: {...}, frontend: {...}, software: {...}, backend: {...} }
}
export interface ParsedDetails { details: CandidateDetails; priorityTag: string }

const SKILLS = ['frontend', 'dsa', 'software', 'backend'];
const MENTOR_HEADERS = ['mentor', 'mentorname', 'psm', 'psmname', 'assignedpsm', 'assignedmentor', 'mentorassigned'];

const put = <T extends object>(o: T, k: keyof T, v: string) => { if (v) (o as any)[k] = v; };

/** values = the whole tab; hr = index of the header row; onlyMentor = keep only that mentor's rows (optional). */
export function parseCandidateDetails(values: any[][], hr: number, onlyMentor = '', rowKeys: Record<number, string> = {}): Map<string, ParsedDetails> {
  const header = (values[hr] ?? []).map(norm);
  const first = (pred: (h: string) => boolean) => header.findIndex(pred);
  const mobileNames = ((CONFIG.DEFAULT_ALIASES as [string, string[]][]).find((p) => p[0] === 'Mobile_Number')?.[1] ?? []).map(norm);
  const C = {
    mobile: first((h) => mobileNames.includes(h)),
    mentor: first((h) => MENTOR_HEADERS.includes(h)),
    uid: first((h) => h === 'uid'),
    yog: first((h) => h === 'yog'),
    resume: first((h) => h === 'resume' || h === 'resumeurl'),
    old: first((h) => h.startsWith('oldassessmentcheck')),
    dsaOffline: first((h) => h === 'dsaoffline'),
    activePool: first((h) => h === 'activepool' || h === 'activepoolraw'),
    tech: first((h) => h === 'techstack'),
    priority: first((h) => h === 'prioritytag'),
  };
  if (C.mobile < 0) return new Map();

  // Bucket A/B/C: "Bucket A TR 1 Score" / "C Bucket TR 1 Status"; the recording link is the column right after a status.
  const bucketCols: { b: string; tr: string; kind: 'score' | 'status' | 'recording'; i: number }[] = [];
  header.forEach((h, i) => {
    const m = h.match(/^bucket([abc])tr([12])(score|status)$/) || h.match(/^([abc])buckettr([12])(score|status)$/);
    if (!m) return;
    bucketCols.push({ b: m[1].toUpperCase(), tr: 'tr' + m[2], kind: m[3] as 'score' | 'status', i });
    if (m[3] === 'status' && /recording/.test(header[i + 1] ?? '')) bucketCols.push({ b: m[1].toUpperCase(), tr: 'tr' + m[2], kind: 'recording', i: i + 1 });
  });

  // Skill blocks.
  const skillCols: { skill: string; field: keyof SkillResult; i: number }[] = [];
  header.forEach((h, i) => {
    const m = h.match(/^(frontend|dsa|software|backend)levels?$/);
    if (m) {
      const skill = m[1];
      skillCols.push({ skill, field: 'level', i });
      if (/overall/.test(header[i - 3] ?? '')) skillCols.push({ skill, field: 'overall', i: i - 3 });
      if (/verdict/.test(header[i - 2] ?? '')) skillCols.push({ skill, field: 'verdict', i: i - 2 });
      if (/clearance/.test(header[i - 1] ?? '')) skillCols.push({ skill, field: 'clearance', i: i - 1 });
      if (/recording/.test(header[i + 1] ?? '')) skillCols.push({ skill, field: 'recording', i: i + 1 });
      return;
    }
    const e = h.match(/^(frontend|dsa|software|backend)(score|verdictband|clearance|clearancestatus|level|recordingurl)$/);
    if (e) {
      const field = ({ score: 'overall', verdictband: 'verdict', clearance: 'clearance', clearancestatus: 'clearance', level: 'level', recordingurl: 'recording' } as const)[e[2] as 'score'];
      skillCols.push({ skill: e[1], field, i });
    }
  });

  const only = norm(onlyMentor);
  const out = new Map<string, ParsedDetails>();
  for (let r = hr + 1; r < values.length; r++) {
    const row = values[r] ?? [];
    const mobile = rowKeys[r] || normalizeMobile(row[C.mobile]).value;
    if (!mobile || out.has(mobile)) continue;
    if (only && norm(row[C.mentor]) !== only) continue;
    const get = (i: number) => (i >= 0 ? cellText(row[i]).slice(0, 500) : '');
    const d: CandidateDetails = {};
    put(d, 'uid', get(C.uid)); put(d, 'yog', get(C.yog)); put(d, 'resume', get(C.resume)); put(d, 'oldAssessment', get(C.old));
    put(d, 'dsaOffline', get(C.dsaOffline)); put(d, 'activePool', get(C.activePool)); put(d, 'techStack', get(C.tech)); put(d, 'mentor', get(C.mentor));
    for (const b of bucketCols) {
      const v = get(b.i);
      if (!v) continue;
      d.buckets ??= {}; d.buckets[b.b] ??= {}; d.buckets[b.b][b.tr] ??= {};
      (d.buckets[b.b][b.tr] as any)[b.kind] = v;
    }
    for (const s of skillCols) {
      const v = get(s.i);
      if (!v) continue;
      d.skills ??= {}; d.skills[s.skill] ??= {};
      d.skills[s.skill][s.field] = v;
    }
    const tag = get(C.priority);
    out.set(mobile, { details: d, priorityTag: /^#?n\/?a$/i.test(tag) ? '' : tag });
  }
  return out;
}
