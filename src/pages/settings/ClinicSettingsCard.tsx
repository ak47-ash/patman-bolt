import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Button, Card, Field } from '../../components/ui';
import { errorMessage, isExpiredSessionError } from '../../lib/errors';
import { getSupabase } from '../../lib/supabase';
import { CURRENCY_OPTIONS, TIMEZONE_OPTIONS } from '../../lib/permissions';
import type { Clinic } from '../../lib/types';

interface FormState {
  name: string;
  phone: string;
  email: string;
  address_line1: string;
  address_line2: string;
  city: string;
  state: string;
  pincode: string;
  timezone: string;
  currency: string;
}

function toForm(clinic: Clinic): FormState {
  return {
    name: clinic.name ?? '',
    phone: clinic.phone ?? '',
    email: clinic.email ?? '',
    address_line1: clinic.address_line1 ?? '',
    address_line2: clinic.address_line2 ?? '',
    city: clinic.city ?? '',
    state: clinic.state ?? '',
    pincode: clinic.pincode ?? '',
    timezone: clinic.timezone ?? 'Asia/Kolkata',
    currency: clinic.currency ?? 'INR',
  };
}

function nullIfEmpty(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function validate(form: FormState): Partial<Record<keyof FormState, string>> {
  const errors: Partial<Record<keyof FormState, string>> = {};
  const name = form.name.trim();
  if (name.length < 2) errors.name = 'Clinic name must be at least 2 characters.';
  if (name.length > 120) errors.name = 'Clinic name must be 120 characters or fewer.';
  if (form.phone.trim() && !/^[0-9+\-\s()]{6,20}$/.test(form.phone.trim())) {
    errors.phone = 'Enter a valid phone number.';
  }
  if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
    errors.email = 'Enter a valid email address.';
  }
  if (form.pincode.trim() && !/^[1-9][0-9]{5}$/.test(form.pincode.trim())) {
    errors.pincode = 'PIN code must be 6 digits.';
  }
  return errors;
}

/**
 * Clinic details form. Editable only by a clinic administrator — enforced by
 * Supabase RLS (clinics_update_admin) as well as this UI state.
 */
