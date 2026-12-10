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

notify pgrst, 'reload schema';
