-- DP-15 (V6): the viewer's saved links and contact permission. Run after 56-viewer-seen.sql, BEFORE uploading the V6
-- code: SQL Editor -> New query -> paste -> Run. Safe to run again. Then run check-viewer-saved.sql; it should end with
-- ALL 9 CHECKS PASSED (red on purpose).
--
-- The Directory Builder hand-off (2026-11-23): save a configuration, reopen it by a link, share it with another
-- decision-maker, and email it with an appropriate consent. Scot's answers: links last 12 months; the visitor's own
-- logo and photo are saved with them ("For the sake of the campaign it will be necessary to save them"); the link is
-- waytugo.com/v/CODE; its code is separate from the quote code; an unticked box for permission to contact, the
-- addresses kept 12 months.
--
--   viewer_saved           one saved design: its code (8 letters and digits without look-alikes: no 0/O, 1/I/L), the
--                          choices, the visitor's own logo and photo (as their browser shrank them, data: URLs), the
--                          visit that saved it and its source (the campaign), how often it's been opened. Kept 12 months
--                          from the save, then deleted with its pictures (or sooner from the console).
--   viewer_save            the site saves one (limits: a visit kept in the last day, 10 a visit, 500 a day; the same
--                          design saved again by the same visit gets its code back). Returns {code} or {error}.
--   viewer_saved_open      the site opens one by its code: {config, logo, photo, created_at, expires_at}, counted; or
--                          {missing: true} (never saved, deleted, or past its 12 months).
--   viewer_contacts        who ticked "WayTuGo (1Point USA) may contact me about this directory" when emailing
--                          themselves a copy: the address, when, the exact words they agreed to, the visit and saved
--                          code. Kept 12 months, then deleted (or sooner from the console). Without the tick nothing is
--                          kept, as before.
--   viewer_contact_add     the site adds one (3 a visit).
--   viewer_events_problem  gains configuration_saved, saved_link_opened, saved_link_shared, directory_email_requested.
--   viewer_source_problem  gains "saved": the code of the saved link a visit was opened from.
-- Only platform admins read or delete these (the console); only the site's server functions add them.

create table if not exists public.viewer_saved (
  code        text primary key check (code ~ '^[2-9ABCDEFGHJKMNPQRSTUVWXYZ]{8}$'),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '12 months',
  visit       uuid not null,
  config      jsonb not null,
  logo        text check (logo is null or (logo ~ '^data:image/(png|jpeg);base64,' and char_length(logo) <= 2000000)),
  photo       text check (photo is null or (photo ~ '^data:image/(png|jpeg);base64,' and char_length(photo) <= 2000000)),
  has_logo    boolean generated always as (logo is not null) stored,
  has_photo   boolean generated always as (photo is not null) stored,
  fingerprint text not null,                     -- md5 of the choices and pictures: the same design saved again
  source      jsonb not null default '{}'::jsonb,
  opens       integer not null default 0,
  last_opened timestamptz
);
create index if not exists viewer_saved_created on public.viewer_saved (created_at desc);
create index if not exists viewer_saved_visit on public.viewer_saved (visit);
alter table public.viewer_saved enable row level security;
drop policy if exists viewer_saved_read on public.viewer_saved;
create policy viewer_saved_read on public.viewer_saved for select to authenticated using (public.is_platform_admin());
drop policy if exists viewer_saved_remove on public.viewer_saved;
create policy viewer_saved_remove on public.viewer_saved for delete to authenticated using (public.is_platform_admin());
revoke all on public.viewer_saved from anon;
revoke insert, update on public.viewer_saved from authenticated;
grant select, delete on public.viewer_saved to authenticated;