export default function ClinicSettingsCard() {
  const sb = getSupabase();
  const { expireSession } = useAuth();
  const { clinic, role, updateClinicLocal } = useClinic();
  const isAdmin = role === 'clinic_admin';

  const [form, setForm] = useState<FormState>(() => (clinic ? toForm(clinic) : toEmpty()));
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const clinicId = clinic?.id ?? null;

  useEffect(() => {
    if (clinic) setForm(toForm(clinic));
    setErrors({});
    setError(null);
    setSaved(false);
  }, [clinicId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!clinic) return null;

  const update = (key: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setSaved(false);
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!isAdmin) return;
    setSaved(false);
    const nextErrors = validate(form);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    setError(null);
    const { data, error: updateError } = await sb
      .from('clinics')
      .update({
        name: form.name.trim(),
        phone: nullIfEmpty(form.phone),
        email: nullIfEmpty(form.email.toLowerCase()),
        address_line1: nullIfEmpty(form.address_line1),
        address_line2: nullIfEmpty(form.address_line2),
        city: nullIfEmpty(form.city),
        state: nullIfEmpty(form.state),
        pincode: nullIfEmpty(form.pincode),
        timezone: form.timezone,
        currency: form.currency,
      })
      .eq('id', clinic.id)
      .select(
        'id, name, slug, phone, email, address_line1, address_line2, city, state, pincode, country, timezone, currency, gstin, invoice_prefix, created_at, updated_at',
      )
      .single();
    setSaving(false);

    if (updateError) {
      if (isExpiredSessionError(updateError)) {
        await expireSession();
        return;
      }
      setError(errorMessage(updateError, 'Unable to save clinic settings. Please try again.'));
      return;
    }
    if (data) {
      updateClinicLocal(data as Clinic);
      setSaved(true);
    }
  };

  const disabled = !isAdmin || saving;

  return (
    <Card
      title="Clinic details"
      description="Shown across the app and on bills and clinical documents in later modules."
    >
      <form className="stack" onSubmit={onSubmit} noValidate>
        {!isAdmin ? (
          <Alert tone="info">
            Only clinic administrators can change clinic settings. You can view them here.
          </Alert>
        ) : null}
        {error ? (
          <Alert tone="error" onDismiss={() => setError(null)}>
            {error}
          </Alert>
        ) : null}
        {saved ? <Alert tone="success">Clinic settings saved.</Alert> : null}

        <div className="form-grid">
          <Field label="Clinic name" htmlFor="clinic-name" required error={errors.name} className="span-2">
            <input
              id="clinic-name"
              className="input"
              value={form.name}
              onChange={(e) => update('name', e.target.value)}
              disabled={disabled}
              autoComplete="organization"
            />
          </Field>
          <Field label="Phone" htmlFor="clinic-phone" error={errors.phone}>
            <input
              id="clinic-phone"
              className="input"
              value={form.phone}
              onChange={(e) => update('phone', e.target.value)}
              disabled={disabled}
              inputMode="tel"
              placeholder="+91 98765 43210"
            />
          </Field>
          <Field label="Email" htmlFor="clinic-email" error={errors.email}>
            <input
              id="clinic-email"
              className="input"
              type="email"
              value={form.email}
              onChange={(e) => update('email', e.target.value)}
              disabled={disabled}
              placeholder="reception@clinic.in"
            />
          </Field>
          <Field label="Address line 1" htmlFor="clinic-addr1" className="span-2">
            <input
              id="clinic-addr1"
              className="input"
              value={form.address_line1}
              onChange={(e) => update('address_line1', e.target.value)}
              disabled={disabled}
              placeholder="Building, street"
            />
          </Field>
          <Field label="Address line 2" htmlFor="clinic-addr2" className="span-2">
            <input
              id="clinic-addr2"
              className="input"
              value={form.address_line2}
              onChange={(e) => update('address_line2', e.target.value)}
              disabled={disabled}
              placeholder="Area, landmark (optional)"
            />
          </Field>
          <Field label="City" htmlFor="clinic-city">
            <input
              id="clinic-city"
              className="input"
              value={form.city}
              onChange={(e) => update('city', e.target.value)}
              disabled={disabled}
            />
          </Field>
          <Field label="State" htmlFor="clinic-state">
            <input
              id="clinic-state"
              className="input"
              value={form.state}
              onChange={(e) => update('state', e.target.value)}
              disabled={disabled}
            />
          </Field>
          <Field label="PIN code" htmlFor="clinic-pincode" error={errors.pincode} hint="6-digit Indian postal code">
            <input
              id="clinic-pincode"
              className="input"
              value={form.pincode}
              onChange={(e) => update('pincode', e.target.value)}
              disabled={disabled}
              inputMode="numeric"
              maxLength={6}
            />
          </Field>
          <Field label="Timezone" htmlFor="clinic-tz" hint="Default for appointments and timestamps in this clinic">
            <select
              id="clinic-tz"
              className="select"
              value={form.timezone}
              onChange={(e) => update('timezone', e.target.value)}
              disabled={disabled}
            >
              {TIMEZONE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Currency" htmlFor="clinic-currency" hint="Used for all billing in this clinic">
            <select
              id="clinic-currency"
              className="select"
              value={form.currency}
              onChange={(e) => update('currency', e.target.value)}
              disabled={disabled}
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
            Clinic ID <code className="mono">{clinic.id}</code>
          </span>
          {isAdmin ? (
            <Button type="submit" loading={saving}>
              Save changes
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}

function toEmpty(): FormState {
  return {
    name: '',
    phone: '',
    email: '',
    address_line1: '',
    address_line2: '',
    city: '',
    state: '',
    pincode: '',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  };
}
