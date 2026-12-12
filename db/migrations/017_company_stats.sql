-- A company's interview numbers (read from its company sheet + internal sheet), cached for a few minutes. Sheets are only read.
create table if not exists psm_tracker.company_stats (
  stats_key   text primary key,
  data        text not null default '{}',
  checked_at  text not null default ''
);
alter table psm_tracker.company_stats enable row level security; -- pgmem:skip
