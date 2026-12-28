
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
