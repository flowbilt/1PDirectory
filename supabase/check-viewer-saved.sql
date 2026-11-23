-- Confirms 57-viewer-saved.sql works. Run after 57: SQL Editor -> New query -> paste -> Run.
--
-- It ALWAYS ends with a red error message. That's on purpose: ending with an error undoes everything the
-- test did, so nothing is left behind. Read the message:
--   "ALL 9 CHECKS PASSED"  means everything works.
--   "FAILED: ..."          lists what didn't. Copy the whole message to Claude.
do $$
declare
  v1 uuid := gen_random_uuid(); v2 uuid := gen_random_uuid(); v3 uuid := gen_random_uuid(); fails text[] := '{}';
  c jsonb := '{"v": 2, "kind": "directory", "name": "Check Tower", "subtitle": "", "tenants": 8, "shape": "portrait", "weather": true, "qr": false, "places": false, "contacts": true, "news": true, "look": "dark", "logo": "own", "photo": "sample", "rows": [], "type": ""}';
  c2 jsonb := '{"v": 2, "kind": "directory", "name": "Check Tower B", "subtitle": "", "tenants": 8, "shape": "portrait", "weather": true, "qr": false, "places": false, "contacts": true, "news": true, "look": "dark", "logo": "sample", "photo": "sample", "rows": [], "type": ""}';
  logo text := 'data:image/png;base64,iVBORw0KGgo='; r jsonb; r2 jsonb; code1 text; n int; why text;
