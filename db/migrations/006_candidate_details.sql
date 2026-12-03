-- Assessment details read from the assignment sheet (old assessment check, resume, buckets, skill verdicts) and
-- free-text tags that the owning PSM edits in the portal. Details refresh on every sheet import; tags never do.
alter table psm_tracker.candidates add column if not exists details text not null default '{}';
alter table psm_tracker.candidates add column if not exists details_at text not null default '';
alter table psm_tracker.candidates add column if not exists tags text not null default '[]';
