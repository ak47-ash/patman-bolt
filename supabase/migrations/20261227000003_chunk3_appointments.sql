-- ============================================================================
-- Patman — CHUNK 3: Dentist scheduling and calendar
--
-- Builds on the approved Chunk 1 foundation (clinics, dentists, audit_log)
-- and Chunk 2 patients. Creates:
--   * appointments + appointment_history (append-only)
--   * clinic-scoped RLS (read-only for clients; all writes via RPC)
--   * concurrency-safe create/update/status RPCs with database-enforced
--     conflict detection and explicit, audited conflict override
--   * conflict preview RPC for the two-step UI warning
--
-- Conflict rule (approved):
--   Existing start < New end AND Existing end > New start
--   Only status = 'cancelled' is excluded. Touching boundaries do not conflict.
-- Approved overrides apply only to the specific booking/reschedule; every
-- later booking re-checks under a per-dentist advisory transaction lock.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Types and supporting uniqueness for composite clinic-scoped FKs
-- ---------------------------------------------------------------------------
do $$
begin
  create type public.appointment_status as enum ('scheduled', 'completed', 'cancelled', 'no_show');
exception
  when duplicate_object then null;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'patients_clinic_id_id_key'
      and conrelid = 'public.patients'::regclass
  ) then
    alter table public.patients
      add constraint patients_clinic_id_id_key unique (clinic_id, id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'dentists_clinic_id_id_key'
      and conrelid = 'public.dentists'::regclass
  ) then
    alter table public.dentists
      add constraint dentists_clinic_id_id_key unique (clinic_id, id);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Appointments and appointment history
-- ---------------------------------------------------------------------------
create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  patient_id uuid not null,
  dentist_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  appointment_type text not null default 'Consultation'
    constraint appointments_type_len check (char_length(btrim(appointment_type)) between 1 and 80),
  notes text
    constraint appointments_notes_len check (notes is null or char_length(notes) <= 2000),
  status public.appointment_status not null default 'scheduled',
  conflict_override boolean not null default false,
  conflict_override_by uuid references auth.users (id) on delete set null,
  conflict_override_at timestamptz,
  created_by uuid not null default auth.uid() references public.profiles (user_id) on delete restrict,
  updated_by uuid references public.profiles (user_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint appointments_ends_after_start check (ends_at > starts_at),
  constraint appointments_clinic_id_key unique (clinic_id, id),
  constraint appointments_patient_fkey foreign key (clinic_id, patient_id)
    references public.patients (clinic_id, id) on delete restrict,
  constraint appointments_dentist_fkey foreign key (clinic_id, dentist_id)
    references public.dentists (clinic_id, id) on delete restrict,
  constraint appointments_override_fields check (
    (conflict_override and conflict_override_by is not null and conflict_override_at is not null)
    or (not conflict_override and conflict_override_by is null and conflict_override_at is null)
  )
);

-- Only non-cancelled appointments participate in conflict checks.
create index if not exists appointments_dentist_time_idx
  on public.appointments (clinic_id, dentist_id, starts_at, ends_at)
  where status <> 'cancelled';

create index if not exists appointments_clinic_start_idx
  on public.appointments (clinic_id, starts_at);

create index if not exists appointments_patient_idx
  on public.appointments (clinic_id, patient_id, starts_at desc);

create table if not exists public.appointment_history (
  id bigint generated always as identity primary key,
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  appointment_id uuid not null,
  action text not null,
  actor_user_id uuid,
  changes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint appointment_history_appointment_fkey foreign key (clinic_id, appointment_id)
    references public.appointments (clinic_id, id) on delete cascade
);

create index if not exists appointment_history_appointment_idx
  on public.appointment_history (appointment_id, created_at);

-- Append-only history guard (same approach as audit_log).
create or replace function public.prevent_appointment_history_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  raise exception 'appointment_history is append-only' using errcode = '42501';
end $$;

drop trigger if exists appointment_history_no_update on public.appointment_history;
create trigger appointment_history_no_update
  before update or delete on public.appointment_history
  for each row execute function public.prevent_appointment_history_mutation();

