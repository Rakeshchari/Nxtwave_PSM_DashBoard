-- Phase 2: shortlisting tasks from the "Edge Team PC || PSM Task Coordination" sheet.
-- ISEs add a company row and pick a PSM in "Task Done by (PSM)"; that PSM is notified once. The PSM fills
-- Input / Output / Shortlisting Logic / Delivered in the portal, and the portal writes exactly those 4 cells
-- back to the row (found again by Job ID at write time, so sorting the sheet is safe).

create table if not exists psm_tracker.tasks (
  task_key           text primary key,                -- 'J:' + lower(Job ID), or 'R:' + hash for rows without one
  job_id             text not null default '',
  sheet_row          integer,                          -- last seen row number (1-based); informational only
  present            boolean not null default true,    -- false = the row is no longer in the sheet
  listed_date        text not null default '',
  product            text not null default '',
  company_name       text not null default '',
  pc                 text not null default '',
  crm                text not null default '',
  tech_stack         text not null default '',
  hubspot_link       text not null default '',
  remarks            text not null default '',
  internal_sheet     text not null default '',
  jd                 text not null default '',
  assigned_at        text not null default '',
  deadline           text not null default '',
  openings           text not null default '',
  profiles_required  text not null default '',
  mechanism          text not null default '',
  assigned_psm       text not null default '',         -- the dropdown text as the ISE picked it
  psm_email          text,                             -- matched portal user (null = no match yet)
  -- the 4 PSM columns as last read from the sheet
  sheet_input        text not null default '',
  sheet_output       text not null default '',
  sheet_logic        text not null default '',
  sheet_delivered    text not null default '',
  other_json         text not null default '{}',       -- remaining columns (SLA, status, selects…) for display
  -- the last submission from the portal
  sub_input          text not null default '',
  sub_output         text not null default '',
  sub_logic          text not null default '',
  sub_delivered      text not null default '',
  submitted_by       text not null default '',
  submitted_at       text not null default '',
  write_status       text not null default '',         -- '' | PENDING | WRITTEN | FAILED
  write_error        text not null default '',
  written_at         text not null default '',
  write_attempts     integer not null default 0,
  first_seen_at      text not null default '',
  updated_at         text not null default ''
);
create index if not exists tasks_psm_idx on psm_tracker.tasks (psm_email);

create table if not exists psm_tracker.task_audit (
  id           bigserial primary key,
  task_key     text not null,
  action       text not null,                          -- SUBMIT, WRITTEN, WRITE_FAILED
  changed_by   text not null default '',
  changed_at   text not null,
  detail_json  text not null default '{}'
);
create index if not exists task_audit_task_idx on psm_tracker.task_audit (task_key, id);

alter table psm_tracker.tasks enable row level security; -- pgmem:skip
alter table psm_tracker.task_audit enable row level security; -- pgmem:skip
