-- =====================================================================
--  TaskFlow — Supabase schema
--  Run this whole file once in Supabase → SQL Editor → New query → Run.
--  It is safe to re-run: objects are created with "if not exists" or
--  replaced.
-- =====================================================================

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------
--  Types
-- ---------------------------------------------------------------------
do $$ begin
  create type user_role as enum ('admin', 'manager', 'member');
exception when duplicate_object then null; end $$;

do $$ begin
  create type task_status as enum ('not_started', 'in_progress', 'on_hold', 'completed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type task_priority as enum ('low', 'medium', 'high', 'urgent');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
--  Tables
-- ---------------------------------------------------------------------
create table if not exists public.departments (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.teams (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  department_id uuid not null references public.departments(id) on delete cascade,
  created_at    timestamptz not null default now(),
  unique (department_id, name)
);

create table if not exists public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  email         text not null unique,
  full_name     text not null default '',
  title         text not null default '',
  role          user_role not null default 'member',
  department_id uuid references public.departments(id) on delete set null,
  team_id       uuid references public.teams(id) on delete set null,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

-- People who are allowed to create an account. Admins and managers add
-- rows here; the person then activates their account with that email.
create table if not exists public.invitations (
  email         text primary key,
  full_name     text not null default '',
  title         text not null default '',
  role          user_role not null default 'member',
  department_id uuid references public.departments(id) on delete set null,
  team_id       uuid references public.teams(id) on delete set null,
  invited_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  accepted_at   timestamptz
);

create table if not exists public.tasks (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (char_length(title) between 1 and 200),
  description  text not null default '',
  status       task_status not null default 'not_started',
  priority     task_priority not null default 'medium',
  due_date     date,
  links        jsonb not null default '[]'::jsonb,   -- [{ "label": "...", "url": "https://..." }]
  created_by   uuid not null references public.profiles(id) on delete cascade,
  assigned_to  uuid not null references public.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists tasks_assigned_idx on public.tasks(assigned_to);
create index if not exists tasks_created_idx  on public.tasks(created_by);

create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  task_id    uuid references public.tasks(id) on delete cascade,
  type       text not null,             -- 'completed' | 'on_hold' | 'assigned'
  message    text not null,
  read       boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications(user_id, created_at desc);

-- ---------------------------------------------------------------------
--  Helper functions (security definer so policies can call them safely)
-- ---------------------------------------------------------------------
create or replace function public.my_role() returns user_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and active
$$;

create or replace function public.my_department() returns uuid
language sql stable security definer set search_path = public as $$
  select department_id from public.profiles where id = auth.uid() and active
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'admin', false)
$$;

create or replace function public.is_manager_or_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('admin', 'manager'), false)
$$;

-- ---------------------------------------------------------------------
--  New account → profile. ONLY emails that an admin or manager added to
--  public.invitations can create an account. This runs inside the
--  database, so it also blocks anyone calling the Supabase sign-up API
--  directly, magic links, anonymous sign-ins and OAuth providers.
--  The first admin is created with supabase/make-admin.sql.
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  inv public.invitations%rowtype;
begin
  if new.email is null or new.email = '' then
    raise exception 'Sign-up requires an invited email address.';
  end if;
  select * into inv from public.invitations
   where lower(email) = lower(new.email) and accepted_at is null;

  if inv.email is not null then
    insert into public.profiles (id, email, full_name, title, role, department_id, team_id)
    values (new.id, lower(new.email),
            coalesce(nullif(inv.full_name, ''), new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
            inv.title, inv.role, inv.department_id, inv.team_id);
    update public.invitations set accepted_at = now() where email = inv.email;
  else
    raise exception 'This email has not been invited. Ask your admin or manager to add you first.';
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Only admins may change role, department, team or active flag.
create or replace function public.guard_profile_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;   -- SQL editor / server side
  if not public.is_admin() then
    if new.role is distinct from old.role
       or new.department_id is distinct from old.department_id
       or new.team_id is distinct from old.team_id
       or new.active is distinct from old.active
       or new.email is distinct from old.email then
      raise exception 'Only an admin can change role, department, team or status.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.guard_profile_update();

-- ---------------------------------------------------------------------
--  Task rules
--   * Members may only create tasks for themselves.
--   * Managers/admins may assign to anyone in any team.
--   * An assignee who did not create the task may ONLY change status.
-- ---------------------------------------------------------------------
create or replace function public.guard_task_write() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then                        -- SQL editor / server side
    new.updated_at := now();
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Members can only create tasks for themselves.';
    end if;
  else
    if auth.uid() <> old.created_by and not public.is_admin() then
      if new.title       is distinct from old.title
         or new.description is distinct from old.description
         or new.priority    is distinct from old.priority
         or new.due_date    is distinct from old.due_date
         or new.links       is distinct from old.links
         or new.assigned_to is distinct from old.assigned_to
         or new.created_by  is distinct from old.created_by then
        raise exception 'This task was assigned to you. You can only update its status.';
      end if;
    end if;
    if new.assigned_to is distinct from old.assigned_to
       and new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Only managers can assign tasks to other people.';
    end if;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;

  new.updated_at := now();
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then
    new.completed_at := now();
  elsif new.status <> 'completed' then
    new.completed_at := null;
  end if;
  return new;
end $$;

drop trigger if exists tasks_guard on public.tasks;
create trigger tasks_guard before insert or update on public.tasks
  for each row execute function public.guard_task_write();

-- Notifications: tell the manager when their task is completed / put on hold,
-- and tell the assignee when a task is assigned to them.
create or replace function public.notify_task_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  who text;
begin
  select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = auth.uid();

  if tg_op = 'INSERT' then
    if new.assigned_to <> new.created_by then
      insert into public.notifications (user_id, task_id, type, message)
      values (new.assigned_to, new.id, 'assigned', coalesce(who, 'Someone') || ' assigned you "' || new.title || '"');
    end if;
    return new;
  end if;

  if new.status is distinct from old.status and new.created_by <> coalesce(auth.uid(), new.created_by) then
    if new.status = 'completed' then
      insert into public.notifications (user_id, task_id, type, message)
      values (new.created_by, new.id, 'completed', coalesce(who, 'Someone') || ' completed "' || new.title || '"');
    elsif new.status = 'on_hold' then
      insert into public.notifications (user_id, task_id, type, message)
      values (new.created_by, new.id, 'on_hold', coalesce(who, 'Someone') || ' put "' || new.title || '" on hold');
    end if;
  end if;

  if new.assigned_to is distinct from old.assigned_to and new.assigned_to <> new.created_by then
    insert into public.notifications (user_id, task_id, type, message)
    values (new.assigned_to, new.id, 'assigned', coalesce(who, 'Someone') || ' assigned you "' || new.title || '"');
  end if;
  return new;
end $$;

drop trigger if exists tasks_notify on public.tasks;
create trigger tasks_notify after insert or update on public.tasks
  for each row execute function public.notify_task_change();

-- ---------------------------------------------------------------------
--  KPI stats (aggregates only — managers never see tasks they didn't assign)
--  scope 'me'         → the caller only
--  scope 'department' → everyone in the caller's department (managers),
--                       everyone (admins)
--  scope 'user'       → one person, if the caller may see them
-- ---------------------------------------------------------------------
create or replace function public.kpi_stats(scope text default 'me', target uuid default null)
returns table (
  user_id uuid, total int, completed int, in_progress int, on_hold int, not_started int,
  overdue_open int, completed_on_time int, completed_late int,
  avg_completion_hours numeric, high_priority_completed int, weekly jsonb
)
language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles%rowtype;
begin
  select * into me from public.profiles where id = auth.uid() and active;
  if me.id is null then return; end if;

  return query
  with people as (
    select p.id from public.profiles p
    where p.active and (
      (scope = 'me' and p.id = me.id)
      or (scope = 'department' and (me.role = 'admin' or (me.role = 'manager' and p.department_id = me.department_id)))
      or (scope = 'user' and p.id = target and (
            p.id = me.id or me.role = 'admin'
            or (me.role = 'manager' and p.department_id = me.department_id)))
    )
  )
  select
    pe.id,
    count(t.id)::int,
    count(t.id) filter (where t.status = 'completed')::int,
    count(t.id) filter (where t.status = 'in_progress')::int,
    count(t.id) filter (where t.status = 'on_hold')::int,
    count(t.id) filter (where t.status = 'not_started')::int,
    count(t.id) filter (where t.status <> 'completed' and t.due_date < current_date)::int,
    count(t.id) filter (where t.status = 'completed' and (t.due_date is null or t.completed_at::date <= t.due_date))::int,
    count(t.id) filter (where t.status = 'completed' and t.due_date is not null and t.completed_at::date > t.due_date)::int,
    round(avg(extract(epoch from (t.completed_at - t.created_at)) / 3600) filter (where t.status = 'completed'), 1),
    count(t.id) filter (where t.status = 'completed' and t.priority in ('high', 'urgent'))::int,
    (
      select coalesce(jsonb_agg(c order by w desc), '[]'::jsonb) from (
        select w, (select count(*) from public.tasks t2
                    where t2.assigned_to = pe.id and t2.status = 'completed'
                      and t2.completed_at >= date_trunc('week', now()) - (w || ' weeks')::interval
                      and t2.completed_at <  date_trunc('week', now()) - ((w - 1) || ' weeks')::interval) as c
        from generate_series(7, 0, -1) w
      ) s
    )
  from people pe
  left join public.tasks t on t.assigned_to = pe.id
  group by pe.id;
end $$;

-- ---------------------------------------------------------------------
--  Row level security
-- ---------------------------------------------------------------------
alter table public.departments   enable row level security;
alter table public.teams         enable row level security;
alter table public.profiles      enable row level security;
alter table public.invitations   enable row level security;
alter table public.tasks         enable row level security;
alter table public.notifications enable row level security;

-- Departments & teams: everyone signed in can read; admins manage.
drop policy if exists dep_read  on public.departments;
drop policy if exists dep_write on public.departments;
create policy dep_read  on public.departments for select to authenticated using (public.my_role() is not null);
create policy dep_write on public.departments for all    to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists team_read  on public.teams;
drop policy if exists team_write on public.teams;
create policy team_read  on public.teams for select to authenticated using (public.my_role() is not null);
create policy team_write on public.teams for all    to authenticated using (public.is_admin()) with check (public.is_admin());

-- Profiles: everyone signed in can see the directory (needed to assign
-- tasks across teams). You can edit your own name/title; admins edit all.
drop policy if exists prof_read   on public.profiles;
drop policy if exists prof_update on public.profiles;
create policy prof_read   on public.profiles for select to authenticated using (id = auth.uid() or public.my_role() is not null);
create policy prof_update on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());

-- Invitations: admins invite anyone; managers invite members into their department.
drop policy if exists inv_read   on public.invitations;
drop policy if exists inv_insert on public.invitations;
drop policy if exists inv_delete on public.invitations;
create policy inv_read on public.invitations for select to authenticated
  using (public.is_admin() or invited_by = auth.uid());
create policy inv_insert on public.invitations for insert to authenticated
  with check (
    invited_by = auth.uid() and (
      public.is_admin()
      or (public.my_role() = 'manager' and role = 'member' and department_id = public.my_department()
          and (team_id is null or exists (select 1 from public.teams t where t.id = team_id and t.department_id = public.my_department())))
    )
    and email = lower(email)
  );
create policy inv_delete on public.invitations for delete to authenticated
  using (public.is_admin() or (invited_by = auth.uid() and accepted_at is null));

-- Tasks: you see tasks assigned to you and tasks you created. Admins see all.
drop policy if exists task_read   on public.tasks;
drop policy if exists task_insert on public.tasks;
drop policy if exists task_update on public.tasks;
drop policy if exists task_delete on public.tasks;
create policy task_read on public.tasks for select to authenticated
  using (public.my_role() is not null and (assigned_to = auth.uid() or created_by = auth.uid() or public.is_admin()));
create policy task_insert on public.tasks for insert to authenticated
  with check (public.my_role() is not null);
create policy task_update on public.tasks for update to authenticated
  using (public.my_role() is not null and (assigned_to = auth.uid() or created_by = auth.uid() or public.is_admin()));
create policy task_delete on public.tasks for delete to authenticated
  using (created_by = auth.uid() or public.is_admin());

-- Notifications: only your own.
drop policy if exists notif_read   on public.notifications;
drop policy if exists notif_update on public.notifications;
drop policy if exists notif_delete on public.notifications;
create policy notif_read   on public.notifications for select to authenticated using (user_id = auth.uid());
create policy notif_update on public.notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy notif_delete on public.notifications for delete to authenticated using (user_id = auth.uid());

-- ---------------------------------------------------------------------
--  Realtime: stream task and notification changes to the browser.
-- ---------------------------------------------------------------------
do $$ begin
  alter publication supabase_realtime add table public.notifications;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.tasks;
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
--  Function permissions: nothing is callable without signing in.
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant execute on function public.kpi_stats(text, uuid) to authenticated;
grant execute on function public.my_role(), public.my_department(), public.is_admin(), public.is_manager_or_admin() to authenticated;

-- Anonymous (signed-out) visitors get no table access at all.
revoke all on all tables in schema public from anon;

-- Signed-in users need table privileges; the row level security policies
-- above then decide exactly which rows each person can see or change.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;

-- =====================================================================
--  Task timing & status history (same as migrations/002_task_history.sql)
-- =====================================================================
alter table public.tasks add column if not exists started_at timestamptz;

create table if not exists public.task_events (
  id          bigint generated always as identity primary key,
  task_id     uuid not null references public.tasks(id) on delete cascade,
  changed_by  uuid references public.profiles(id) on delete set null,
  from_status task_status,
  to_status   task_status not null,
  created_at  timestamptz not null default now()
);
create index if not exists task_events_task_idx on public.task_events(task_id, created_at);
create index if not exists task_events_time_idx on public.task_events(created_at);

-- started_at: stamped the first time work begins (or at completion if it skipped "In progress")
create or replace function public.stamp_task_times() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.started_at is null and new.status in ('in_progress', 'completed')
     and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    new.started_at := now();
  end if;
  return new;
end $$;

drop trigger if exists tasks_stamp_times on public.tasks;
create trigger tasks_stamp_times before insert or update on public.tasks
  for each row execute function public.stamp_task_times();

-- history: one event per status change
create or replace function public.log_task_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.task_events (task_id, changed_by, from_status, to_status)
    values (new.id, coalesce(auth.uid(), new.created_by), null, new.status);
  elsif new.status is distinct from old.status then
    insert into public.task_events (task_id, changed_by, from_status, to_status)
    values (new.id, auth.uid(), old.status, new.status);
  end if;
  return new;
end $$;

drop trigger if exists tasks_log_event on public.tasks;
create trigger tasks_log_event after insert or update on public.tasks
  for each row execute function public.log_task_event();

-- Backfill existing tasks once so old data is usable too.
insert into public.task_events (task_id, changed_by, from_status, to_status, created_at)
select t.id, t.created_by, null, 'not_started', t.created_at
from public.tasks t
where not exists (select 1 from public.task_events e where e.task_id = t.id);
insert into public.task_events (task_id, changed_by, from_status, to_status, created_at)
select t.id, t.assigned_to, null, 'completed', t.completed_at
from public.tasks t
where t.completed_at is not null
  and not exists (select 1 from public.task_events e where e.task_id = t.id and e.to_status = 'completed');
update public.tasks set started_at = coalesce(started_at, completed_at)
where started_at is null and status = 'completed';

-- Read access mirrors tasks: you see the history of tasks you can see.
alter table public.task_events enable row level security;
drop policy if exists task_events_read on public.task_events;
create policy task_events_read on public.task_events for select to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id));   -- tasks RLS applies here