drop trigger if exists appointment_history_no_truncate on public.appointment_history;
create trigger appointment_history_no_truncate
  before truncate on public.appointment_history
  for each statement execute function public.prevent_appointment_history_mutation();

-- Automatic history timeline for every appointment write.
create or replace function public.record_appointment_history()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_action text;
  v_changes jsonb := '{}'::jsonb;
begin
  if tg_op = 'INSERT' then
    v_action := case when new.conflict_override then 'created_with_conflict_override' else 'created' end;
    v_changes := jsonb_build_object(
      'starts_at', jsonb_build_object('new', new.starts_at),
      'ends_at', jsonb_build_object('new', new.ends_at),
      'dentist_id', jsonb_build_object('new', new.dentist_id),
      'patient_id', jsonb_build_object('new', new.patient_id),
      'appointment_type', jsonb_build_object('new', new.appointment_type),
      'status', jsonb_build_object('new', new.status),
      'conflict_override', jsonb_build_object('new', new.conflict_override),
      'notes', jsonb_build_object('new', new.notes)
    );
  elsif tg_op = 'UPDATE' then
    if old.starts_at is distinct from new.starts_at then
      v_changes := v_changes || jsonb_build_object('starts_at', jsonb_build_object('old', old.starts_at, 'new', new.starts_at));
    end if;
    if old.ends_at is distinct from new.ends_at then
      v_changes := v_changes || jsonb_build_object('ends_at', jsonb_build_object('old', old.ends_at, 'new', new.ends_at));
    end if;
    if old.dentist_id is distinct from new.dentist_id then
      v_changes := v_changes || jsonb_build_object('dentist_id', jsonb_build_object('old', old.dentist_id, 'new', new.dentist_id));
    end if;
    if old.patient_id is distinct from new.patient_id then
      v_changes := v_changes || jsonb_build_object('patient_id', jsonb_build_object('old', old.patient_id, 'new', new.patient_id));
    end if;
    if old.appointment_type is distinct from new.appointment_type then
      v_changes := v_changes || jsonb_build_object('appointment_type', jsonb_build_object('old', old.appointment_type, 'new', new.appointment_type));
    end if;
    if old.status is distinct from new.status then
      v_changes := v_changes || jsonb_build_object('status', jsonb_build_object('old', old.status, 'new', new.status));
    end if;
    if old.notes is distinct from new.notes then
      v_changes := v_changes || jsonb_build_object('notes', jsonb_build_object('old', old.notes, 'new', new.notes));
    end if;
    if old.conflict_override is distinct from new.conflict_override then
      v_changes := v_changes || jsonb_build_object(
        'conflict_override',
        jsonb_build_object('old', old.conflict_override, 'new', new.conflict_override)
      );
    end if;

    if old.status is distinct from new.status and new.status = 'cancelled' then
      v_action := 'cancelled';
    elsif old.status is distinct from new.status then
      v_action := 'status_changed';
    elsif old.starts_at is distinct from new.starts_at or old.ends_at is distinct from new.ends_at then
      v_action := 'rescheduled';
    elsif old.dentist_id is distinct from new.dentist_id then
      v_action := 'dentist_changed';
    elsif old.patient_id is distinct from new.patient_id then
      v_action := 'patient_changed';
    elsif old.conflict_override is distinct from new.conflict_override then
      v_action := 'conflict_override_updated';
    elsif old.notes is distinct from new.notes then
      v_action := 'notes_updated';
    elsif old.appointment_type is distinct from new.appointment_type then
      v_action := 'type_changed';
    else
      v_action := 'updated';
    end if;
  else
    v_action := 'deleted';
    v_changes := jsonb_build_object('snapshot', to_jsonb(old));
  end if;

  insert into public.appointment_history (clinic_id, appointment_id, action, actor_user_id, changes)
  values (
    coalesce(new.clinic_id, old.clinic_id),
    coalesce(new.id, old.id),
    v_action,
    auth.uid(),
    v_changes
  );

  return null;
end $$;

drop trigger if exists appointments_record_history on public.appointments;
create trigger appointments_record_history
  after insert or update or delete on public.appointments
  for each row execute function public.record_appointment_history();

drop trigger if exists appointments_prevent_clinic_reassignment on public.appointments;
create trigger appointments_prevent_clinic_reassignment
  before update on public.appointments
  for each row execute function public.prevent_clinic_reassignment();

