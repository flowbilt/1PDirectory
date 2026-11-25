-- Lobby Directory: people on Directory to Go, with Call, Text and Email (DP-15 V9, for In-Rel at Inverness 40).
-- Run in Supabase BEFORE uploading the V9 code: SQL Editor -> New query -> paste -> Run. Safe to run more than once.
-- Then run check-people-to-go.sql; it should end with ALL 10 CHECKS PASSED (red on purpose).
--
-- Scot's decisions (2026-11-25):
--   * Touch screens don't change at all. The lobby screen can stay display-only while visitors who scan its QR code get
--     company cards with the company's people on their phone, as a touch screen shows them.
--   * A premium on the monthly: only 1Point switches it on, per directory, with a note of the permission on file
--     (liability: the customer's form). Who switched it and when are kept with it.
--   * Then the customer chooses, per company: people on phones (separate from people on touch screens: either, both or
--     neither), and which of Call, Text and Email phones offer. The person's own Show tick still decides who appears.
--   * Text goes to a new Mobile (for texts) number per person; Call to their phone (an extension can't be called).
--   * Every action asks first ("Email Jane Smith now?") and opens the visitor's own app. Text and Email ask the visitor's
--     name (and company, optional) and fill in a message naming them and whom they've come to see. The name never
--     reaches WayTuGo: it stays on the phone, in the visitor's own message.
--   * The page is public, so a person's details come one company card at a time (togo_card), never as a list, and a
--     phone opening cards quickly is slowed down. Messages sent by WayTuGo itself are a later premium, not this.

-- ── the switches and the mobile number ──
alter table public.directories add column if not exists togo_people      boolean not null default false;   -- 1Point's premium switch
alter table public.directories add column if not exists togo_people_note text not null default '';
alter table public.directories add column if not exists togo_people_at   timestamptz;
alter table public.directories add column if not exists togo_people_by   uuid references auth.users (id) on delete set null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'directories_togo_people_note_len') then
    alter table public.directories add constraint directories_togo_people_note_len check (length(togo_people_note) <= 200);
  end if;
end $$;

alter table public.companies add column if not exists togo_people boolean not null default false;   -- the owner's: people on phones
alter table public.companies add column if not exists togo_call   boolean not null default false;
alter table public.companies add column if not exists togo_text   boolean not null default false;
alter table public.companies add column if not exists togo_email  boolean not null default false;

alter table public.people add column if not exists mobile text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'people_mobile_len') then
    alter table public.people add constraint people_mobile_len check (length(mobile) <= 40);
  end if;
end $$;

-- ── only 1Point changes the premium switch and its note; who and when are kept ──
create or replace function public.guard_togo_people() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.togo_people, new.togo_people_note) is distinct from (old.togo_people, old.togo_people_note) then
    if auth.uid() is not null and not public.is_platform_admin() then
      raise exception 'Only WayTuGo switches people on phones on or off.' using errcode = '42501';
    end if;
    new.togo_people_at := now();
    new.togo_people_by := auth.uid();
  else
    new.togo_people_at := old.togo_people_at;
    new.togo_people_by := old.togo_people_by;
  end if;
  return new;
end $$;
drop trigger if exists directories_togo_people on public.directories;
create trigger directories_togo_people before update on public.directories for each row execute function public.guard_togo_people();

