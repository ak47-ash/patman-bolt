#!/usr/bin/env node
/**
 * Local RLS / security verification for the Chunk 1 database foundation.
 *
 * Runs on PGlite (PostgreSQL compiled to WebAssembly), so the real migration
 * in supabase/migrations is applied and exercised in-process without a
 * PostgreSQL server, network access or the connected Supabase project. A
 * minimal Supabase-compatible `auth` stub (auth.users + auth.uid/email/jwt)
 * mirrors what the hosted project provides. Test fixtures only — never run
 * this against real clinic data.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');

const db = new PGlite();

const formatError = (err) => [err?.message, err?.detail, err?.hint].filter(Boolean).join(' | ');
const cell = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Execute raw SQL as the current role and return { status, out, err }. */
async function psqlRaw(text, { allowFail = false } = {}) {
  try {
    const results = await db.exec(text);
    const lines = [];
    for (const result of results ?? []) {
      for (const row of result?.rows ?? []) {
        lines.push(Object.values(row).map(cell).join('|'));
      }
    }
    return { status: 0, out: lines.join('\n'), err: '' };
  } catch (err) {
    const message = formatError(err);
    // A failed statement inside an explicit BEGIN leaves the session aborted;
    // always clear it (even when throwing) so subsequent checks can run.
    try {
      await db.exec('rollback;');
    } catch {
      /* no open transaction */
    }
    if (!allowFail) throw new Error(`SQL failed:\n${text}\n--- error ---\n${message}`);
    return { status: 1, out: '', err: message };
  }
}

const firstLine = (out) => out.split('\n')[0]?.trim() ?? '';
const countOf = (out) => Number(firstLine(out) || 0);

async function sql(text) {
  return (await psqlRaw(text)).out;
}

async function one(text) {
  return (await sql(text)).split('\n')[0]?.trim() ?? '';
}

async function num(text) {
  const v = await one(text);
  if (v === '') return 0;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`Expected a number, got "${v}" for: ${text}`);
  return n;
}

function claimsFor(user) {
  return JSON.stringify({ sub: user.id, email: user.email, role: 'authenticated', aud: 'authenticated' });
}

