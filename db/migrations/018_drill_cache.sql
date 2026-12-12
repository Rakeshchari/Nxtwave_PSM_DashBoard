-- Drill-downs tab: what the AI pulled out of one drill-down note (by the note's text hash) and the merged round analyses. Docs are only read.
create table if not exists psm_tracker.drill_extracts (
  text_hash   text primary key,
  items       text not null default '[]',
  model       text not null default '',
  created_at  text not null default ''
);
create table if not exists psm_tracker.drill_analyses (
  analysis_hash text primary key,
  data          text not null default '{}',
  created_at    text not null default ''
);
alter table psm_tracker.drill_extracts enable row level security; -- pgmem:skip
alter table psm_tracker.drill_analyses enable row level security; -- pgmem:skip