drop trigger if exists appointments_set_updated_at on public.appointments;
create trigger appointments_set_updated_at
  before update on public.appointments
  for each row execute function public.set_updated_at();

drop trigger if exists appointments_audit on public.appointments;
create trigger appointments_audit
  after insert or update or delete on public.appointments
  for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------------------
-- 3. Conflict preview RPC (read-only; actual writes re-check under lock)
-- ---------------------------------------------------------------------------
create or replace function public.get_appointment_conflicts(
  p_clinic_id uuid,
  p_dentist_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_exclude_appointment_id uuid default null
)
returns table (
  appointment_id uuid,
  patient_id uuid,
  patient_name text,
  patient_code text,
  starts_at timestamptz,
  ends_at timestamptz,
  appointment_type text,
  status public.appointment_status,
  conflict_override boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_clinic_member(p_clinic_id) then
    raise exception 'You do not have access to this clinic.' using errcode = '42501';
  end if;

  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'Appointment end time must be after the start time.' using errcode = '22023';
  end if;

  return query
  select
    a.id as appointment_id,
    a.patient_id,
    p.full_name as patient_name,
    p.patient_code,
    a.starts_at,
    a.ends_at,
    a.appointment_type,
    a.status,
    a.conflict_override
  from public.appointments a
  join public.patients p
    on p.id = a.patient_id
   and p.clinic_id = a.clinic_id
  where a.clinic_id = p_clinic_id
    and a.dentist_id = p_dentist_id
    and a.status <> 'cancelled'
    and a.starts_at < p_ends_at
    and a.ends_at > p_starts_at
    and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
  order by a.starts_at, a.ends_at;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Appointment write RPCs — concurrency-safe per dentist
-- ---------------------------------------------------------------------------
create or replace function public.create_appointment(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_dentist_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_appointment_type text,
  p_notes text default null,
  p_override_conflict boolean default false
)
returns public.appointments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_role public.clinic_role;
  v_can_override boolean;
  v_dentist public.dentists%rowtype;
  v_patient_archived timestamptz;
  v_type text := btrim(coalesce(p_appointment_type, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_conflicts jsonb;
  v_has_conflict boolean := false;
  v_appointment public.appointments%rowtype;
begin
  if v_actor is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'Appointment end time must be after the start time.' using errcode = '22023';
  end if;

  if char_length(v_type) < 1 or char_length(v_type) > 80 then
    raise exception 'Select an appointment type.' using errcode = '22023';
  end if;

  if v_notes is not null and char_length(v_notes) > 2000 then
    raise exception 'Notes must be 2000 characters or fewer.' using errcode = '22023';
  end if;

  select m.role, m.can_override_conflicts
    into v_role, v_can_override
  from public.clinic_members m
  where m.clinic_id = p_clinic_id
    and m.user_id = v_actor
    and m.status = 'active';
  if v_role is null then
    raise exception 'You do not have access to this clinic.' using errcode = '42501';
  end if;

  select p.archived_at
    into v_patient_archived
  from public.patients p
  where p.id = p_patient_id
    and p.clinic_id = p_clinic_id;
  if not found then
    raise exception 'The selected patient does not belong to this clinic.' using errcode = '22023';
  end if;
  if v_patient_archived is not null then
    raise exception 'Archived patients cannot be booked into new appointments.' using errcode = '22023';
  end if;

  select d.*
    into v_dentist
  from public.dentists d
  where d.id = p_dentist_id
    and d.clinic_id = p_clinic_id;
  if v_dentist.id is null then
    raise exception 'The selected dentist does not belong to this clinic.' using errcode = '22023';
  end if;
  if v_dentist.archived_at is not null then
    raise exception 'The selected dentist is inactive and cannot receive appointments.' using errcode = '22023';
  end if;
  if v_role = 'dentist' and v_dentist.user_id is distinct from v_actor then
    raise exception 'Dentists can only book appointments on their own calendar.' using errcode = '42501';
  end if;

  -- Serialize booking attempts for this dentist. The lock is released at
  -- commit/rollback and ensures the conflict check + insert are atomic.
  perform pg_advisory_xact_lock(
    hashtextextended('patman.appointments:' || p_clinic_id::text || ':' || p_dentist_id::text, 0)
  );

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'appointment_id', a.id,
               'starts_at', a.starts_at,
               'ends_at', a.ends_at,
               'patient_id', a.patient_id,
               'status', a.status
             ) order by a.starts_at
           ),
           '[]'::jsonb
         )
    into v_conflicts
  from public.appointments a
  where a.clinic_id = p_clinic_id
    and a.dentist_id = p_dentist_id
    and a.status <> 'cancelled'
    and a.starts_at < p_ends_at
    and a.ends_at > p_starts_at;

  v_has_conflict := jsonb_array_length(v_conflicts) > 0;

  if v_has_conflict and not p_override_conflict then
    raise exception 'The selected time slot conflicts with an existing appointment for this dentist. Review the conflict and confirm the override to continue.'
      using errcode = 'P0001', detail = v_conflicts::text, hint = 'CONFLICT_REQUIRES_OVERRIDE';
  end if;

  if v_has_conflict and p_override_conflict and not coalesce(v_can_override, false) then
    raise exception 'You do not have permission to override appointment conflicts.' using errcode = '42501';
  end if;

  insert into public.appointments (
    clinic_id,
    patient_id,
    dentist_id,
    starts_at,
    ends_at,
    appointment_type,
    notes,
    status,
    conflict_override,
    conflict_override_by,
    conflict_override_at,
    created_by,
    updated_by
  )
  values (
    p_clinic_id,
    p_patient_id,
    p_dentist_id,
    p_starts_at,
    p_ends_at,
    v_type,
    v_notes,
    'scheduled',
    (v_has_conflict and p_override_conflict),
    case when v_has_conflict and p_override_conflict then v_actor end,
    case when v_has_conflict and p_override_conflict then now() end,
    v_actor,
    v_actor
  )
  returning * into v_appointment;

  if v_has_conflict and p_override_conflict then
    insert into public.audit_log (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      p_clinic_id,
      v_actor,
      'appointments.conflict_override',
      'appointments',
      v_appointment.id,
      jsonb_build_object(
        'conflicts', v_conflicts,
        'dentist_id', p_dentist_id,
        'patient_id', p_patient_id,
        'starts_at', p_starts_at,
        'ends_at', p_ends_at
      )
    );
  end if;

  return v_appointment;
