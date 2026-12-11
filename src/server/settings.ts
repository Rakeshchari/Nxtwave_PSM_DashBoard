/**
 * Key/value settings, the sync lease (so two syncs never overlap, across instances), and seeding of the
 * default header aliases and stage rules.
 */
import { CONFIG, formatTimestamp } from '@/core';
import { q, type Q } from './db';

export const S = {
  MAIN_SPREADSHEET_ID: 'main_spreadsheet_id',
  MAIN_SHEET_NAME: 'main_sheet_name',
  MAIN_LAST_MODIFIED: 'main_last_modified',
  ASSIGNMENT_SHEET_ID: 'assignment_sheet_id',
  ASSIGNMENT_SHEET_TAB: 'assignment_sheet_tab',
  LAST_POLL_AT: 'last_poll_at',
  LAST_FULL_AT: 'last_full_at',
  POOL_HASH: 'pool_hash',
  SYNC_LEASE: 'sync_lease',
  LAST_CHECK_REQUEST: 'last_check_request',
  TASK_SHEET_ID: 'task_sheet_id',
  TASK_SHEET_TAB: 'task_sheet_tab',
  TASK_SHEET_MODIFIED: 'task_sheet_modified',
  TASK_LAST_READ: 'task_last_read',
  TASK_LAST_ERROR: 'task_last_error',
  GOOGLE_WRITER: 'google_writer',
  TASK_BASELINE_PENDING: 'task_baseline_pending',
  TASK_LAST_ROW: 'task_last_row',
  COMPANY_FROM_MONTH: 'company_from_month',
  DRILL_TAB: 'drill_tab',
  DRILL_MODIFIED: 'drill_modified',
  DRILL_LAST_READ: 'drill_last_read',
  DRILL_LAST_ERROR: 'drill_last_error',
  DRILL_LAST_ROW: 'drill_last_row',
  DRILL_BASELINE: 'drill_baseline_done',
  COMPANY_TABS_AT: 'company_tabs_at',
  DAYPLAN_SHEET_ID: 'dayplan_sheet_id',
  DAYPLAN_TAB: 'dayplan_tab',
  PREP_PROMPT: 'prep_prompt',
  PREP_PROMPT_AT: 'prep_prompt_at',
} as const;

export async function getSetting(key: string, db: Q = { query: q } as Q): Promise<string> {
  const r = await db.query(`select value from psm_tracker.settings where key = $1`, [key]);
  return r.rows[0]?.value ?? '';
}

export async function setSetting(key: string, value: string, db: Q = { query: q } as Q) {
  await db.query(
    `insert into psm_tracker.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`,
    [key, value],
  );
}

export async function getSettings(keys: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const k of keys) out[k] = await getSetting(k);
  return out;
}

/**
 * Takes the sync lease for `seconds`. Returns false if another sync holds an unexpired lease.
 * Works through the transaction pooler (no advisory locks needed): one conditional UPDATE.
 */
export async function acquireLease(seconds: number): Promise<string | false> {
  const now = new Date();
  const token = now.toISOString() + '|' + Math.random().toString(36).slice(2);
  const until = new Date(now.getTime() + seconds * 1000).toISOString();
  await q(`insert into psm_tracker.settings (key, value) values ($1, '') on conflict (key) do nothing`, [S.SYNC_LEASE]);
  const r = await q(
    // value = "<expiry ISO>|<token>"; ISO strings compare correctly as text, so value < now ⇔ expired.
    `update psm_tracker.settings set value = $2 where key = $1 and (value = '' or value < $3) returning key`,
    [S.SYNC_LEASE, until + '|' + token, now.toISOString()],
  );
  return r.rows.length ? token : false;
}

export async function releaseLease(token: string) {
  await q(`update psm_tracker.settings set value = '' where key = $1 and value like $2`, [S.SYNC_LEASE, '%|' + token]);
}

/** Seeds Header_Aliases and Stage_Rules from the engine defaults, only into empty tables. */
let defaultsChecked = false;
export async function ensureDefaults() {
  if (defaultsChecked) return;
  const a = await q(`select count(*)::int as n from psm_tracker.header_aliases`);
  if (!a.rows[0].n) {
    for (const [field, aliases] of CONFIG.DEFAULT_ALIASES as [string, string[]][]) {
      for (const alias of aliases) {
        await q(`insert into psm_tracker.header_aliases (field, alias, canonical_stage) values ($1, $2, '') on conflict do nothing`, [field, alias]);
      }
    }
    for (const [alias, stage] of CONFIG.DEFAULT_STAGE_ALIASES as [string, string][]) {
      await q(`insert into psm_tracker.header_aliases (field, alias, canonical_stage) values ('Interview_Stage', $1, $2) on conflict do nothing`, [alias, stage]);
    }
  }
  const r = await q(`select count(*)::int as n from psm_tracker.stage_rules`);
  if (!r.rows[0].n) {
    let ord = 0;
    for (const [type, stage, status, result, action] of CONFIG.DEFAULT_RULES as string[][]) {
      await q(
        `insert into psm_tracker.stage_rules (ord, rule_type, stage_pattern, status_pattern, result, action_text, enabled) values ($1, $2, $3, $4, $5, $6, true)`,
        [++ord, type, stage, status, result, action],
      );
    }
  }
  defaultsChecked = true;
}
/** Tests use a fresh database each time. */
export function resetDefaultsCheck() { defaultsChecked = false; }

export const nowText = () => formatTimestamp();
