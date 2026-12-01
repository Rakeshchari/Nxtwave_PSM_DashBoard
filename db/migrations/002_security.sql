-- Row-level security on every table. The app connects as the database owner (which bypasses RLS);
-- Supabase's public API roles (anon / authenticated) get no access at all. Lines marked pgmem:skip are
-- not run by the in-memory test database.
alter table psm_tracker.users enable row level security; -- pgmem:skip
alter table psm_tracker.candidates enable row level security; -- pgmem:skip
alter table psm_tracker.pool_audit enable row level security; -- pgmem:skip
alter table psm_tracker.companies enable row level security; -- pgmem:skip
alter table psm_tracker.snapshots enable row level security; -- pgmem:skip
alter table psm_tracker.activity_log enable row level security; -- pgmem:skip
alter table psm_tracker.notifications enable row level security; -- pgmem:skip
alter table psm_tracker.sync_runs enable row level security; -- pgmem:skip
alter table psm_tracker.header_aliases enable row level security; -- pgmem:skip
alter table psm_tracker.stage_rules enable row level security; -- pgmem:skip
alter table psm_tracker.settings enable row level security; -- pgmem:skip
do $$ begin if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on schema psm_tracker from anon, authenticated; end if; end $$; -- pgmem:skip

