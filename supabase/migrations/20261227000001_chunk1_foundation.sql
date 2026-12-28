-- ============================================================================
-- Patman — CHUNK 1: application foundation
--
-- Creates the clinic tenancy foundation approved in Architecture & Implement-
-- ation Plan v2:
--   * clinics, profiles, clinic_members, clinic_invitations, dentists
--   * audit_log (append-only)
--   * helper functions + Row Level Security (default deny, clinic scoped)
--   * concurrency-safe RPCs for clinic onboarding, invitations and membership
--     management
--
-- Nothing in this migration implements patient management, scheduling,
-- billing, medical records, treatment plans or treatment notes.
--
-- Notes
--   * Every SECURITY DEFINER function pins a fixed search_path and performs
--     explicit authorisation checks.
--   * Client roles (authenticated) receive the minimum table/column grants
--     required; anonymous requests receive nothing.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Enumerated types
-- ---------------------------------------------------------------------------
do $$
begin
  create type public.clinic_role as enum ('clinic_admin', 'dentist', 'receptionist');
exception when duplicate_object then null;
end $$;

do $$
begin
  create type public.member_status as enum ('active', 'invited', 'suspended');
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Generic trigger helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.updated_at = now();
  return new;
end $$;

create or replace function public.prevent_clinic_reassignment()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.clinic_id is distinct from old.clinic_id then
    raise exception 'clinic_id cannot be changed after creation' using errcode = '42501';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------

