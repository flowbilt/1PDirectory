-- DP-15 (V7): the viewer's Show on a TV. Run after 57-viewer-saved.sql, BEFORE uploading the V7 code: SQL Editor ->
-- New query -> paste -> Run. Safe to run again. Then run check-viewer-tv.sql; it should end with ALL 8 CHECKS PASSED
-- (red on purpose).
--
-- Scot (2026-11-22/23): for demos, a TV (a Fire TV stick's browser, a laptop on HDMI, a smart TV's browser) opens
-- waytugo.com/tv and shows a 4-digit code; the visitor's phone enters it in the viewer's Show on a TV, and the TV draws
-- the board itself, full screen, following the phone's changes. His answers: the visitor's own logo and photo go to the
-- TV only once paired, and the pairing is deleted when it ends; anyone in the public viewer, with limits; a pairing ends
-- with Stop showing or after 2 hours without a change; a code is unused after 10 minutes; 4 digits.
--
--   viewer_tv             one TV waiting or showing: its code (4 digits), a fingerprint of the TV's secret (and, once
--                         paired, of the phone's: only that TV reads it, only that phone changes it), the visit, the
--                         design (choices, own logo and photo) with its version (and the pictures' own version, so the
--                         TV fetches them only when they change). Deleted when stopped, when a code isn't used within 10
--                         minutes, or 2 hours after the last change. Nothing is kept after.
--   viewer_tv_tries       wrong codes, per visit, for 10 minutes (5 allowed).
--   viewer_tv_new         the TV gets a code (300 TVs at once at most).
--   viewer_tv_poll        the TV checks for its code's state: waiting, paired (the design when it's newer), or gone.
--   viewer_tv_pair        the phone enters the code: once only (a used code can't be taken over).
--   viewer_tv_show        the phone sends the design shown (the pictures only when they change).
--   viewer_tv_stop        Stop showing (the phone), or the TV giving up its code: the pairing deleted.
--   viewer_events_problem gains tv_paired and tv_stopped.
-- Only the site's server functions use these; no one reads them from the console (a visit's events count the pairings).

