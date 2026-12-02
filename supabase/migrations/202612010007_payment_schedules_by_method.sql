begin;

alter table public.personal_payment_schedules
  add column if not exists payment_method text not null default 'credit_card' check (payment_method in ('credit', 'credit_card'));
alter table public.personal_payment_schedules alter column cutoff_day drop not null;
alter table public.personal_payment_schedules drop constraint if exists personal_payment_schedules_cutoff_check;
alter table public.personal_payment_schedules
  add constraint personal_payment_schedules_cutoff_check check (
    (payment_method = 'credit' and cutoff_day is null) or (payment_method = 'credit_card' and cutoff_day between 1 and 31)
  ) not valid;
alter table public.personal_payment_schedules validate constraint personal_payment_schedules_cutoff_check;
alter table public.personal_payment_schedules drop constraint if exists personal_payment_schedules_user_id_entity_key_key;
alter table public.personal_payment_schedules drop constraint if exists personal_payment_schedules_user_entity_method_key;
alter table public.personal_payment_schedules
  add constraint personal_payment_schedules_user_entity_method_key unique (user_id, entity_key, payment_method);
drop index if exists public.personal_payment_schedules_user_entity_idx;
create index if not exists personal_payment_schedules_user_entity_method_idx
  on public.personal_payment_schedules(user_id, entity_key, payment_method);

notify pgrst, 'reload schema';
commit;
