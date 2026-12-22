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
