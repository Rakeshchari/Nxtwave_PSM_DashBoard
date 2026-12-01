/**
 * The sheet checker. Runs every minute (quick) and once a day (full).
 *
 * quick: 1. import new rows from the Main Spreadsheet (only if it changed)
 *        2. set up new companies automatically (detect tab + format, switch monitoring on)
 *        3. ask Drive which company sheets changed; read ONLY those (pool changed → read all once)
 * full:  read every enabled company.
 * Each company's result is saved in ONE database transaction (events, notifications, snapshot, status, log):
 * all or nothing. Event IDs are deterministic and unique in the database, so nothing is ever duplicated.
 * Only candidates in the assigned pool are tracked; everyone else in a sheet is ignored.
 */
import {
  CONFIG, buildAliasIndex, buildStudentIndex, cellText, companyConfigHash, detectCompanyFormat, formatId, formatTimestamp,
  parseIdNumber, parseSheetLink, planMainSheetImport, poolHash, processCompany, timestampText,
  type Row, type StudentIndex,
} from '@/core';
import { q, tx, type Q } from './db';
import { ACTIVITY, ALIAS, COMPANY, NOTIFICATION, SNAPSHOT, fromDb, insertSql, studentFromDb, toDb } from './mappers';
import { S, acquireLease, ensureDefaults, getSetting, releaseLease, setSetting } from './settings';
import { sheetSource, SheetAccessError, type SheetSource } from './sheets';

export interface CompanyRun {
  companyId: string; companyName: string; status: string; records: number; ignored: number;
  changes: number; notifications: number; errors: string; warnings: string[];
}
export interface SyncResult {
  status: string; runId?: string; companies: CompanyRun[]; unchanged: number; forcedFullRead: boolean;
  imported: string[]; onboarded: string[]; setupErrors: string[];
  tasks?: import('./tasks').TaskSyncResult;
}

const ST = CONFIG.SYNC_STATUS;

// ------------------------------------------------------------------ loading

export async function loadStudents(db: Q = { query: q } as Q): Promise<Row[]> {
  const r = await db.query(
    `select c.*, u.name as psm_name from psm_tracker.candidates c
       left join psm_tracker.users u on u.email = c.psm_email
      where c.active = true order by c.id`,
  );
  return r.rows.map(studentFromDb);
}

async function loadAliasIndex() {
  await ensureDefaults();
  const r = await q(`select * from psm_tracker.header_aliases`);
  return buildAliasIndex(r.rows.map((a) => fromDb(ALIAS, a)));
}

export async function loadCompanies(): Promise<Row[]> {
  const r = await q(`select * from psm_tracker.companies order by id`);
  return r.rows.map((c) => fromDb(COMPANY, c));
}

async function saveCompany(cfg: Row, fields: Row, db: Q = { query: q } as Q) {
  const cols = toDb(COMPANY, fields);
  const keys = Object.keys(cols).filter((k) => k !== 'id');
  if (!keys.length) return;
  await db.query(
    `update psm_tracker.companies set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`,
    [cfg.Company_ID, ...keys.map((k) => cols[k])],
  );
  Object.assign(cfg, fields);
}

/** Next CMP-#### number (above every existing ID). Callers retry on a primary-key clash. */
async function nextCompanyNumber(): Promise<number> {
  const r = await q(`select id from psm_tracker.companies`);
  return r.rows.reduce((m, x) => Math.max(m, parseIdNumber(x.id, CONFIG.ID.COMPANY_PREFIX)), 0) + 1;
}

// ------------------------------------------------------------------ company setup

