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
