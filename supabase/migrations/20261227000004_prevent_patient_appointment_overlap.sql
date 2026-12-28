-- ============================================================================
-- Patman — prevent the same patient from having overlapping appointments
--
-- A patient cannot be booked into two non-cancelled appointments that overlap
-- in time, even when the appointments are assigned to different dentists.
-- This is a hard rule (not conflict-overridable) and is enforced inside the
-- concurrency-safe create/update RPCs.
--
-- Only cancelled appointments are excluded. Touching boundaries do not
-- conflict: Existing start < New end AND Existing end > New start.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Active patient-overlap lookup index
-- ---------------------------------------------------------------------------
create index if not exists appointments_patient_time_active_idx
  on public.appointments (clinic_id, patient_id, starts_at, ends_at)
  where status <> 'cancelled';

-- ---------------------------------------------------------------------------
-- 2. Internal deterministic advisory-lock helper (patient + dentist scopes)
-- ---------------------------------------------------------------------------
create or replace function public.lock_appointment_conflict_scopes(
  p_clinic_id uuid,
  p_patient_ids uuid[],
  p_dentist_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_key text;
begin
  for v_key in
    select k
    from (
      select 'patman.appointments:' || p_clinic_id::text || ':patient:' || pid::text as k
      from unnest(p_patient_ids) as pid
      where pid is not null
      union
      select 'patman.appointments:' || p_clinic_id::text || ':dentist:' || did::text as k
      from unnest(p_dentist_ids) as did
      where did is not null
    ) keys
    order by k
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  end loop;
end $$;

revoke all on function public.lock_appointment_conflict_scopes(uuid, uuid[], uuid[])
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Patient conflict preview RPC (read-only)
-- ---------------------------------------------------------------------------
create or replace function public.get_patient_appointment_conflicts(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_exclude_appointment_id uuid default null
)
returns table (
  appointment_id uuid,
  patient_id uuid,
  patient_name text,
  patient_code text,
  dentist_id uuid,
  dentist_name text,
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

  if p_patient_id is null then
    raise exception 'Select a patient.' using errcode = '22023';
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
    a.dentist_id,
    d.full_name as dentist_name,
    a.starts_at,
    a.ends_at,
    a.appointment_type,
    a.status,
    a.conflict_override
  from public.appointments a
  join public.patients p
    on p.id = a.patient_id
   and p.clinic_id = a.clinic_id
  join public.dentists d
    on d.id = a.dentist_id
   and d.clinic_id = a.clinic_id
  where a.clinic_id = p_clinic_id
    and a.patient_id = p_patient_id
    and a.status <> 'cancelled'
    and a.starts_at < p_ends_at
    and a.ends_at > p_starts_at
    and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
  order by a.starts_at, a.ends_at;
end $$;

revoke all on function public.get_patient_appointment_conflicts(uuid, uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.get_patient_appointment_conflicts(uuid, uuid, timestamptz, timestamptz, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Create appointment — hard-block same-patient overlap, then existing
--    per-dentist conflict warning/override handling.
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
  v_patient_conflicts jsonb;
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

  -- Serialize all booking attempts that could conflict by patient or dentist.
  -- Keys are locked in deterministic order so concurrent bookings cannot
  -- bypass either check and cannot deadlock against each other.
  perform public.lock_appointment_conflict_scopes(
    p_clinic_id,
    array[p_patient_id],
    array[p_dentist_id]
  );

  -- Hard rule: a patient cannot have two overlapping non-cancelled
  -- appointments, regardless of which dentist each appointment is with.
  -- This check runs before any override logic and cannot be overridden.
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'appointment_id', a.id,
               'starts_at', a.starts_at,
               'ends_at', a.ends_at,
               'dentist_id', a.dentist_id,
               'appointment_type', a.appointment_type,
               'status', a.status
             ) order by a.starts_at
           ),
           '[]'::jsonb
         )
    into v_patient_conflicts
  from public.appointments a
  where a.clinic_id = p_clinic_id
    and a.patient_id = p_patient_id
    and a.status <> 'cancelled'
    and a.starts_at < p_ends_at
    and a.ends_at > p_starts_at;

  if jsonb_array_length(v_patient_conflicts) > 0 then
    raise exception 'This patient already has an overlapping appointment at the selected time. Choose a different time or cancel or reschedule the existing appointment first.'
      using errcode = 'P0001',
            detail = v_patient_conflicts::text,
            hint = 'PATIENT_CONFLICT';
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

-- ---------------------------------------------------------------------------
-- 5. Update appointment — same patient hard rule on time/patient/status
--    changes, then existing dentist override handling.
-- ---------------------------------------------------------------------------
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
  v_patient_changed boolean;
  v_reopening boolean;
  v_needs_conflict_check boolean;
  v_patient_conflicts jsonb;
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
  v_patient_changed := p_patient_id is distinct from v_old.patient_id;
  v_reopening := v_old.status = 'cancelled' and p_status <> 'cancelled';

  if p_status <> 'cancelled' and (v_time_or_dentist_changed or v_reopening or v_old.status = 'cancelled') then
    if v_dentist.archived_at is not null then
      raise exception 'The selected dentist is inactive and cannot receive appointments.' using errcode = '22023';
    end if;
  end if;

  v_needs_conflict_check :=
    p_status <> 'cancelled'
    and (v_time_or_dentist_changed or v_patient_changed or v_old.status = 'cancelled');

  if v_needs_conflict_check then
    perform public.lock_appointment_conflict_scopes(
      v_old.clinic_id,
      array[v_old.patient_id, p_patient_id],
      array[v_old.dentist_id, p_dentist_id]
    );

    -- Hard rule: the patient cannot have another overlapping non-cancelled
    -- appointment, regardless of dentist or override permission.
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'appointment_id', a.id,
                 'starts_at', a.starts_at,
                 'ends_at', a.ends_at,
                 'dentist_id', a.dentist_id,
                 'appointment_type', a.appointment_type,
                 'status', a.status
               ) order by a.starts_at
             ),
             '[]'::jsonb
           )
      into v_patient_conflicts
    from public.appointments a
    where a.clinic_id = v_old.clinic_id
      and a.patient_id = p_patient_id
      and a.id <> v_old.id
      and a.status <> 'cancelled'
      and a.starts_at < p_ends_at
      and a.ends_at > p_starts_at;

    if jsonb_array_length(v_patient_conflicts) > 0 then
      raise exception 'This patient already has an overlapping appointment at the selected time. Choose a different time or cancel or reschedule the existing appointment first.'
        using errcode = 'P0001',
              detail = v_patient_conflicts::text,
              hint = 'PATIENT_CONFLICT';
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
