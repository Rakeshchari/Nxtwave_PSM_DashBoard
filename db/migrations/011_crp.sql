-- Read-only mirror of the Main spreadsheet's company list (one row per CRP job). Never written back to the sheet.
create table if not exists psm_tracker.crp_companies (
  key           text primary key,
  row_no        integer not null default 0,
  company       text not null default '',
  role          text not null default '',
  job_id        text not null default '',
  ctc           text not null default '',
  openings      text not null default '',
  month         text not null default '',
  week          text not null default '',
  job_type      text not null default '',
  pass_out      text not null default '',
  tech_stack    text not null default '',
  ise           text not null default '',
  crm           text not null default '',
  stage         text not null default '',
  final_status  text not null default '',
  id_status     text not null default '',
  data          text not null default '{}',
  links         text not null default '{}',
  row_hash      text not null default '',
  first_seen_at text not null default '',
  changed_at    text not null default '',
  changed_cols  text not null default '',
  present       boolean not null default true
);
create index if not exists crp_companies_changed_idx on psm_tracker.crp_companies (changed_at desc, row_no desc);
