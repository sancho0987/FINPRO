-- Audit events are written only through a security-definer RPC so clients
-- cannot insert arbitrary actor IDs or modify historical entries.
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  household_id uuid not null references public.households(id) on delete cascade,
  action text not null check (action in ('settings.update', 'transaction.delete', 'admin.user.role.update', 'admin.user.status.update', 'admin.member.remove', 'data.wipe')),
  target_type text not null,
  target_id uuid,
  created_at timestamptz not null default now()
);

create index if not exists audit_logs_household_created_idx on public.audit_logs (household_id, created_at desc);
alter table public.audit_logs enable row level security;

create or replace function public.record_audit_event(p_action text, p_target_type text, p_target_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  current_household uuid;
begin
  select household_id into current_household
    from public.household_members
    where user_id = (select auth.uid()) and is_active
    for update;

  if current_household is null then
    raise exception 'Active household membership required' using errcode = '42501';
  end if;

  if p_action not in ('settings.update', 'transaction.delete', 'admin.user.role.update', 'admin.user.status.update', 'admin.member.remove', 'data.wipe') then
    raise exception 'Unsupported audit action' using errcode = '22023';
  end if;

  insert into public.audit_logs (user_id, household_id, action, target_type, target_id)
    values ((select auth.uid()), current_household, p_action, p_target_type, p_target_id);
end;
$$;

revoke all on function public.record_audit_event(text, text, uuid) from public;
grant execute on function public.record_audit_event(text, text, uuid) to authenticated;
