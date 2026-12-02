-- Rows already in the PSM task sheet when it is connected are "ignored": kept only so they are not mistaken
-- for new work. They never notify, never show as tasks, and cannot be submitted.
alter table psm_tracker.tasks add column if not exists ignored boolean not null default false;
