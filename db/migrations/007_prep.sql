-- Phase 3: interview prep from the "Edge Team drill down" tab of the PSM sheet.
-- ISEs add one row per interview and pick the PSM in "Prep given by"; that PSM is notified once. The PSM records the
-- prep (Prep Given / Prep given by / Prep Date / Prep Time / Prep Document / Remarks) and, when needed, the drilldown
-- and RSA call details in the portal; the portal writes exactly those cells back to the row.

create table if not exists psm_tracker.prep_rows (
  row_key          text primary key,                  -- 'P:<sheet row>'
  sheet_row        integer,
  present          boolean not null default true,     -- false = the row is no longer in the sheet
  baseline         boolean not null default false,    -- existed when the tab was first read (history)
  row_hash         text not null default '',
  fields_json      text not null default '{}',        -- every mapped column as last read (display text)
  candidate_name   text not null default '',
  mobile           text not null default '',
  company_name     text not null default '',
  interview_ms     bigint,                            -- interview date as epoch ms (null = unreadable)
  prep_given       text not null default '',
  prep_by          text not null default '',
  assigned_emails  text not null default ',',         -- ,a@x,b@x, : portal users named in "Prep given by"
  notified_emails  text not null default ',',         -- ,a@x, : already notified (never twice)
  sub_json         text not null default '{}',        -- the last submission from the portal (field -> value)
  submitted_by     text not null default '',
  submitted_at     text not null default '',
  write_status     text not null default '',          -- '' | PENDING | WRITTEN | FAILED
  write_error      text not null default '',
  written_at       text not null default '',
  write_attempts   integer not null default 0,
  first_seen_at    text not null default '',
  updated_at       text not null default ''
);
create index if not exists prep_rows_assigned_idx on psm_tracker.prep_rows (present, prep_given);

create table if not exists psm_tracker.prep_audit (
  id           bigserial primary key,
  row_key      text not null,
  action       text not null,                          -- SUBMIT, WRITTEN, WRITE_FAILED
  changed_by   text not null default '',
  changed_at   text not null,
  detail_json  text not null default '{}'
);
create index if not exists prep_audit_row_idx on psm_tracker.prep_audit (row_key, id);

alter table psm_tracker.prep_rows enable row level security; -- pgmem:skip
alter table psm_tracker.prep_audit enable row level security; -- pgmem:skip
