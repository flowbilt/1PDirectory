-- Confirms 62-people-to-go.sql works, signed in as each kind of person. Run after 62: SQL Editor -> New query -> paste
-- -> Run.
--
-- It ALWAYS ends with a red error message. That's on purpose: ending with an error undoes everything the
-- test did, so nothing is left behind. Read the message:
--   "ALL 10 CHECKS PASSED"  means everything works.
--   "FAILED: ..."           lists what didn't. Copy the whole message to Claude.
do $$
declare
  v_org uuid; v_other uuid; v_p uuid; v_p2 uuid; v_d uuid; v_d2 uuid; v_t uuid; v_co uuid; v_co2 uuid; v_co3 uuid;
  u_boss uuid := gen_random_uuid(); u_adm uuid := gen_random_uuid(); u_ed uuid := gen_random_uuid(); u_stray uuid := gen_random_uuid();
  r jsonb; ppl jsonb; jane jsonb; n int; i int; fails text[] := '{}';
begin
  -- An account with a building, its directory (Directory to Go on) and a touch screen; a company with four people:
  -- Jane (a full phone, a mobile, an email), Sam (an extension only), Pat (ticked not to show), and Lee (a bad email);
  -- a second company with people, and a company in another building of the account. 1Point, the account's admin and
  -- editor, and someone from another account.
  insert into public.organizations (name) values ('Phone people test') returning id into v_org;
  insert into public.organizations (name) values ('Phone people stranger') returning id into v_other;
  insert into public.properties (org_id, name) values (v_org, 'Inverness Test 40') returning id into v_p;
  insert into public.properties (org_id, name) values (v_org, 'Phone people other building') returning id into v_p2;
  insert into public.directories (property_id, slug, title) values (v_p, 'phone-people-test', 'Lobby') returning id into v_d;
  insert into public.directories (property_id, slug, title) values (v_p2, 'phone-people-other', 'Other') returning id into v_d2;
  update public.directories set togo_enabled = true, togo_code = 'PPTST2' where id = v_d;
  update public.directories set togo_enabled = true, togo_code = 'PPTST3' where id = v_d2;
  insert into public.tenants (directory_id, sort, name, suite) values (v_d, 0, 'In-Rel Test', '300') returning id into v_t;
  insert into public.tenants (directory_id, sort, name, suite) values (v_d, 1, 'Second Test Co', '310');
  insert into public.tenants (directory_id, sort, name, suite) values (v_d2, 0, 'Elsewhere Co', '1');
  select company_id into v_co from public.tenants where id = v_t;
  select company_id into v_co2 from public.tenants where directory_id = v_d and name = 'Second Test Co';
  select company_id into v_co3 from public.tenants where directory_id = v_d2;
  insert into public.people (company_id, sort, first_name, last_name, title, phone, mobile, email, show) values
    (v_co, 0, 'Jane', 'Smith', 'Office Manager', '(205) 555-0100', '205-555-0199', 'jane@inrel.test', true),
    (v_co, 1, 'Sam', 'Jones', 'Analyst', 'x204', '', '', true),
    (v_co, 2, 'Pat', 'Hidden', '', '205 555 0123', '2055550124', 'pat@inrel.test', false),
    (v_co, 3, 'Lee', 'Brown', '', '', '', 'not-an-email', true),
    (v_co2, 0, 'Kim', 'Lee', '', '2055550111', '', '', true),
    (v_co3, 0, 'Far', 'Away', '', '2055550112', '', '', true);
  insert into public.screens (directory_id, key, name, touch) values (v_d, 'phone-people-touch', 'Touch', true);
  insert into auth.users (id, email) values (u_boss, 'pp-boss@example.com'), (u_adm, 'pp-adm@example.com'), (u_ed, 'pp-ed@example.com'), (u_stray, 'pp-stray@example.com');
  insert into public.profiles (user_id, email, role, org_id) values (u_boss, 'pp-boss@example.com', 'platform_admin', null),
    (u_adm, 'pp-adm@example.com', 'org_admin', v_org), (u_ed, 'pp-ed@example.com', 'org_editor', v_org), (u_stray, 'pp-stray@example.com', 'org_admin', v_other);

  -- 1. Everything starts off: the page lists tenants with no cards, and a card has nothing
  r := public.togo_page('PPTST2');
  if (r -> 'dir' ->> 'cards')::boolean or exists (select 1 from jsonb_array_elements(r -> 'tenants') x where x ? 'c') then fails := fails || '1 the page'::text; end if;
  if public.togo_card('PPTST2', v_co, 'fp-one') is distinct from '{"missing": true}'::jsonb then fails := fails || '1 the card'::text; end if;

  -- 2. The customer's admin can't switch the premium on, directly or through the switch
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', u_adm, 'role', 'authenticated')::text, true);
  begin
    update public.directories set togo_people = true where id = v_d;
    fails := fails || '2 the admin switched it on'::text;
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.togo_people_set(v_d, true, 'mine');
    fails := fails || '2 the admin used the switch'::text;
  exception when insufficient_privilege then null;
  end;
  -- ...but still saves the rest of the directory as before
  begin
    update public.directories set subtitle = 'Main lobby' where id = v_d;
  exception when others then fails := fails || format('2 the rest of the directory: %s', sqlerrm);
  end;

  -- 3. 1Point switches it on only with a note; who and when are kept, and logged
  perform set_config('request.jwt.claims', json_build_object('sub', u_boss, 'role', 'authenticated')::text, true);
  begin
    perform public.togo_people_set(v_d, true, '  ');
    fails := fails || '3 on without a note'::text;
  exception when check_violation then null;
  end;
  begin
    r := public.togo_people_set(v_d, true, 'Form signed 11/25, Test Person');
  exception when others then fails := fails || format('3 1Point: %s', sqlerrm);
  end;
  if not exists (select 1 from public.directories where id = v_d and togo_people and togo_people_note = 'Form signed 11/25, Test Person'
                   and togo_people_by = u_boss and togo_people_at > now() - interval '1 minute')
     or not exists (select 1 from public.audit_log where entity_id = v_d and action = 'togo_people') then
    fails := fails || '3 kept and logged'::text;
  end if;

  -- 4. With the premium on, a company's people stay off phones until its owner switches them on
  perform set_config('role', 'postgres', true);
  r := public.togo_page('PPTST2');
  if not (r -> 'dir' ->> 'cards')::boolean or exists (select 1 from jsonb_array_elements(r -> 'tenants') x where x ? 'c') then fails := fails || '4 the page'::text; end if;
  if public.togo_card('PPTST2', v_co, 'fp-one') -> 'people' <> '[]'::jsonb then fails := fails || '4 the card'::text; end if;

  -- 5. Signed in as the account's editor: people on phones for In-Rel, Call, Text and Email; a mobile number saved
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', u_ed, 'role', 'authenticated')::text, true);
  begin
    update public.companies set togo_people = true, togo_call = true, togo_text = true, togo_email = true, show_title = true where id = v_co;
    get diagnostics n = row_count;
    update public.people set mobile = '205-555-0199' where company_id = v_co and first_name = 'Jane';
    if n <> 1 then fails := fails || '5 the editor''s switches'::text; end if;
  exception when others then fails := fails || format('5 the editor: %s', sqlerrm);
  end;
  -- ...and someone from another account can't
  perform set_config('request.jwt.claims', json_build_object('sub', u_stray, 'role', 'authenticated')::text, true);
  update public.companies set togo_people = true where id = v_co2;
  get diagnostics n = row_count;
  if n <> 0 then fails := fails || '5 a stranger switched it'::text; end if;
  perform set_config('role', 'postgres', true);

  -- 6. The page marks In-Rel's card with its 3 people shown (not Pat), and nobody's details
  r := public.togo_page('PPTST2');
  if (select x ->> 'c' from jsonb_array_elements(r -> 'tenants') x where x ->> 'name' = 'In-Rel Test') is distinct from v_co::text
     or (select (x ->> 'shown')::int from jsonb_array_elements(r -> 'tenants') x where x ->> 'name' = 'In-Rel Test') <> 3
     or exists (select 1 from jsonb_array_elements(r -> 'tenants') x where x ->> 'name' = 'Second Test Co' and x ? 'c')
     or r::text like '%555%' or r::text like '%@inrel%' then
    fails := fails || '6 the page'::text;
  end if;

  -- 7. The card: Jane with Call, Text and Email; Sam's extension can't be called; Lee's email isn't one; Pat not there
  r := public.togo_card('PPTST2', v_co, 'fp-one');
  ppl := r -> 'people';
  jane := (select x from jsonb_array_elements(ppl) x where x ->> 'name' = 'Jane Smith');
  if jsonb_array_length(ppl) <> 3 or r ->> 'company' <> 'In-Rel Test' or r ->> 'building' <> 'Inverness Test 40'
     or jane ->> 'call' <> '(205) 555-0100' or jane ->> 'text' <> '205-555-0199' or jane ->> 'email' <> 'jane@inrel.test'
     or jane ->> 'title' <> 'Office Manager' or jane ->> 'first' <> 'Jane'
     or (select x from jsonb_array_elements(ppl) x where x ->> 'name' = 'Sam Jones') ?| array['call', 'text', 'email']
     or (select x from jsonb_array_elements(ppl) x where x ->> 'name' = 'Lee Brown') ? 'email'
     or r::text like '%Pat%' then
    fails := fails || format('7 the card: %s', r);
  end if;
  -- only the actions ticked: Text off takes the mobile away, Title off the title
  update public.companies set togo_text = false, show_title = false where id = v_co;
  jane := (select x from jsonb_array_elements(public.togo_card('PPTST2', v_co, 'fp-one') -> 'people') x where x ->> 'name' = 'Jane Smith');
  if jane ? 'text' or jane ? 'title' or not jane ? 'call' then fails := fails || '7 only the actions ticked'::text; end if;
  update public.companies set togo_text = true, show_title = true where id = v_co;

  -- 8. Only a company listed in that directory: another building's company, or a wrong code, gives nothing
  update public.companies set togo_people = true where id = v_co3;
  if public.togo_card('PPTST2', v_co3, 'fp-one') -> 'people' <> '[]'::jsonb then fails := fails || '8 another building'::text; end if;
  if public.togo_card('PPTST3', v_co3, 'fp-one') is distinct from '{"missing": true}'::jsonb then fails := fails || '8 premium off there'::text; end if;
  if public.togo_card('ZZZZZ9', v_co, 'fp-one') is distinct from '{"missing": true}'::jsonb then fails := fails || '8 a wrong code'::text; end if;

  -- 9. Touch screens are unchanged: their people follow the touch switch, not the phone one
  r := public.screen_state('phone-people-touch', null, null, null);
  if exists (select 1 from jsonb_array_elements(r -> 'tenants') x where jsonb_array_length(coalesce(x -> 'people', '[]'::jsonb)) > 0) then
    fails := fails || '9 phones switched on touch'::text;
  end if;
  update public.companies set show_people = true, togo_people = false where id = v_co;
  r := public.screen_state('phone-people-touch', null, null, null);
  if (select jsonb_array_length(x -> 'people') from jsonb_array_elements(r -> 'tenants') x where x ->> 'name' = 'In-Rel Test') <> 3 then
    fails := fails || '9 touch on its own'::text;
  end if;
  if public.togo_card('PPTST2', v_co, 'fp-one') -> 'people' <> '[]'::jsonb then fails := fails || '9 touch switched phones'::text; end if;
  update public.companies set togo_people = true where id = v_co;

  -- 10. One phone opening cards quickly is slowed down; another phone isn't
  delete from public.togo_card_tries;
  for i in 1..40 loop r := public.togo_card('PPTST2', v_co, 'fp-fast'); end loop;
  if r ? 'error' then fails := fails || '10 slowed too soon'::text; end if;
  if public.togo_card('PPTST2', v_co, 'fp-fast') ->> 'error' is distinct from 'busy' then fails := fails || '10 not slowed'::text; end if;
  if public.togo_card('PPTST2', v_co, 'fp-calm') ? 'error' then fails := fails || '10 another phone'::text; end if;

  if array_length(fails, 1) is null then
    raise exception 'ALL 10 CHECKS PASSED (this red message is expected: it undoes the test data)';
  else
    raise exception 'FAILED: %', array_to_string(fails, '; ');
  end if;
end $$;
