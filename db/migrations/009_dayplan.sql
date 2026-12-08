-- Phase 5: daily work log. Each PSM logs what they did today (type, company, count, note, start/end time) in the portal;
-- the portal keeps ONE row per person per day in the team's day-plan sheet (tab "> 8") up to date.
create table if not exists psm_tracker.day_entries (
  id          text primary key,
  email       text not null,
  day         text not null,                 -- yyyy-mm-dd (IST)
  kind        text not null,
  company     text not null default '',
  item_count  integer,
  note        text not null default '',
  start_min   integer not null,              -- minutes after midnight
  end_min     integer not null,
  created_at  text not null default '',
  updated_at  text not null default ''
);
create index if not exists day_entries_person_day on psm_tracker.day_entries (email, day);

create table if not exists psm_tracker.day_logs (
  email            text not null,
  day              text not null,
  status           text not null default '',   -- Completion Status
  remarks          text not null default '',   -- Completion Remarks
  written_agenda   text not null default '',   -- what the portal last wrote (so manual text in the cell is kept)
  written_time     text not null default '',
  written_company  text not null default '',
  sheet_row        integer,
  write_status     text not null default '',   -- '' | PENDING | WRITTEN | FAILED
  write_error      text not null default '',
  written_at       text not null default '',
  primary key (email, day)
);
