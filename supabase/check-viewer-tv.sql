-- Confirms 58-viewer-tv.sql works. Run after 58: SQL Editor -> New query -> paste -> Run.
--
-- It ALWAYS ends with a red error message. That's on purpose: ending with an error undoes everything the
-- test did, so nothing is left behind. Read the message:
--   "ALL 8 CHECKS PASSED"  means everything works.
--   "FAILED: ..."          lists what didn't. Copy the whole message to Claude.
do $$
declare
  v1 uuid := gen_random_uuid(); v2 uuid := gen_random_uuid(); fails text[] := '{}';
  tv text := repeat('a', 64); tv2 text := repeat('b', 64); ph text := repeat('c', 64); ph2 text := repeat('d', 64);
  c jsonb := '{"v": 2, "kind": "directory", "name": "TV Tower", "subtitle": "", "tenants": 8, "shape": "portrait", "weather": true, "qr": false, "places": false, "contacts": true, "news": true, "look": "dark", "logo": "own", "photo": "sample", "rows": [], "type": ""}';
  v_logo text := 'data:image/png;base64,iVBORw0KGgo='; r jsonb; code1 text; code2 text; why text; i int;
begin
  perform set_config('role', 'service_role', true);
  perform public.viewer_record(v1, null, 0, 0, null, '{}', '{"viewer_page_loaded": 1}', null, null, null, null, 0, null);
  perform public.viewer_record(v2, null, 0, 0, null, '{}', '{"viewer_page_loaded": 1}', null, null, null, null, 0, null);
  -- 1. A TV gets a 4-digit code (1000 to 9999); it's waiting; another secret can't read it
  r := public.viewer_tv_new(tv); code1 := r ->> 'code';
  if code1 is null or code1 !~ '^[1-9][0-9]{3}$' then fails := fails || format('1 %s', r); end if;
  if public.viewer_tv_poll(code1, tv, 0, 0) ->> 'state' <> 'waiting' then fails := fails || '1 waiting'::text; end if;
  if public.viewer_tv_poll(code1, tv2, 0, 0) ->> 'state' <> 'gone' then fails := fails || '1 another secret'::text; end if;
  -- 2. The phone pairs once; the code can't be taken over
  why := public.viewer_tv_pair(code1, v1, ph);
  if why is not null then fails := fails || format('2 %s', why); end if;
  if public.viewer_tv_pair(code1, v2, ph2) is distinct from 'used' then fails := fails || '2 used'::text; end if;
  -- 3. The design shown (the pictures with it), then a change without them: the TV gets each when it's newer
  r := public.viewer_tv_show(code1, ph, c, true, v_logo, null);
  if (r ->> 'version')::int <> 1 then fails := fails || format('3 %s', r); end if;
  r := public.viewer_tv_poll(code1, tv, 0, 0);
  if r ->> 'state' <> 'paired' or r -> 'config' <> c or r ->> 'logo' <> v_logo or (r ->> 'pics_version')::int <> 1 then fails := fails || format('3 poll %s', r); end if;
  perform public.viewer_tv_show(code1, ph, jsonb_set(c, '{name}', '"TV Tower B"'), false, null, null);
  r := public.viewer_tv_poll(code1, tv, 1, 1);
  if r -> 'config' ->> 'name' <> 'TV Tower B' or r ? 'logo' or (select t.logo from public.viewer_tv t where t.code = code1) <> v_logo then fails := fails || format('3 kept %s', r); end if;
  if public.viewer_tv_poll(code1, tv, 2, 1) ? 'config' then fails := fails || '3 nothing newer'::text; end if;
  -- 4. Only the paired phone changes it
  if public.viewer_tv_show(code1, ph2, c, false, null, null) ->> 'error' <> 'gone' then fails := fails || '4 another phone'::text; end if;
  -- 5. Wrong codes: 5 a visit, then refused even for a good one
  r := public.viewer_tv_new(tv2); code2 := r ->> 'code';
  for i in 1..5 loop perform public.viewer_tv_pair(case when code2 = '0000' then '0001' else '0000' end, v2, ph2); end loop;
  if public.viewer_tv_pair(code2, v2, ph2) is distinct from 'tries' then fails := fails || '5 tries'::text; end if;
  if public.viewer_tv_pair(code2, gen_random_uuid(), ph2) is distinct from 'visit' then fails := fails || '5 visit'::text; end if;
  -- 6. Stop showing: the pairing deleted, pictures and all; the TV sees it's gone
  perform public.viewer_tv_stop(code1, ph);
  if exists (select 1 from public.viewer_tv where code = code1) or public.viewer_tv_poll(code1, tv, 0, 0) ->> 'state' <> 'gone' then fails := fails || '6 stop'::text; end if;
  -- 7. A code unused for 10 minutes, and a pairing 2 hours after its last change, are gone (and deleted at the next)
  update public.viewer_tv set created_at = now() - interval '11 minutes' where code = code2;
  if public.viewer_tv_poll(code2, tv2, 0, 0) ->> 'state' <> 'gone' then fails := fails || '7 code'::text; end if;
  r := public.viewer_tv_new(tv); perform public.viewer_tv_pair(r ->> 'code', v1, ph);
  update public.viewer_tv set changed_at = now() - interval '121 minutes' where code = r ->> 'code';
  if public.viewer_tv_poll(r ->> 'code', tv, 0, 0) ->> 'state' <> 'gone' or public.viewer_tv_show(r ->> 'code', ph, c, false, null, null) ->> 'error' <> 'gone' then fails := fails || '7 idle'::text; end if;
  perform public.viewer_tv_new(tv2);
  if exists (select 1 from public.viewer_tv where code in (code2, r ->> 'code')) then fails := fails || '7 deleted'::text; end if;
  -- 8. The events; nobody but the site reaches the tables
  perform public.viewer_record(v1, null, 0, 0, null, '{}', '{"tv_paired": 1, "tv_stopped": 1}', null, null, null, null, 0, null);
  if (select (events ->> 'tv_paired')::int from public.viewer_visits where id = v1) <> 1 then fails := fails || '8 events'::text; end if;
  if has_table_privilege('anon', 'public.viewer_tv', 'select') or has_table_privilege('authenticated', 'public.viewer_tv', 'select') then fails := fails || '8 privileges'::text; end if;
  perform set_config('role', 'none', true);
  if array_length(fails, 1) is null then
    raise exception 'ALL 8 CHECKS PASSED (this red message is expected: it undoes the test data)';
  else
    raise exception 'FAILED: %', array_to_string(fails, '; ');
  end if;
end $$;
