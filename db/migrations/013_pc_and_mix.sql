-- Which ISEs / PCs a PSM follows (comma-separated names as written in the sheets).
alter table psm_tracker.users add column if not exists pc_names text not null default '';
-- Last seen interview stages of everyone on a followed company's sheet, to detect changes.
create table if not exists psm_tracker.pc_stages (
  company_id  text not null,
  mobile      text not null,
  name        text not null default '',
  stages      text not null default '{}',
  updated_at  text not null default '',
  primary key (company_id, mobile)
);
-- A company tab that has been read once for this: what was already there is history, not news.
create table if not exists psm_tracker.pc_watch (
  company_id  text primary key,
  since       text not null default ''
);
-- Edge / academy / external applicant counts of a task's internal sheet (cached for a few minutes).
create table if not exists psm_tracker.applicant_mix (
  mix_key     text primary key,
  data        text not null default '{}',
  checked_at  text not null default ''
);
alter table psm_tracker.pc_stages enable row level security; -- pgmem:skip
alter table psm_tracker.pc_watch enable row level security; -- pgmem:skip
alter table psm_tracker.applicant_mix enable row level security; -- pgmem:skip
