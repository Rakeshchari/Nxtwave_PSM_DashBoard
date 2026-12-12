/**
 * Assigned-pool management. The portal is the master for pools.
 * Rules (enforced here, on the server):
 *  - a PSM manages only their own pool; an admin manages every pool
 *  - a mobile exists once (database UNIQUE): a candidate can never have two owners
 *  - a candidate owned by another PSM cannot be added — an admin transfers it
 *  - a candidate with no PSM (unassigned) can be claimed by a PSM
 *  - the mobile can be edited only while no company activity is tracked for it (history is keyed by mobile)
 *  - removing keeps the record (tracking stops); adding the same mobile again restores it
 *  - every change is written to pool_audit with before → after
 */
import { hiredMap } from './hired';
import { CONFIG, cellText, formatId, formatTimestamp, isNoMobile, normalizeMobile, parseIdNumber, type Caller, type Row } from '@/core';
import { q, tx, type Q } from './db';
import { parseCandidateDetails } from './candidate-details';
import { badRequest, conflict, forbidden, notFound } from './errors';

const isAdmin = (c: Caller) => c.role === 'ADMIN';

export interface CandidateInput { name?: string; mobile?: string; email?: string; notes?: string; psmEmail?: string }

function clean(s: unknown, max = 200) {
  return cellText(s).replace(/\s+/g, ' ').slice(0, max);
}