create table if not exists public.viewer_tv (
  code         text primary key check (code ~ '^[0-9]{4}$'),
  tv_hash      text not null check (tv_hash ~ '^[0-9a-f]{64}$'),
  phone_hash   text check (phone_hash is null or phone_hash ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz not null default now(),
  paired_at    timestamptz,
  changed_at   timestamptz not null default now(),
  visit        uuid,
  config       jsonb,
  logo         text check (logo is null or (logo ~ '^data:image/(png|jpeg);base64,' and char_length(logo) <= 2000000)),
  photo        text check (photo is null or (photo ~ '^data:image/(png|jpeg);base64,' and char_length(photo) <= 2000000)),
  version      integer not null default 0,
  pics_version integer not null default 0
);
alter table public.viewer_tv enable row level security;
revoke all on public.viewer_tv from anon, authenticated;

create table if not exists public.viewer_tv_tries (
  id    bigserial primary key,
  at    timestamptz not null default now(),
  visit uuid not null
);
create index if not exists viewer_tv_tries_visit on public.viewer_tv_tries (visit, at);
alter table public.viewer_tv_tries enable row level security;
revoke all on public.viewer_tv_tries from anon, authenticated;

-- What's past its time: a code nobody used in 10 minutes; a pairing 2 hours after its last change; old wrong tries
create or replace function public.viewer_tv_tidy() returns void language sql security definer set search_path = public as $$
  delete from public.viewer_tv where (paired_at is null and created_at < now() - interval '10 minutes')
                                  or (paired_at is not null and changed_at < now() - interval '2 hours');
  delete from public.viewer_tv_tries where at < now() - interval '10 minutes';
$$;
revoke all on function public.viewer_tv_tidy() from public, anon, authenticated;

-- ─────────────────────────────────────────── the rules (= viewer-sample.mjs VISIT_EVENTS)
create or replace function public.viewer_events_problem(e jsonb) returns text
language plpgsql immutable set search_path = public as $$
begin
  if e is null then return null; end if;
  if jsonb_typeof(e) <> 'object' then return 'The events are an object.'; end if;
  if exists (select 1 from jsonb_each(e) x
             where x.key not in ('viewer_page_loaded', 'viewer_loaded_unseen', 'viewer_seen', 'viewer_initialized', 'configuration_edited',
                                 'full_preview_opened', 'full_preview_closed', 'directory_image_downloaded', 'directory_share_initiated',
                                 'directory_share_completed', 'directory_email_requested', 'directory_email_sent', 'configuration_saved',
                                 'saved_link_opened', 'saved_link_shared', 'tv_paired', 'tv_stopped', 'quote_form_opened', 'quote_submitted', 'viewer_error')
                or jsonb_typeof(x.value) <> 'number' or (x.value #>> '{}') !~ '^[0-9]+$' or (x.value #>> '{}')::numeric > 10000) then
    return 'Each event is one of the viewer''s, counted 0 to 10,000.';
  end if;
  return null;
end $$;
revoke all on function public.viewer_events_problem(jsonb) from public, anon, authenticated;

-- ─────────────────────────────────────────── the TV (the site only)
create or replace function public.viewer_tv_new(p_tv_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_code text; v_rand bytea; tries int := 0;
begin
  if p_tv_hash is null or p_tv_hash !~ '^[0-9a-f]{64}$' then return jsonb_build_object('error', 'bad'); end if;
  perform pg_advisory_xact_lock(hashtext('viewer_tv'));
  perform public.viewer_tv_tidy();
  if (select count(*) from public.viewer_tv) >= 300 then return jsonb_build_object('error', 'busy'); end if;
  loop
    -- 4 digits from a random UUID's bytes (cryptographically random), 1000 to 9999 (no leading zero to misread)
    v_rand := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    v_code := (1000 + ((get_byte(v_rand, 0) * 256 + get_byte(v_rand, 1)) * 256 + get_byte(v_rand, 2)) % 9000)::text;
    exit when not exists (select 1 from public.viewer_tv where code = v_code);
    tries := tries + 1; if tries > 50 then return jsonb_build_object('error', 'busy'); end if;
  end loop;
  insert into public.viewer_tv (code, tv_hash) values (v_code, p_tv_hash);
  return jsonb_build_object('code', v_code, 'expires_at', now() + interval '10 minutes');
end $$;
revoke all on function public.viewer_tv_new(text) from public, anon, authenticated;
grant execute on function public.viewer_tv_new(text) to service_role;

create or replace function public.viewer_tv_poll(p_code text, p_tv_hash text, p_version integer default 0, p_pics_version integer default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.viewer_tv;
begin
  select * into r from public.viewer_tv where code = p_code and tv_hash = p_tv_hash;
  if r.code is null or (r.paired_at is null and r.created_at < now() - interval '10 minutes')
     or (r.paired_at is not null and r.changed_at < now() - interval '2 hours') then
    return jsonb_build_object('state', 'gone');
  end if;
  if r.paired_at is null then return jsonb_build_object('state', 'waiting', 'expires_at', r.created_at + interval '10 minutes'); end if;
  return jsonb_build_object('state', 'paired', 'version', r.version, 'pics_version', r.pics_version)
    || case when r.version > coalesce(p_version, 0) and r.config is not null then jsonb_build_object('config', r.config) else '{}'::jsonb end
    || case when r.pics_version > coalesce(p_pics_version, 0) then jsonb_build_object('pics', true, 'logo', r.logo, 'photo', r.photo) else '{}'::jsonb end;
end $$;
revoke all on function public.viewer_tv_poll(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.viewer_tv_poll(text, text, integer, integer) to service_role;

-- ─────────────────────────────────────────── the phone (the site only)
create or replace function public.viewer_tv_pair(p_code text, p_visit uuid, p_phone_hash text)
returns text language plpgsql security definer set search_path = public as $$
declare r public.viewer_tv;
begin
  if p_visit is null or p_phone_hash is null or p_phone_hash !~ '^[0-9a-f]{64}$' then return 'bad'; end if;
  perform pg_advisory_xact_lock(hashtext('viewer_tv'));
  perform public.viewer_tv_tidy();
  if not exists (select 1 from public.viewer_visits where id = p_visit and started_at > now() - interval '1 day') then return 'visit'; end if;
  if (select count(*) from public.viewer_tv_tries where visit = p_visit) >= 5 then return 'tries'; end if;
  select * into r from public.viewer_tv where code = p_code;
  if r.code is null or p_code !~ '^[0-9]{4}$' then
    insert into public.viewer_tv_tries (visit) values (p_visit);
    return 'unknown';
  end if;
  if r.paired_at is not null then
    insert into public.viewer_tv_tries (visit) values (p_visit);
    return 'used';
  end if;
  update public.viewer_tv set paired_at = now(), changed_at = now(), phone_hash = p_phone_hash, visit = p_visit where code = p_code;
  return null;
end $$;
revoke all on function public.viewer_tv_pair(text, uuid, text) from public, anon, authenticated;
grant execute on function public.viewer_tv_pair(text, uuid, text) to service_role;

create or replace function public.viewer_tv_show(p_code text, p_phone_hash text, p_config jsonb, p_pics boolean default false, p_logo text default null, p_photo text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare problem text; v int;
begin
  problem := public.viewer_config_problem(p_config);
  if problem is not null then raise exception '%', problem using errcode = 'check_violation'; end if;
  if p_pics and ((p_logo is not null and (p_logo !~ '^data:image/(png|jpeg);base64,' or char_length(p_logo) > 2000000))
              or (p_photo is not null and (p_photo !~ '^data:image/(png|jpeg);base64,' or char_length(p_photo) > 2000000))) then
    return jsonb_build_object('error', 'picture');
  end if;
  update public.viewer_tv set config = p_config, version = version + 1, changed_at = now(),
    logo = case when p_pics then p_logo else logo end, photo = case when p_pics then p_photo else photo end,
    pics_version = case when p_pics then pics_version + 1 else pics_version end
  where code = p_code and phone_hash = p_phone_hash and paired_at is not null and changed_at > now() - interval '2 hours'
  returning version into v;
  if v is null then return jsonb_build_object('error', 'gone'); end if;
  return jsonb_build_object('version', v);
end $$;
revoke all on function public.viewer_tv_show(text, text, jsonb, boolean, text, text) from public, anon, authenticated;
grant execute on function public.viewer_tv_show(text, text, jsonb, boolean, text, text) to service_role;

create or replace function public.viewer_tv_stop(p_code text, p_hash text)
returns void language sql security definer set search_path = public as $$
  delete from public.viewer_tv where code = p_code and (phone_hash = p_hash or tv_hash = p_hash)
$$;
revoke all on function public.viewer_tv_stop(text, text) from public, anon, authenticated;
grant execute on function public.viewer_tv_stop(text, text) to service_role;

notify pgrst, 'reload schema';
