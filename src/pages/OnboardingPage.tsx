import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { useClinic } from '../clinic/ClinicProvider';
import Icon from '../components/Icon';
import { Alert, Button, Field } from '../components/ui';
import { errorMessage, isExpiredSessionError } from '../lib/errors';
import { CURRENCY_OPTIONS, TIMEZONE_OPTIONS } from '../lib/permissions';
import { getSupabase } from '../lib/supabase';
import type { Clinic } from '../lib/types';

interface FormState {
  name: string;
  phone: string;
  email: string;
  city: string;
  state: string;
  timezone: string;
  currency: string;
}

/**
 * First-clinic onboarding. The database RPC `create_clinic` creates the clinic
 * and makes the calling user its first clinic_admin (server-side enforcement —
 * users cannot assign themselves privileges directly).
 */
export default function OnboardingPage() {
  const sb = getSupabase();
  const navigate = useNavigate();
  const { user, expireSession } = useAuth();
  const { refresh, setActiveClinic, memberships } = useClinic();

  const [form, setForm] = useState<FormState>({
    name: '',
    phone: '',
    email: '',
    city: '',
    state: '',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  });
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const update = (key: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    const nextErrors: Partial<Record<keyof FormState, string>> = {};
    if (form.name.trim().length < 2) nextErrors.name = 'Clinic name must be at least 2 characters.';
    if (form.phone.trim() && !/^[0-9+\-\s()]{6,20}$/.test(form.phone.trim())) {
      nextErrors.phone = 'Enter a valid phone number.';
    }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      nextErrors.email = 'Enter a valid email address.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    const { data, error: rpcError } = await sb.rpc('create_clinic', {
      p_name: form.name.trim(),
      p_phone: form.phone.trim() || null,
      p_email: form.email.trim().toLowerCase() || null,
      p_city: form.city.trim() || null,
      p_state: form.state.trim() || null,
      p_timezone: form.timezone,
      p_currency: form.currency,
    });
    setSubmitting(false);

    if (rpcError) {
      if (isExpiredSessionError(rpcError)) {
        await expireSession();
        return;
      }
      setError(errorMessage(rpcError, 'Unable to create the clinic. Please try again.'));
      return;
    }

    const created = data as unknown as Clinic | null;
    await refresh();
    if (created?.id) setActiveClinic(created.id);
    navigate('/', { replace: true });
  };

  return (
    <div className="standalone-layout">
      <div className="standalone-panel stack">
        <div className="brand-row">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="tooth" size={20} />
          </span>
          <span className="brand-name">Patman</span>
        </div>

        <div className="stack stack-sm">
          <h1 className="auth-title">Create your clinic</h1>
          <p className="muted">
            {memberships.length === 0
              ? 'Set up your clinic workspace. You will be its clinic administrator and can invite dentists and receptionists afterwards.'
              : 'Create another clinic workspace. You will be its clinic administrator.'}
          </p>
        </div>

        {error ? (
          <Alert tone="error" onDismiss={() => setError(null)}>
            {error}
          </Alert>
        ) : null}

        <div className="card">
          <div className="card-body">
            <form className="stack" onSubmit={onSubmit} noValidate>
              <div className="form-grid">
                <Field label="Clinic name" htmlFor="onb-name" required error={errors.name} className="span-2">
                  <input
                    id="onb-name"
                    className="input"
                    value={form.name}
                    onChange={(e) => update('name', e.target.value)}
                    placeholder="e.g. Smile Dental Care"
                    autoComplete="organization"
                  />
                </Field>
                <Field label="Clinic phone" htmlFor="onb-phone" error={errors.phone}>
                  <input
                    id="onb-phone"
                    className="input"
                    value={form.phone}
                    onChange={(e) => update('phone', e.target.value)}
                    inputMode="tel"
                    placeholder="+91 98765 43210"
                  />
                </Field>
                <Field label="Clinic email" htmlFor="onb-email" error={errors.email}>
                  <input
                    id="onb-email"
                    className="input"
                    type="email"
                    value={form.email}
                    onChange={(e) => update('email', e.target.value)}
                    placeholder="reception@clinic.in"
                  />
                </Field>
                <Field label="City" htmlFor="onb-city">
                  <input
                    id="onb-city"
                    className="input"
                    value={form.city}
                    onChange={(e) => update('city', e.target.value)}
                  />
                </Field>
                <Field label="State" htmlFor="onb-state">
                  <input
                    id="onb-state"
                    className="input"
                    value={form.state}
                    onChange={(e) => update('state', e.target.value)}
                  />
                </Field>
                <Field label="Timezone" htmlFor="onb-tz" hint="Defaults to Asia/Kolkata for Indian clinics">
                  <select
                    id="onb-tz"
                    className="select"
                    value={form.timezone}
                    onChange={(e) => update('timezone', e.target.value)}
                  >
                    {TIMEZONE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Currency" htmlFor="onb-currency" hint="Defaults to INR">
                  <select
                    id="onb-currency"
                    className="select"
                    value={form.currency}
                    onChange={(e) => update('currency', e.target.value)}
                  >
                    {CURRENCY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="row-between">
                <span className="muted small">
                  Signed in as <strong>{user?.email ?? '—'}</strong>
                </span>
                <Button type="submit" loading={submitting}>
                  Create clinic
                </Button>
              </div>
            </form>
          </div>
        </div>

        <p className="fineprint">
          Your clinic's data is isolated from every other clinic by database Row Level Security.
          Address and billing preferences can be completed later in Settings.
        </p>
      </div>
    </div>
  );
}