function validEmail(e: string) {
  return !e || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

async function audit(db: Q, candidateId: number, action: string, by: string, before: Row | null, after: Row | null) {
  await db.query(
    `insert into psm_tracker.pool_audit (candidate_id, action, changed_by, before_json, after_json) values ($1, $2, $3, $4, $5)`,
    [candidateId, action, by, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null],
  );
}

const PUBLIC_FIELDS = ['code', 'name', 'mobile', 'email', 'psm_email', 'active', 'notes', 'tags'];
const pick = (r: Row) => Object.fromEntries(PUBLIC_FIELDS.map((k) => [k, r[k] ?? null]));

async function getCandidate(id: number, db: Q = { query: q } as Q) {
  const r = await db.query(`select * from psm_tracker.candidates where id = $1`, [id]);
  if (!r.rows[0]) throw notFound('Candidate not found.');
  return r.rows[0];
}

async function ownerName(email: string | null) {
  if (!email) return 'no one (unassigned)';
  const r = await q(`select name from psm_tracker.users where email = $1`, [email]);
  return r.rows[0]?.name ?? email;
}

async function hasHistory(mobile: string) {
  const r = await q(`select count(*)::int as n from psm_tracker.snapshots where mobile = $1`, [mobile]);
  return r.rows[0].n > 0;
}

async function activePsm(email: string) {
  const r = await q(`select email from psm_tracker.users where email = $1 and active = true`, [email.toLowerCase()]);
  if (!r.rows[0]) throw badRequest(`${email} is not an active user.`);
  return r.rows[0].email as string;
}

/**
 * The candidate changed owner (transfer, or another PSM restoring a removed candidate): their notifications move
 * with them, read state kept, so the previous PSM no longer sees this candidate and nothing is re-notified.
 * '' = unassigned (visible to admins only).
 */
async function moveNotifications(db: Q, mobile: string, to: string | null) {
  await db.query(`update psm_tracker.notifications set psm_email = $2 where mobile = $1 and psm_email <> $2`, [mobile, to ?? '']);
}

/** A candidate imported without a mobile got one: everything stored under the placeholder moves to the number. */
async function moveMobile(db: Q, from: string, to: string) {
  for (const table of ['job_applications', 'resume_updates', 'notifications']) {
    await db.query(`update psm_tracker.${table} set mobile = $2 where mobile = $1`, [from, to]);
  }
}

async function nextCode(): Promise<string> {
  const r = await q(`select code from psm_tracker.candidates`);
  const max = r.rows.reduce((m, x) => Math.max(m, parseIdNumber(x.code, CONFIG.ID.CANDIDATE_PREFIX)), 0);
  return formatId(CONFIG.ID.CANDIDATE_PREFIX, max + 1);
}

/** Pool list. scope: 'mine' (default), or for admins 'all' | 'unassigned' | '<psm email>'. */
export async function listPool(caller: Caller, scope = 'mine') {
  let where = 'c.psm_email = $1', params: unknown[] = [caller.email];
  if (isAdmin(caller) && scope !== 'mine') {
    if (scope === 'all') { where = 'true'; params = []; }
    else if (scope === 'unassigned') { where = 'c.psm_email is null and c.active = true'; params = []; }
    else { where = 'c.psm_email = $1'; params = [scope.toLowerCase()]; }
  }
  const r = await q(
    `select c.id, c.code, c.name, c.mobile, c.email, c.external_id, c.psm_email, c.active, c.notes, c.updated_at, c.updated_by, c.tags, c.details,
            (c.details_at <> '') as has_details, u.name as psm_name
       from psm_tracker.candidates c left join psm_tracker.users u on u.email = c.psm_email
      where ${where} order by c.active desc, c.name`, params);
  const tracked = await q(`select mobile, count(*)::int as n from psm_tracker.snapshots group by mobile`);
  const apps = new Map(tracked.rows.map((t) => [t.mobile, t.n]));
  const hired = await hiredMap();
  return r.rows.map((c) => ({
    id: Number(c.id), code: c.code, name: c.name, mobile: c.mobile, email: c.email ?? '', externalId: c.external_id ?? '',
    psmEmail: c.psm_email ?? '', psmName: c.psm_name ?? '', active: c.active, notes: c.notes ?? '', tags: parseTags(c.tags), hasDetails: !!c.has_details, facets: c.has_details ? facetsOf(parseDetails(c.details)) : null,
    updatedAt: c.updated_at ? new Date(c.updated_at).toISOString() : '', updatedBy: c.updated_by ?? '',
    applications: apps.get(c.mobile) ?? 0, mobileLocked: (apps.get(c.mobile) ?? 0) > 0,
    hiredAt: (hired.get(c.mobile) ?? []).map((h) => h.company),
  }));
}

/** Tags are free text: trimmed, unique (ignoring case), at most 20 of 40 characters each. */
export function parseTags(v: unknown): string[] {
  let arr: unknown[] = [];
  if (Array.isArray(v)) arr = v;
  else if (typeof v === 'string' && v.trim()) { try { const j = JSON.parse(v); arr = Array.isArray(j) ? j : []; } catch { arr = v.split(','); } }
  const seen = new Set<string>(), out: string[] = [];
  for (const t of arr) {
    const s = cellText(t).replace(/\s+/g, ' ').slice(0, 40);
    if (s && !seen.has(s.toLowerCase())) { seen.add(s.toLowerCase()); out.push(s); }
  }
  return out.slice(0, 20);
}

/** "Cleared" in any of the sheet's words: Cleared, Shortlisted, Strong/Medium/Low Hire. "not" = Not Cleared, Rejected, Reject. */
export function outcomeOf(status: unknown): 'cleared' | 'not' | '' {
  const s = cellText(status).toLowerCase();
  if (!s) return '';
  if (/not\s*clear|reject|fail|no\s*hire/.test(s)) return 'not';
  if (/clear|shortlist|hire|pass|select/.test(s)) return 'cleared';
  return '';
}

/** What the pool list needs to filter on, without sending the whole details blob. */
export function facetsOf(details: any) {
  const b = details?.buckets ?? {};
  const tr = (bucket: string, round: string) => outcomeOf(b[bucket]?.[round]?.status);
  const dsa = details?.skills?.dsa ?? {};
  return {
    old: cellText(details?.oldAssessment), resume: !!details?.resume,
    dsaClearance: cellText(dsa.clearance), dsaVerdict: cellText(dsa.verdict), dsaLevel: cellText(dsa.level),
    A: { tr1: tr('A', 'tr1'), tr2: tr('A', 'tr2') }, B: { tr1: tr('B', 'tr1'), tr2: tr('B', 'tr2') }, C: { tr1: tr('C', 'tr1'), tr2: tr('C', 'tr2') },
  };
}

function parseDetails(v: unknown) { try { return JSON.parse(typeof v === 'string' ? v : '{}') ?? {}; } catch { return {}; } }

/** Same as candidateDetails, found by mobile number (the company-history window only knows the mobile). */
export async function candidateDetailsByMobile(caller: Caller, mobileInput: string) {
  const mobile = isNoMobile(mobileInput) ? mobileInput : normalizeMobile(mobileInput).value;
  if (!mobile) throw badRequest('Invalid mobile number.');
  const r = await q(`select id from psm_tracker.candidates where mobile = $1`, [mobile]);
  if (!r.rows[0]) throw notFound('This candidate is not in a PSM pool.');
  return candidateDetails(caller, Number(r.rows[0].id));
}

/** One candidate with the assessment details from the sheet. Only the owner PSM (or an admin) may open it. */
export async function candidateDetails(caller: Caller, id: number) {
  const row = await getCandidate(id);
  assertCanEdit(caller, row);
  const psm = row.psm_email ? (await q(`select name from psm_tracker.users where email = $1`, [row.psm_email])).rows[0]?.name ?? row.psm_email : '';
  return {
    id: Number(row.id), code: row.code, name: row.name, mobile: row.mobile, email: row.email ?? '', externalId: row.external_id ?? '',
    psmName: psm, active: row.active, notes: row.notes ?? '', tags: parseTags(row.tags),
    details: parseDetails(row.details), detailsAt: row.details_at ?? '',
    resume: await resumeOf(String(row.mobile), cellText((parseDetails(row.details) as any)?.resume)),
  };
}

/** The resume in use: the newest one replaced in the portal, else the sheet's. */
async function resumeOf(mobile: string, fromSheet: string) {
  const rows = (await q(`select url, previous_url, changed_by, changed_at from psm_tracker.resume_updates where mobile = $1 order by changed_at desc, id desc`, [mobile])).rows;
  const last = rows[0];
  return last
    ? { url: String(last.url), previousUrl: String(last.previous_url), by: String(last.changed_by), at: String(last.changed_at) }
    : { url: fromSheet, previousUrl: '', by: '', at: '' };
}

/** The owner PSM (or an admin) replaces the resume link. Kept in the portal only; the old link is not lost. */
export async function setResume(caller: Caller, id: number, input: unknown) {
  const row = await getCandidate(id);
  assertCanEdit(caller, row);
  const url = cellText(input);
  if (!/^https?:\/\/\S+\.\S+$/i.test(url) || url.length > 1000) throw badRequest('Paste the full link of the new resume (it starts with https://).');
  const current = await resumeOf(String(row.mobile), cellText((parseDetails(row.details) as any)?.resume));
  if (url === current.url) return { resume: current };
  const n = Number((await q(`select count(*)::int as n from psm_tracker.resume_updates`)).rows[0].n) + 1;
  await q(`insert into psm_tracker.resume_updates (id, mobile, url, previous_url, changed_by, changed_at) values ($1,$2,$3,$4,$5,$6)`,
    [`RES-${String(n).padStart(6, '0')}`, row.mobile, url, current.url, caller.email, formatTimestamp()]);
  return { resume: await resumeOf(String(row.mobile), '') };
}

/** The owner PSM (or an admin) sets the candidate's tags — any text. */
export async function setTags(caller: Caller, id: number, tags: unknown) {
  const row = await getCandidate(id);
  assertCanEdit(caller, row);
  if (!Array.isArray(tags)) throw badRequest('Tags must be a list.');
  const next = parseTags(tags);
  if (JSON.stringify(next) === JSON.stringify(parseTags(row.tags))) return { tags: next };
  await tx(async (db) => {
    await db.query(`update psm_tracker.candidates set tags = $2, updated_at = now(), updated_by = $3 where id = $1`, [id, JSON.stringify(next), caller.email]);
    await audit(db, id, 'TAGS', caller.email, pick(row), pick(await getCandidate(id, db)));
  });
  return { tags: next };
}

/**
 * After an assignment import: copy the assessment columns of the sheet onto every candidate that is in the portal
 * (matched by mobile). Details are refreshed; owner, notes and tags are never touched, except that EMPTY tags are
 * seeded once from the sheet's "Priority Tag".
 */
async function refreshDetails(values: any[][], headerRow: number, onlyMentor: string, rowKeys: Record<number, string>) {
  const parsed = parseCandidateDetails(values, headerRow, onlyMentor, rowKeys);
  if (!parsed.size) return 0;
  const now = formatTimestamp();
  const rows = (await q(`select id, mobile, details, tags from psm_tracker.candidates`)).rows;
  const todo: { id: number; details: string; tags: string | null }[] = [];
  for (const c of rows) {
    const p = parsed.get(c.mobile);
    if (!p) continue;
    const json = JSON.stringify(p.details);
    const seed = p.priorityTag && !parseTags(c.tags).length ? JSON.stringify(parseTags([p.priorityTag])) : null;
    if (json !== c.details || seed) todo.push({ id: Number(c.id), details: json, tags: seed });
  }
  for (let i = 0; i < todo.length; i += 5) {
    await Promise.all(todo.slice(i, i + 5).map((t) => q(
      `update psm_tracker.candidates set details = $2, details_at = $3${t.tags ? ', tags = $4' : ''} where id = $1`,
      t.tags ? [t.id, t.details, now, t.tags] : [t.id, t.details, now])));
  }
  return todo.length;
}

export async function addCandidate(caller: Caller, input: CandidateInput) {
  const name = clean(input.name);
  const m = normalizeMobile(input.mobile);
  const email = clean(input.email).toLowerCase();
  if (!name) throw badRequest('Name is required.');
  if (!m.value) throw badRequest(m.status === 'missing' ? 'Mobile number is required.' : `"${cellText(input.mobile)}" is not a valid mobile number.`);
  if (m.status === 'multiple') throw badRequest('Enter one mobile number only.');
  if (!validEmail(email)) throw badRequest('Email address is not valid.');
  const owner = isAdmin(caller) && input.psmEmail !== undefined
    ? (input.psmEmail ? await activePsm(input.psmEmail) : null)
    : caller.email;

  const existing = (await q(`select * from psm_tracker.candidates where mobile = $1`, [m.value])).rows[0];
  if (existing) {
    if (existing.active && existing.psm_email && existing.psm_email !== owner) {
      if (!isAdmin(caller)) throw conflict(`${existing.name} (${m.value}) is already in ${await ownerName(existing.psm_email)}'s pool. Ask an admin to transfer.`);
      throw conflict(`${existing.name} (${m.value}) is already in ${await ownerName(existing.psm_email)}'s pool — use Transfer instead.`);
    }
    if (existing.active && existing.psm_email === owner) throw conflict(`${existing.name} (${m.value}) is already in this pool.`);
    // Unassigned (claim) or removed earlier (restore): take it over, keep its code and history.
    return tx(async (db) => {
      const before = pick(existing);
      const notes = clean(input.notes, 1000);
      await db.query(
        `update psm_tracker.candidates set psm_email = $2, active = true, name = $3, email = $4, notes = $5,
                updated_at = now(), updated_by = $6 where id = $1`,
        [existing.id, owner, name, email || existing.email, notes || existing.notes, caller.email]);
      if (existing.psm_email !== owner) await moveNotifications(db, existing.mobile, owner);
      const after = pick(await getCandidate(existing.id, db));
      await audit(db, existing.id, existing.active ? 'CLAIM' : 'RESTORE', caller.email, before, after);
      return { id: Number(existing.id), ...after };
    });
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await tx(async (db) => {
        const code = await nextCode();
        const r = await db.query(
          `insert into psm_tracker.candidates (code, name, mobile, mobile_raw, email, psm_email, active, notes, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, true, $7, $8, $8) returning *`,
          [code, name, m.value, m.raw, email || null, owner, clean(input.notes, 1000) || null, caller.email]);
        const row = r.rows[0];
        await audit(db, row.id, 'ADD', caller.email, null, pick(row));
        return { id: Number(row.id), ...pick(row) };
      });
    } catch (e: any) {
      if (e?.code === '23505' && /code/.test(e?.constraint ?? e?.detail ?? e?.message ?? '') && attempt < 2) continue; // code race: retry
      if (e?.code === '23505' || /duplicate|unique/i.test(e?.message ?? '')) throw conflict('This mobile number was just added by someone else — refresh and try again.');
      throw e;
    }
  }
  throw conflict('Could not allocate a candidate code — try again.');
}

