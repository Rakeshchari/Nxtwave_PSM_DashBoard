/* eslint-disable */
// @ts-nocheck
/**
 * PSM Tracker core engine — pure logic, no I/O.
 * Ported verbatim from the Apps Script project (where it is covered by 200+ tests) by scripts/port-core.mjs,
 * then maintained here. Typed entry points are in src/core/index.ts.
 */
// ---------------------------------------------------------------- from Config.js
/**
 * Config.js — every setting in one place. No logic here.
 *
 * Things an admin changes day to day (company mappings, header aliases, stage rules, users)
 * live in the central spreadsheet tabs, NOT here. This file only holds structure and defaults.
 */
export const CONFIG = {
  TIMEZONE: 'Asia/Kolkata',
  TZ_OFFSET_MINUTES: 330, // IST has no daylight saving, so a fixed offset is safe

  // Script Properties keys
  PROPS: {
    DB_SPREADSHEET_ID: 'DB_SPREADSHEET_ID',         // central DB (set by setupDatabase)
    MAIN_SPREADSHEET_ID: 'MAIN_SPREADSHEET_ID',     // existing Main Spreadsheet (read only)
    MAIN_SHEET_NAME: 'MAIN_SHEET_NAME',             // its company-master tab
    LEGACY_STUDENT_MASTER_ID: 'LEGACY_STUDENT_MASTER_ID', // existing student-master spreadsheet (read only)
    LEGACY_STUDENT_MASTER_TAB: 'LEGACY_STUDENT_MASTER_TAB',
    ASSIGNMENT_SHEET_ID: 'ASSIGNMENT_SHEET_ID',     // assigned-candidates sheet with a Mentor column (read only)
    ASSIGNMENT_SHEET_TAB: 'ASSIGNMENT_SHEET_TAB',   // blank = first tab
    ASSIGNMENT_ONLY_MENTOR: 'ASSIGNMENT_ONLY_MENTOR', // optional: import one mentor only (demo), e.g. Rakesh
    EMAIL_ENABLED: 'EMAIL_ENABLED',                 // 'true' to send daily email digests
    LAST_CANDIDATE_NUMBER: 'LAST_CANDIDATE_NUMBER',
    LAST_COMPANY_NUMBER: 'LAST_COMPANY_NUMBER',
    CHECKPOINT_INDEX: 'SYNC_CHECKPOINT_INDEX',
    CHECKPOINT_RUN_ID: 'SYNC_CHECKPOINT_RUN_ID',
    SAMPLE_SHEET_IDS: 'SAMPLE_SHEET_IDS',           // sample company sheets created by loadSampleData
    MAIN_LAST_MODIFIED: 'MAIN_LAST_MODIFIED',       // quick sync: Main Spreadsheet version already imported
    POOL_HASH: 'POOL_HASH',                         // quick sync: fingerprint of the assigned pool at the last full read
    LAST_POLL_AT: 'LAST_POLL_AT'                    // time of the last completed check (shown on the dashboard)
  },

  SHEETS: {
    STUDENTS: 'Student_Master',
    COMPANIES: 'Company_Config',
    SNAPSHOT: 'Status_Snapshot',
    ACTIVITY: 'Activity_Log',
    NOTIFICATIONS: 'Notifications',
    SYNC: 'Sync_Log',
    UNMAPPED: 'Unmapped_Candidates',
    USERS: 'Users',
    ALIASES: 'Header_Aliases',
    RULES: 'Stage_Rules'
  },

  // Column headers of every central tab. Columns are always found by NAME, never by position,
  // so an admin may reorder columns. setupDatabase only ever ADDS missing columns.
  HEADERS: {
    Student_Master: ['Candidate_ID', 'Candidate_Name', 'Mobile_Number', 'Email', 'Assigned_PSM',
      'PSM_Email', 'Pool_Status', 'Created_At', 'Mobile_Raw', 'Notes'],
    Company_Config: ['Company_ID', 'Company_Name', 'Role', 'JOB_ID', 'Spreadsheet_ID', 'Sheet_Name',
      'Source_Type', 'Candidate_Name_Column', 'Mobile_Number_Column', 'Email_Column', 'User_ID_Column',
      'Stage_Column', 'Monitoring_Enabled', 'Last_Checked_At',
      // additions (see ARCHITECTURE.md §3)
      'Status_Column', 'Stage_Columns', 'Final_Status_Column', 'Header_Row', 'Source_Timestamp_Column',
      'Handling_PSM', 'Internal_Sheet_Link', 'Company_Sheet_Link', 'Last_Sync_Status', 'Notes',
      // quick sync: when the sheet was last read, a fingerprint of this row's mapping, and auto-setup status
      'Source_Modified_At', 'Config_Hash', 'Auto_Setup'],
    Status_Snapshot: ['Application_ID', 'Candidate_ID', 'Mobile_Number', 'Candidate_Name', 'Company_ID',
      'Company_Name', 'Role', 'JOB_ID', 'Current_Stage', 'Current_Status', 'Stage_Status_JSON',
      'Last_Checked_At', 'Last_Changed_At', 'Source_Sheet',
      'Source_Present', 'Source_Timestamp', 'Source_Row', 'Last_Values_JSON'],
    Activity_Log: ['Event_ID', 'Application_ID', 'Candidate_ID', 'Candidate_Name', 'Mobile_Number',
      'Assigned_PSM', 'Company_Name', 'Role', 'JOB_ID', 'Stage_Name', 'Previous_Status', 'New_Status',
      'Event_Type', 'Detected_At', 'Source_Sheet',
      'Company_ID', 'PSM_Email', 'Handling_PSM', 'Ownership_Status', 'Source_Timestamp'],
    Notifications: ['Notification_ID', 'Event_ID', 'Candidate_ID', 'Assigned_PSM', 'PSM_Email',
      'Company_Name', 'Candidate_Name', 'Message', 'Notification_Type', 'Created_At', 'Read_Status',
      'Delivery_Status',
      'Role', 'Stage_Name', 'Previous_Status', 'New_Status', 'Mobile_Number', 'Read_At'],
    Sync_Log: ['Sync_ID', 'Company_ID', 'Company_Name', 'Started_At', 'Completed_At', 'Records_Read',
      'Changes_Detected', 'Errors', 'Sync_Status', 'Run_ID', 'Warnings', 'Records_Ignored'],
    Unmapped_Candidates: ['Application_ID', 'Mobile_Number', 'Mobile_Raw', 'Candidate_Name', 'Email',
      'Company_ID', 'Company_Name', 'Role', 'JOB_ID', 'Reason', 'First_Seen_At', 'Last_Seen_At',
      'Resolution_Status', 'Resolved_By', 'Resolved_At'],
    Users: ['Email', 'Name', 'Role', 'Active'],
    Header_Aliases: ['Field', 'Alias', 'Canonical_Stage'],
    Stage_Rules: ['Rule_Type', 'Stage_Pattern', 'Status_Pattern', 'Result', 'Action_Text', 'Enabled']
  },

  ID: {
    CANDIDATE_PREFIX: 'CAND-',
    COMPANY_PREFIX: 'CMP-',
    DIGITS: 4
  },

  SOURCE_TYPES: ['OVERALL_STAGE', 'MULTI_STAGE'],
  OVERALL_STAGE_KEY: 'Overall Stage',  // stage name used for Format A sheets without a Status column
  FINAL_STAGE_KEY: 'Final Status',

  ROLES: { ADMIN: 'ADMIN', PSM: 'PSM' },
  UNMAPPED_LABEL: 'Unmapped',

  OWNERSHIP: { MAPPED: 'MAPPED', UNMAPPED: 'UNMAPPED', CONFLICT: 'CONFLICT', NO_PSM: 'NO_PSM' },

  EVENT: {
    NEW_APPLICATION: 'NEW_APPLICATION',
    STAGE_CHANGE: 'STAGE_CHANGE',
    STATUS_CLEARED: 'STATUS_CLEARED',
    REMOVED_FROM_SHEET: 'REMOVED_FROM_SHEET',
    REAPPEARED_IN_SHEET: 'REAPPEARED_IN_SHEET',
    STATUS_RESTORED: 'STATUS_RESTORED'   // an erased value typed back unchanged: logged, never re-notified
  },
  // true: only candidates in Student_Master (the assigned pool) are tracked; everyone else in a company sheet is
  // ignored (no events, notifications or Unmapped rows). false: everyone is tracked and non-pool candidates go to Unmapped.
  TRACK_ONLY_POOL: true,

  // Event types that create a PSM notification. Add 'STATUS_CLEARED' here to be told about erased values.
  NOTIFY_EVENT_TYPES: ['NEW_APPLICATION', 'STAGE_CHANGE'],

  SYNC_STATUS: {
    SUCCESS: 'SUCCESS',
    SUCCESS_WITH_WARNINGS: 'SUCCESS_WITH_WARNINGS',
    FAILED: 'FAILED',
    SKIPPED_LOCKED: 'SKIPPED_LOCKED',
    PARTIAL_RUN: 'PARTIAL_RUN'
  },

  DELIVERY: { IN_APP: 'In-App', EMAIL_PENDING: 'Email Pending', EMAILED: 'Emailed', EMAIL_FAILED: 'Email Failed' },

  HEADER_SEARCH_ROWS: 10,          // header row auto-detect looks at the first N rows
  TIME_BUDGET_MS: 270000,          // stop starting new companies after 4.5 min (limit is 6)
  LOCK_WAIT_MS: 10000,
  OPEN_RETRIES: 1,                 // extra attempts when opening a company spreadsheet fails
  DAILY_TRIGGER_HOUR: 7,           // 7 AM IST: full check of every company (safety net)
  QUICK_SYNC_MINUTES: 5,           // quick check interval: 1, 5, 10, 15 or 30 (Apps Script limits)
  CHECK_NOW_MIN_GAP_SECONDS: 60,   // "Refresh" on the dashboard runs a check at most once a minute
  // New companies (from the Main Spreadsheet, or a Company_Config row with only a name + link) get their format
  // detected and monitoring switched on automatically. Write OFF in Auto_Setup to keep a row manual.
  AUTO_ENABLE_NEW_COMPANIES: true,
  CONTINUATION_DELAY_MS: 60000,

  // Sanity guard: refuse to update a company when the read looks broken
  SANITY: { MIN_SNAPSHOT_ROWS: 5, MIN_RATIO: 0.5 },

  MAX_WARNINGS_LOGGED: 20,
  DASHBOARD_NOTIFICATION_LIMIT: 200,

  // Seeded into Header_Aliases on first setup. Matching ignores case, spaces and punctuation.
  DEFAULT_ALIASES: [
    ['Candidate_Name', ['name', 'candidate name', 'full name', 'student name', 'candidate full name', 'student full name']],
    ['Mobile_Number', ['mobile', 'mobile number', 'mobile no', 'mobile num', 'phone', 'phone number', 'phone no',
      'contact number', 'contact no', 'contact', 'whatsapp number', 'student mobile', 'student mobile number',
      'studentnumber', 'student number']],
    ['Email', ['email', 'email id', 'email address', 'mail id', 'mail', 'student email']],
    ['User_ID', ['user id', 'userid', 'uid', 'student id', 'candidate id']],
    ['Stage', ['stage', 'current stage', 'overall stage', 'interview stage', 'candidate stage']],
    ['Final_Status', ['final status', 'final result', 'offer status']],
    ['Source_Timestamp', ['last updated', 'updated on', 'updated at', 'last modified', 'last updated on']]
  ],
  // Interview-stage column aliases: [alias, canonical stage name]
  DEFAULT_STAGE_ALIASES: [
    ['screening', 'Screening'], ['screening round', 'Screening'], ['resume screening', 'Resume Screening'],
    ['internal screening', 'Internal Screening'],
    ['resume shortlisted', 'Resume Shortlisted'], ['resume shortlisting', 'Resume Shortlisted'], ['shortlisted', 'Resume Shortlisted'],
    ['assessment', 'Assessment'], ['assessment round', 'Assessment'], ['online assessment', 'Assessment'],
    ['assignment', 'Assignment'], ['assignment round', 'Assignment'],
    ['tr1', 'TR1'], ['tr 1', 'TR1'], ['tr round 1', 'TR1'], ['technical round 1', 'TR1'],
    ['tr2', 'TR2'], ['tr 2', 'TR2'], ['tr round 2', 'TR2'], ['technical round 2', 'TR2'],
    ['tr3', 'TR3'], ['tr 3', 'TR3'], ['tr round 3', 'TR3'], ['technical round 3', 'TR3'],
    ['hr', 'HR'], ['hr round', 'HR'],
    ['mr', 'MR'], ['mr round', 'MR'], ['managerial round', 'MR']
  ],

  // Seeded into Stage_Rules. Patterns are case-insensitive regular expressions; FIRST match wins
  // within each Rule_Type. Blank pattern = matches anything.
  // [Rule_Type, Stage_Pattern, Status_Pattern, Result, Action_Text]
  DEFAULT_RULES: [
    ['STAGE_CATEGORY', 'final|offer|placed|joined', '', 'Final', ''],
    ['STAGE_CATEGORY', '\\bhr\\b|human resource', '', 'HR', ''],
    ['STAGE_CATEGORY', '\\bmr\\b|manag', '', 'Managerial', ''],
    ['STAGE_CATEGORY', '\\btr\\b|\\btr ?\\d|tech', '', 'Technical', ''],
    ['STAGE_CATEGORY', 'assess|assign|coding|aptitude|online test', '', 'Assessment', ''],
    ['STAGE_CATEGORY', 'screen|shortlist', '', 'Screening', ''],
    ['STATUS_OUTCOME', '', '^(no|n)$', 'Rejected', ''],   // Yes/No answers, e.g. "Resume Shortlisted: No"
    ['STATUS_OUTCOME', '', '^(yes|y)$', 'Selected', ''],
    ['STATUS_OUTCOME', '', 'not ?select|reject|fail|not ?clear|not ?shortlist|drop|no ?show|not interested|withdr', 'Rejected', ''],
    ['STATUS_OUTCOME', '', 'hold', 'On Hold', ''],
    ['STATUS_OUTCOME', '', 'select|clear|pass|shortlist|qualif|offer|placed|joined|proceed', 'Selected', ''],
    ['STATUS_OUTCOME', '', 'schedul|pending|await|progress|yet to', 'Pending', ''],
    ['PREPARATION', 'final|offer|placed|joined', '', 'FALSE', ''],
    ['PREPARATION', '', '^(no|n)$|not ?select|reject|fail|not ?clear|hold|drop|withdr', 'FALSE', ''],
    ['PREPARATION', '', '^(yes|y)$|select|clear|pass|shortlist|qualif', 'TRUE', 'Start next-round preparation.'],
    ['PREPARATION', '', 'schedul', 'TRUE', 'Interview scheduled – prepare the candidate.']
  ]
};