/** Imports new rows from the Main Spreadsheet, only when it changed since the last import. */
export async function importFromMainSheet(src: SheetSource, force = false): Promise<string[]> {
  const mainId = await getSetting(S.MAIN_SPREADSHEET_ID);
  const tab = await getSetting(S.MAIN_SHEET_NAME);
  if (!mainId || !tab) return [];
  let modified = '';
  try { modified = await src.modifiedAt(mainId); } catch { /* unknown: import anyway (it is idempotent) */ }
  const last = await getSetting(S.MAIN_LAST_MODIFIED);
  if (!force && modified && last && modified <= last) return [];

  const values = await src.values(mainId, tab);
  const links = await src.hyperlinks(mainId, tab).catch(() => [] as string[][]);
  const existing = await loadCompanies();
  const fromMain = new Set((await q(`select id from psm_tracker.companies where created_by = 'main-sheet-import'`)).rows.map((r) => r.id));
  const now = formatTimestamp();
  // Plan every row (no de-duplication against the portal), then match each row to a company the Main
  // Spreadsheet created before: same JOB ID, or same name + role when the row has no JOB ID.
  const plan = planMainSheetImport(values, (r, c) => links[r]?.[c] ?? '', [], 1, now);
  const norm = (v: unknown) => cellText(v).toLowerCase().replace(/\s+/g, ' ');
  const gidOf = (c: Row) => (parseSheetLink(c.Internal_Sheet_Link).id ? parseSheetLink(c.Internal_Sheet_Link) : parseSheetLink(c.Company_Sheet_Link)).gid
    || ((cellText(c.Notes).match(/gid=(\d+)/) ?? [])[1] ?? '');
  const claimed = new Set<string>();
  const sameCompany = (e: Row, c: Row) => !claimed.has(e.Company_ID) && fromMain.has(e.Company_ID) && (norm(c.JOB_ID)
    ? norm(e.JOB_ID) === norm(c.JOB_ID)
    : !norm(e.JOB_ID) && norm(e.Company_Name) === norm(c.Company_Name) && norm(e.Role) === norm(c.Role));
  // First pass: rows still pointing at the same sheet + tab keep their company. Without it, two rows with the same
  // key (e.g. same name + role, no JOB ID, different tabs) swapped links when the Main Spreadsheet was re-sorted.
  const matched = new Map<Row, Row>();
  for (const c of plan.configs) {
    const e = existing.find((x) => sameCompany(x, c) && cellText(x.Spreadsheet_ID) === c.Spreadsheet_ID && gidOf(x) === c._gid);
    if (e) { claimed.add(e.Company_ID); matched.set(c, e); }
  }
  let nextNum = await nextCompanyNumber(), added = 0;
  const lines: string[] = [];
  for (const c of plan.configs) {
    const gid = c._gid;
    delete c._gid;
    const same = matched.get(c) ?? existing.find((e) => sameCompany(e, c));
    if (same) {
      claimed.add(same.Company_ID);
      // The link was corrected in the Main Spreadsheet → follow it and set the company up again
      // (its snapshots stay, so statuses already notified are not notified twice).
      if (cellText(same.Spreadsheet_ID) === c.Spreadsheet_ID && gidOf(same) === gid) continue;
      // managed by hand (auto-setup OFF, or the link was set by an admin): never touched
      if (/^OFF$/i.test(cellText(same.Auto_Setup)) || /\[link set by admin\]/.test(cellText(same.Notes))) continue;
      const notes = cellText(same.Notes).replace(/\s*gid=\d+/g, '').replace(/\s*Link changed in the Main Spreadsheet[^.]*\./g, '');
      await saveCompany(same, {
        Spreadsheet_ID: c.Spreadsheet_ID, Internal_Sheet_Link: c.Internal_Sheet_Link, Company_Sheet_Link: c.Company_Sheet_Link,
        Sheet_Name: '', Source_Type: '', Monitoring_Enabled: 'FALSE', Auto_Setup: '', Source_Modified_At: '',
        Notes: `${notes} Link changed in the Main Spreadsheet ${now} (was ${cellText(same.Spreadsheet_ID) || 'blank'}).${gid ? ` gid=${gid}` : ''}`.trim(),
      });
      lines.push(`${same.Company_Name}: sheet link changed in the Main Spreadsheet — set up again`);
      continue;
    }
    const row = toDb(COMPANY, { ...c, Company_ID: formatId(CONFIG.ID.COMPANY_PREFIX, nextNum++), Notes: `${c.Notes}${gid ? ` gid=${gid}` : ''}` });
    const [sql, params] = insertSql('companies', { ...row, created_by: 'main-sheet-import' }, 'on conflict (id) do nothing');
    await q(sql, params);
    added++;
  }
  await setSetting(S.MAIN_LAST_MODIFIED, modified || now);
  if (added) lines.unshift(`Imported ${added} new compan${added === 1 ? 'y' : 'ies'} from the Main Spreadsheet`);
  return lines;
}

/**
 * Sets up new companies automatically: monitoring off, Source_Type blank, Auto_Setup not OFF.
 * Fills the spreadsheet ID from the link, finds the tab (the linked gid first) and detects the format.
 * Admin-configured or paused rows (Source_Type set) are never touched.
 */
