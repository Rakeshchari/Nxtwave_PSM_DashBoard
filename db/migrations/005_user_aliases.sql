-- Extra accepted spellings of a user's name (comma-separated), e.g. "Faraz" for Faraaz. The task sheet's PSM
-- dropdown and the assignment sheet's mentor column match either the name or any alias.
alter table psm_tracker.users add column if not exists aliases text not null default '';
