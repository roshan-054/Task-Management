-- =====================================================================
--  020 · Repair table permissions
--  Fixes "permission denied for table tasks" (or profiles, reminders,
--  todos, ...). Signed-in users need basic table privileges; the row level
--  security policies then decide exactly which rows each person can see
--  or change. If those privileges get removed (a Supabase "Security
--  Advisor" suggestion, switching off "expose tables" in the Data API
--  settings, or Supabase's 2026 change that stopped granting table access
--  automatically) creating or editing tasks fails with that error.
--  This puts every permission back exactly as TaskFlow needs:
--    * signed-in users: table access (rows still limited by RLS) and the
--      helper functions the rules and the app call,
--    * signed-out visitors: nothing, except the sign-in page branding.
--  It also makes tables added later get the same access automatically.
--  Safe to run more than once, on any version of TaskFlow. Included in
--  schema.sql.
-- =====================================================================

-- ---------- tables ----------
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on all tables in schema public from anon;

-- Tables created later in public get the same access (rows still limited by RLS).
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant usage, select on sequences to authenticated;

-- Every TaskFlow table has row level security on; make sure none slipped.
do $$ declare t text; begin
  foreach t in array array['profiles','departments','teams','invitations','tasks','task_events','task_remarks',
                           'notifications','platforms','todos','notes','reminders','todo_lists','app_settings'] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;

-- ---------- functions (same as 014, plus the ones added since) ----------
do $$ declare f text; begin
  foreach f in array array[
    -- helpers used inside the security rules
    'public.my_role()', 'public.my_department()', 'public.is_admin()', 'public.is_manager_or_admin()',
    'public.can_see_task(uuid)', 'public.is_tagged_on(uuid)', 'public.can_manage_platforms(uuid)',
    'public.can_view_kpi(uuid)', 'public.can_bulk_import()', 'public.can_create_meeting()',
    -- actions the app calls directly (each checks permissions itself)
    'public.kpi_stats(text, uuid)', 'public.kpi_platforms(text, uuid)', 'public.remove_platform(uuid)',
    'public.admin_reset_password(uuid, text)', 'public.admin_delete_user(uuid, uuid)',
    'public.admin_create_login(text, text, text)', 'public.fire_my_reminders()',
    'public.import_tasks(jsonb)', 'public.get_branding()'
  ] loop
    if to_regprocedure(f) is not null then
      execute format('grant execute on function %s to authenticated', f);
    end if;
  end loop;
end $$;

-- Signed-out visitors can't run anything except reading the app's name and icon.
revoke execute on all functions in schema public from anon;
do $$ begin
  if to_regprocedure('public.get_branding()') is not null then
    grant execute on function public.get_branding() to anon;
  end if;
end $$;

notify pgrst, 'reload schema';

-- Check (optional): every row below should say true.
--   select t, has_table_privilege('authenticated', 'public.' || t, 'insert,update,delete,select') as ok
--   from unnest(array['tasks','profiles','reminders','todos','notifications']) t;
