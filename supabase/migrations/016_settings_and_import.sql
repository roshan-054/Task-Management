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
