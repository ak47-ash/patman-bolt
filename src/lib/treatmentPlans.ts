/**
 * Shared types and helpers for the Chunk 4 treatment plans module.
 *
 * A treatment plan records a treatment offered to a patient: what it is, the
 * proposed price (in the clinic currency, INR by default), the date it was
 * offered and who offered it. Prices are stored as numeric strings; the
 * display currency comes from the clinic settings.
 */

export type TreatmentPlanStatus = 'proposed' | 'accepted' | 'declined';

export const TREATMENT_PLAN_STATUS_OPTIONS: ReadonlyArray<{
  value: TreatmentPlanStatus;
  label: string;
}> = [
  { value: 'proposed', label: 'Proposed' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'declined', label: 'Declined' },
];

export function treatmentPlanStatusLabel(status: string): string {
  return TREATMENT_PLAN_STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status;
}

export interface TreatmentPlan {
  id: string;
  clinic_id: string;
  patient_id: string;
  treatment_description: string;
  proposed_price: string;
  offered_at: string;
  offered_by: string;
  status: TreatmentPlanStatus;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

/** Row shape for list views with the patient joined in. */
export interface TreatmentPlanRow extends TreatmentPlan {
  patients: { full_name: string; patient_code: string } | null;
}

export const TREATMENT_SUGGESTIONS: ReadonlyArray<string> = [
  'Consultation & Treatment Planning',
  'Scaling & Polishing',
  'Composite Filling',
  'Root Canal Treatment',
  'Crown (Porcelain / Ceramic)',
  'Tooth Extraction',
  'Dental Implant',
  'Complete Dentures',
  'Orthodontic Braces',
  'Teeth Whitening',
];

/**
 * Formats a numeric price string using the clinic currency. Invalid or missing
 * values render as an em dash instead of throwing.
 */
export function formatMoney(price: string | number | null | undefined, currency = 'INR'): string {
  if (price === null || price === undefined || price === '') return '—';
  const value = typeof price === 'string' ? Number(price) : price;
  if (!Number.isFinite(value)) return '—';
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      minimumFractionDigits: value % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

/** Validates a price entered as free text; returns the canonical numeric string. */
export function parsePrice(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = raw.trim().replace(/[₹,\s]/g, '');
  if (trimmed === '') return { ok: false, error: 'Enter a proposed price.' };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) {
    return { ok: false, error: 'Enter a valid price of zero or greater.' };
  }
  if (value > 9999999999.99) {
    return { ok: false, error: 'That price is too large.' };
  }
  return { ok: true, value: value.toFixed(2) };
}
