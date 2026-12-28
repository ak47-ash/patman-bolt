import type { ClinicRole, Membership } from './types';

export type IconName =
  | 'dashboard'
  | 'patients'
  | 'calendar'
  | 'records'
  | 'plans'
  | 'billing'
  | 'notes'
  | 'settings'
  | 'tooth'
  | 'menu'
  | 'logout'
  | 'copy'
  | 'plus'
  | 'shield'
  | 'check';

export const ROLE_LABELS: Record<ClinicRole, string> = {
  clinic_admin: 'Clinic administrator',
  dentist: 'Dentist',
  receptionist: 'Receptionist',
};

export const ROLE_DESCRIPTIONS: Record<ClinicRole, string> = {
  clinic_admin: 'Full access to clinic settings, team management and every clinical module.',
  dentist: 'Clinical records, treatment plans and notes, plus their own calendar.',
  receptionist: 'Front-desk access: registration, scheduling and billing without clinical notes.',
};

export const ROLE_OPTIONS: ClinicRole[] = ['clinic_admin', 'dentist', 'receptionist'];

export const TIMEZONE_OPTIONS: { value: string; label: string }[] = [
  { value: 'Asia/Kolkata', label: 'Asia/Kolkata (IST, UTC+05:30)' },
  { value: 'Asia/Dubai', label: 'Asia/Dubai (GST, UTC+04:00)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore (SGT, UTC+08:00)' },
  { value: 'Australia/Sydney', label: 'Australia/Sydney (AEST/AEDT)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { value: 'America/New_York', label: 'America/New_York (ET)' },
  { value: 'UTC', label: 'UTC' },
];

export const CURRENCY_OPTIONS: { value: string; label: string }[] = [
  { value: 'INR', label: 'INR — Indian Rupee (₹)' },
  { value: 'USD', label: 'USD — US Dollar ($)' },
  { value: 'AED', label: 'AED — UAE Dirham' },
  { value: 'GBP', label: 'GBP — Pound Sterling (£)' },
  { value: 'EUR', label: 'EUR — Euro (€)' },
  { value: 'SGD', label: 'SGD — Singapore Dollar' },
  { value: 'AUD', label: 'AUD — Australian Dollar' },
];

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Requires clinical-record access (medical records / treatment notes). */
  clinical?: boolean;
}

/**
 * Primary navigation. Every entry is part of the Chunk 1 shell; only Dashboard
 * is functional today, the rest render placeholders for later chunks.
 */
export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: 'dashboard' },
  { to: '/patients', label: 'Patients', icon: 'patients' },
  { to: '/calendar', label: 'Calendar', icon: 'calendar' },
  { to: '/medical-records', label: 'Medical Records', icon: 'records', clinical: true },
  { to: '/treatment-plans', label: 'Treatment Plans', icon: 'plans' },
  { to: '/billing', label: 'Billing', icon: 'billing' },
  { to: '/treatment-notes', label: 'Treatment Notes', icon: 'notes', clinical: true },
  { to: '/settings', label: 'Settings', icon: 'settings' },
];

/** Foundation-level role checks. Detailed module permissions arrive later. */
export function canManageClinic(role: ClinicRole): boolean {
  return role === 'clinic_admin';
}

export function canAccessClinical(membership: Membership | null): boolean {
  return Boolean(membership?.can_view_clinical);
}

export function visibleNavItems(membership: Membership | null): NavItem[] {
  return NAV_ITEMS.filter((item) => !item.clinical || canAccessClinical(membership));
}
