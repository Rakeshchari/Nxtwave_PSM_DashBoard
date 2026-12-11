-- Prep documents generated in the portal from past drill-downs of the same company. Everyone signed in can read them.
create table if not exists psm_tracker.prep_docs (
  id              text primary key,
  row_key         text not null default '',
  company_key     text not null default '',
  company_name    text not null default '',
  candidate_name  text not null default '',
  round           text not null default '',
  sources         text not null default '[]',
  content         text not null default '',
  model           text not null default '',
  created_by      text not null default '',
  created_at      text not null default ''
);
alter table psm_tracker.prep_docs enable row level security; -- pgmem:skip