begin
  perform set_config('role', 'service_role', true);
  perform public.viewer_record(v1, c, 10, 2, null, '{"utm_source": "meta", "utm_campaign": "check"}', '{"viewer_page_loaded": 1}', null, 'phone', 'other', null, 0, null);
  perform public.viewer_record(v2, c, 10, 2, null, '{}', '{"viewer_page_loaded": 1}', null, null, null, null, 0, null);
  -- 1. A kept visit saves: a code without look-alikes, the logo kept, the visit's campaign with it
  r := public.viewer_save(v1, c, logo, null, '{"utm_source": "meta", "utm_campaign": "check", "saved": "ZZZZZZZZ"}');
  code1 := r ->> 'code';
  if code1 is null or code1 !~ '^[2-9ABCDEFGHJKMNPQRSTUVWXYZ]{8}$' then fails := fails || format('1 %s', r); end if;
  if not exists (select 1 from public.viewer_saved where code = code1 and has_logo and not has_photo and source = '{"utm_source": "meta", "utm_campaign": "check"}'
                   and expires_at between now() + interval '364 days' and now() + interval '367 days') then fails := fails || '1 kept'::text; end if;
  -- 2. The same design saved again by the same visit: the same code
  r2 := public.viewer_save(v1, c, logo, null, '{}');
  if r2 ->> 'code' is distinct from code1 or (r2 ->> 'again')::boolean is not true then fails := fails || format('2 %s', r2); end if;
  -- 3. A different design (or a different logo): a new code
  r2 := public.viewer_save(v1, c2, null, null, '{}');
  if r2 ->> 'code' is null or r2 ->> 'code' = code1 then fails := fails || format('3 %s', r2); end if;
  -- 4. Opened by its code (any case): the choices and the logo, counted
  r2 := public.viewer_saved_open(lower(code1));
  if r2 -> 'config' <> c or r2 ->> 'logo' <> logo or r2 ->> 'photo' is not null then fails := fails || format('4 %s', r2); end if;
  perform public.viewer_saved_open(code1);
  if (select opens from public.viewer_saved where code = code1) <> 2 then fails := fails || '4 opens'::text; end if;
  -- 5. Past its 12 months: missing, and deleted at the next save; a code never saved, or a bad one: missing
  update public.viewer_saved set expires_at = now() - interval '1 second' where code = code1;
  if (public.viewer_saved_open(code1) ->> 'missing')::boolean is not true then fails := fails || '5 expired opened'::text; end if;
  perform public.viewer_save(v2, c2, null, null, null);
  if exists (select 1 from public.viewer_saved where code = code1) then fails := fails || '5 not deleted'::text; end if;
  if (public.viewer_saved_open('ABCDEFGH') ->> 'missing')::boolean is not true or (public.viewer_saved_open('0O1I0O1I') ->> 'missing')::boolean is not true then fails := fails || '5 missing'::text; end if;
  -- 6. The limits: a visit that wasn't kept; 10 a visit; a picture that isn't one
  if public.viewer_save(v3, c, null, null, null) ->> 'error' is distinct from 'visit' then fails := fails || '6 visit'::text; end if;
  for n in 1..12 loop r2 := public.viewer_save(v2, jsonb_set(c2, '{tenants}', to_jsonb(4 + n)), null, null, null); end loop;
  if r2 ->> 'error' is distinct from 'visit-limit' or (select count(*) from public.viewer_saved where visit = v2) <> 10 then fails := fails || format('6 limit %s', r2); end if;
  if public.viewer_save(v1, c, 'javascript:alert(1)', null, null) ->> 'error' is distinct from 'picture' then fails := fails || '6 picture'::text; end if;
  -- 7. Choices the viewer can't make are refused
  begin perform public.viewer_save(v1, jsonb_set(c, '{kind}', '"billboard"'), null, null, null); fails := fails || '7 accepted'::text;
  exception when check_violation then null; end;
  -- 8. Permission to contact: kept with its words and the saved code; a bad address refused; 3 a visit; 12 months
  why := public.viewer_contact_add(v1, 'pat@example.com', 'WayTuGo (1Point USA) may contact me about this directory.', r ->> 'code');
  if why is not null or not exists (select 1 from public.viewer_contacts where visit = v1 and email = 'pat@example.com' and code = r ->> 'code'
                                     and expires_at between now() + interval '364 days' and now() + interval '367 days') then fails := fails || format('8 %s', why); end if;
  if public.viewer_contact_add(v1, 'not an address', 'x', null) is distinct from 'bad' then fails := fails || '8 bad'::text; end if;
  perform public.viewer_contact_add(v1, 'b@example.com', 'x', null); perform public.viewer_contact_add(v1, 'c@example.com', 'x', null);
  if public.viewer_contact_add(v1, 'd@example.com', 'x', null) is distinct from 'visit-limit' then fails := fails || '8 limit'::text; end if;
  if public.viewer_contact_add(v3, 'e@example.com', 'x', null) is distinct from 'visit' then fails := fails || '8 visit'::text; end if;
  update public.viewer_contacts set expires_at = now() - interval '1 second' where email = 'b@example.com';
  perform public.viewer_contact_add(v2, 'f@example.com', 'x', null);
  if exists (select 1 from public.viewer_contacts where email = 'b@example.com') then fails := fails || '8 not deleted'::text; end if;
  -- 9. A visit opened from a saved link keeps its code in the source, with the new events; a bad code refused
  perform public.viewer_record(v3, null, 0, 0, null, '{"utm_source": "saved_link", "saved": "K7M2QX9P"}',
    '{"viewer_page_loaded": 1, "saved_link_opened": 1, "configuration_saved": 1, "saved_link_shared": 1, "directory_email_requested": 1}', null, null, null, null, 0, null);
  if not exists (select 1 from public.viewer_visits where id = v3 and source ->> 'saved' = 'K7M2QX9P' and (events ->> 'saved_link_opened')::int = 1) then fails := fails || '9 kept'::text; end if;
  begin perform public.viewer_record(gen_random_uuid(), null, 0, 0, null, '{"saved": "nope"}', null, null, null, null, null, 0, null); fails := fails || '9 bad code accepted'::text;
  exception when check_violation then null; end;
  perform set_config('role', 'none', true);
  if array_length(fails, 1) is null then
    raise exception 'ALL 9 CHECKS PASSED (this red message is expected: it undoes the test data)';
  else
    raise exception 'FAILED: %', array_to_string(fails, '; ');
  end if;
end $$;
