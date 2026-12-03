begin;

do $test$
declare
  owner_id uuid := gen_random_uuid();
  guest_id uuid := gen_random_uuid();
  shared_home uuid;
  original_home uuid;
  extra_home uuid;
  request_id uuid;
  invite_hash text := repeat('c', 64);
  archived_homes jsonb;
begin
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
    (owner_id, 'rejoin-owner@example.test', now(), '{"full_name":"Titular de prueba"}'),
    (guest_id, 'rejoin-guest@example.test', now(), '{"full_name":"Integrante de prueba"}');
  select household_id into strict shared_home from public.household_members where user_id = owner_id;
  select household_id into strict original_home from public.household_members where user_id = guest_id;

  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform public.create_household_invitation(shared_home, invite_hash, 'REGRES2345');
  perform set_config('request.jwt.claim.sub', guest_id::text, true);
  perform public.request_household_join(invite_hash);
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  request_id := (public.household_overview()->'requests'->0->>'id')::uuid;
  perform public.decide_household_join(shared_home, request_id, true);
  perform public.manage_household_member(shared_home, guest_id, null, null, true);

  -- Recreate the state left by the previous session repair, with real data
  -- in both homes so the existing pending request cannot be fixed by deletion.
  execute 'reset role';
  extra_home := public.provision_household_for_user(guest_id, 'rejoin-guest@example.test', '{"full_name":"Hogar adicional"}');
  insert into public.expenses (household_id, category_id, created_by, amount_cents, description, occurred_on)
  select c.household_id, c.id, guest_id, 7000, 'Gasto de prueba conservado', current_date
  from public.categories c where c.name = 'Otros' and c.household_id in (original_home, extra_home);

  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', guest_id::text, true);
  perform public.request_household_join(invite_hash);
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  request_id := (public.household_overview()->'requests'->0->>'id')::uuid;
  perform public.decide_household_join(shared_home, request_id, true);
  if exists (select 1 from public.transactions where household_id in (original_home, extra_home)) then
    raise exception 'Shared owner can see the guest private household history';
  end if;

  perform set_config('request.jwt.claim.sub', guest_id::text, true);
  if (public.household_overview()->>'id')::uuid is distinct from shared_home
    or public.household_overview()->>'requestStatus' is distinct from 'accepted' then
    raise exception 'Former member was not readmitted';
  end if;
  perform public.leave_household(shared_home);
  if public.provision_current_household(true)->>'status' is distinct from 'without_household' then
    raise exception 'Opening a session provisioned another household';
  end if;
  archived_homes := public.household_overview()->'archivedHomes';
  if jsonb_array_length(archived_homes) is distinct from 2
    or not archived_homes @> jsonb_build_array(jsonb_build_object('id', original_home), jsonb_build_object('id', extra_home)) then
    raise exception 'Both saved households must be available for recovery';
  end if;
  begin
    perform public.restore_household(shared_home);
    raise exception 'Caller restored an unrelated household';
  exception when no_data_found then null;
  end;
  if public.restore_household(extra_home) is distinct from extra_home then
    raise exception 'Could not restore the additional household';
  end if;
  if not exists (select 1 from public.transactions where household_id = extra_home and amount_cents = 7000) then
    raise exception 'Could not restore the additional household with its movements';
  end if;
  perform public.leave_household(extra_home);
  if public.restore_household(original_home) is distinct from original_home then
    raise exception 'Could not restore the original household';
  end if;
  if not exists (select 1 from public.transactions where household_id = original_home and amount_cents = 7000) then
    raise exception 'Could not restore the original household with its movements';
  end if;
end
$test$;

rollback;
