/**
 * A PSM follows the companies of their PC / ISE: every interview-stage change on those company sheets is reported to
 * that PSM, whether or not the candidate is in their pool. Reads only; sheets are never written.
 */
import crypto from 'node:crypto';
import { cellText, formatTimestamp, normalizeRecords, type Mapping, type Row, type Values } from '@/core';
import { q } from './db';

/** "Cheeli Vishaal" and "Vishal" are the same word once repeated letters are collapsed. */
const words = (v: unknown) => cellText(v).toLowerCase().replace(/[^a-z]+/g, ' ').replace(/(.)\1+/g, '$1').trim();

export const matchesPc = (ise: string, pcName: string) => !!words(pcName) && ` ${words(ise)} `.includes(` ${words(pcName)} `);

export interface Follower { email: string; name: string; pcs: string[] }
export async function followers(): Promise<Follower[]> {
  const rows = (await q(`select email, name, pc_names from psm_tracker.users where active = true and pc_names <> ''`)).rows;
  return rows.map((u) => ({ email: u.email, name: u.name, pcs: String(u.pc_names).split(',').map((s) => s.trim()).filter(Boolean) }));
}

/** The ISE of a job: from the Main sheet, else the PC of the task sheet. */
async function iseOf(jobId: string): Promise<string> {
  if (!jobId) return '';
  const crp = (await q(`select ise from psm_tracker.crp_companies where job_id = $1 and ise <> '' order by present desc, row_no desc`, [jobId])).rows[0];
  if (crp) return String(crp.ise);
  const task = (await q(`select pc from psm_tracker.tasks where job_id = $1 and pc <> ''`, [jobId])).rows[0];
  return task ? String(task.pc) : '';
}

export async function followersOf(jobId: string, all: Follower[]) {
  const ise = all.length ? await iseOf(jobId) : '';
  return ise ? all.filter((f) => f.pcs.some((p) => matchesPc(ise, p))) : [];
}

/** Followed company tabs not read for this yet: they are read once even if the sheet has not changed. */
export async function pcUnread(companies: Row[]): Promise<Set<string>> {
  const all = await followers();
  const out = new Set<string>();
  if (!all.length) return out;
  const seen = new Set((await q(`select company_id from psm_tracker.pc_watch`)).rows.map((r) => String(r.company_id)));
  for (const c of companies) {
    if (!seen.has(c.Company_ID) && (await followersOf(cellText(c.JOB_ID), all)).length) out.add(c.Company_ID);
  }
  return out;
}

const same = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, ' ').trim() === b.toLowerCase().replace(/\s+/g, ' ').trim();

/** Called after a company tab was read. Returns how many notifications were created. */
export async function trackPcStages(cfg: Row, values: Values, mapping: Mapping): Promise<number> {
  const to = await followersOf(cellText(cfg.JOB_ID), await followers());
  if (!to.length) return 0;
  const id = String(cfg.Company_ID), now = formatTimestamp();
  const first = !(await q(`select 1 from psm_tracker.pc_watch where company_id = $1`, [id])).rows.length;
  const old = new Map((await q(`select mobile, stages from psm_tracker.pc_stages where company_id = $1`, [id])).rows
    .map((r) => [String(r.mobile), JSON.parse(String(r.stages)) as Record<string, string>]));
  const owner = new Map((await q(`select mobile, psm_email from psm_tracker.candidates where active = true`)).rows
    .map((r) => [String(r.mobile), String(r.psm_email ?? '')]));
  let sent = 0;
  for (const rec of normalizeRecords(values, mapping).records) {
    const mobile = String(rec.mobile), before = old.get(mobile);
    const stages = Object.fromEntries(Object.entries(rec.stages as Record<string, unknown>).map(([k, v]) => [k, cellText(v)]));
    // someone new on the list: every stage already filled in counts as a change (a candidate added with
    // several rounds already marked at once must not have all but the last one silently skipped)
    const changed = Object.entries(stages).filter(([k, v]) => v && !same(v, before?.[k] ?? ''));
    if (!first) {
      for (const [stage, status] of changed) {
        for (const f of to) {
          if (owner.get(mobile) === f.email) continue; // their own candidate: already reported by the pool tracking
          const eventId = 'PC:' + crypto.createHash('sha1').update([id, mobile, stage, status, now, f.email].join('|')).digest('hex').slice(0, 24);
          const who = rec.name || mobile;
          const r = await q(
            `insert into psm_tracker.notifications (id, event_id, psm_email, assigned_psm, candidate_code, candidate_name, mobile, company_name, role, stage_name, previous_status, new_status, message, type, created_at, read_at)
             values ($1,$2,$3,$4,'',$5,$6,$7,$8,$9,$10,$11,$12,'PC_STAGE',$13,'') on conflict (event_id) do nothing returning id`,
            ['NTF-' + eventId.slice(3), eventId, f.email, f.name, who, mobile, cellText(cfg.Company_Name), cellText(cfg.Role), stage, before?.[stage] ?? '', status,
              `${who} · ${cellText(cfg.Company_Name)} — ${stage}: ${status}`, now]);
          sent += r.rows.length;
        }
      }
    }
    if (!before) await q(`insert into psm_tracker.pc_stages (company_id, mobile, name, stages, updated_at) values ($1,$2,$3,$4,$5) on conflict (company_id, mobile) do nothing`, [id, mobile, rec.name ?? '', JSON.stringify(stages), now]);
    else if (JSON.stringify(before) !== JSON.stringify(stages)) await q(`update psm_tracker.pc_stages set stages = $3, name = $4, updated_at = $5 where company_id = $1 and mobile = $2`, [id, mobile, JSON.stringify(stages), rec.name ?? '', now]);
  }
  if (first) await q(`insert into psm_tracker.pc_watch (company_id, since) values ($1, $2) on conflict (company_id) do nothing`, [id, now]);
  return sent;
}
