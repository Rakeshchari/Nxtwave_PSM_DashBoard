-- Pool candidates found as Hired in a company sheet (any month). Found by a slow background scan; sheets are only read.
create table if not exists psm_tracker.hires (
  mobile    text not null,
  sheet_id  text not null,
  company   text not null default '',
  role      text not null default '',
  tab       text not null default '',
  status    text not null default '',
  found_at  text not null default '',
  primary key (mobile, sheet_id)
);
create index if not exists hires_mobile_idx on psm_tracker.hires (mobile);
-- When each company sheet was last scanned (and why not, if it failed).
create table if not exists psm_tracker.hire_scan (
  sheet_id    text primary key,
  company     text not null default '',
  scanned_at  text not null default '',
  tabs        integer not null default 0,
  hires       integer not null default 0,
  error       text not null default ''
);
alter table psm_tracker.hires enable row level security; -- pgmem:skip
alter table psm_tracker.hire_scan enable row level security; -- pgmem:skip
