import { useState, type FormEvent } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Button, Field } from '../../components/ui';
import type { BookablePatient } from '../../lib/appointments';
import { errorMessage, isExpiredSessionError } from '../../lib/errors';
import { todayDateOnly } from '../../lib/patients';
import { getSupabase } from '../../lib/supabase';
import {
  parsePrice,
  TREATMENT_PLAN_STATUS_OPTIONS,
  TREATMENT_SUGGESTIONS,
  type TreatmentPlan,
  type TreatmentPlanStatus,
} from '../../lib/treatmentPlans';

interface TreatmentPlanDialogProps {
  mode: 'create' | 'edit';
  initial?: TreatmentPlan | null;
  initialPatientId?: string | null;
  patients: BookablePatient[];
  timezone: string;
  onClose: () => void;
  onSaved: () => void;
}

export default function TreatmentPlanDialog({
  mode,
  initial,
  initialPatientId,
  patients,
  timezone,
  onClose,
  onSaved,
}: TreatmentPlanDialogProps) {
  const sb = getSupabase();
  const { expireSession } = useAuth();
  const { clinic } = useClinic();
  const clinicId = clinic?.id ?? null;

  const [patientId, setPatientId] = useState(initial?.patient_id ?? initialPatientId ?? '');
  const [description, setDescription] = useState(initial?.treatment_description ?? '');
  const [price, setPrice] = useState(
    initial ? String(Number(initial.proposed_price)) : '',
  );
  const [offeredAt, setOfferedAt] = useState(
    initial?.offered_at ?? todayDateOnly(timezone),
  );
  const [status, setStatus] = useState<TreatmentPlanStatus>(initial?.status ?? 'proposed');
  const [notes, setNotes] = useState(initial?.notes ?? '');

  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  if (!clinic || !clinicId) return null;

  const selectablePatients = patients.filter(
    (patient) => patient.archived_at === null || patient.id === patientId,
  );
  const selectedPatient = patients.find((patient) => patient.id === patientId) ?? null;

  const setFieldError = (key: string, message: string) => {
    setFieldErrors((prev) => ({ ...prev, [key]: message }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const errors: Record<string, string> = {};
    if (!patientId) errors.patient = 'Select a patient.';
    const trimmedDescription = description.trim();
    if (trimmedDescription.length < 2) errors.description = 'Describe the treatment (at least 2 characters).';
    const parsedPrice = parsePrice(price);
    if (!parsedPrice.ok) errors.price = parsedPrice.error;
    if (!offeredAt) errors.offeredAt = 'Choose the date the plan was offered.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || !parsedPrice.ok) return;

    setSaving(true);
    const { error } =
      mode === 'create'
        ? await sb
            .from('treatment_plans')
            .insert({
              clinic_id: clinicId,
              patient_id: patientId,
              treatment_description: trimmedDescription,
              proposed_price: parsedPrice.value,
              offered_at: offeredAt,
              notes: notes.trim() ? notes.trim() : null,
            })
        : await sb
            .from('treatment_plans')
            .update({
              treatment_description: trimmedDescription,
              proposed_price: parsedPrice.value,
              offered_at: offeredAt,
              status,
              notes: notes.trim() ? notes.trim() : null,
            })
            .eq('id', initial?.id ?? '');
    setSaving(false);

    if (error) {
      if (isExpiredSessionError(error)) {
        await expireSession();
        return;
      }
      setFormError(errorMessage(error, 'Unable to save the treatment plan. Please try again.'));
      return;
    }
    onSaved();
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="treatment-plan-dialog-title"
        style={{ maxWidth: 560 }}
      >
        <h2 id="treatment-plan-dialog-title">
          {mode === 'create' ? 'Offer a treatment plan' : 'Edit treatment plan'}
        </h2>

        {formError ? (
          <Alert tone="error" onDismiss={() => setFormError(null)}>
            {formError}
          </Alert>
        ) : null}

        <form onSubmit={(event) => void handleSubmit(event)} noValidate>
          <div className="form-grid">
            <Field
              label="Patient"
              htmlFor="tp-patient"
              required
              error={fieldErrors.patient}
              className="span-2"
            >
              {mode === 'edit' || initialPatientId ? (
                <input
                  id="tp-patient"
                  className="input"
                  type="text"
                  value={selectedPatient ? `${selectedPatient.full_name} (${selectedPatient.patient_code})` : ''}
                  disabled
                />
              ) : (
                <select
                  id="tp-patient"
                  className="select"
                  value={patientId}
                  onChange={(event) => {
                    setPatientId(event.target.value);
                    setFieldError('patient', '');
                  }}
                >
                  <option value="">Select a patient…</option>
                  {selectablePatients.map((patient) => (
                    <option key={patient.id} value={patient.id}>
                      {patient.full_name} ({patient.patient_code})
                    </option>
                  ))}
                </select>
              )}
            </Field>

            <Field
              label="Treatment description"
              htmlFor="tp-description"
              required
              error={fieldErrors.description}
              className="span-2"
              hint="For example: Root Canal Treatment — upper left molar."
            >
              <input
                id="tp-description"
                className="input"
                type="text"
                list="tp-suggestions"
                value={description}
                maxLength={500}
                onChange={(event) => {
                  setDescription(event.target.value);
                  setFieldError('description', '');
                }}
                placeholder="Describe the proposed treatment"
              />
              <datalist id="tp-suggestions">
                {TREATMENT_SUGGESTIONS.map((suggestion) => (
                  <option key={suggestion} value={suggestion} />
                ))}
              </datalist>
            </Field>

            <Field
              label={`Proposed price (${clinic.currency})`}
              htmlFor="tp-price"
              required
              error={fieldErrors.price}
            >
              <input
                id="tp-price"
                className="input"
                type="text"
                inputMode="decimal"
                value={price}
                onChange={(event) => {
                  setPrice(event.target.value);
                  setFieldError('price', '');
                }}
                placeholder="e.g. 4500"
              />
            </Field>

            <Field
              label="Date offered"
              htmlFor="tp-offered-at"
              required
              error={fieldErrors.offeredAt}
              hint="Cannot be in the future."
            >
              <input
                id="tp-offered-at"
                className="input"
                type="date"
                value={offeredAt}
                max={todayDateOnly(timezone)}
                onChange={(event) => {
                  setOfferedAt(event.target.value);
                  setFieldError('offeredAt', '');
                }}
              />
            </Field>

            {mode === 'edit' ? (
              <Field label="Status" htmlFor="tp-status" className="span-2">
                <select
                  id="tp-status"
                  className="select"
                  value={status}
                  onChange={(event) => setStatus(event.target.value as TreatmentPlanStatus)}
                >
                  {TREATMENT_PLAN_STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}

            <Field label="Notes" htmlFor="tp-notes" className="span-2" hint="Optional.">
              <textarea
                id="tp-notes"
                className="textarea"
                rows={3}
                maxLength={2000}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="Anything the patient should know about this plan"
              />
            </Field>
          </div>

          <div className="modal-actions">
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {mode === 'create' ? 'Save treatment plan' : 'Save changes'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
