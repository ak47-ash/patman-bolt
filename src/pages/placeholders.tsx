import PlaceholderPage from './PlaceholderPage';

export function CalendarPage() {
  return (
    <PlaceholderPage
      title="Calendar"
      icon="calendar"
      description="Dentist scheduling arrives in a later chunk. No appointments are stored yet."
      planned={[
        'Outlook-style day, week and month views',
        'Individual dentist calendars and a combined multi-dentist view',
        'Conflict detection with a two-step, audited override',
        'Time slots shown in the clinic timezone',
      ]}
    />
  );
}

export function MedicalRecordsPage() {
  return (
    <PlaceholderPage
      title="Medical Records"
      icon="records"
      description="Patient documents and imaging arrive in a later chunk. Private storage buckets are not configured yet."
      planned={[
        'Categories: Digital X-ray, Intra-oral Photos and Other',
        'PDF, PNG, JPG and JPEG attachments in a private Supabase Storage bucket',
        'Clinic-isolated paths and RLS-backed download access',
      ]}
    />
  );
}

export function TreatmentPlansPage() {
  return (
    <PlaceholderPage
      title="Treatment Plans"
      icon="plans"
      description="Treatment planning arrives in a later chunk. No plans are stored yet."
      planned={[
        'Plan items linked to procedures and clinic pricing',
        'Records the date offered and the user who offered the plan',
        'Acceptance tracking and conversion to billing',
      ]}
    />
  );
}

export function BillingPage() {
  return (
    <PlaceholderPage
      title="Billing"
      icon="billing"
      description="Invoicing and payments arrive in a later chunk. No invoices are stored yet."
      planned={[
        'Clinic service catalogue with price history that never alters issued invoices',
        'Invoices in INR (or the clinic currency), marked paid or cancelled',
        'Refund/reversal records required before cancelling a paid invoice',
        'Full audit trail of financial operations',
      ]}
    />
  );
}

export function TreatmentNotesPage() {
  return (
    <PlaceholderPage
      title="Treatment Notes"
      icon="notes"
      description="Clinical note-taking arrives in a later chunk. No clinical notes are stored yet."
      planned={[
        'Notes linked to a patient visit with separate note and attachment timestamps',
        'Attachments stored in private, clinic-scoped Supabase Storage',
        'Visible only to clinical roles (dentists and administrators by default)',
      ]}
    />
  );
}
