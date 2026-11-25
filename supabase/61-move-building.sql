-- Lobby Directory: moving a building to another account (DP-15 V8a), e.g. a sales demo becoming the customer's.
--
-- 1Point already moves a building by changing its Account in Buildings (only 1Point may: properties_guard). Everything in
-- its directories goes with it: tenants, companies, people, logos, photo, contacts, places, drive times, To-go code.
-- This adds the clean-up: the old account's people who were limited to that building lose it from their list (they
-- already lost access, because a building counts only in its own account; this removes the leftover entry).
-- Safe to run more than once.

create or replace function public.property_moved() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.org_id is distinct from old.org_id then
    delete from public.profile_properties pp using public.profiles pr
     where pp.property_id = new.id and pr.user_id = pp.user_id and pr.org_id is distinct from new.org_id;
  end if;
  return null;
end $$;
drop trigger if exists properties_moved on public.properties;
create trigger properties_moved after update of org_id on public.properties for each row execute function public.property_moved();

notify pgrst, 'reload schema';
