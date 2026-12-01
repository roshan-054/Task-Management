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