revoke all on public.task_events from anon;
grant select on public.task_events to authenticated;
revoke execute on function public.stamp_task_times(), public.log_task_event() from public, anon;

-- =====================================================================
--  Remarks, blockers and tagging (same as migrations/003_task_remarks.sql)
-- =====================================================================
create table if not exists public.task_remarks (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references public.tasks(id) on delete cascade,
  author_id   uuid not null references public.profiles(id) on delete cascade,
  body        text not null check (char_length(body) between 1 and 2000),
  kind        text not null default 'note' check (kind in ('note', 'blocker')),
  reason      text check (reason in ('issue', 'delay', 'dependency', 'other')),
  tagged      uuid[] not null default '{}',
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id) on delete set null
);
create index if not exists task_remarks_task_idx on public.task_remarks(task_id, created_at);
create index if not exists task_remarks_tagged_idx on public.task_remarks using gin (tagged);

-- Is the current user tagged on any remark of this task?
create or replace function public.is_tagged_on(p_task uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.task_remarks r where r.task_id = p_task and auth.uid() = any(r.tagged))
$$;

-- Can the current user see this task? (assignee, creator, admin, or tagged)
create or replace function public.can_see_task(p_task uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() is not null and (
    public.is_admin()
    or exists (select 1 from public.tasks t where t.id = p_task and (t.assigned_to = auth.uid() or t.created_by = auth.uid()))
    or public.is_tagged_on(p_task))
$$;

-- People tagged on a task can now open it (read only).
drop policy if exists task_read on public.tasks;
create policy task_read on public.tasks for select to authenticated
  using (public.my_role() is not null and (assigned_to = auth.uid() or created_by = auth.uid() or public.is_admin() or public.is_tagged_on(id)));

-- Clean up a new remark: author is always you, tags must be active people.
create or replace function public.guard_remark() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then new.author_id := auth.uid(); end if;
    new.created_at := now();
    new.resolved_at := null; new.resolved_by := null;
    if new.kind = 'blocker' then new.reason := coalesce(new.reason, 'other'); else new.reason := null; end if;
    new.tagged := coalesce(array(
      select distinct p.id from public.profiles p
      where p.id = any(coalesce(new.tagged, '{}')) and p.active and p.id <> new.author_id), '{}');
    return new;
  end if;
  -- UPDATE: only the resolved state can change.
  if auth.uid() is not null and (
       new.body is distinct from old.body or new.kind is distinct from old.kind or new.reason is distinct from old.reason
       or new.tagged is distinct from old.tagged or new.task_id is distinct from old.task_id
       or new.author_id is distinct from old.author_id or new.created_at is distinct from old.created_at) then
    raise exception 'Remarks cannot be edited. Add a new remark instead.';
  end if;
  if new.resolved_at is not null and old.resolved_at is null then
    new.resolved_at := now(); new.resolved_by := coalesce(auth.uid(), new.resolved_by);
  elsif new.resolved_at is null then
    new.resolved_by := null;
  end if;
  return new;
end $$;

drop trigger if exists task_remarks_guard on public.task_remarks;
create trigger task_remarks_guard before insert or update on public.task_remarks
  for each row execute function public.guard_remark();

-- Notifications for remarks, blockers and resolutions.
create or replace function public.notify_remark() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  t public.tasks%rowtype;
  who text;
  why text;
  u uuid;
begin
  select * into t from public.tasks where id = new.task_id;
  if tg_op = 'INSERT' then
    select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = new.author_id;
    why := case new.reason when 'issue' then 'an issue' when 'delay' then 'a delay' when 'dependency' then 'a dependency' else 'a blocker' end;
    foreach u in array new.tagged loop
      insert into public.notifications (user_id, task_id, type, message)
      values (u, t.id, 'tagged', who || ' tagged you on "' || t.title || '"' ||
              case when new.kind = 'blocker' then ' (blocked by ' || why || ')' else '' end);
    end loop;
    for u in select distinct x from unnest(array[t.created_by, t.assigned_to]) x
             where x <> new.author_id and not (x = any(new.tagged)) loop
      insert into public.notifications (user_id, task_id, type, message)
      values (u, t.id, case when new.kind = 'blocker' then 'blocked' else 'remark' end,
              case when new.kind = 'blocker' then who || ' flagged "' || t.title || '" as blocked by ' || why
                   else who || ' added a remark on "' || t.title || '"' end);
    end loop;
  elsif new.resolved_at is not null and old.resolved_at is null then
    select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = new.resolved_by;
    for u in select distinct x from unnest(array[new.author_id, t.created_by, t.assigned_to]) x
             where x is not null and x <> coalesce(new.resolved_by, '00000000-0000-0000-0000-000000000000'::uuid) loop
      insert into public.notifications (user_id, task_id, type, message)
      values (u, t.id, 'resolved', coalesce(who, 'Someone') || ' resolved a blocker on "' || t.title || '"');
    end loop;
  end if;
  return new;
end $$;

drop trigger if exists task_remarks_notify on public.task_remarks;
create trigger task_remarks_notify after insert or update on public.task_remarks
  for each row execute function public.notify_remark();

alter table public.task_remarks enable row level security;
drop policy if exists remark_read   on public.task_remarks;
drop policy if exists remark_insert on public.task_remarks;
drop policy if exists remark_update on public.task_remarks;
drop policy if exists remark_delete on public.task_remarks;
create policy remark_read   on public.task_remarks for select to authenticated using (public.can_see_task(task_id));
create policy remark_insert on public.task_remarks for insert to authenticated
  with check (author_id = auth.uid() and public.can_see_task(task_id));
create policy remark_update on public.task_remarks for update to authenticated
  using (public.can_see_task(task_id)) with check (public.can_see_task(task_id));
create policy remark_delete on public.task_remarks for delete to authenticated
  using (author_id = auth.uid() or public.is_admin());

revoke all on public.task_remarks from anon;
grant select, insert, update, delete on public.task_remarks to authenticated;
revoke execute on function public.guard_remark(), public.notify_remark() from public, anon;
revoke execute on function public.is_tagged_on(uuid), public.can_see_task(uuid) from public, anon;
grant execute on function public.is_tagged_on(uuid), public.can_see_task(uuid) to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.task_remarks;
exception when duplicate_object then null; end $$;

-- =====================================================================
--  Reports-to manager and admin password reset (same as migrations/004_people_admin.sql)
-- =====================================================================
alter table public.profiles add column if not exists manager_id uuid references public.profiles(id) on delete set null;
alter table public.invitations add column if not exists manager_id uuid references public.profiles(id) on delete set null;

-- Only admins may change who someone reports to.
create or replace function public.guard_profile_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;   -- SQL editor / server side
  if not public.is_admin() then
    if new.role is distinct from old.role
       or new.department_id is distinct from old.department_id
       or new.team_id is distinct from old.team_id
       or new.manager_id is distinct from old.manager_id
       or new.active is distinct from old.active
       or new.email is distinct from old.email then
      raise exception 'Only an admin can change role, department, team, manager or status.';
    end if;
  end if;
  if new.manager_id = new.id then raise exception 'Someone cannot report to themselves.'; end if;
  return new;
end $$;

-- Carry "reports to" over from the invitation when the account is created.
create or replace function public.apply_invite_manager() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.manager_id is null then
    select i.manager_id into new.manager_id from public.invitations i where lower(i.email) = lower(new.email);
  end if;
  return new;
end $$;
drop trigger if exists profiles_invite_manager on public.profiles;
create trigger profiles_invite_manager before insert on public.profiles
  for each row execute function public.apply_invite_manager();

-- KPI: managers also see people who report to them (any department).
create or replace function public.kpi_stats(scope text default 'me', target uuid default null)
returns table (
  user_id uuid, total int, completed int, in_progress int, on_hold int, not_started int,
  overdue_open int, completed_on_time int, completed_late int,
  avg_completion_hours numeric, high_priority_completed int, weekly jsonb
)
language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles%rowtype;
begin
  select * into me from public.profiles where id = auth.uid() and active;
  if me.id is null then return; end if;

  return query
  with people as (
    select p.id from public.profiles p
    where p.active and (
      (scope = 'me' and p.id = me.id)
      or (scope = 'department' and (me.role = 'admin'
            or (me.role = 'manager' and (p.department_id = me.department_id or p.manager_id = me.id))))
      or (scope = 'user' and p.id = target and (
            p.id = me.id or me.role = 'admin'
            or (me.role = 'manager' and (p.department_id = me.department_id or p.manager_id = me.id))))
    )
  )
  select
    pe.id,
    count(t.id)::int,
    count(t.id) filter (where t.status = 'completed')::int,
    count(t.id) filter (where t.status = 'in_progress')::int,
    count(t.id) filter (where t.status = 'on_hold')::int,
    count(t.id) filter (where t.status = 'not_started')::int,
    count(t.id) filter (where t.status <> 'completed' and t.due_date < current_date)::int,
    count(t.id) filter (where t.status = 'completed' and (t.due_date is null or t.completed_at::date <= t.due_date))::int,
    count(t.id) filter (where t.status = 'completed' and t.due_date is not null and t.completed_at::date > t.due_date)::int,
    round(avg(extract(epoch from (t.completed_at - t.created_at)) / 3600) filter (where t.status = 'completed'), 1),
    count(t.id) filter (where t.status = 'completed' and t.priority in ('high', 'urgent'))::int,
    (
      select coalesce(jsonb_agg(c order by w desc), '[]'::jsonb) from (
        select w, (select count(*) from public.tasks t2
                    where t2.assigned_to = pe.id and t2.status = 'completed'
                      and t2.completed_at >= date_trunc('week', now()) - (w || ' weeks')::interval
                      and t2.completed_at <  date_trunc('week', now()) - ((w - 1) || ' weeks')::interval) as c
        from generate_series(7, 0, -1) w
      ) s
    )
  from people pe
  left join public.tasks t on t.assigned_to = pe.id
  group by pe.id;
end $$;

-- Admin-only: set a new password for someone (and confirm their email,
-- so they can sign in straight away). Returns nothing; the admin's app
-- shows the password it generated once.
create or replace function public.admin_reset_password(p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions, auth as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can reset passwords.';
  end if;
  if p_password is null or char_length(p_password) < 8 then
    raise exception 'Use at least 8 characters.';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'Person not found.';
  end if;
  update auth.users
     set encrypted_password = crypt(p_password, gen_salt('bf')),
         email_confirmed_at = coalesce(email_confirmed_at, now()),
         updated_at = now()
   where id = p_user;
end $$;

revoke execute on function public.admin_reset_password(uuid, text) from public, anon;
grant execute on function public.admin_reset_password(uuid, text) to authenticated;
revoke execute on function public.apply_invite_manager() from public, anon;
grant execute on function public.kpi_stats(text, uuid) to authenticated;

-- =====================================================================
--  Status notifications for every change (same as migrations/005_status_notifications.sql)
-- =====================================================================
create or replace function public.notify_task_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  who text;
  label text;
begin
  select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = auth.uid();

  if tg_op = 'INSERT' then
    if new.assigned_to <> new.created_by then
      insert into public.notifications (user_id, task_id, type, message)
      values (new.assigned_to, new.id, 'assigned', coalesce(who, 'Someone') || ' assigned you "' || new.title || '"');
    end if;
    return new;
  end if;

  -- Status changed by someone other than the person who assigned it → tell them.
  if new.status is distinct from old.status and auth.uid() is not null and auth.uid() <> new.created_by then
    label := case new.status
      when 'completed'   then ' completed "' || new.title || '"'
      when 'on_hold'     then ' put "' || new.title || '" on hold'
      when 'in_progress' then ' started working on "' || new.title || '"' ||
                              case when old.status = 'on_hold' then ' again (resumed from on hold)'
                                   when old.status = 'completed' then ' again (reopened)' else '' end
      when 'not_started' then ' moved "' || new.title || '" back to not started'
    end;
    insert into public.notifications (user_id, task_id, type, message)
    values (new.created_by, new.id, new.status::text, coalesce(who, 'Someone') || label);
  end if;

  -- The assigner changed the status of a task they gave someone → tell the assignee.
  if new.status is distinct from old.status and auth.uid() = new.created_by and new.assigned_to <> new.created_by then
    insert into public.notifications (user_id, task_id, type, message)
    values (new.assigned_to, new.id, new.status::text,
            coalesce(who, 'Someone') || ' changed "' || new.title || '" to ' ||
            case new.status when 'completed' then 'Completed' when 'on_hold' then 'On hold'
                            when 'in_progress' then 'In progress' else 'Not started' end);
  end if;

  if new.assigned_to is distinct from old.assigned_to and new.assigned_to <> new.created_by then
    insert into public.notifications (user_id, task_id, type, message)
    values (new.assigned_to, new.id, 'assigned', coalesce(who, 'Someone') || ' assigned you "' || new.title || '"');
  end if;
  return new;
end $$;

revoke execute on function public.notify_task_change() from public, anon;


-- =====================================================================
--  006 · Platforms (e.g. Amazon, Custom, Other) per department
--  Each department has its own list. Its managers (and admins) add,
--  rename and remove options; tasks can carry one platform, which also
--  feeds the performance breakdown. RevOps starts with Amazon, Custom
--  and Other. Safe to run more than once. Included in schema.sql.
-- =====================================================================

create table if not exists public.platforms (
  id            uuid primary key default gen_random_uuid(),
  department_id uuid not null references public.departments(id) on delete cascade,
  name          text not null check (char_length(btrim(name)) between 1 and 60),
  archived      boolean not null default false,   -- removed, but kept for old tasks and reports
  created_by    uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now()
);
create unique index if not exists platforms_dept_name_uq on public.platforms (department_id, lower(name));

alter table public.tasks add column if not exists platform_id uuid references public.platforms(id) on delete set null;
create index if not exists tasks_platform_idx on public.tasks (platform_id);

-- Admins manage every department's list; a manager manages their own department's.
create or replace function public.can_manage_platforms(p_dept uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p
                 where p.id = auth.uid() and p.active
                   and (p.role = 'admin' or (p.role = 'manager' and p.department_id = p_dept)))
$$;

alter table public.platforms enable row level security;
drop policy if exists plat_read   on public.platforms;
drop policy if exists plat_insert on public.platforms;
drop policy if exists plat_update on public.platforms;
drop policy if exists plat_delete on public.platforms;
create policy plat_read   on public.platforms for select to authenticated using (public.my_role() is not null);
create policy plat_insert on public.platforms for insert to authenticated with check (public.can_manage_platforms(department_id));
create policy plat_update on public.platforms for update to authenticated
  using (public.can_manage_platforms(department_id)) with check (public.can_manage_platforms(department_id));
create policy plat_delete on public.platforms for delete to authenticated using (public.can_manage_platforms(department_id));
revoke all on public.platforms from anon;
grant select, insert, update, delete on public.platforms to authenticated;

-- Removing a platform: delete it if no task uses it, otherwise archive it
-- so old tasks and reports keep their label. Returns 'deleted' or 'archived'.
create or replace function public.remove_platform(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare d uuid;
begin
  select department_id into d from public.platforms where id = p_id;
  if d is null then raise exception 'Platform not found.'; end if;
  if not public.can_manage_platforms(d) then raise exception 'Only this department''s manager or an admin can remove its platforms.'; end if;
  if exists (select 1 from public.tasks where platform_id = p_id) then
    update public.platforms set archived = true where id = p_id;
    return 'archived';
  end if;
  delete from public.platforms where id = p_id;
  return 'deleted';
end $$;

-- Task guard, now also covering platform_id: assignees cannot change it,
-- and a task's platform must belong to the assignee's department.
create or replace function public.guard_task_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare plat public.platforms%rowtype;
begin
  if auth.uid() is null then                        -- SQL editor / server side
    new.updated_at := now();
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Members can only create tasks for themselves.';
    end if;
  else
    if auth.uid() <> old.created_by and not public.is_admin() then
      if new.title       is distinct from old.title
         or new.description is distinct from old.description
         or new.priority    is distinct from old.priority
         or new.due_date    is distinct from old.due_date
         or new.links       is distinct from old.links
         or new.platform_id is distinct from old.platform_id
         or new.assigned_to is distinct from old.assigned_to
         or new.created_by  is distinct from old.created_by then
        raise exception 'This task was assigned to you. You can only update its status.';
      end if;
    end if;
    if new.assigned_to is distinct from old.assigned_to
       and new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Only managers can assign tasks to other people.';
    end if;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;

  if new.platform_id is not null and (tg_op = 'INSERT'
       or new.platform_id is distinct from old.platform_id or new.assigned_to is distinct from old.assigned_to) then
    select * into plat from public.platforms where id = new.platform_id;
    if plat.id is null then raise exception 'That platform no longer exists.'; end if;
    if plat.archived and (tg_op = 'INSERT' or new.platform_id is distinct from old.platform_id) then
      raise exception 'The platform "%" was removed. Choose another one.', plat.name;
    end if;
    if plat.department_id is distinct from (select department_id from public.profiles where id = new.assigned_to) then
      raise exception 'The platform "%" belongs to another department than the assignee.', plat.name;
    end if;
  end if;

  new.updated_at := now();
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then
    new.completed_at := now();
  elsif new.status <> 'completed' then
    new.completed_at := null;
  end if;
  return new;
end $$;

-- Performance per platform for the same people kpi_stats() covers.
create or replace function public.kpi_platforms(scope text default 'me', target uuid default null)
returns table (
  user_id uuid, platform_id uuid, total int, completed int, open int,
  overdue_open int, completed_on_time int, completed_late int
)
language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles%rowtype;
begin
  select * into me from public.profiles where id = auth.uid() and active;
  if me.id is null then return; end if;

  return query
  with people as (
    select p.id from public.profiles p
    where p.active and (
      (scope = 'me' and p.id = me.id)
      or (scope = 'department' and (me.role = 'admin'
            or (me.role = 'manager' and (p.department_id = me.department_id or p.manager_id = me.id))))
      or (scope = 'user' and p.id = target and (
            p.id = me.id or me.role = 'admin'
            or (me.role = 'manager' and (p.department_id = me.department_id or p.manager_id = me.id))))
    )
  )
  select t.assigned_to, t.platform_id,
    count(*)::int,
    count(*) filter (where t.status = 'completed')::int,
    count(*) filter (where t.status <> 'completed')::int,
    count(*) filter (where t.status <> 'completed' and t.due_date < current_date)::int,
    count(*) filter (where t.status = 'completed' and (t.due_date is null or t.completed_at::date <= t.due_date))::int,
    count(*) filter (where t.status = 'completed' and t.due_date is not null and t.completed_at::date > t.due_date)::int
  from public.tasks t join people pe on pe.id = t.assigned_to
  group by t.assigned_to, t.platform_id;
end $$;

revoke execute on function public.can_manage_platforms(uuid), public.remove_platform(uuid), public.kpi_platforms(text, uuid) from public, anon;
grant execute on function public.can_manage_platforms(uuid), public.remove_platform(uuid), public.kpi_platforms(text, uuid) to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.platforms;
exception when duplicate_object then null; end $$;

-- Starting list for RevOps (matched by name, so it also works if the
-- department is called "Rev Ops" or "Revenue Operations").
insert into public.platforms (department_id, name, created_by)
select d.id, v.name, null
from public.departments d
cross join (values ('Amazon'), ('Custom'), ('Other')) as v(name)
where lower(replace(d.name, ' ', '')) in ('revops', 'revenueoperations')
on conflict do nothing;


-- =====================================================================
--  007 · Personal to-do list and notes
--  Private to each person: nobody else (not even admins) can read them.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

create table if not exists public.todos (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  title      text not null check (char_length(btrim(title)) between 1 and 300),
  done       boolean not null default false,
  position   double precision not null default extract(epoch from now()),
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
create index if not exists todos_user_idx on public.todos (user_id, position);

create table if not exists public.notes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  title      text not null default '' check (char_length(title) <= 200),
  body       text not null default '' check (char_length(body) <= 50000),
  pinned     boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists notes_user_idx on public.notes (user_id, updated_at desc);

-- Owner is always the signed-in person; timestamps are set by the database.
create or replace function public.stamp_personal_row() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then new.user_id := coalesce(old.user_id, auth.uid()); end if;
  if tg_table_name = 'todos' then
    if new.done and (tg_op = 'INSERT' or not old.done) then new.done_at := now();
    elsif not new.done then new.done_at := null; end if;
  else
    new.updated_at := now();
  end if;
  return new;
end $$;
drop trigger if exists todos_stamp on public.todos;
create trigger todos_stamp before insert or update on public.todos for each row execute function public.stamp_personal_row();
drop trigger if exists notes_stamp on public.notes;
create trigger notes_stamp before insert or update on public.notes for each row execute function public.stamp_personal_row();

alter table public.todos enable row level security;
alter table public.notes enable row level security;
drop policy if exists todos_own on public.todos;
drop policy if exists notes_own on public.notes;
create policy todos_own on public.todos for all to authenticated
  using (user_id = auth.uid() and public.my_role() is not null) with check (user_id = auth.uid() and public.my_role() is not null);
create policy notes_own on public.notes for all to authenticated
  using (user_id = auth.uid() and public.my_role() is not null) with check (user_id = auth.uid() and public.my_role() is not null);
revoke all on public.todos, public.notes from anon;
grant select, insert, update, delete on public.todos, public.notes to authenticated;
revoke execute on function public.stamp_personal_row() from public, anon;


-- =====================================================================
--  008 · Admins can delete a user
--  Removes their login (they can never sign in again), hands their open
--  tasks to someone else (or deletes them), and keeps a "(deleted)"
--  placeholder so completed work, remarks and history stay readable.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

alter table public.profiles add column if not exists deleted_at timestamptz;

-- Let the profile outlive the login it came from: drop the
-- profiles.id -> auth.users foreign key (whatever its name is).
do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.profiles'::regclass and contype = 'f'
             and confrelid = 'auth.users'::regclass loop
    execute format('alter table public.profiles drop constraint %I', c.conname);
  end loop;
end $$;

-- p_reassign_to: who gets their open tasks. NULL deletes those open tasks.
-- Returns how many open tasks were moved or deleted.
create or replace function public.admin_delete_user(p_user uuid, p_reassign_to uuid default null)
returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  target public.profiles%rowtype;
  heir   public.profiles%rowtype;
  n int := 0;
begin
  if not public.is_admin() then raise exception 'Only an admin can delete users.'; end if;
  if p_user = auth.uid() then raise exception 'You cannot delete your own account.'; end if;
  select * into target from public.profiles where id = p_user;
  if target.id is null or target.deleted_at is not null then raise exception 'User not found.'; end if;
  if target.role = 'admin' and not exists (
       select 1 from public.profiles where role = 'admin' and active and deleted_at is null and id <> p_user) then
    raise exception 'You cannot delete the last admin.';
  end if;

  if p_reassign_to is not null then
    select * into heir from public.profiles where id = p_reassign_to and active and deleted_at is null;
    if heir.id is null or heir.id = p_user then raise exception 'Choose an active person to take over their open tasks.'; end if;
    -- Keep the platform only if it belongs to the new person's department.
    update public.tasks t set
      assigned_to = heir.id,
      platform_id = case when exists (select 1 from public.platforms pl where pl.id = t.platform_id and pl.department_id = heir.department_id)
                         then t.platform_id else null end
    where t.assigned_to = p_user and t.status <> 'completed';
    get diagnostics n = row_count;
  else
    delete from public.tasks where assigned_to = p_user and status <> 'completed';
    get diagnostics n = row_count;
  end if;

  -- Private data and things that would let them back in.
  delete from public.todos where user_id = p_user;
  delete from public.notes where user_id = p_user;
  delete from public.notifications where user_id = p_user;
  delete from public.invitations where lower(email) = lower(target.email);
  update public.profiles set manager_id = null where manager_id = p_user;

  -- Placeholder that keeps history readable.
  update public.profiles set
    full_name  = coalesce(nullif(target.full_name, ''), split_part(target.email, '@', 1)) || ' (deleted)',
    email      = 'deleted+' || target.id || '@deleted.invalid',
    title      = '',
    role       = 'member',
    active     = false,
    department_id = null, team_id = null, manager_id = null,
    deleted_at = now()
  where id = p_user;

  -- Remove the login itself (Supabase also removes its sessions and identities).
  delete from auth.users where id = p_user;
  return n;
end $$;

revoke execute on function public.admin_delete_user(uuid, uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid, uuid) to authenticated;


-- =====================================================================
--  009 · Reminders and a due time on tasks
--  Anyone who can see a task can set reminders for themselves; the
--  person who created a task can also remind the assignee. Reminders
--  arrive as notifications (with sound and a desktop alert).
--  With pg_cron (available on Supabase) they also fire while nobody has
--  the app open, so they are waiting in the bell next time. Without it
--  they fire whenever the app is open.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

alter table public.tasks add column if not exists due_time text
  check (due_time is null or due_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

create table if not exists public.reminders (
  id             uuid primary key default gen_random_uuid(),
  task_id        uuid not null references public.tasks(id) on delete cascade,
  user_id        uuid not null default auth.uid() references public.profiles(id) on delete cascade,  -- who is reminded
  created_by     uuid not null default auth.uid() references public.profiles(id) on delete cascade,  -- who set it
  remind_at      timestamptz not null,
  offset_minutes int check (offset_minutes is null or offset_minutes >= 0),  -- minutes before the due time; null = custom time
  sent_at        timestamptz,
  created_at     timestamptz not null default now()
);
create index if not exists reminders_due_idx  on public.reminders (remind_at) where sent_at is null;
create index if not exists reminders_task_idx on public.reminders (task_id);
create index if not exists reminders_user_idx on public.reminders (user_id);

create or replace function public.guard_reminder() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.tasks%rowtype;
begin
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.sent_at := null;
  else
    new.created_by := old.created_by; new.task_id := old.task_id; new.user_id := old.user_id;
    if new.remind_at is distinct from old.remind_at then new.sent_at := null; end if;
  end if;
  select * into t from public.tasks where id = new.task_id;
  if t.id is null or not public.can_see_task(t.id) then raise exception 'Task not found.'; end if;
  if new.user_id <> auth.uid()
     and not (t.created_by = auth.uid() and new.user_id = t.assigned_to)
     and not public.is_admin() then
    raise exception 'You can only set reminders for yourself, or for the person you assigned the task to.';
  end if;
  return new;
end $$;
drop trigger if exists reminders_guard on public.reminders;
create trigger reminders_guard before insert or update on public.reminders
  for each row execute function public.guard_reminder();

alter table public.reminders enable row level security;
drop policy if exists rem_read   on public.reminders;
drop policy if exists rem_insert on public.reminders;
drop policy if exists rem_update on public.reminders;
drop policy if exists rem_delete on public.reminders;
create policy rem_read   on public.reminders for select to authenticated using (user_id = auth.uid() or created_by = auth.uid());
create policy rem_insert on public.reminders for insert to authenticated with check (public.my_role() is not null);
create policy rem_update on public.reminders for update to authenticated
  using (user_id = auth.uid() or created_by = auth.uid()) with check (user_id = auth.uid() or created_by = auth.uid());
create policy rem_delete on public.reminders for delete to authenticated using (user_id = auth.uid() or created_by = auth.uid());
revoke all on public.reminders from anon;
grant select, insert, update, delete on public.reminders to authenticated;

-- Turn due reminders into notifications. p_user = null handles everyone
-- (used by the scheduler); otherwise only that person's reminders.
create or replace function public.fire_reminders_for(p_user uuid) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; msg text;
begin
  for r in
    select rm.id, rm.user_id, rm.offset_minutes, t.id as task_id, t.title, t.status
    from public.reminders rm join public.tasks t on t.id = rm.task_id
    where rm.sent_at is null and rm.remind_at <= now() and (p_user is null or rm.user_id = p_user)
    order by rm.remind_at
    for update of rm skip locked
  loop
    update public.reminders set sent_at = now() where id = r.id;
    continue when r.status = 'completed';
    msg := '"' || r.title || '" ' || case
      when r.offset_minutes = 0 then 'is due now'
      when r.offset_minutes = 5 then 'is due in 5 minutes'
      when r.offset_minutes = 15 then 'is due in 15 minutes'
      when r.offset_minutes = 30 then 'is due in 30 minutes'
      when r.offset_minutes = 60 then 'is due in 1 hour'
      when r.offset_minutes = 120 then 'is due in 2 hours'
      when r.offset_minutes = 1440 then 'is due tomorrow at this time'
      when r.offset_minutes is not null then 'is coming up'
      else '· reminder' end;
    insert into public.notifications (user_id, task_id, type, message) values (r.user_id, r.task_id, 'reminder', msg);
    n := n + 1;
  end loop;
  return n;
end $$;
create or replace function public.fire_due_reminders() returns int
language sql security definer set search_path = public as $$ select public.fire_reminders_for(null) $$;
-- What the app calls while it is open: only your own reminders.
create or replace function public.fire_my_reminders() returns int
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return 0; end if;
  return public.fire_reminders_for(auth.uid());
end $$;

revoke execute on function public.guard_reminder(), public.fire_reminders_for(uuid), public.fire_due_reminders(), public.fire_my_reminders() from public, anon, authenticated;
grant execute on function public.fire_my_reminders() to authenticated;

-- Run every minute in the background (Supabase includes pg_cron).
do $$
begin
  create extension if not exists pg_cron;
  if exists (select 1 from cron.job where jobname = 'taskflow-reminders') then
    perform cron.unschedule('taskflow-reminders');
  end if;
  perform cron.schedule('taskflow-reminders', '* * * * *', 'select public.fire_due_reminders()');
exception when others then
  raise notice 'pg_cron is not available (%); reminders will fire while the app is open.', sqlerrm;
end $$;

-- Task guard, now also covering due_time (assignees can't change it).
create or replace function public.guard_task_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare plat public.platforms%rowtype;
begin
  if auth.uid() is null then                        -- SQL editor / server side
    new.updated_at := now();
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Members can only create tasks for themselves.';
    end if;
  else
    if auth.uid() <> old.created_by and not public.is_admin() then
      if new.title       is distinct from old.title
         or new.description is distinct from old.description
         or new.priority    is distinct from old.priority
         or new.due_date    is distinct from old.due_date
         or new.links       is distinct from old.links
         or new.platform_id is distinct from old.platform_id
         or new.due_time    is distinct from old.due_time
         or new.assigned_to is distinct from old.assigned_to
         or new.created_by  is distinct from old.created_by then
        raise exception 'This task was assigned to you. You can only update its status.';
      end if;
    end if;
    if new.assigned_to is distinct from old.assigned_to
       and new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Only managers can assign tasks to other people.';
    end if;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;

  if new.platform_id is not null and (tg_op = 'INSERT'
       or new.platform_id is distinct from old.platform_id or new.assigned_to is distinct from old.assigned_to) then
    select * into plat from public.platforms where id = new.platform_id;
    if plat.id is null then raise exception 'That platform no longer exists.'; end if;
    if plat.archived and (tg_op = 'INSERT' or new.platform_id is distinct from old.platform_id) then
      raise exception 'The platform "%" was removed. Choose another one.', plat.name;
    end if;
    if plat.department_id is distinct from (select department_id from public.profiles where id = new.assigned_to) then
      raise exception 'The platform "%" belongs to another department than the assignee.', plat.name;
    end if;
  end if;

  new.updated_at := now();
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then
    new.completed_at := now();
  elsif new.status <> 'completed' then
    new.completed_at := null;
  end if;
  return new;
end $$;


-- =====================================================================
--  010 · To-do: Pending tab with a reason, and to-dos linked to tasks
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

alter table public.todos add column if not exists pending      boolean not null default false;
alter table public.todos add column if not exists pending_note text not null default '' check (char_length(pending_note) <= 1000);
alter table public.todos add column if not exists pending_at   timestamptz;
alter table public.todos add column if not exists task_id      uuid references public.tasks(id) on delete set null;
create index if not exists todos_task_idx on public.todos (task_id);

-- =====================================================================
--  011 · Create logins without email (no Supabase email limit)
--  "Activate now" used to go through Supabase sign-up, which sends a
--  confirmation email and hits Supabase's hourly email limit. This
--  function creates the login directly inside the database, already
--  confirmed, so no email is sent and there is no limit.
--  The login page is unchanged: only invited emails can ever get an
--  account (handle_new_user still enforces that), and only an admin, or
--  the manager who sent the invitation, can call this.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

create or replace function public.admin_create_login(p_email text, p_password text, p_full_name text default '')
returns uuid
language plpgsql security definer set search_path = public, extensions, auth as $$
declare
  inv public.invitations%rowtype;
  v_email text := lower(trim(p_email));
  v_id uuid := gen_random_uuid();
begin
  if auth.uid() is null or public.my_role() is null then
    raise exception 'Please sign in again.';
  end if;
  select * into inv from public.invitations where email = v_email;
  if inv.email is null then
    raise exception 'This email has not been invited yet. Invite them first.';
  end if;
  if not (public.is_admin() or (public.my_role() = 'manager' and inv.invited_by = auth.uid())) then
    raise exception 'Only an admin, or the manager who invited this person, can activate their account.';
  end if;
  if inv.accepted_at is not null or exists (select 1 from auth.users where lower(email) = v_email) then
    raise exception 'An account with this email already exists.';
  end if;
  if p_password is null or char_length(p_password) < 8 then
    raise exception 'Use at least 8 characters.';
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change
  ) values (
    '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
    crypt(p_password, gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    jsonb_build_object('full_name', coalesce(nullif(p_full_name, ''), inv.full_name, '')),
    now(), now(), '', '', '', ''
  );  -- the on_auth_user_created trigger creates the profile from the invitation

  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_id, v_id::text,
          jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
          'email', now(), now(), now());
  return v_id;
end $$;

revoke execute on function public.admin_create_login(text, text, text) from public, anon;
grant execute on function public.admin_create_login(text, text, text) to authenticated;

-- =====================================================================
--  012 · Who can see whose performance (KPI)
--  * Admins see everyone.
--  * Everyone sees their own.
--  * A manager sees team members only (never other managers or admins):
--      - people who report to them (Reports to = this manager), and
--      - team members in their own department and team who don't report
--        to a different manager.
--  Enforced inside the database, so the app can't show more than this.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

create or replace function public.can_view_kpi(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.profiles me join public.profiles p on p.id = p_user
    where me.id = auth.uid() and me.active
      and (
        p.id = me.id
        or me.role = 'admin'
        or (me.role = 'manager' and p.role = 'member' and (
              p.manager_id = me.id
              or (p.manager_id is null
                  and me.department_id is not null and p.department_id = me.department_id
                  and (me.team_id is null or p.team_id = me.team_id))))
      )
  )
$$;

create or replace function public.kpi_stats(scope text default 'me', target uuid default null)
returns table (
  user_id uuid, total int, completed int, in_progress int, on_hold int, not_started int,
  overdue_open int, completed_on_time int, completed_late int,
  avg_completion_hours numeric, high_priority_completed int, weekly jsonb
)
language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles%rowtype;
begin
  select * into me from public.profiles where id = auth.uid() and active;
  if me.id is null then return; end if;

  return query
  with people as (
    select p.id from public.profiles p
    where p.active and (
      (scope = 'me' and p.id = me.id)
      or (scope = 'department' and me.role in ('admin', 'manager') and public.can_view_kpi(p.id))
      or (scope = 'user' and p.id = target and public.can_view_kpi(p.id))
    )
  )
  select
    pe.id,
    count(t.id)::int,
    count(t.id) filter (where t.status = 'completed')::int,
    count(t.id) filter (where t.status = 'in_progress')::int,
    count(t.id) filter (where t.status = 'on_hold')::int,
    count(t.id) filter (where t.status = 'not_started')::int,
    count(t.id) filter (where t.status <> 'completed' and t.due_date < current_date)::int,
    count(t.id) filter (where t.status = 'completed' and (t.due_date is null or t.completed_at::date <= t.due_date))::int,
    count(t.id) filter (where t.status = 'completed' and t.due_date is not null and t.completed_at::date > t.due_date)::int,
    round(avg(extract(epoch from (t.completed_at - t.created_at)) / 3600) filter (where t.status = 'completed'), 1),
    count(t.id) filter (where t.status = 'completed' and t.priority in ('high', 'urgent'))::int,
    (
      select coalesce(jsonb_agg(c order by w desc), '[]'::jsonb) from (
        select w, (select count(*) from public.tasks t2
                    where t2.assigned_to = pe.id and t2.status = 'completed'
                      and t2.completed_at >= date_trunc('week', now()) - (w || ' weeks')::interval
                      and t2.completed_at <  date_trunc('week', now()) - ((w - 1) || ' weeks')::interval) as c
        from generate_series(7, 0, -1) w
      ) s
    )
  from people pe
  left join public.tasks t on t.assigned_to = pe.id
  group by pe.id;
end $$;

create or replace function public.kpi_platforms(scope text default 'me', target uuid default null)
returns table (
  user_id uuid, platform_id uuid, total int, completed int, open int,
  overdue_open int, completed_on_time int, completed_late int
)
language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles%rowtype;
begin
  select * into me from public.profiles where id = auth.uid() and active;
  if me.id is null then return; end if;

  return query
  with people as (
    select p.id from public.profiles p
    where p.active and (
      (scope = 'me' and p.id = me.id)
      or (scope = 'department' and me.role in ('admin', 'manager') and public.can_view_kpi(p.id))
      or (scope = 'user' and p.id = target and public.can_view_kpi(p.id))
    )
  )
  select t.assigned_to, t.platform_id,
    count(*)::int,
    count(*) filter (where t.status = 'completed')::int,
    count(*) filter (where t.status <> 'completed')::int,
    count(*) filter (where t.status <> 'completed' and t.due_date < current_date)::int,
    count(*) filter (where t.status = 'completed' and (t.due_date is null or t.completed_at::date <= t.due_date))::int,
    count(*) filter (where t.status = 'completed' and t.due_date is not null and t.completed_at::date > t.due_date)::int
  from public.tasks t join people pe on pe.id = t.assigned_to
  group by t.assigned_to, t.platform_id;
end $$;

revoke execute on function public.can_view_kpi(uuid), public.kpi_stats(text, uuid), public.kpi_platforms(text, uuid) from public, anon;
grant execute on function public.can_view_kpi(uuid), public.kpi_stats(text, uuid), public.kpi_platforms(text, uuid) to authenticated;

-- =====================================================================
--  013 · Temporary passwords
--  When an admin sets a password for someone (Activate account or Reset
--  password), it counts as temporary: the next time that person signs in
--  the app asks them to choose their own. They can also change it any
--  time from their profile. Safe to run more than once. Included in
--  schema.sql.
-- =====================================================================

alter table public.profiles add column if not exists must_change_password boolean not null default false;

create or replace function public.admin_reset_password(p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions, auth as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can reset passwords.';
  end if;
  if p_password is null or char_length(p_password) < 8 then
    raise exception 'Use at least 8 characters.';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'Person not found.';
  end if;
  update auth.users
     set encrypted_password = crypt(p_password, gen_salt('bf')),
         email_confirmed_at = coalesce(email_confirmed_at, now()),
         updated_at = now()
   where id = p_user;
  update public.profiles set must_change_password = (p_user <> auth.uid()) where id = p_user;
end $$;

create or replace function public.admin_create_login(p_email text, p_password text, p_full_name text default '')
returns uuid
language plpgsql security definer set search_path = public, extensions, auth as $$
declare
  inv public.invitations%rowtype;
  v_email text := lower(trim(p_email));
  v_id uuid := gen_random_uuid();
begin
  if auth.uid() is null or public.my_role() is null then
    raise exception 'Please sign in again.';
  end if;
  select * into inv from public.invitations where email = v_email;
  if inv.email is null then
    raise exception 'This email has not been invited yet. Invite them first.';
  end if;
  if not (public.is_admin() or (public.my_role() = 'manager' and inv.invited_by = auth.uid())) then
    raise exception 'Only an admin, or the manager who invited this person, can activate their account.';
  end if;
  if inv.accepted_at is not null or exists (select 1 from auth.users where lower(email) = v_email) then
    raise exception 'An account with this email already exists.';
  end if;
  if p_password is null or char_length(p_password) < 8 then
    raise exception 'Use at least 8 characters.';
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change
  ) values (
    '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
    crypt(p_password, gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    jsonb_build_object('full_name', coalesce(nullif(p_full_name, ''), inv.full_name, '')),
    now(), now(), '', '', '', ''
  );  -- the on_auth_user_created trigger creates the profile from the invitation

  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_id, v_id::text,
          jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
          'email', now(), now(), now());
  update public.profiles set must_change_password = true where id = v_id;
  return v_id;
end $$;


revoke execute on function public.admin_reset_password(uuid, text), public.admin_create_login(text, text, text) from public, anon;
grant execute on function public.admin_reset_password(uuid, text), public.admin_create_login(text, text, text) to authenticated;

-- =====================================================================
--  014 · Repair function permissions
--  Fixes "permission denied for function is_admin" (or my_role,
--  can_see_task, ...). The app's security rules call these small helper
--  functions to check who you are, so signed-in users must be allowed to
--  run them. If that permission gets removed (for example by following a
--  Supabase "Security Advisor" suggestion), every page that checks your
--  role fails. This puts the permissions back exactly as TaskFlow needs:
--  signed-in users can run them, signed-out visitors cannot.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

-- Helpers used inside the security rules (row level security policies).
grant execute on function
  public.my_role(), public.my_department(), public.is_admin(), public.is_manager_or_admin(),
  public.can_see_task(uuid), public.is_tagged_on(uuid), public.can_manage_platforms(uuid)
to authenticated;

-- Actions the app calls directly. Each one checks permissions itself.
grant execute on function
  public.kpi_stats(text, uuid), public.kpi_platforms(text, uuid), public.remove_platform(uuid),
  public.admin_reset_password(uuid, text), public.admin_delete_user(uuid, uuid), public.fire_my_reminders()
to authenticated;

do $$ begin
  grant execute on function public.can_view_kpi(uuid) to authenticated;          -- 012
exception when undefined_function then null; end $$;
do $$ begin
  grant execute on function public.admin_create_login(text, text, text) to authenticated;  -- 011 / 013
exception when undefined_function then null; end $$;

-- Signed-out visitors still can't run anything.
revoke execute on all functions in schema public from anon;

-- =====================================================================
--  015 · To-do lists and repeating tasks
--  * To-do lists: make several named lists (like Google Tasks). Private
--    to each person, like the rest of To-do.
--  * Repeating tasks: a task can repeat every day, every weekday, every
--    week or every month. When it is completed, the database creates the
--    next one (same title, details, person, platform and reminders) with
--    the next due date.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

-- ---------- to-do lists ----------
create table if not exists public.todo_lists (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 80),
  position   double precision not null default extract(epoch from now()),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists todo_lists_user_idx on public.todo_lists (user_id, position);
alter table public.todos add column if not exists list_id uuid references public.todo_lists(id) on delete cascade;
create index if not exists todos_list_idx on public.todos (list_id);

drop trigger if exists todo_lists_stamp on public.todo_lists;
create trigger todo_lists_stamp before insert or update on public.todo_lists for each row execute function public.stamp_personal_row();

-- A to-do can only go into one of your own lists.
create or replace function public.check_todo_list() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.list_id is not null and not exists (select 1 from public.todo_lists l where l.id = new.list_id and l.user_id = new.user_id) then
    raise exception 'List not found.';
  end if;
  return new;
end $$;
drop trigger if exists todos_check_list on public.todos;
create trigger todos_check_list before insert or update of list_id on public.todos for each row execute function public.check_todo_list();

alter table public.todo_lists enable row level security;
drop policy if exists todo_lists_own on public.todo_lists;
create policy todo_lists_own on public.todo_lists for all to authenticated
  using (user_id = auth.uid() and public.my_role() is not null) with check (user_id = auth.uid() and public.my_role() is not null);
revoke all on public.todo_lists from anon;
grant select, insert, update, delete on public.todo_lists to authenticated;
revoke execute on function public.check_todo_list() from public, anon, authenticated;

-- ---------- repeating tasks ----------
alter table public.tasks add column if not exists repeat text check (repeat is null or repeat in ('daily', 'weekdays', 'weekly', 'monthly'));
alter table public.tasks add column if not exists repeat_parent uuid references public.tasks(id) on delete set null;
alter table public.tasks add column if not exists repeat_spawned boolean not null default false;

-- Only the person who created a task (or an admin) can change how it repeats.
create or replace function public.guard_task_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare plat public.platforms%rowtype;
begin
  -- SQL editor / server side, or the next copy of a repeating task (made by the database itself)
  if auth.uid() is null or current_setting('taskflow.spawn', true) = '1' then
    new.updated_at := now();
    if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then new.completed_at := now(); end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Members can only create tasks for themselves.';
    end if;
  else
    if auth.uid() <> old.created_by and not public.is_admin() then
      if new.title       is distinct from old.title
         or new.description is distinct from old.description
         or new.priority    is distinct from old.priority
         or new.due_date    is distinct from old.due_date
         or new.links       is distinct from old.links
         or new.platform_id is distinct from old.platform_id
         or new.due_time    is distinct from old.due_time
         or new.repeat      is distinct from old.repeat
         or new.assigned_to is distinct from old.assigned_to
         or new.created_by  is distinct from old.created_by then
        raise exception 'This task was assigned to you. You can only update its status.';
      end if;
    end if;
    if new.assigned_to is distinct from old.assigned_to
       and new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Only managers can assign tasks to other people.';
    end if;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;

  if new.platform_id is not null and (tg_op = 'INSERT'
       or new.platform_id is distinct from old.platform_id or new.assigned_to is distinct from old.assigned_to) then
    select * into plat from public.platforms where id = new.platform_id;
    if plat.id is null then raise exception 'That platform no longer exists.'; end if;
    if plat.archived and (tg_op = 'INSERT' or new.platform_id is distinct from old.platform_id) then
      raise exception 'The platform "%" was removed. Choose another one.', plat.name;
    end if;
    if plat.department_id is distinct from (select department_id from public.profiles where id = new.assigned_to) then
      raise exception 'The platform "%" belongs to another department than the assignee.', plat.name;
    end if;
  end if;

  new.updated_at := now();
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then
    new.completed_at := now();
  elsif new.status <> 'completed' then
    new.completed_at := null;
  end if;
  return new;
end $$;

create or replace function public.guard_reminder() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.tasks%rowtype;
begin
  if auth.uid() is null or current_setting('taskflow.spawn', true) = '1' then return new; end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.sent_at := null;
  else
    new.created_by := old.created_by; new.task_id := old.task_id; new.user_id := old.user_id;
    if new.remind_at is distinct from old.remind_at then new.sent_at := null; end if;
  end if;
  select * into t from public.tasks where id = new.task_id;
  if t.id is null or not public.can_see_task(t.id) then raise exception 'Task not found.'; end if;
  if new.user_id <> auth.uid()
     and not (t.created_by = auth.uid() and new.user_id = t.assigned_to)
     and not public.is_admin() then
    raise exception 'You can only set reminders for yourself, or for the person you assigned the task to.';
  end if;
  return new;
end $$;

-- When a repeating task is completed, create the next one.
create or replace function public.spawn_next_occurrence() returns trigger
language plpgsql security definer set search_path = public as $$
declare base date; nxt date; new_id uuid;
begin
  if new.repeat is null or new.status <> 'completed' or old.status = 'completed' or new.repeat_spawned then return null; end if;
  base := coalesce(new.due_date, current_date);
  nxt := base;
  loop  -- next date after today, so a late completion doesn't create an already-overdue copy
    nxt := case new.repeat
      when 'daily' then nxt + 1
      when 'weekdays' then nxt + case extract(isodow from nxt)::int when 5 then 3 when 6 then 2 else 1 end
      when 'weekly' then nxt + 7
      else (nxt + interval '1 month')::date end;
    exit when nxt > current_date;
  end loop;

  perform set_config('taskflow.spawn', '1', true);
  insert into public.tasks (title, description, priority, due_date, due_time, links, platform_id, created_by, assigned_to, repeat, repeat_parent)
  values (new.title, new.description, new.priority, case when new.due_date is null then null else nxt end, new.due_time, new.links,
          new.platform_id, new.created_by, new.assigned_to, new.repeat, coalesce(new.repeat_parent, new.id))
  returning id into new_id;
  update public.tasks set repeat_spawned = true where id = new.id;
  -- Carry over reminders that count back from the due time, shifted to the new date.
  if new.due_date is not null and to_regclass('public.reminders') is not null then
    insert into public.reminders (task_id, user_id, created_by, remind_at, offset_minutes)
    select new_id, rm.user_id, rm.created_by, rm.remind_at + (nxt - new.due_date) * interval '1 day', rm.offset_minutes
    from public.reminders rm where rm.task_id = new.id and rm.offset_minutes is not null;
  end if;
  perform set_config('taskflow.spawn', '', true);
  return null;
end $$;
drop trigger if exists tasks_repeat on public.tasks;
create trigger tasks_repeat after update of status on public.tasks
  for each row execute function public.spawn_next_occurrence();
revoke execute on function public.spawn_next_occurrence() from public, anon, authenticated;

-- =====================================================================
--  016 · Admin settings, start dates and bulk import from a sheet
--  * app_settings: switches that only admins can change (Settings page).
--      bulk_import  {"enabled": true, "who": "managers"}  who = admins | managers | everyone
--      list_view    {"enabled": true}
--  * tasks.start_date: the day work is planned to start (from the sheet).
--  * tasks.imported: marks tasks that came from a bulk import.
--  * import_tasks(rows): creates many tasks in one go. Completed rows keep
--    the dates from the sheet (so old work counts on time in KPIs), and
--    each person gets one "N tasks imported" alert instead of one per row.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

-- ---------- settings ----------
create table if not exists public.app_settings (
  key        text primary key,
  value      jsonb not null default '{}'::jsonb,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
drop policy if exists settings_read  on public.app_settings;
drop policy if exists settings_write on public.app_settings;
create policy settings_read on public.app_settings for select to authenticated using (public.my_role() is not null);
create policy settings_write on public.app_settings for all to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.app_settings from anon;
grant select, insert, update, delete on public.app_settings to authenticated;

create or replace function public.stamp_setting() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists app_settings_stamp on public.app_settings;
create trigger app_settings_stamp before insert or update on public.app_settings for each row execute function public.stamp_setting();
revoke execute on function public.stamp_setting() from public, anon, authenticated;

insert into public.app_settings (key, value) values
  ('bulk_import', '{"enabled": true, "who": "managers"}'),
  ('list_view', '{"enabled": true}')
on conflict (key) do nothing;

-- Can the signed-in person use bulk import right now?
create or replace function public.can_bulk_import() returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() is not null
     and coalesce((select (value->>'enabled')::boolean from public.app_settings where key = 'bulk_import'), true)
     and case coalesce((select value->>'who' from public.app_settings where key = 'bulk_import'), 'managers')
           when 'admins' then public.is_admin()
           when 'everyone' then true
           else public.is_manager_or_admin() end
$$;
grant execute on function public.can_bulk_import() to authenticated;

-- ---------- new task columns ----------
alter table public.tasks add column if not exists start_date date;
alter table public.tasks add column if not exists imported boolean not null default false;

-- ---------- bulk import ----------
-- rows: [{ title, description, status, priority, start_date, due_date, assigned_to,
--          platform_id | platform_name, remark }]
-- platform_name is matched (case-insensitive) in the assignee's department and
-- created there when missing (only managers of that department and admins).
create or replace function public.import_tasks(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  my_name text;
  r jsonb;
  v_title text; v_status task_status; v_prio task_priority; v_start date; v_due date; v_to uuid;
  v_plat uuid; v_pname text; v_dept uuid; v_remark text; v_done timestamptz; v_created timestamptz;
  new_id uuid; ids uuid[] := '{}'; made_plats int := 0; n int := 0; i int := 0;
  who_cnt record;
begin
  if me is null then raise exception 'Sign in first.'; end if;
  if not public.can_bulk_import() then raise exception 'Bulk import is turned off for you. Ask an admin to enable it in Settings.'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'Nothing to import.'; end if;
  if jsonb_array_length(p_rows) > 500 then raise exception 'Import up to 500 rows at a time.'; end if;
  select coalesce(nullif(full_name, ''), email) into my_name from public.profiles where id = me;

  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_title := left(btrim(coalesce(r->>'title', '')), 200);
    if v_title = '' then raise exception 'Row %: the task name is empty.', i; end if;
    v_status := coalesce(nullif(r->>'status', ''), 'not_started')::task_status;
    v_prio := coalesce(nullif(r->>'priority', ''), 'medium')::task_priority;
    v_start := nullif(r->>'start_date', '')::date;
    v_due := nullif(r->>'due_date', '')::date;
    v_to := coalesce(nullif(r->>'assigned_to', '')::uuid, me);
    if not exists (select 1 from public.profiles where id = v_to and active) then raise exception 'Row %: that person is not active.', i; end if;
    if v_to <> me and not public.is_manager_or_admin() then raise exception 'Team members can only import tasks for themselves.'; end if;
    select department_id into v_dept from public.profiles where id = v_to;

    -- platform: an id, or a name to find / create in the assignee's department
    v_plat := nullif(r->>'platform_id', '')::uuid;
    v_pname := left(btrim(coalesce(r->>'platform_name', '')), 60);
    if v_plat is null and v_pname <> '' and v_dept is not null then
      select id into v_plat from public.platforms where department_id = v_dept and lower(name) = lower(v_pname) order by archived limit 1;
      if v_plat is not null then
        if (select archived from public.platforms where id = v_plat) then
          if not public.can_manage_platforms(v_dept) then raise exception 'Row %: the platform "%" was removed.', i, v_pname; end if;
          update public.platforms set archived = false where id = v_plat;
        end if;
      else
        if not public.can_manage_platforms(v_dept) then raise exception 'Row %: only the department manager or an admin can add the platform "%".', i, v_pname; end if;
        insert into public.platforms (department_id, name, created_by) values (v_dept, v_pname, me) returning id into v_plat;
        made_plats := made_plats + 1;
      end if;
    end if;

    -- Dates from the sheet: completed work keeps its real dates.
    v_done := case when v_status = 'completed'
                then coalesce(v_due, v_start, current_date)::timestamp + interval '12 hours' end;
    if v_done > now() then v_done := now(); end if;
    v_created := least(now(), coalesce(v_start::timestamp + interval '10 hours', v_done, now()));
    if v_done is not null and v_created > v_done then v_created := v_done; end if;

    insert into public.tasks (title, description, status, priority, start_date, due_date, assigned_to, platform_id, imported)
    values (v_title, left(coalesce(r->>'description', ''), 5000), v_status, v_prio, v_start, v_due, v_to, v_plat, true)
    returning id into new_id;
    -- Put the real dates back (the triggers stamp "now" on insert).
    perform set_config('taskflow.spawn', '1', true);
    update public.tasks set created_at = v_created,
           started_at = case when v_status in ('in_progress', 'completed') then coalesce(v_start::timestamp + interval '10 hours', v_created) end,
           completed_at = v_done
     where id = new_id;
    perform set_config('taskflow.spawn', '', true);
    update public.task_events set created_at = coalesce(v_done, v_created) where task_id = new_id;

    v_remark := btrim(coalesce(r->>'remark', ''));
    if v_remark <> '' then
      insert into public.task_remarks (task_id, body, kind, tagged) values (new_id, left(v_remark, 2000), 'note', '{}');
    end if;
    ids := ids || new_id;
    n := n + 1;
  end loop;

  -- One alert per person instead of one per task.
  delete from public.notifications where task_id = any(ids);
  for who_cnt in select assigned_to as u, count(*) as c from public.tasks where id = any(ids) and assigned_to <> me group by assigned_to loop
    insert into public.notifications (user_id, task_id, type, message)
    values (who_cnt.u, null, 'assigned', coalesce(my_name, 'Someone') || ' imported ' || who_cnt.c || ' task' || case when who_cnt.c = 1 then '' else 's' end || ' for you');
  end loop;

  return jsonb_build_object('created', n, 'platforms_created', made_plats, 'ids', to_jsonb(ids));
end $$;
revoke execute on function public.import_tasks(jsonb) from public, anon;
grant execute on function public.import_tasks(jsonb) to authenticated;

-- =====================================================================
--  017 · Meetings with tagged people
--  * tasks.task_type: 'task' (default) or 'meeting'.
--  * tasks.attendees: the people tagged on a meeting. The meeting shows up
--    in each of their lists; they can read it, add remarks and set their
--    own reminders, but only the person who created it (or an admin) can
--    change its status, mark it complete, edit or delete it.
--  * A meeting always belongs to its creator (assigned_to = created_by),
--    so it counts once, for the organiser, not once per attendee.
--  * app_settings 'meetings' {"enabled": true, "who": "everyone"}
--      who = admins | managers | everyone  (who can create meetings)
--  * Alerts: attendees hear when they are added, when the date or time
--    moves, when the meeting is completed, and when someone adds a remark.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

alter table public.tasks add column if not exists task_type text not null default 'task';
alter table public.tasks add column if not exists attendees uuid[] not null default '{}';
do $$ begin
  alter table public.tasks add constraint tasks_task_type_check check (task_type in ('task', 'meeting'));
exception when duplicate_object then null; end $$;
create index if not exists tasks_attendees_idx on public.tasks using gin (attendees);

insert into public.app_settings (key, value) values ('meetings', '{"enabled": true, "who": "everyone"}')
on conflict (key) do nothing;

-- Can the signed-in person create meetings right now?
create or replace function public.can_create_meeting() returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() is not null
     and coalesce((select (value->>'enabled')::boolean from public.app_settings where key = 'meetings'), true)
     and case coalesce((select value->>'who' from public.app_settings where key = 'meetings'), 'everyone')
           when 'admins' then public.is_admin()
           when 'managers' then public.is_manager_or_admin()
           else true end
$$;
grant execute on function public.can_create_meeting() to authenticated;

-- Attendees can see the meeting (and so add remarks and their own reminders).
create or replace function public.can_see_task(p_task uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() is not null and (
    public.is_admin()
    or exists (select 1 from public.tasks t where t.id = p_task
               and (t.assigned_to = auth.uid() or t.created_by = auth.uid() or auth.uid() = any(t.attendees)))
    or public.is_tagged_on(p_task))
$$;

drop policy if exists task_read on public.tasks;
create policy task_read on public.tasks for select to authenticated
  using (public.my_role() is not null and (assigned_to = auth.uid() or created_by = auth.uid() or auth.uid() = any(attendees)
         or public.is_admin() or public.is_tagged_on(id)));
-- task_update is unchanged: assignee, creator or admin. A meeting's assignee is
-- its creator, so attendees cannot change its status.

-- Same rules as 015, plus: meetings belong to their creator, attendees are cleaned
-- up, and only the creator (or an admin) can change the type or the people.
create or replace function public.guard_task_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare plat public.platforms%rowtype;
begin
  -- Meetings: always owned by the creator; attendees are distinct active people other than the creator.
  if new.task_type = 'meeting' then
    if tg_op = 'INSERT' then
      if auth.uid() is not null and coalesce(current_setting('taskflow.spawn', true), '') <> '1' then new.created_by := auth.uid(); end if;
    else
      new.created_by := old.created_by;
    end if;
    new.assigned_to := new.created_by;
    new.attendees := coalesce(array(
      select distinct p.id from public.profiles p
      where p.id = any(coalesce(new.attendees, '{}')) and p.active and p.id <> new.created_by), '{}');
  elsif new.task_type = 'task' and tg_op = 'UPDATE' and old.task_type = 'meeting' then
    new.attendees := '{}';
  end if;

  -- SQL editor / server side, or the next copy of a repeating task (made by the database itself)
  if auth.uid() is null or current_setting('taskflow.spawn', true) = '1' then
    new.updated_at := now();
    if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then new.completed_at := now(); end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.task_type = 'meeting' then
      if not public.can_create_meeting() then
        raise exception 'Meetings are turned off for you. Ask an admin to enable them in Settings.';
      end if;
    elsif new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Members can only create tasks for themselves.';
    end if;
  else
    if auth.uid() <> old.created_by and not public.is_admin() then
      if old.task_type = 'meeting' then
        raise exception 'Only the person who created this meeting can change it. You can add remarks.';
      end if;
      if new.title       is distinct from old.title
         or new.description is distinct from old.description
         or new.priority    is distinct from old.priority
         or new.due_date    is distinct from old.due_date
         or new.links       is distinct from old.links
         or new.platform_id is distinct from old.platform_id
         or new.due_time    is distinct from old.due_time
         or new.repeat      is distinct from old.repeat
         or new.assigned_to is distinct from old.assigned_to
         or new.created_by  is distinct from old.created_by
         or new.task_type   is distinct from old.task_type
         or new.attendees   is distinct from old.attendees then
        raise exception 'This task was assigned to you. You can only update its status.';
      end if;
    end if;
    if new.task_type = 'meeting' and old.task_type <> 'meeting' and not public.can_create_meeting() then
      raise exception 'Meetings are turned off for you. Ask an admin to enable them in Settings.';
    end if;
    if new.assigned_to is distinct from old.assigned_to
       and new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Only managers can assign tasks to other people.';
    end if;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;

  if new.platform_id is not null and (tg_op = 'INSERT'
       or new.platform_id is distinct from old.platform_id or new.assigned_to is distinct from old.assigned_to) then
    select * into plat from public.platforms where id = new.platform_id;
    if plat.id is null then raise exception 'That platform no longer exists.'; end if;
    if plat.archived and (tg_op = 'INSERT' or new.platform_id is distinct from old.platform_id) then
      raise exception 'The platform "%" was removed. Choose another one.', plat.name;
    end if;
    if plat.department_id is distinct from (select department_id from public.profiles where id = new.assigned_to) then
      raise exception 'The platform "%" belongs to another department than the assignee.', plat.name;
    end if;
  end if;

  new.updated_at := now();
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then
    new.completed_at := now();
  elsif new.status <> 'completed' then
    new.completed_at := null;
  end if;
  return new;
end $$;

-- Tell attendees about their meetings.
create or replace function public.notify_meeting() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  who text;
  u uuid;
  added uuid[];
  stay uuid[];
  at text;
begin
  if new.task_type <> 'meeting' then return null; end if;
  select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = coalesce(auth.uid(), new.created_by);
  at := case when new.due_date is null then ''
             else ' on ' || to_char(new.due_date, 'DD Mon') ||
                  case when coalesce(new.due_time, '') <> '' then ' at ' || to_char(new.due_time::time, 'HH12:MI AM') else '' end end;
  if tg_op = 'INSERT' or old.task_type <> 'meeting' then
    added := new.attendees; stay := '{}';
  else
    added := array(select x from unnest(new.attendees) x where not (x = any(old.attendees)));
    stay  := array(select x from unnest(new.attendees) x where x = any(old.attendees));
  end if;
  foreach u in array coalesce(added, '{}') loop
    insert into public.notifications (user_id, task_id, type, message)
    values (u, new.id, 'meeting', coalesce(who, 'Someone') || ' added you to the meeting "' || new.title || '"' || at);
  end loop;
  if tg_op = 'UPDATE' and old.task_type = 'meeting' then
    if new.status = 'completed' and old.status <> 'completed' then
      foreach u in array new.attendees loop
        insert into public.notifications (user_id, task_id, type, message)
        values (u, new.id, 'completed', coalesce(who, 'Someone') || ' marked the meeting "' || new.title || '" as done');
      end loop;
    elsif new.due_date is distinct from old.due_date or new.due_time is distinct from old.due_time then
      foreach u in array coalesce(stay, '{}') loop
        insert into public.notifications (user_id, task_id, type, message)
        values (u, new.id, 'meeting', coalesce(who, 'Someone') || ' moved the meeting "' || new.title || '"' ||
                case when at = '' then ' (no date now)' else ' to' || substr(at, 4) end);
      end loop;
    end if;
  end if;
  return null;
end $$;
drop trigger if exists tasks_notify_meeting on public.tasks;
create trigger tasks_notify_meeting after insert or update on public.tasks
  for each row execute function public.notify_meeting();
revoke execute on function public.notify_meeting() from public, anon, authenticated;

-- Remarks on a meeting reach every attendee, not just the organiser.
create or replace function public.notify_remark() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  t public.tasks%rowtype;
  who text;
  why text;
  u uuid;
begin
  select * into t from public.tasks where id = new.task_id;
  if tg_op = 'INSERT' then
    select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = new.author_id;
    why := case new.reason when 'issue' then 'an issue' when 'delay' then 'a delay' when 'dependency' then 'a dependency' else 'a blocker' end;
    foreach u in array new.tagged loop
      insert into public.notifications (user_id, task_id, type, message)
      values (u, t.id, 'tagged', who || ' tagged you on "' || t.title || '"' ||
              case when new.kind = 'blocker' then ' (blocked by ' || why || ')' else '' end);
    end loop;
    for u in select distinct x from unnest(array[t.created_by, t.assigned_to] || coalesce(t.attendees, '{}')) x
             where x <> new.author_id and not (x = any(new.tagged)) loop
      insert into public.notifications (user_id, task_id, type, message)
      values (u, t.id, case when new.kind = 'blocker' then 'blocked' else 'remark' end,
              case when new.kind = 'blocker' then who || ' flagged "' || t.title || '" as blocked by ' || why
                   else who || ' added a remark on "' || t.title || '"' end);
    end loop;
  elsif new.resolved_at is not null and old.resolved_at is null then
    select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = new.resolved_by;
    for u in select distinct x from unnest(array[new.author_id, t.created_by, t.assigned_to]) x
             where x is not null and x <> coalesce(new.resolved_by, '00000000-0000-0000-0000-000000000000'::uuid) loop
      insert into public.notifications (user_id, task_id, type, message)
      values (u, t.id, 'resolved', coalesce(who, 'Someone') || ' resolved a blocker on "' || t.title || '"');
    end loop;
  end if;
  return new;
end $$;
revoke execute on function public.notify_remark() from public, anon;

-- A repeating meeting keeps its people.
create or replace function public.spawn_next_occurrence() returns trigger
language plpgsql security definer set search_path = public as $$
declare base date; nxt date; new_id uuid;
begin
  if new.repeat is null or new.status <> 'completed' or old.status = 'completed' or new.repeat_spawned then return null; end if;
  base := coalesce(new.due_date, current_date);
  nxt := base;
  loop  -- next date after today, so a late completion doesn't create an already-overdue copy
    nxt := case new.repeat
      when 'daily' then nxt + 1
      when 'weekdays' then nxt + case extract(isodow from nxt)::int when 5 then 3 when 6 then 2 else 1 end
      when 'weekly' then nxt + 7
      else (nxt + interval '1 month')::date end;
    exit when nxt > current_date;
  end loop;

  perform set_config('taskflow.spawn', '1', true);
  insert into public.tasks (title, description, priority, due_date, due_time, links, platform_id, created_by, assigned_to, repeat, repeat_parent, task_type, attendees)
  values (new.title, new.description, new.priority, case when new.due_date is null then null else nxt end, new.due_time, new.links,
          new.platform_id, new.created_by, new.assigned_to, new.repeat, coalesce(new.repeat_parent, new.id), new.task_type, new.attendees)
  returning id into new_id;
  update public.tasks set repeat_spawned = true where id = new.id;
  -- Carry over reminders that count back from the due time, shifted to the new date.
  if new.due_date is not null and to_regclass('public.reminders') is not null then
    insert into public.reminders (task_id, user_id, created_by, remind_at, offset_minutes)
    select new_id, rm.user_id, rm.created_by, rm.remind_at + (nxt - new.due_date) * interval '1 day', rm.offset_minutes
    from public.reminders rm where rm.task_id = new.id and rm.offset_minutes is not null;
  end if;
  perform set_config('taskflow.spawn', '', true);
  return null;
end $$;
revoke execute on function public.spawn_next_occurrence() from public, anon, authenticated;

-- =====================================================================
--  018 · Branding: app name, app icon and favicon (Settings → Branding)
--  * app_settings 'branding' {"name": "...", "icon": "data:image/png;base64,...",
--      "favicon": "data:image/png;base64,..."}. Empty / missing = the built-in
--    TaskFlow name and icons. Only admins can change it (settings_write policy);
--    everyone sees it.
--  * get_branding(): readable before sign-in too, so the login screen, the
--    browser tab and the home-screen icon show the company's branding.
--  * A check keeps the name short and the images small (they are resized
--    in the browser before saving: icon 512 px, favicon 64 px).
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

create or replace function public.check_branding() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.key <> 'branding' then return new; end if;
  if jsonb_typeof(new.value) <> 'object' then raise exception 'Branding must be an object'; end if;
  if length(coalesce(new.value->>'name', '')) > 40 then raise exception 'App name can be at most 40 characters'; end if;
  if coalesce(new.value->>'icon', '') <> '' and (new.value->>'icon' !~ '^data:image/(png|jpeg|webp);base64,' or length(new.value->>'icon') > 700000) then
    raise exception 'App icon must be a PNG, JPEG or WebP image under 500 KB';
  end if;
  if coalesce(new.value->>'favicon', '') <> '' and (new.value->>'favicon' !~ '^data:image/(png|jpeg|webp);base64,' or length(new.value->>'favicon') > 200000) then
    raise exception 'Favicon must be a PNG, JPEG or WebP image under 150 KB';
  end if;
  return new;
end $$;
drop trigger if exists app_settings_branding_check on public.app_settings;
create trigger app_settings_branding_check before insert or update on public.app_settings for each row execute function public.check_branding();
revoke execute on function public.check_branding() from public, anon, authenticated;

-- Branding for everyone, signed in or not (only this one key is exposed).
create or replace function public.get_branding() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select value from public.app_settings where key = 'branding'), '{}'::jsonb)
$$;
revoke execute on function public.get_branding() from public;
grant execute on function public.get_branding() to anon, authenticated;

-- =====================================================================
--  019 · Weekly repeat on chosen weekdays
--  * tasks.repeat_days: for "Every week" tasks, the weekday(s) the next
--    one lands on, as ISO numbers (1 = Mon … 7 = Sun). Empty / null keeps
--    the old behaviour (7 days after the due date).
--  * spawn_next_occurrence() moves the next copy to the next chosen day
--    and carries the days over.
--  * Like repeat, only the task's creator (or an admin) can change it.
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

alter table public.tasks add column if not exists repeat_days smallint[];
alter table public.tasks drop constraint if exists tasks_repeat_days_check;
alter table public.tasks add constraint tasks_repeat_days_check
  check (repeat_days is null or repeat_days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]);

-- Only the person who created a task (or an admin) can change its repeat days.
create or replace function public.guard_repeat_days() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or current_setting('taskflow.spawn', true) = '1' then return new; end if;
  if new.repeat_days is distinct from old.repeat_days and auth.uid() <> old.created_by and not public.is_admin() then
    raise exception 'This task was assigned to you. You can only update its status.';
  end if;
  return new;
end $$;
drop trigger if exists tasks_guard_repeat_days on public.tasks;
create trigger tasks_guard_repeat_days before update of repeat_days on public.tasks
  for each row execute function public.guard_repeat_days();
revoke execute on function public.guard_repeat_days() from public, anon, authenticated;

-- When a repeating task is completed, create the next one.
create or replace function public.spawn_next_occurrence() returns trigger
language plpgsql security definer set search_path = public as $$
declare base date; nxt date; new_id uuid;
begin
  if new.repeat is null or new.status <> 'completed' or old.status = 'completed' or new.repeat_spawned then return null; end if;
  base := coalesce(new.due_date, current_date);
  nxt := base;
  loop  -- next date after today, so a late completion doesn't create an already-overdue copy
    nxt := case new.repeat
      when 'daily' then nxt + 1
      when 'weekdays' then nxt + case extract(isodow from nxt)::int when 5 then 3 when 6 then 2 else 1 end
      when 'weekly' then case when coalesce(cardinality(new.repeat_days), 0) > 0
        then (select min(g)::date from generate_series(nxt + 1, nxt + 7, interval '1 day') g
              where extract(isodow from g)::smallint = any(new.repeat_days))
        else nxt + 7 end
      else (nxt + interval '1 month')::date end;
    exit when nxt > current_date;
  end loop;

  perform set_config('taskflow.spawn', '1', true);
  insert into public.tasks (title, description, priority, due_date, due_time, links, platform_id, created_by, assigned_to, repeat, repeat_days, repeat_parent, task_type, attendees)
  values (new.title, new.description, new.priority, case when new.due_date is null then null else nxt end, new.due_time, new.links,
          new.platform_id, new.created_by, new.assigned_to, new.repeat, new.repeat_days, coalesce(new.repeat_parent, new.id), new.task_type, new.attendees)
  returning id into new_id;
  update public.tasks set repeat_spawned = true where id = new.id;
  -- Carry over reminders that count back from the due time, shifted to the new date.
  if new.due_date is not null and to_regclass('public.reminders') is not null then
    insert into public.reminders (task_id, user_id, created_by, remind_at, offset_minutes)
    select new_id, rm.user_id, rm.created_by, rm.remind_at + (nxt - new.due_date) * interval '1 day', rm.offset_minutes
    from public.reminders rm where rm.task_id = new.id and rm.offset_minutes is not null;
  end if;
  perform set_config('taskflow.spawn', '', true);
  return null;
end $$;
revoke execute on function public.spawn_next_occurrence() from public, anon, authenticated;

-- =====================================================================
--  022 · Projects
--  * projects: a name, who leads it, dates, and whether it is finished.
--    Managers and admins add projects. The lead, the person who added it
--    and admins can plan it: add, change, assign and delete its tasks.
--  * tasks.project_id and tasks.parent_id: a project's tasks and sub-tasks
--    are ordinary tasks, so they also show in the person's My Tasks and
--    Calendar. A task with sub-tasks is only a heading: it is not counted
--    in performance, its sub-tasks are.
--  * Everyone who leads or works on a project can see all of it.
--  * team_workload(): dates and status (no titles) of the open and finished
--    work of the people whose performance you may already see.
--  (020 and 021 belong to other open changes; this one does not need them.)
--  Safe to run more than once. Included in schema.sql.
-- =====================================================================

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  lead_id uuid not null references public.profiles (id),
  start_date date,
  end_date date,
  finished_at timestamptz,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (start_date is null or end_date is null or start_date <= end_date)
);
alter table public.tasks add column if not exists project_id uuid references public.projects (id) on delete cascade;
alter table public.tasks add column if not exists parent_id uuid references public.tasks (id) on delete set null;
create index if not exists tasks_project_idx on public.tasks (project_id) where project_id is not null;
create index if not exists tasks_parent_idx on public.tasks (parent_id) where parent_id is not null;

-- Lead, creator or admin.
create or replace function public.can_plan_project(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() is not null and exists (
    select 1 from public.projects p
    where p.id = p_project and (p.lead_id = auth.uid() or p.created_by = auth.uid() or public.is_admin()))
$$;
-- The above, plus everyone with a task in it.
create or replace function public.can_see_project(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() is not null and (public.can_plan_project(p_project)
    or exists (select 1 from public.tasks t where t.project_id = p_project and t.assigned_to = auth.uid()))
$$;

create or replace function public.guard_project() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.name := trim(new.name);
  new.updated_at := now();
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    if not public.is_manager_or_admin() then raise exception 'Only managers and admins can add projects.'; end if;
    new.created_by := auth.uid();
    new.created_at := now();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  if (tg_op = 'INSERT' or new.lead_id is distinct from old.lead_id)
     and not exists (select 1 from public.profiles where id = new.lead_id and active) then
    raise exception 'Choose an active person to lead the project.';
  end if;
  return new;
end $$;
drop trigger if exists projects_guard on public.projects;
create trigger projects_guard before insert or update on public.projects for each row execute function public.guard_project();

alter table public.projects enable row level security;
drop policy if exists project_read on public.projects;
drop policy if exists project_insert on public.projects;
drop policy if exists project_update on public.projects;
drop policy if exists project_delete on public.projects;
create policy project_read on public.projects for select to authenticated
  using (public.my_role() is not null and (lead_id = auth.uid() or created_by = auth.uid() or public.can_see_project(id)));
create policy project_insert on public.projects for insert to authenticated with check (public.is_manager_or_admin());
create policy project_update on public.projects for update to authenticated using (public.can_plan_project(id)) with check (public.my_role() is not null);
create policy project_delete on public.projects for delete to authenticated
  using (public.my_role() is not null and (created_by = auth.uid() or public.is_admin()));

-- Tasks: people on a project see all of its tasks; its planners can change and delete them.
create or replace function public.can_see_task(p_task uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() is not null and (
    public.is_admin()
    or exists (select 1 from public.tasks t where t.id = p_task
               and (t.assigned_to = auth.uid() or t.created_by = auth.uid() or auth.uid() = any(t.attendees)
                    or (t.project_id is not null and public.can_see_project(t.project_id))))
    or public.is_tagged_on(p_task))
$$;
drop policy if exists task_read on public.tasks;
create policy task_read on public.tasks for select to authenticated
  using (public.my_role() is not null and (assigned_to = auth.uid() or created_by = auth.uid() or auth.uid() = any(attendees)
         or public.is_admin() or public.is_tagged_on(id)
         or (project_id is not null and public.can_see_project(project_id))));
drop policy if exists task_update on public.tasks;
create policy task_update on public.tasks for update to authenticated
  using (public.my_role() is not null and (assigned_to = auth.uid() or created_by = auth.uid() or public.is_admin()
         or (project_id is not null and public.can_plan_project(project_id))));
drop policy if exists task_delete on public.tasks;
create policy task_delete on public.tasks for delete to authenticated
  using (created_by = auth.uid() or public.is_admin() or (project_id is not null and public.can_plan_project(project_id)));

-- Same rules as 017, plus the project rules above.
create or replace function public.guard_task_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  plat public.platforms%rowtype;
  par public.tasks%rowtype;
  runs_project boolean := false;   -- may this person plan the project the task is in?
begin
  -- Meetings: always owned by the creator; attendees are distinct active people other than the creator.
  if new.task_type = 'meeting' then
    if tg_op = 'INSERT' then
      if auth.uid() is not null and coalesce(current_setting('taskflow.spawn', true), '') <> '1' then new.created_by := auth.uid(); end if;
    else
      new.created_by := old.created_by;
    end if;
    new.assigned_to := new.created_by;
    new.attendees := coalesce(array(
      select distinct p.id from public.profiles p
      where p.id = any(coalesce(new.attendees, '{}')) and p.active and p.id <> new.created_by), '{}');
  elsif new.task_type = 'task' and tg_op = 'UPDATE' and old.task_type = 'meeting' then
    new.attendees := '{}';
  end if;

  -- Work inside a project: no repeats, no meetings, and one level of sub-tasks.
  if new.project_id is not null then
    if new.task_type = 'meeting' then raise exception 'A meeting cannot be part of a project.'; end if;
    new.repeat := null;
    if new.start_date is not null and new.due_date is not null and new.start_date > new.due_date then new.start_date := new.due_date; end if;
  end if;
  if new.parent_id is not null and (tg_op = 'INSERT' or new.parent_id is distinct from old.parent_id or new.project_id is distinct from old.project_id) then
    select * into par from public.tasks where id = new.parent_id;
    if par.id is null or par.project_id is null or par.project_id is distinct from new.project_id or par.parent_id is not null or par.id = new.id then
      raise exception 'A sub-task must belong to a task in the same project.';
    end if;
    if tg_op = 'UPDATE' and exists (select 1 from public.tasks where parent_id = new.id) then
      raise exception 'A task that has sub-tasks cannot become a sub-task.';
    end if;
  end if;

  -- SQL editor / server side, or the next copy of a repeating task (made by the database itself)
  if auth.uid() is null or current_setting('taskflow.spawn', true) = '1' then
    new.updated_at := now();
    if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then new.completed_at := now(); end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.task_type = 'meeting' then
      if not public.can_create_meeting() then
        raise exception 'Meetings are turned off for you. Ask an admin to enable them in Settings.';
      end if;
    elsif new.project_id is not null then
      if not public.can_plan_project(new.project_id) then
        raise exception 'Only the person who leads this project can add tasks to it.';
      end if;
    elsif new.assigned_to <> auth.uid() and not public.is_manager_or_admin() then
      raise exception 'Members can only create tasks for themselves.';
    end if;
  else
    runs_project := old.project_id is not null and public.can_plan_project(old.project_id);
    if new.project_id is distinct from old.project_id
       and (not (runs_project or (old.project_id is null and (old.created_by = auth.uid() or public.is_admin())))
            or (new.project_id is not null and not public.can_plan_project(new.project_id))) then
      raise exception 'Only the person who leads this project can move tasks in or out of it.';
    end if;
    -- (When a task is deleted, the database itself clears parent_id on its sub-tasks.)
    if new.parent_id is distinct from old.parent_id and not runs_project
       and not (new.parent_id is null and not exists (select 1 from public.tasks where id = old.parent_id)) then
      raise exception 'Only the person who leads this project can change its plan.';
    end if;
    if auth.uid() <> old.created_by and not public.is_admin() and not runs_project then
      if old.task_type = 'meeting' then
        raise exception 'Only the person who created this meeting can change it. You can add remarks.';
      end if;
      if new.title       is distinct from old.title
         or new.description is distinct from old.description
         or new.priority    is distinct from old.priority
         or new.due_date    is distinct from old.due_date
         or new.start_date  is distinct from old.start_date
         or new.links       is distinct from old.links
         or new.platform_id is distinct from old.platform_id
         or new.due_time    is distinct from old.due_time
         or new.repeat      is distinct from old.repeat
         or new.assigned_to is distinct from old.assigned_to
         or new.created_by  is distinct from old.created_by
         or new.task_type   is distinct from old.task_type
         or new.attendees   is distinct from old.attendees then
        raise exception 'This task was assigned to you. You can only update its status.';
      end if;
    end if;
    if new.task_type = 'meeting' and old.task_type <> 'meeting' and not public.can_create_meeting() then
      raise exception 'Meetings are turned off for you. Ask an admin to enable them in Settings.';
    end if;
    if new.assigned_to is distinct from old.assigned_to
       and new.assigned_to <> auth.uid() and not public.is_manager_or_admin() and not runs_project then
      raise exception 'Only managers can assign tasks to other people.';
    end if;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;

  if new.platform_id is not null and (tg_op = 'INSERT'
       or new.platform_id is distinct from old.platform_id or new.assigned_to is distinct from old.assigned_to) then
    select * into plat from public.platforms where id = new.platform_id;
    if plat.id is null then raise exception 'That platform no longer exists.'; end if;
    if plat.archived and (tg_op = 'INSERT' or new.platform_id is distinct from old.platform_id) then
      raise exception 'The platform "%" was removed. Choose another one.', plat.name;
    end if;
    if plat.department_id is distinct from (select department_id from public.profiles where id = new.assigned_to) then
      raise exception 'The platform "%" belongs to another department than the assignee.', plat.name;
    end if;
  end if;

  new.updated_at := now();
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then
    new.completed_at := now();
  elsif new.status <> 'completed' then
    new.completed_at := null;
  end if;
  return new;
end $$;

-- Same as before, but quiet while a whole project is being created.
create or replace function public.notify_task_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  who text;
  label text;
begin
  select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = auth.uid();

  if tg_op = 'INSERT' then
    -- create_project() sends one message per person instead of one per task.
    if current_setting('taskflow.new_project', true) = '1' then return new; end if;
    if new.assigned_to <> new.created_by then
      insert into public.notifications (user_id, task_id, type, message)
      values (new.assigned_to, new.id, 'assigned', coalesce(who, 'Someone') || ' assigned you "' || new.title || '"');
    end if;
    return new;
  end if;

  -- Status changed by someone other than the person who assigned it → tell them.
  if new.status is distinct from old.status and auth.uid() is not null and auth.uid() <> new.created_by then
    label := case new.status
      when 'completed'   then ' completed "' || new.title || '"'
      when 'on_hold'     then ' put "' || new.title || '" on hold'
      when 'in_progress' then ' started working on "' || new.title || '"' ||
                              case when old.status = 'on_hold' then ' again (resumed from on hold)'
                                   when old.status = 'completed' then ' again (reopened)' else '' end
      when 'not_started' then ' moved "' || new.title || '" back to not started'
    end;
    insert into public.notifications (user_id, task_id, type, message)
    values (new.created_by, new.id, new.status::text, coalesce(who, 'Someone') || label);
  end if;

  -- The assigner changed the status of a task they gave someone → tell the assignee.
  if new.status is distinct from old.status and auth.uid() = new.created_by and new.assigned_to <> new.created_by then
    insert into public.notifications (user_id, task_id, type, message)
    values (new.assigned_to, new.id, new.status::text,
            coalesce(who, 'Someone') || ' changed "' || new.title || '" to ' ||
            case new.status when 'completed' then 'Completed' when 'on_hold' then 'On hold'
                            when 'in_progress' then 'In progress' else 'Not started' end);
  end if;

  if new.assigned_to is distinct from old.assigned_to and new.assigned_to <> new.created_by then
    insert into public.notifications (user_id, task_id, type, message)
    values (new.assigned_to, new.id, 'assigned', coalesce(who, 'Someone') || ' assigned you "' || new.title || '"');
  end if;
  return new;
end $$;

-- Adds a project with its tasks and sub-tasks in one go. Everyone in it gets one message.
create or replace function public.create_project(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  pid uuid; tid uuid; t jsonb; s jsonb; who text;
begin
  insert into public.projects (name, lead_id, start_date, end_date, created_by)
  values (p->>'name', coalesce((p->>'lead_id')::uuid, auth.uid()), (p->>'start_date')::date, (p->>'end_date')::date, auth.uid())
  returning id into pid;
  if jsonb_array_length(coalesce(p->'tasks', '[]')) > 200 then raise exception 'Add up to 200 tasks at a time.'; end if;
  perform set_config('taskflow.new_project', '1', true);
  for t in select * from jsonb_array_elements(coalesce(p->'tasks', '[]')) loop
    insert into public.tasks (title, assigned_to, created_by, start_date, due_date, created_at, project_id)
    values (left(trim(t->>'title'), 200), (t->>'assigned_to')::uuid, auth.uid(), (t->>'start_date')::date, (t->>'due_date')::date, clock_timestamp(), pid)
    returning id into tid;
    for s in select * from jsonb_array_elements(coalesce(t->'subs', '[]')) loop
      insert into public.tasks (title, assigned_to, created_by, start_date, due_date, created_at, project_id, parent_id)
      values (left(trim(s->>'title'), 200), (s->>'assigned_to')::uuid, auth.uid(), (s->>'start_date')::date, (s->>'due_date')::date, clock_timestamp(), pid, tid);
    end loop;
  end loop;
  perform set_config('taskflow.new_project', '', true);
  select coalesce(nullif(full_name, ''), email) into who from public.profiles where id = auth.uid();
  insert into public.notifications (user_id, type, message)
  select u, 'assigned', coalesce(who, 'Someone') || case when u = pr.lead_id then ' asked you to lead the project "' else ' added you to the project "' end || pr.name || '"'
  from public.projects pr, lateral (select pr.lead_id as u union select x.assigned_to from public.tasks x where x.project_id = pid) y
  where pr.id = pid and u <> auth.uid();
  return pid;
end $$;

-- Performance counts the sub-tasks, not the heading above them.
create or replace function public.kpi_stats(scope text default 'me', target uuid default null)
returns table (
  user_id uuid, total int, completed int, in_progress int, on_hold int, not_started int,
  overdue_open int, completed_on_time int, completed_late int,
  avg_completion_hours numeric, high_priority_completed int, weekly jsonb
)
language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles%rowtype;
begin
  select * into me from public.profiles where id = auth.uid() and active;
  if me.id is null then return; end if;

  return query
  with people as (
    select p.id from public.profiles p
    where p.active and (
      (scope = 'me' and p.id = me.id)
      or (scope = 'department' and me.role in ('admin', 'manager') and public.can_view_kpi(p.id))
      or (scope = 'user' and p.id = target and public.can_view_kpi(p.id))
    )
  )
  select
    pe.id,
    count(t.id)::int,
    count(t.id) filter (where t.status = 'completed')::int,
    count(t.id) filter (where t.status = 'in_progress')::int,
    count(t.id) filter (where t.status = 'on_hold')::int,
    count(t.id) filter (where t.status = 'not_started')::int,
    count(t.id) filter (where t.status <> 'completed' and t.due_date < current_date)::int,
    count(t.id) filter (where t.status = 'completed' and (t.due_date is null or t.completed_at::date <= t.due_date))::int,
    count(t.id) filter (where t.status = 'completed' and t.due_date is not null and t.completed_at::date > t.due_date)::int,
    round(avg(extract(epoch from (t.completed_at - t.created_at)) / 3600) filter (where t.status = 'completed'), 1),
    count(t.id) filter (where t.status = 'completed' and t.priority in ('high', 'urgent'))::int,
    (
      select coalesce(jsonb_agg(c order by w desc), '[]'::jsonb) from (
        select w, (select count(*) from public.tasks t2
                    where t2.assigned_to = pe.id and t2.status = 'completed'
                      and not exists (select 1 from public.tasks c where c.parent_id = t2.id)
                      and t2.completed_at >= date_trunc('week', now()) - (w || ' weeks')::interval
                      and t2.completed_at <  date_trunc('week', now()) - ((w - 1) || ' weeks')::interval) as c
        from generate_series(7, 0, -1) w
      ) s
    )
  from people pe
  left join public.tasks t on t.assigned_to = pe.id
   and not exists (select 1 from public.tasks c where c.parent_id = t.id)
  group by pe.id;
end $$;

create or replace function public.kpi_platforms(scope text default 'me', target uuid default null)
returns table (
  user_id uuid, platform_id uuid, total int, completed int, open int,
  overdue_open int, completed_on_time int, completed_late int
)
language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles%rowtype;
begin
  select * into me from public.profiles where id = auth.uid() and active;
  if me.id is null then return; end if;

  return query
  with people as (
    select p.id from public.profiles p
    where p.active and (
      (scope = 'me' and p.id = me.id)
      or (scope = 'department' and me.role in ('admin', 'manager') and public.can_view_kpi(p.id))
      or (scope = 'user' and p.id = target and public.can_view_kpi(p.id))
    )
  )
  select t.assigned_to, t.platform_id,
    count(*)::int,
    count(*) filter (where t.status = 'completed')::int,
    count(*) filter (where t.status <> 'completed')::int,
    count(*) filter (where t.status <> 'completed' and t.due_date < current_date)::int,
    count(*) filter (where t.status = 'completed' and (t.due_date is null or t.completed_at::date <= t.due_date))::int,
    count(*) filter (where t.status = 'completed' and t.due_date is not null and t.completed_at::date > t.due_date)::int
  from public.tasks t join people pe on pe.id = t.assigned_to
  where not exists (select 1 from public.tasks c where c.parent_id = t.id)
  group by t.assigned_to, t.platform_id;
end $$;

create or replace function public.team_workload()
returns table (id uuid, assigned_to uuid, status text, start_date date, due_date date, completed_at timestamptz)
language sql stable security definer set search_path = public as $$
  select t.id, t.assigned_to, t.status::text, t.start_date, t.due_date, t.completed_at
  from public.tasks t join public.profiles p on p.id = t.assigned_to and p.active
  where t.task_type = 'task' and public.can_view_kpi(p.id)
    and not exists (select 1 from public.tasks c where c.parent_id = t.id)
$$;

revoke all on public.projects from anon;
grant select, insert, update, delete on public.projects to authenticated;
revoke execute on function public.guard_project(), public.guard_task_write(), public.notify_task_change() from public, anon, authenticated;
revoke execute on function public.can_plan_project(uuid), public.can_see_project(uuid), public.can_see_task(uuid), public.create_project(jsonb),
  public.team_workload(), public.kpi_stats(text, uuid), public.kpi_platforms(text, uuid) from public, anon;
grant execute on function public.can_plan_project(uuid), public.can_see_project(uuid), public.can_see_task(uuid), public.create_project(jsonb),
  public.team_workload(), public.kpi_stats(text, uuid), public.kpi_platforms(text, uuid) to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.projects;
exception when duplicate_object or undefined_object then null; end $$;

notify pgrst, 'reload schema';

-- =====================================================================
--  023 · Missed days of repeating tasks clear themselves
--  * A task or meeting that repeats more than once a week (every day,
--    every weekday, or weekly on two or more days) and wasn't done on its
--    day moves to its next repeat day instead of staying overdue. It no
--    longer counts as overdue in performance, and its "15 min before"
--    reminders move along with it.
--  * Once-a-week and monthly repeats still stay overdue until done.
--  * Nobody is notified about these moves.
--  Runs every hour with pg_cron, and once right now. "Today" is the day
--  in India. Safe to run more than once. Included in schema.sql.
-- =====================================================================

create or replace function public.roll_missed_repeats() returns int
language plpgsql security definer set search_path = public as $$
declare today date := (now() at time zone 'Asia/Kolkata')::date; r record; nxt date; n int := 0;
begin
  perform set_config('taskflow.roll', '1', true);
  for r in
    select * from (
      select t.id, t.due_date, case t.repeat
          when 'daily' then array[1, 2, 3, 4, 5, 6, 7]
          when 'weekdays' then array[1, 2, 3, 4, 5]
          when 'weekly' then array(select distinct d::int from unnest(t.repeat_days) d)
        end as days
      from public.tasks t
      where t.repeat is not null and t.status <> 'completed' and not t.repeat_spawned and t.due_date < today
      for update of t skip locked) x
    where cardinality(x.days) > 1
  loop
    select min(g)::date into nxt from generate_series(today, today + 6, interval '1 day') g
      where extract(isodow from g)::int = any(r.days);
    update public.tasks set due_date = nxt where id = r.id;
    update public.reminders rm set
        remind_at = rm.remind_at + (nxt - r.due_date) * interval '1 day',
        sent_at = case when rm.remind_at + (nxt - r.due_date) * interval '1 day' > now() then null else coalesce(rm.sent_at, now()) end
      where rm.task_id = r.id and rm.offset_minutes is not null;
    n := n + 1;
  end loop;
  perform set_config('taskflow.roll', '', true);
  return n;
end $$;
revoke execute on function public.roll_missed_repeats() from public, anon, authenticated;

-- Attendees are not told that a meeting "moved" when a missed day clears.
drop trigger if exists tasks_notify_meeting on public.tasks;
create trigger tasks_notify_meeting after insert or update on public.tasks
  for each row when (coalesce(current_setting('taskflow.roll', true), '') <> '1')
  execute function public.notify_meeting();

do $$
begin
  create extension if not exists pg_cron;
  if exists (select 1 from cron.job where jobname = 'taskflow-missed-repeats') then
    perform cron.unschedule('taskflow-missed-repeats');
  end if;
  perform cron.schedule('taskflow-missed-repeats', '31 * * * *', 'select public.roll_missed_repeats()');
exception when others then
  raise notice 'pg_cron is not available (%); the app still shows missed repeats on their next day.', sqlerrm;
end $$;

select public.roll_missed_repeats();
