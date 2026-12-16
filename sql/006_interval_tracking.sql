-- SPEDtrack — 15-minute partial interval behavior tracking.
-- Run in the Supabase SQL Editor (after 005_progress_reports.sql).
--
-- Additive only: creates two new tables. Does not alter, drop, or add
-- policies to any existing table.
--
-- Access model: same as the abc_* and progress_reports tables — rows are
-- reachable only through a student the signed-in account owns
-- (students.owner_id = auth.uid()).

begin;

-- How a student's sheet is laid out: tracked columns, school-day hours and
-- the usual activity for each interval. One row per student.
create table interval_setups (
  student_id       uuid primary key references students(id) on delete cascade,
  start_time       text not null check (start_time ~ '^[0-2][0-9]:[0-5][0-9]$'),  -- 'HH:MM', 24-hour
  end_time         text not null check (end_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  interval_minutes smallint not null default 15 check (interval_minutes between 5 and 60),
  -- [{ id, name, definition, yes: 'concern' | 'success', archived }]
  columns          jsonb not null default '[]'::jsonb check (jsonb_typeof(columns) = 'array'),
  -- { "07:45": "Arrival", ... }
  activities       jsonb not null default '{}'::jsonb check (jsonb_typeof(activities) = 'object'),
  updated_at       timestamptz not null default now(),
  check (end_time > start_time)
);

-- One sheet per student per day. The hours are copied from the setup when
-- the sheet is started, so changing a schedule later doesn't alter (or add
-- blank intervals to) sheets already filled in.
create table interval_days (
  id               uuid primary key default gen_random_uuid(),
  student_id       uuid not null references students(id) on delete cascade,
  date             date not null,
  start_time       text not null check (start_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  end_time         text not null check (end_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  interval_minutes smallint not null default 15 check (interval_minutes between 5 and 60),
  -- { "07:45": { a: "Arrival", na: true, v: { "<column id>": "Y" | "N" | "NA" } } }
  marks            jsonb not null default '{}'::jsonb check (jsonb_typeof(marks) = 'object'),
  incident_report  boolean,          -- null = not answered
  notes            text not null default '',
  -- Goes up by one on every save. A save only applies to the revision it
  -- was based on, so two staff marking the same sheet can't overwrite
  -- each other.
  rev              integer not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (end_time > start_time),
  unique (student_id, date)
);

create or replace function interval_setups_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create or replace function interval_days_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.rev := old.rev + 1;
  return new;
end $$;

create trigger interval_setups_touch before update on interval_setups
  for each row execute function interval_setups_touch();
create trigger interval_days_touch before update on interval_days
  for each row execute function interval_days_touch();

alter table interval_setups enable row level security;
alter table interval_days   enable row level security;

-- Signed-out visitors (anon) get no table privileges at all.
revoke all on interval_setups, interval_days from anon;

create policy "own interval_setups" on interval_setups
  for all to authenticated
  using      (exists (select 1 from students s where s.id = interval_setups.student_id and s.owner_id = (select auth.uid())))
  with check (exists (select 1 from students s where s.id = interval_setups.student_id and s.owner_id = (select auth.uid())));

create policy "own interval_days" on interval_days
  for all to authenticated
  using      (exists (select 1 from students s where s.id = interval_days.student_id and s.owner_id = (select auth.uid())))
  with check (exists (select 1 from students s where s.id = interval_days.student_id and s.owner_id = (select auth.uid())));

commit;

-- ═══════════════════════════════════════════════════════════════
-- Verify (run separately after the script succeeds)
-- ═══════════════════════════════════════════════════════════════
-- Both should show rowsecurity = true:
--   select tablename, rowsecurity from pg_tables
--   where schemaname = 'public' and tablename like 'interval_%';
-- One policy each, roles {authenticated}:
--   select tablename, policyname, cmd, roles from pg_policies
--   where tablename like 'interval_%';