-- 3.1 Clinics (tenant root)
create table if not exists public.clinics (
  id uuid primary key default gen_random_uuid(),
  name text not null
    constraint clinics_name_len check (char_length(btrim(name)) between 2 and 120),
  slug text not null unique
    constraint clinics_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  phone text,
  email text
    constraint clinics_email_format check (email is null or email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  address_line1 text,
  address_line2 text,
  city text,
  state text,
  pincode text
    constraint clinics_pincode_format check (pincode is null or pincode ~ '^[0-9]{6}$'),
  country text not null default 'India',
  timezone text not null default 'Asia/Kolkata'
    constraint clinics_timezone_not_blank check (char_length(btrim(timezone)) > 0),
  currency text not null default 'INR'
    constraint clinics_currency_format check (currency ~ '^[A-Z]{3}$'),
  gstin text,
  invoice_prefix text,
  settings jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3.2 User profiles (1:1 with auth.users)
create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text,
  full_name text not null default '',
  phone text,
  avatar_url text,
  default_clinic_id uuid references public.clinics (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3.3 Clinic memberships (user ↔ clinic ↔ role)
create table if not exists public.clinic_members (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  role public.clinic_role not null default 'receptionist',
  status public.member_status not null default 'active',
  can_view_clinical boolean not null default false,
  can_override_conflicts boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinic_members_clinic_user_unique unique (clinic_id, user_id),
  constraint clinic_members_role_flag_default check (
    (role = 'receptionist') or (can_view_clinical = true)
  )
);

create index if not exists clinic_members_user_idx on public.clinic_members (user_id);
create index if not exists clinic_members_clinic_idx on public.clinic_members (clinic_id);

-- 3.4 Clinic invitations (server-issued, token hashed at rest)
create table if not exists public.clinic_invitations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  email text not null
    constraint clinic_invitations_email_format check (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  role public.clinic_role not null default 'receptionist',
  token_hash text not null unique,
  invited_by uuid not null references auth.users (id) on delete restrict,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists clinic_invitations_clinic_idx on public.clinic_invitations (clinic_id);
create unique index if not exists clinic_invitations_pending_unique
  on public.clinic_invitations (clinic_id, email)
  where accepted_at is null and revoked_at is null;

-- 3.5 Dentists (practice resource; optionally linked to a login account)
create table if not exists public.dentists (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  user_id uuid,
  full_name text not null
    constraint dentists_name_len check (char_length(btrim(full_name)) between 2 and 120),
  phone text,
  email text
    constraint dentists_email_format check (email is null or email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  registration_number text,
  specialization text,
  notes text,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint dentists_clinic_user_unique unique (clinic_id, user_id),
  constraint dentists_member_fkey foreign key (clinic_id, user_id)
    references public.clinic_members (clinic_id, user_id)
    on delete set null (user_id)
);

create index if not exists dentists_clinic_idx on public.dentists (clinic_id) where archived_at is null;
create unique index if not exists dentists_clinic_registration_unique
  on public.dentists (clinic_id, lower(registration_number))
  where registration_number is not null and archived_at is null;

-- 3.6 Append-only audit log
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  clinic_id uuid references public.clinics (id),
  actor_user_id uuid,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_log_clinic_created_idx on public.audit_log (clinic_id, created_at desc);
create index if not exists audit_log_entity_idx on public.audit_log (entity_type, entity_id);

-- ---------------------------------------------------------------------------
-- 4. Membership helper functions (SECURITY DEFINER; fixed search_path)
-- ---------------------------------------------------------------------------
create or replace function public.get_my_clinic_role(p_clinic_id uuid)
returns public.clinic_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.role
  from public.clinic_members m
  where m.clinic_id = p_clinic_id
    and m.user_id = auth.uid()
    and m.status = 'active'
  limit 1;
$$;

create or replace function public.is_clinic_member(p_clinic_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.clinic_members m
    where m.clinic_id = p_clinic_id
      and m.user_id = auth.uid()
      and m.status = 'active'
  );
$$;

create or replace function public.is_clinic_admin(p_clinic_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.clinic_members m
    where m.clinic_id = p_clinic_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and m.role = 'clinic_admin'
  );
$$;

create or replace function public.shares_clinic_with(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.clinic_members me
    join public.clinic_members other
      on other.clinic_id = me.clinic_id
    where me.user_id = auth.uid()
      and me.status = 'active'
      and other.user_id = p_user_id
  );
$$;

-- ---------------------------------------------------------------------------
-- 5. Audit logging (append-only)
-- ---------------------------------------------------------------------------
create or replace function public.prevent_audit_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  raise exception 'audit_log is append-only' using errcode = '42501';
end $$;

create or replace function public.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) else '{}'::jsonb end;
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) else '{}'::jsonb end;
  v_clinic uuid;
  v_entity uuid;
  v_meta jsonb;
  v_action text := lower(tg_table_name) || '.' || lower(tg_op);
begin
  if tg_table_name = 'clinics' then
    v_clinic := coalesce((v_new ->> 'id')::uuid, (v_old ->> 'id')::uuid);
    v_entity := v_clinic;
  else
    v_clinic := coalesce((v_new ->> 'clinic_id')::uuid, (v_old ->> 'clinic_id')::uuid);
    v_entity := coalesce((v_new ->> 'id')::uuid, (v_old ->> 'id')::uuid);
  end if;

  if tg_op = 'UPDATE' then
    select coalesce(
             jsonb_object_agg(key, jsonb_build_object('old', v_old -> key, 'new', v_new -> key)),
             '{}'::jsonb
           )
      into v_meta
      from jsonb_object_keys(v_new) as key
     where (v_old -> key) is distinct from (v_new -> key);
  elsif tg_op = 'INSERT' then
    v_meta := v_new;
  else
    v_meta := v_old;
  end if;

  v_meta := coalesce(v_meta, '{}'::jsonb) - 'token_hash';

  insert into public.audit_log (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (v_clinic, auth.uid(), v_action, tg_table_name, v_entity, v_meta);

  return null;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Profile maintenance
-- ---------------------------------------------------------------------------
create or replace function public.validate_profile_default_clinic()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.default_clinic_id is not null
     and new.default_clinic_id is distinct from old.default_clinic_id
     and auth.uid() is not null
     and not public.is_clinic_member(new.default_clinic_id) then
    raise exception 'default_clinic_id must reference a clinic you belong to' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (user_id, email, full_name, phone)
  values (
    new.id,
    lower(coalesce(new.email, '')),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    nullif(new.raw_user_meta_data ->> 'phone', '')
  )
  on conflict (user_id) do nothing;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Onboarding / team management RPCs (transactional, concurrency-safe)
-- ---------------------------------------------------------------------------

-- 7.1 Create a clinic and become its first clinic_admin.
create or replace function public.create_clinic(
  p_name text,
  p_phone text default null,
  p_email text default null,
  p_address_line1 text default null,
  p_address_line2 text default null,
  p_city text default null,
  p_state text default null,
  p_pincode text default null,
  p_timezone text default 'Asia/Kolkata',
  p_currency text default 'INR'
)
returns public.clinics
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_base text;
  v_slug text;
  v_clinic public.clinics;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if p_name is null or char_length(btrim(p_name)) < 2 then
    raise exception 'Clinic name is required (at least 2 characters).' using errcode = '22023';
  end if;

  v_base := btrim(regexp_replace(lower(btrim(p_name)), '[^a-z0-9]+', '-', 'g'), '-');
  v_base := left(coalesce(nullif(v_base, ''), 'clinic'), 40);
  v_slug := v_base || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

  insert into public.clinics
    (name, slug, phone, email, address_line1, address_line2, city, state, pincode, timezone, currency, created_by)
  values
    (btrim(p_name),
     v_slug,
     nullif(btrim(p_phone), ''),
     lower(nullif(btrim(p_email), '')),
     nullif(btrim(p_address_line1), ''),
     nullif(btrim(p_address_line2), ''),
     nullif(btrim(p_city), ''),
     nullif(btrim(p_state), ''),
     nullif(btrim(p_pincode), ''),
     coalesce(nullif(btrim(p_timezone), ''), 'Asia/Kolkata'),
     upper(coalesce(nullif(btrim(p_currency), ''), 'INR')),
     v_uid)
  returning * into v_clinic;

  insert into public.profiles (user_id, email, full_name)
  values (v_uid, lower(coalesce(auth.email(), '')), coalesce(auth.jwt() -> 'user_metadata' ->> 'full_name', ''))
  on conflict (user_id) do nothing;

  insert into public.clinic_members (clinic_id, user_id, role, status, can_view_clinical, can_override_conflicts)
  values (v_clinic.id, v_uid, 'clinic_admin', 'active', true, true);

  update public.profiles
     set default_clinic_id = v_clinic.id,
         updated_at = now()
   where user_id = v_uid;

  return v_clinic;
end $$;

-- 7.2 Issue a clinic invitation (administrators only). The token is shown once.
create or replace function public.create_clinic_invitation(
  p_clinic_id uuid,
  p_email text,
  p_role public.clinic_role default 'receptionist'
)
returns table (invitation_id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_inv public.clinic_invitations;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if not public.is_clinic_admin(p_clinic_id) then
    raise exception 'Only clinic administrators can invite team members.' using errcode = '42501';
  end if;
  if v_email = '' or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'A valid email address is required.' using errcode = '22023';
  end if;
  if p_role is null then
    raise exception 'A role is required.' using errcode = '22023';
  end if;

  insert into public.clinic_invitations (clinic_id, email, role, token_hash, invited_by, expires_at)
  values (
    p_clinic_id,
    v_email,
    p_role,
    encode(sha256(convert_to(v_token, 'UTF8')), 'hex'),
    v_uid,
    now() + interval '7 days'
  )
  returning * into v_inv;

  invitation_id := v_inv.id;
  token := v_token;
  expires_at := v_inv.expires_at;
  return next;
exception
  when unique_violation then
    raise exception 'A pending invitation for this email already exists.' using errcode = '23505';
end $$;

-- 7.3 Revoke a pending invitation (administrators only).
create or replace function public.revoke_clinic_invitation(p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inv public.clinic_invitations;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  select * into v_inv from public.clinic_invitations where id = p_invitation_id for update;
  if not found then
    raise exception 'Invitation not found.' using errcode = 'P0001';
  end if;
  if not public.is_clinic_admin(v_inv.clinic_id) then
    raise exception 'Only clinic administrators can revoke invitations.' using errcode = '42501';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'This invitation has already been accepted.' using errcode = 'P0001';
  end if;

  update public.clinic_invitations
     set revoked_at = coalesce(revoked_at, now()),
         updated_at = now()
   where id = p_invitation_id;
end $$;

-- 7.4 Accept an invitation (matches the signed-in user's verified email).
create or replace function public.accept_clinic_invitation(p_token text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(coalesce(auth.email(), ''));
  v_hash text;
  v_inv public.clinic_invitations;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if p_token is null or char_length(p_token) < 32 then
    raise exception 'This invitation link is not valid.' using errcode = 'P0001';
  end if;

  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  select * into v_inv from public.clinic_invitations where token_hash = v_hash for update;
  if not found then
    raise exception 'This invitation link is not valid.' using errcode = 'P0001';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'This invitation has already been used.' using errcode = 'P0001';
  end if;
  if v_inv.revoked_at is not null then
    raise exception 'This invitation has been revoked.' using errcode = 'P0001';
  end if;
  if v_inv.expires_at < now() then
    raise exception 'This invitation has expired. Ask your clinic administrator for a new one.' using errcode = 'P0001';
  end if;
  if v_email = '' or v_inv.email <> v_email then
    raise exception 'This invitation was sent to a different email address. Sign in as % to accept it.', v_inv.email
      using errcode = '42501';
  end if;

  insert into public.profiles (user_id, email, full_name)
  values (v_uid, v_email, coalesce(auth.jwt() -> 'user_metadata' ->> 'full_name', ''))
  on conflict (user_id) do nothing;

  insert into public.clinic_members (clinic_id, user_id, role, status, can_view_clinical, can_override_conflicts)
  values (
    v_inv.clinic_id,
    v_uid,
    v_inv.role,
    'active',
    (v_inv.role <> 'receptionist'),
    true
  );

  update public.clinic_invitations
     set accepted_at = now(),
         accepted_by = v_uid,
         updated_at = now()
   where id = v_inv.id;

  update public.profiles
     set default_clinic_id = case when default_clinic_id is null then v_inv.clinic_id else default_clinic_id end,
         updated_at = now()
   where user_id = v_uid;

  return v_inv.clinic_id;
exception
  when unique_violation then
    raise exception 'You are already a member of this clinic.' using errcode = '23505';
end $$;

-- 7.5 Update a team member's role / status / flags (administrators only).
create or replace function public.update_clinic_member(
  p_member_id uuid,
  p_role public.clinic_role default null,
  p_status public.member_status default null,
  p_can_view_clinical boolean default null,
  p_can_override_conflicts boolean default null
)
returns public.clinic_members
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_member public.clinic_members;
  v_role public.clinic_role;
  v_status public.member_status;
  v_view boolean;
  v_override boolean;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  select * into v_member from public.clinic_members where id = p_member_id for update;
  if not found then
    raise exception 'Team member not found.' using errcode = 'P0001';
  end if;
  if not public.is_clinic_admin(v_member.clinic_id) then
    raise exception 'Only clinic administrators can manage team members.' using errcode = '42501';
  end if;
  if v_member.user_id = v_uid then
    raise exception 'You cannot change your own role or status.' using errcode = '42501';
  end if;

  v_role := coalesce(p_role, v_member.role);
  v_status := coalesce(p_status, v_member.status);
  v_view := coalesce(
    p_can_view_clinical,
    case when p_role is not null then v_role in ('clinic_admin', 'dentist') else v_member.can_view_clinical end
  );
  v_override := coalesce(p_can_override_conflicts, v_member.can_override_conflicts);

  if v_role = 'receptionist' and v_view then
    raise exception 'Receptionists cannot hold clinical-record access without an administrator decision.'
      using errcode = '22023';
  end if;

  -- Never allow a clinic to lose its last active administrator.
  if v_member.role = 'clinic_admin' and v_member.status = 'active'
     and (v_role <> 'clinic_admin' or v_status <> 'active') then
    if not exists (
      select 1
      from public.clinic_members m
      where m.clinic_id = v_member.clinic_id
        and m.role = 'clinic_admin'
        and m.status = 'active'
        and m.id <> v_member.id
    ) then
      raise exception 'The clinic must keep at least one active administrator.' using errcode = 'P0001';
    end if;
  end if;

  update public.clinic_members
     set role = v_role,
         status = v_status,
         can_view_clinical = v_view,
         can_override_conflicts = v_override,
         updated_at = now()
   where id = p_member_id
  returning * into v_member;

  return v_member;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Triggers
-- ---------------------------------------------------------------------------

-- 8.1 updated_at maintenance
drop trigger if exists clinics_set_updated_at on public.clinics;
create trigger clinics_set_updated_at
  before update on public.clinics
  for each row execute function public.set_updated_at();

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists clinic_members_set_updated_at on public.clinic_members;
create trigger clinic_members_set_updated_at
  before update on public.clinic_members
  for each row execute function public.set_updated_at();

drop trigger if exists clinic_invitations_set_updated_at on public.clinic_invitations;
create trigger clinic_invitations_set_updated_at
  before update on public.clinic_invitations
  for each row execute function public.set_updated_at();

drop trigger if exists dentists_set_updated_at on public.dentists;
create trigger dentists_set_updated_at
  before update on public.dentists
  for each row execute function public.set_updated_at();

-- 8.2 clinic_id is immutable on every clinic-scoped table
drop trigger if exists clinic_members_prevent_clinic_reassignment on public.clinic_members;
create trigger clinic_members_prevent_clinic_reassignment
  before update on public.clinic_members
  for each row execute function public.prevent_clinic_reassignment();

drop trigger if exists clinic_invitations_prevent_clinic_reassignment on public.clinic_invitations;
create trigger clinic_invitations_prevent_clinic_reassignment
  before update on public.clinic_invitations
  for each row execute function public.prevent_clinic_reassignment();

drop trigger if exists dentists_prevent_clinic_reassignment on public.dentists;
create trigger dentists_prevent_clinic_reassignment
  before update on public.dentists
  for each row execute function public.prevent_clinic_reassignment();

-- 8.3 default clinic preference validation
drop trigger if exists profiles_validate_default_clinic on public.profiles;
create trigger profiles_validate_default_clinic
  before update on public.profiles
  for each row execute function public.validate_profile_default_clinic();

-- 8.4 audit logging for clinic foundation tables
drop trigger if exists clinics_audit on public.clinics;
create trigger clinics_audit
  after insert or update or delete on public.clinics
  for each row execute function public.audit_row_change();

drop trigger if exists clinic_members_audit on public.clinic_members;
create trigger clinic_members_audit
  after insert or update or delete on public.clinic_members
  for each row execute function public.audit_row_change();

drop trigger if exists clinic_invitations_audit on public.clinic_invitations;
create trigger clinic_invitations_audit
  after insert or update or delete on public.clinic_invitations
  for each row execute function public.audit_row_change();

drop trigger if exists dentists_audit on public.dentists;
create trigger dentists_audit
  after insert or update or delete on public.dentists
  for each row execute function public.audit_row_change();

-- 8.5 audit_log is append-only
drop trigger if exists audit_log_append_only on public.audit_log;
create trigger audit_log_append_only
  before update or delete on public.audit_log
  for each row execute function public.prevent_audit_mutation();

drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate
  before truncate on public.audit_log
  for each statement execute function public.prevent_audit_mutation();

-- 8.6 profile row for every new auth user
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- 9. Row Level Security — default deny, clinic scoped
-- ---------------------------------------------------------------------------
alter table public.clinics enable row level security;
alter table public.profiles enable row level security;
alter table public.clinic_members enable row level security;
alter table public.clinic_invitations enable row level security;
alter table public.dentists enable row level security;
alter table public.audit_log enable row level security;

-- 9.1 clinics: readable by active members, editable by active admins
drop policy if exists clinics_select_member on public.clinics;
create policy clinics_select_member on public.clinics
  for select to authenticated
  using (public.is_clinic_member(id));

drop policy if exists clinics_update_admin on public.clinics;
create policy clinics_update_admin on public.clinics
  for update to authenticated
  using (public.is_clinic_admin(id))
  with check (public.is_clinic_admin(id));

-- 9.2 profiles: self, or users sharing a clinic (needed for team/dentist display)
drop policy if exists profiles_select_self_or_clinic on public.profiles;
create policy profiles_select_self_or_clinic on public.profiles
  for select to authenticated
  using (user_id = auth.uid() or public.shares_clinic_with(user_id));

drop policy if exists profiles_insert_self on public.profiles;
create policy profiles_insert_self on public.profiles
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 9.3 clinic_members: readable by members of the same clinic (read-only by design)
drop policy if exists clinic_members_select_same_clinic on public.clinic_members;
create policy clinic_members_select_same_clinic on public.clinic_members
  for select to authenticated
  using (public.is_clinic_member(clinic_id));

-- 9.4 clinic_invitations: readable by clinic administrators only
drop policy if exists clinic_invitations_select_admin on public.clinic_invitations;
create policy clinic_invitations_select_admin on public.clinic_invitations
  for select to authenticated
  using (public.is_clinic_admin(clinic_id));

-- 9.5 dentists: readable by members, writable by administrators
drop policy if exists dentists_select_same_clinic on public.dentists;
create policy dentists_select_same_clinic on public.dentists
  for select to authenticated
  using (public.is_clinic_member(clinic_id));

drop policy if exists dentists_insert_admin on public.dentists;
create policy dentists_insert_admin on public.dentists
  for insert to authenticated
  with check (public.is_clinic_admin(clinic_id));

drop policy if exists dentists_update_admin on public.dentists;
create policy dentists_update_admin on public.dentists
  for update to authenticated
  using (public.is_clinic_admin(clinic_id))
  with check (public.is_clinic_admin(clinic_id));

-- 9.6 audit_log: readable by clinic administrators only, never writable by clients
drop policy if exists audit_log_select_admin on public.audit_log;
create policy audit_log_select_admin on public.audit_log
  for select to authenticated
  using (clinic_id is not null and public.is_clinic_admin(clinic_id));

-- ---------------------------------------------------------------------------
-- 10. Privileges — minimum grants for authenticated, nothing for anon
-- ---------------------------------------------------------------------------
revoke all on table public.clinics, public.profiles, public.clinic_members,
  public.clinic_invitations, public.dentists, public.audit_log
  from anon, authenticated;

revoke all on sequence public.audit_log_id_seq from anon, authenticated;

grant select on public.clinics to authenticated;
grant update (name, phone, email, address_line1, address_line2, city, state,
              pincode, country, timezone, currency, gstin, invoice_prefix, settings)
  on public.clinics to authenticated;

grant select on public.profiles to authenticated;
grant insert (user_id, email, full_name, phone, avatar_url) on public.profiles to authenticated;
grant update (full_name, phone, avatar_url, default_clinic_id) on public.profiles to authenticated;

grant select on public.clinic_members to authenticated;

grant select (id, clinic_id, email, role, invited_by, expires_at, accepted_at,
              accepted_by, revoked_at, created_at, updated_at)
  on public.clinic_invitations to authenticated;

grant select on public.dentists to authenticated;
grant insert (clinic_id, user_id, full_name, phone, email, registration_number, specialization, notes)
  on public.dentists to authenticated;
grant update (user_id, full_name, phone, email, registration_number, specialization, notes, archived_at)
  on public.dentists to authenticated;

grant select on public.audit_log to authenticated;

-- Function privileges: revoke the Supabase default PUBLIC/anon execute grant,
-- then allow only authenticated for the client-callable helpers and RPCs.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'get_my_clinic_role', 'is_clinic_member', 'is_clinic_admin', 'shares_clinic_with',
        'create_clinic', 'create_clinic_invitation', 'revoke_clinic_invitation',
        'accept_clinic_invitation', 'update_clinic_member'
      )
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
exception
  when undefined_object then
    raise;
end $$;