export async function onboardNewCompanies(src: SheetSource): Promise<string[]> {
  const companies = await loadCompanies();
  const aliasIdx = await loadAliasIndex();
  const now = formatTimestamp();
  const done: string[] = [];
  for (const cfg of companies) {
    if (cfg.Monitoring_Enabled === 'TRUE' || cellText(cfg.Source_Type) || /^OFF$/i.test(cellText(cfg.Auto_Setup))) continue;
    const upd: Row = {};
    let id = cellText(cfg.Spreadsheet_ID);
    const link = parseSheetLink(cfg.Internal_Sheet_Link).id ? parseSheetLink(cfg.Internal_Sheet_Link) : parseSheetLink(cfg.Company_Sheet_Link);
    const gidNote = (cellText(cfg.Notes).match(/gid=(\d+)/) ?? [])[1] ?? '';
    const gid = link.gid || gidNote;
    if (!id && link.id) { id = link.id; upd.Spreadsheet_ID = id; }
    if (!id) {
      if (cfg.Auto_Setup !== 'FAILED: no spreadsheet link') await saveCompany(cfg, { Auto_Setup: 'FAILED: no spreadsheet link' });
      continue;
    }
    let modifiedAt = '';
    try { modifiedAt = await src.modifiedAt(id); } catch { /* not visible yet */ }
    if (/^FAILED/i.test(cellText(cfg.Auto_Setup)) && !upd.Spreadsheet_ID && modifiedAt && modifiedAt <= timestampText(cfg.Source_Modified_At)) continue;
    try {
      const tabs = await src.tabs(id);
      const ordered = cellText(cfg.Sheet_Name)
        ? tabs.filter((t) => t.title === cellText(cfg.Sheet_Name))
        : [...tabs].sort((a, b) => Number(b.sheetId === gid) - Number(a.sheetId === gid));
      if (!ordered.length) throw new Error(`Tab "${cfg.Sheet_Name}" not found`);
      const reasons: string[] = [];
      let found: { title: string; d: ReturnType<typeof detectCompanyFormat> } | null = null;
      for (const t of ordered) {
        try { found = { title: t.title, d: detectCompanyFormat(await src.values(id, t.title), cfg, aliasIdx) }; break; }
        catch (e: any) { reasons.push(`"${t.title}": ${e.message}`); }
      }
      if (!found) throw new Error(reasons.join(' | '));
      Object.assign(upd, {
        Sheet_Name: found.title, Source_Type: found.d.sourceType, Monitoring_Enabled: 'TRUE',
        Auto_Setup: `DONE ${now} — ${found.d.sourceType}: ${found.d.mapping.stages.map((s) => s.stage).join(', ')}`,
      });
      done.push(`${cfg.Company_Name || id} → ${upd.Auto_Setup}`);
    } catch (e: any) {
      upd.Auto_Setup = 'FAILED: ' + e.message;
      if (modifiedAt) upd.Source_Modified_At = modifiedAt;
    }
    await saveCompany(cfg, upd);
  }
  return done;
}

// ------------------------------------------------------------------ the run

/**
 * Should a quick check read this company? Never read / mapping edited / sheet edited since last read.
 * `lost`: Drive says the file can't be opened (unshared or deleted) → read once so the company is reported as
 * FAILED right away, not at the next daily full check; while it stays unreachable it is not retried every minute.
 */
export function companyNeedsRead(cfg: Row, modifiedAt: string, lost = false): boolean {
  if (!cellText(cfg.Last_Sync_Status)) return true;
  if (cellText(cfg.Config_Hash) !== companyConfigHash(cfg)) return true;
  if (!modifiedAt) return lost && !/^FAILED/.test(cellText(cfg.Last_Sync_Status));
  return modifiedAt > timestampText(cfg.Source_Modified_At);
}

