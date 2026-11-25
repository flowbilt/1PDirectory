-- DP-15 (V8): buildings per person. Run after 59-remove-person.sql, BEFORE uploading the V8 code: SQL Editor -> New
-- query -> paste -> Run. Safe to run again. Then run check-buildings-per-person.sql; it should end with
-- ALL 9 CHECKS PASSED (red on purpose).
--
-- Scot (2026-11-24): "property management companies use different folks for managing different properties ... She
-- only manages one building ... I can assign buildings to users. She doesn't need access to all Barber buildings." His
-- answers: a person limited to buildings gets only their buildings' directories, tenants and the tenant options ("the
-- only thing directory folks need is to edit tenant and the options that come with that. No settings, Pi, etc."); the
-- account-wide things (menus, layouts, the picture library, brand) are hidden from them; 1Point and the account's own
-- admins with all buildings assign them; a limited person can't manage people.
--
--   profiles.all_buildings   true (everyone today, and the default): every building in their account, as before.
--                            false: only the buildings listed for them below (none listed: none). Set by the site.
--   profile_properties       the buildings a limited person may use (each in their account; emptied when they move
--                            to another account; a building removed takes its rows with it, and the person stays
--                            limited, so they never quietly gain the whole account).
--   my_limited()             the caller is limited to buildings.
--   may_property(p)          the caller may use building p (1Point, the server and people with all buildings: any
--                            in reach as before; a limited person: only their own).
--   directory_org, property_org, company_org
--                            now answer only for a building the caller may use, so every rule built on them (the
--                            directories, tenants, companies, people, directory settings and QR codes, in 01, 18,
--                            22, 24, 26) keeps a limited person to their buildings without being rewritten.
--   layout_org, my_role      answer nothing account-wide for a limited person (their role reads 'buildings_only'), so
--                            layouts, menus, menu saves and menu switches (29, 31, 32, 33, 34, 38, 39, 42) stay closed
--                            to them.
--   properties, screens, menus, menu_revisions, layouts, layout_images: their read rules redone to match (screens:
--                            hidden from a limited person entirely; the account-wide ones: hidden too).

alter table public.profiles add column if not exists all_buildings boolean not null default true;

create table if not exists public.profile_properties (
  user_id     uuid not null references public.profiles (user_id) on delete cascade,
  property_id uuid not null references public.properties (id) on delete cascade,
  primary key (user_id, property_id)
);
create index if not exists profile_properties_property on public.profile_properties (property_id);

-- ─────────────────────────────────────────── who may use which building
create or replace function public.my_limited() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select not all_buildings and role <> 'platform_admin' from public.profiles where user_id = auth.uid()), false);
$$;

create or replace function public.may_property(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is null or not public.my_limited()
      or exists (select 1 from public.profile_properties where user_id = auth.uid() and property_id = p);
$$;

create or replace function public.directory_org(d uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select p.org_id from public.directories di join public.properties p on p.id = di.property_id where di.id = d and public.may_property(p.id);
$$;

create or replace function public.property_org(p uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select org_id from public.properties where id = p and public.may_property(p);
$$;

create or replace function public.company_org(c uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select p.org_id from public.companies co join public.properties p on p.id = co.property_id where co.id = c and public.may_property(p.id);
$$;

create or replace function public.layout_org(l uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select org_id from public.layouts where id = l and not public.my_limited();
$$;

-- A limited person has no account-wide role: menu saves and the like (which ask for org_admin or org_editor) refuse
-- them, and an account admin limited to buildings doesn't see the account's people
create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select case when role <> 'platform_admin' and not all_buildings then 'buildings_only' else role end from public.profiles where user_id = auth.uid();
$$;

grant execute on function public.my_limited(), public.may_property(uuid) to authenticated, service_role;

-- ─────────────────────────────────────────── the rules
drop policy if exists prop_read on public.properties;
drop policy if exists prop_edit on public.properties;
create policy prop_read on public.properties for select to authenticated
  using (public.is_platform_admin() or public.property_org(id) = public.my_org());
create policy prop_edit on public.properties for update to authenticated
  using (public.is_platform_admin() or public.property_org(id) = public.my_org())
  with check (public.is_platform_admin() or public.property_org(id) = public.my_org());

drop policy if exists screen_read on public.screens;
create policy screen_read on public.screens for select to authenticated
  using (public.is_platform_admin() or (not public.my_limited()
         and (public.directory_org(directory_id) = public.my_org() or public.property_org(property_id) = public.my_org())));

drop policy if exists menu_read on public.menus;
create policy menu_read on public.menus for select to authenticated
  using (public.is_platform_admin() or (org_id = public.my_org() and not public.my_limited()));
drop policy if exists menu_revision_read on public.menu_revisions;
create policy menu_revision_read on public.menu_revisions for select to authenticated
  using (public.is_platform_admin() or (not public.my_limited() and exists (select 1 from public.menus m where m.id = menu_id and m.org_id = public.my_org())));
drop policy if exists layout_read on public.layouts;
create policy layout_read on public.layouts for select to authenticated
  using (public.is_platform_admin() or (org_id = public.my_org() and not public.my_limited()));
drop policy if exists layout_image_read on public.layout_images;
create policy layout_image_read on public.layout_images for select to authenticated
  using (public.is_platform_admin() or (org_id = public.my_org() and not public.my_limited()));

-- The building list: the person themselves, 1Point, and their account's admins with all buildings read it; only the
-- site writes it
alter table public.profile_properties enable row level security;
drop policy if exists profile_properties_read on public.profile_properties;
create policy profile_properties_read on public.profile_properties for select to authenticated
  using (public.is_platform_admin() or user_id = auth.uid()
         or (public.my_role() = 'org_admin' and exists (select 1 from public.profiles pr where pr.user_id = profile_properties.user_id and pr.org_id = public.my_org())));
revoke all on public.profile_properties from anon;
revoke insert, update, delete on public.profile_properties from authenticated;
grant select on public.profile_properties to authenticated;
grant select (all_buildings) on public.profiles to authenticated;

-- Each building listed is in the person's account; a person who moves account loses their list (and stays limited)
create or replace function public.guard_profile_property() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select org_id from public.properties where id = new.property_id) is distinct from (select org_id from public.profiles where user_id = new.user_id) then
    raise exception 'That building isn''t in this person''s account.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists profile_properties_guard on public.profile_properties;
create trigger profile_properties_guard before insert or update on public.profile_properties for each row execute function public.guard_profile_property();

create or replace function public.profile_moved() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.org_id is distinct from old.org_id then delete from public.profile_properties where user_id = new.user_id; end if;
  return null;
end $$;
drop trigger if exists profiles_moved on public.profiles;
create trigger profiles_moved after update of org_id on public.profiles for each row execute function public.profile_moved();

notify pgrst, 'reload schema';
