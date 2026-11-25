-- Confirms 60-buildings-per-person.sql works, signed in as each kind of person. Run after 60: SQL Editor -> New query
-- -> paste -> Run.
--
-- It ALWAYS ends with a red error message. That's on purpose: ending with an error undoes everything the
-- test did, so nothing is left behind. Read the message:
--   "ALL 9 CHECKS PASSED"  means everything works.
--   "FAILED: ..."          lists what didn't. Copy the whole message to Claude.
do $$
declare
  v_org uuid; v_other uuid; v_p1 uuid; v_p2 uuid; v_d1 uuid; v_d2 uuid; v_t1 uuid; v_t2 uuid; v_co1 uuid; v_co2 uuid; v_menu uuid; v_lay uuid; v_s1 uuid;
  u_owner uuid := gen_random_uuid(); u_lim uuid := gen_random_uuid(); u_limadm uuid := gen_random_uuid(); u_none uuid := gen_random_uuid(); u_stray uuid := gen_random_uuid();
  n int; r jsonb; fails text[] := '{}';
  v_spec jsonb := '{"lists": [{"key": "donuts", "name": "Donuts", "kind": "items", "room": 3, "fields": ["name", "price"]}]}';
begin
  -- An account with two buildings (a directory, a tenant, a company and a screen each), a menu, a layout and a picture;
  -- its admin with all buildings, an editor limited to the first building, an admin limited to it too, a limited person
  -- with no buildings, and someone from another account
  insert into public.organizations (name) values ('Buildings test owner') returning id into v_org;
  insert into public.organizations (name) values ('Buildings test stranger') returning id into v_other;
  insert into public.properties (org_id, name) values (v_org, 'Buildings test one') returning id into v_p1;
  insert into public.properties (org_id, name) values (v_org, 'Buildings test two') returning id into v_p2;
  insert into public.directories (property_id, slug, title) values (v_p1, 'buildings-test-one', 'One') returning id into v_d1;
  insert into public.directories (property_id, slug, title) values (v_p2, 'buildings-test-two', 'Two') returning id into v_d2;
  insert into public.tenants (directory_id, sort, name, suite) values (v_d1, 0, 'Acme Law', '100') returning id into v_t1;
  insert into public.tenants (directory_id, sort, name, suite) values (v_d2, 0, 'Bolt Labs', '200') returning id into v_t2;
  select company_id into v_co1 from public.tenants where id = v_t1;
  select company_id into v_co2 from public.tenants where id = v_t2;
  insert into public.screens (directory_id, key, name) values (v_d1, 'buildings-test-s1', 'S1') returning id into v_s1;
  insert into public.screens (directory_id, key, name) values (v_d2, 'buildings-test-s2', 'S2');
  insert into public.menus (org_id, name, spec, customer_edit, content) values (v_org, 'Buildings test menu', v_spec, true,
    '{"lists": {"donuts": {"entries": [{"id": "aaaa01", "name": "Glazed"}]}}}') returning id into v_menu;
  insert into public.layouts (org_id, name, family, orientation) values (v_org, 'Buildings test layout', 'menu', 'portrait') returning id into v_lay;
  insert into public.layout_images (org_id, key, name, path, mime, width, height, bytes)
    values (v_org, 'buildings-test', 'Buildings test', v_org || '/buildings-test-1a2b3c4d.webp', 'image/webp', 800, 600, 90000);
  insert into auth.users (id, email) values (u_owner, 'b-owner@example.com'), (u_lim, 'b-lim@example.com'), (u_limadm, 'b-limadm@example.com'),
                                            (u_none, 'b-none@example.com'), (u_stray, 'b-stray@example.com');
  insert into public.profiles (user_id, email, role, org_id, all_buildings) values
    (u_owner, 'b-owner@example.com', 'org_admin', v_org, true), (u_lim, 'b-lim@example.com', 'org_editor', v_org, false),
    (u_limadm, 'b-limadm@example.com', 'org_admin', v_org, false), (u_none, 'b-none@example.com', 'org_editor', v_org, false),
    (u_stray, 'b-stray@example.com', 'org_admin', v_other, true);
  insert into public.profile_properties (user_id, property_id) values (u_lim, v_p1), (u_limadm, v_p1);

  -- 1. Everyone already set up has all buildings (the default), and sees what they did before
  if (select count(*) from public.profiles where not all_buildings and user_id not in (u_lim, u_limadm, u_none)) > 0 then fails := fails || '1 a default'::text; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  if (select count(*) from public.properties where org_id = v_org) <> 2 or (select count(*) from public.directories where id in (v_d1, v_d2)) <> 2
     or (select count(*) from public.screens where key like 'buildings-test-%') <> 2 or (select count(*) from public.menus where id = v_menu) <> 1
     or (select count(*) from public.layouts where id = v_lay) <> 1 or (select count(*) from public.layout_images where org_id = v_org) <> 1 then
    fails := fails || '1 the admin with all buildings'::text;
  end if;
  if (select count(*) from public.profiles where org_id = v_org) <> 4 then fails := fails || '1 the admin sees the team'::text; end if;

  -- 2. The limited editor sees only their building: its directory, tenant and company, nothing of the other
  perform set_config('request.jwt.claims', json_build_object('sub', u_lim, 'role', 'authenticated')::text, true);
  if (select array_agg(id) from public.properties) is distinct from array[v_p1] or (select array_agg(id) from public.directories) is distinct from array[v_d1]
     or (select array_agg(id) from public.tenants) is distinct from array[v_t1] or (select array_agg(id) from public.companies) is distinct from array[v_co1] then
    fails := fails || '2 only their building'::text;
  end if;

  -- 3. They edit their building's tenants, company, people and directory (and the building's details, as the editor saves them);
  --    the other building's can't be changed or added to
  begin
    update public.tenants set suite = '101' where id = v_t1;
    insert into public.tenants (directory_id, sort, name, suite) values (v_d1, 10, 'Cobalt Co', '110');
    update public.companies set show_people = true where id = v_co1;
    insert into public.people (company_id, first_name, last_name) values (v_co1, 'Pat', 'Lee');
    update public.directories set subtitle = 'Lobby' where id = v_d1;
    update public.properties set address = '1 Main St' where id = v_p1;
  exception when others then fails := fails || format('3 their own: %s', sqlerrm);
  end;
  update public.tenants set suite = 'X' where id = v_t2;
  update public.directories set subtitle = 'X' where id = v_d2;
  update public.properties set address = 'X' where id = v_p2;
  perform set_config('role', 'none', true);
  if (select suite from public.tenants where id = v_t2) <> '200' or (select subtitle from public.directories where id = v_d2) is not distinct from 'X'
     or (select address from public.properties where id = v_p2) is not distinct from 'X' or (select suite from public.tenants where id = v_t1) <> '101' then
    fails := fails || '3 the other building changed (or theirs didn''t)'::text;
  end if;
  perform set_config('role', 'authenticated', true);
  begin
    insert into public.tenants (directory_id, sort, name, suite) values (v_d2, 10, 'Sneaky', '1');
    fails := fails || '3 added to the other building'::text;
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.people (company_id, first_name) values (v_co2, 'Sneaky');
    fails := fails || '3 a person in the other building'::text;
  exception when insufficient_privilege then null;
  end;

  -- 4. Nothing account-wide and no screens: menus, revisions, layouts, pictures; a menu switch refused
  if (select count(*) from public.screens) + (select count(*) from public.menus) + (select count(*) from public.menu_revisions)
     + (select count(*) from public.layouts) + (select count(*) from public.layout_versions) + (select count(*) from public.layout_images) > 0 then
    fails := fails || '4 something account-wide shows'::text;
  end if;
  begin
    perform public.menu_switch(v_menu, 'donuts', 'aaaa01', 'sold', true, current_date);
    fails := fails || '4 a menu switch'::text;
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.togo_scan_count(v_d2);
    fails := fails || '4 the other building''s QR counts'::text;
  exception when insufficient_privilege then null;
  end;
  begin perform public.togo_scan_count(v_d1); exception when others then fails := fails || format('4 their own QR counts: %s', sqlerrm); end;

  -- 5. The limited admin sees only themselves among the account's people; the list of buildings: theirs only
  perform set_config('request.jwt.claims', json_build_object('sub', u_limadm, 'role', 'authenticated')::text, true);
  if (select count(*) from public.profiles) <> 1 or (select count(*) from public.profile_properties) <> 1 then fails := fails || '5 the limited admin'::text; end if;
  if (select array_agg(id) from public.properties) is distinct from array[v_p1] then fails := fails || '5 their building'::text; end if;
  -- the admin with all buildings reads the team's lists; someone from another account reads none, and none of the buildings
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  if (select count(*) from public.profile_properties) <> 2 then fails := fails || '5 the admin reads the lists'::text; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_stray, 'role', 'authenticated')::text, true);
  if (select count(*) from public.profile_properties) + (select count(*) from public.properties where org_id = v_org) > 0 then fails := fails || '5 the stranger'::text; end if;

  -- 6. A limited person with no buildings sees nothing
  perform set_config('request.jwt.claims', json_build_object('sub', u_none, 'role', 'authenticated')::text, true);
  if (select count(*) from public.properties) + (select count(*) from public.directories) + (select count(*) from public.tenants) > 0 then fails := fails || '6 no buildings'::text; end if;

  -- 7. Nobody signed in can write the lists or their own all_buildings
  perform set_config('request.jwt.claims', json_build_object('sub', u_lim, 'role', 'authenticated')::text, true);
  begin
    insert into public.profile_properties (user_id, property_id) values (u_lim, v_p2);
    fails := fails || '7 added a building to themselves'::text;
  exception when insufficient_privilege then null;
  end;
  begin
    update public.profiles set all_buildings = true where user_id = u_lim;
    if (select all_buildings from public.profiles where user_id = u_lim) then fails := fails || '7 widened themselves'::text; end if;
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'none', true);

  -- 8. A building from another account is refused; moving account empties the list (the person stays limited)
  begin
    insert into public.properties (org_id, name) values (v_other, 'Buildings test stray') returning id into v_s1;
    insert into public.profile_properties (user_id, property_id) values (u_lim, v_s1);
    fails := fails || '8 a building from another account'::text;
  exception when check_violation then null;
  end;
  update public.profiles set org_id = v_other where user_id = u_limadm;
  if exists (select 1 from public.profile_properties where user_id = u_limadm) or (select all_buildings from public.profiles where user_id = u_limadm) then
    fails := fails || '8 moving'::text;
  end if;

  -- 9. A building removed takes its rows; its person stays limited (sees nothing), never the whole account
  delete from public.tenants where directory_id = v_d1; delete from public.screens where directory_id = v_d1;
  delete from public.directories where id = v_d1; delete from public.properties where id = v_p1;
  if exists (select 1 from public.profile_properties where user_id = u_lim) or (select all_buildings from public.profiles where user_id = u_lim) then fails := fails || '9 rows'::text; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_lim, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  if (select count(*) from public.properties) > 0 then fails := fails || '9 gained the account'::text; end if;
  perform set_config('role', 'none', true);

  if array_length(fails, 1) is null then
    raise exception 'ALL 9 CHECKS PASSED (this red message is expected: it undoes the test data)';
  else
    raise exception 'FAILED: %', array_to_string(fails, '; ');
  end if;
end $$;