function assertCanEdit(caller: Caller, row: Row) {
  if (isAdmin(caller)) return;
  if (row.psm_email !== caller.email) throw forbidden('You can only change candidates in your own pool.');
}

export async function updateCandidate(caller: Caller, id: number, input: CandidateInput) {
  const row = await getCandidate(id);
  assertCanEdit(caller, row);
  const next: Row = {};
  if (input.name !== undefined) { const n = clean(input.name); if (!n) throw badRequest('Name cannot be empty.'); next.name = n; }
  if (input.email !== undefined) { const e = clean(input.email).toLowerCase(); if (!validEmail(e)) throw badRequest('Email address is not valid.'); next.email = e || null; }
  if (input.notes !== undefined) next.notes = clean(input.notes, 1000) || null;
  if (input.mobile !== undefined && !(isNoMobile(row.mobile) && !cellText(input.mobile))) {
    const m = normalizeMobile(input.mobile);
    if (!m.value || m.status === 'multiple') throw badRequest('Enter one valid mobile number.');
    if (m.value !== row.mobile) {
      if (await hasHistory(row.mobile)) {
        throw conflict('This candidate already has company activity tracked under the current mobile, so it cannot be changed. Remove and re-add the candidate if the number was wrong.');
      }
      const taken = (await q(`select name, psm_email from psm_tracker.candidates where mobile = $1`, [m.value])).rows[0];
      if (taken) throw conflict(`${m.value} already belongs to ${taken.name} (${await ownerName(taken.psm_email)}).`);
      next.mobile = m.value; next.mobile_raw = m.raw;
    }
  }
  if (!Object.keys(next).length) return pick(row);
  return tx(async (db) => {
    const keys = Object.keys(next);
    await db.query(
      `update psm_tracker.candidates set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now(), updated_by = $${keys.length + 2} where id = $1`,
      [id, ...keys.map((k) => next[k]), caller.email]);
    if (next.mobile && isNoMobile(row.mobile)) await moveMobile(db, row.mobile, String(next.mobile));
    const after = pick(await getCandidate(id, db));
    await audit(db, id, 'EDIT', caller.email, pick(row), after);
    return after;
  });
}

