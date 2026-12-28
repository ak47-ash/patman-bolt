# Database migration instructions — Patman (Dental Clinic PMS)

The hosted Supabase project already contains Chunks 0–3. Every future schema
change MUST be delivered as a new, incremental SQL file in
`supabase/migrations/` — never edit or re-run an already-applied migration.

---

## 1. How to apply a migration to the existing Supabase project

The connected project cannot be reached directly from this environment, so
migrations are shipped as files and applied manually:

1. Open the Supabase Dashboard for the EXISTING project
   (the one already used by the AppJet build — do not create a new project).
2. Go to **SQL Editor** → **New query**.
3. Open the new migration file from `supabase/migrations/` and paste its
   full contents into the editor.
4. Run it. If it errors, fix nothing blindly — read the error; the migration
   files are written to be safely re-runnable (idempotent).
5. Record the file name as applied (see the checklist in §5).

Alternative: if the Supabase CLI is linked to the project
(`supabase link --project-ref <ref>`), `supabase db push` applies any files in
`supabase/migrations/` that are not yet recorded in `supabase_migrations.schema_migrations`.
Do NOT run `supabase db reset` — it would wipe the existing data.

---

## 2. Migrations already applied (Chunks 0–3)

Apply these ONLY if the target database does not already have them (the
existing AppJet project does). They are listed oldest → newest; apply in order.

| File | Creates |
|---|---|
| `20261227000001_chunk1_foundation.sql` | `clinic_role` / `member_status` enums; tables `clinics`, `profiles`, `clinic_members`, `clinic_invitations`, `dentists`, `audit_log`; helper functions (`get_my_clinic_role`, `is_clinic_member`, `is_clinic_admin`, `shares_clinic_with`); audit trigger `audit_row_change`; onboarding/team RPCs (`create_clinic`, `create_clinic_invitation`, `revoke_clinic_invitation`, `accept_clinic_invitation`, `update_clinic_member`); `updated_at` + clinic-reassignment triggers; RLS + grants |
| `20261227000002_chunk2_patients.sql` | `patient_sex` / `contact_preference` enums; `normalize_indian_phone()`, `patient_age()`; tables `clinic_patient_counters`, `patients` (mandatory `date_of_birth`, no age column, per-clinic `PT-#####` code); `find_patient_phone_matches()`, `archive_patient()` RPCs; RLS + grants |
| `20261227000003_chunk3_appointments.sql` | `appointment_status` enum; composite unique keys `patients(clinic_id,id)`, `dentists(clinic_id,id)`; tables `appointments`, `appointment_history` (append-only); `get_appointment_conflicts()`, `create_appointment()`, `update_appointment()`, `set_appointment_status()` RPCs with per-dentist advisory locking and audited conflict override; RLS (appointments are read-only to clients; all writes via RPC) |
| `20261227000004_prevent_patient_appointment_overlap.sql` | Hard (non-overridable) same-patient overlap rule; `lock_appointment_conflict_scopes()`; `get_patient_appointment_conflicts()`; replaces `create_appointment` / `update_appointment` with versions that also check patient overlap |

### Existing schema snapshot (for reference when extending)

- **clinics** — tenant root; `currency` defaults to `INR`, `timezone` to
  `Asia/Kolkata`; `settings jsonb`.
- **profiles** — 1:1 with `auth.users`; `default_clinic_id`.
- **clinic_members** — `(clinic_id, user_id)` unique; `role`, `status`,
  `can_view_clinical`, `can_override_conflicts`. Receptionists must have
  `can_view_clinical = false` (check constraint).
- **clinic_invitations** — token stored hashed; pending invitations unique
  per `(clinic_id, email)`.
- **dentists** — practice resource, optionally linked to a user via
  `(clinic_id, user_id)`; soft-archived via `archived_at`.
- **audit_log** — append-only; written by the `audit_row_change()` trigger on
  clinics, clinic_members, clinic_invitations, dentists, patients, appointments.
- **clinic_patient_counters** — per-clinic patient numbering; no client access.
- **patients** — `date_of_birth` NOT NULL, `phone` stored as `+91XXXXXXXXXX`,
  `patient_code` `PT-00001` per clinic, soft archive only, no delete policy.
- **appointments** — clinic-scoped FKs to patients/dentists; `status`
  (`scheduled | completed | cancelled | no_show`); `conflict_override*` fields
  must be all-set or all-null; NO insert/update/delete policies — writes only
  through RPCs.
- **appointment_history** — append-only timeline, cascade-deleted with the
  appointment.

---

## 3. Rules for every NEW migration file

1. **File name:** `YYYYMMDDHHMMSS_<chunk>_<topic>.sql` in
   `supabase/migrations/`, timestamped AFTER the last existing file
   (currently `20261227000004_...`). Never rename or edit applied files.
