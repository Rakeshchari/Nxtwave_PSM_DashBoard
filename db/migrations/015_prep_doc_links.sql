-- The Google Doc made from each prep document, and who can open it ('anyone', 'domain' or 'private').
alter table psm_tracker.prep_docs add column if not exists doc_url text not null default '';
alter table psm_tracker.prep_docs add column if not exists shared text not null default '';
