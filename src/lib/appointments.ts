/**
 * Shared types and helpers for the Chunk 3 dentist scheduling module.
 *
 * Appointments are stored as timezone-aware UTC timestamps (starts_at /
 * ends_at). All date/time entry and display uses the clinic's configured
 * timezone (default Asia/Kolkata); "date only" strings are YYYY-MM-DD in the
 * clinic timezone.
 */

export type AppointmentStatus = 'scheduled' | 'completed' | 'cancelled' | 'no_show';

export const APPOINTMENT_STATUS_OPTIONS: ReadonlyArray<{ value: AppointmentStatus; label: string }> = [
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'no_show', label: 'No-show' },
];

export function appointmentStatusLabel(status: string): string {
  return APPOINTMENT_STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status;
}

export const APPOINTMENT_TYPE_SUGGESTIONS: ReadonlyArray<string> = [
  'Consultation',
  'Scaling & Polishing',
  'Filling / Restoration',
  'Root Canal Treatment',
  'Tooth Extraction',
  'Crown & Bridge',
  'Orthodontic Adjustment',
  'Dental Implant',
  'Pediatric Dentistry',
  'Follow-up',
];

export interface Appointment {
  id: string;
  clinic_id: string;
  patient_id: string;
  patient_name: string;
  patient_code: string;
  patient_phone: string | null;
  dentist_id: string;
  dentist_name: string;
  starts_at: string;
  ends_at: string;
  appointment_type: string;
  notes: string | null;
  status: AppointmentStatus;
  conflict_override: boolean;
  conflict_override_by: string | null;
  conflict_override_by_name?: string | null;
  conflict_override_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
}

export interface AppointmentConflict {
  appointment_id: string;
  patient_id: string;
  patient_name: string;
  patient_code: string;
  starts_at: string;
  ends_at: string;
  appointment_type: string;
  status: string;
  dentist_name: string;
  conflict_override: boolean;
}

export interface PatientAppointmentConflict {
  appointment_id: string;
  patient_id: string;
  patient_name: string;
  patient_code: string;
  dentist_id: string;
  dentist_name: string;
  starts_at: string;
  ends_at: string;
  appointment_type: string;
  status: string;
  conflict_override: boolean;
}

export interface AppointmentHistoryEntry {
  id: number;
  appointment_id: string;
  action: string;
  changes: Record<string, unknown> | null;
  actor_user_id: string | null;
  created_at: string;
}

export interface BookablePatient {
  id: string;
  patient_code: string;
  full_name: string;
  phone: string | null;
  archived_at: string | null;
}

export interface CalendarDentist {
  id: string;
  full_name: string;
  specialization: string | null;
  active: boolean;
}

export interface DentistColor {
  bg: string;
  border: string;
  fg: string;
  solid: string;
}

export const DENTIST_COLORS: ReadonlyArray<DentistColor> = [
  { bg: '#ccfbf1', border: '#0f766e', fg: '#115e59', solid: '#0f766e' },
  { bg: '#dbeafe', border: '#1d4ed8', fg: '#1e3a8a', solid: '#1d4ed8' },
  { bg: '#ede9fe', border: '#6d28d9', fg: '#4c1d95', solid: '#6d28d9' },
  { bg: '#fce7f3', border: '#be185d', fg: '#831843', solid: '#be185d' },
  { bg: '#fef3c7', border: '#b45309', fg: '#78350f', solid: '#b45309' },
  { bg: '#dcfce7', border: '#15803d', fg: '#14532d', solid: '#15803d' },
  { bg: '#cffafe', border: '#0e7490', fg: '#164e63', solid: '#0e7490' },
  { bg: '#ffedd5', border: '#c2410c', fg: '#7c2d12', solid: '#c2410c' },
  { bg: '#e0e7ff', border: '#4338ca', fg: '#312e81', solid: '#4338ca' },
  { bg: '#ffe4e6', border: '#be123c', fg: '#881337', solid: '#be123c' },
];

export function dentistColor(
  dentistId: string,
  allDentists: ReadonlyArray<{ id: string }> = [],
): DentistColor {
  if (allDentists.length > 0) {
    const ordered = allDentists.map((dentist) => dentist.id).sort();
    const index = ordered.indexOf(dentistId);
    if (index >= 0) return DENTIST_COLORS[index % DENTIST_COLORS.length];
  }
  let hash = 0;
  for (let i = 0; i < dentistId.length; i += 1) {
    hash = (hash * 31 + dentistId.charCodeAt(i)) >>> 0;
  }
  return DENTIST_COLORS[hash % DENTIST_COLORS.length];
}

// ---------------------------------------------------------------------------
// Timezone-safe date/time helpers
// ---------------------------------------------------------------------------

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function safeClinicTimeZone(timeZone: string | null | undefined): string {
  const candidate = (timeZone ?? '').trim();
  if (!candidate) return 'Asia/Kolkata';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return 'Asia/Kolkata';
  }
}

