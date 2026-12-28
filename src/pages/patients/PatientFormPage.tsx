import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Button, Card, Field, Spinner } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import {
  CONTACT_PREFERENCE_OPTIONS,
  PATIENT_SEX_OPTIONS,
  computeAge,
  formatClinicDateTime,
  formatDateOnly,
  formatPhone,
  isUuid,
  isValidDateOnly,
  normalizeIndianPhone,
  todayDateOnly,
  type ContactPreference,
  type Patient,
  type PatientPhoneMatch,
  type PatientSex,
} from '../../lib/patients';
import { getSupabase } from '../../lib/supabase';

interface PatientFormValues {
  full_name: string;
  date_of_birth: string;
  sex: '' | PatientSex;
  phone: string;
  address: string;
  insured: boolean;
  contact_preference: ContactPreference;
  email: string;
}

type PatientFormErrors = Partial<
  Record<'full_name' | 'date_of_birth' | 'sex' | 'phone' | 'email' | 'address', string>
>;

interface PatientFormPageProps {
  mode: 'create' | 'edit';
}

const INITIAL_VALUES: PatientFormValues = {
  full_name: '',
  date_of_birth: '',
  sex: '',
  phone: '',
  address: '',
  insured: false,
  contact_preference: 'phone',
  email: '',
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function validatePatient(values: PatientFormValues, timezone: string): PatientFormErrors {
  const errors: PatientFormErrors = {};

  const name = values.full_name.trim();
  if (!name) {
    errors.full_name = 'Name is required.';
  } else if (name.length < 2) {
    errors.full_name = "Enter the patient's full name (at least 2 characters).";
  } else if (name.length > 120) {
    errors.full_name = 'Name must be 120 characters or fewer.';
  }

  if (!values.date_of_birth) {
    errors.date_of_birth = 'Date of birth is required.';
  } else if (!isValidDateOnly(values.date_of_birth)) {
    errors.date_of_birth = 'Enter a valid date of birth.';
  } else if (values.date_of_birth > todayDateOnly(timezone)) {
    errors.date_of_birth = 'Date of birth cannot be in the future.';
  } else {
    const age = computeAge(values.date_of_birth, timezone);
    if (age === null || age > 130) {
      errors.date_of_birth = 'Enter a valid date of birth.';
    }
  }

  if (!values.sex) {
    errors.sex = "Select the patient's sex.";
  }

  if (!values.phone.trim()) {
    errors.phone = 'Phone number is required.';
  } else {
    const phone = normalizeIndianPhone(values.phone);
    if (!phone.ok) errors.phone = phone.error;
  }

  const email = values.email.trim();
  if (values.contact_preference === 'email' && !email) {
    errors.email = 'Email is required when email is the contact preference.';
  } else if (email && !EMAIL_PATTERN.test(email)) {
    errors.email = 'Enter a valid email address.';
  } else if (email.length > 254) {
    errors.email = 'Email address is too long.';
  }

  if (values.address.trim().length > 500) {
    errors.address = 'Address must be 500 characters or fewer.';
  }

  return errors;
}

export default function PatientFormPage({ mode }: PatientFormPageProps) {
  const sb = getSupabase();
  const navigate = useNavigate();
  const { patientId } = useParams<{ patientId: string }>();
  const { clinic } = useClinic();
  const clinicId = clinic?.id ?? null;
  const { user } = useAuth();

  const timezone = clinic?.timezone ?? 'Asia/Kolkata';

  const [values, setValues] = useState<PatientFormValues>(INITIAL_VALUES);
  const [errors, setErrors] = useState<PatientFormErrors>({});
  const [validationAttempted, setValidationAttempted] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [patient, setPatient] = useState<Patient | null>(null);
  const [creatorLabel, setCreatorLabel] = useState<string>('Unknown user');
  const [loadingPatient, setLoadingPatient] = useState(mode === 'edit');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [phoneMatches, setPhoneMatches] = useState<PatientPhoneMatch[]>([]);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false);

  const phoneNormalization = normalizeIndianPhone(values.phone);
  const normalizedPhone = phoneNormalization.ok ? phoneNormalization.value : null;

  // Load the patient being edited (clinic-scoped query; RLS also enforces isolation).
  useEffect(() => {
    if (mode !== 'edit') return;
    if (!clinicId) return;
    if (!isUuid(patientId)) {
      setNotFound(true);
      setLoadingPatient(false);
      return;
    }

    let active = true;
    setLoadingPatient(true);
    setLoadError(null);
    setNotFound(false);

    const run = async () => {
      const { data, error } = await sb
        .from('patients')
        .select('*')
        .eq('id', patientId)
        .eq('clinic_id', clinicId)
        .maybeSingle();

      if (!active) return;

      if (error) {
        setLoadError(errorMessage(error, 'Unable to load this patient. Please try again.'));
        setLoadingPatient(false);
        return;
      }
      if (!data) {
        setPatient(null);
        setNotFound(true);
        setLoadingPatient(false);
        return;
      }

      const loaded = data as Patient;
      setPatient(loaded);
      setValues({
        full_name: loaded.full_name,
        date_of_birth: loaded.date_of_birth,
        sex: loaded.sex,
        phone: loaded.phone,
        address: loaded.address ?? '',
        insured: loaded.insured,
        contact_preference: loaded.contact_preference,
        email: loaded.email ?? '',
      });

      setCreatorLabel('Loading…');
      const profileRes = await sb
        .from('profiles')
        .select('full_name, email')
        .eq('user_id', loaded.created_by)
        .maybeSingle();
      if (!active) return;
      if (profileRes.data) {
        const profile = profileRes.data as { full_name?: string | null; email?: string | null };
        setCreatorLabel(profile.full_name?.trim() || profile.email || 'Unknown user');
      } else {
        setCreatorLabel('Unknown user');
      }
      setLoadingPatient(false);
    };

    void run();
    return () => {
      active = false;
    };
  }, [mode, clinicId, patientId, sb, reloadKey]);

  // Warn about existing patients with the same phone number in this clinic.
  useEffect(() => {
    if (!clinicId || !normalizedPhone) {
      setPhoneMatches([]);
      setDuplicateConfirmed(false);
      setDuplicateError(null);
      setCheckingDuplicates(false);
      return;
    }

    let active = true;
    setCheckingDuplicates(true);
    const handle = window.setTimeout(async () => {
      const { data, error } = await sb.rpc('find_patient_phone_matches', {
        p_clinic_id: clinicId,
        p_phone: normalizedPhone,
        p_exclude_patient_id: mode === 'edit' && patientId ? patientId : null,
      });

      if (!active) return;
      setCheckingDuplicates(false);
      if (error) {
        setPhoneMatches([]);
        setDuplicateError(errorMessage(error, 'Could not check for duplicate phone numbers.'));
        return;
      }
      setDuplicateError(null);
      setPhoneMatches((data ?? []) as PatientPhoneMatch[]);
      setDuplicateConfirmed(false);
    }, 350);

    return () => {
      active = false;
      window.clearTimeout(handle);
    };
  }, [sb, clinicId, normalizedPhone, mode, patientId]);

  function updateValue<K extends keyof PatientFormValues>(key: K, value: PatientFormValues[K]) {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key as keyof PatientFormErrors];
      return next;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!clinicId || saving) return;

    setValidationAttempted(true);
    const nextErrors = validatePatient(values, timezone);
    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0) return;

    const phone = normalizeIndianPhone(values.phone);
    if (!phone.ok) return;
    const email = values.email.trim();
    const address = values.address.trim();

    setSaving(true);
    try {
      // Re-check duplicates at save time so the confirmation reflects current data.
      const { data: matchData, error: matchError } = await sb.rpc('find_patient_phone_matches', {
        p_clinic_id: clinicId,
        p_phone: phone.value,
        p_exclude_patient_id: mode === 'edit' && patientId ? patientId : null,
      });

      if (matchError) {
        setFormError(
          errorMessage(matchError, 'Could not check for duplicate phone numbers. Please try again.'),
        );
        return;
      }

      const matches = (matchData ?? []) as PatientPhoneMatch[];
      setPhoneMatches(matches);
      if (matches.length > 0 && !duplicateConfirmed) {
        setFormError(
          'A patient with this phone number already exists in this clinic. Review the duplicate warning and tick the confirmation box before saving.',
        );
        return;
      }

      const payload = {
        full_name: values.full_name.trim(),
        date_of_birth: values.date_of_birth,
        sex: values.sex as PatientSex,
        phone: phone.value,
        email: email || null,
        address: address || null,
        insured: values.insured,
        contact_preference: values.contact_preference,
      };

      if (mode === 'create') {
        const { data, error } = await sb
          .from('patients')
          .insert({ ...payload, clinic_id: clinicId })
          .select('id')
          .single();

        if (error) {
          setFormError(errorMessage(error, 'Unable to register the patient. Please try again.'));
          return;
        }
        const created = data as { id: string };
        navigate(`/patients/${created.id}`, {
          replace: true,
          state: { flash: 'Patient registered successfully.' },
        });
      } else {
        if (!patientId) return;
        const { data, error } = await sb
          .from('patients')
          .update(payload)
          .eq('id', patientId)
          .eq('clinic_id', clinicId)
          .select('id')
          .single();

        if (error) {
          setFormError(errorMessage(error, 'Unable to update the patient. Please try again.'));
          return;
        }
        const updated = data as { id: string } | null;
        if (!updated) {
          setFormError(
            'This patient could not be found in the current clinic or you do not have permission to edit it.',
          );
          return;
        }
        navigate(`/patients/${patientId}`, {
          replace: true,
          state: { flash: 'Patient details updated.' },
        });
      }
    } catch (error) {
      setFormError(errorMessage(error, 'Unable to save the patient. Please try again.'));
    } finally {
      setSaving(false);
    }
  }

  if (mode === 'edit' && loadingPatient) {
    return (
      <div className="page">
        <div className="loader-inline" style={{ padding: '40px 0' }}>
          <Spinner large />
          <span>Loading patient…</span>
        </div>
      </div>
    );
  }

  if (mode === 'edit' && notFound) {
    return (
      <div className="page">
        <header className="page-header">
          <div>
            <h1>Edit patient</h1>
            <p>Patient record</p>
          </div>
        </header>
        <Card>
          <Alert tone="error">
            This patient was not found in the current clinic, or you do not have access to it.
          </Alert>
          <div style={{ marginTop: 14 }}>
            <Link to="/patients" className="btn btn-secondary">
              Back to patients
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  if (mode === 'edit' && loadError) {
    return (
      <div className="page">
        <header className="page-header">
          <div>
            <h1>Edit patient</h1>
            <p>Patient record</p>
          </div>
        </header>
        <Card>
          <Alert tone="error" onDismiss={() => setLoadError(null)}>
            {loadError}
          </Alert>
          <div className="row" style={{ marginTop: 14, gap: 10 }}>
            <Button variant="secondary" onClick={() => setReloadKey((key) => key + 1)}>
              Try again
            </Button>
            <Link to="/patients" className="btn btn-secondary">
              Back to patients
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  if (mode === 'edit' && patient?.archived_at) {
    return (
      <div className="page">
        <header className="page-header">
          <div>
            <div className="patient-heading">
              <h1>{patient.full_name}</h1>
              <span className="badge badge-warning">Archived</span>
            </div>
            <p>Archived patients cannot be edited.</p>
          </div>
        </header>
        <Card>
          <Alert tone="warning">
            This patient was archived on {formatClinicDateTime(patient.archived_at, timezone)} and the
            record is retained for audit and historical reference. It can no longer be edited.
          </Alert>
          <div style={{ marginTop: 14 }}>
            <Link to={`/patients/${patient.id}`} className="btn btn-secondary">
              View patient record
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const userFullName =
    typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name.trim() : '';
  const currentUserLabel = userFullName || user?.email || 'You';

  const sectionTwo = patient
    ? {
        patientId: patient.patient_code,
        registrationDate: formatClinicDateTime(patient.created_at, timezone),
        createdBy: creatorLabel,
        lastUpdated: formatClinicDateTime(patient.updated_at, timezone),
      }
    : {
        patientId: 'Generated automatically after saving',
        registrationDate: 'Set automatically on save',
        createdBy: currentUserLabel,
        lastUpdated: '—',
      };

  const errorCount = Object.keys(errors).length;

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <div className="patient-heading">
            <h1>{mode === 'create' ? 'Register patient' : 'Edit patient'}</h1>
            {patient ? <span className="copy-pill">{patient.patient_code}</span> : null}
          </div>
          <p>
            {mode === 'create'
              ? 'Add a new patient to the clinic register.'
              : 'Update the patient information below.'}
          </p>
        </div>
      </header>

      <form className="form-stack" onSubmit={handleSubmit} noValidate>
        {formError ? (
          <Alert tone="error" onDismiss={() => setFormError(null)}>
            {formError}
          </Alert>
        ) : null}
        {validationAttempted && errorCount > 0 ? (
          <Alert tone="error">
            Please fix the highlighted field{errorCount === 1 ? '' : 's'} below before saving.
          </Alert>
        ) : null}

        <Card title="Section 1 · Patient information" description="Required fields are marked with *.">
          <div className="form-grid">
            <Field label="Name" htmlFor="patient-name" required error={errors.full_name} className="span-2">
              <input
                id="patient-name"
                name="full_name"
                className="input"
                type="text"
                value={values.full_name}
                onChange={(event) => updateValue('full_name', event.target.value)}
                autoComplete="off"
                maxLength={120}
                placeholder="Patient's full name"
                aria-invalid={errors.full_name ? true : undefined}
              />
            </Field>

            <Field
              label="Date of birth"
              htmlFor="patient-dob"
              required
              error={errors.date_of_birth}
              hint="Age is calculated automatically from date of birth."
            >
              <input
                id="patient-dob"
                name="date_of_birth"
                className="input"
                type="date"
                value={values.date_of_birth}
                onChange={(event) => updateValue('date_of_birth', event.target.value)}
                max={todayDateOnly(timezone)}
                aria-invalid={errors.date_of_birth ? true : undefined}
              />
            </Field>

            <Field label="Sex" htmlFor="patient-sex" required error={errors.sex}>
              <select
                id="patient-sex"
                name="sex"
                className="select"
                value={values.sex}
                onChange={(event) => updateValue('sex', event.target.value as '' | PatientSex)}
                aria-invalid={errors.sex ? true : undefined}
              >
                <option value="">Select sex</option>
                {PATIENT_SEX_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>

            <Field
              label="Phone"
              htmlFor="patient-phone"
              required
              error={errors.phone}
              hint="Enter the 10-digit Indian mobile number; +91 is added automatically."
            >
              <input
                id="patient-phone"
                name="phone"
                className="input"
                type="tel"
                value={values.phone}
                onChange={(event) => updateValue('phone', event.target.value)}
                autoComplete="off"
                inputMode="tel"
                placeholder="+91 98765 43210"
                aria-invalid={errors.phone ? true : undefined}
              />
            </Field>

            <Field
              label="Contact preference"
              htmlFor="patient-contact-preference"
              required
              error={errors.sex ? undefined : undefined}
              hint="Email is required when email is the preferred contact method."
            >
              <select
                id="patient-contact-preference"
                name="contact_preference"
                className="select"
                value={values.contact_preference}
                onChange={(event) =>
                  updateValue('contact_preference', event.target.value as ContactPreference)
                }
              >
                {CONTACT_PREFERENCE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>

            <Field
              label="Email"
              htmlFor="patient-email"
              required={values.contact_preference === 'email'}
              error={errors.email}
              hint={
                values.contact_preference === 'email'
                  ? 'Required because email is the selected contact preference.'
                  : 'Optional when phone is the contact preference.'
              }
              className="span-2"
            >
              <input
                id="patient-email"
                name="email"
                className="input"
                type="email"
                value={values.email}
                onChange={(event) => updateValue('email', event.target.value)}
                autoComplete="off"
                placeholder="patient@example.com"
                aria-invalid={errors.email ? true : undefined}
              />
            </Field>

            <Field label="Address" htmlFor="patient-address" error={errors.address} className="span-2">
              <textarea
                id="patient-address"
                name="address"
                className="textarea"
                rows={3}
                value={values.address}
                onChange={(event) => updateValue('address', event.target.value)}
                maxLength={500}
                placeholder="House / street, area, city, state, PIN code"
              />
            </Field>

            <Field
              label="Insured"
              htmlFor="patient-insured-no"
              hint="Does the patient have dental or medical insurance?"
            >
              <div className="segmented" role="group" aria-label="Insured">
                <button
                  id="patient-insured-no"
                  type="button"
                  className={!values.insured ? 'active' : ''}
                  aria-pressed={!values.insured}
                  onClick={() => updateValue('insured', false)}
                >
                  No
                </button>
                <button
                  id="patient-insured-yes"
                  type="button"
                  className={values.insured ? 'active' : ''}
                  aria-pressed={values.insured}
                  onClick={() => updateValue('insured', true)}
                >
                  Yes
                </button>
              </div>
            </Field>

          </div>

          {checkingDuplicates ? (
            <p className="subtle" style={{ marginTop: 12 }}>
              Checking for existing patients with this phone number…
            </p>
          ) : null}

          {duplicateError ? (
            <div style={{ marginTop: 12 }}>
              <Alert tone="error">{duplicateError}</Alert>
            </div>
          ) : null}

          {phoneMatches.length > 0 ? (
            <div style={{ marginTop: 14 }}>
              <Alert tone="warning">
                <strong>Possible duplicate patient</strong>
                <p style={{ marginTop: 4 }}>
                  A patient with this phone number already exists in {clinic?.name ?? 'this clinic'}:
                </p>
                <ul className="dup-list">
                  {phoneMatches.map((match) => {
                    const matchAge = computeAge(match.date_of_birth, timezone);
                    return (
                      <li key={match.id}>
                        <strong>{match.patient_code}</strong> · {match.full_name} ·{' '}
                        {matchAge === null ? '—' : `${matchAge} yrs`} · {formatPhone(match.phone)}
                      </li>
                    );
                  })}
                </ul>
                <label className="check-inline" htmlFor="duplicate-confirm">
                  <input
                    id="duplicate-confirm"
                    type="checkbox"
                    checked={duplicateConfirmed}
                    onChange={(event) => setDuplicateConfirmed(event.target.checked)}
                  />
                  {mode === 'create'
                    ? 'This is a different patient — register with this phone number anyway.'
                    : 'I have reviewed this match and want to save this phone number anyway.'}
                </label>
              </Alert>
            </div>
          ) : null}
        </Card>

        <Card
          title="Section 2 · Additional information"
          description="Maintained automatically by the clinic system."
        >
          <dl className="detail-list">
            <div className="detail-row">
              <dt>Patient ID</dt>
              <dd>
                {patient ? <span className="mono">{sectionTwo.patientId}</span> : <span className="muted">{sectionTwo.patientId}</span>}
              </dd>
            </div>
            <div className="detail-row">
              <dt>Registration date</dt>
              <dd className={patient ? '' : 'empty'}>{sectionTwo.registrationDate}</dd>
            </div>
            <div className="detail-row">
              <dt>Created by</dt>
              <dd>{sectionTwo.createdBy}</dd>
            </div>
            <div className="detail-row">
              <dt>Last updated date</dt>
              <dd className={patient ? '' : 'empty'}>
                {patient ? formatClinicDateTime(patient.updated_at, timezone) : sectionTwo.lastUpdated}
              </dd>
            </div>
            {patient && mode === 'edit' ? (
              <div className="detail-row">
                <dt>Date of birth</dt>
                <dd>
                  {formatDateOnly(patient.date_of_birth)} (Age: {computeAge(patient.date_of_birth, timezone) ?? '—'})
                </dd>
              </div>
            ) : null}
          </dl>
        </Card>

        <div className="row-end">
          <Link
            to={mode === 'edit' && patientId ? `/patients/${patientId}` : '/patients'}
            className="btn btn-secondary"
          >
            Cancel
          </Link>
          <Button type="submit" loading={saving}>
            {mode === 'create' ? 'Register patient' : 'Save changes'}
          </Button>
        </div>
      </form>
    </div>
  );
}
