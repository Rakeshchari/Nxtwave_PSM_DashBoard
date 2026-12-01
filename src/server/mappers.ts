/**
 * Converts between database rows (snake_case) and the engine's row shape (Application_ID, …).
 * One table per entity: [engine field, db column, kind]. 'bool' columns map to 'TRUE'/'FALSE' in the engine.
 */
import type { Row } from '@/core';

type Kind = 'text' | 'bool' | 'int';
type FieldMap = [string, string, Kind?][];

export const COMPANY: FieldMap = [
  ['Company_ID', 'id'], ['Company_Name', 'name'], ['Role', 'role'], ['JOB_ID', 'job_id'],
  ['Spreadsheet_ID', 'spreadsheet_id'], ['Sheet_Name', 'sheet_name'], ['Source_Type', 'source_type'],
  ['Candidate_Name_Column', 'candidate_name_column'], ['Mobile_Number_Column', 'mobile_number_column'],
  ['Email_Column', 'email_column'], ['User_ID_Column', 'user_id_column'], ['Stage_Column', 'stage_column'],
  ['Status_Column', 'status_column'], ['Stage_Columns', 'stage_columns'], ['Final_Status_Column', 'final_status_column'],
  ['Header_Row', 'header_row'], ['Source_Timestamp_Column', 'source_timestamp_column'], ['Handling_PSM', 'handling_psm'],
  ['Internal_Sheet_Link', 'internal_sheet_link'], ['Company_Sheet_Link', 'company_sheet_link'],
  ['Monitoring_Enabled', 'enabled', 'bool'], ['Auto_Setup', 'auto_setup'], ['Last_Checked_At', 'last_checked_at'],
  ['Last_Sync_Status', 'last_sync_status'], ['Source_Modified_At', 'source_modified_at'], ['Config_Hash', 'config_hash'],
  ['Notes', 'notes'],
];

export const SNAPSHOT: FieldMap = [
  ['Application_ID', 'application_id'], ['Candidate_ID', 'candidate_code'], ['Mobile_Number', 'mobile'],
  ['Candidate_Name', 'candidate_name'], ['Company_ID', 'company_id'], ['Company_Name', 'company_name'], ['Role', 'role'],
  ['JOB_ID', 'job_id'], ['Current_Stage', 'current_stage'], ['Current_Status', 'current_status'],
  ['Stage_Status_JSON', 'stage_status'], ['Last_Values_JSON', 'last_values'], ['Last_Checked_At', 'last_checked_at'],
  ['Last_Changed_At', 'last_changed_at'], ['Source_Sheet', 'source_sheet'], ['Source_Present', 'source_present', 'bool'],
  ['Source_Timestamp', 'source_timestamp'], ['Source_Row', 'source_row', 'int'],
];

export const ACTIVITY: FieldMap = [
  ['Event_ID', 'event_id'], ['Application_ID', 'application_id'], ['Candidate_ID', 'candidate_code'],
  ['Candidate_Name', 'candidate_name'], ['Mobile_Number', 'mobile'], ['Assigned_PSM', 'assigned_psm'],
  ['PSM_Email', 'psm_email'], ['Company_ID', 'company_id'], ['Company_Name', 'company_name'], ['Role', 'role'],
  ['JOB_ID', 'job_id'], ['Stage_Name', 'stage_name'], ['Previous_Status', 'previous_status'], ['New_Status', 'new_status'],
  ['Event_Type', 'event_type'], ['Detected_At', 'detected_at'], ['Source_Sheet', 'source_sheet'],
  ['Handling_PSM', 'handling_psm'], ['Ownership_Status', 'ownership_status'], ['Source_Timestamp', 'source_timestamp'],
];

export const NOTIFICATION: FieldMap = [
  ['Notification_ID', 'id'], ['Event_ID', 'event_id'], ['PSM_Email', 'psm_email'], ['Assigned_PSM', 'assigned_psm'],
  ['Candidate_ID', 'candidate_code'], ['Candidate_Name', 'candidate_name'], ['Mobile_Number', 'mobile'],
  ['Company_Name', 'company_name'], ['Role', 'role'], ['Stage_Name', 'stage_name'], ['Previous_Status', 'previous_status'],
  ['New_Status', 'new_status'], ['Message', 'message'], ['Notification_Type', 'type'], ['Created_At', 'created_at'],
  ['Read_At', 'read_at'],
];

export const SYNC_RUN: FieldMap = [
  ['Run_ID', 'run_id'], ['Company_ID', 'company_id'], ['Company_Name', 'company_name'], ['Started_At', 'started_at'],
  ['Completed_At', 'completed_at'], ['Records_Read', 'records_read', 'int'], ['Records_Ignored', 'records_ignored', 'int'],
  ['Changes_Detected', 'changes', 'int'], ['Errors', 'errors'], ['Warnings', 'warnings'], ['Sync_Status', 'status'],
];

export const RULE: FieldMap = [
  ['Rule_Type', 'rule_type'], ['Stage_Pattern', 'stage_pattern'], ['Status_Pattern', 'status_pattern'],
  ['Result', 'result'], ['Action_Text', 'action_text'], ['Enabled', 'enabled', 'bool'],
];

export const ALIAS: FieldMap = [['Field', 'field'], ['Alias', 'alias'], ['Canonical_Stage', 'canonical_stage']];

export function fromDb(map: FieldMap, row: Row): Row {
  const out: Row = {};
  map.forEach(([k, c, kind]) => {
    const v = row[c];
    out[k] = kind === 'bool' ? (v ? 'TRUE' : 'FALSE') : v === null || v === undefined ? '' : kind === 'int' ? v : String(v);
  });
  return out;
}

export function toDb(map: FieldMap, obj: Row): Row {
  const out: Row = {};
  map.forEach(([k, c, kind]) => {
    if (!(k in obj)) return;
    const v = obj[k];
    if (kind === 'bool') out[c] = v === true || /^(true|yes|1)$/i.test(String(v ?? '').trim());
    else if (kind === 'int') out[c] = v === '' || v === null || v === undefined ? null : Number(v);
    else out[c] = v === null || v === undefined ? '' : String(v);
  });
  return out;
}

/** INSERT … for one row object (db columns). Returns [sql, params]. */
export function insertSql(table: string, row: Row, onConflict = ''): [string, unknown[]] {
  const cols = Object.keys(row);
  const params = cols.map((c) => row[c]);
  return [`insert into psm_tracker.${table} (${cols.join(', ')}) values (${cols.map((_, i) => '$' + (i + 1)).join(', ')}) ${onConflict}`, params];
}

/** Candidate (db row + owner name) → engine "Student_Master" row. Only active candidates are passed in. */
export function studentFromDb(c: Row): Row {
  return {
    Candidate_ID: c.code, Candidate_Name: c.name, Mobile_Number: c.mobile, Email: c.email ?? '',
    Assigned_PSM: c.psm_name ?? '', PSM_Email: c.psm_email ?? '', Pool_Status: c.active ? 'Active' : 'Removed',
  };
}

/** Engine notification row with Read_Status derived from read_at. */
export function notificationFromDb(n: Row): Row {
  const r = fromDb(NOTIFICATION, n);
  r.Read_Status = n.read_at ? 'Read' : 'Unread';
  return r;
}
