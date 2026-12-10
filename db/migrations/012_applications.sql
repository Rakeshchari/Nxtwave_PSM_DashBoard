-- Which assigned candidates applied to which company (read from each internal sheet; sheets are never written).
create table if not exists psm_tracker.job_applications (
  mobile              text not null,
  job_key             text not null,
  company             text not null default '',
  role                text not null default '',
  job_id              text not null default '',
  month               text not null default '',
  source              text not null default '',
  applied_at          text not null default '',
  resume_link         text not null default '',
  first_seen_at       text not null default '',
  not_shortlisted_at  text not null default '',
  primary key (mobile, job_key)
);
-- When each internal sheet was last read.
create table if not exists psm_tracker.job_sheets (
  job_key     text primary key,
  checked_at  text not null default '',
  ok_at       text not null default '',
  error       text not null default ''
);
-- How many people each company-sheet tab lists, and since when that number has not changed.
create table if not exists psm_tracker.company_lists (
  company_id  text primary key,
  people      integer not null default 0,
  since       text not null default ''
);
-- Resume links replaced in the portal (the newest one wins; older ones are kept).
create table if not exists psm_tracker.resume_updates (
  id            text primary key,
  mobile        text not null,
  url           text not null,
  previous_url  text not null default '',
  changed_by    text not null default '',
  changed_at    text not null default ''
);
