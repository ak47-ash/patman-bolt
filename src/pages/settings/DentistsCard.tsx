import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Badge, Button, Card, Field } from '../../components/ui';
import { errorMessage, isExpiredSessionError } from '../../lib/errors';
import { getSupabase } from '../../lib/supabase';
import type { Dentist, TeamMember } from '../../lib/types';

interface DentistForm {
  full_name: string;
  phone: string;
  email: string;
  registration_number: string;
  specialization: string;
  notes: string;
  user_id: string;
}

const EMPTY_FORM: DentistForm = {
  full_name: '',
  phone: '',
  email: '',
  registration_number: '',
  specialization: '',
  notes: '',
  user_id: '',
};

function nullIfEmpty(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formFromDentist(dentist: Dentist): DentistForm {
  return {
    full_name: dentist.full_name,
    phone: dentist.phone ?? '',
    email: dentist.email ?? '',
    registration_number: dentist.registration_number ?? '',
    specialization: dentist.specialization ?? '',
    notes: dentist.notes ?? '',
    user_id: dentist.user_id ?? '',
  };
}

/**
 * Dentist records are independent of user accounts: a record can exist before
 * the dentist has a login, and a login and a dentist record are never the same
 * thing. Administrators add, edit, deactivate and reactivate records; a
 * deactivated record is archived (keeps history, hidden from new bookings).
 */
export default function DentistsCard() {
  const sb = getSupabase();
  const { expireSession } = useAuth();
  const { clinic, role } = useClinic();
  const isAdmin = role === 'clinic_admin';
  const clinicId = clinic?.id ?? null;

  const [dentists, setDentists] = useState<Dentist[]>([]);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<DentistForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof DentistForm, string>>>({});
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!clinicId) return;
    setLoadError(null);
    const [dentistsRes, membersRes] = await Promise.all([
      sb
        .from('dentists')
        .select(
          'id, clinic_id, user_id, full_name, phone, email, registration_number, specialization, notes, archived_at, created_at, updated_at',
        )
        .eq('clinic_id', clinicId)
        .order('full_name', { ascending: true }),
      sb
        .from('clinic_members')
        .select(
          'id, clinic_id, user_id, role, status, can_view_clinical, can_override_conflicts, created_at, profiles (full_name, email)',
        )
        .eq('clinic_id', clinicId)
        .eq('status', 'active'),
    ]);

    if (dentistsRes.error || membersRes.error) {
      const firstError = dentistsRes.error ?? membersRes.error;
      if (isExpiredSessionError(firstError)) {
        await expireSession();
        return;
      }
      setLoadError(errorMessage(firstError, 'Unable to load dentists. Please try again.'));
      setLoading(false);
      return;
    }

    setDentists((dentistsRes.data ?? []) as unknown as Dentist[]);
    setMembers((membersRes.data ?? []) as unknown as TeamMember[]);
    setLoading(false);
  }, [sb, clinicId, expireSession]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  useEffect(() => {
    setShowForm(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFieldErrors({});
    setActionError(null);
  }, [clinicId]);

  if (!clinic) return null;

  const update = (key: keyof DentistForm, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFieldErrors({});
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFieldErrors({});
    setShowForm(true);
  };

  const openEdit = (dentist: Dentist) => {
    setEditingId(dentist.id);
    setForm(formFromDentist(dentist));
    setFormError(null);
    setFieldErrors({});
    setShowForm(true);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!isAdmin) return;
    setFormError(null);

    const errors: Partial<Record<keyof DentistForm, string>> = {};
    if (form.full_name.trim().length < 2) errors.full_name = 'Enter the dentist’s full name.';
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      errors.email = 'Enter a valid email address.';
    }
    if (form.phone.trim() && !/^[0-9+\-\s()]{6,20}$/.test(form.phone.trim())) {
      errors.phone = 'Enter a valid phone number.';
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    const payload = {
      user_id: form.user_id || null,
      full_name: form.full_name.trim(),
      phone: nullIfEmpty(form.phone),
      email: form.email.trim() ? form.email.trim().toLowerCase() : null,
      registration_number: nullIfEmpty(form.registration_number),
      specialization: nullIfEmpty(form.specialization),
      notes: nullIfEmpty(form.notes),
    };

    setSaving(true);
    const { error: saveError } = editingId
      ? await sb.from('dentists').update(payload).eq('id', editingId).eq('clinic_id', clinic.id)
      : await sb.from('dentists').insert({ clinic_id: clinic.id, ...payload });
    setSaving(false);

    if (saveError) {
      if (isExpiredSessionError(saveError)) {
        await expireSession();
        return;
      }
      if (saveError.code === '23505') {
        setFormError(
          saveError.message.toLowerCase().includes('registration')
            ? 'A dentist with this registration number already exists in this clinic.'
            : 'This login account is already linked to another dentist record in this clinic.',
        );
        return;
      }
      setFormError(errorMessage(saveError, 'Unable to save the dentist. Please try again.'));
      return;
    }

    closeForm();
    await load();
  };

  const setActive = async (dentist: Dentist, activate: boolean) => {
    setActionError(null);
    setBusyId(dentist.id);
    const { error: updateError } = await sb
      .from('dentists')
      .update({ archived_at: activate ? null : new Date().toISOString() })
      .eq('id', dentist.id)
      .eq('clinic_id', clinic.id);
    setBusyId(null);

    if (updateError) {
      if (isExpiredSessionError(updateError)) {
        await expireSession();
        return;
      }
      setActionError(
        errorMessage(
          updateError,
          activate
            ? 'Unable to reactivate the dentist. Please try again.'
            : 'Unable to deactivate the dentist. Please try again.',
        ),
      );
      return;
    }
    if (editingId === dentist.id && !activate) closeForm();
    await load();
  };

  const linkedUserIds = new Set(
    dentists
      .filter((d) => d.id !== editingId)
      .map((d) => d.user_id)
      .filter((id): id is string => Boolean(id)),
  );
  const linkableMembers = members.filter(
    (m) => m.role !== 'receptionist' && !linkedUserIds.has(m.user_id),
  );

  const memberById = new Map(members.map((m) => [m.user_id, m]));
  const displayMember = (userId: string | null) => {
    if (!userId) return null;
    const member = memberById.get(userId);
    if (!member) return 'Linked login account';
    return member.profiles?.full_name || member.profiles?.email || 'Linked login account';
  };

  const activeCount = dentists.filter((d) => !d.archived_at).length;

  return (
    <div className="stack">
      <Card
        title="Dentists"
        description="Practitioner records for this clinic. A dentist record can exist before the dentist has a login account."
        actions={
          isAdmin ? (
            <Button variant={showForm ? 'secondary' : 'primary'} size="sm" onClick={showForm ? closeForm : openCreate}>
              {showForm ? 'Cancel' : 'Add dentist'}
            </Button>
          ) : null
        }
      >
        <div className="stack">
          {!isAdmin ? (
            <Alert tone="info">Only clinic administrators can manage dentist records.</Alert>
          ) : null}
          {loadError ? (
            <Alert tone="error" onDismiss={() => setLoadError(null)}>
              {loadError}
            </Alert>
          ) : null}
          {actionError ? (
            <Alert tone="error" onDismiss={() => setActionError(null)}>
              {actionError}
            </Alert>
          ) : null}

          {isAdmin && showForm ? (
            <form className="stack subcard" onSubmit={onSubmit} noValidate>
              <h3 className="section-title">{editingId ? 'Edit dentist record' : 'New dentist record'}</h3>
              {formError ? (
                <Alert tone="error" onDismiss={() => setFormError(null)}>
                  {formError}
                </Alert>
              ) : null}
              <div className="form-grid">
                <Field label="Full name" htmlFor="den-name" required error={fieldErrors.full_name} className="span-2">
                  <input
                    id="den-name"
                    className="input"
                    value={form.full_name}
                    onChange={(e) => update('full_name', e.target.value)}
                    placeholder="Dr. Ananya Rao"
                  />
                </Field>
                <Field label="Phone" htmlFor="den-phone" error={fieldErrors.phone}>
                  <input
                    id="den-phone"
                    className="input"
                    value={form.phone}
                    onChange={(e) => update('phone', e.target.value)}
                    inputMode="tel"
                  />
                </Field>
                <Field label="Email" htmlFor="den-email" error={fieldErrors.email}>
                  <input
                    id="den-email"
                    className="input"
                    type="email"
                    value={form.email}
                    onChange={(e) => update('email', e.target.value)}
                  />
                </Field>
                <Field
                  label="Dental council registration no."
                  htmlFor="den-reg"
                  hint="Optional at MVP; must be unique within this clinic"
                >
                  <input
                    id="den-reg"
                    className="input"
                    value={form.registration_number}
                    onChange={(e) => update('registration_number', e.target.value)}
                  />
                </Field>
                <Field label="Specialization" htmlFor="den-spec">
                  <input
                    id="den-spec"
                    className="input"
                    value={form.specialization}
                    onChange={(e) => update('specialization', e.target.value)}
                    placeholder="e.g. Endodontics"
                  />
                </Field>
                <Field
                  label="Linked login account"
                  htmlFor="den-user"
                  hint="Optional — link a dentist or admin member who signs in"
                  className="span-2"
                >
                  <select
                    id="den-user"
                    className="select"
                    value={form.user_id}
                    onChange={(e) => update('user_id', e.target.value)}
                  >
                    <option value="">No linked account yet</option>
                    {linkableMembers.map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        {m.profiles?.full_name || m.profiles?.email || m.user_id}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Notes" htmlFor="den-notes" className="span-2">
                  <textarea
                    id="den-notes"
                    className="input textarea"
                    rows={2}
                    value={form.notes}
                    onChange={(e) => update('notes', e.target.value)}
                  />
                </Field>
              </div>
              <div className="row-end">
                <Button type="submit" loading={saving}>
                  {editingId ? 'Save changes' : 'Add dentist'}
                </Button>
              </div>
            </form>
          ) : null}

          {loading ? (
            <p className="muted">Loading dentists…</p>
          ) : dentists.length === 0 ? (
            <div className="empty-state">
              <p className="empty-title">No dentists yet</p>
              <p className="muted small">
                {isAdmin
                  ? 'Add the practitioners who see patients at this clinic.'
                  : 'A clinic administrator can add dentist records.'}
              </p>
            </div>
          ) : (
            <>
              <p className="muted small">
                {activeCount} active · {dentists.length - activeCount} inactive. Inactive dentists stay on
                historical appointments but cannot be selected for new bookings.
              </p>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Dentist</th>
                      <th>Registration</th>
                      <th>Specialization</th>
                      <th>Login account</th>
                      <th>Status</th>
                      {isAdmin ? <th aria-label="Actions" /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {dentists.map((dentist) => {
                      const active = !dentist.archived_at;
                      return (
                        <tr key={dentist.id} className={active ? undefined : 'muted-row'}>
                          <td>
                            <div className="cell-main">{dentist.full_name}</div>
                            <div className="cell-sub">
                              {[dentist.phone, dentist.email].filter(Boolean).join(' · ') || 'No contact details'}
                            </div>
                          </td>
                          <td>{dentist.registration_number ?? <span className="muted">—</span>}</td>
                          <td>{dentist.specialization ?? <span className="muted">—</span>}</td>
                          <td>
                            {dentist.user_id ? (
                              displayMember(dentist.user_id)
                            ) : (
                              <Badge tone="neutral">No login account</Badge>
                            )}
                          </td>
                          <td>
                            <Badge tone={active ? 'success' : 'neutral'}>{active ? 'Active' : 'Inactive'}</Badge>
                          </td>
                          {isAdmin ? (
                            <td className="cell-actions">
                              <Button variant="ghost" size="sm" onClick={() => openEdit(dentist)}>
                                Edit
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                loading={busyId === dentist.id}
                                onClick={() => setActive(dentist, !active)}
                              >
                                {active ? 'Deactivate' : 'Activate'}
                              </Button>
                            </td>
                          ) : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </Card>
    </div>
  );
}