2. **Idempotent and additive.** Use the patterns already in this folder:
   - enums: `do $$ begin create type ... ; exception when duplicate_object then null; end $$;`
   - tables: `create table if not exists ...`
   - indexes: `create index if not exists ...`
   - policies: `drop policy if exists ... ; create policy ...`
   - functions: `create or replace function ...` with a pinned
     `set search_path = public, pg_temp` (or `pg_catalog, public`).
3. **Never destructive.** No `DROP TABLE/COLUMN`, no column type changes, no
   renames, no `DELETE` of existing data, no `BEGIN/COMMIT` wrappers
   (`do $$ ... end $$` blocks are fine).
4. **Every new table MUST have:**
   - `clinic_id uuid not null references public.clinics (id) on delete cascade`
     (unless it is a pure child table inheriting tenancy via its parent);
   - `enable row level security;`
   - separate SELECT / INSERT / UPDATE / DELETE policies scoped with
     `public.is_clinic_member(clinic_id)` (or `is_clinic_admin` for
     admin-only data). Default deny: if a verb has no policy, clients cannot
     do it. Sensitive modules (medical records, treatment notes, audit data)
     must additionally check `can_view_clinical`-style membership flags or be
     exposed only through SECURITY DEFINER RPCs;
   - explicit `grant` statements: `revoke all ... from anon, authenticated;`
     then grant only the needed columns/verbs to `authenticated`, and grant
     `service_role` what edge functions use;
   - `clinic_id` immutability (reuse `public.prevent_clinic_reassignment()`
     trigger) and an `updated_at` trigger (`public.set_updated_at()`);
   - an audit trigger (`public.audit_row_change()`) when the table holds
     clinical or financial data.
5. **Clinical/financial writes prefer RPCs.** Follow the Chunk 3 pattern:
   keep the table read-only to clients and expose
   `security definer` functions that validate, lock, write, and audit.
   Revoke execute from `public, anon`, grant to `authenticated` only.
6. **Receptionists must not see clinical data.** Any column or table that
   carries diagnosis/treatment detail must be filtered by membership flags,
   not just role.
7. **Money is INR by default.** Store amounts as `numeric(12,2)`; never store
   floats. Derive currency display from `clinics.currency`.
8. **Storage.** Medical record files go in Supabase Storage buckets with
   clinic-scoped path prefixes (`<clinic_id>/<patient_id>/...`) and bucket
   policies mirroring the table RLS. Never store file bytes in the database.

---

## 4. Template — new table (copy per migration)

```sql
-- ============================================================================
-- Patman — CHUNK n: <topic>
-- ============================================================================

-- 1. Table
create table if not exists public.<table_name> (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  -- ...domain columns...
  created_by uuid references public.profiles (user_id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists <table_name>_clinic_idx
  on public.<table_name> (clinic_id, created_at desc);

-- 2. Triggers
drop trigger if exists <table_name>_set_updated_at on public.<table_name>;
create trigger <table_name>_set_updated_at
  before update on public.<table_name>
  for each row execute function public.set_updated_at();

drop trigger if exists <table_name>_prevent_clinic_reassignment on public.<table_name>;
create trigger <table_name>_prevent_clinic_reassignment
  before update on public.<table_name>
  for each row execute function public.prevent_clinic_reassignment();

drop trigger if exists <table_name>_audit on public.<table_name>;
create trigger <table_name>_audit
  after insert or update or delete on public.<table_name>
  for each row execute function public.audit_row_change();

-- 3. RLS — default deny, clinic scoped
alter table public.<table_name> enable row level security;

drop policy if exists <table_name>_select_member on public.<table_name>;
create policy <table_name>_select_member on public.<table_name>
  for select to authenticated
  using (public.is_clinic_member(clinic_id));

-- add insert/update policies only for the verbs clients should perform;
-- omit the policy (or route through an RPC) for restricted verbs.

-- 4. Privileges
revoke all on table public.<table_name> from anon, authenticated;
grant select on public.<table_name> to authenticated;
-- grant insert/update (column list) only where a policy above allows it;
grant select on public.<table_name> to service_role;
```

---

## 5. Post-migration checklist

- [ ] File added under `supabase/migrations/` with a later timestamp than the last applied file.
- [ ] Ran once in the SQL Editor of the existing project; re-running succeeds without errors.
- [ ] New tables have RLS enabled + per-verb policies + explicit grants.
- [ ] `service_role` grants added for any table an edge function touches.
- [ ] No edits to previously applied migration files.
- [ ] Frontend types (`src/lib/types.ts` or module lib files) updated to match.
- [ ] Verified as a clinic member of two clinics that data stays clinic-isolated, and that a receptionist account cannot read clinical tables.