/** Run SQL as the given authenticated user (RLS + column grants enforced). */
async function asUser(user, body, { commit = false, allowFail = false } = {}) {
  const claims = claimsFor(user).replace(/'/g, "''");
  const full = [
    'begin;',
    'set local role authenticated;',
    `set local request.jwt.claims = '${claims}';`,
    body.trim().replace(/;$/, '') + ';',
    commit ? 'commit;' : 'rollback;',
  ].join('\n');
  return psqlRaw(full, { allowFail });
}

async function asAnon(body, { allowFail = false } = {}) {
  const full = ['begin;', 'set local role anon;', "set local request.jwt.claims = '{}';", body.trim().replace(/;$/, '') + ';', 'rollback;'].join('\n');
  return psqlRaw(full, { allowFail });
}

async function expectScalar(user, body, expected, label) {
  const out = (await asUser(user, body)).out;
  if (out !== String(expected)) {
    throw new Error(`${label}: expected "${expected}", got "${out}"`);
  }
  pass(label);
}

async function expectError(fn, pattern, label) {
  const res = await fn();
  if (res.status === 0) {
    throw new Error(`${label}: expected an error but the statement succeeded (output: ${res.out})`);
  }
  const combined = `${res.err}\n${res.out}`;
  if (pattern && !new RegExp(pattern, 'i').test(combined)) {
    throw new Error(`${label}: error did not match /${pattern}/\nObserved:\n${combined}`);
  }
  pass(`${label} [${pattern}]`);
}

const failures = [];
let passed = 0;
const pass = (label) => {
  passed += 1;
  console.log(`  ✓ ${label}`);
};
const check = async (label, fn) => {
  try {
    await fn();
  } catch (err) {
    failures.push(`${label}: ${err.message}`);
    console.log(`  ✗ ${label}\n      ${String(err.message).split('\n').join('\n      ')}`);
  }
};

console.log('▶ Starting embedded PostgreSQL (PGlite)');
try {
  console.log('▶ Installing Supabase auth stub (auth.users, auth.uid/email/jwt)');
  await psqlRaw(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    grant usage on schema auth to anon, authenticated;

    create table auth.users (
      id uuid primary key default gen_random_uuid(),
      email text,
      raw_user_meta_data jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now()
    );

    create or replace function auth.jwt() returns jsonb
    language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    create or replace function auth.uid() returns uuid
    language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
    create or replace function auth.email() returns text
    language sql stable as $$ select nullif(auth.jwt() ->> 'email', '') $$;
    grant execute on function auth.jwt(), auth.uid(), auth.email() to public;
  `);

  console.log('▶ Applying versioned migrations');
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  if (files.length === 0) throw new Error('No migrations found in supabase/migrations');
  for (const f of files) {
    await psqlRaw(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));
    console.log(`  · applied ${f}`);
  }

  // ------------------------------------------------------------------ Fixtures
  console.log('▶ Seeding test users and clinics');
  const users = {
    adminA: { id: '11111111-1111-4111-8111-111111111111', email: 'admin-a@clinica.test', name: 'Admin A' },
    adminB: { id: '22222222-2222-4222-8222-222222222222', email: 'admin-b@clinicb.test', name: 'Admin B' },
    dentistA: { id: '33333333-3333-4333-8333-333333333333', email: 'dentist-a@clinica.test', name: 'Dentist A' },
    recepA: { id: '44444444-4444-4444-8444-444444444444', email: 'recep-a@clinica.test', name: 'Recep A' },
    admin2A: { id: '66666666-6666-4666-8666-666666666666', email: 'admin2-a@clinica.test', name: 'Admin A2' },
    intruder: { id: '55555555-5555-4555-8555-555555555555', email: 'intruder@evil.test', name: 'Intruder X' },
    stranger: { id: '77777777-7777-4777-8777-777777777777', email: 'stranger@other.test', name: 'Stranger' },
    late: { id: '88888888-8888-4888-8888-888888888888', email: 'late@clinica.test', name: 'Late' },
  };

  for (const u of Object.values(users)) {
    await psqlRaw(`insert into auth.users (id, email, raw_user_meta_data) values ('${u.id}', '${u.email}', '${JSON.stringify({ full_name: u.name }).replace(/'/g, "''")}');`);
  }
  // handle_new_user trigger should have created one profile per user (checked as
  // the table owner, bypassing RLS); an unaffiliated authenticated user must
  // then only see their own profile row.
  const seededProfiles = await num(
    `select count(*) from public.profiles where user_id in ('${users.adminA.id}','${users.adminB.id}','${users.dentistA.id}','${users.recepA.id}')`,
  );
  if (seededProfiles !== 4) throw new Error(`handle_new_user trigger created ${seededProfiles} of 4 profiles`);
  pass('new auth user trigger creates one profile per user');
  await expectScalar(
    { ...users.adminA },
    `select count(*) from public.profiles where user_id in ('${users.adminA.id}','${users.adminB.id}','${users.dentistA.id}','${users.recepA.id}')`,
    1,
    'authenticated user without a clinic sees only their own profile',
  );

  const clinicA = firstLine((await asUser(users.adminA, "select id from public.create_clinic('Smile Clinic A', '9999999999', 'admin-a@clinica.test')", { commit: true })).out);
  const clinicB = firstLine((await asUser(users.adminB, "select id from public.create_clinic('Smile Clinic B', '9888888888', 'admin-b@clinicb.test')", { commit: true })).out);
  if (!clinicA || !clinicB || clinicA === clinicB) throw new Error(`Clinic setup failed: A=${clinicA} B=${clinicB}`);

  // Defaults + audit entry on clinic creation
  const clinicDefaults = await one(`select timezone || '|' || currency || '|' || country from public.clinics where id = '${clinicA}'`);
  if (clinicDefaults !== 'Asia/Kolkata|INR|India') throw new Error(`Clinic defaults wrong: ${clinicDefaults}`);
  pass('clinic defaults: Asia/Kolkata / INR / India');

  // Invite + accept helper
  async function invite(admin, clinicId, email, role, opts = {}) {
    const out = (await asUser(admin, `select invitation_id, token from public.create_clinic_invitation('${clinicId}', '${email}', '${role}')`, { commit: true, ...opts })).out;
    const [invitationId, token] = out.split('|');
    if (!invitationId || !token) throw new Error(`Invitation failed: ${out}`);
    return { invitationId, token };
  }
  async function accept(user, token, opts = {}) {
    return await asUser(user, `select public.accept_clinic_invitation('${token}')`, { commit: true, ...opts });
  }

  const invRecep = await invite(users.adminA, clinicA, users.recepA.email, 'receptionist');
  await accept(users.recepA, invRecep.token);
  const invDent = await invite(users.adminA, clinicA, users.dentistA.email, 'dentist');
  await accept(users.dentistA, invDent.token);

  // Second admin of clinic A
  const invAdmin2 = await invite(users.adminA, clinicA, users.admin2A.email, 'clinic_admin');
  await accept(users.admin2A, invAdmin2.token);

  const memberId = async (clinicId, userId) => await one(`select id from public.clinic_members where clinic_id='${clinicId}' and user_id='${userId}'`);
  const memberAAdmin = await memberId(clinicA, users.adminA.id);
  const memberAAdmin2 = await memberId(clinicA, users.admin2A.id);
  const memberADent = await memberId(clinicA, users.dentistA.id);
  const memberARecep = await memberId(clinicA, users.recepA.id);
  const memberBAdmin = await memberId(clinicB, users.adminB.id);

  const roleOf = async (clinicId, userId) => await one(`select role || '|' || status || '|' || can_view_clinical || '|' || can_override_conflicts from public.clinic_members where clinic_id='${clinicId}' and user_id='${userId}'`);
  if (await roleOf(clinicA, users.recepA.id) !== 'receptionist|active|false|true') throw new Error('Receptionist flags wrong');
  if (await roleOf(clinicA, users.dentistA.id) !== 'dentist|active|true|true') throw new Error('Dentist flags wrong');
  if (await roleOf(clinicA, users.adminA.id) !== 'clinic_admin|active|true|true') throw new Error('Admin flags wrong');
  pass('memberships created by onboarding + invitation with correct role defaults');

  // ------------------------------------------------------------ Isolation (read)
  console.log('▶ Clinic isolation — reads');
  await check('A admin sees only clinic A', async () =>
    await expectScalar(users.adminA, 'select string_agg(id::text, \',\') from public.clinics', clinicA, 'A admin sees only clinic A'));
  await check('B admin sees only clinic B', async () =>
    await expectScalar(users.adminB, 'select string_agg(id::text, \',\') from public.clinics', clinicB, 'B admin sees only clinic B'));
  await check('A admin cannot read clinic B by UUID', async () =>
    await expectScalar(users.adminA, `select count(*) from public.clinics where id = '${clinicB}'`, 0, 'A admin cannot read clinic B by UUID'));
  await check('A admin cannot read clinic B members', async () =>
    await expectScalar(users.adminA, `select count(*) from public.clinic_members where clinic_id = '${clinicB}'`, 0, 'A admin cannot read clinic B members'));
  await check('A admin cannot read clinic B audit rows', async () =>
    await expectScalar(users.adminA, `select count(*) from public.audit_log where clinic_id = '${clinicB}'`, 0, 'A admin cannot read clinic B audit rows'));
  await check('A admin cannot read clinic B invitations', async () =>
    await expectScalar(users.adminA, `select count(*) from public.clinic_invitations where clinic_id = '${clinicB}'`, 0, 'A admin cannot read clinic B invitations'));
  await check('A admin cannot read clinic B profiles', async () =>
    await expectScalar(users.adminA, `select count(*) from public.profiles where user_id = '${users.adminB.id}'`, 0, 'A admin cannot read clinic B profiles'));
  await check('A admin can read profiles of clinic A teammates', async () =>
    await expectScalar(users.adminA, `select count(*) from public.profiles where user_id = '${users.dentistA.id}'`, 1, 'A admin can read profiles of clinic A teammates'));
  await check('A member cannot read intruder profile (not shared clinic)', async () =>
    await expectScalar(users.recepA, `select count(*) from public.profiles where user_id = '${users.intruder.id}'`, 0, 'A member cannot read intruder profile'));
  await check('A receptionist cannot read clinic B clinic row', async () =>
    await expectScalar(users.recepA, `select count(*) from public.clinics where id = '${clinicB}'`, 0, 'A receptionist cannot read clinic B clinic row'));

  // ------------------------------------------------------------ Isolation (write)
  console.log('▶ Clinic isolation — writes and privilege escalation');
  await check('A admin cannot move own clinic_id (column not granted)', async () =>
    await expectError(async () => await psqlRaw(`begin; set local role authenticated; set local request.jwt.claims = '${claimsFor(users.adminA).replace(/'/g, "''")}'; update public.clinics set id = '${clinicB}' where id = '${clinicA}'; rollback;`, { allowFail: true }), 'permission denied', 'A admin cannot change clinics.id'));
  await check('A admin cannot update ungranted column on clinic', async () =>
    await expectError(async () => await asUser(users.adminA, `update public.clinics set slug = 'hacked' where id = '${clinicA}'`, { allowFail: true }), 'permission denied', 'ungranted clinic column update rejected'));

  const updateCount = async (user, statement) => firstLine((await asUser(user, `with u as (${statement} returning 1) select count(*) from u`, { commit: true })).out);
  await check('A admin cannot update clinic B (RLS)', async () => {
    const n = await updateCount(users.adminA, `update public.clinics set name = 'Hacked B' where id = '${clinicB}'`);
    if (n !== '0') throw new Error(`expected 0 rows updated, got ${n}`);
    if (await one(`select name from public.clinics where id='${clinicB}'`) !== 'Smile Clinic B') throw new Error('clinic B was modified');
    pass('A admin cannot update clinic B (0 rows, data unchanged)');
  });
  await check('A admin can update own clinic', async () => {
    const n = await updateCount(users.adminA, `update public.clinics set name = 'Smile Clinic A', state = 'Karnataka', pincode = '560001' where id = '${clinicA}'`);
    if (n !== '1') throw new Error(`expected 1 row updated, got ${n}`);
    pass('A admin can update own clinic');
  });
  await check('A receptionist cannot update clinic A', async () => {
    const n = await updateCount(users.recepA, `update public.clinics set name = 'Recep Hack' where id = '${clinicA}'`);
    if (n !== '0') throw new Error(`expected 0 rows updated, got ${n}`);
    pass('A receptionist cannot update clinic A');
  });
  await check('A dentist cannot update clinic B', async () => {
    const n = await updateCount(users.dentistA, `update public.clinics set name = 'Hacked B' where id = '${clinicB}'`);
    if (n !== '0') throw new Error(`expected 0 rows updated, got ${n}`);
    pass('A dentist cannot update clinic B');
  });

  await check('user cannot insert into clinic_members directly', async () =>
    await expectError(async () => await asUser(users.adminA, `insert into public.clinic_members (clinic_id, user_id, role) values ('${clinicA}', '${users.intruder.id}', 'clinic_admin')`, { allowFail: true }), 'permission denied', 'direct clinic_members insert denied'));
  await check('user cannot update clinic_members directly (self-escalation)', async () =>
    await expectError(async () => await asUser(users.recepA, `update public.clinic_members set role = 'clinic_admin' where user_id = '${users.recepA.id}'`, { allowFail: true }), 'permission denied', 'direct clinic_members update denied'));
  await check('user cannot delete clinic_members directly', async () =>
    await expectError(async () => await asUser(users.adminA, `delete from public.clinic_members where id = '${memberADent}'`, { allowFail: true }), 'permission denied', 'direct clinic_members delete denied'));
  await check('user cannot insert clinics directly', async () =>
    await expectError(async () => await asUser(users.adminA, `insert into public.clinics (name, slug) values ('Rogue', 'rogue-clinic')`, { allowFail: true }), 'permission denied', 'direct clinics insert denied'));
  await check('user cannot insert clinic_invitations directly', async () =>
    await expectError(async () => await asUser(users.adminA, `insert into public.clinic_invitations (clinic_id, email, role, token_hash, invited_by, expires_at) values ('${clinicA}', 'x@y.test', 'receptionist', 'abc', '${users.adminA.id}', now())`, { allowFail: true }), 'permission denied', 'direct invitation insert denied'));
  await check('user cannot read invitation token_hash column', async () =>
    await expectError(async () => await asUser(users.adminA, `select token_hash from public.clinic_invitations limit 1`, { allowFail: true }), 'permission denied', 'token_hash column hidden from clients'));
  await check('receptionist cannot read clinic_invitations through API', async () =>
    await expectScalar(users.recepA, `select count(*) from public.clinic_invitations where clinic_id = '${clinicA}'`, 0, 'receptionist sees zero invitations'));

  await check('receptionist cannot call update_clinic_member', async () =>
    await expectError(async () => await asUser(users.recepA, `select public.update_clinic_member('${memberADent}', 'clinic_admin')`, { allowFail: true }), 'Only clinic administrators', 'receptionist RPC escalation denied'));
  await check('dentist cannot call update_clinic_member', async () =>
    await expectError(async () => await asUser(users.dentistA, `select public.update_clinic_member('${memberARecep}', null, null, true)`, { allowFail: true }), 'Only clinic administrators', 'dentist RPC escalation denied'));
  await check('admin cannot change own role via RPC', async () =>
    await expectError(async () => await asUser(users.adminA, `select public.update_clinic_member('${memberAAdmin}', 'receptionist')`, { allowFail: true }), 'cannot change your own role or status', 'self role change denied'));
  await check('admin cannot change own status via RPC', async () =>
    await expectError(async () => await asUser(users.adminA, `select public.update_clinic_member('${memberAAdmin}', null, 'suspended')`, { allowFail: true }), 'cannot change your own role or status', 'self suspend denied'));
  await check('A admin cannot manage clinic B member via RPC', async () =>
    await expectError(async () => await asUser(users.adminA, `select public.update_clinic_member('${memberBAdmin}', 'receptionist')`, { allowFail: true }), 'Only clinic administrators', 'cross-clinic member RPC denied'));
  await check('A admin cannot grant receptionist clinical access', async () =>
    await expectError(async () => await asUser(users.adminA, `select public.update_clinic_member('${memberARecep}', null, null, true, true)`, { allowFail: true }), 'Receptionists cannot hold clinical-record access', 'receptionist clinical flag blocked'));
  await check('A admin cannot grant receptionist override right via role change', async () =>
    await expectError(async () => await asUser(users.adminA, `select public.update_clinic_member('${memberARecep}', 'receptionist', null, true, null)`, { allowFail: true }), 'Receptionists cannot hold clinical-record access', 'receptionist clinical flag blocked on role setting'));
  await check('non-admin cannot call create_clinic_invitation', async () =>
    await expectError(async () => await asUser(users.recepA, `select * from public.create_clinic_invitation('${clinicA}', 'new@clinica.test', 'dentist')`, { allowFail: true }), 'Only clinic administrators', 'receptionist cannot invite'));
  await check('A admin cannot invite into clinic B', async () =>
    await expectError(async () => await asUser(users.adminA, `select * from public.create_clinic_invitation('${clinicB}', 'new@clinica.test', 'dentist')`, { allowFail: true }), 'Only clinic administrators', 'cross-clinic invite denied'));
  await check('B admin cannot revoke clinic A invitation', async () => {
    const inv = await invite(users.adminA, clinicA, 'to-revoke@clinica.test', 'receptionist');
    return await expectError(async () => await asUser(users.adminB, `select public.revoke_clinic_invitation('${inv.invitationId}')`, { allowFail: true }), 'Only clinic administrators', 'cross-clinic revoke denied');
  });

  // Admin can manage members
  await check('admin can change teammate role/flags', async () => {
    await asUser(users.adminA, `select public.update_clinic_member('${memberADent}', 'dentist', 'active', true, false)`, { commit: true });
    if (await roleOf(clinicA, users.dentistA.id) !== 'dentist|active|true|false') throw new Error(`unexpected state: ${await roleOf(clinicA, users.dentistA.id)}`);
    await asUser(users.adminA, `select public.update_clinic_member('${memberADent}', null, null, null, true)`, { commit: true });
    if (await roleOf(clinicA, users.dentistA.id) !== 'dentist|active|true|true') throw new Error('override flag not restored');
    pass('admin can set and clear teammate flags via RPC');
  });
  await check('suspended member loses clinic access', async () => {
    await asUser(users.adminA, `select public.update_clinic_member('${memberADent}', null, 'suspended')`, { commit: true });
    const n = countOf((await asUser(users.dentistA, 'select count(*) from public.clinics')).out);
    if (n !== 0) throw new Error(`suspended dentist still sees ${n} clinics`);
    await asUser(users.adminA, `select public.update_clinic_member('${memberADent}', null, 'active')`, { commit: true });
    const after = countOf((await asUser(users.dentistA, 'select count(*) from public.clinics')).out);
    if (after !== 1) throw new Error(`reactivated dentist sees ${after} clinics`);
    pass('suspended member loses access; reactivation restores it');
  });

  // ------------------------------------------------------------- Invitations
  console.log('▶ Invitation edge cases');
  await check('invite token is single use', async () => {
    const inv = await invite(users.adminA, clinicA, 'one-time@clinica.test', 'receptionist');
    await psqlRaw(`insert into auth.users (id, email, raw_user_meta_data) values ('99999999-9999-4999-8999-999999999999', 'one-time@clinica.test', '{"full_name":"One Time"}');`);
    const oneTime = { id: '99999999-9999-4999-8999-999999999999', email: 'one-time@clinica.test' };
    await accept(oneTime, inv.token);
    return await expectError(async () => await accept(oneTime, inv.token, { allowFail: true }), 'already been used', 'second accept rejected');
  });
  await check('invite cannot be accepted by a different email', async () => {
    const inv = await invite(users.adminA, clinicA, 'someone-specific@clinica.test', 'dentist');
    return await expectError(async () => await accept(users.stranger, inv.token, { allowFail: true }), 'different email address', 'wrong-email accept rejected');
  });
  await check('revoked invite cannot be accepted', async () => {
    const inv = await invite(users.adminA, clinicA, 'revoked@clinica.test', 'dentist');
    await asUser(users.adminA, `select public.revoke_clinic_invitation('${inv.invitationId}')`, { commit: true });
    await psqlRaw(`insert into auth.users (id, email, raw_user_meta_data) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'revoked@clinica.test', '{"full_name":"Revoked User"}');`);
    const revokedUser = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'revoked@clinica.test' };
    return await expectError(async () => await accept(revokedUser, inv.token, { allowFail: true }), 'has been revoked', 'revoked invite rejected');
  });
  await check('expired invite cannot be accepted', async () => {
    const inv = await invite(users.adminA, clinicA, 'late@clinica.test', 'receptionist');
    await psqlRaw(`update public.clinic_invitations set expires_at = now() - interval '1 day' where id = '${inv.invitationId}';`);
    return await expectError(async () => await accept(users.late, inv.token, { allowFail: true }), 'has expired', 'expired invite rejected');
  });
  await check('garbage token rejected', async () =>
    await expectError(async () => await accept(users.intruder, 'not-a-real-token-'.repeat(4), { allowFail: true }), 'not valid', 'invalid token rejected'));
  await check('inviting same email twice while pending rejected', async () => {
    await invite(users.adminA, clinicA, 'dup@clinica.test', 'dentist');
    return await expectError(async () => await asUser(users.adminA, `select * from public.create_clinic_invitation('${clinicA}', 'dup@clinica.test', 'dentist')`, { allowFail: true }), 'pending invitation', 'duplicate pending invite rejected');
  });
  await check('invalid invite email rejected', async () =>
    await expectError(async () => await asUser(users.adminA, `select * from public.create_clinic_invitation('${clinicA}', 'not-an-email', 'dentist')`, { allowFail: true }), 'valid email address', 'invalid email rejected'));
  await check('token_hash is a hash, never the raw token', async () => {
    const inv = await invite(users.adminA, clinicA, 'hashcheck@clinica.test', 'dentist');
    const stored = await one(`select token_hash from public.clinic_invitations where id = '${inv.invitationId}'`);
    if (stored === inv.token || stored.includes(inv.token)) throw new Error('raw token stored');
    if (!/^[0-9a-f]{64}$/.test(stored)) throw new Error(`unexpected token_hash format: ${stored}`);
    pass('token stored only as sha256 hex digest');
  });

  // ----------------------------------------------------------------- Dentists
  console.log('▶ Dentists (separate record from membership/login)');
  const dentistNoLogin = firstLine((await asUser(users.adminA, `insert into public.dentists (clinic_id, full_name, specialization) values ('${clinicA}', 'Dr. No Login', 'Endodontics') returning id`, { commit: true })).out);
  if (!dentistNoLogin) throw new Error('failed to insert unlinked dentist');
  pass('admin can create a dentist record without a linked login account');

  const dentistLinked = firstLine((await asUser(users.adminA, `insert into public.dentists (clinic_id, user_id, full_name, email) values ('${clinicA}', '${users.dentistA.id}', '${users.dentistA.name}', '${users.dentistA.email}') returning id`, { commit: true })).out);
  if (!dentistLinked) throw new Error('failed to insert linked dentist');
  pass('admin can link a dentist record to a clinic member');

  await check('receptionist cannot create dentist record', async () =>
    await expectError(async () => await asUser(users.recepA, `insert into public.dentists (clinic_id, full_name) values ('${clinicA}', 'Dr. Rogue')`, { allowFail: true }), 'row-level security', 'non-admin dentist insert blocked by RLS'));
  await check('dentist cannot create dentist record', async () =>
    await expectError(async () => await asUser(users.dentistA, `insert into public.dentists (clinic_id, full_name) values ('${clinicA}', 'Dr. Self')`, { allowFail: true }), 'row-level security', 'dentist insert blocked by RLS'));
  await check('A admin cannot create dentist in clinic B', async () =>
    await expectError(async () => await asUser(users.adminA, `insert into public.dentists (clinic_id, full_name) values ('${clinicB}', 'Dr. Cross')`, { allowFail: true }), 'row-level security', 'cross-clinic dentist insert blocked'));

  const dentistB = firstLine((await asUser(users.adminB, `insert into public.dentists (clinic_id, full_name) values ('${clinicB}', 'Dr. Clinic B') returning id`, { commit: true })).out);
  await check('A admin cannot see clinic B dentists', async () =>
    await expectScalar(users.adminA, `select count(*) from public.dentists where clinic_id = '${clinicB}'`, 0, 'A admin cannot see clinic B dentists'));
  await check('A admin cannot update clinic B dentist', async () => {
    const n = await updateCount(users.adminA, `update public.dentists set full_name = 'Hacked' where id = '${dentistB}'`);
    if (n !== '0') throw new Error(`expected 0, got ${n}`);
    pass('A admin cannot update clinic B dentist');
  });
  await check('receptionist can read clinic A dentists', async () =>
    await expectScalar(users.recepA, `select count(*) from public.dentists where clinic_id = '${clinicA}'`, 2, 'receptionist reads clinic A dentists'));
  await check('A admin cannot link dentist to clinic B member (composite FK)', async () =>
    await expectError(async () => await asUser(users.adminA, `insert into public.dentists (clinic_id, user_id, full_name) values ('${clinicA}', '${users.adminB.id}', 'Dr. Wrong Clinic')`, { allowFail: true }), 'foreign key|violates', 'cross-clinic dentist link rejected'));
  await check('A admin cannot move dentist to clinic B (reassignment trigger)', async () =>
    await expectError(async () => await psqlRaw(`update public.dentists set clinic_id = '${clinicB}' where id = '${dentistNoLogin}'`, { allowFail: true }), 'clinic_id cannot be changed', 'dentist clinic_id reassignment rejected'));
  await check('A admin cannot change dentist clinic_id via API (column not granted)', async () =>
    await expectError(async () => await asUser(users.adminA, `update public.dentists set clinic_id = '${clinicB}' where id = '${dentistNoLogin}'`, { allowFail: true }), 'permission denied', 'dentist clinic_id column not granted'));
  await check('dentist can be archived and reactivated by admin', async () => {
    await updateCount(users.adminA, `update public.dentists set archived_at = now() where id = '${dentistNoLogin}'`);
    await updateCount(users.adminA, `update public.dentists set archived_at = null where id = '${dentistNoLogin}'`);
    pass('admin can archive and restore dentist record');
  });

  // -------------------------------------------------------- Profiles / anon
  console.log('▶ Profiles and anonymous access');
  await check('member cannot set default_clinic_id to a clinic they do not belong to', async () =>
    await expectError(async () => await asUser(users.recepA, `update public.profiles set default_clinic_id = '${clinicB}' where user_id = '${users.recepA.id}'`, { allowFail: true }), 'must reference a clinic you belong to', 'cross-clinic default clinic rejected'));
  await check('member can set default_clinic_id to own clinic', async () => {
    const n = await updateCount(users.recepA, `update public.profiles set default_clinic_id = '${clinicA}' where user_id = '${users.recepA.id}'`);
    if (n !== '1') throw new Error(`expected 1, got ${n}`);
    pass('member can set default_clinic_id to own clinic');
  });
  await check('receptionist cannot update another user profile', async () => {
    const n = await updateCount(users.recepA, `update public.profiles set full_name = 'Pwned' where user_id = '${users.adminA.id}'`);
    if (n !== '0') throw new Error(`expected 0, got ${n}`);
    if (await one(`select full_name from public.profiles where user_id='${users.adminA.id}'`) !== 'Admin A') throw new Error('profile modified');
    pass('cannot modify another user profile');
  });
  await check('anon cannot read clinics', async () =>
    await expectError(async () => await asAnon('select count(*) from public.clinics', { allowFail: true }), 'permission denied', 'anon clinic read denied'));
  await check('anon cannot call create_clinic', async () =>
    await expectError(async () => await asAnon("select public.create_clinic('Anon Clinic')", { allowFail: true }), 'permission denied', 'anon create_clinic denied'));
  await check('anon cannot call update_clinic_member', async () =>
    await expectError(async () => await asAnon(`select public.update_clinic_member('${memberARecep}', 'clinic_admin')`, { allowFail: true }), 'permission denied', 'anon RPC denied'));
  await check('anon cannot read audit_log', async () =>
    await expectError(async () => await asAnon('select count(*) from public.audit_log', { allowFail: true }), 'permission denied', 'anon audit read denied'));

  // ---------------------------------------------------------- Audit logging
  console.log('▶ Audit log (append-only)');
  await check('clinic admin can read clinic A audit rows', async () => {
    const n = countOf((await asUser(users.adminA, `select count(*) from public.audit_log where clinic_id = '${clinicA}'`)).out);
    if (n === 0) throw new Error('no audit rows visible to clinic admin');
    pass(`clinic admin reads own audit rows (${n})`);
  });
  await check('clinic admin sees no clinic B audit rows', async () =>
    await expectScalar(users.adminA, `select count(*) from public.audit_log where clinic_id = '${clinicB}'`, 0, 'clinic admin gets zero clinic B audit rows'));
  await check('receptionist cannot read audit_log', async () =>
    await expectScalar(users.recepA, `select count(*) from public.audit_log where clinic_id = '${clinicA}'`, 0, 'receptionist audit access denied by RLS'));
  await check('audit covers clinic creation, invitations, members, dentists, clinics', async () => {
    const actions = await one(`select string_agg(distinct action, ',' order by action) from public.audit_log where clinic_id = '${clinicA}'`);
    const required = ['clinics.insert', 'clinics.update', 'clinic_members.insert', 'clinic_members.update', 'clinic_invitations.insert', 'clinic_invitations.update', 'dentists.insert', 'dentists.update'];
    const missing = required.filter((a) => !actions.split(',').includes(a));
    if (missing.length) throw new Error(`missing audit actions: ${missing.join(', ')} (got: ${actions})`);
    pass('audit records clinic/member/invitation/dentist changes');
  });
  await check('audit rows never contain invitation token material', async () => {
    const leaks = await num(`select count(*) from public.audit_log where metadata::text ilike '%token%'`);
    if (leaks !== 0) throw new Error(`${leaks} audit rows mention token fields`);
    pass('audit metadata excludes token fields');
  });
  await check('clients cannot insert audit rows', async () =>
    await expectError(async () => await asUser(users.adminA, `insert into public.audit_log (clinic_id, action, entity_type) values ('${clinicA}', 'fake.insert', 'fake')`, { allowFail: true }), 'permission denied', 'client audit insert denied'));
  await check('clients cannot update audit rows', async () =>
    await expectError(async () => await asUser(users.adminA, `update public.audit_log set action = 'tampered' where clinic_id = '${clinicA}'`, { allowFail: true }), 'permission denied', 'client audit update denied'));
  await check('clients cannot delete audit rows', async () =>
    await expectError(async () => await asUser(users.adminA, `delete from public.audit_log where clinic_id = '${clinicA}'`, { allowFail: true }), 'permission denied', 'client audit delete denied'));
  await check('even the table owner cannot update audit rows (trigger)', async () =>
    await expectError(async () => await psqlRaw(`update public.audit_log set action = 'tampered' where clinic_id = '${clinicA}'`, { allowFail: true }), 'audit_log is append-only', 'owner audit update blocked'));
  await check('even the table owner cannot delete audit rows (trigger)', async () =>
    await expectError(async () => await psqlRaw(`delete from public.audit_log where clinic_id = '${clinicA}'`, { allowFail: true }), 'audit_log is append-only', 'owner audit delete blocked'));
  await check('even the table owner cannot truncate audit_log (trigger)', async () =>
    await expectError(async () => await psqlRaw('truncate public.audit_log', { allowFail: true }), 'audit_log is append-only|truncate', 'owner audit truncate blocked'));

  // ------------------------------------------------------ Chunk 2: Patients
  console.log('▶ CHUNK 2 patient registration');
  const sqlLiteral = (v) => {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return `'${String(v).replace(/'/g, "''")}'`;
  };
  const insertPatient = async (user, clinicId, fields, opts = {}) => {
    const { commit = true, allowFail = false } = opts;
    const cols = ['clinic_id', ...Object.keys(fields)];
    const vals = [sqlLiteral(clinicId), ...Object.values(fields).map(sqlLiteral)];
    return asUser(
      user,
      `insert into public.patients (${cols.join(', ')}) values (${vals.join(', ')}) returning id || '|' || patient_code`,
      { commit, allowFail },
    );
  };

  const created1 = await insertPatient(users.recepA, clinicA, {
    full_name: '  Anita   Sharma ',
    date_of_birth: '1990-05-15',
    sex: 'female',
    phone: '98765 43210',
    address: '12 MG Road, Pune',
    insured: true,
    contact_preference: 'phone',
  });
  const [patA1, codeA1] = firstLine(created1.out).split('|');
  const expectedAge1 = (() => {
    const now = new Date();
    let age = now.getUTCFullYear() - 1990;
    const m = now.getUTCMonth() - 4;
    if (m < 0 || (m === 0 && now.getUTCDate() < 15)) age -= 1;
    return age;
  })();

  await check('patient creation: receptionist registers in clinic A; ID generated, phone normalised, age derived', async () => {
    if (!patA1) throw new Error(`no patient created: ${created1.err}`);
    if (codeA1 !== 'PT-00001') throw new Error(`unexpected patient code ${codeA1}`);
    const row = await one(
      `select full_name || '~' || phone || '~' || patient_code || '~' || public.patient_age(date_of_birth) || '~' || insured || '~' || coalesce(email, 'NULL') || '~' || contact_preference || '~' || created_by || '~' || (updated_at = created_at) from public.patients where id = '${patA1}'`,
    );
    const expected = `Anita Sharma~+919876543210~PT-00001~${expectedAge1}~true~NULL~phone~${users.recepA.id}~true`;
    if (row !== expected) throw new Error(`patient row mismatch.\nexpected: ${expected}\nactual:   ${row}`);
    pass('patient stored with generated ID, normalised phone and derived age');
  });

  const created2 = await insertPatient(users.dentistA, clinicA, {
    full_name: 'Rohan Verma',
    date_of_birth: '1985-11-02',
    sex: 'male',
    phone: '+91 98765-43210',
    contact_preference: 'email',
    email: 'Rohan@Example.in',
  });
  const [patA2, codeA2] = firstLine(created2.out).split('|');
  await check('second patient gets next per-clinic ID; email normalised when contact preference is Email', async () => {
    if (!patA2) throw new Error(`no patient created: ${created2.err}`);
    if (codeA2 !== 'PT-00002') throw new Error(`unexpected second patient code ${codeA2}`);
    const row = await one(`select phone || '~' || email || '~' || contact_preference || '~' || insured from public.patients where id = '${patA2}'`);
    if (row !== '+919876543210~rohan@example.in~email~false') throw new Error(`unexpected row ${row}`);
    pass('second patient code PT-00002, lowercased email, insured defaults false');
  });

  await check('required-field and format validation on insert', async () => {
    await expectError(
      () => insertPatient(users.recepA, clinicA, { full_name: '   ', date_of_birth: '1990-01-01', sex: 'female', phone: '9876500001', contact_preference: 'phone' }, { commit: false, allowFail: true }),
      'Patient name is required',
      'blank name rejected',
    );
    await expectError(
      () => insertPatient(users.recepA, clinicA, { full_name: 'Future Person', date_of_birth: '2999-01-01', sex: 'other', phone: '9876500001', contact_preference: 'phone' }, { commit: false, allowFail: true }),
      'cannot be in the future',
      'future date of birth rejected',
    );
    await expectError(
      () => insertPatient(users.recepA, clinicA, { full_name: 'Bad Phone', date_of_birth: '1990-01-01', sex: 'male', phone: '12345', contact_preference: 'phone' }, { commit: false, allowFail: true }),
      'valid 10-digit Indian mobile',
      'short phone rejected',
    );
    await expectError(
      () => insertPatient(users.recepA, clinicA, { full_name: 'Bad Phone', date_of_birth: '1990-01-01', sex: 'male', phone: '5876543210', contact_preference: 'phone' }, { commit: false, allowFail: true }),
      'valid 10-digit Indian mobile',
      'phone not starting with 6-9 rejected',
    );
    await expectError(
      () => insertPatient(users.recepA, clinicA, { full_name: 'No Email', date_of_birth: '1990-01-01', sex: 'male', phone: '9876500002', contact_preference: 'email' }, { commit: false, allowFail: true }),
      'Email is required when contact preference is Email',
      'email mandatory when contact preference is Email',
    );
    await expectError(
      () => insertPatient(users.recepA, clinicA, { full_name: 'Bad Email', date_of_birth: '1990-01-01', sex: 'male', phone: '9876500002', contact_preference: 'email', email: 'not-an-email' }, { commit: false, allowFail: true }),
      'valid email address',
      'invalid email rejected',
    );
    await expectError(
      () => insertPatient(users.recepA, clinicA, { full_name: 'Bad Optional Email', date_of_birth: '1990-01-01', sex: 'male', phone: '9876500002', contact_preference: 'phone', email: 'still-bad@' }, { commit: false, allowFail: true }),
      'valid email address',
      'malformed optional email rejected',
    );
  });

  await check('duplicate phone lookup: same clinic only, excludes self, requires valid phone and membership', async () => {
    const out = (await asUser(users.recepA, `select patient_code || ':' || full_name from public.find_patient_phone_matches('${clinicA}', '9876543210')`)).out;
    const lines = out.split('\n').filter(Boolean).sort();
    if (lines.join(',') !== 'PT-00001:Anita Sharma,PT-00002:Rohan Verma') throw new Error(`unexpected duplicates: ${JSON.stringify(lines)}`);
    const excl = countOf((await asUser(users.recepA, `select count(*) from public.find_patient_phone_matches('${clinicA}', '+91 98765-43210', '${patA1}')`)).out);
    if (excl !== 1) throw new Error(`exclude-self expected 1 match, got ${excl}`);
    const crossScope = countOf((await asUser(users.adminB, `select count(*) from public.find_patient_phone_matches('${clinicB}', '9876543210')`)).out);
    if (crossScope !== 0) throw new Error(`clinic B should see no clinic A duplicates, got ${crossScope}`);
    await expectError(
      () => asUser(users.adminB, `select count(*) from public.find_patient_phone_matches('${clinicA}', '9876543210')`, { allowFail: true }),
      'do not have access to this clinic',
      'other clinic cannot use lookup for clinic A',
    );
    await expectError(
      () => asUser(users.recepA, `select count(*) from public.find_patient_phone_matches('${clinicA}', '12345')`, { allowFail: true }),
      'valid 10-digit Indian mobile',
      'invalid phone rejected by lookup',
    );
    pass('duplicate phone lookup matches formatted numbers within clinic only');
  });

  await check('client cannot supply server-managed columns on insert', async () => {
    await expectError(
      () => insertPatient(users.recepA, clinicA, { full_name: 'Forger', date_of_birth: '1990-01-01', sex: 'other', phone: '9000000099', contact_preference: 'phone', patient_code: 'PT-99999' }, { commit: false, allowFail: true }),
      'permission denied',
      'patient_code insert denied',
    );
    await expectError(
      () => insertPatient(users.recepA, clinicA, { full_name: 'Forger', date_of_birth: '1990-01-01', sex: 'other', phone: '9000000099', contact_preference: 'phone', created_by: users.adminB.id }, { commit: false, allowFail: true }),
      'permission denied',
      'created_by insert denied',
    );
  });

  const createdB = await insertPatient(users.adminB, clinicB, {
    full_name: 'Meera Nair',
    date_of_birth: '1998-02-20',
    sex: 'female',
    phone: '9000000001',
    contact_preference: 'phone',
  });
  const [patB1, codeB1] = firstLine(createdB.out).split('|');
  await check('patient IDs are unique per clinic (clinic B restarts at PT-00001)', async () => {
    if (!patB1) throw new Error(`clinic B patient not created: ${createdB.err}`);
    if (codeB1 !== 'PT-00001') throw new Error(`expected clinic B code PT-00001, got ${codeB1}`);
    pass('clinic B patient code PT-00001');
  });

  await check('cross-clinic isolation: Clinic B cannot read, edit, archive or insert into Clinic A', async () => {
    await expectScalar(users.adminB, `select count(*) from public.patients where clinic_id = '${clinicA}'`, 0, 'B admin cannot list clinic A patients');
    await expectScalar(users.adminB, `select count(*) from public.patients where id = '${patA1}'`, 0, 'B admin cannot read clinic A patient by UUID');
    await expectScalar(users.adminB, 'select count(*) from public.patients', 1, 'B admin sees only clinic B patient');
    await expectScalar(users.adminA, 'select count(*) from public.patients', 2, 'A admin sees both clinic A patients');
    const n = await updateCount(users.adminB, `update public.patients set full_name = 'Hacked By B' where id = '${patA1}'`);
    if (Number(n) !== 0) throw new Error(`cross-clinic update affected ${n} rows`);
    pass('cross-clinic update affects 0 rows');
    const after = await one(`select full_name from public.patients where id = '${patA1}'`);
    if (after !== 'Anita Sharma') throw new Error(`patient name changed to ${after}`);
    await expectError(
      () => insertPatient(users.adminB, clinicA, { full_name: 'Cross Insert', date_of_birth: '1990-01-01', sex: 'male', phone: '9000000002', contact_preference: 'phone' }, { commit: false, allowFail: true }),
      'row-level security',
      'cross-clinic patient insert blocked by RLS',
    );
    await expectError(
      () => asUser(users.adminB, `select public.archive_patient('${patA1}')`, { allowFail: true }),
      'do not have access',
      'cross-clinic archive denied',
    );
  });

  await check('patient identity and tenancy columns are immutable for clients', async () => {
    await expectError(
      () => asUser(users.adminA, `update public.patients set clinic_id = '${clinicB}' where id = '${patA1}'`, { allowFail: true }),
      'permission denied',
      'clinic_id column not updatable',
    );
    await expectError(
      () => asUser(users.adminA, `update public.patients set patient_code = 'PT-99999' where id = '${patA1}'`, { allowFail: true }),
      'permission denied',
      'patient_code column not updatable',
    );
    await expectError(
      () => asUser(users.adminA, `update public.patients set created_by = '${users.adminA.id}' where id = '${patA1}'`, { allowFail: true }),
      'permission denied',
      'created_by column not updatable',
    );
    await expectError(
      () => asUser(users.dentistA, `update public.patients set archived_at = now() where id = '${patA1}'`, { allowFail: true }),
      'permission denied',
      'archived_at column not updatable directly',
    );
    await expectError(
      () => asUser(users.adminA, `delete from public.patients where id = '${patA1}'`, { allowFail: true }),
      'permission denied',
      'hard delete denied (archive only)',
    );
  });

  await asUser(
    users.dentistA,
    `update public.patients set full_name = 'Anita Sharma-Kulkarni', date_of_birth = '1990-05-15', sex = 'female', phone = '+91 91234 56789', email = 'Anita.K@Example.in', contact_preference = 'email' where id = '${patA1}'`,
    { commit: true },
  );
  await check('patient editing updates demographics without changing ID, creator or registration date', async () => {
    const row = await one(
      `select full_name || '~' || phone || '~' || email || '~' || contact_preference || '~' || patient_code || '~' || created_by || '~' || (updated_at > created_at) from public.patients where id = '${patA1}'`,
    );
    const expected = `Anita Sharma-Kulkarni~+919123456789~anita.k@example.in~email~PT-00001~${users.recepA.id}~true`;
    if (row !== expected) throw new Error(`edit mismatch.\nexpected: ${expected}\nactual:   ${row}`);
    pass('patient demographic edit persisted; ID/creator/created_at preserved and updated_at advanced');
  });

  await check('validation on edit: email cannot be cleared while preference is Email; invalid phone rejected', async () => {
    await expectError(
      () => asUser(users.dentistA, `update public.patients set email = null where id = '${patA1}'`, { allowFail: true }),
      'Email is required when contact preference is Email',
      'email mandatory while preference is Email',
    );
    await expectError(
      () => asUser(users.dentistA, `update public.patients set phone = '12345' where id = '${patA1}'`, { allowFail: true }),
      'valid 10-digit Indian mobile',
      'invalid phone rejected on edit',
    );
  });

  await check('search by patient name/phone within the clinic returns expected rows', async () => {
    const firstName = countOf((await asUser(users.recepA, `select count(*) from public.patients where clinic_id = '${clinicA}' and full_name ilike '%sharma-kulkarni%'`)).out);
    if (firstName !== 1) throw new Error(`name search expected 1, got ${firstName}`);
    const partialName = countOf((await asUser(users.recepA, `select count(*) from public.patients where clinic_id = '${clinicA}' and full_name ilike '%anita%'`)).out);
    if (partialName !== 1) throw new Error(`partial name search expected 1, got ${partialName}`);
    const phoneSearch = countOf((await asUser(users.recepA, `select count(*) from public.patients where clinic_id = '${clinicA}' and phone ilike '%9123456789%'`)).out);
    if (phoneSearch !== 1) throw new Error(`phone search expected 1, got ${phoneSearch}`);
    const crossClinicName = countOf((await asUser(users.adminB, `select count(*) from public.patients where full_name ilike '%anita%'`)).out);
    if (crossClinicName !== 0) throw new Error(`clinic B name search leaked clinic A rows: ${crossClinicName}`);
    pass('name and phone searches return clinic-scoped results');
  });

  await check('patients duplicate lookup reflects edits', async () => {
    const edited = countOf((await asUser(users.recepA, `select count(*) from public.find_patient_phone_matches('${clinicA}', '9123456789')`)).out);
    if (edited !== 1) throw new Error(`lookup for edited phone expected 1, got ${edited}`);
    const oldPhone = countOf((await asUser(users.recepA, `select count(*) from public.find_patient_phone_matches('${clinicA}', '9876543210')`)).out);
    if (oldPhone !== 1) throw new Error(`lookup for old phone should match only Rohan, got ${oldPhone}`);
    pass('duplicate lookup reflects edited phone numbers');
  });

  await check('receptionist cannot archive patients', async () =>
    expectError(
      () => asUser(users.recepA, `select public.archive_patient('${patA2}')`, { allowFail: true }),
      'Only clinic administrators or dentists',
      'receptionist archive denied',
    ));

  await asUser(users.dentistA, `select public.archive_patient('${patA2}')`, { commit: true });
  await check('archive is a soft delete: timestamp + actor recorded, row and audit history kept, lookup excludes archived', async () => {
    const row = await one(`select coalesce(archived_at::text, 'NULL') || '~' || coalesce(archived_by::text, 'NULL') from public.patients where id = '${patA2}'`);
    if (!row.startsWith('20') || !row.endsWith(`~${users.dentistA.id}`)) throw new Error(`unexpected archive row ${row}`);
    const stillReadable = countOf((await asUser(users.recepA, `select count(*) from public.patients where id = '${patA2}'`)).out);
    if (stillReadable !== 1) throw new Error('archived patient should remain readable for history');
    const matches = countOf((await asUser(users.recepA, `select count(*) from public.find_patient_phone_matches('${clinicA}', '9876543210')`)).out);
    if (matches !== 0) throw new Error(`archived patient still appears in duplicate lookup: ${matches}`);
    const auditRows = countOf((await asUser(users.adminA, `select count(*) from public.audit_log where clinic_id = '${clinicA}' and entity_id = '${patA2}' and action = 'patients.update'`)).out);
    if (auditRows < 1) throw new Error(`archive not audited (patients.update rows: ${auditRows})`);
    const insertAudit = countOf((await asUser(users.adminA, `select count(*) from public.audit_log where clinic_id = '${clinicA}' and entity_id = '${patA2}' and action = 'patients.insert'`)).out);
    if (insertAudit !== 1) throw new Error(`patient insert not audited (rows: ${insertAudit})`);
    pass('archived patient soft-deleted, audited and excluded from duplicate lookup');
  });

  await check('patient schema: RLS enabled, search indexes and per-clinic unique constraints present', async () => {
    const rls = await one(`select string_agg(c.relname || ':' || c.relrowsecurity::text, ',' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ('patients', 'clinic_patient_counters')`);
    if (rls !== 'clinic_patient_counters:true,patients:true') throw new Error(`RLS mismatch: ${rls}`);
    const counterPolicies = await one(`select count(*) from pg_policies where schemaname = 'public' and tablename = 'clinic_patient_counters'`);
    if (counterPolicies !== '0') throw new Error('counter table should have no client policies');
    const idx = await one(`select string_agg(indexname, ',' order by indexname) from pg_indexes where schemaname = 'public' and tablename = 'patients' and indexname in ('patients_clinic_name_idx', 'patients_clinic_phone_idx', 'patients_clinic_created_idx')`);
    if (idx !== 'patients_clinic_created_idx,patients_clinic_name_idx,patients_clinic_phone_idx') throw new Error(`search indexes missing: ${idx}`);
    const cons = await one(`select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.patients'::regclass and contype in ('u', 'f') and conname in ('patients_clinic_code_unique', 'patients_clinic_number_unique', 'patients_clinic_id_fkey', 'patients_created_by_fkey')`);
    if (cons !== 'patients_clinic_code_unique,patients_clinic_id_fkey,patients_clinic_number_unique,patients_created_by_fkey') throw new Error(`constraints missing: ${cons}`);
    pass('RLS enabled (default deny), search indexes and per-clinic uniqueness constraints verified');
  });

  await check('anon cannot read patients or execute patient RPCs', async () => {
    await expectError(() => asAnon('select count(*) from public.patients', { allowFail: true }), 'permission denied', 'anon patients select denied');
    await expectError(() => asAnon(`select count(*) from public.find_patient_phone_matches('${clinicA}', '9876543210')`, { allowFail: true }), 'permission denied', 'anon lookup denied');
    await expectError(() => asAnon(`select public.archive_patient('${patA1}')`, { allowFail: true }), 'permission denied', 'anon archive denied');
  });

  // ------------------------------------------- Chunk 3: Dentist scheduling
  console.log('▶ CHUNK 3 dentist scheduling and conflict handling');
  const book = async (
    user,
    { clinicId = clinicA, patientId, dentistId, start, end, type = 'Consultation', notes = null, override = false, commit = true, allowFail = false },
  ) =>
    asUser(
      user,
      `select (public.create_appointment('${clinicId}','${patientId}','${dentistId}','${start}','${end}',${sqlLiteral(type)},${sqlLiteral(notes)},${override})).id`,
      { commit, allowFail },
    );
  const editAppt = async (user, { id, dentistId, start, end, type = 'Consultation', notes = null, status = 'scheduled', override = false, commit = true, allowFail = false }) =>
    asUser(
      user,
      `select (public.update_appointment('${id}','${patA1}','${dentistId}','${start}','${end}',${sqlLiteral(type)},${sqlLiteral(notes)},'${status}',${override})).id`,
      { commit, allowFail },
    );

  const createdS2 = await insertPatient(users.adminA, clinicA, {
    full_name: 'Rohan Scheduling',
    date_of_birth: '1991-06-15',
    sex: 'male',
    phone: '9111100002',
    contact_preference: 'phone',
  });
  const [patS2] = firstLine(createdS2.out).split('|');
  if (!patS2) throw new Error(`scheduling patient not created: ${createdS2.err}`);

  const appt1 = firstLine((await book(users.recepA, { patientId: patA1, dentistId: dentistNoLogin, start: '2026-12-28T03:30:00Z', end: '2026-12-28T04:00:00Z', notes: 'First booking' })).out);
  await check('receptionist books an appointment; stored in UTC with scheduled status, no override', async () => {
    if (!appt1) throw new Error('no appointment id returned');
    const row = await one(`select status || '~' || conflict_override || '~' || coalesce(conflict_override_by::text, 'NULL') || '~' || (conflict_override_at is null)::text from public.appointments where id = '${appt1}'`);
    if (row !== 'scheduled~false~NULL~true') throw new Error(`unexpected appointment row: ${row}`);
    pass('appointment created with scheduled status and no override metadata');
  });

  await check('conflict preview returns conflicting appointment details without writing', async () => {
    const row = firstLine((await asUser(users.recepA, `select appointment_id || '~' || patient_name || '~' || patient_code || '~' || appointment_type from public.get_appointment_conflicts('${clinicA}','${dentistNoLogin}','2026-12-28T03:45:00Z','2026-12-28T04:15:00Z',null)`)).out);
    if (row !== `${appt1}~Anita Sharma-Kulkarni~PT-00001~Consultation`) throw new Error(`unexpected preview row: ${row}`);
    pass('preview returns patient name, code and time of the conflicting booking');
  });

  const appt2 = firstLine((await book(users.recepA, { patientId: patS2, dentistId: dentistLinked, start: '2026-12-28T03:30:00Z', end: '2026-12-28T04:00:00Z' })).out);
  await check('two different dentists can be booked at the same time', async () => {
    if (!appt2) throw new Error('parallel appointment not created');
    const row = await one(`select dentist_id || '~' || status from public.appointments where id = '${appt2}'`);
    if (row !== `${dentistLinked}~scheduled`) throw new Error(`unexpected second appointment: ${row}`);
    pass('same slot allowed on a different dentist calendar');
  });

  await check('same dentist overlapping booking is rejected without an override', async () => {
    const res = await book(users.recepA, { patientId: patA1, dentistId: dentistNoLogin, start: '2026-12-28T03:45:00Z', end: '2026-12-28T04:15:00Z', allowFail: true });
    if (res.status === 0) throw new Error('overlap was saved without override');
    if (!/conflicts with an existing appointment|CONFLICT_REQUIRES_OVERRIDE/i.test(`${res.err}\n${res.out}`)) throw new Error(`unexpected error: ${res.err}`);
    pass('unapproved overlapping booking rejected by the database');
  });

  const appt3 = firstLine((await book(users.adminA, { patientId: patS2, dentistId: dentistNoLogin, start: '2026-12-28T03:45:00Z', end: '2026-12-28T04:15:00Z', override: true })).out);
  await check('explicit admin override saves the appointment and records who/when + audit + history', async () => {
    if (!appt3) throw new Error('override appointment not created');
    const row = await one(`select conflict_override || '~' || conflict_override_by || '~' || (conflict_override_at is not null)::text from public.appointments where id = '${appt3}'`);
    if (row !== `true~${users.adminA.id}~true`) throw new Error(`override metadata wrong: ${row}`);
    const audit = countOf((await asUser(users.adminA, `select count(*) from public.audit_log where clinic_id = '${clinicA}' and action = 'appointments.conflict_override' and entity_id = '${appt3}' and actor_user_id = '${users.adminA.id}'`)).out);
    if (audit !== 1) throw new Error(`expected 1 override audit row, got ${audit}`);
    const history = firstLine((await asUser(users.recepA, `select string_agg(action, ',' order by id) from public.appointment_history where appointment_id = '${appt3}'`)).out);
    if (!history.includes('created_with_conflict_override')) throw new Error(`history missing override creation: ${history}`);
    pass('override stored with approver/timestamp and audited');
  });

  await check('an approved override does not exempt later unapproved conflicting bookings', async () => {
    const res = await book(users.adminA, { patientId: patA1, dentistId: dentistNoLogin, start: '2026-12-28T04:05:00Z', end: '2026-12-28T04:20:00Z', allowFail: true });
    if (res.status === 0) throw new Error('later unapproved conflicting booking succeeded');
    pass('subsequent overlap still requires explicit override');
  });

  await check('clients cannot bypass conflict RPCs with direct appointment writes', async () => {
    await expectError(
      () => asUser(users.adminA, `insert into public.appointments (clinic_id, patient_id, dentist_id, starts_at, ends_at) values ('${clinicA}','${patA1}','${dentistNoLogin}','2026-12-28T09:00:00Z','2026-12-28T09:30:00Z')`, { allowFail: true }),
      'permission denied',
      'direct appointment insert denied',
    );
    await expectError(
      () => asUser(users.adminA, `update public.appointments set notes = 'tampered' where id = '${appt1}'`, { allowFail: true }),
      'permission denied',
      'direct appointment update denied',
    );
  });

  let appt4 = '';
  await check('touching boundaries are not a conflict (end == next start)', async () => {
    appt4 = firstLine((await book(users.recepA, { patientId: patA1, dentistId: dentistLinked, start: '2026-12-28T04:00:00Z', end: '2026-12-28T04:30:00Z' })).out);
    if (!appt4) throw new Error('boundary appointment failed');
    const row = await one(`select conflict_override from public.appointments where id = '${appt4}'`);
    if (row !== 'false') throw new Error(`boundary booking flagged conflict: ${row}`);
    pass('back-to-back appointments allowed without override');
  });

  await check('cancelled appointments are excluded from conflict detection', async () => {
    const cancelled = firstLine((await asUser(users.recepA, `select (public.set_appointment_status('${appt1}','cancelled')).status`, { commit: true })).out);
    if (cancelled !== 'cancelled') throw new Error(`cancel returned ${cancelled}`);
    const appt5 = firstLine((await book(users.recepA, { patientId: patS2, dentistId: dentistNoLogin, start: '2026-12-28T03:30:00Z', end: '2026-12-28T03:45:00Z' })).out);
    if (!appt5) throw new Error('booking into cancelled slot failed');
    const actions = firstLine((await asUser(users.dentistA, `select string_agg(action, ',' order by id) from public.appointment_history where appointment_id = '${appt1}'`)).out);
    if (!actions.includes('cancelled')) throw new Error(`cancel missing from history: ${actions}`);
    pass('cancelled slot freed; cancel recorded in append-only history');
  });

  await check('rescheduling, changing dentist and changing status are saved and tracked in history', async () => {
    const moved = firstLine((await editAppt(users.recepA, { id: appt2, dentistId: dentistLinked, start: '2026-12-28T05:00:00Z', end: '2026-12-28T05:30:00Z' })).out);
    if (!moved) throw new Error('reschedule failed');
    const movedRow = await one(`select dentist_id || '~' || to_char(starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI') || '~' || to_char(ends_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI') from public.appointments where id = '${appt2}'`);
    if (movedRow !== `${dentistLinked}~2026-12-28T05:00~2026-12-28T05:30`) throw new Error(`reschedule row mismatch: ${movedRow}`);
    await editAppt(users.recepA, { id: appt2, dentistId: dentistNoLogin, start: '2026-12-28T05:00:00Z', end: '2026-12-28T05:30:00Z', commit: true });
    const changed = firstLine((await asUser(users.recepA, `select (public.set_appointment_status('${appt2}','completed')).status`, { commit: true })).out);
    if (changed !== 'completed') throw new Error(`status update returned ${changed}`);
    const row = await one(`select dentist_id || '~' || status from public.appointments where id = '${appt2}'`);
    if (row !== `${dentistNoLogin}~completed`) throw new Error(`edit/status mismatch: ${row}`);
    const hist = firstLine((await asUser(users.recepA, `select string_agg(action, ',' order by id) from public.appointment_history where appointment_id = '${appt2}'`)).out);
    for (const needed of ['created', 'rescheduled', 'dentist_changed', 'status_changed']) {
      if (!hist.includes(needed)) throw new Error(`history missing ${needed}: ${hist}`);
    }
    pass('reschedule, dentist change and status change persisted with history actions');
  });

  await check('rejected reschedule into an overlapping slot leaves the appointment unchanged', async () => {
    const res = await editAppt(users.recepA, { id: appt2, dentistId: dentistNoLogin, start: '2026-12-28T03:50:00Z', end: '2026-12-28T04:10:00Z', status: 'completed', allowFail: true });
    if (res.status === 0) throw new Error('conflicting reschedule succeeded without override');
    const row = await one(`select to_char(starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI') || '~' || status from public.appointments where id = '${appt2}'`);
    if (row !== '2026-12-28T05:00~completed') throw new Error(`appointment mutated despite rejection: ${row}`);
    pass('failed reschedule did not overwrite the saved appointment');
  });

  await check('simultaneous overlapping booking attempts leave exactly one winner', async () => {
    const start = '2026-12-28T08:00:00Z';
    const end = '2026-12-28T08:30:00Z';
    const [r1, r2] = await Promise.all([
      book(users.adminA, { patientId: patA1, dentistId: dentistNoLogin, start, end, allowFail: true }),
      book(users.recepA, { patientId: patS2, dentistId: dentistNoLogin, start, end, allowFail: true }),
    ]);
    const successes = [r1, r2].filter((r) => r.status === 0);
    const failures = [r1, r2].filter((r) => r.status !== 0);
    if (successes.length !== 1 || failures.length !== 1) throw new Error(`expected one success/one conflict; got ${successes.length}/${failures.length}`);
    const count = countOf(await sql(`select count(*) from public.appointments where clinic_id = '${clinicA}' and dentist_id = '${dentistNoLogin}' and status <> 'cancelled' and starts_at < '${end}' and ends_at > '${start}'`));
    if (count !== 1) throw new Error(`expected 1 stored appointment in contested slot, got ${count}`);
    const hasLock = await one(`select (position('pg_advisory_xact_lock' in prosrc) > 0)::text from pg_proc where proname = 'create_appointment'`);
    if (hasLock !== 'true') throw new Error('create_appointment does not serialize per-dentist booking');
    pass('competing booking attempts serialized; exactly one appointment saved');
  });

  await check('appointment tables enforce RLS, append-only history and authenticated-only RPCs', async () => {
    const rls = await one(`select string_agg(c.relname || ':' || c.relrowsecurity::text, ',' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ('appointments','appointment_history')`);
    if (rls !== 'appointment_history:true,appointments:true') throw new Error(`RLS mismatch: ${rls}`);
    await expectError(async () => await asAnon('select count(*) from public.appointments', { allowFail: true }), 'permission denied', 'anon appointments select denied');
    await expectError(async () => await asAnon(`select public.create_appointment('${clinicA}','${patA1}','${dentistNoLogin}',now(),now() + interval '15 minutes','X',null,false)`, { allowFail: true }), 'permission denied', 'anon create_appointment denied');
    await expectError(async () => await psqlRaw(`update public.appointment_history set action = 'tampered' where appointment_id = '${appt1}'`, { allowFail: true }), 'append-only', 'history update blocked even for owner');
    await expectError(async () => await psqlRaw(`delete from public.appointment_history where appointment_id = '${appt1}'`, { allowFail: true }), 'append-only', 'history delete blocked even for owner');
    pass('RLS, append-only history and RPC privileges verified');
  });

  await check('cross-clinic isolation for appointments, history and RPCs', async () => {
    await expectScalar(users.adminB, `select count(*) from public.appointments where clinic_id = '${clinicA}'`, 0, 'B admin cannot read clinic A appointments');
    await expectScalar(users.adminB, `select count(*) from public.appointment_history where appointment_id = '${appt1}'`, 0, 'B admin cannot read clinic A appointment history');
    await expectError(
      () => book(users.adminB, { clinicId: clinicA, patientId: patA1, dentistId: dentistNoLogin, start: '2026-12-29T03:30:00Z', end: '2026-12-29T04:00:00Z', allowFail: true }),
      'access to this clinic|does not belong',
      'B admin cannot create appointment in clinic A',
    );
    await expectError(
      () => asUser(users.adminB, `select (public.set_appointment_status('${appt4}','cancelled')).status`, { allowFail: true }),
      'not found|access',
      'B admin cannot modify clinic A appointment by UUID',
    );
    const apptB = firstLine((await book(users.adminB, { clinicId: clinicB, patientId: patB1, dentistId: dentistB, start: '2026-12-28T03:30:00Z', end: '2026-12-28T04:00:00Z' })).out);
    if (!apptB) throw new Error('clinic B could not book its own appointment');
    await expectScalar(users.adminA, `select count(*) from public.appointments where id = '${apptB}'`, 0, 'A admin cannot read clinic B appointment by UUID');
    pass('appointments are isolated per clinic');
  });

  await check('appointment schema: scheduled statuses, composite FKs, conflict index and no cancelled-conflict gap', async () => {
    const statuses = await one(`select string_agg(enumlabel, ',' order by enumsortorder) from pg_enum where enumtypid = 'public.appointment_status'::regtype`);
    if (statuses !== 'scheduled,completed,cancelled,no_show') throw new Error(`status enum mismatch: ${statuses}`);
    const cons = await one(`select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.appointments'::regclass and conname in ('appointments_patient_fkey','appointments_dentist_fkey','appointments_ends_after_start')`);
    if (cons !== 'appointments_dentist_fkey,appointments_ends_after_start,appointments_patient_fkey') throw new Error(`appointment constraints missing: ${cons}`);
    const idx = await one(`select string_agg(indexname, ',' order by indexname) from pg_indexes where schemaname = 'public' and tablename = 'appointments' and indexname in ('appointments_dentist_time_idx','appointments_clinic_start_idx','appointments_patient_idx')`);
    if (idx !== 'appointments_clinic_start_idx,appointments_dentist_time_idx,appointments_patient_idx') throw new Error(`appointment indexes missing: ${idx}`);
    pass('status enum, clinic-scoped FKs and scheduling indexes verified');
  });

  // ------------------------------------------------------- Function hardening
  console.log('▶ SECURITY DEFINER hardening');
  await check('every SECURITY DEFINER function in public pins search_path', async () => {
    const bad = await one(`select coalesce(string_agg(p.proname, ','), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef and (p.proconfig is null or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))`);
    if (bad) throw new Error(`unpinned: ${bad}`);
    pass('all SECURITY DEFINER functions set search_path');
  });
  await check('anon has no execute privilege on client-callable RPCs', async () => {
    const bad = await one(`select coalesce(string_agg(p.proname, ','), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('create_clinic','create_clinic_invitation','revoke_clinic_invitation','accept_clinic_invitation','update_clinic_member','get_my_clinic_role','is_clinic_member','is_clinic_admin','shares_clinic_with') and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('public', p.oid, 'execute'))`);
    // has_function_privilege('public', ...) is not a valid role; verify via ACL instead
    if (bad) throw new Error(`wrongly granted: ${bad}`);
    const loosened = await one(`select coalesce(string_agg(p.proname, ','), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('create_clinic','create_clinic_invitation','revoke_clinic_invitation','accept_clinic_invitation','update_clinic_member','get_my_clinic_role','is_clinic_member','is_clinic_admin','shares_clinic_with') and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0))`);
    if (loosened) throw new Error(`PUBLIC still granted on: ${loosened}`);
    pass('RPCs are granted only to authenticated, never PUBLIC/anon');
  });
  await check('all six core tables have RLS enabled', async () => {
    const missing = await one(`select coalesce(string_agg(relname, ','), '') from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ('clinics','profiles','clinic_members','clinic_invitations','dentists','audit_log') and not c.relrowsecurity`);
    if (missing) throw new Error(`RLS disabled on: ${missing}`);
    pass('RLS enabled on clinics, profiles, clinic_members, clinic_invitations, dentists, audit_log');
  });
  await check('no clinic tables lack RLS', async () => {
    const missing = await one(`select coalesce(string_agg(c.relname, ','), '') from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
    if (missing) throw new Error(`RLS disabled on: ${missing}`);
    pass('every table in public schema has RLS enabled');
  });
} finally {
  await db.close();
}

console.log(`\n${passed} checks passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.error(` - ${f}`);
  process.exit(1);
}
console.log('RLS verification suite: PASS');