create table if not exists public.viewer_contacts (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '12 months',
  visit      uuid not null,
  email      text not null check (char_length(email) <= 254 and email ~* '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$'),
  wording    text not null check (char_length(wording) between 1 and 300),
  code       text check (code is null or code ~ '^[2-9ABCDEFGHJKMNPQRSTUVWXYZ]{8}$')
);
create index if not exists viewer_contacts_visit on public.viewer_contacts (visit);
alter table public.viewer_contacts enable row level security;
drop policy if exists viewer_contacts_read on public.viewer_contacts;
create policy viewer_contacts_read on public.viewer_contacts for select to authenticated using (public.is_platform_admin());
drop policy if exists viewer_contacts_remove on public.viewer_contacts;
create policy viewer_contacts_remove on public.viewer_contacts for delete to authenticated using (public.is_platform_admin());
revoke all on public.viewer_contacts from anon;
revoke insert, update on public.viewer_contacts from authenticated;
grant select, delete on public.viewer_contacts to authenticated;

-- ─────────────────────────────────────────── the rules (= viewer-sample.mjs VISIT_EVENTS, SAVED_RE)
create or replace function public.viewer_events_problem(e jsonb) returns text
language plpgsql immutable set search_path = public as $$
begin
  if e is null then return null; end if;
  if jsonb_typeof(e) <> 'object' then return 'The events are an object.'; end if;
  if exists (select 1 from jsonb_each(e) x
             where x.key not in ('viewer_page_loaded', 'viewer_loaded_unseen', 'viewer_seen', 'viewer_initialized', 'configuration_edited',
                                 'full_preview_opened', 'full_preview_closed', 'directory_image_downloaded', 'directory_share_initiated',
                                 'directory_share_completed', 'directory_email_requested', 'directory_email_sent', 'configuration_saved',
                                 'saved_link_opened', 'saved_link_shared', 'quote_form_opened', 'quote_submitted', 'viewer_error')
                or jsonb_typeof(x.value) <> 'number' or (x.value #>> '{}') !~ '^[0-9]+$' or (x.value #>> '{}')::numeric > 10000) then
    return 'Each event is one of the viewer''s, counted 0 to 10,000.';
  end if;
  return null;
end $$;
revoke all on function public.viewer_events_problem(jsonb) from public, anon, authenticated;

create or replace function public.viewer_source_problem(s jsonb) returns text
language sql immutable set search_path = public as $$
  select case when jsonb_typeof(coalesce(s, '{}'::jsonb)) <> 'object'
                or exists (select 1 from jsonb_each(coalesce(s, '{}'::jsonb)) e
                           where e.key not in ('page', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'saved')
                              or jsonb_typeof(e.value) <> 'string' or char_length(e.value #>> '{}') > 200
                              or (e.key = 'saved' and (e.value #>> '{}') !~ '^[2-9ABCDEFGHJKMNPQRSTUVWXYZ]{8}$'))
              then 'The source is the page, the ad''s utm_ words (each up to 200 characters) and a saved link''s code.' end
$$;
revoke all on function public.viewer_source_problem(jsonb) from public, anon, authenticated;

-- ─────────────────────────────────────────── saving and opening (the site only)
create or replace function public.viewer_save(p_visit uuid, p_config jsonb, p_logo text default null, p_photo text default null, p_source jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare problem text; v_fp text; v_code text; v_src jsonb; alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; i int; tries int := 0; v_rand bytea;
begin
  if p_visit is null or p_config is null then return jsonb_build_object('error', 'bad'); end if;
  problem := public.viewer_config_problem(p_config);
  if problem is not null then raise exception '%', problem using errcode = 'check_violation'; end if;
  if p_logo is not null and (p_logo !~ '^data:image/(png|jpeg);base64,' or char_length(p_logo) > 2000000) then return jsonb_build_object('error', 'picture'); end if;
  if p_photo is not null and (p_photo !~ '^data:image/(png|jpeg);base64,' or char_length(p_photo) > 2000000) then return jsonb_build_object('error', 'picture'); end if;
  v_src := coalesce(p_source, '{}'::jsonb) - 'saved';
  problem := public.viewer_source_problem(v_src);
  if problem is not null then v_src := '{}'::jsonb; end if;
  perform pg_advisory_xact_lock(hashtext('viewer_save'));
  delete from public.viewer_saved where expires_at < now();
  if not exists (select 1 from public.viewer_visits where id = p_visit and started_at > now() - interval '1 day') then return jsonb_build_object('error', 'visit'); end if;
  v_fp := md5(p_config::text || '|' || coalesce(md5(p_logo), '-') || '|' || coalesce(md5(p_photo), '-'));
  select code into v_code from public.viewer_saved where visit = p_visit and fingerprint = v_fp;
  if v_code is not null then return jsonb_build_object('code', v_code, 'again', true); end if;
  if (select count(*) from public.viewer_saved where visit = p_visit) >= 10 then return jsonb_build_object('error', 'visit-limit'); end if;
  if (select count(*) from public.viewer_saved where created_at > now() - interval '1 day') >= 500 then return jsonb_build_object('error', 'daily-limit'); end if;
  loop
    v_code := '';
    -- from a random UUID's bytes (gen_random_uuid is cryptographically random; bytes 6 and 8 carry its version and
    -- variant, so they're skipped)
    v_rand := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    foreach i in array array[0, 1, 2, 3, 4, 5, 9, 10] loop v_code := v_code || substr(alphabet, 1 + get_byte(v_rand, i) % 31, 1); end loop;
    exit when not exists (select 1 from public.viewer_saved where code = v_code);
    tries := tries + 1; if tries > 20 then return jsonb_build_object('error', 'busy'); end if;
  end loop;
  insert into public.viewer_saved (code, visit, config, logo, photo, fingerprint, source)
  values (v_code, p_visit, p_config, p_logo, p_photo, v_fp, v_src);
  return jsonb_build_object('code', v_code);
end $$;
revoke all on function public.viewer_save(uuid, jsonb, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.viewer_save(uuid, jsonb, text, text, jsonb) to service_role;

create or replace function public.viewer_saved_open(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.viewer_saved;
begin
  if p_code is null or upper(p_code) !~ '^[2-9ABCDEFGHJKMNPQRSTUVWXYZ]{8}$' then return jsonb_build_object('missing', true); end if;
  update public.viewer_saved set opens = least(opens + 1, 1000000), last_opened = now()
  where code = upper(p_code) and expires_at > now() returning * into r;
  if r.code is null then return jsonb_build_object('missing', true); end if;
  return jsonb_build_object('code', r.code, 'config', r.config, 'logo', r.logo, 'photo', r.photo, 'created_at', r.created_at, 'expires_at', r.expires_at);
end $$;
revoke all on function public.viewer_saved_open(text) from public, anon, authenticated;
grant execute on function public.viewer_saved_open(text) to service_role;

create or replace function public.viewer_contact_add(p_visit uuid, p_email text, p_wording text, p_code text default null)
returns text language plpgsql security definer set search_path = public as $$
begin
  if p_visit is null or p_email is null or char_length(p_email) > 254 or p_email !~* '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$'
     or p_wording is null or char_length(p_wording) not between 1 and 300 then return 'bad'; end if;
  if p_code is not null and p_code !~ '^[2-9ABCDEFGHJKMNPQRSTUVWXYZ]{8}$' then p_code := null; end if;
  perform pg_advisory_xact_lock(hashtext('viewer_contact_add'));
  delete from public.viewer_contacts where expires_at < now();
  if not exists (select 1 from public.viewer_visits where id = p_visit and started_at > now() - interval '1 day') then return 'visit'; end if;
  if (select count(*) from public.viewer_contacts where visit = p_visit) >= 3 then return 'visit-limit'; end if;
  insert into public.viewer_contacts (visit, email, wording, code) values (p_visit, p_email, p_wording, p_code);
  return null;
end $$;
revoke all on function public.viewer_contact_add(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.viewer_contact_add(uuid, text, text, text) to service_role;

notify pgrst, 'reload schema';