export async function removeCandidate(caller: Caller, id: number) {
  const row = await getCandidate(id);
  assertCanEdit(caller, row);
  if (!row.active) return pick(row);
  return tx(async (db) => {
    await db.query(`update psm_tracker.candidates set active = false, updated_at = now(), updated_by = $2 where id = $1`, [id, caller.email]);
    const after = pick(await getCandidate(id, db));
    await audit(db, id, 'REMOVE', caller.email, pick(row), after);
    return after;
  });
}

/** Admin only: move a candidate to another PSM (or to no one with toEmail = ''). History moves with them. */
export async function transferCandidate(caller: Caller, id: number, toEmail: string) {
  if (!isAdmin(caller)) throw forbidden('Only an admin can transfer candidates.');
  const row = await getCandidate(id);
  const to = toEmail ? await activePsm(toEmail) : null;
  return tx(async (db) => {
    await db.query(`update psm_tracker.candidates set psm_email = $2, active = true, updated_at = now(), updated_by = $3 where id = $1`, [id, to, caller.email]);
    await moveNotifications(db, row.mobile, to);
    const after = pick(await getCandidate(id, db));
    await audit(db, id, 'TRANSFER', caller.email, pick(row), after);
    return after;
  });
}

export async function candidateAudit(caller: Caller, id: number) {
  const row = await getCandidate(id);
  assertCanEdit(caller, row);
  const r = await q(`select action, changed_by, changed_at, before_json, after_json from psm_tracker.pool_audit where candidate_id = $1 order by id desc`, [id]);
  return r.rows.map((a) => ({
    action: a.action, by: a.changed_by, at: new Date(a.changed_at).toISOString(),
    before: typeof a.before_json === 'string' ? JSON.parse(a.before_json) : a.before_json,
    after: typeof a.after_json === 'string' ? JSON.parse(a.after_json) : a.after_json,
  }));
}

