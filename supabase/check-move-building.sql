-- Confirms 61-move-building.sql works, signed in as each kind of person. Run after 61: SQL Editor -> New query -> paste
-- -> Run.
--
-- It ALWAYS ends with a red error message. That's on purpose: ending with an error undoes everything the
-- test did, so nothing is left behind. Read the message:
--   "ALL 7 CHECKS PASSED"  means everything works.
--   "FAILED: ..."          lists what didn't. Copy the whole message to Claude.
do $$
declare
  v_demo uuid; v_cust uuid; v_b uuid; v_c uuid; v_own uuid; v_d uuid; v_t uuid; v_co uuid; v_code text;
  u_boss uuid := gen_random_uuid(); u_rep1 uuid := gen_random_uuid(); u_rep2 uuid := gen_random_uuid(); u_rep3 uuid := gen_random_uuid();
  u_cadm uuid := gen_random_uuid(); u_cpart uuid := gen_random_uuid();
  n int; fails text[] := '{}';
begin
  -- A demo account with the demo building (a directory, tenant, company and screen) and a generic sample building;
  -- three salespeople: one limited to both buildings, one limited to the demo building only, one with all buildings.
  -- A customer account with its own building, its admin (all buildings), and an editor limited to its own building.
  insert into public.organizations (name) values ('Move test demo') returning id into v_demo;
  insert into public.organizations (name) values ('Move test customer') returning id into v_cust;
  insert into public.properties (org_id, name) values (v_demo, 'Move test demo building') returning id into v_b;
  insert into public.properties (org_id, name) values (v_demo, 'Move test sample') returning id into v_c;
  insert into public.properties (org_id, name) values (v_cust, 'Move test customer own') returning id into v_own;
  insert into public.directories (property_id, slug, title) values (v_b, 'move-test-demo', 'Demo') returning id into v_d;
  insert into public.tenants (directory_id, sort, name, suite) values (v_d, 0, 'Acme Law', '100') returning id into v_t;
  select company_id into v_co from public.tenants where id = v_t;
  insert into public.screens (directory_id, key, name) values (v_d, 'move-test-s1', 'Demo screen');
  update public.directories set togo_enabled = true, togo_code = 'MVTST2' where id = v_d;
  insert into auth.users (id, email) values (u_boss, 'm-boss@example.com'), (u_rep1, 'm-rep1@example.com'), (u_rep2, 'm-rep2@example.com'),
    (u_rep3, 'm-rep3@example.com'), (u_cadm, 'm-cadm@example.com'), (u_cpart, 'm-cpart@example.com');
  insert into public.profiles (user_id, email, role, org_id, all_buildings) values
    (u_boss, 'm-boss@example.com', 'platform_admin', null, true),
    (u_rep1, 'm-rep1@example.com', 'org_editor', v_demo, false), (u_rep2, 'm-rep2@example.com', 'org_editor', v_demo, false),
    (u_rep3, 'm-rep3@example.com', 'org_editor', v_demo, true),
    (u_cadm, 'm-cadm@example.com', 'org_admin', v_cust, true), (u_cpart, 'm-cpart@example.com', 'org_editor', v_cust, false);
  insert into public.profile_properties (user_id, property_id) values (u_rep1, v_b), (u_rep1, v_c), (u_rep2, v_b), (u_cpart, v_own);
  perform set_config('role', 'authenticated', true);

  -- 1. A salesperson can't move the building to the customer, and the customer can't take it
  perform set_config('request.jwt.claims', json_build_object('sub', u_rep3, 'role', 'authenticated')::text, true);
  begin
    update public.properties set org_id = v_cust where id = v_b;
    fails := fails || '1 a salesperson moved it'::text;
  exception when others then null;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', u_cadm, 'role', 'authenticated')::text, true);
  update public.properties set org_id = v_cust where id = v_b;
  get diagnostics n = row_count;
  if n <> 0 then fails := fails || '1 the customer took it'::text; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_boss, 'role', 'authenticated')::text, true);
  if (select org_id from public.properties where id = v_b) <> v_demo then fails := fails || '1 it moved'::text; end if;

  -- 2. 1Point moves it
  begin
    update public.properties set org_id = v_cust where id = v_b;
  exception when others then fails := fails || format('2 1Point moving it: %s', sqlerrm);
  end;
  if (select org_id from public.properties where id = v_b) is distinct from v_cust then fails := fails || '2 not moved'::text; end if;

  -- 3. The salespeople's entries for it are gone; their other building and the customer's own lists are untouched
  if exists (select 1 from public.profile_properties where property_id = v_b) then fails := fails || '3 a leftover entry'::text; end if;
  if not exists (select 1 from public.profile_properties where user_id = u_rep1 and property_id = v_c)
     or not exists (select 1 from public.profile_properties where user_id = u_cpart and property_id = v_own) then
    fails := fails || '3 another entry went'::text;
  end if;

  -- 4. Signed in as each salesperson: none of them sees the moved building or anything in it
  perform set_config('request.jwt.claims', json_build_object('sub', u_rep1, 'role', 'authenticated')::text, true);
  if (select array_agg(id) from public.properties) is distinct from array[v_c] then fails := fails || '4 rep with two buildings'::text; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_rep2, 'role', 'authenticated')::text, true);
  if exists (select 1 from public.properties) then fails := fails || '4 rep with only that building'::text; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_rep3, 'role', 'authenticated')::text, true);
  if (select array_agg(id) from public.properties) is distinct from array[v_c]
     or exists (select 1 from public.directories where id = v_d) or exists (select 1 from public.tenants where id = v_t)
     or exists (select 1 from public.companies where id = v_co) or exists (select 1 from public.screens where key = 'move-test-s1') then
    fails := fails || '4 rep with all buildings'::text;
  end if;
  update public.tenants set suite = 'X' where id = v_t;
  get diagnostics n = row_count;
  if n <> 0 then fails := fails || '4 a rep still edits its tenants'::text; end if;

  -- 5. Signed in as the customer's admin: the building arrives whole, and they can edit it
  perform set_config('request.jwt.claims', json_build_object('sub', u_cadm, 'role', 'authenticated')::text, true);
  if not exists (select 1 from public.properties where id = v_b) or not exists (select 1 from public.directories where id = v_d)
     or not exists (select 1 from public.tenants where id = v_t and name = 'Acme Law') or not exists (select 1 from public.companies where id = v_co)
     or not exists (select 1 from public.screens where key = 'move-test-s1') then
    fails := fails || '5 the customer sees it'::text;
  end if;
  begin
    update public.tenants set suite = '101' where id = v_t;
    get diagnostics n = row_count;
    if n <> 1 then fails := fails || '5 the customer edits it'::text; end if;
  exception when others then fails := fails || format('5 the customer edits it: %s', sqlerrm);
  end;

  -- 6. The customer's limited editor doesn't get it until it's added to their list
  perform set_config('request.jwt.claims', json_build_object('sub', u_cpart, 'role', 'authenticated')::text, true);
  if (select array_agg(id) from public.properties) is distinct from array[v_own] then fails := fails || '6 the limited editor'::text; end if;

  -- 7. Its address on the web stays the same: the directory's slug and its To-go code
  perform set_config('role', 'postgres', true);
  select togo_code into v_code from public.directories where id = v_d and slug = 'move-test-demo';
  if v_code is distinct from 'MVTST2' then fails := fails || '7 the slug or To-go code'::text; end if;

  if array_length(fails, 1) is null then
    raise exception 'ALL 7 CHECKS PASSED (this red message is expected: it undoes the test data)';
  else
    raise exception 'FAILED: %', array_to_string(fails, '; ');
  end if;
end $$;