end $$;

create or replace function public.update_appointment(
  p_appointment_id uuid,
  p_patient_id uuid,
  p_dentist_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_appointment_type text,
  p_notes text,
  p_status public.appointment_status,
  p_override_conflict boolean default false
)
returns public.appointments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_old public.appointments%rowtype;
  v_new public.appointments%rowtype;
  v_role public.clinic_role;
  v_can_override boolean;
  v_dentist public.dentists%rowtype;
  v_patient_archived timestamptz;
  v_type text := btrim(coalesce(p_appointment_type, ''));
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_time_or_dentist_changed boolean;
  v_reopening boolean;
  v_needs_conflict_check boolean;
  v_conflicts jsonb;
  v_has_conflict boolean := false;
  v_override boolean;
  v_override_by uuid;
  v_override_at timestamptz;
begin
  if v_actor is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  select * into v_old
  from public.appointments a
  where a.id = p_appointment_id
  for update;
  if v_old.id is null then
    raise exception 'Appointment not found or you do not have access.' using errcode = '42501';
  end if;

  select m.role, m.can_override_conflicts
    into v_role, v_can_override
  from public.clinic_members m
  where m.clinic_id = v_old.clinic_id
    and m.user_id = v_actor
    and m.status = 'active';
  if v_role is null then
    raise exception 'Appointment not found or you do not have access.' using errcode = '42501';
  end if;

  if v_role = 'dentist' then
    if p_dentist_id is distinct from v_old.dentist_id then
      raise exception 'Dentists cannot move appointments to another dentist''s calendar.' using errcode = '42501';
    end if;
    perform 1
    from public.dentists d
    where d.id = v_old.dentist_id
      and d.clinic_id = v_old.clinic_id
      and d.user_id = v_actor;
    if not found then
      raise exception 'You can only manage appointments on your own calendar.' using errcode = '42501';
    end if;
  end if;

  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'Appointment end time must be after the start time.' using errcode = '22023';
  end if;
  if char_length(v_type) < 1 or char_length(v_type) > 80 then
    raise exception 'Select an appointment type.' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 2000 then
    raise exception 'Notes must be 2000 characters or fewer.' using errcode = '22023';
  end if;

  select p.archived_at
    into v_patient_archived
  from public.patients p
  where p.id = p_patient_id
    and p.clinic_id = v_old.clinic_id;
  if not found then
    raise exception 'The selected patient does not belong to this clinic.' using errcode = '22023';
  end if;
  if p_patient_id is distinct from v_old.patient_id and v_patient_archived is not null then
    raise exception 'Archived patients cannot be booked into appointments.' using errcode = '22023';
  end if;

  select d.*
    into v_dentist
  from public.dentists d
  where d.id = p_dentist_id
    and d.clinic_id = v_old.clinic_id;
  if v_dentist.id is null then
    raise exception 'The selected dentist does not belong to this clinic.' using errcode = '22023';
  end if;

  v_time_or_dentist_changed :=
    p_dentist_id is distinct from v_old.dentist_id
    or p_starts_at is distinct from v_old.starts_at
    or p_ends_at is distinct from v_old.ends_at;
  v_reopening := v_old.status = 'cancelled' and p_status <> 'cancelled';

  if p_status <> 'cancelled' and (v_time_or_dentist_changed or v_reopening or v_old.status = 'cancelled') then
    if v_dentist.archived_at is not null then
      raise exception 'The selected dentist is inactive and cannot receive appointments.' using errcode = '22023';
    end if;
  end if;

  v_needs_conflict_check :=
    p_status <> 'cancelled'
    and (v_time_or_dentist_changed or v_old.status = 'cancelled');

  if v_needs_conflict_check then
    if p_dentist_id::text <= v_old.dentist_id::text then
      perform pg_advisory_xact_lock(
        hashtextextended('patman.appointments:' || v_old.clinic_id::text || ':' || p_dentist_id::text, 0)
      );
      if p_dentist_id <> v_old.dentist_id then
        perform pg_advisory_xact_lock(
          hashtextextended('patman.appointments:' || v_old.clinic_id::text || ':' || v_old.dentist_id::text, 0)
        );
      end if;
    else
      perform pg_advisory_xact_lock(
        hashtextextended('patman.appointments:' || v_old.clinic_id::text || ':' || v_old.dentist_id::text, 0)
      );
      perform pg_advisory_xact_lock(
        hashtextextended('patman.appointments:' || v_old.clinic_id::text || ':' || p_dentist_id::text, 0)
      );
    end if;

    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'appointment_id', a.id,
                 'starts_at', a.starts_at,
                 'ends_at', a.ends_at,
                 'patient_id', a.patient_id,
                 'status', a.status
               ) order by a.starts_at
             ),
             '[]'::jsonb
           )
      into v_conflicts
    from public.appointments a
    where a.clinic_id = v_old.clinic_id
      and a.dentist_id = p_dentist_id
      and a.id <> v_old.id
      and a.status <> 'cancelled'
      and a.starts_at < p_ends_at
      and a.ends_at > p_starts_at;

    v_has_conflict := jsonb_array_length(v_conflicts) > 0;

    if v_has_conflict and not p_override_conflict then
      raise exception 'The selected time slot conflicts with an existing appointment for this dentist. Review the conflict and confirm the override to continue.'
        using errcode = 'P0001', detail = v_conflicts::text, hint = 'CONFLICT_REQUIRES_OVERRIDE';
    end if;
    if v_has_conflict and p_override_conflict and not coalesce(v_can_override, false) then
      raise exception 'You do not have permission to override appointment conflicts.' using errcode = '42501';
    end if;

    if v_has_conflict and p_override_conflict then
      v_override := true;
      v_override_by := v_actor;
      v_override_at := now();
    else
      v_override := false;
      v_override_by := null;
      v_override_at := null;
    end if;
  else
    v_override := v_old.conflict_override;
    v_override_by := v_old.conflict_override_by;
    v_override_at := v_old.conflict_override_at;
    v_conflicts := '[]'::jsonb;
  end if;

  update public.appointments
     set patient_id = p_patient_id,
         dentist_id = p_dentist_id,
         starts_at = p_starts_at,
         ends_at = p_ends_at,
         appointment_type = v_type,
         notes = v_notes,
         status = p_status,
         conflict_override = v_override,
         conflict_override_by = v_override_by,
         conflict_override_at = v_override_at,
         updated_by = v_actor
   where id = v_old.id
  returning * into v_new;

  if v_needs_conflict_check and v_has_conflict and p_override_conflict then
    insert into public.audit_log (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      v_old.clinic_id,
      v_actor,
      'appointments.conflict_override',
      'appointments',
      v_new.id,
      jsonb_build_object(
        'conflicts', v_conflicts,
        'dentist_id', p_dentist_id,
        'patient_id', p_patient_id,
        'starts_at', p_starts_at,
        'ends_at', p_ends_at,
        'previous_starts_at', v_old.starts_at,
        'previous_ends_at', v_old.ends_at,
        'previous_dentist_id', v_old.dentist_id
      )
    );
  end if;

  return v_new;