export function clinicZonedParts(iso: string, timeZone: string): ZonedParts {
  const date = new Date(iso);
  const safeDate = Number.isNaN(date.getTime()) ? new Date(0) : date;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: safeClinicTimeZone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const values: Record<string, string> = {};
  for (const part of formatter.formatToParts(safeDate)) {
    if (part.type !== 'literal') values[part.type] = part.value;
  }
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

export function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function localDateString(iso: string, timeZone: string): string {
  const parts = clinicZonedParts(iso, timeZone);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

export function localTimeString(iso: string, timeZone: string): string {
  const parts = clinicZonedParts(iso, timeZone);
  return `${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

/**
 * Convert a clinic-local date (YYYY-MM-DD) and time (HH:mm) in the clinic
 * timezone into an ISO UTC timestamp, handling any timezone offset / DST.
 */
export function zonedDateTimeToIso(dateStr: string, timeStr: string, timeZone: string): string {
  const dateMatch = DATE_ONLY_RE.exec(dateStr);
  const timeMatch = TIME_RE.exec(timeStr);
  if (!dateMatch || !timeMatch) throw new Error('Invalid date or time.');
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new Error('Invalid date or time.');
  }
  const tz = safeClinicTimeZone(timeZone);
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetUtc;
  for (let i = 0; i < 5; i += 1) {
    const parts = clinicZonedParts(new Date(guess).toISOString(), tz);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0);
    const diff = targetUtc - asUtc;
    if (diff === 0) {
      // Validate round trip: rejects nonexistent local times during DST gaps.
      const check = clinicZonedParts(new Date(guess).toISOString(), tz);
      if (
        check.year !== year ||
        check.month !== month ||
        check.day !== day ||
        check.hour !== hour ||
        check.minute !== minute
      ) {
        throw new Error('That local time does not exist in the clinic timezone.');
      }
      break;
    }
    guess += diff;
  }
  return new Date(guess).toISOString();
}

export function formatTime(iso: string, timeZone: string): string {
  const parts = clinicZonedParts(iso, timeZone);
  const hour12 = parts.hour % 12 === 0 ? 12 : parts.hour % 12;
  const suffix = parts.hour >= 12 ? 'PM' : 'AM';
  return `${hour12}:${pad2(parts.minute)} ${suffix}`;
}

export function formatTimeRange(startsAt: string, endsAt: string, timeZone: string): string {
  const start = formatTime(startsAt, timeZone);
  const end = formatTime(endsAt, timeZone);
  const startDate = localDateString(startsAt, timeZone);
  const endDate = localDateString(endsAt, timeZone);
  if (startDate === endDate) return `${start} – ${end}`;
  return `${formatShortDate(startDate)} ${start} – ${formatShortDate(endDate)} ${end}`;
}

function dateFromDateOnly(dateStr: string): Date {
  const match = DATE_ONLY_RE.exec(dateStr);
  if (!match) return new Date(0);
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

export function dateOnlyFromUtcDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function addDays(dateStr: string, days: number): string {
  const date = dateFromDateOnly(dateStr);
  date.setUTCDate(date.getUTCDate() + days);
  return dateOnlyFromUtcDate(date);
}

export function startOfWeek(dateStr: string, weekStartsOn = 1): string {
  const date = dateFromDateOnly(dateStr);
  const day = date.getUTCDay();
  const diff = (day - weekStartsOn + 7) % 7;
  return addDays(dateStr, -diff);
}

export function shiftMonth(dateStr: string, delta: number): string {
  const date = dateFromDateOnly(dateStr);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const firstOfTarget = new Date(Date.UTC(year, month + delta, 1));
  const lastDay = new Date(
    Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return dateOnlyFromUtcDate(
    new Date(
      Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth(), Math.min(day, lastDay)),
    ),
  );
}

/** Six-week (42-day) grid starting on Monday before the 1st of the month. */
export function buildMonthMatrix(dateStr: string): string[] {
  const date = dateFromDateOnly(dateStr);
  const firstOfMonth = dateOnlyFromUtcDate(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)));
  const gridStart = startOfWeek(firstOfMonth, 1);
  return Array.from({ length: 42 }, (_, index) => addDays(gridStart, index));
}

export function formatShortDate(dateStr: string): string {
  const date = dateFromDateOnly(dateStr);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  }).format(date);
}

export function formatLongDate(dateStr: string): string {
  const date = dateFromDateOnly(dateStr);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatMonthLabel(dateStr: string): string {
  const date = dateFromDateOnly(dateStr);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

export function formatDateTime(iso: string, timeZone: string): string {
  return `${formatLongDate(localDateString(iso, timeZone))} · ${formatTime(iso, timeZone)}`;
}

export function timeToMinutes(time: string): number {
  const match = TIME_RE.exec(time);
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function minutesToTime(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(wrapped / 60))}:${pad2(wrapped % 60)}`;
}

export function addMinutesToTime(time: string, minutes: number): string {
  return minutesToTime(timeToMinutes(time) + minutes);
}

export function weekdayShort(dateStr: string): string {
  const date = dateFromDateOnly(dateStr);
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short' }).format(date);
}

export function dayOfMonth(dateStr: string): number {
  return dateFromDateOnly(dateStr).getUTCDate();
}

// ---------------------------------------------------------------------------
// Database error helpers
// ---------------------------------------------------------------------------

export function isPatientAppointmentConflictError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { message?: string; hint?: string; details?: string };
  if (candidate.hint === 'PATIENT_CONFLICT') return true;
  const text = `${candidate.message ?? ''} ${candidate.details ?? ''}`;
  return /patient already has an overlapping appointment/i.test(text);
}

export function isAppointmentConflictError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (isPatientAppointmentConflictError(error)) return false;
  const candidate = error as { message?: string; hint?: string; details?: string; code?: string };
  if (candidate.hint === 'CONFLICT_REQUIRES_OVERRIDE') return true;
  const text = `${candidate.message ?? ''} ${candidate.details ?? ''}`;
  return /conflicts with an existing appointment/i.test(text);
}

export function isArchivedPatientError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { message?: string };
  return /Archived patients cannot be booked/i.test(candidate.message ?? '');
}
