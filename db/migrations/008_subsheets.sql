-- A shortlisting task can get ONE new, uniquely named tab ("sub-sheet") in its internal sheet.
-- sheet_names remembers every name ever issued, so a company that comes again later can never get a name used before.
create table if not exists psm_tracker.sheet_names (
  name_key        text primary key,                  -- lower-case name
  name            text not null,
  spreadsheet_id  text not null default '',
  task_key        text not null default '',
  created_by      text not null default '',
  created_at      text not null default ''
);
alter table psm_tracker.tasks add column if not exists sub_tab text not null default '';       -- '' = none, '(creating)' while in progress
alter table psm_tracker.tasks add column if not exists sub_tab_gid text not null default '';
alter table psm_tracker.tasks add column if not exists sub_tab_sheet text not null default ''; -- spreadsheet id it was created in
alter table psm_tracker.tasks add column if not exists sub_tab_by text not null default '';
alter table psm_tracker.tasks add column if not exists sub_tab_at text not null default '';
alter table psm_tracker.sheet_names enable row level security; -- pgmem:skip