// ---------------------------------------------------------------- from Utils.js
/**
 * Utils.js — small PURE helpers (no Google API calls, so they run in Node tests too).
 */

/**
 * Normalises a mobile number to the single matching key used everywhere.
 *   "+91 98765-43210", "919876543210", "09876543210", 9876543210, "9876543210.0" -> "9876543210"
 *   "+1 415 555 0100" (non-Indian, written with + or 00)                     -> "+14155550100"
 *   "98765 43210 / 91234 56789" -> first number, status 'multiple'
 * Returns { value, raw, status } where status is '' (ok), 'multiple', 'missing' or 'invalid'.
 * value is '' whenever status is 'missing' or 'invalid' — an invalid number is never used for matching.
 */
export function normalizeMobile(input) {
  var text = input === null || input === undefined ? '' : String(input).trim();
  if (text === '') return { value: '', raw: '', status: 'missing' };
  text = text.replace(/\.0+$/, ''); // numbers that went through a float, e.g. "9876543210.0"

  var parts = text.split(/\s*(?:,|\/|;|\||\bor\b)\s*/i).filter(function (p) {
    return p.replace(/\D/g, '').length >= 8;
  });
  if (parts.length > 1) {
    var first = normalizeSingleMobile_(parts[0]);
    return first ? { value: first, raw: text, status: 'multiple' } : { value: '', raw: text, status: 'invalid' };
  }
  var one = normalizeSingleMobile_(parts.length ? parts[0] : text);
  return one ? { value: one, raw: text, status: '' } : { value: '', raw: text, status: 'invalid' };
}

/** One number -> normalised key, or '' if it is not a usable mobile number. */
export function normalizeSingleMobile_(text) {
  var international = /^\s*(\+|00)/.test(text);
  var d = String(text).replace(/\D/g, '');
  if (/^00/.test(d)) d = d.slice(2);
  if (d.length === 12 && d.indexOf('91') === 0) d = d.slice(2);
  else if (d.length === 11 && d.charAt(0) === '0') d = d.slice(1);
  if (/^[6-9]\d{9}$/.test(d)) return d;
  if (international && d.indexOf('91') !== 0 && d.length >= 8 && d.length <= 15) return '+' + d;
  return '';
}

