-- Run only on an isolated test database after all migrations. All fixtures
-- and tested writes are rolled back. Errors fail the test.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  outsider_id uuid := gen_random_uuid();
  candidate_id uuid := gen_random_uuid();
  home uuid;
  old_home uuid;
  other_home uuid;
  category uuid;
  old_category uuid;
  other_category uuid;
  assigned_member uuid;
  foreign_member uuid;
  shared_move uuid;
  shared_income uuid;
  assigned_movements jsonb;
  private_move uuid;
  legacy_move uuid;
  wipe_shared_move uuid;
  wipe_private_move uuid;
  proof_session uuid := gen_random_uuid();
  stale_session uuid := gen_random_uuid();
  foreign_session uuid := gen_random_uuid();
  expired_session uuid := gen_random_uuid();
  otp_session uuid := gen_random_uuid();
  password_amr jsonb;
  proof_case record;
  request_id uuid;
  code text := repeat('1', 64);
  expired_code text := repeat('2', 64);
  second_code text := repeat('3', 64);
  renewed_code text := repeat('4', 64);
  changed integer;
begin
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
    (owner_id, owner_id || '@example.test', now(), '{"full_name":"Titular de prueba"}'),
    (member_id, member_id || '@example.test', now(), '{"full_name":"Integrante de prueba"}'),
    (outsider_id, outsider_id || '@example.test', now(), '{"full_name":"Otra cuenta"}'),
    (candidate_id, candidate_id || '@example.test', now(), '{"full_name":"Solicitante"}');
  if exists (select 1 from public.household_members where user_id in (owner_id, member_id, outsider_id, candidate_id)) then
    raise exception 'Signup must start without an automatic household';
  end if;

  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', member_id::text, true);
  old_home := public.create_household('Hogar anterior');
  select id into old_category from public.categories where household_id = old_home and name = 'Otros';
  insert into public.budgets (household_id, category_id, period_start, amount_cents)
    values (old_home, old_category, current_date, 12345);
  insert into public.family_members (household_id, name, avatar)
    values (old_home, 'Perfil anterior', '{"preset":"fox"}');
  insert into public.expenses (household_id, category_id, amount_cents, description, occurred_on)
    values (old_home, old_category, 500, 'Movimiento anterior', current_date) returning id into legacy_move;
  update public.profiles set full_name = 'Integrante de prueba', avatar = '{"preset":"owl"}' where id = member_id;
  begin
    update public.profiles set email = 'forged@example.test' where id = member_id;
    raise exception 'A member forged their synchronized email';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  home := public.create_household('Casa compartida');
  select id into category from public.categories where household_id = home and name = 'Otros';
  insert into public.family_members (household_id, name)
    values (home, 'Familiar asignado') returning id into assigned_member;
  if (public.household_overview()->>'role') is distinct from 'owner' or category is null then
    raise exception 'Creation must seed categories and grant ownership';
  end if;
  perform public.rotate_household_code(home, expired_code);
  execute 'reset role';
  update public.household_invitations set expires_at = now() - interval '1 hour' where code_hash = expired_code;

  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', member_id::text, true);
  begin
    perform public.request_household_join(repeat('0', 64));
    raise exception 'Invalid code was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.request_household_join(expired_code);
    raise exception 'Expired code was accepted';
  exception when invalid_parameter_value then null;
  end;

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform public.rotate_household_code(home, code);
  perform set_config('request.jwt.claim.sub', member_id::text, true);
  perform public.request_household_join(code);
  if exists (select 1 from public.households where id = home)
     or (public.household_overview()->>'requestStatus') is distinct from 'pending' then
    raise exception 'A pending request must confer no access';
  end if;

  perform set_config('request.jwt.claim.sub', outsider_id::text, true);
  begin
    perform public.request_household_join(code);
    raise exception 'A redeemed code was reused';
  exception when invalid_parameter_value then null;
  end;
  other_home := public.create_household('Otro hogar');
  select id into other_category from public.categories where household_id = other_home and name = 'Otros';
  insert into public.family_members (household_id, name)
    values (other_home, 'Familiar ajeno') returning id into foreign_member;
  begin
    perform public.rotate_household_code(home, second_code);
    raise exception 'An outside owner generated a code for another household';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.household_invitations;
    raise exception 'Invitation digests are visible';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  request_id := (public.household_overview()->'requests'->0->>'id')::uuid;
  if request_id is null or (public.household_overview()->'requests'->0) ? 'email' then
    raise exception 'Invalid request roster';
  end if;
  perform public.decide_household_join(home, request_id, true);
  perform set_config('request.jwt.claim.sub', member_id::text, true);
  if (select count(*) from public.household_members where user_id = member_id) <> 1
     or (public.household_overview()->>'id')::uuid is distinct from home
     or exists (select 1 from public.transactions where id = legacy_move) then
    raise exception 'Approval must replace the old membership and isolate the archived household';
  end if;
  begin
    perform public.create_household('Duplicado');
    raise exception 'A second membership was created';
  exception when unique_violation then null;
  end;
  begin
    update public.household_members set role = 'admin' where user_id = member_id;
    raise exception 'Direct membership edits were permitted';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.manage_household_member(home, member_id, 'admin');
    raise exception 'An ordinary member promoted themselves';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.decide_household_join(home, request_id, true);
    raise exception 'An ordinary member used an administrative RPC';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.budgets (household_id, category_id, period_start, amount_cents)
      values (home, category, current_date, 12345);
    raise exception 'An ordinary member managed the shared budget';
  exception when insufficient_privilege then null;
  end;
  insert into public.expenses (household_id, category_id, family_member_id, amount_cents, description, occurred_on)
    values (home, category, assigned_member, 1000, 'Gasto compartido', current_date) returning id into shared_move;
  insert into public.incomes (household_id, category_id, family_member_id, amount_cents, description, occurred_on)
    values (home, category, assigned_member, 2000, 'Ingreso compartido', current_date) returning id into shared_income;
  if not exists (select 1 from public.transactions where id = shared_move and created_by = member_id) then
    raise exception 'The member cannot read their shared movement';
  end if;
  begin
    perform public.wipe_own_household(home, null);
    raise exception 'An ordinary household member reset the household';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.expenses (household_id, category_id, amount_cents, description, occurred_on)
      values (home, other_category, 500, 'Categoría ajena', current_date);
    raise exception 'A movement referenced a category in a different household';
  exception when foreign_key_violation then null;
  end;
  begin
    update public.incomes set family_member_id = foreign_member where id = shared_income;
    raise exception 'A movement accepted a family member from another household';
  exception when foreign_key_violation then null;
  end;
  begin
    perform public.update_transaction(shared_move, home, 'gasto', 'ingreso', category, foreign_member,
      1000, 'Familiar incorrecto', '', current_date, null);
    raise exception 'The RPC accepted a family member from another household';
  exception when foreign_key_violation then null;
  end;
  perform public.update_transaction(shared_move, home, 'gasto', 'ingreso', category, assigned_member,
    1000, 'Gasto compartido', '', current_date, null);
  if not exists (select 1 from public.incomes where id = shared_move and household_id = home
    and family_member_id = assigned_member and created_by = member_id and creator_name = 'Integrante de prueba')
    or exists (select 1 from public.expenses where id = shared_move) then
    raise exception 'Shared expense-to-income conversion lost the household, family member or author';
  end if;
  perform public.update_transaction(shared_move, home, 'ingreso', 'gasto', category, assigned_member,
    1000, 'Gasto compartido', '', current_date, null);
  if not exists (select 1 from public.expenses where id = shared_move and household_id = home
    and family_member_id = assigned_member and created_by = member_id and creator_name = 'Integrante de prueba')
    or exists (select 1 from public.incomes where id = shared_move) then
    raise exception 'Shared income-to-expense conversion lost the household, family member or author';
  end if;
  begin
    update public.expenses set created_by = owner_id where id = shared_move;
    raise exception 'The member changed the creator';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.expenses set creator_name = 'Nombre alterado' where id = shared_move;
    raise exception 'The member changed the creator name';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.expenses set household_id = other_home where id = shared_move;
    raise exception 'The member moved the shared row to another household';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.expenses (household_id, category_id, created_by, amount_cents, description, occurred_on)
      values (home, category, owner_id, 500, 'Autor incorrecto', current_date);
    raise exception 'A movement was inserted on behalf of another account';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.update_transaction(shared_move, other_home, 'gasto', 'ingreso', category, null,
      1000, 'Hogar incorrecto', '', current_date, null);
    raise exception 'The movement RPC accepted a different household';
  exception when no_data_found then null;
  end;
  insert into public.expenses (amount_cents, description, occurred_on, personal_category)
    values (9000, 'Gasto privado', current_date, 'Personal') returning id into private_move;
  perform public.update_transaction(private_move, null, 'gasto', 'gasto', null, null,
    9100, 'Editado sin cambiar tipo', '', current_date, 'Personal');
  if not exists (select 1 from public.expenses where id = private_move and amount_cents = 9100) then
    raise exception 'A member cannot edit their own personal movement';
  end if;
  perform public.update_transaction(private_move, null, 'gasto', 'ingreso', null, null,
    9000, 'Ingreso privado', '', current_date, 'Ahorro');
  begin
    perform public.update_transaction(private_move, null, 'gasto', 'gasto', null, null,
      9000, 'Edición obsoleta', '', current_date, null);
    raise exception 'The RPC accepted a stale source type';
  exception when no_data_found then null;
  end;
  if not exists (select 1 from public.transactions where id = private_move and household_id is null
    and type = 'ingreso' and personal_category = 'Ahorro' and created_by = member_id) then
    raise exception 'An atomic type change lost the personal movement or its scope';
  end if;

  perform set_config('request.jwt.claim.sub', outsider_id::text, true);
  if exists (select 1 from public.transactions where id in (shared_move, shared_income, private_move))
     or exists (select 1 from public.expenses where id = shared_move)
     or exists (select 1 from public.incomes where id in (shared_income, private_move))
     or exists (select 1 from public.categories where household_id = home) then
    raise exception 'An outsider can read household data';
  end if;
  perform public.rotate_household_code(other_home, second_code);
  perform public.rotate_household_code(other_home, renewed_code);
  perform set_config('request.jwt.claim.sub', member_id::text, true);
  begin
    perform public.request_household_join(second_code);
    raise exception 'A rotated code remained available';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.request_household_join(renewed_code);
    raise exception 'A current member can request membership in another household';
  exception when unique_violation then null;
  end;

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  if not exists (select 1 from public.transactions where id = shared_move and created_by = member_id
      and creator_name = 'Integrante de prueba')
     or exists (select 1 from public.transactions where id = private_move)
     or not exists (select 1 from jsonb_array_elements(public.household_overview()->'members') a
        where a->>'id' = member_id::text and a->'avatar'->>'preset' = 'owl' and not (a ? 'email')) then
    raise exception 'Shared attribution, roster or personal movement visibility is wrong';
  end if;
  update public.incomes set description = 'Otro valor' where id = private_move;
  get diagnostics changed = row_count;
  if changed <> 0 then raise exception 'Owner edited another user''s private movement'; end if;
  begin
    perform public.update_transaction(private_move, null, 'ingreso', 'gasto', null, null,
      9000, 'Editar privado', '', current_date, null);
    raise exception 'Movement RPC allowed access to another user''s private movement';
  exception when no_data_found then null;
  end;
  select jsonb_agg(to_jsonb(t) - 'family_member_id' order by t.id) into assigned_movements
  from public.transactions t where t.id in (shared_move, shared_income);
  delete from public.family_members where id = assigned_member;
  if not found or exists (
    select 1 from public.transactions where id in (shared_move, shared_income) and family_member_id is not null
  ) or assigned_movements is distinct from (
    select jsonb_agg(to_jsonb(t) - 'family_member_id' order by t.id)
    from public.transactions t where t.id in (shared_move, shared_income)
  ) then
    raise exception 'Deleting a family member changed more than the assignment of their movements';
  end if;
  perform public.manage_household_member(home, member_id, 'admin');
  perform set_config('request.jwt.claim.sub', member_id::text, true);
  if (public.household_overview()->>'role') is distinct from 'admin' then raise exception 'Promotion failed'; end if;
  begin
    perform public.manage_household_member(home, owner_id, 'member');
    raise exception 'Delegated administrator changed the owner';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform public.manage_household_member(home, member_id, null, null, true);
  if not exists (select 1 from public.transactions where id = shared_move and created_by = member_id
        and creator_name = 'Integrante de prueba') then raise exception 'Removal lost historical attribution'; end if;
  perform set_config('request.jwt.claim.sub', member_id::text, true);
  if exists (select 1 from public.transactions where id = shared_move)
     or not exists (select 1 from public.transactions where id = private_move) then
    raise exception 'Removal did not revoke shared access or lost private access';
  end if;
  if (public.household_overview()->>'canRequest')::boolean is distinct from false then
    raise exception 'Archived owner was shown the join action';
  end if;
  begin
    perform public.request_household_join(renewed_code);
    raise exception 'A user with an archived household requested another membership';
  exception when unique_violation then null;
  end;
  begin
    delete from public.households where id = old_home;
    raise exception 'An archived household was directly deleted';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.wipe_own_household(old_home, null);
    raise exception 'The archived household was reset';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub', candidate_id::text, true);
  perform public.request_household_join(renewed_code);
  perform set_config('request.jwt.claim.sub', outsider_id::text, true);
  request_id := (public.household_overview()->'requests'->0->>'id')::uuid;
  perform public.decide_household_join(other_home, request_id, false);
  perform set_config('request.jwt.claim.sub', candidate_id::text, true);
  if (public.household_overview()->>'requestStatus') is distinct from 'rejected'
     or exists (select 1 from public.households where id = other_home) then
    raise exception 'Rejection did not preserve household isolation';
  end if;
  perform set_config('request.jwt.claim.sub', member_id::text, true);
  if public.restore_household() <> old_home then raise exception 'Wrong household restored'; end if;
  if not exists (select 1 from public.transactions where id = legacy_move)
     or not exists (select 1 from public.budgets where category_id = old_category and amount_cents = 12345)
     or not exists (select 1 from public.family_members where household_id = old_home and avatar->>'preset' = 'fox') then
    raise exception 'Restore did not preserve existing movements, budgets and avatars';
  end if;
  perform public.leave_household(old_home);
  if (public.household_overview()->>'id') is not null
     or exists (select 1 from public.transactions where id = legacy_move) then
    raise exception 'Leaving a solo home must hide its archived data';
  end if;
  if public.restore_household() <> old_home then raise exception 'Archived household could not be restored twice'; end if;

  execute 'reset role';
  insert into auth.sessions (id, user_id, created_at, not_after) values
    (proof_session, outsider_id, clock_timestamp(), null),
    (stale_session, outsider_id, clock_timestamp() - interval '3 minutes', null),
    (foreign_session, owner_id, clock_timestamp(), null),
    (expired_session, outsider_id, clock_timestamp(), clock_timestamp() - interval '1 minute'),
    (otp_session, outsider_id, clock_timestamp(), null);
  insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method)
  select gen_random_uuid(), fixture.id, clock_timestamp(), clock_timestamp(), fixture.method
  from (values (proof_session, 'password'), (stale_session, 'password'), (foreign_session, 'password'),
    (expired_session, 'password'), (otp_session, 'otp')) as fixture(id, method);
  if to_regprocedure('public.wipe_own_household()') is not null
      or to_regprocedure('public.wipe_own_household(uuid)') is not null
      or has_function_privilege('anon', 'public.wipe_own_household(uuid,uuid)', 'execute')
      or has_function_privilege('service_role', 'public.wipe_own_household(uuid,uuid)', 'execute')
      or not has_function_privilege('authenticated', 'public.wipe_own_household(uuid,uuid)', 'execute') then
    raise exception 'Reset RPC privileges or legacy signatures are unsafe';
  end if;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', outsider_id::text, true);
  password_amr := jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', extract(epoch from clock_timestamp())));
  for proof_case in
    select * from (values
      (null::uuid, password_amr, 'missing session claim'),
      (proof_session, '[]'::jsonb, 'missing password method'),
      (proof_session, jsonb_build_array(jsonb_build_object('method', 'otp', 'timestamp', extract(epoch from clock_timestamp()))), 'OTP method'),
      (proof_session, jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', extract(epoch from clock_timestamp() - interval '5 minutes'))), 'stale password claim'),
      (stale_session, password_amr, 'old refreshed session'),
      (foreign_session, password_amr, 'different account'),
      (expired_session, password_amr, 'expired session'),
      (otp_session, password_amr, 'password claim inconsistent with Auth session'),
      (gen_random_uuid(), password_amr, 'nonexistent or revoked session')
    ) as cases(session_id, methods, description)
  loop
    perform set_config('request.jwt.claims',
      jsonb_build_object('session_id', proof_case.session_id, 'amr', proof_case.methods)::text, true);
    begin
      perform public.wipe_own_household(other_home, proof_case.session_id);
      raise exception 'Unexpected reset authorization: %', proof_case.description;
    exception when insufficient_privilege then null;
    end;
  end loop;
  perform set_config('request.jwt.claims', jsonb_build_object('session_id', proof_session, 'amr', password_amr)::text, true);
  begin
    perform public.wipe_own_household(home, proof_session);
    raise exception 'An administrator reset a different household';
  exception when insufficient_privilege then null;
  end;
  select id into other_category from public.categories where household_id = other_home and name = 'Otros';
  insert into public.expenses (household_id, category_id, amount_cents, description, occurred_on)
    values (other_home, other_category, 200, 'Registro temporal compartido', current_date) returning id into wipe_shared_move;
  insert into public.expenses (amount_cents, description, occurred_on)
    values (300, 'Registro temporal privado', current_date) returning id into wipe_private_move;
  perform public.wipe_own_household(other_home, proof_session);
  if exists (select 1 from public.transactions where id = wipe_shared_move)
     or not exists (select 1 from public.transactions where id = wipe_private_move) then
    raise exception 'Reset did not keep the private movement separate';
  end if;
  begin
    perform public.wipe_own_household(other_home, proof_session);
    raise exception 'Password authorization was reused';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from finpro_private.household_wipe_uses;
    raise exception 'The authorization receipts are directly accessible';
  exception when insufficient_privilege then null;
  end;
  execute 'reset role';
  if not exists (select 1 from public.transactions where id = shared_move)
     or not exists (select 1 from public.transactions where id = legacy_move) then
    raise exception 'Reset changed assets outside of its target';
  end if;
end;
$$;
rollback;
