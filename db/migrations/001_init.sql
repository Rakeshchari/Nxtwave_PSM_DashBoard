-- PSM Tracker schema. Everything lives in its own schema so it never touches other apps' tables
-- in the same Supabase project. Engine timestamps (detected_at, last_changed_at, …) are IST text
-- 'yyyy-MM-dd HH:mm:ss' because they take part in deterministic event IDs; audit timestamps are timestamptz.

create schema if not exists psm_tracker;

-- Who may sign in. Access is granted only by an admin (or BOOTSTRAP_ADMIN_EMAILS for the first admin).
create table if not exists psm_tracker.users (
  email          text primary key,                       -- always lower-case
  name           text not null,
  role           text not null check (role in ('ADMIN', 'PSM')),
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  created_by     text,
  last_login_at  timestamptz
);

-- The assigned pool. The portal is the master. mobile is UNIQUE: a candidate can never have two owners.
create table if not exists psm_tracker.candidates (
  id             bigserial primary key,
  code           text not null unique,                   -- CAND-0001 or an imported STU-/UID
  name           text not null,
  mobile         text not null unique,                   -- normalised matching key
  mobile_raw     text,
  email          text,
  external_id    text,                                   -- e.g. the assignment sheet's UID
  psm_email      text references psm_tracker.users(email),
  active         boolean not null default true,          -- false = removed from the pool (kept for audit)
  notes          text,
  created_at     timestamptz not null default now(),
  created_by     text,
  updated_at     timestamptz not null default now(),
  updated_by     text
);
create index if not exists candidates_psm_idx on psm_tracker.candidates (psm_email);

-- Every pool change: who, when, before → after.
create table if not exists psm_tracker.pool_audit (
  id             bigserial primary key,
  candidate_id   bigint references psm_tracker.candidates(id),
  action         text not null,                          -- ADD, EDIT, REMOVE, RESTORE, TRANSFER, IMPORT
  changed_by     text not null,
  changed_at     timestamptz not null default now(),
  before_json    jsonb,
  after_json     jsonb
);
create index if not exists pool_audit_candidate_idx on psm_tracker.pool_audit (candidate_id);

-- One row per company tab to monitor.
create table if not exists psm_tracker.companies (
  id                       text primary key,             -- CMP-0001
  name                     text not null default '',
  role                     text not null default '',
  job_id                   text not null default '',
  spreadsheet_id           text not null default '',
  sheet_name               text not null default '',
  source_type              text not null default '',     -- MULTI_STAGE | OVERALL_STAGE | '' (auto-detect)
  candidate_name_column    text not null default '',
  mobile_number_column     text not null default '',
  email_column             text not null default '',
  user_id_column           text not null default '',
  stage_column             text not null default '',
  status_column            text not null default '',
  stage_columns            text not null default '',
  final_status_column      text not null default '',
  header_row               text not null default '',
  source_timestamp_column  text not null default '',
  handling_psm             text not null default '',
  internal_sheet_link      text not null default '',
  company_sheet_link       text not null default '',
  enabled                  boolean not null default false,
  auto_setup               text not null default '',
  last_checked_at          text not null default '',
  last_sync_status         text not null default '',
  source_modified_at       text not null default '',
  config_hash              text not null default '',
  notes                    text not null default '',
  created_at               timestamptz not null default now(),
  created_by               text
);

-- Latest known state of each application (mobile + company + job).
create table if not exists psm_tracker.snapshots (
  application_id    text primary key,
  candidate_code    text not null default '',
  mobile            text not null,
  candidate_name    text not null default '',
  company_id        text not null,
  company_name      text not null default '',
  role              text not null default '',
  job_id            text not null default '',
  current_stage     text not null default '',
  current_status    text not null default '',
  stage_status      text not null default '{}',   -- JSON text, key order = the sheet's column order
  last_values       text not null default '{}',   -- last non-empty value per stage (JSON text)
  last_checked_at   text not null default '',
  last_changed_at   text not null default '',
  source_sheet      text not null default '',
  source_present    boolean not null default true,
  source_timestamp  text not null default '',
  source_row        integer
);
create index if not exists snapshots_mobile_idx on psm_tracker.snapshots (mobile);
create index if not exists snapshots_company_idx on psm_tracker.snapshots (company_id);

-- Append-only history. Never updated or deleted by the app.
create table if not exists psm_tracker.activity_log (
  event_id          text primary key,             -- deterministic: re-runs can never duplicate
  application_id    text not null,
  candidate_code    text not null default '',
  candidate_name    text not null default '',
  mobile            text not null,
  assigned_psm      text not null default '',
  psm_email         text not null default '',
  company_id        text not null default '',
  company_name      text not null default '',
  role              text not null default '',
  job_id            text not null default '',
  stage_name        text not null default '',
  previous_status   text not null default '',
  new_status        text not null default '',
  event_type        text not null,
  detected_at       text not null,
  source_sheet      text not null default '',
  handling_psm      text not null default '',
  ownership_status  text not null default '',
  source_timestamp  text not null default ''
);
create index if not exists activity_mobile_idx on psm_tracker.activity_log (mobile);

create table if not exists psm_tracker.notifications (
  id                text primary key,
  event_id          text not null unique,         -- at most one notification per event
  psm_email         text not null,
  assigned_psm      text not null default '',
  candidate_code    text not null default '',
  candidate_name    text not null default '',
  mobile            text not null default '',
  company_name      text not null default '',
  role              text not null default '',
  stage_name        text not null default '',
  previous_status   text not null default '',
  new_status        text not null default '',
  message           text not null default '',
  type              text not null default '',
  created_at        text not null,
  read_at           text not null default ''
);
create index if not exists notifications_psm_idx on psm_tracker.notifications (psm_email, created_at);

create table if not exists psm_tracker.sync_runs (
  id                bigserial primary key,
  run_id            text not null,
  company_id        text not null,
  company_name      text not null default '',
  started_at        text not null,
  completed_at      text not null,
  records_read      integer not null default 0,
  records_ignored   integer not null default 0,
  changes           integer not null default 0,
  errors            text not null default '',
  warnings          text not null default '',
  status            text not null
);
create index if not exists sync_runs_company_idx on psm_tracker.sync_runs (company_id, id);

create table if not exists psm_tracker.header_aliases (
  field            text not null,
  alias            text not null,
  canonical_stage  text not null default '',
  primary key (field, alias)
);

create table if not exists psm_tracker.stage_rules (
  id              bigserial primary key,
  ord             integer not null,
  rule_type       text not null,
  stage_pattern   text not null default '',
  status_pattern  text not null default '',
  result          text not null default '',
  action_text     text not null default '',
  enabled         boolean not null default true
);

-- Small key/value settings (sheet IDs, last poll time, sync lease, counters).
create table if not exists psm_tracker.settings (
  key    text primary key,
  value  text not null default ''
);