-- 1Point's switch, from the directory editor: on needs a note of the permission on file
create or replace function public.togo_people_set(p_directory uuid, p_on boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_note text := btrim(coalesce(p_note, ''));
begin
  if not public.is_platform_admin() then
    raise exception 'Only WayTuGo switches people on phones on or off.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.directories where id = p_directory) then
    raise exception 'That directory doesn''t exist.' using errcode = '42501';
  end if;
  if coalesce(p_on, false) and v_note = '' then
    raise exception 'Note the permission on file (e.g. "Form signed 11/25, Jane Smith").' using errcode = 'check_violation';
  end if;
  update public.directories set togo_people = coalesce(p_on, false), togo_people_note = left(v_note, 200) where id = p_directory;
  insert into public.audit_log (user_id, action, entity, entity_id, detail)
    values (auth.uid(), 'togo_people', 'directory', p_directory, jsonb_build_object('on', coalesce(p_on, false), 'note', left(v_note, 200)));
  return (select jsonb_build_object('on', togo_people, 'note', togo_people_note, 'at', togo_people_at) from public.directories where id = p_directory);
end $$;
revoke all on function public.togo_people_set(uuid, boolean, text) from public, anon;
grant execute on function public.togo_people_set(uuid, boolean, text) to authenticated, service_role;

-- ── what a phone may offer for a person (the same rules in togo_card and in the editor's summary) ──
create or replace function public.togo_digits(v text) returns int
language sql immutable as $$ select length(regexp_replace(coalesce(v, ''), '[^0-9]', '', 'g')) $$;

-- ── the phone page: which tenants have a card of people (no one's details here) ──
create or replace function public.togo_page(p_code text) returns jsonb
language plpgsql set search_path = public as $$
declare
  d public.directories%rowtype;
  p public.properties%rowtype;
begin
  select * into d from public.directories where togo_code = upper(coalesce(p_code, ''));
  if not found or not d.togo_enabled then return jsonb_build_object('missing', true); end if;
  select * into p from public.properties where id = d.property_id;
  insert into public.togo_scans (directory_id, day, scans) values (d.id, (now() at time zone 'America/Chicago')::date, 1)
    on conflict (directory_id, day) do update set scans = public.togo_scans.scans + 1;
  return jsonb_build_object(
    'dir', jsonb_build_object('title', d.title, 'subtitle', d.subtitle, 'footer_override', d.footer_override,
                              'amenities_enabled', d.amenities_enabled, 'cards', d.togo_people),
    'prop', jsonb_build_object('name', p.name, 'address', p.address, 'logo', p.logo, 'logo_replaces_name', p.logo_replaces_name,
                               'company_logo', p.company_logo, 'logo_swap', p.logo_swap, 'managed_by', p.managed_by,
                               'leased_by', p.leased_by, 'footer', p.footer, 'place_lists', p.place_lists),
    'tenants', coalesce((select jsonb_agg(jsonb_build_object('name', t.name, 'suite', t.suite, 'note', t.note)
                                          || case when d.togo_people and co.togo_people and pc.n > 0
                                                  then jsonb_build_object('c', co.id, 'shown', pc.n) else '{}'::jsonb end
                                          order by t.sort, t.name)
                         from public.tenants t
                         left join public.companies co on co.id = t.company_id
                         left join lateral (select count(*)::int as n from public.people x
                                             where x.company_id = co.id and x.show
                                               and (btrim(x.first_name) <> '' or btrim(x.last_name) <> '')) pc on true
                         where t.directory_id = d.id), '[]'::jsonb));
end $$;
revoke all on function public.togo_page(text) from public, anon, authenticated;
grant execute on function public.togo_page(text) to service_role;

-- ── a company's card, one at a time, with a limit per phone ──
create table if not exists public.togo_card_tries (
  fp  text not null,                              -- a fingerprint of the phone's connection (hashed by the site), never the address
  at  timestamptz not null default now()
);
create index if not exists togo_card_tries_fp_at on public.togo_card_tries (fp, at);
alter table public.togo_card_tries enable row level security;   -- no policies: the server only
revoke all on public.togo_card_tries from anon, authenticated;

create or replace function public.togo_card(p_code text, p_company uuid, p_fp text) returns jsonb
language plpgsql set search_path = public as $$
declare
  d  public.directories%rowtype;
  co public.companies%rowtype;
  v_fp text := left(coalesce(p_fp, ''), 80);
begin
  select * into d from public.directories where togo_code = upper(coalesce(p_code, ''));
  if not found or not d.togo_enabled or not d.togo_people then return jsonb_build_object('missing', true); end if;
  -- 40 cards in 10 minutes from one phone, 600 an hour for the directory: plenty for a visitor, slow for a harvester
  delete from public.togo_card_tries where at < now() - interval '1 hour';
  if v_fp = '' or (select count(*) from public.togo_card_tries where fp = v_fp and at > now() - interval '10 minutes') >= 40
     or (select count(*) from public.togo_card_tries where fp like d.id::text || '|%') >= 600 then
    return jsonb_build_object('error', 'busy');
  end if;
  insert into public.togo_card_tries (fp) values (v_fp), (d.id::text || '|' || md5(v_fp));
  -- the company must be listed in this directory, with people on phones switched on by its owner
  select co2.* into co from public.companies co2
   where co2.id = p_company and co2.togo_people
     and exists (select 1 from public.tenants t where t.directory_id = d.id and t.company_id = co2.id);
  if not found then return jsonb_build_object('people', '[]'::jsonb); end if;
  return jsonb_build_object(
    'company', co.name,
    'building', coalesce(nullif(btrim((select name from public.properties where id = d.property_id)), ''), d.title),
    'people', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'name', btrim(x.first_name || ' ' || x.last_name),
        'first', nullif(btrim(x.first_name), ''),
        'title', case when co.show_title and btrim(x.title) <> '' then x.title end,
        'suite', nullif(btrim(x.suite), ''),
        'call', case when co.togo_call and public.togo_digits(x.phone) >= 7 then btrim(x.phone) end,
        'text', case when co.togo_text and public.togo_digits(x.mobile) >= 10 then btrim(x.mobile) end,
        'email', case when co.togo_email and x.email ~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then btrim(x.email) end))
        order by x.sort, x.last_name, x.first_name)
      from public.people x
      where x.company_id = co.id and x.show and (btrim(x.first_name) <> '' or btrim(x.last_name) <> '')), '[]'::jsonb));
end $$;
revoke all on function public.togo_card(text, uuid, text) from public, anon, authenticated;
grant execute on function public.togo_card(text, uuid, text) to service_role;

notify pgrst, 'reload schema';
