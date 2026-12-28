-- Patman — CHUNK 4: Treatment plans
-- Incremental migration on top of Chunks 1–3. Adds treatment plan items
-- offered to patients: clinic-scoped, linked to a patient, with treatment
-- description, proposed price (numeric 12,2; INR by default), offered_at
-- date and offered_by user tracking, plus a proposed/accepted/declined
-- status. RLS is default-deny and clinic-scoped; audit logging reuses the
-- existing audit_row_change() trigger. No DELETE policy: plan history is
-- retained; a plan that will not proceed is recorded as 'declined'.

do $$
begin
  create type public.treatment_plan_status as enum ('proposed', 'accepted', 'declined');
exception
  when duplicate_object then null;
end $$;

create table if not exists public.treatment_plans (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  patient_id uuid not null,
  treatment_description text not null
    constraint treatment_plans_description_len
      check (char_length(btrim(treatment_description)) between 2 and 500),
  proposed_price numeric(12, 2) not null
    constraint treatment_plans_price_non_negative check (proposed_price >= 0),
  offered_at date not null default current_date,
  offered_by uuid not null default auth.uid()
    references public.profiles (user_id) on delete restrict,
  status public.treatment_plan_status not null default 'proposed',
  notes text
    constraint treatment_plans_notes_len check (notes is null or char_length(notes) <= 2000),
  created_by uuid not null default auth.uid()
    references public.profiles (user_id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint treatment_plans_clinic_id_key unique (clinic_id, id),
  constraint treatment_plans_patient_fkey foreign key (clinic_id, patient_id)
    references public.patients (clinic_id, id) on delete restrict,
  constraint treatment_plans_offered_at_not_future check (offered_at <= current_date)
);

create index if not exists treatment_plans_clinic_patient_idx
  on public.treatment_plans (clinic_id, patient_id, offered_at desc);

create index if not exists treatment_plans_clinic_offered_idx
  on public.treatment_plans (clinic_id, offered_at desc);

create or replace function public.treatment_plans_before_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.treatment_description := btrim(regexp_replace(coalesce(new.treatment_description, ''), '\s+', ' ', 'g'));
  if char_length(new.treatment_description) < 2 then
    raise exception 'Treatment description is required.' using errcode = '22023';
  end if;

  if new.proposed_price is null or new.proposed_price < 0 then
    raise exception 'Proposed price must be zero or greater.' using errcode = '22023';
  end if;

  if new.offered_at > current_date then
    raise exception 'The offered date cannot be in the future.' using errcode = '22023';
  end if;

  if tg_op = 'UPDATE' then
    if new.clinic_id is distinct from old.clinic_id then
      raise exception 'A treatment plan cannot be moved to another clinic.' using errcode = '42501';
    end if;
    if new.patient_id is distinct from old.patient_id
       or new.offered_by is distinct from old.offered_by
       or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      raise exception 'Patient, offered-by and created fields cannot be changed.' using errcode = '42501';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists treatment_plans_before_write on public.treatment_plans;
create trigger treatment_plans_before_write
  before insert or update on public.treatment_plans
  for each row execute function public.treatment_plans_before_write();

drop trigger if exists treatment_plans_set_updated_at on public.treatment_plans;
create trigger treatment_plans_set_updated_at
  before update on public.treatment_plans
  for each row execute function public.set_updated_at();

drop trigger if exists treatment_plans_prevent_clinic_reassignment on public.treatment_plans;
create trigger treatment_plans_prevent_clinic_reassignment
  before update on public.treatment_plans
  for each row execute function public.prevent_clinic_reassignment();

drop trigger if exists treatment_plans_audit on public.treatment_plans;
create trigger treatment_plans_audit
  after insert or update or delete on public.treatment_plans
  for each row execute function public.audit_row_change();

alter table public.treatment_plans enable row level security;

drop policy if exists treatment_plans_select_member on public.treatment_plans;
create policy treatment_plans_select_member on public.treatment_plans
  for select to authenticated
  using (public.is_clinic_member(clinic_id));

drop policy if exists treatment_plans_insert_member on public.treatment_plans;
create policy treatment_plans_insert_member on public.treatment_plans
  for insert to authenticated
  with check (public.is_clinic_member(clinic_id));

drop policy if exists treatment_plans_update_member on public.treatment_plans;
create policy treatment_plans_update_member on public.treatment_plans
  for update to authenticated
  using (public.is_clinic_member(clinic_id))
  with check (public.is_clinic_member(clinic_id));

revoke all on table public.treatment_plans from anon, authenticated;

grant select on public.treatment_plans to authenticated;

grant insert (clinic_id, patient_id, treatment_description, proposed_price, offered_at, notes)
  on public.treatment_plans to authenticated;

grant update (treatment_description, proposed_price, offered_at, status, notes)
  on public.treatment_plans to authenticated;