end $$;

create or replace function public.set_appointment_status(
  p_appointment_id uuid,
  p_status public.appointment_status,
  p_override_conflict boolean default false
)
returns public.appointments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old public.appointments%rowtype;
begin
  select * into v_old
  from public.appointments a
  where a.id = p_appointment_id;
  if v_old.id is null then
    raise exception 'Appointment not found or you do not have access.' using errcode = '42501';
  end if;

  return public.update_appointment(
    v_old.id,
    v_old.patient_id,
    v_old.dentist_id,
    v_old.starts_at,
    v_old.ends_at,
    v_old.appointment_type,
    v_old.notes,
    p_status,
    p_override_conflict
  );
end $$;

-- ---------------------------------------------------------------------------
-- 5. Row Level Security — default deny, clinic scoped
-- ---------------------------------------------------------------------------
alter table public.appointments enable row level security;
alter table public.appointment_history enable row level security;

drop policy if exists appointments_select_member on public.appointments;
create policy appointments_select_member on public.appointments
  for select to authenticated
  using (public.is_clinic_member(clinic_id));

-- No insert/update/delete policies: all appointment writes go through the
-- audited RPCs above so conflict detection cannot be bypassed.

drop policy if exists appointment_history_select_member on public.appointment_history;
create policy appointment_history_select_member on public.appointment_history
  for select to authenticated
  using (public.is_clinic_member(clinic_id));

