# Patman — Dental Clinic Management (Chunk 1: Foundation)

Multi-clinic (multi-tenant) dental practice management for India. This repository currently contains **Chunk 1 only**: authentication, clinic onboarding, team/membership management, dentist records and clinic settings. Patients, scheduling, medical records, treatment plans, billing and treatment notes are navigation placeholders only.

Stack (as mandated in Architecture & Implementation Plan v2):

| Layer | Choice |
| --- | --- |
| Frontend | React 19 + TypeScript + Vite (SPA, `react-router-dom`) |
| Auth | Supabase Auth (email/password, password reset) |
| Database | Supabase PostgreSQL — RLS on every clinic table, RPCs for all privileged mutations |
| Storage | Supabase Storage (private buckets — wired in later chunks) |
| Source | GitHub, development branch `appjet` |
| Hosting | Cloudflare Pages (QA `qa` branch, Production `main` — set up before release, not part of Chunk 1) |

## Environment variables

Only the public Supabase project URL and anon/publishable key are exposed to the frontend:

```bash
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon or publishable key>
```

Never put `SUPABASE_SERVICE_ROLE_KEY` (or any `service_role` key) in frontend env vars or source. If either public variable is missing the app shows a configuration screen instead of crashing. See `.env.example`.

## Database

Single versioned migration: `supabase/migrations/20261227000001_chunk1_foundation.sql`

Tables (all with RLS enabled, default deny):

- `clinics` — tenant root, timezone defaults to `Asia/Kolkata`, currency to `INR`.
- `profiles` — 1:1 with `auth.users` (auto-created by `handle_new_user` trigger).
- `clinic_members` — `(clinic_id, user_id)` unique; `role` in `clinic_admin | dentist | receptionist`, `status`, `can_view_clinical`, `can_override_conflicts`. Client role has **SELECT only**; all writes go through `update_clinic_member` RPC.
- `clinic_invitations` — token issued once by `create_clinic_invitation`, stored only as SHA-256 hash, 7-day expiry, single use, email-matched, revocable. `token_hash` is not selectable by clients.
- `dentists` — practice resource separate from login accounts; `user_id` optional, composite FK `(clinic_id, user_id)` → `clinic_members` prevents linking a dentist to a member of another clinic; registration number unique per clinic.
- `audit_log` — append-only (triggers block UPDATE/DELETE/TRUNCATE even for the table owner). Captures clinic, membership, invitation and dentist changes; token material is stripped from metadata.

Client-callable RPCs (SECURITY DEFINER, pinned `search_path`, execute granted only to `authenticated`):

- `create_clinic(...)` — first user becomes `clinic_admin`; slug generated server-side.
- `create_clinic_invitation(p_clinic_id, p_email, p_role)` — admins only; returns the raw token once.
- `revoke_clinic_invitation(p_invitation_id)` — admins only.
- `accept_clinic_invitation(p_token)` — must be signed in as the invited email.
- `update_clinic_member(p_member_id, p_role, p_status, p_can_view_clinical, p_can_override_conflicts)` — admins only; cannot change own role/status; cannot give receptionists clinical-record access.

Roles: `clinic_admin` manages clinic settings, team and dentists; `dentist` has clinical access (enabled in later chunks); `receptionist` has no clinical-record access (`can_view_clinical` is always false for receptionists).

## Applying the migration to the development Supabase project

1. Open the Supabase project connected in AppJet (development project only — never staging/production).
2. Apply `supabase/migrations/20261227000001_chunk1_foundation.sql` (SQL Editor, or `supabase db push` with the project linked).
3. Authentication → URL Configuration: set Site URL and redirect URLs to the app origin (e.g. `http://localhost:5173`, plus the Cloudflare preview URL when configured). Password reset uses `/reset-password`.
4. Authentication → Providers: Email enabled. If email confirmation is on, the confirmation redirect returns users to the app, which routes them to onboarding/dashboard.

## Scripts

```bash
npm install
npm run dev        # local Vite dev server
npm run build      # typecheck + production build to dist/
npm run typecheck  # tsc only
npm run test:rls   # local throwaway PostgreSQL cluster: applies migrations and runs the two-clinic security suite
```

`npm run test:rls` needs PostgreSQL server binaries on the machine (`initdb`, `pg_ctl`, `psql`); set `PG_BIN` if they are not auto-detected. It creates a temporary cluster (no network listeners), applies every file in `supabase/migrations/`, stubs `auth.users`/`auth.uid()`/`auth.email()`/`auth.jwt()`, then verifies clinic isolation, RPC authorization, invitation rules, audit append-only behaviour and SECURITY DEFINER hardening.

## Application routes

| Route | Purpose |
| --- | --- |
| `/login`, `/signup`, `/forgot-password`, `/reset-password` | Supabase Auth flows (redirect signed-in users to the app) |
| `/onboarding` | Create the first clinic; caller becomes `clinic_admin` |
| `/accept-invite?token=...` | Accept a clinic invitation |
| `/dashboard` | Welcome + clinic summary from the database |
| `/patients`, `/calendar`, `/medical-records`, `/treatment-plans`, `/billing`, `/treatment-notes` | Placeholders (Chunk 2+) |
| `/settings` | Clinic details, Team (members + invitations), Dentists |

All app routes are protected by `RequireAuth`; expired sessions are detected on API errors and via Supabase auth events and redirect to login with an explanation.

## Implementation notes / limitations

- Invitation emails are not sent by this chunk — the admin copies the one-time link and shares it manually. (A server-side mailer can be added later without changing the schema.)
- `npm run test:rls` verifies the SQL layer against a local PostgreSQL with a stubbed Supabase `auth` schema, not against the hosted development project. Live verification against the dev project and the auth/UI flows must be run after the migration is applied there.
- `update_clinic_member`'s "last active administrator" guard is defence in depth: the RPC already blocks admins from changing their own membership, so with only one active admin the guard cannot be reached through the RPC.

## Branch workflow

- `appjet` — development (this branch; AppJet preview).
- `qa` — QA with a separate staging Supabase project and Cloudflare preview deployment.
- `main` — production with the production Supabase project and Cloudflare Pages production deployment.

Do not deploy untested changes to production. Chunk 1 is not deployed.
