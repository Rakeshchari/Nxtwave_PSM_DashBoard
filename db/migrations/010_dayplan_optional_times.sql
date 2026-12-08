-- Times are optional in the day plan (entries may have no start/end).
alter table psm_tracker.day_entries alter column start_min drop not null;
alter table psm_tracker.day_entries alter column end_min drop not null;
