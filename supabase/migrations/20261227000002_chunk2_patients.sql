-- ============================================================================
-- Patman — CHUNK 2: Patient registration
--
-- Implements the approved Architecture & Implementation Plan v2 `patients`
-- schema:
--   * date_of_birth is mandatory; there is no stored age column (age is
--     derived at read time with public.patient_age() / the frontend helper)
--   * phone is always mandatory and normalised to +91XXXXXXXXXX
--   * email is optional, but mandatory and validated when
--     contact_preference = 'email'
--   * patient ID (patient_code) is generated per clinic ("PT-00001") and is
--     unique within that clinic, never reused
--   * patients are archived, never hard-deleted by clients
--   * Row Level Security: default deny, clinic members only, clinic_id and
--     patient identity fields are immutable
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Enums
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'patient_sex'
  ) then
    create type public.patient_sex as enum ('male', 'female', 'other', 'prefer_not_to_say');
  end if;

  if not exists (
    select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'contact_preference'
  ) then
    create type public.contact_preference as enum ('email', 'phone');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Phone normalisation + derived age helpers
-- ---------------------------------------------------------------------------

-- Accepts Indian mobile numbers written with optional country code (+91, 91)
-- or trunk prefix (0), with spaces/dashes, and returns canonical +91XXXXXXXXXX.
-- Raises a user-facing validation error for anything that is not a valid
-- 10-digit Indian mobile number.
create or replace function public.normalize_indian_phone(p_phone text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  d text;
begin
  d := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');

  if char_length(d) = 11 and left(d, 1) = '0' then
    d := substr(d, 2);
  end if;

  if char_length(d) = 12 and left(d, 2) = '91' then
    d := substr(d, 3);
  end if;

  if char_length(d) = 10 and d ~ '^[6-9][0-9]{9}$' then
    return '+91' || d;
  end if;

  raise exception 'Enter a valid 10-digit Indian mobile number (for example +91 98765 43210).'
    using errcode = '22023';
end $$;

-- Age in completed years derived from date_of_birth (never stored).
create or replace function public.patient_age(p_dob date)
returns integer
language sql
stable
set search_path = pg_catalog
as $$
  select case
    when p_dob is null or p_dob > current_date then null
    else extract(year from age(current_date, p_dob))::integer
  end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------

-- Per-clinic patient number sequence (concurrency-safe ID generation).
-- Accessed only through SECURITY DEFINER functions; no client policies.
create table if not exists public.clinic_patient_counters (
  clinic_id uuid primary key references public.clinics (id) on delete cascade,
  last_number integer not null default 0
);

create table if not exists public.patients (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  patient_number integer not null,
  patient_code text not null,
  full_name text not null
    constraint patients_name_len check (char_length(btrim(full_name)) between 2 and 120),
  date_of_birth date not null,
  sex public.patient_sex not null,
  phone text not null
    constraint patients_phone_format check (phone ~ '^\+91[6-9][0-9]{9}$'),
  email text
    constraint patients_email_format check (email is null or email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  address text,
  insured boolean not null default false,
  contact_preference public.contact_preference not null default 'phone',
  archived_at timestamptz,
  archived_by uuid references auth.users (id) on delete set null,
  created_by uuid not null default auth.uid() references public.profiles (user_id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint patients_clinic_number_unique unique (clinic_id, patient_number),
  constraint patients_clinic_code_unique unique (clinic_id, patient_code),
  constraint patients_patient_code_format check (patient_code ~ '^PT-[0-9]{5,}$'),
  constraint patients_email_required_for_email_pref check (
    contact_preference <> 'email' or email is not null
  )
);

-- Search indexes (clinic scoped; partial on active patients).
create index if not exists patients_clinic_name_idx
  on public.patients (clinic_id, lower(full_name))
  where archived_at is null;

create index if not exists patients_clinic_phone_idx
  on public.patients (clinic_id, phone)
  where archived_at is null;

create index if not exists patients_clinic_created_idx
  on public.patients (clinic_id, created_at desc);

-- Trigram indexes make substring name/phone searches efficient where the
-- pg_trgm extension is available (Supabase ships it). If the local embedded
-- test database lacks it, keep the btree indexes above.
do $$
begin
  begin
    create extension if not exists pg_trgm;
    execute 'create index if not exists patients_full_name_trgm_idx on public.patients using gin (full_name gin_trgm_ops)';
    execute 'create index if not exists patients_phone_trgm_idx on public.patients using gin (phone gin_trgm_ops)';
  exception when others then
    raise notice 'pg_trgm not available; kept btree search indexes only: %', sqlerrm;
  end;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Patient ID generation + write validation (SECURITY DEFINER, pinned path)
-- ---------------------------------------------------------------------------

-- Atomically increments and returns the next per-clinic patient number.
create or replace function public.next_patient_number(p_clinic_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_num integer;
begin
  insert into public.clinic_patient_counters as c (clinic_id, last_number)
  values (p_clinic_id, 1)
  on conflict (clinic_id) do update
    set last_number = c.last_number + 1
  returning last_number into v_num;

  return v_num;
end $$;

-- Normalises and validates every patient write. Runs as the table owner so
-- the per-clinic counter can be incremented without exposing its table.
create or replace function public.patients_before_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text;
  v_phone text;
  v_email text;
  v_num integer;
begin
  v_name := btrim(regexp_replace(coalesce(new.full_name, ''), '\s+', ' ', 'g'));
  if char_length(v_name) < 2 then
    raise exception 'Patient name is required.' using errcode = '22023';
  end if;
  new.full_name := v_name;

  if new.date_of_birth is null then
    raise exception 'Date of birth is required.' using errcode = '22023';
  end if;

  if new.date_of_birth > current_date then
    raise exception 'Date of birth cannot be in the future.' using errcode = '22023';
  end if;

  v_phone := public.normalize_indian_phone(new.phone);
  new.phone := v_phone;

  v_email := nullif(lower(btrim(coalesce(new.email, ''))), '');
  if v_email is not null and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if coalesce(new.contact_preference, 'phone') = 'email' and v_email is null then
    raise exception 'Email is required when contact preference is Email.' using errcode = '22023';
  end if;
  new.email := v_email;

  new.address := nullif(btrim(coalesce(new.address, '')), '');
  new.insured := coalesce(new.insured, false);
  new.contact_preference := coalesce(new.contact_preference, 'phone');

  if tg_op = 'INSERT' then
    new.id := coalesce(new.id, gen_random_uuid());
    if new.created_by is null then
      new.created_by := auth.uid();
    end if;
    v_num := public.next_patient_number(new.clinic_id);
    new.patient_number := v_num;
    new.patient_code := 'PT-' || lpad(v_num::text, 5, '0');
  else
    if new.clinic_id is distinct from old.clinic_id then
      raise exception 'A patient record cannot be moved to another clinic.' using errcode = '42501';
    end if;
    if new.patient_number is distinct from old.patient_number
       or new.patient_code is distinct from old.patient_code
       or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      raise exception 'Patient ID, created by and registration date cannot be changed.' using errcode = '42501';
    end if;
  end if;

  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Client-callable RPCs
-- ---------------------------------------------------------------------------

-- Duplicate-phone warning lookup. Returns non-archived patients in the same
-- clinic whose normalised phone matches. Raises when the caller is not an
-- active member of that clinic, or when the supplied phone is invalid.
create or replace function public.find_patient_phone_matches(
  p_clinic_id uuid,
  p_phone text,
  p_exclude_patient_id uuid default null
)
returns table (
  id uuid,
  patient_code text,
  full_name text,
  phone text,
  date_of_birth date
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_phone text;
begin
  if not public.is_clinic_member(p_clinic_id) then
    raise exception 'You do not have access to this clinic.' using errcode = '42501';
  end if;

  v_phone := public.normalize_indian_phone(p_phone);

  return query
    select p.id, p.patient_code, p.full_name, p.phone, p.date_of_birth
    from public.patients p
    where p.clinic_id = p_clinic_id
      and p.archived_at is null
      and p.phone = v_phone
      and (p_exclude_patient_id is null or p.id <> p_exclude_patient_id)
    order by p.created_at;
end $$;

-- Archive a patient (soft delete). Allowed for clinic administrators and
-- dentists only; receptionists cannot archive clinical/financial history.
create or replace function public.archive_patient(p_patient_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_clinic uuid;
  v_role public.clinic_role;
begin
  select p.clinic_id into v_clinic
  from public.patients p
  where p.id = p_patient_id;

  if v_clinic is null then
    raise exception 'Patient not found.' using errcode = 'P0002';
  end if;

  v_role := public.get_my_clinic_role(v_clinic);
  if v_role is null then
    raise exception 'You do not have access to this patient.' using errcode = '42501';
  end if;

  if v_role not in ('clinic_admin', 'dentist') then
    raise exception 'Only clinic administrators or dentists can archive patient records.' using errcode = '42501';
  end if;

  update public.patients
     set archived_at = coalesce(archived_at, now()),
         archived_by = coalesce(archived_by, auth.uid())
   where id = p_patient_id;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Triggers
-- ---------------------------------------------------------------------------
drop trigger if exists patients_before_write on public.patients;
create trigger patients_before_write
  before insert or update on public.patients
  for each row execute function public.patients_before_write();

drop trigger if exists patients_prevent_clinic_reassignment on public.patients;
create trigger patients_prevent_clinic_reassignment
  before update on public.patients
  for each row execute function public.prevent_clinic_reassignment();

drop trigger if exists patients_set_updated_at on public.patients;
create trigger patients_set_updated_at
  before update on public.patients
  for each row execute function public.set_updated_at();

drop trigger if exists patients_audit on public.patients;
create trigger patients_audit
  after insert or update or delete on public.patients
  for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------------------
-- 7. Row Level Security — default deny, clinic scoped
-- ---------------------------------------------------------------------------
alter table public.clinic_patient_counters enable row level security;
alter table public.patients enable row level security;

drop policy if exists patients_select_member on public.patients;
create policy patients_select_member on public.patients
  for select to authenticated
  using (public.is_clinic_member(clinic_id));

drop policy if exists patients_insert_member on public.patients;
create policy patients_insert_member on public.patients
  for insert to authenticated
  with check (public.is_clinic_member(clinic_id));

drop policy if exists patients_update_member on public.patients;
create policy patients_update_member on public.patients
  for update to authenticated
  using (public.is_clinic_member(clinic_id))
  with check (public.is_clinic_member(clinic_id));

-- No delete policy: hard deletes are denied for every client role.

-- ---------------------------------------------------------------------------
-- 8. Privileges — minimum grants for authenticated, nothing for anon
-- ---------------------------------------------------------------------------
revoke all on table public.patients, public.clinic_patient_counters from anon, authenticated;

grant select on public.patients to authenticated;

-- Clients may create patients only in their own clinic (validated by RLS and
-- the before-write trigger). Patient ID, creator and timestamps are
-- server-assigned and not insertable/grantable.
grant insert (clinic_id, full_name, date_of_birth, sex, phone, email, address, insured, contact_preference)
  on public.patients to authenticated;

-- Clients may edit demographic fields only. clinic_id, patient ID, created_*,
-- archived_* and updated_at remain immutable/blocked; archiving goes through
-- public.archive_patient().
grant update (full_name, date_of_birth, sex, phone, email, address, insured, contact_preference)
  on public.patients to authenticated;

revoke all on function public.normalize_indian_phone(text) from public, anon, authenticated;
revoke all on function public.patient_age(date) from public, anon, authenticated;
revoke all on function public.next_patient_number(uuid) from public, anon, authenticated;
revoke all on function public.patients_before_write() from public, anon, authenticated;
revoke all on function public.find_patient_phone_matches(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.archive_patient(uuid) from public, anon, authenticated;

grant execute on function public.patient_age(date) to authenticated;
grant execute on function public.find_patient_phone_matches(uuid, text, uuid) to authenticated;
grant execute on function public.archive_patient(uuid) to authenticated;