-- No write policies for appointment_history.

-- ---------------------------------------------------------------------------
-- 6. Privileges — minimum grants for authenticated, nothing for anon
-- ---------------------------------------------------------------------------
revoke all on table public.appointments, public.appointment_history from anon, authenticated;
revoke all on sequence public.appointment_history_id_seq from anon, authenticated;

grant select on public.appointments to authenticated;
grant select on public.appointment_history to authenticated;

revoke all on function public.prevent_appointment_history_mutation() from public, anon, authenticated;
revoke all on function public.record_appointment_history() from public, anon, authenticated;
revoke all on function public.get_appointment_conflicts(uuid, uuid, timestamptz, timestamptz, uuid) from public, anon, authenticated;
revoke all on function public.create_appointment(uuid, uuid, uuid, timestamptz, timestamptz, text, text, boolean) from public, anon, authenticated;
revoke all on function public.update_appointment(uuid, uuid, uuid, timestamptz, timestamptz, text, text, public.appointment_status, boolean) from public, anon, authenticated;
revoke all on function public.set_appointment_status(uuid, public.appointment_status, boolean) from public, anon, authenticated;

grant execute on function public.get_appointment_conflicts(uuid, uuid, timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.create_appointment(uuid, uuid, uuid, timestamptz, timestamptz, text, text, boolean) to authenticated;
grant execute on function public.update_appointment(uuid, uuid, uuid, timestamptz, timestamptz, text, text, public.appointment_status, boolean) to authenticated;
grant execute on function public.set_appointment_status(uuid, public.appointment_status, boolean) to authenticated;