export async function runSync(opts: { mode: 'quick' | 'full'; companyId?: string; src?: SheetSource }): Promise<SyncResult> {
  const src = opts.src ?? sheetSource();
  const lease = await acquireLease(15 * 60);
  const empty: SyncResult = { status: ST.SKIPPED_LOCKED, companies: [], unchanged: 0, forcedFullRead: false, imported: [], onboarded: [], setupErrors: [] };
  if (!lease) return empty;
  try {
    await ensureDefaults();
    const result: SyncResult = { ...empty, status: 'COMPLETED' };
    if (!opts.companyId) {
      try { result.imported = await importFromMainSheet(src); } catch (e: any) { result.setupErrors.push('Main Spreadsheet import: ' + e.message); }
      if (CONFIG.AUTO_ENABLE_NEW_COMPANIES) {
        try { result.onboarded = await onboardNewCompanies(src); } catch (e: any) { result.setupErrors.push('Auto-setup: ' + e.message); }
      }
      // Phase 2: the PSM task sheet (new companies → notify the picked PSM; pending write-backs retried).
      const { syncTasks } = await import('./tasks');
      result.tasks = await syncTasks(src, opts.mode === 'full');
      if (result.tasks.error) result.setupErrors.push('Task sheet: ' + result.tasks.error);
    }

    const students = await loadStudents();
    const studentIndex = buildStudentIndex(students);
    const aliasIndex = await loadAliasIndex();
    const currentPool = poolHash(studentIndex);
    const forceAll = opts.mode === 'full' || !!opts.companyId || (await getSetting(S.POOL_HASH)) !== currentPool;
    result.forcedFullRead = forceAll;
    const runId = 'RUN-' + formatTimestamp().replace(/\D/g, '');
    result.runId = runId;

    const companies = (await loadCompanies()).filter((c) => (opts.companyId ? c.Company_ID === opts.companyId : c.Monitoring_Enabled === 'TRUE'));
    if (opts.companyId && !companies.length) throw new Error(`Company ${opts.companyId} not found`);

    // Drive metadata for all companies in parallel (cheap), then read only what is needed.
    const lost: boolean[] = [];
    const modified = await Promise.all(companies.map((c, i) => src.modifiedAt(cellText(c.Spreadsheet_ID))
      .catch((e: any) => { lost[i] = /Cannot open/i.test(e?.message ?? ''); return ''; })));
    let failedWrite = false;
    for (let i = 0; i < companies.length; i++) {
      const cfg = companies[i];
      if (opts.mode === 'quick' && !forceAll && !companyNeedsRead(cfg, modified[i], lost[i])) { result.unchanged++; continue; }
      const r = await syncCompany(src, cfg, studentIndex, aliasIndex, runId, { quiet: opts.mode === 'quick', modifiedAt: modified[i] });
      result.companies.push(r);
      if (/^Write:/.test(r.errors)) failedWrite = true;
    }
    if (!opts.companyId && !failedWrite) await setSetting(S.POOL_HASH, currentPool);
    await setSetting(S.LAST_POLL_AT, formatTimestamp());
    if (opts.mode === 'full' && !opts.companyId) await setSetting(S.LAST_FULL_AT, formatTimestamp());
    if (result.companies.some((c) => c.status === ST.FAILED)) result.status = 'COMPLETED_WITH_FAILURES';
    return result;
  } finally {
    await releaseLease(lease);
  }
}

async function readCompany(src: SheetSource, cfg: Row) {
  const id = cellText(cfg.Spreadsheet_ID);
  if (!id) throw new Error('Spreadsheet_ID is blank');
  let tab = cellText(cfg.Sheet_Name);
  if (!tab) {
    const tabs = await src.tabs(id);
    if (tabs.length !== 1) throw new Error(`Sheet_Name is blank and the file has ${tabs.length} tabs — set Sheet_Name`);
    tab = tabs[0].title;
  } else {
    const tabs = await src.tabs(id);
    if (!tabs.some((t) => t.title === tab)) throw new Error(`Tab "${tab}" not found. Tabs: ${tabs.map((t) => t.title).join(', ')}`);
  }
  return src.values(id, tab);
}

