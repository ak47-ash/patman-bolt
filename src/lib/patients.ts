/**
 * Shared patient types, option lists and formatting/validation helpers for the
 * Chunk 2 patient registration module. Age is always derived from the mandatory
 * date_of_birth (as agreed in the approved architecture plan); the patients
 * table stores no age column.
 */

export type PatientSex = 'male' | 'female' | 'other' | 'prefer_not_to_say';
export type ContactPreference = 'email' | 'phone';

export interface Patient {
  id: string;
  clinic_id: string;
  patient_number: number;
  patient_code: string;
  full_name: string;
  date_of_birth: string;
  sex: PatientSex;
  phone: string;
  email: string | null;
  address: string | null;
  insured: boolean;
  contact_preference: ContactPreference;
  archived_at: string | null;
  archived_by: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

/** Columns needed by the patient list (kept narrow for snappy pagination). */
export interface PatientListRow {
  id: string;
  patient_code: string;
  full_name: string;
  date_of_birth: string;
  sex: PatientSex;
  phone: string;
  insured: boolean;
  created_at: string;
}

/** Result of the duplicate-phone lookup RPC. */
export interface PatientPhoneMatch {
  id: string;
  patient_code: string;
  full_name: string;
  phone: string;
  date_of_birth: string;
}

export const PATIENTS_PAGE_SIZE = 10;

export const PATIENT_SEX_OPTIONS: ReadonlyArray<{ value: PatientSex; label: string }> = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
  { value: 'prefer_not_to_say', label: 'Prefer not to say' },
];

export const CONTACT_PREFERENCE_OPTIONS: ReadonlyArray<{ value: ContactPreference; label: string }> = [
  { value: 'phone', label: 'Phone' },
  { value: 'email', label: 'Email' },
];

export function sexLabel(sex: PatientSex | string): string {
  return PATIENT_SEX_OPTIONS.find((option) => option.value === sex)?.label ?? sex;
}

export function contactPreferenceLabel(preference: ContactPreference | string): string {
  return CONTACT_PREFERENCE_OPTIONS.find((option) => option.value === preference)?.label ?? preference;
}

/** Returns the stored form (+91XXXXXXXXXX) or a validation error. */
export function normalizeIndianPhone(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const digits = raw.replace(/\D/g, '');
  let local = digits;

  if (local.length === 11 && local.startsWith('0')) {
    local = local.slice(1);
  } else if (local.length === 12 && local.startsWith('91')) {
    local = local.slice(2);
  }

  if (local.length === 10 && /^[6-9]\d{9}$/.test(local)) {
    return { ok: true, value: `+91${local}` };
  }

  return {
    ok: false,
    error: 'Enter a valid 10-digit Indian mobile number, for example +91 98765 43210.',
  };
}

/** Extracts digits from a phone search term so it can match the stored +91 format. */
export function normalizePhoneSearch(raw: string): string {
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  return digits;
}

export function ilikePattern(raw: string): string {
  const escaped = raw.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
  return `%${escaped}%`;
}

export function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/** Today's calendar date (YYYY-MM-DD) in the clinic timezone. */
export function todayDateOnly(timeZone = 'Asia/Kolkata', now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${value('year')}-${value('month')}-${value('day')}`;
  } catch {
    return todayDateOnly('Asia/Kolkata', now);
  }
}

/** Whole years as of today in the clinic timezone; null for invalid/future dates. */
export function computeAge(
  dateOfBirth: string,
  timeZone = 'Asia/Kolkata',
  now: Date = new Date(),
): number | null {
  if (!isValidDateOnly(dateOfBirth)) return null;
  const [year, month, day] = dateOfBirth.split('-').map(Number);
  const [todayYear, todayMonth, todayDay] = todayDateOnly(timeZone, now).split('-').map(Number);
  let age = todayYear - year;
  if (todayMonth < month || (todayMonth === month && todayDay < day)) {
    age -= 1;
  }
  return age >= 0 ? age : null;
}

function safeTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-IN', { timeZone }).format(new Date());
    return timeZone;
  } catch {
    return 'Asia/Kolkata';
  }
}

export function formatPhone(phone: string): string {
  const match = /^\+91(\d{5})(\d{5})$/.exec(phone);
  return match ? `+91 ${match[1]} ${match[2]}` : phone;
}

/** Formats a YYYY-MM-DD date without any timezone shift. */
export function formatDateOnly(value: string | null | undefined): string {
  if (!value || !isValidDateOnly(value)) return '—';
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function formatClinicDate(value: string | null | undefined, timeZone: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: safeTimeZone(timeZone),
  }).format(date);
}

export function formatClinicDateTime(value: string | null | undefined, timeZone: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: safeTimeZone(timeZone),
  }).format(date);
}

export function isUuid(value: string | undefined): value is string {
  return !!value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