/** "Mobile No." -> "mobile no", "TR-1" -> "tr 1". Used for all header comparisons. */
export function normalizeHeader(h) {
  return String(h === null || h === undefined ? '' : h).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Comparison form of a status: trims, collapses spaces, ignores case. The original text is kept elsewhere. */
export function normalizeStatus(v) {
  return cellText(v).replace(/\s+/g, ' ').trim().toLowerCase();
}

export function isDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

/** Any sheet cell -> trimmed text. Dates become "yyyy-MM-dd" (or with time if it has one), in IST. */
export function cellText(v) {
  if (v === null || v === undefined) return '';
  if (isDate_(v)) {
    var ts = formatTimestamp(v);
    return /00:00:00$/.test(ts) ? ts.slice(0, 10) : ts;
  }
  if (v === true) return 'TRUE';
  if (v === false) return 'FALSE';
  return String(v).trim();
}

/** Date -> "yyyy-MM-dd HH:mm:ss" in IST (fixed offset, no DST in India). */
export function formatTimestamp(date) {
  var d = date || nowDate_();
  return new Date(d.getTime() + CONFIG.TZ_OFFSET_MINUTES * 60000).toISOString().slice(0, 19).replace('T', ' ');
}

/** Same value, whether the sheet returns it as a Date or as text. */
export function timestampText(v) {
  return isDate_(v) ? formatTimestamp(v) : cellText(v);
}

/** TRUE/yes/1 -> true. */
export function toBool(v) {
  return v === true || /^(true|yes|y|1)$/i.test(String(v === null || v === undefined ? '' : v).trim());
}

/** 7 -> "CAND-0007" */
export function formatId(prefix, num) {
  var s = String(num);
  while (s.length < CONFIG.ID.DIGITS) s = '0' + s;
  return prefix + s;
}

/** "CAND-0007" -> 7 (only for the given prefix), anything else -> 0. */
export function parseIdNumber(id, prefix) {
  var s = String(id || '');
  if (s.indexOf(prefix) !== 0) return 0;
  var n = parseInt(s.slice(prefix.length), 10);
  return isNaN(n) ? 0 : n;
}

export function slug(s) {
  return normalizeHeader(s).replace(/ /g, '-');
}

/**
 * Deterministic 64-bit hash (cyrb53 variant) as 16 hex chars. Used for Event_IDs so that
 * re-processing the same change always yields the same ID (idempotency).
 */
export function stableHash(str) {
  var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (var i = 0; i < str.length; i++) {
    var ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return ('00000000' + (h2 >>> 0).toString(16)).slice(-8) + ('00000000' + (h1 >>> 0).toString(16)).slice(-8);
}

/**
 * "Screening Round=Screening | TR Round 1=TR1 | HR" -> [{header:'Screening Round', stage:'Screening'}, ...]
 * Separators: | or new line. Without "=", the header text is also the stage name.
 */
export function parseStageColumns(text) {
  return String(text || '').split(/\||\n/).map(function (part) {
    var p = part.trim();
    if (!p) return null;
    var eq = p.indexOf('=');
    var header = (eq === -1 ? p : p.slice(0, eq)).trim();
    var stage = (eq === -1 ? p : p.slice(eq + 1)).trim() || header;
    return header ? { header: header, stage: stage } : null;
  }).filter(Boolean);
}

/** Google Sheets URL (or bare ID) -> { id, gid }. id '' if none found. */
export function parseSheetLink(link) {
  var s = String(link || '').trim();
  var m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  var id = m ? m[1] : (/^[a-zA-Z0-9_-]{30,}$/.test(s) ? s : '');
  var g = s.match(/[#&?]gid=(\d+)/);
  return { id: id, gid: g ? g[1] : '' };
}

export function safeJsonParse(text, fallback) {
  if (text === null || text === undefined || String(text).trim() === '') return fallback;
  try { return JSON.parse(String(text)); } catch (e) { return fallback; }
}

export function lower(v) {
  return String(v === null || v === undefined ? '' : v).trim().toLowerCase();
}

/** The clock. Tests replace this to simulate different days. */
export const clock = { now: () => new Date() };
export function nowDate_() {
  return clock.now();
}


// ---------------------------------------------------------------- from Ownership.js
/**
 * Ownership.js — PURE. Who owns a candidate? Matching is by normalised mobile number ONLY.
 * Names are never used to match, so two "Rahul"s with different numbers stay separate.
 */

/**
 * Builds the lookup used by every sync.
 * @param {Object[]} rows Student_Master rows as objects (from Db readTable_).
 * @return {{byMobile: Object, issues: Object[]}}
 *   byMobile[mobile] = { candidateId, name, psm, psmEmail, poolStatus, rows:[sheet rows], conflict }
 *   issues: [{ row, type: 'INVALID_MOBILE'|'MISSING_MOBILE'|'DUPLICATE_MOBILE'|'NO_PSM', message }]
 */
export function buildStudentIndex(rows) {
  var byMobile = {}, issues = [];
  rows.forEach(function (r, i) {
    var rowNum = r._row || i + 2;
    var name = cellText(r.Candidate_Name);
    if (!name && !cellText(r.Mobile_Number)) return; // blank row
    if (isNoMobile(r.Mobile_Number)) return; // number still to be filled in: nothing to match yet
    var m = normalizeMobile(r.Mobile_Number);
    if (m.status === 'missing') {
      issues.push({ row: rowNum, type: 'MISSING_MOBILE', message: 'Row ' + rowNum + ' (' + name + '): no mobile number' });
      return;
    }
    if (m.status === 'invalid') {
      issues.push({ row: rowNum, type: 'INVALID_MOBILE', message: 'Row ' + rowNum + ' (' + name + '): invalid mobile "' + m.raw + '"' });
      return;
    }
    var psm = cellText(r.Assigned_PSM), psmEmail = lower(r.PSM_Email);
    if (!psm && !psmEmail) {
      issues.push({ row: rowNum, type: 'NO_PSM', message: 'Row ' + rowNum + ' (' + name + '): no Assigned_PSM' });
    } else if (!psmEmail) {
      issues.push({ row: rowNum, type: 'NO_PSM_EMAIL',
        message: 'Row ' + rowNum + ' (' + name + '): PSM_Email is blank — the PSM cannot see this candidate on the dashboard' });
    }
    var existing = byMobile[m.value];
    if (existing) {
      existing.conflict = true;
      existing.rows.push(rowNum);
      issues.push({ row: rowNum, type: 'DUPLICATE_MOBILE',
        message: 'Mobile ' + m.value + ' is on several rows: ' + existing.rows.join(', ') + ' — ownership is ambiguous until fixed' });
      return;
    }
    byMobile[m.value] = {
      candidateId: cellText(r.Candidate_ID), name: name, psm: psm, psmEmail: psmEmail,
      poolStatus: cellText(r.Pool_Status), rows: [rowNum], conflict: false
    };
  });
  return { byMobile: byMobile, issues: issues };
}

/**
 * Resolves the owner of a normalised mobile.
 * Only status MAPPED ever produces a PSM notification. Anything else is shown as Unmapped
 * (with the reason) — a PSM is never guessed.
 */
export function resolveOwner(index, mobile) {
  var O = CONFIG.OWNERSHIP;
  var e = mobile ? index.byMobile[mobile] : null;
  if (!e) return { status: O.UNMAPPED, candidateId: '', name: '', psm: '', psmEmail: '', reason: 'Not in Student_Master' };
  if (e.conflict) {
    return { status: O.CONFLICT, candidateId: '', name: e.name, psm: '', psmEmail: '',
      reason: 'Mobile is on several Student_Master rows (' + e.rows.join(', ') + ')' };
  }
  if (!e.psm && !e.psmEmail) {
    return { status: O.NO_PSM, candidateId: e.candidateId, name: e.name, psm: '', psmEmail: '',
      reason: 'Candidate has no Assigned_PSM in Student_Master' };
  }
  return { status: O.MAPPED, candidateId: e.candidateId, name: e.name, psm: e.psm || e.psmEmail,
    psmEmail: e.psmEmail, reason: '' };
}

/** Label stored in Activity_Log.Assigned_PSM. */
export function ownerLabel(owner) {
  return owner.status === CONFIG.OWNERSHIP.MAPPED ? owner.psm : CONFIG.UNMAPPED_LABEL;
}

/**
 * Fills blank Candidate_ID / Created_At / Mobile_Raw cells in Student_Master.
 * Existing IDs are never changed. Numbers continue from max(lastNumber, highest CAND- id in the sheet),
 * so an ID is never reused even if a row was deleted.
 * @return {{updates: [{row, values:{field:value}}], lastNumber}}
 */
export function planStudentIdFill(rows, lastNumber, now) {
  var P = CONFIG.ID.CANDIDATE_PREFIX;
  var max = Number(lastNumber) || 0;
  rows.forEach(function (r) { max = Math.max(max, parseIdNumber(r.Candidate_ID, P)); });
  var updates = [];
  rows.forEach(function (r, i) {
    if (!cellText(r.Candidate_Name) && !cellText(r.Mobile_Number)) return;
    var values = {};
    if (!cellText(r.Candidate_ID)) { max += 1; values.Candidate_ID = formatId(P, max); }
    if (!cellText(r.Created_At)) values.Created_At = now;
    if (!cellText(r.Mobile_Raw) && cellText(r.Mobile_Number)) values.Mobile_Raw = cellText(r.Mobile_Number);
    if (Object.keys(values).length) updates.push({ row: r._row || i + 2, values: values });
  });
  return { updates: updates, lastNumber: max };
}

/**
 * Plans an import from the existing student-master project's "Student Master" tab
 * (headers: Student ID, Student Name, Mobile Number, Email). Keeps the STU- IDs.
 * Mobiles already in Student_Master are skipped. Imported rows have no PSM yet (Pool_Status "Needs PSM").
 * @return {{rows: Object[], skipped: number, invalid: number}}
 */
export function planLegacyStudentImport(legacyValues, existingRows, now) {
  var out = { rows: [], skipped: 0, invalid: 0 };
  if (!legacyValues || legacyValues.length < 2) return out;
  var header = legacyValues[0].map(normalizeHeader);
  function col(names) {
    for (var i = 0; i < header.length; i++) if (names.indexOf(header[i]) !== -1) return i;
    return -1;
  }
  var cId = col(['student id', 'candidate id']), cName = col(['student name', 'candidate name', 'name']);
  var cMob = col(['mobile number', 'mobile', 'phone number']), cEmail = col(['email', 'email id']);
  if (cMob === -1) throw new Error('Legacy Student Master: no "Mobile Number" column found');
  var known = {};
  existingRows.forEach(function (r) { var m = normalizeMobile(r.Mobile_Number); if (m.value) known[m.value] = true; });
  legacyValues.slice(1).forEach(function (row) {
    var m = normalizeMobile(row[cMob]);
    if (!m.value) { if (m.status !== 'missing') out.invalid++; return; }
    if (known[m.value]) { out.skipped++; return; }
    known[m.value] = true;
    out.rows.push({
      Candidate_ID: cId === -1 ? '' : cellText(row[cId]),
      Candidate_Name: cName === -1 ? '' : cellText(row[cName]),
      Mobile_Number: m.value,
      Email: cEmail === -1 ? '' : cellText(row[cEmail]),
      Assigned_PSM: '', PSM_Email: '', Pool_Status: 'Needs PSM', Created_At: now,
      Mobile_Raw: m.raw, Notes: 'Imported from legacy Student Master'
    });
  });
  return out;
}

/**
 * Plans an import of candidate → mentor (PSM) assignments from the assigned-candidates sheet.
 * Columns are found by header name (aliases below), in the first rows of the tab. The mentor is matched to
 * the Users tab by email (if the sheet has a mentor-email column) or by name; the match gives PSM_Email.
 *
 * Safety rules:
 *  - matching key is the normalised mobile; invalid/missing mobiles are reported, never imported
 *  - a mobile listed twice in the source with DIFFERENT mentors is a conflict and is not imported
 *  - an existing Student_Master row is only COMPLETED (blank PSM filled), never re-assigned silently;
 *    a different mentor in the source is reported as a conflict for the admin to decide
 *  - a mentor not found in Users is still imported (Assigned_PSM = mentor name) but reported, because
 *    without PSM_Email that PSM cannot see the candidate on the dashboard
 *
 * @param values      2-D values of the assignment tab
 * @param existing    current Student_Master rows (objects with _row)
 * @param users       Users rows
 * @param onlyMentor  optional: import only this mentor's candidates (e.g. "Rakesh" for a demo)
 * Rows without a mobile are imported under a placeholder key (see noMobileKey) until the number is filled in;
 * rows without a mentor are imported unassigned.
 * @return {{add, fill, rekey, conflicts, unknownMentors, invalid, noMobile, rowKeys, skipped, mentors, header}}
 */
/** Stand-in for a missing mobile. Letters only, so it can never be read as (or collide with) a phone number. */
export function noMobileKey(identity) {
  var s = lower(identity).replace(/\s+/g, ' ');
  var letters = function (h) { return h.replace(/[^a-z0-9]/gi, '').replace(/\d/g, function (d) { return 'ghijklmnop'.charAt(+d); }); };
  return 'nomobile-' + letters(stableHash(s)) + '-' + letters(stableHash('x' + s));
}

export function isNoMobile(v) { return /^nomobile-[a-z-]+$/.test(String(v || '')); }

export function mobileKey_(v) { return isNoMobile(v) ? String(v) : normalizeMobile(v).value; }

export function planAssignmentImport(values, existing, users, now, onlyMentor) {
  var A = {
    name: ['name', 'candidate name', 'student name', 'full name', 'candidate full name', 'student full name'],
    mobile: CONFIG.DEFAULT_ALIASES.filter(function (p) { return p[0] === 'Mobile_Number'; })[0][1],
    email: ['email', 'email id', 'email address', 'mail id', 'student email', 'candidate email'],
    userId: ['user id', 'userid', 'uid', 'student id', 'candidate id'],
    mentor: ['mentor', 'mentor name', 'psm', 'psm name', 'assigned psm', 'assigned mentor', 'mentor assigned'],
    mentorEmail: ['mentor email', 'mentor email id', 'mentor mail', 'psm email', 'psm email id']
  };
  var hr = -1, header = [];
  for (var r = 0; r < Math.min(values.length, CONFIG.HEADER_SEARCH_ROWS); r++) {
    var h = values[r].map(normalizeHeader);
    var has = function (list) { return h.some(function (x) { return list.indexOf(x) !== -1; }); };
    if (has(A.mobile) && has(A.mentor)) { hr = r; header = h; break; }
  }
  if (hr === -1) throw new Error('Assignment sheet: no header row with both a mobile column and a "Mentor" column in the first ' +
    CONFIG.HEADER_SEARCH_ROWS + ' rows');
  var col = function (list) { for (var i = 0; i < header.length; i++) if (list.indexOf(header[i]) !== -1) return i; return -1; };
  var C = { name: col(A.name), mobile: col(A.mobile), email: col(A.email), userId: col(A.userId), mentor: col(A.mentor), mentorEmail: col(A.mentorEmail) };
  var get = function (row, c) { return c >= 0 ? cellText(row[c]) : ''; };

  var userByName = {}, userByEmail = {};
  users.forEach(function (u) {
    if (cellText(u.Active) && !toBool(u.Active)) return;
    userByEmail[lower(u.Email)] = u;
    if (cellText(u.Name)) userByName[lower(u.Name)] = u;
  });
  var existingByMobile = {}, byUid = {}, byEmail = {}, byName = {};
  existing.forEach(function (s) {
    var m = isNoMobile(s.Mobile_Number) ? s.Mobile_Number : normalizeMobile(s.Mobile_Number).value;
    if (m && !existingByMobile[m]) existingByMobile[m] = s;
    if (cellText(s.External_ID)) byUid[lower(s.External_ID)] = s;
    if (cellText(s.Email)) byEmail[lower(s.Email)] = s;
    if (cellText(s.Candidate_Name)) byName[lower(s.Candidate_Name)] = s;
  });
  var real = function (v) { var t = cellText(v); return /^#(n\/a|ref!|value!|name\?)$/i.test(t) || /^(n\/?a|-+)$/i.test(t) ? '' : t; };

  var out = { add: [], fill: [], rekey: [], conflicts: [], unknownMentors: {}, invalid: [], noMobile: [], rowKeys: {}, skipped: 0, noMentor: 0, mentors: {}, header: values[hr] };
  var seen = {}; // mobile -> { mentorKey, rowNum }
  var only = lower(onlyMentor);

  // Rows with a mentor first, so a duplicate row without one never decides the owner.
  var order = [], later = [];
  for (var n = hr + 1; n < values.length; n++) (get(values[n], C.mentor) || get(values[n], C.mentorEmail) ? order : later).push(n);
  order = order.concat(later);

  for (var k = 0; k < order.length; k++) {
    var i = order[k], row = values[i], rowNum = i + 1;
    var name = get(row, C.name), mentor = get(row, C.mentor), mentorEmail = lower(get(row, C.mentorEmail));
    if (!name && !get(row, C.mobile) && !mentor) continue;
    if (only && lower(mentor) !== only) continue;
    var uid = real(get(row, C.userId)), email = real(get(row, C.email));
    var m = normalizeMobile(row[C.mobile]);
    var missing = !m.value;
    if (missing) {
      var why = m.status === 'missing' ? 'no mobile' : 'invalid mobile "' + m.raw + '"';
      var identity = uid || email || real(name);
      if (!real(name) || !identity) { out.invalid.push('Row ' + rowNum + ' (' + (name || '?') + '): ' + why + ' and no usable name'); continue; }
      m = { value: noMobileKey(identity), raw: m.raw };
      // Already in the portal under a number typed there: not a second person.
      var same = (uid && byUid[lower(uid)]) || (email && byEmail[lower(email)]) || (!uid && !email && byName[lower(name)]) || null;
      if (same && !existingByMobile[m.value]) { out.skipped++; continue; }
      out.noMobile.push('Row ' + rowNum + ' (' + name + '): ' + why);
    }
    out.rowKeys[i] = m.value;
    var assigned = !!(mentor || mentorEmail);
    if (!assigned) out.noMentor++;

    var user = (mentorEmail && userByEmail[mentorEmail]) || userByName[lower(mentor)] || null;
    var psmName = user ? (cellText(user.Name) || mentor) : mentor;
    var psmEmail = user ? lower(user.Email) : mentorEmail;
    if (assigned && !user) out.unknownMentors[mentor || mentorEmail] = (out.unknownMentors[mentor || mentorEmail] || 0) + 1;
    if (assigned) out.mentors[psmName] = (out.mentors[psmName] || 0) + 1;

    var mentorKey = psmEmail || lower(psmName);
    if (seen[m.value]) {
      if (assigned && seen[m.value].mentorKey !== mentorKey) {
        out.conflicts.push('Mobile ' + m.value + ': row ' + seen[m.value].rowNum + ' and row ' + rowNum + ' have different mentors — not imported');
        seen[m.value].conflict = true;
      }
      continue;
    }
    seen[m.value] = { mentorKey: mentorKey, rowNum: rowNum, conflict: false };

    var ex = existingByMobile[m.value];
    if (!ex && !missing) {
      // The number has now been filled in for someone imported without one.
      var ids = [uid, email, real(name)];
      for (var j = 0; j < ids.length && !ex; j++) {
        var old = ids[j] ? noMobileKey(ids[j]) : '';
        if (old && existingByMobile[old]) { ex = existingByMobile[old]; delete existingByMobile[old]; out.rekey.push({ from: old, to: m.value, raw: m.raw }); }
      }
    }
    if (ex) {
      var exKey = lower(ex.PSM_Email) || lower(ex.Assigned_PSM);
      if (!assigned) out.skipped++;
      else if (!exKey) out.fill.push({ row: ex._row, mobile: m.value, values: { Assigned_PSM: psmName, PSM_Email: psmEmail, Pool_Status: 'Active' } });
      else if (exKey !== mentorKey) out.conflicts.push('Mobile ' + m.value + ' (' + name + '): Student_Master says ' + cellText(ex.Assigned_PSM) +
        ', assignment sheet says ' + psmName + ' — left unchanged, edit Student_Master if the move is intended');
      else out.skipped++;
      continue;
    }
    out.add.push({ Candidate_ID: '', Candidate_Name: name, Mobile_Number: m.value, Email: get(row, C.email),
      Assigned_PSM: psmName, PSM_Email: psmEmail, Pool_Status: 'Active', Created_At: now, Mobile_Raw: m.raw, User_ID: uid });
  }
  // Remove mobiles that turned out to be conflicting inside the source itself.
  out.add = out.add.filter(function (a) { return !seen[a.Mobile_Number].conflict; });
  out.fill = out.fill.filter(function (f) { return !seen[f.mobile].conflict; });
  return out;
}


// ---------------------------------------------------------------- from Normalizer.js
/**
 * Normalizer.js — PURE. Turns any company tab (2-D values) into canonical candidate records,
 * using the row's Company_Config mapping first and Header_Aliases second.
 *
 * Canonical record:
 *   { rowNumber, mobile, mobileRaw, name, email, userId, sourceTimestamp,
 *     stages: { "<stage name>": "<status exactly as written>" } }
 */

/** Header_Aliases rows -> { fields: {Field: [normalised alias]}, stages: [{alias, stage}] } */
export function buildAliasIndex(aliasRows) {
  var idx = { fields: {}, stages: [] };
  aliasRows.forEach(function (r) {
    var field = cellText(r.Field), alias = normalizeHeader(r.Alias);
    if (!field || !alias) return;
    if (field === 'Interview_Stage') idx.stages.push({ alias: alias, stage: cellText(r.Canonical_Stage) || cellText(r.Alias) });
    else (idx.fields[field] = idx.fields[field] || []).push(alias);
  });
  return idx;
}

export function findHeaderIndex_(header, name) {
  var n = normalizeHeader(name);
  for (var i = 0; i < header.length; i++) if (normalizeHeader(header[i]) === n) return i;
  return -1;
}

export function findByAliases_(header, aliases) {
  for (var i = 0; i < header.length; i++) if (aliases.indexOf(normalizeHeader(header[i])) !== -1) return i;
  return -1;
}

export function stageForHeader_(h, aliasIdx) {
  var n = normalizeHeader(h);
  for (var i = 0; i < aliasIdx.stages.length; i++) if (aliasIdx.stages[i].alias === n) return aliasIdx.stages[i].stage;
  return '';
}

/** Header row: Company_Config.Header_Row if set, else the first of the top N rows containing a mobile header. */
export function detectHeaderRow_(values, cfg, aliasIdx) {
  var configured = cellText(cfg.Header_Row);
  if (configured) {
    var n = parseInt(configured, 10);
    if (!(n >= 1 && n <= values.length)) throw new Error('Header_Row "' + configured + '" is outside the sheet (' + values.length + ' rows)');
    return n - 1;
  }
  var mobileNames = cellText(cfg.Mobile_Number_Column)
    ? [normalizeHeader(cfg.Mobile_Number_Column)] : (aliasIdx.fields.Mobile_Number || []);
  var limit = Math.min(values.length, CONFIG.HEADER_SEARCH_ROWS);
  for (var r = 0; r < limit; r++) {
    for (var c = 0; c < values[r].length; c++) if (mobileNames.indexOf(normalizeHeader(values[r][c])) !== -1) return r;
  }
  throw new Error('Header row not found: no mobile column (' + mobileNames.slice(0, 5).join(', ') +
    (mobileNames.length > 5 ? ', …' : '') + ') in the first ' + limit + ' rows. Set Mobile_Number_Column or Header_Row.');
}

/**
 * Works out which column holds what. Throws (so the company sync FAILS and its snapshot is untouched)
 * when the mobile column or any configured column is missing.
 * @return {{headerRow, mode:'MULTI'|'OVERALL'|'STAGE_STATUS', name, mobile, email, userId, timestamp,
 *           stageCol, statusCol, stages:[{index, header, stage}], warnings:[]}}
 */
export function resolveMapping(values, cfg, aliasIdx) {
  if (!values || !values.length) throw new Error('Sheet is empty');
  var errors = [], warnings = [];
  var headerRow = detectHeaderRow_(values, cfg, aliasIdx);
  var header = values[headerRow];

  function col(field, configured, required) {
    var name = cellText(configured);
    if (name) {
      var i = findHeaderIndex_(header, name);
      if (i === -1) errors.push(field + ': configured column "' + name + '" not found');
      return i;
    }
    var j = findByAliases_(header, aliasIdx.fields[field] || []);
    if (j === -1 && required) errors.push(field + ': no matching column (set ' + field + '_Column or add an alias)');
    return j;
  }

  var m = {
    headerRow: headerRow, mode: '', stages: [], warnings: warnings, stageCol: -1, statusCol: -1,
    name: col('Candidate_Name', cfg.Candidate_Name_Column, false),
    mobile: col('Mobile_Number', cfg.Mobile_Number_Column, true),
    email: col('Email', cfg.Email_Column, false),
    userId: col('User_ID', cfg.User_ID_Column, false),
    timestamp: col('Source_Timestamp', cfg.Source_Timestamp_Column, false)
  };
  if (m.name === -1 && !cellText(cfg.Candidate_Name_Column)) warnings.push('No candidate name column found (names will be blank)');

  var type = cellText(cfg.Source_Type).toUpperCase();
  if (type === 'OVERALL_STAGE') {
    m.stageCol = col('Stage', cfg.Stage_Column, true);
    // A separate status column is only used when explicitly configured (avoids grabbing an unrelated "Status").
    m.statusCol = cellText(cfg.Status_Column) ? col('Status', cfg.Status_Column, true) : -1;
    m.mode = m.statusCol >= 0 ? 'STAGE_STATUS' : 'OVERALL';
  } else if (type === 'MULTI_STAGE') {
    m.mode = 'MULTI';
    var list = parseStageColumns(cfg.Stage_Columns);
    if (list.length) {
      list.forEach(function (s) {
        var i = findHeaderIndex_(header, s.header);
        if (i === -1) errors.push('Stage column "' + s.header + '" not found');
        else m.stages.push({ index: i, header: cellText(header[i]), stage: s.stage });
      });
    } else {
      header.forEach(function (h, i) {
        var st = stageForHeader_(h, aliasIdx);
        if (st) m.stages.push({ index: i, header: cellText(h), stage: st });
      });
    }
  } else {
    errors.push('Source_Type must be OVERALL_STAGE or MULTI_STAGE (got "' + cellText(cfg.Source_Type) + '")');
  }

  var fs = col('Final_Status', cfg.Final_Status_Column, false);
  if (fs >= 0 && fs !== m.stageCol && fs !== m.statusCol && !m.stages.some(function (s) { return s.index === fs; })) {
    m.stages.push({ index: fs, header: cellText(header[fs]), stage: CONFIG.FINAL_STAGE_KEY });
  }
  if (m.mode === 'MULTI' && !m.stages.length) errors.push('No interview-stage columns found (set Stage_Columns)');

  // Two columns mapped to the same stage name would overwrite each other: make names unique.
  var seen = {};
  m.stages.forEach(function (s) {
    var key = s.stage.toLowerCase();
    if (seen[key]) {
      seen[key]++;
      warnings.push('Columns "' + s.header + '" and another both map to stage "' + s.stage + '"; this one is named "' + s.stage + ' (' + seen[key] + ')"');
      s.stage = s.stage + ' (' + seen[key] + ')';
    } else seen[key] = 1;
  });

  if (errors.length) throw new Error('Column mapping failed: ' + errors.join('; '));
  return m;
}

/**
 * Reads the data rows. Skips blank rows silently; skips rows with missing/invalid mobile with a warning;
 * for a mobile listed twice in one tab, the FIRST row is used (deterministic) with a warning.
 * @return {{records: Object[], warnings: string[]}}
 */
export function normalizeRecords(values, mapping) {
  var records = [], warnings = [], seen = {};
  var get = function (row, i) { return i >= 0 ? cellText(row[i]) : ''; };
  for (var r = mapping.headerRow + 1; r < values.length; r++) {
    var row = values[r], rowNum = r + 1;
    var name = get(row, mapping.name), mobileCell = row[mapping.mobile];
    var stageVals = mapping.stages.map(function (s) { return get(row, s.index); });
    var anything = name || cellText(mobileCell) || get(row, mapping.stageCol) || get(row, mapping.statusCol) ||
      stageVals.some(function (v) { return v; });
    if (!anything) continue;

    var mob = normalizeMobile(mobileCell);
    var who = name ? ' (' + name + ')' : '';
    if (mob.status === 'missing') { warnings.push('Row ' + rowNum + who + ': missing mobile number — skipped'); continue; }
    if (mob.status === 'invalid') { warnings.push('Row ' + rowNum + who + ': invalid mobile "' + mob.raw + '" — skipped'); continue; }
    if (mob.status === 'multiple') warnings.push('Row ' + rowNum + who + ': several numbers in mobile cell, used the first');
    if (seen[mob.value]) { warnings.push('Row ' + rowNum + who + ': mobile ' + mob.value + ' already on row ' + seen[mob.value] + ' — row ' + seen[mob.value] + ' used'); continue; }
    seen[mob.value] = rowNum;

    var stages = {};
    if (mapping.mode === 'MULTI') {
      mapping.stages.forEach(function (s, i) { stages[s.stage] = stageVals[i]; });
    } else {
      var stageText = get(row, mapping.stageCol);
      if (mapping.mode === 'OVERALL') stages[CONFIG.OVERALL_STAGE_KEY] = stageText;
      else if (stageText) stages[stageText] = get(row, mapping.statusCol); // STAGE_STATUS
      mapping.stages.forEach(function (s, i) { stages[s.stage] = stageVals[i]; }); // final status column, if any
    }

    records.push({
      rowNumber: rowNum, mobile: mob.value, mobileRaw: mob.raw, name: name,
      email: get(row, mapping.email), userId: get(row, mapping.userId),
      sourceTimestamp: get(row, mapping.timestamp),
      currentStageHint: mapping.mode === 'STAGE_STATUS' ? get(row, mapping.stageCol) : '',
      stages: stages
    });
  }
  return { records: records, warnings: warnings };
}

/**
 * Works out a new company tab's format by itself, using only Header_Aliases (no manual mapping needed):
 *   - MULTI_STAGE   if at least one interview-round column is recognised (Screening, TR Round 1, MR Round…)
 *   - OVERALL_STAGE if instead there is a single Stage column
 * Throws (with every reason) when neither works — the company then stays OFF for an admin to map by hand.
 * @return {{sourceType: string, mapping: Object}}
 */
export function detectCompanyFormat(values, cfg, aliasIdx) {
  var reasons = [];
  var base = {};
  Object.keys(cfg || {}).forEach(function (k) { base[k] = cfg[k]; });
  try {
    base.Source_Type = 'MULTI_STAGE';
    var multi = resolveMapping(values, base, aliasIdx);
    if (multi.stages.some(function (s) { return s.stage !== CONFIG.FINAL_STAGE_KEY; })) return { sourceType: 'MULTI_STAGE', mapping: multi };
    reasons.push('no interview-round columns');
  } catch (e) { reasons.push(e.message); }
  try {
    base.Source_Type = 'OVERALL_STAGE';
    return { sourceType: 'OVERALL_STAGE', mapping: resolveMapping(values, base, aliasIdx) };
  } catch (e) { reasons.push(e.message); }
  throw new Error('Could not detect the sheet format: ' + reasons.join(' / '));
}

/** Fingerprint of the Company_Config fields that change how a sheet is read. Edited mapping → re-read. */
export function companyConfigHash(cfg) {
  return stableHash(['Spreadsheet_ID', 'Sheet_Name', 'Source_Type', 'Candidate_Name_Column', 'Mobile_Number_Column',
    'Email_Column', 'User_ID_Column', 'Stage_Column', 'Status_Column', 'Stage_Columns', 'Final_Status_Column', 'Header_Row',
    'Source_Timestamp_Column', 'JOB_ID', 'Company_Name', 'Role'].map(function (k) { return cellText(cfg[k]); }).join('\u0001'));
}

/** Fingerprint of the assigned pool (mobile → PSM). A change forces every company to be re-read once. */
export function poolHash(studentIndex) {
  return stableHash(Object.keys(studentIndex.byMobile).sort().map(function (m) {
    var e = studentIndex.byMobile[m];
    return m + '=' + e.psmEmail + (e.conflict ? '!' : '');
  }).join(','));
}


// ---------------------------------------------------------------- from Comparator.js
/**
 * Comparator.js — PURE. Compares the stored snapshot of ONE application with what the sheet shows now.
 *
 * Rules (each stage compared on its own; values compared trimmed and case-insensitive):
 *   Empty    -> Selected  : STAGE_CHANGE
 *   Empty    -> Rejected  : STAGE_CHANGE
 *   Selected -> Rejected  : STAGE_CHANGE
 *   Rejected -> Selected  : STAGE_CHANGE
 *   Selected -> Selected  : nothing
 *   Empty    -> Empty     : nothing
 *   Selected -> Empty     : STATUS_CLEARED (logged; not notified unless added to CONFIG.NOTIFY_EVENT_TYPES)
 * Only stages present in the CURRENT read are compared. A stage that is no longer read (column removed
 * from the mapping) keeps its last value in the snapshot and produces no event.
 */
export function compareStages(prevStages, curStages) {
  var changes = [];
  var prev = prevStages || {};
  Object.keys(curStages).forEach(function (stage) {
    var before = Object.prototype.hasOwnProperty.call(prev, stage) ? cellText(prev[stage]) : '';
    var now = cellText(curStages[stage]);
    if (normalizeStatus(before) === normalizeStatus(now)) return;
    changes.push({
      stage: stage, prev: before, next: now,
      type: normalizeStatus(now) === '' ? CONFIG.EVENT.STATUS_CLEARED : CONFIG.EVENT.STAGE_CHANGE
    });
  });
  return changes;
}

/**
 * The application's "current" stage = the last stage (in the sheet's own column order) that has a value.
 * Stage order is taken from each company's sheet, never assumed to be the same across companies.
 */
export function currentStageOf(mode, stagesInOrder, record) {
  if (mode === 'OVERALL') return { stage: cellText(stagesInOrder[CONFIG.OVERALL_STAGE_KEY]), status: '' };
  if (mode === 'STAGE_STATUS' && record && record.currentStageHint) {
    return { stage: record.currentStageHint, status: cellText(record.stages[record.currentStageHint]) };
  }
  var keys = Object.keys(stagesInOrder), cur = { stage: '', status: '' };
  keys.forEach(function (k) { if (cellText(stagesInOrder[k])) cur = { stage: k, status: cellText(stagesInOrder[k]) }; });
  return cur;
}


// ---------------------------------------------------------------- from Rules.js
/**
 * Rules.js — PURE. Reads the Stage_Rules tab: which category a stage belongs to, what a status means,
 * and which stage/status combinations need preparation. Nothing here is hard-coded per company.
 * Within each Rule_Type the FIRST matching enabled rule wins.
 */
export function buildRuleSet(ruleRows) {
  var set = { STAGE_CATEGORY: [], STATUS_OUTCOME: [], PREPARATION: [], errors: [] };
  ruleRows.forEach(function (r, i) {
    var type = cellText(r.Rule_Type).toUpperCase();
    if (!set[type] || (cellText(r.Enabled) && !toBool(r.Enabled))) return;
    try {
      set[type].push({
        stage: cellText(r.Stage_Pattern) ? new RegExp(cellText(r.Stage_Pattern), 'i') : null,
        status: cellText(r.Status_Pattern) ? new RegExp(cellText(r.Status_Pattern), 'i') : null,
        result: cellText(r.Result), action: cellText(r.Action_Text)
      });
    } catch (e) {
      set.errors.push('Stage_Rules row ' + (r._row || i + 2) + ': invalid pattern (' + e.message + ')');
    }
  });
  return set;
}

export function firstRule_(list, stage, status) {
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if ((!r.stage || r.stage.test(stage)) && (!r.status || r.status.test(status))) return r;
  }
  return null;
}

/** "TR Round 1" -> "Technical", unknown -> "Other". */
export function stageCategory(ruleSet, stage) {
  var r = cellText(stage) ? firstRule_(ruleSet.STAGE_CATEGORY, cellText(stage), '') : null;
  return r ? r.result : (cellText(stage) ? 'Other' : '');
}

/** "Not Selected" -> "Rejected", "Selected" -> "Selected", "" -> "". Unknown -> "Other". */
export function statusOutcome(ruleSet, status) {
  var s = cellText(status);
  if (!s) return '';
  var r = firstRule_(ruleSet.STATUS_OUTCOME, '', s);
  return r ? r.result : 'Other';
}

/**
 * Summarises an application from its snapshot (Current_Stage / Current_Status).
 * For overall-stage sheets (no separate status), the stage text itself carries the status ("TR1 Selected").
 * @return {{category, outcome, overall:'Selected'|'Rejected'|'On Hold'|'In Progress'|'Not Started', prep:{required, action}}}
 */
export function classifyApplication(ruleSet, currentStage, currentStatus) {
  var stage = cellText(currentStage), status = cellText(currentStatus) || stage;
  var category = stageCategory(ruleSet, stage);
  var outcome = statusOutcome(ruleSet, status);
  var overall;
  if (!stage) overall = 'Not Started';
  else if (outcome === 'Rejected') overall = 'Rejected';
  else if (category === 'Final' && outcome === 'Selected') overall = 'Selected';
  else if (outcome === 'On Hold') overall = 'On Hold';
  else overall = 'In Progress';

  var prep = { required: false, action: '' };
  if (stage) {
    var rule = firstRule_(ruleSet.PREPARATION, stage, status);
    if (rule && toBool(rule.result)) prep = { required: true, action: rule.action || 'Prepare for the next round.' };
  }
  return { category: category, outcome: outcome, overall: overall, prep: prep };
}


// ---------------------------------------------------------------- from Engine.js
/**
 * Engine.js — PURE core of the daily check for ONE company tab.
 *   values (company sheet) + previous snapshot + Student_Master index  ->  events, notifications, new snapshot
 * No Google calls here: Monitor.js does the reading/writing. That is what makes this fully testable.
 */

/** Mobile + Company_ID + JOB_ID. If JOB_ID is blank: Mobile + Company_ID + slug(company + role). */
export function buildApplicationId(mobile, cfg) {
  var job = cellText(cfg.JOB_ID);
  var part = job ? job : 'R-' + slug(cellText(cfg.Company_Name) + ' ' + cellText(cfg.Role));
  return [mobile, cellText(cfg.Company_ID), part].join('|');
}

export function sourceSheetLabel_(cfg) {
  return cellText(cfg.Sheet_Name) + ' @ ' + cellText(cfg.Spreadsheet_ID);
}

/**
 * Event_ID is DETERMINISTIC: same application + same change + same previous snapshot time => same ID.
 * If a run dies after writing the log but before saving the snapshot, the next run recomputes the same
 * IDs and Monitor skips the ones already written. That is what makes re-runs duplicate-free.
 */
export function buildEventId(appId, type, stage, prev, next, prevChangedAt) {
  return 'EVT-' + stableHash([appId, type, stage, normalizeStatus(prev), normalizeStatus(next), cellText(prevChangedAt)].join('|'));
}

export function notificationMessage_(ev) {
  var who = ev.Candidate_Name || ev.Mobile_Number;
  var where = ev.Company_Name + (ev.Role ? ' – ' + ev.Role : '');
  if (ev.Event_Type === CONFIG.EVENT.NEW_APPLICATION) return who + ' was shortlisted for ' + where + '.';
  return who + ' · ' + where + ' · ' + ev.Stage_Name + ': ' + (ev.Previous_Status || 'Empty') + ' → ' + (ev.New_Status || 'Empty');
}

/**
 * @param {Object} input
 *   company       Company_Config row object
 *   values        2-D values of the company tab
 *   snapshotRows  Status_Snapshot rows of THIS company (objects)
 *   studentIndex  from buildStudentIndex
 *   aliasIndex    from buildAliasIndex
 *   now           timestamp text
 *   emailEnabled  boolean
 * @return {{mapping, recordsRead, warnings, events, notifications, snapshot, unmapped}}
 * @throws when the sheet cannot be mapped or fails the sanity guard (=> nothing is written for this company)
 */
export function processCompany(input) {
  var cfg = input.company, now = input.now, E = CONFIG.EVENT;
  var mapping = resolveMapping(input.values, cfg, input.aliasIndex);
  var norm = normalizeRecords(input.values, mapping);
  var warnings = mapping.warnings.concat(norm.warnings);

  // Pool-only mode (default): candidates whose mobile is not in Student_Master are ignored completely —
  // no snapshot, no event, no notification, no Unmapped row. Only the assigned pool is tracked.
  var poolOnly = input.trackOnlyPool !== undefined ? !!input.trackOnlyPool : CONFIG.TRACK_ONLY_POOL;
  var inPool = function (mobile) { return resolveOwner(input.studentIndex, mobile).status !== CONFIG.OWNERSHIP.UNMAPPED; };
  var ignored = 0;
  var records = norm.records.filter(function (rec) {
    if (!poolOnly || inPool(rec.mobile)) return true;
    ignored++;
    return false;
  });
  var snapshotRows = input.snapshotRows.filter(function (r) {
    return !poolOnly || inPool(normalizeMobile(r.Mobile_Number).value); // left the pool → stop tracking, silently
  });

  var prevByApp = {};
  snapshotRows.forEach(function (r) { prevByApp[cellText(r.Application_ID)] = r; });

  // Sanity guard: a tab that suddenly lost most of its candidates is far more likely an accident
  // (filter left on, data replaced, wrong tab) than real. Refuse to update; the admin is told via Sync_Log.
  var prevPresent = snapshotRows.filter(function (r) { return toBool(r.Source_Present); }).length;
  if (prevPresent >= CONFIG.SANITY.MIN_SNAPSHOT_ROWS && records.length < prevPresent * CONFIG.SANITY.MIN_RATIO) {
    throw new Error('Sanity guard: sheet has ' + records.length + ' tracked candidates but ' + prevPresent +
      ' were present last time. Snapshot NOT updated. Check the sheet, then run this company again.');
  }

  var events = [], snapshot = [], unmapped = [], seen = {};
  var base = {
    Company_ID: cellText(cfg.Company_ID), Company_Name: cellText(cfg.Company_Name), Role: cellText(cfg.Role),
    JOB_ID: cellText(cfg.JOB_ID), Source_Sheet: sourceSheetLabel_(cfg)
  };

  function makeEvent(appId, rec, owner, type, stage, prev, next, prevChangedAt) {
    return {
      Event_ID: buildEventId(appId, type, stage, prev, next, prevChangedAt),
      Application_ID: appId, Candidate_ID: owner.candidateId, Candidate_Name: rec.name || owner.name,
      Mobile_Number: rec.mobile, Assigned_PSM: ownerLabel(owner), Company_Name: base.Company_Name, Role: base.Role,
      JOB_ID: base.JOB_ID, Stage_Name: stage, Previous_Status: prev, New_Status: next, Event_Type: type,
      Detected_At: now, Source_Sheet: base.Source_Sheet, Company_ID: base.Company_ID, PSM_Email: owner.psmEmail,
      Handling_PSM: cellText(cfg.Handling_PSM), Ownership_Status: owner.status, Source_Timestamp: rec.sourceTimestamp || ''
    };
  }

  // Same company tab + same mobile = same application, even if JOB_ID was filled in or corrected later.
  // Without this, editing JOB_ID would make every candidate look "new" and re-send all notifications.
  var prevByMobile = {};
  snapshotRows.forEach(function (r) {
    var m = normalizeMobile(r.Mobile_Number).value;
    if (m && !prevByMobile[m]) prevByMobile[m] = r;
  });

  records.forEach(function (rec) {
    var appId = buildApplicationId(rec.mobile, cfg);
    var prev = prevByApp[appId];
    if (!prev && prevByMobile[rec.mobile]) { prev = prevByMobile[rec.mobile]; appId = cellText(prev.Application_ID); }
    seen[appId] = true;
    var owner = resolveOwner(input.studentIndex, rec.mobile);
    var prevStages = prev ? safeJsonParse(prev.Stage_Status_JSON, {}) : {};
    var prevChangedAt = prev ? timestampText(prev.Last_Changed_At) : '';
    // Last NON-EMPTY value ever seen per stage (survives an ISE erasing a cell). Seeded from the stage map for
    // snapshots written before this column existed.
    var lastValues = prev ? safeJsonParse(prev.Last_Values_JSON, {}) : {};
    Object.keys(prevStages).forEach(function (k) { if (cellText(prevStages[k]) && !lastValues[k]) lastValues[k] = prevStages[k]; });
    var appEvents = [];

    if (!prev) appEvents.push(makeEvent(appId, rec, owner, E.NEW_APPLICATION, '', '', '', ''));
    else if (!toBool(prev.Source_Present)) appEvents.push(makeEvent(appId, rec, owner, E.REAPPEARED_IN_SHEET, '', '', '', prevChangedAt));
    compareStages(prevStages, rec.stages).forEach(function (ch) {
      var type = ch.type;
      // Selected → (erased) → Selected again: the PSM was already told about "Selected" — log it, don't re-notify.
      if (type === E.STAGE_CHANGE && !normalizeStatus(ch.prev) && lastValues[ch.stage] &&
          normalizeStatus(lastValues[ch.stage]) === normalizeStatus(ch.next)) type = E.STATUS_RESTORED;
      appEvents.push(makeEvent(appId, rec, owner, type, ch.stage, ch.prev, ch.next, prevChangedAt));
    });
    events = events.concat(appEvents);

    var merged = {}, newLast = {};
    Object.keys(prevStages).forEach(function (k) { merged[k] = prevStages[k]; });
    Object.keys(rec.stages).forEach(function (k) { merged[k] = rec.stages[k]; });
    Object.keys(lastValues).forEach(function (k) { newLast[k] = lastValues[k]; });
    Object.keys(rec.stages).forEach(function (k) { if (cellText(rec.stages[k])) newLast[k] = rec.stages[k]; });
    var cur = currentStageOf(mapping.mode, rec.stages, rec);

    snapshot.push({
      Application_ID: appId, Candidate_ID: owner.candidateId, Mobile_Number: rec.mobile,
      Candidate_Name: rec.name || owner.name, Company_ID: base.Company_ID, Company_Name: base.Company_Name,
      Role: base.Role, JOB_ID: base.JOB_ID, Current_Stage: cur.stage, Current_Status: cur.status,
      Stage_Status_JSON: JSON.stringify(merged), Last_Values_JSON: JSON.stringify(newLast), Last_Checked_At: now,
      Last_Changed_At: appEvents.length ? now : prevChangedAt,
      Source_Sheet: base.Source_Sheet, Source_Present: 'TRUE', Source_Timestamp: rec.sourceTimestamp || '',
      Source_Row: rec.rowNumber
    });

    if (owner.status !== CONFIG.OWNERSHIP.MAPPED) {
      unmapped.push({
        Application_ID: appId, Mobile_Number: rec.mobile, Mobile_Raw: rec.mobileRaw, Candidate_Name: rec.name,
        Email: rec.email, Company_ID: base.Company_ID, Company_Name: base.Company_Name, Role: base.Role,
        JOB_ID: base.JOB_ID, Reason: owner.reason, Last_Seen_At: now
      });
    }
  });

  // Applications that vanished from the sheet: log once, keep the snapshot (marked not present), delete nothing.
  snapshotRows.forEach(function (prev) {
    var appId = cellText(prev.Application_ID);
    if (seen[appId] || !toBool(prev.Source_Present)) return;
    var mobile = cellText(prev.Mobile_Number);
    var owner = resolveOwner(input.studentIndex, mobile);
    var rec = { name: cellText(prev.Candidate_Name), mobile: mobile, sourceTimestamp: '' };
    events.push(makeEvent(appId, rec, owner, E.REMOVED_FROM_SHEET, '', '', '', timestampText(prev.Last_Changed_At)));
    var copy = {};
    Object.keys(prev).forEach(function (k) { if (k !== '_row') copy[k] = prev[k]; });
    copy.Source_Present = 'FALSE';
    copy.Last_Checked_At = now;
    copy.Last_Changed_At = now;
    snapshot.push(copy);
  });

  return {
    mapping: mapping, recordsRead: records.length, recordsIgnored: ignored, warnings: warnings, events: events,
    notifications: buildNotifications(events, now, input.emailEnabled), snapshot: snapshot, unmapped: unmapped
  };
}

/**
 * One notification per notifiable event, ONLY for the candidate's owning PSM (never the handling PSM,
 * never for unmapped candidates). When a candidate first appears with stage values, the stage
 * notifications already say everything, so the separate "shortlisted" notification is skipped.
 */
export function buildNotifications(events, now, emailEnabled) {
  var hasStageChange = {};
  events.forEach(function (e) { if (e.Event_Type === CONFIG.EVENT.STAGE_CHANGE) hasStageChange[e.Application_ID] = true; });
  return events.filter(function (e) {
    if (e.Ownership_Status !== CONFIG.OWNERSHIP.MAPPED) return false;
    if (CONFIG.NOTIFY_EVENT_TYPES.indexOf(e.Event_Type) === -1) return false;
    if (e.Event_Type === CONFIG.EVENT.NEW_APPLICATION && hasStageChange[e.Application_ID]) return false;
    return true;
  }).map(function (e) {
    return {
      Notification_ID: 'NTF-' + e.Event_ID.replace(/^EVT-/, ''), Event_ID: e.Event_ID, Candidate_ID: e.Candidate_ID,
      Assigned_PSM: e.Assigned_PSM, PSM_Email: e.PSM_Email, Company_Name: e.Company_Name,
      Candidate_Name: e.Candidate_Name, Message: notificationMessage_(e), Notification_Type: e.Event_Type,
      Created_At: now, Read_Status: 'Unread',
      Delivery_Status: emailEnabled && e.PSM_Email ? CONFIG.DELIVERY.EMAIL_PENDING : CONFIG.DELIVERY.IN_APP,
      Role: e.Role, Stage_Name: e.Stage_Name, Previous_Status: e.Previous_Status, New_Status: e.New_Status,
      Mobile_Number: e.Mobile_Number, Read_At: ''
    };
  });
}


// ---------------------------------------------------------------- from DashboardData.js
/**
 * DashboardData.js — PURE. Builds exactly what one caller may see. All filtering happens HERE, on the
 * server; the browser only ever receives the caller's own data (admins: everything, or one PSM via "view as").
 * Ownership is always taken from the CURRENT Student_Master (by mobile), so re-assigning a candidate or
 * mapping an unmapped one is reflected immediately, history included.
 * Internal fields (spreadsheet IDs, source sheet names) are never sent to the browser.
 */

/** null = everyone (admin without view-as), otherwise the PSM email whose data is shown. */
export function dashboardScope_(caller, viewAs) {
  if (isAdmin_(caller)) return viewAs ? lower(viewAs) : null;
  return caller.email;
}

export function studentByMobile_(students) {
  var map = {};
  students.forEach(function (s) {
    var m = mobileKey_(s.Mobile_Number);
    if (m && !map[m]) map[m] = s;
  });
  return map;
}

/** Next empty stage after the current one, in the company's own column order (multi-stage sheets only). */
export function nextStageOf_(stagesObj, currentStage) {
  var keys = Object.keys(stagesObj), i = keys.indexOf(currentStage);
  if (i === -1) return '';
  for (var k = i + 1; k < keys.length; k++) if (!cellText(stagesObj[keys[k]])) return keys[k];
  return '';
}

export function appView_(snap, student, ruleSet) {
  var stages = safeJsonParse(snap.Stage_Status_JSON, {});
  var c = classifyApplication(ruleSet, snap.Current_Stage, snap.Current_Status);
  return {
    appId: cellText(snap.Application_ID), mobile: cellText(snap.Mobile_Number),
    candidateId: student ? cellText(student.Candidate_ID) : '',
    name: (student && cellText(student.Candidate_Name)) || cellText(snap.Candidate_Name),
    owner: student ? (cellText(student.Assigned_PSM) || CONFIG.UNMAPPED_LABEL) : CONFIG.UNMAPPED_LABEL,
    company: cellText(snap.Company_Name), companyId: cellText(snap.Company_ID), role: cellText(snap.Role),
    jobId: cellText(snap.JOB_ID), stage: cellText(snap.Current_Stage),
    status: cellText(snap.Current_Status) || c.outcome,
    category: c.category, outcome: c.outcome, overall: c.overall,
    prep: c.prep, nextStage: nextStageOf_(stages, cellText(snap.Current_Stage)),
    lastUpdated: timestampText(snap.Last_Changed_At), lastChecked: timestampText(snap.Last_Checked_At),
    present: toBool(snap.Source_Present)
  };
}

/**
 * @param t tables: { students, snapshot, notifications, unmapped, sync, companies, users, rules } (row objects)
 * @param caller { email, name, role }
 * @param opts { viewAs }
 */
export function buildDashboardData(t, caller, opts) {
  opts = opts || {};
  var scope = dashboardScope_(caller, opts.viewAs);
  var ruleSet = buildRuleSet(t.rules);
  var byMobile = studentByMobile_(t.students);
  var inScope = function (student) { return scope === null || (student && lower(student.PSM_Email) === scope); };

  var myStudents = t.students.filter(function (s) {
    return (cellText(s.Candidate_Name) || cellText(s.Mobile_Number)) && inScope(s);
  });
  var apps = t.snapshot.filter(function (s) {
    return inScope(byMobile[normalizeMobile(s.Mobile_Number).value]);
  }).map(function (s) { return appView_(s, byMobile[normalizeMobile(s.Mobile_Number).value], ruleSet); });

  // ---- Overview (distinct candidates)
  var distinct = function (pred) {
    var set = {};
    apps.forEach(function (a) { if (pred(a)) set[a.mobile] = true; });
    return Object.keys(set).length;
  };
  var active = function (a) { return a.present && (a.overall === 'In Progress' || a.overall === 'On Hold'); };
  var overview = {
    totalAssigned: myStudents.length,
    shortlisted: distinct(function () { return true; }),
    inScreening: distinct(function (a) { return active(a) && (a.category === 'Screening' || a.category === 'Assessment'); }),
    inTechnical: distinct(function (a) { return active(a) && (a.category === 'Technical' || a.category === 'Managerial'); }),
    inHrFinal: distinct(function (a) { return active(a) && (a.category === 'HR' || a.category === 'Final'); }),
    selected: distinct(function (a) { return a.overall === 'Selected'; }),
    rejected: distinct(function (a) { return a.overall === 'Rejected'; }),
    preparation: distinct(function (a) { return a.present && a.prep.required; })
  };

  // ---- My candidates: one row per application, plus assigned candidates with no application yet
  var withApps = {};
  apps.forEach(function (a) { withApps[a.mobile] = true; });
  var candidates = apps.slice();
  myStudents.forEach(function (s) {
    var m = normalizeMobile(s.Mobile_Number).value;
    if (m && withApps[m]) return;
    candidates.push({ appId: '', mobile: m || cellText(s.Mobile_Number), candidateId: cellText(s.Candidate_ID),
      name: cellText(s.Candidate_Name), owner: cellText(s.Assigned_PSM), company: '', companyId: '', role: '', jobId: '',
      stage: '', status: '', category: '', outcome: '', overall: 'Not Shortlisted', prep: { required: false, action: '' },
      nextStage: '', lastUpdated: '', lastChecked: '', present: true });
  });
  candidates.sort(function (a, b) { return (b.lastUpdated || '').localeCompare(a.lastUpdated || '') || a.name.localeCompare(b.name); });

  // ---- Company-wise tracking
  var handling = {};
  t.companies.forEach(function (c) { handling[cellText(c.Company_ID)] = cellText(c.Handling_PSM); });
  var groups = {};
  apps.forEach(function (a) {
    var key = a.companyId + '|' + a.jobId;
    var g = groups[key] || (groups[key] = { company: a.company, role: a.role, jobId: a.jobId, handlingPsm: handling[a.companyId] || '',
      candidates: 0, inProgress: 0, selected: 0, rejected: 0, onHold: 0, lastUpdated: '' });
    g.candidates++;
    if (a.overall === 'Selected') g.selected++;
    else if (a.overall === 'Rejected') g.rejected++;
    else if (a.overall === 'On Hold') g.onHold++;
    else g.inProgress++;
    if (a.lastUpdated > g.lastUpdated) g.lastUpdated = a.lastUpdated;
  });
  var companies = Object.keys(groups).map(function (k) { return groups[k]; })
    .sort(function (a, b) { return b.lastUpdated.localeCompare(a.lastUpdated); });

  var preparation = apps.filter(function (a) { return a.present && a.prep.required; })
    .sort(function (a, b) { return b.lastUpdated.localeCompare(a.lastUpdated); });

  // ---- Notifications (owner = the PSM_Email stored on the notification)
  var notes = t.notifications.filter(function (n) { return scope === null || lower(n.PSM_Email) === scope; });
  var unread = notes.filter(function (n) { return cellText(n.Read_Status) !== 'Read'; }).length;
  notes = notes.slice().sort(function (a, b) {
    return timestampText(b.Created_At).localeCompare(timestampText(a.Created_At)) || (b._row || 0) - (a._row || 0);
  }).slice(0, CONFIG.DASHBOARD_NOTIFICATION_LIMIT).map(function (n) {
    return { id: cellText(n.Notification_ID), type: cellText(n.Notification_Type), candidate: cellText(n.Candidate_Name),
      mobile: cellText(n.Mobile_Number), company: cellText(n.Company_Name), role: cellText(n.Role), stage: cellText(n.Stage_Name),
      prev: cellText(n.Previous_Status), next: cellText(n.New_Status), message: cellText(n.Message),
      createdAt: timestampText(n.Created_At), read: cellText(n.Read_Status) === 'Read', psm: cellText(n.Assigned_PSM),
      action: n.Notification_Type === CONFIG.EVENT.STAGE_CHANGE
        ? classifyApplication(ruleSet, n.Stage_Name, n.New_Status).prep.action : '' };
  });

  var data = {
    caller: { name: caller.name, email: caller.email, role: caller.role },
    scope: scope, generatedAt: formatTimestamp(),
    overview: overview, notifications: notes, unreadCount: unread,
    candidates: candidates, companies: companies, preparation: preparation
  };

  if (isAdmin_(caller)) {
    data.admin = {
      psms: t.users.filter(function (u) { return cellText(u.Email) && (!cellText(u.Active) || toBool(u.Active)); })
        .map(function (u) { return { email: lower(u.Email), name: cellText(u.Name), role: cellText(u.Role).toUpperCase() }; }),
      unmapped: t.unmapped.filter(function (u) { return cellText(u.Resolution_Status) === 'Open'; }).map(function (u) {
        return { appId: cellText(u.Application_ID), mobile: cellText(u.Mobile_Number), name: cellText(u.Candidate_Name),
          company: cellText(u.Company_Name), role: cellText(u.Role), reason: cellText(u.Reason),
          firstSeen: timestampText(u.First_Seen_At), lastSeen: timestampText(u.Last_Seen_At) };
      }),
      syncHealth: syncHealth_(t.companies, t.sync),
      dataIssues: buildStudentIndex(t.students).issues.map(function (i) { return i.message; })
        .concat(unknownPsmEmails_(t.students, t.users)).concat(ruleSet.errors)
    };
  }
  return data;
}

/** PSM_Email values in Student_Master that are not an active user: those candidates are invisible to any PSM. */
export function unknownPsmEmails_(students, users) {
  var known = {}, counts = {};
  users.forEach(function (u) { if (!cellText(u.Active) || toBool(u.Active)) known[lower(u.Email)] = true; });
  students.forEach(function (s) {
    var e = lower(s.PSM_Email);
    if (e && !known[e]) counts[e] = (counts[e] || 0) + 1;
  });
  return Object.keys(counts).map(function (e) {
    return 'PSM_Email ' + e + ' (' + counts[e] + ' candidate(s)) is not an active user in Users — nobody can see these candidates';
  });
}

export function syncHealth_(companies, syncRows) {
  var last = {};
  syncRows.forEach(function (s) { last[cellText(s.Company_ID)] = s; }); // rows are in time order; keep latest
  return companies.filter(function (c) { return cellText(c.Company_ID); }).map(function (c) {
    var s = last[cellText(c.Company_ID)] || {};
    return { companyId: cellText(c.Company_ID), company: cellText(c.Company_Name), role: cellText(c.Role),
      enabled: toBool(c.Monitoring_Enabled), lastChecked: timestampText(c.Last_Checked_At),
      lastStatus: cellText(s.Sync_Status), lastRun: timestampText(s.Started_At), records: cellText(s.Records_Read), ignored: cellText(s.Records_Ignored),
      changes: cellText(s.Changes_Detected), errors: cellText(s.Errors), warnings: cellText(s.Warnings) };
  });
}

/**
 * Full history of ONE candidate across all companies. Refuses if the caller does not own the candidate
 * (admins may open anyone, including unmapped candidates).
 */
export function buildCandidateHistory(t, caller, mobileInput) {
  var mobile = mobileKey_(mobileInput);
  if (!mobile) throw new Error('Invalid mobile number');
  var student = studentByMobile_(t.students)[mobile];
  if (!isAdmin_(caller) && !(student && lower(student.PSM_Email) === caller.email)) {
    throw new Error('Access denied: this candidate is not in your pool.');
  }
  var ruleSet = buildRuleSet(t.rules);
  var snaps = t.snapshot.filter(function (s) { return normalizeMobile(s.Mobile_Number).value === mobile; });
  var events = t.activity.filter(function (e) { return normalizeMobile(e.Mobile_Number).value === mobile; });

  var applications = snaps.map(function (s) {
    var v = appView_(s, student, ruleSet);
    var stages = safeJsonParse(s.Stage_Status_JSON, {});
    var lastValues = safeJsonParse(s.Last_Values_JSON, {});
    v.stages = Object.keys(stages).map(function (k) {
      var st = cellText(stages[k]), was = cellText(lastValues[k]);
      if (!st && was) return { name: k, status: 'Cleared in sheet (was ' + was + ')', outcome: 'Other' };
      return { name: k, status: st || 'Pending', outcome: st ? statusOutcome(ruleSet, st) : 'Pending' };
    });
    v.events = events.filter(function (e) { return cellText(e.Application_ID) === v.appId; })
      .map(function (e) {
        return { type: cellText(e.Event_Type), stage: cellText(e.Stage_Name), prev: cellText(e.Previous_Status),
          next: cellText(e.New_Status), at: timestampText(e.Detected_At), handlingPsm: cellText(e.Handling_PSM),
          sourceTimestamp: cellText(e.Source_Timestamp) };
      })
      .sort(function (a, b) { return a.at.localeCompare(b.at); });
    // One-Stage-column sheets overwrite the cell at every step ("Screening Selected" → "TR1 Selected"), so the
    // full progression is rebuilt from the append-only Activity_Log: every value it ever had, in order.
    v.progression = [];
    if (Object.prototype.hasOwnProperty.call(stages, CONFIG.OVERALL_STAGE_KEY)) {
      v.events.forEach(function (e) {
        if (e.stage === CONFIG.OVERALL_STAGE_KEY && e.next &&
            (e.type === CONFIG.EVENT.STAGE_CHANGE || e.type === CONFIG.EVENT.STATUS_RESTORED)) {
          v.progression.push({ value: e.next, at: e.at, outcome: statusOutcome(ruleSet, e.next) });
        }
      });
    }
    return v;
  }).sort(function (a, b) { return b.lastUpdated.localeCompare(a.lastUpdated); });

  var first = snaps[0] || {};
  return {
    candidate: {
      mobile: mobile, name: student ? cellText(student.Candidate_Name) : cellText(first.Candidate_Name),
      candidateId: student ? cellText(student.Candidate_ID) : '',
      owner: student ? cellText(student.Assigned_PSM) : CONFIG.UNMAPPED_LABEL,
      email: student ? cellText(student.Email) : '', poolStatus: student ? cellText(student.Pool_Status) : ''
    },
    applications: applications
  };
}


// ---------------------------------------------------------------- from Access.js / Admin.js (pure parts)

/**
 * Access.js — who is calling, checked on the SERVER for every dashboard request.
 * Identity comes from the signed-in Google account (Session.getActiveUser), looked up in the Users tab.
 * Requires the web app to be deployed "Execute as: Me" + "Anyone within <your Workspace domain>".
 */

/** PURE: Users rows + email -> { email, name, role } or null. Blank Active counts as active. */
export function findUser(usersRows, email) {
  var e = lower(email);
  if (!e) return null;
  for (var i = 0; i < usersRows.length; i++) {
    var u = usersRows[i];
    if (lower(u.Email) !== e) continue;
    if (cellText(u.Active) && !toBool(u.Active)) return null;
    var role = cellText(u.Role).toUpperCase() === CONFIG.ROLES.ADMIN ? CONFIG.ROLES.ADMIN : CONFIG.ROLES.PSM;
    return { email: e, name: cellText(u.Name) || e, role: role };
  }
  return null;
}

export function isAdmin_(caller) {
  return caller && caller.role === CONFIG.ROLES.ADMIN;
}

/**
 * Admin.js — setup, imports, triggers, unmapped-candidate mapping and sample data.
 * Menu functions have no trailing underscore so they can be called from the menu / script editor.
 */

export function onOpen() {
  SpreadsheetApp.getUi().createMenu('PSM Tracker')
    .addItem('1. Set up / repair database', 'setupDatabase')
    .addItem('Validate Student_Master', 'menuValidateStudentMaster')
    .addSeparator()
    .addItem('Run monitoring now (all enabled)', 'menuRunMonitoringNow')
    .addItem('Run monitoring for one company…', 'menuRunMonitoringForCompany')
    .addItem('Preview a company\'s column mapping…', 'menuPreviewCompanyMapping')
    .addSeparator()
    .addItem('Import companies from Main Spreadsheet', 'menuImportCompanies')
    .addItem('Import candidate → mentor assignments', 'menuImportAssignments')
    .addItem('Import students from existing Student Master', 'menuImportLegacyStudents')
    .addSeparator()
    .addItem('Install triggers (quick check + daily)', 'installTriggers')
    .addItem('Run quick check now', 'menuRunQuickSync')
    .addItem('Remove all triggers', 'removeTriggers')
    .addItem('Send email digests now', 'sendNotificationDigestsNow')
    .addSeparator()
    .addItem('Sample data: load (testing only)', 'loadSampleData')
    .addItem('Sample data: apply "Day 4" changes', 'sampleApplyDay4')
    .addToUi();
}

export function ui_() {
  try { return SpreadsheetApp.getUi(); } catch (e) { return null; }
}

export function say_(title, text) {
  var ui = ui_();
  if (ui) ui.alert(title, String(text), ui.ButtonSet.OK);
  console.log(title + '\n' + text);
}

export function ask_(title, prompt) {
  var ui = ui_();
  if (!ui) throw new Error('No UI: call the function directly with an argument instead.');
  var r = ui.prompt(title, prompt, ui.ButtonSet.OK_CANCEL);
  return r.getSelectedButton() === ui.Button.OK ? r.getResponseText().trim() : '';
}

/**
 * Run once from the central DB spreadsheet (Extensions → Apps Script). Safe to re-run: it only adds
 * missing tabs/columns and seeds empty alias/rule tabs. Registers the person running it as ADMIN
 * if the Users tab is empty.
 */
export function setupDatabase() {
  var props = PropertiesService.getScriptProperties();
  var ss = SpreadsheetApp.getActiveSpreadsheet() ||
    (props.getProperty(CONFIG.PROPS.DB_SPREADSHEET_ID) && SpreadsheetApp.openById(props.getProperty(CONFIG.PROPS.DB_SPREADSHEET_ID)));
  if (!ss) throw new Error('Open the central DB spreadsheet and run setupDatabase from its Apps Script project.');
  props.setProperty(CONFIG.PROPS.DB_SPREADSHEET_ID, ss.getId());
  ss.setSpreadsheetTimeZone(CONFIG.TIMEZONE);
  var report = setupSchema_(ss);

  var users = readTable_(ss, CONFIG.SHEETS.USERS);
  if (!users.rows.length) {
    var me = Session.getEffectiveUser().getEmail();
    if (me) {
      appendRows_(users, [{ Email: me, Name: 'Admin', Role: CONFIG.ROLES.ADMIN, Active: 'TRUE' }]);
      report.push('Added ' + me + ' as ADMIN in Users');
    }
  }
  applyValidations_(ss);
  say_('Database ready', report.length ? report.join('\n') : 'Everything already in place.');
  return report;
}

export function applyValidations_(ss) {
  var sheet = ss.getSheetByName(CONFIG.SHEETS.COMPANIES);
  var header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var rows = sheet.getMaxRows() - 1;
  var setList = function (col, list) {
    var c = header.indexOf(col);
    if (c === -1) return;
    sheet.getRange(2, c + 1, rows, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(list, true).setAllowInvalid(false).build());
  };
  setList('Monitoring_Enabled', ['TRUE', 'FALSE']);
  setList('Source_Type', CONFIG.SOURCE_TYPES);
  var users = ss.getSheetByName(CONFIG.SHEETS.USERS);
  var uh = users.getRange(1, 1, 1, users.getLastColumn()).getValues()[0];
  var rc = uh.indexOf('Role');
  if (rc !== -1) {
    users.getRange(2, rc + 1, users.getMaxRows() - 1, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList([CONFIG.ROLES.PSM, CONFIG.ROLES.ADMIN], true).build());
  }
}

// ---------------------------------------------------------------- menu wrappers

export function menuRunQuickSync() {
  var r = runQuickSync();
  var lines = [];
  if (r.imported && r.imported.length) lines.push('Imported: ' + r.imported.join(' '));
  var NL = String.fromCharCode(10);
  if (r.onboarded && r.onboarded.length) lines.push('Auto-setup: ' + r.onboarded.join(NL));
  if (r.setupErrors) lines.push('Setup problems: ' + r.setupErrors.join(NL));
  lines.push(summarizeRun_(r), (r.unchanged || 0) + ' compan(ies) unchanged, not read.');
  say_('Quick check ' + r.status, lines.join(NL));
}

export function menuRunMonitoringNow() {
  var r = runMonitoringNow();
  say_('Monitoring ' + r.status, summarizeRun_(r));
}

export function menuRunMonitoringForCompany() {
  var id = ask_('Run one company', 'Company_ID (e.g. CMP-0001):');
  if (!id) return;
  var r = runMonitoringForCompany(id);
  say_('Monitoring ' + r.status, summarizeRun_(r));
}

export function menuPreviewCompanyMapping() {
  var id = ask_('Preview mapping (writes nothing)', 'Company_ID (e.g. CMP-0001):');
  if (!id) return;
  say_('Mapping preview', previewCompanyMapping(id));
}

export function menuValidateStudentMaster() {
  var issues = buildStudentIndex(readTable_(getDb_(), CONFIG.SHEETS.STUDENTS).rows).issues;
  say_('Student_Master check', issues.length ? issues.length + ' issue(s):\n' + issues.slice(0, 30).map(function (i) { return '• ' + i.message; }).join('\n') : 'No issues found.');
}

export function menuImportCompanies() { say_('Import companies', importCompaniesFromMainSheet().join('\n')); }
export function menuImportLegacyStudents() { say_('Import students', importLegacyStudents().join('\n')); }
export function menuImportAssignments() { say_('Import assignments', importAssignedCandidates().join('\n')); }

/**
 * Reads the assigned-candidates sheet (read only) and adds/completes Student_Master rows, the mentor
 * becoming the owning PSM. Script Properties: ASSIGNMENT_SHEET_ID, ASSIGNMENT_SHEET_TAB (optional),
 * ASSIGNMENT_ONLY_MENTOR (optional, e.g. "Rakesh" for a demo). Safe to re-run: existing rows are skipped.
 */
export function importAssignedCandidates() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(CONFIG.PROPS.ASSIGNMENT_SHEET_ID);
  if (!id) throw new Error('Set Script Property ASSIGNMENT_SHEET_ID (the assigned-candidates spreadsheet ID) first.');
  var ss = SpreadsheetApp.openById(id);
  var tab = props.getProperty(CONFIG.PROPS.ASSIGNMENT_SHEET_TAB);
  var sheet = tab ? ss.getSheetByName(tab) : ss.getSheets()[0];
  if (!sheet) throw new Error('Tab "' + tab + '" not found in the assignment sheet');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('A sync is running. Please try again in a few minutes.');
  try {
    var db = getDb_();
    var students = readTable_(db, CONFIG.SHEETS.STUDENTS);
    var users = readTable_(db, CONFIG.SHEETS.USERS).rows;
    var plan = planAssignmentImport(sheet.getDataRange().getValues(), students.rows, users, formatTimestamp(),
      props.getProperty(CONFIG.PROPS.ASSIGNMENT_ONLY_MENTOR));
    plan.fill.forEach(function (f) { updateCells_(students, students.rows[f.row - 2], f.values); });
    appendRows_(students, plan.add);
    fillStudentIds_(students, formatTimestamp());
    return assignmentReport_(plan);
  } finally {
    lock.releaseLock();
  }
}

export function assignmentReport_(plan) {
  var lines = ['Added ' + plan.add.length + ' candidate(s); completed ' + plan.fill.length + ' existing row(s); ' +
    plan.skipped + ' already up to date; ' + plan.noMentor + ' row(s) have no mentor yet.'];
  var mentors = Object.keys(plan.mentors);
  if (mentors.length) lines.push('Per mentor: ' + mentors.map(function (m) { return m + ' ' + plan.mentors[m]; }).join(', '));
  var unknown = Object.keys(plan.unknownMentors);
  if (unknown.length) lines.push('', 'Mentors not in Users (add them with their email, or they cannot see their candidates): ' + unknown.join(', '));
  if (plan.conflicts.length) lines.push('', 'Conflicts (not imported):', '• ' + plan.conflicts.slice(0, 20).join('\n• '));
  if (plan.invalid.length) lines.push('', 'Rows skipped:', '• ' + plan.invalid.slice(0, 20).join('\n• ') +
    (plan.invalid.length > 20 ? '\n… and ' + (plan.invalid.length - 20) + ' more' : ''));
  return lines;
}

export function summarizeRun_(r) {
  if (!r.companies || !r.companies.length) return r.status === 'SKIPPED_LOCKED' ? 'Another sync is running — try again in a few minutes.' : 'No companies processed.';
  return r.companies.map(function (c) {
    return c.companyId + ' ' + c.companyName + ': ' + c.status + ' — ' + c.records + ' pool candidate(s), ' +
      (c.ignored ? c.ignored + ' not in pool ignored, ' : '') + c.changes + ' change(s)' +
      (c.errors ? '\n   ' + c.errors : '') + (c.warnings && c.warnings.length ? '\n   ' + c.warnings.length + ' warning(s), see Sync_Log' : '');
  }).join('\n') + (r.status === 'PARTIAL_RUN' ? '\n\nTime limit reached: the rest continues automatically in about a minute.' : '');
}

// ---------------------------------------------------------------- triggers

/** Daily monitoring at CONFIG.DAILY_TRIGGER_HOUR (IST). Re-running replaces the existing trigger. */
export function installTriggers() {
  deleteTriggersFor_('runDailyMonitoring');
  deleteTriggersFor_('runQuickSync');
  ScriptApp.newTrigger('runQuickSync').timeBased().everyMinutes(CONFIG.QUICK_SYNC_MINUTES).create();
  ScriptApp.newTrigger('runDailyMonitoring').timeBased().everyDays(1).atHour(CONFIG.DAILY_TRIGGER_HOUR)
    .inTimezone(CONFIG.TIMEZONE).create();
  say_('Triggers installed', 'Quick check every ' + CONFIG.QUICK_SYNC_MINUTES + ' minutes (only changed sheets are read; ' +
    'new companies are set up automatically), plus a full check every day around ' + CONFIG.DAILY_TRIGGER_HOUR + ':00 IST.');
}

export function removeTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  say_('Triggers removed', 'No automatic monitoring until installTriggers is run again.');
}

// ---------------------------------------------------------------- Main Spreadsheet import

/**
 * PURE: Main Spreadsheet values → new Company_Config rows (Monitoring_Enabled FALSE until an admin checks the mapping).
 * @param values    2-D values of the company-master tab
 * @param linkAt    function(r, c) -> hyperlink URL behind a cell, or '' (for cells showing text instead of the URL)
 * @param existing  current Company_Config rows
 * @param nextNum   next Company_ID number
 */
export function planMainSheetImport(values, linkAt, existing, nextNum, now) {
  var hr = -1, header = [];
  for (var r = 0; r < Math.min(values.length, CONFIG.HEADER_SEARCH_ROWS); r++) {
    var h = values[r].map(normalizeHeader);
    if (h.indexOf('company name') !== -1 && h.some(function (x) { return x.indexOf('internal sheet') === 0; })) { hr = r; header = h; break; }
  }
  if (hr === -1) throw new Error('Main Spreadsheet: header row with "Company Name" and "Internal Sheet Link" not found');
  var col = function (names) {
    for (var i = 0; i < header.length; i++) if (names.indexOf(header[i]) !== -1) return i;
    return -1;
  };
  var C = { name: col(['company name']), role: col(['role', 'job role', 'designation']), job: col(['job id', 'jobid']),
    internal: col(['internal sheet link', 'internal sheet']), company: col(['company sheet link', 'company sheet']) };

  var key = function (id, job, name, role) { return [id, normalizeHeader(job), normalizeHeader(name), normalizeHeader(role)].join('|'); };
  // The tab (gid) is part of the identity: two rows with the same name/role/JOB ID that link to different tabs
  // of one file are two companies. An existing company whose link has no gid matches any tab of its file.
  var known = {}, knownAnyTab = {};
  existing.forEach(function (c) {
    var k = key(cellText(c.Spreadsheet_ID), c.JOB_ID, c.Company_Name, c.Role);
    var g = parseSheetLink(cellText(c.Internal_Sheet_Link) || cellText(c.Company_Sheet_Link)).gid;
    if (g) known[k + '|' + g] = true; else knownAnyTab[k] = true;
  });

  // A cell may hold the URL as text, a hyperlink behind display text, or nothing.
  var linkIn = function (i, c) {
    if (c < 0) return '';
    var text = cellText(values[i][c]);
    return /spreadsheets\/d\//.test(text) ? text : (linkAt(i, c) || text);
  };

  var out = { configs: [], skipped: [] };
  for (var i = hr + 1; i < values.length; i++) {
    var row = values[i];
    var name = cellText(row[C.name]);
    if (!name) continue;
    var internalLink = linkIn(i, C.internal), companyLink = linkIn(i, C.company);
    // The Internal Sheet is the ISE tracker and is preferred. When it is blank, fall back to the Company Sheet
    // (some rows only have that) — flagged in Notes; monitoring stays OFF until an admin checks the mapping.
    var source = 'Internal Sheet Link', parsed = parseSheetLink(internalLink);
    if (!parsed.id) { source = 'Company Sheet Link'; parsed = parseSheetLink(companyLink); }
    if (!parsed.id) { out.skipped.push('Row ' + (i + 1) + ' ' + name + ': no usable Internal or Company Sheet Link'); continue; }
    var role = C.role >= 0 ? cellText(row[C.role]) : '', job = C.job >= 0 ? cellText(row[C.job]) : '';
    var k = key(parsed.id, job, name, role);
    if (knownAnyTab[k] || known[k + '|' + parsed.gid]) continue;
    known[k + '|' + parsed.gid] = true;
    out.configs.push({
      Company_ID: formatId(CONFIG.ID.COMPANY_PREFIX, nextNum++), Company_Name: name, Role: role, JOB_ID: job,
      Spreadsheet_ID: parsed.id, Sheet_Name: '', Source_Type: '', Monitoring_Enabled: 'FALSE',
      Internal_Sheet_Link: internalLink, Company_Sheet_Link: companyLink, _gid: parsed.gid,
      Notes: 'Imported from Main Spreadsheet ' + now + ' (monitoring source: ' + source + ').' +
        (source === 'Company Sheet Link' ? ' Internal Sheet Link was blank — confirm this is the right sheet.' : '') +
        ' Set Source_Type, check mapping, then enable.'
    });
  }
  out.nextNum = nextNum;
  return out;
}