/** Reads, compares and saves ONE company. Never throws; the outcome is returned and logged. */
export async function syncCompany(src: SheetSource, cfg: Row, studentIndex: StudentIndex, aliasIndex: any, runId: string,
  opts: { quiet: boolean; modifiedAt: string }): Promise<CompanyRun> {
  const startedAt = formatTimestamp();
  const out: CompanyRun = { companyId: cfg.Company_ID, companyName: cfg.Company_Name, status: '', records: 0, ignored: 0, changes: 0, notifications: 0, errors: '', warnings: [] };
  let result: ReturnType<typeof processCompany> | null = null;
  try {
    const values = await readCompany(src, cfg);
    const snaps = await q(`select * from psm_tracker.snapshots where company_id = $1`, [cfg.Company_ID]);
    result = processCompany({
      company: cfg, values, snapshotRows: snaps.rows.map((s) => fromDb(SNAPSHOT, s)), studentIndex, aliasIndex,
      now: startedAt, emailEnabled: false, trackOnlyPool: true,
    });
  } catch (e: any) {
    out.status = ST.FAILED;
    out.errors = 'Read/mapping: ' + (e instanceof SheetAccessError ? e.message : e?.message ?? String(e));
  }

  const cfgUpdate: Row = { Last_Sync_Status: '', Config_Hash: companyConfigHash(cfg) };
  try {
    await tx(async (db) => {
      if (result) {
        for (const ev of result.events) {
          const [sql, params] = insertSql('activity_log', toDb(ACTIVITY, ev), 'on conflict (event_id) do nothing returning event_id');
          out.changes += (await db.query(sql, params)).rows.length;
        }
        for (const n of result.notifications) {
          const row = toDb(NOTIFICATION, { ...n, Read_At: '' });
          const [sql, params] = insertSql('notifications', row, 'on conflict (event_id) do nothing returning id');
          out.notifications += (await db.query(sql, params)).rows.length;
        }
        for (const s of result.snapshot) {
          const row = toDb(SNAPSHOT, s);
          const cols = Object.keys(row).filter((c) => c !== 'application_id');
          const [sql, params] = insertSql('snapshots', row,
            `on conflict (application_id) do update set ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}`);
          await db.query(sql, params);
        }
        out.records = result.recordsRead;
        out.ignored = result.recordsIgnored;
        out.warnings = result.warnings;
        out.status = result.warnings.length ? ST.SUCCESS_WITH_WARNINGS : ST.SUCCESS;
        cfgUpdate.Last_Checked_At = startedAt;
        if (opts.modifiedAt) cfgUpdate.Source_Modified_At = opts.modifiedAt;
      } else if (opts.modifiedAt && !/Cannot open|failed for|timed out|quota/i.test(out.errors)) {
        cfgUpdate.Source_Modified_At = opts.modifiedAt; // fixed failure: retry when the sheet or mapping changes
      } else if (/Cannot open/i.test(out.errors)) {
        cfgUpdate.Source_Modified_At = ''; // no access: the first check that can see the file again re-reads it
      }
      cfgUpdate.Last_Sync_Status = `${out.status} ${startedAt}`;
      await saveCompany(cfg, cfgUpdate, db);
      if (!opts.quiet || out.status === ST.FAILED || out.changes) {
        const w = out.warnings.slice(0, CONFIG.MAX_WARNINGS_LOGGED);
        if (out.warnings.length > w.length) w.push(`… and ${out.warnings.length - w.length} more`);
        await db.query(
          `insert into psm_tracker.sync_runs (run_id, company_id, company_name, started_at, completed_at, records_read, records_ignored, changes, errors, warnings, status)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [runId, cfg.Company_ID, cfg.Company_Name, startedAt, formatTimestamp(), out.records, out.ignored, out.changes, out.errors, w.join('\n'), out.status],
        );
      }
    });
  } catch (e: any) {
    out.status = ST.FAILED;
    out.errors = 'Write: ' + (e?.message ?? e) + ' (nothing was saved for this company; the next check retries)';
  }
  return out;
}

/** Admin: how a company's columns are matched and the first parsed rows. Writes nothing. */
export async function previewMapping(companyId: string, src: SheetSource = sheetSource()) {
  const cfg = (await loadCompanies()).find((c) => c.Company_ID === companyId);
  if (!cfg) throw new Error('Company not found');
  const values = await readCompany(src, cfg);
  const aliasIdx = await loadAliasIndex();
  const { resolveMapping, normalizeRecords } = await import('@/core');
  const m = resolveMapping(values, cfg, aliasIdx);
  const header = values[m.headerRow] ?? [];
  const col = (i: number) => (i >= 0 ? `"${header[i]}" (column ${i + 1})` : '—');
  const norm = normalizeRecords(values, m);
  const studentIndex = buildStudentIndex(await loadStudents());
  const inPool = norm.records.filter((r) => studentIndex.byMobile[r.mobile]).length;
  return {
    headerRow: m.headerRow + 1, mode: m.mode, name: col(m.name), mobile: col(m.mobile), email: col(m.email),
    stages: m.stages.map((s) => ({ stage: s.stage, column: col(s.index) })),
    candidates: norm.records.length, inPool,
    sample: norm.records.filter((r) => studentIndex.byMobile[r.mobile]).slice(0, 5).map((r) => ({ name: r.name, stages: r.stages })),
    warnings: m.warnings.concat(norm.warnings).slice(0, 15),
  };
}

export { nextCompanyNumber, saveCompany, formatId };