/**
 * Admin: import the mentor-wise assignment sheet. Adds candidates whose mobile is not in the portal yet;
 * fills the PSM of unassigned ones. NEVER overwrites portal edits or moves an owned candidate.
 */
/** Users as the import engine wants them; every alias is an extra entry for the same person (same email). */
export async function matchingUsers() {
  const rows = (await q(`select email, name, aliases, role, active from psm_tracker.users`)).rows;
  const out: { Email: string; Name: string; Role: string; Active: string }[] = [];
  for (const u of rows) {
    const base = { Email: u.email, Role: u.role, Active: u.active ? 'TRUE' : 'FALSE' };
    out.push({ ...base, Name: u.name });
    for (const a of String(u.aliases ?? '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)) out.push({ ...base, Name: a });
  }
  return out;
}

export async function importAssignments(caller: Caller, values: any[][], onlyMentor = '') {
  if (!isAdmin(caller)) throw forbidden();
  const { planAssignmentImport } = await import('@/core');
  const users = await matchingUsers();
  const existing = await importExisting();
  const plan = planAssignmentImport(values, existing, users, '', onlyMentor);
  const known = new Set(users.map((u) => u.Email));
  let added = 0, filled = 0, unassigned = 0, mobilesAdded = 0;

  for (const r of plan.rekey) {
    const ex = existing.find((x) => x.Mobile_Number === r.from);
    if (!ex) continue;
    await tx(async (db) => {
      const before = pick(await getCandidate(ex._id, db));
      await db.query(`update psm_tracker.candidates set mobile = $2, mobile_raw = $3, updated_at = now(), updated_by = $4 where id = $1`, [ex._id, r.to, r.raw, caller.email]);
      await moveMobile(db, r.from, r.to);
      await audit(db, ex._id, 'IMPORT', caller.email, before, pick(await getCandidate(ex._id, db)));
    });
    mobilesAdded++;
  }

  // Inserted in groups: a few hundred one by one takes too long for one request.
  let next = parseIdNumber(await nextCode(), CONFIG.ID.CANDIDATE_PREFIX);
  for (let i = 0; i < plan.add.length; i += 50) {
    const chunk: Row[] = plan.add.slice(i, i + 50);
    await tx(async (db) => {
      const params: unknown[] = [];
      const tuples = chunk.map((a) => {
        const psm = known.has(a.PSM_Email) ? a.PSM_Email : null;
        const row = [formatId(CONFIG.ID.CANDIDATE_PREFIX, next++), a.Candidate_Name, a.Mobile_Number, a.Mobile_Raw || null, a.Email || null, a.User_ID || null,
          psm, !psm && a.Assigned_PSM ? `Mentor "${a.Assigned_PSM}" is not a user yet` : null, caller.email];
        const at = params.length;
        params.push(...row);
        const p = row.map((_, j) => `$${at + j + 1}`);
        return `(${p.slice(0, 8).join(', ')}, true, ${p[8]}, ${p[8]})`;
      });
      const r = await db.query(
        `insert into psm_tracker.candidates (code, name, mobile, mobile_raw, email, external_id, psm_email, notes, active, created_by, updated_by)
         values ${tuples.join(', ')} on conflict (mobile) do nothing returning *`, params);
      if (!r.rows.length) return;
      const log: unknown[] = [];
      const entries = r.rows.map((c: Row) => {
        const at = log.length;
        log.push(c.id, caller.email, JSON.stringify(pick(c)));
        return `($${at + 1}, 'IMPORT', $${at + 2}, null, $${at + 3})`;
      });
      await db.query(`insert into psm_tracker.pool_audit (candidate_id, action, changed_by, before_json, after_json) values ${entries.join(', ')}`, log);
      added += r.rows.length;
      unassigned += r.rows.filter((c: Row) => !c.psm_email).length;
    });
  }

  for (const f of plan.fill) {
    const ex = existing.find((x) => x._row === f.row);
    if (!ex || !known.has(f.values.PSM_Email)) continue;
    await tx(async (db) => {
      const before = pick(await getCandidate(ex._id, db));
      await db.query(`update psm_tracker.candidates set psm_email = $2, updated_at = now(), updated_by = $3 where id = $1 and psm_email is null`, [ex._id, f.values.PSM_Email, caller.email]);
      await moveNotifications(db, String(before.mobile), f.values.PSM_Email);
      await audit(db, ex._id, 'IMPORT', caller.email, before, pick(await getCandidate(ex._id, db)));
    });
    filled++;
  }
  const headerRow = values.findIndex((r) => r === plan.header);
  const detailsUpdated = headerRow >= 0 ? await refreshDetails(values, headerRow, onlyMentor, plan.rowKeys) : 0;
  return {
    added, filled, detailsUpdated, mobilesAdded, alreadyPresent: plan.skipped, noMentor: plan.noMentor, unassigned,
    unknownMentors: Object.keys(plan.unknownMentors), conflicts: plan.conflicts.slice(0, 50), invalid: plan.invalid.slice(0, 50),
    noMobile: plan.noMobile.slice(0, 50), perMentor: plan.mentors,
  };
}

/** Candidates already in the portal, in the shape the import planner matches against. */
export async function importExisting() {
  return (await q(`select c.*, u.name as psm_name from psm_tracker.candidates c left join psm_tracker.users u on u.email = c.psm_email order by c.id`)).rows
    .map((c, i) => ({ _row: i + 2, _id: c.id, Candidate_Name: c.name, Mobile_Number: c.mobile, Email: c.email ?? '', External_ID: c.external_id ?? '',
      Assigned_PSM: c.psm_name ?? '', PSM_Email: c.psm_email ?? '' }));
}
