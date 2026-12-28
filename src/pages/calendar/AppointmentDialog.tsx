import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Badge, Button, Field } from '../../components/ui';
import { errorMessage, isExpiredSessionError } from '../../lib/errors';
import { getSupabase } from '../../lib/supabase';
import {
  APPOINTMENT_STATUS_OPTIONS,
  APPOINTMENT_TYPE_SUGGESTIONS,
  addMinutesToTime,
  appointmentStatusLabel,
  formatDateTime,
  formatTimeRange,
  isAppointmentConflictError,
  isPatientAppointmentConflictError,
  localDateString,
  localTimeString,
  zonedDateTimeToIso,
  type Appointment,
  type AppointmentConflict,
  type AppointmentHistoryEntry,
  type AppointmentStatus,
  type BookablePatient,
  type PatientAppointmentConflict,
  type CalendarDentist,
} from '../../lib/appointments';

interface AppointmentDialogProps {
  mode: 'create' | 'edit';
  initial?: Appointment | null;
  initialPatientId?: string | null;
  initialDate?: string;
  initialTime?: string;
  initialDentistId?: string | null;
  dentists: CalendarDentist[];
  patients: BookablePatient[];
  timezone: string;
  onClose: () => void;
  onSaved: () => void;
}

const DURATION_OPTIONS = [15, 20, 30, 45, 60, 90, 120];

function roundDuration(startIso: string, endIso: string): number {
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  const minutes = Math.round(ms / 60000);
  return Math.max(5, Number.isFinite(minutes) ? minutes : 30);
}

function describeHistory(entry: AppointmentHistoryEntry): string {
  const changes = entry.changes ?? {};
  if (entry.action === 'created') {
    return 'Appointment created';
  }
  if (entry.action === 'cancelled') {
    return entry.changes && typeof changes.status === 'object'
      ? 'Appointment cancelled'
      : 'Appointment updated';
  }
  if (entry.action === 'override') {
    return 'Booked with an approved conflict override';
  }
  const keys = Object.keys(changes).filter((key) => key !== 'conflict_override');
  if (keys.length === 0) return `Appointment ${entry.action}`;
  return `Changed: ${keys.map((key) => key.replace(/_/g, ' ')).join(', ')}`;
}

export default function AppointmentDialog({
  mode,
  initial,
  initialPatientId,
  initialDate,
  initialTime,
  initialDentistId,
  dentists,
  patients,
  timezone,
  onClose,
  onSaved,
}: AppointmentDialogProps) {
  const sb = getSupabase();
  const { expireSession } = useAuth();
  const { clinic, membership } = useClinic();
  const clinicId = clinic?.id ?? null;
  const canOverride = membership?.can_override_conflicts ?? false;

  const [patientId, setPatientId] = useState(initial?.patient_id ?? initialPatientId ?? '');
  const [dentistId, setDentistId] = useState(initial?.dentist_id ?? initialDentistId ?? '');
  const [date, setDate] = useState(
    initial ? localDateString(initial.starts_at, timezone) : (initialDate ?? ''),
  );
  const [startTime, setStartTime] = useState(
    initial ? localTimeString(initial.starts_at, timezone) : (initialTime ?? '09:00'),
  );
  const [duration, setDuration] = useState(
    initial ? roundDuration(initial.starts_at, initial.ends_at) : 30,
  );
  const [appointmentType, setAppointmentType] = useState(initial?.appointment_type ?? 'Consultation');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [status, setStatus] = useState<AppointmentStatus>(initial?.status ?? 'scheduled');

  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const [conflicts, setConflicts] = useState<AppointmentConflict[]>([]);
  const [patientConflicts, setPatientConflicts] = useState<PatientAppointmentConflict[]>([]);
  const [conflictStep, setConflictStep] = useState<0 | 1 | 2>(0);
  const [pendingRange, setPendingRange] = useState<{ startIso: string; endIso: string } | null>(null);

  const [history, setHistory] = useState<AppointmentHistoryEntry[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(mode === 'edit');

  useEffect(() => {
    if (mode !== 'edit' || !initial) return;
    let cancelled = false;
    setHistoryLoading(true);
    setHistoryError(null);
    void (async () => {
      const { data, error } = await sb
        .from('appointment_history')
        .select('id, appointment_id, action, changes, actor_user_id, created_at')
        .eq('appointment_id', initial.id)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });
      if (cancelled) return;
      if (error) {
        if (isExpiredSessionError(error)) {
          await expireSession();
          return;
        }
        setHistoryError(errorMessage(error, 'Unable to load appointment history.'));
      } else {
        setHistory((data ?? []) as unknown as AppointmentHistoryEntry[]);
      }
      setHistoryLoading(false);
    })();
    return () => {
      cancelled = true;
      void cancelled;
    };
  }, [sb, mode, initial, expireSession]);

  if (!clinic || !clinicId) return null;

  const currentPatientArchived = Boolean(
    initial && patients.find((p) => p.id === initial.patient_id)?.archived_at,
  );

  const selectableDentists = dentists.filter(
    (d) => d.active || (mode === 'edit' && initial?.dentist_id === d.id),
  );

  const endTime = startTime ? addMinutesToTime(startTime, duration) : '';

  const updateField = (setter: (value: string) => void, key: string, value: string) => {
    setter(value);
    setFieldErrors((prev) => ({ ...prev, [key]: '' }));
    setPatientConflicts([]);
  };

  const saveAppointment = async (
    override: boolean,
    startIso: string,
    endIso: string,
  ) => {
    setSaving(true);
    setFormError(null);
    const payload = {
      p_patient_id: patientId,
      p_dentist_id: dentistId,
      p_starts_at: startIso,
      p_ends_at: endIso,
      p_appointment_type: appointmentType.trim(),
      p_notes: notes.trim() || null,
      p_override_conflict: override,
    };
    const { error } =
      mode === 'create'
        ? await sb.rpc('create_appointment', {
            p_clinic_id: clinicId,
            ...payload,
          })
        : await sb.rpc('update_appointment', {
            p_appointment_id: initial?.id,
            ...payload,
            p_notes: notes.trim(),
            p_status: status,
          });
    setSaving(false);

    if (error) {
      if (isExpiredSessionError(error)) {
        await expireSession();
        return;
      }
      if (isPatientAppointmentConflictError(error)) {
        setConflictStep(0);
        setPatientConflicts([]);
        setPendingRange(null);
        setFormError(
          errorMessage(
            error,
            'This patient already has an overlapping appointment at the selected time.',
          ),
        );
        return;
      }
      if (isAppointmentConflictError(error) && !override) {
        setConflictStep(0);
        await previewConflicts(startIso, endIso);
        return;
      }
      setConflictStep(0);
      setFormError(errorMessage(error, 'Unable to save the appointment. Please try again.'));
      return;
    }
    onSaved();
    onClose();
  };

  const cancelAppointment = async () => {
    if (!initial || initial.status === 'cancelled') return;
    setSaving(true);
    setFormError(null);
    const { error } = await sb.rpc('set_appointment_status', {
      p_appointment_id: initial.id,
      p_status: 'cancelled',
      p_override_conflict: false,
    });
    setSaving(false);
    if (error) {
      if (isExpiredSessionError(error)) {
        await expireSession();
        return;
      }
      setFormError(errorMessage(error, 'Unable to cancel the appointment. Please try again.'));
      return;
    }
    onSaved();
    onClose();
  };

  const previewConflicts = async (startIso: string, endIso: string) => {
    setPatientConflicts([]);

    const requiresPatientConflictCheck =
      mode === 'create' ||
      !initial ||
      patientId !== initial.patient_id ||
      dentistId !== initial.dentist_id ||
      new Date(startIso).getTime() !== new Date(initial.starts_at).getTime() ||
      new Date(endIso).getTime() !== new Date(initial.ends_at).getTime() ||
      (initial.status === 'cancelled' && status !== 'cancelled');

    if (requiresPatientConflictCheck) {
      const { data: patientData, error: patientError } = await sb.rpc(
        'get_patient_appointment_conflicts',
        {
          p_clinic_id: clinicId,
          p_patient_id: patientId,
          p_starts_at: startIso,
          p_ends_at: endIso,
          p_exclude_appointment_id: mode === 'edit' ? (initial?.id ?? null) : null,
        },
      );
      if (patientError) {
        if (isExpiredSessionError(patientError)) {
          await expireSession();
          return;
        }
        setFormError(
          errorMessage(patientError, 'Unable to check patient appointment conflicts. Please try again.'),
        );
        return;
      }
      const patientRows = (patientData ?? []) as unknown as PatientAppointmentConflict[];
      if (patientRows.length > 0) {
        setPatientConflicts(patientRows);
        setPendingRange({ startIso, endIso });
        setConflictStep(0);
        return;
      }
    }

    const { data, error } = await sb.rpc('get_appointment_conflicts', {
      p_clinic_id: clinicId,
      p_dentist_id: dentistId,
      p_starts_at: startIso,
      p_ends_at: endIso,
      p_exclude_appointment_id: mode === 'edit' ? (initial?.id ?? null) : null,
    });
    if (error) {
      if (isExpiredSessionError(error)) {
        await expireSession();
        return;
      }
      setFormError(errorMessage(error, 'Unable to check appointment conflicts. Please try again.'));
      return;
    }
    const rows = (data ?? []) as unknown as AppointmentConflict[];
    if (rows.length === 0) {
      await saveAppointment(false, startIso, endIso);
      return;
    }
    setConflicts(rows);
    setPendingRange({ startIso, endIso });
    setConflictStep(1);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const errors: Record<string, string> = {};
    if (!patientId) errors.patient = 'Select a patient.';
    if (!dentistId) errors.dentist = 'Select a dentist.';
    if (!date) errors.date = 'Select an appointment date.';
    if (!startTime) errors.start = 'Select a start time.';
    if (!appointmentType.trim() || appointmentType.trim().length < 2) {
      errors.type = 'Enter an appointment type.';
    }
    if (!Number.isFinite(duration) || duration < 5) errors.duration = 'Enter a valid duration.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    let startIso: string;
    try {
      startIso = zonedDateTimeToIso(date, startTime, timezone);
    } catch (error) {
      setFieldErrors((prev) => ({
        ...prev,
        date: error instanceof Error ? error.message : 'Invalid date or time.',
      }));
      return;
    }
    const endIso = new Date(new Date(startIso).getTime() + duration * 60000).toISOString();
    if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
      setFieldErrors((prev) => ({ ...prev, duration: 'The appointment must end after it starts.' }));
      return;
    }

    // Cancelling an appointment does not need a conflict override.
    if (mode === 'edit' && status === 'cancelled') {
      await saveAppointment(false, startIso, endIso);
      return;
    }

    await previewConflicts(startIso, endIso);
  };

  if (confirmingCancel && mode === 'edit' && initial) {
    return (
      <div
        className="modal-backdrop"
        role="presentation"
        onClick={() => {
          if (!saving) setConfirmingCancel(false);
        }}
      >
        <div
          className="modal-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-appointment-title"
          onClick={(event) => event.stopPropagation()}
        >
          <Badge tone="danger">Cancel appointment</Badge>
          <h2 id="cancel-appointment-title">Cancel this appointment?</h2>
          <p>
            {initial.patient_name} with {initial.dentist_name} on{' '}
            {formatDateTime(initial.starts_at, timezone)} will be marked as cancelled. The appointment
            record and history will be retained, and this time slot will become available for booking.
          </p>
          {formError ? (
            <Alert tone="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Alert>
          ) : null}
          <div className="modal-actions">
            <Button
              type="button"
              variant="secondary"
              disabled={saving}
              onClick={() => setConfirmingCancel(false)}
            >
              Keep appointment
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={saving}
              onClick={() => void cancelAppointment()}
            >
              Confirm cancellation
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (patientConflicts.length > 0 && pendingRange) {
    const first = patientConflicts[0];
    const closePatientConflict = () => {
      setPatientConflicts([]);
      setPendingRange(null);
    };
    return (
      <div className="modal-backdrop" role="presentation" onClick={closePatientConflict}>
        <div
          className="modal-card appointment-conflict-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="patient-conflict-title"
          onClick={(event) => event.stopPropagation()}
        >
          <Badge tone="danger">Patient scheduling conflict</Badge>
          <h2 id="patient-conflict-title">This patient already has an appointment at this time</h2>
          <p>
            {first.patient_name} ({first.patient_code}) cannot be booked for {date},{' '}
            {startTime}–{endTime} because an existing non-cancelled appointment overlaps this time.
          </p>
          <div className="conflict-list">
            {patientConflicts.map((conflict) => (
              <div className="conflict-item" key={conflict.appointment_id}>
                <div className="conflict-item-title">
                  <span
                    className="conflict-dot"
                    aria-hidden="true"
                    style={{ background: '#dc2626' }}
                  />
                  <strong>
                    {conflict.patient_name} · {conflict.patient_code}
                  </strong>
                </div>
                <div className="conflict-item-meta">
                  {formatTimeRange(conflict.starts_at, conflict.ends_at, timezone)} ·{' '}
                  {conflict.appointment_type} · {appointmentStatusLabel(conflict.status)}
                </div>
                <div className="conflict-item-meta">Dentist: {conflict.dentist_name}</div>
              </div>
            ))}
          </div>
          <Alert tone="error">
            A patient cannot have two overlapping appointments, even with different dentists. Choose a
            different time or cancel or reschedule the existing appointment first.
          </Alert>
          <div className="modal-actions">
            <Button variant="secondary" onClick={closePatientConflict}>
              Back to appointment
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (conflictStep > 0 && pendingRange) {
    const isFinal = conflictStep === 2;
    return (
      <div className="modal-backdrop" role="presentation" onClick={() => setConflictStep(0)}>
        <div
          className="modal-card appointment-conflict-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="conflict-title"
          onClick={(event) => event.stopPropagation()}
        >
          <Badge tone="warning">{isFinal ? 'Second confirmation required' : 'Scheduling conflict'}</Badge>
          <h2 id="conflict-title">
            {isFinal
              ? 'Confirm the conflict override'
              : 'This dentist already has an overlapping appointment'}
          </h2>
          <p>
            {isFinal
              ? `This is the final confirmation. Your booking for ${appointmentType || 'this appointment'} on ${date} at ${startTime}–${endTime} will be saved even though it overlaps the following appointment(s). The override, your user account and the time will be recorded in the audit log.`
              : `The selected dentist already has an appointment that overlaps ${date}, ${startTime}–${endTime}. Review the conflict below before deciding whether to continue.`}
          </p>
          <div className="conflict-list">
            {conflicts.map((conflict) => (
              <div className="conflict-item" key={conflict.appointment_id}>
                <div className="conflict-item-title">
                  <span
                    className="conflict-dot"
                    aria-hidden="true"
                    style={{ background: isFinal ? '#b45309' : '#0d9488' }}
                  />
                  <strong>
                    {conflict.patient_name} · {conflict.patient_code}
                  </strong>
                  {conflict.conflict_override ? <Badge tone="warning">Override booking</Badge> : null}
                </div>
                <div className="conflict-item-meta">
                  {formatTimeRange(conflict.starts_at, conflict.ends_at, timezone)} · {conflict.appointment_type} ·{' '}
                  {appointmentStatusLabel(conflict.status)}
                </div>
                <div className="conflict-item-meta">Dentist: {conflict.dentist_name}</div>
              </div>
            ))}
          </div>
          {!canOverride ? (
            <Alert tone="error">
              Your membership does not allow overriding appointment conflicts. Choose a different time or dentist.
            </Alert>
          ) : (
            <Alert tone="warning">
              Overlapping appointments are not merged or overwritten. Both appointments remain on the calendar.
            </Alert>
          )}
          <div className="modal-actions">
            <Button variant="secondary" onClick={() => setConflictStep(0)}>
              Back to appointment
            </Button>
            {canOverride && !isFinal ? (
              <Button variant="primary" onClick={() => setConflictStep(2)}>
                Yes, I still want to proceed
              </Button>
            ) : null}
            {canOverride && isFinal ? (
              <Button
                variant="danger"
                loading={saving}
                onClick={() => void saveAppointment(true, pendingRange.startIso, pendingRange.endIso)}
              >
                Confirm override and {mode === 'create' ? 'book appointment' : 'save changes'}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal-card appointment-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="appointment-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="appointment-modal-head">
          <div>
            <h2 id="appointment-dialog-title">
              {mode === 'create' ? 'New appointment' : 'Appointment details'}
            </h2>
            <p>
              Times are shown in the clinic timezone ({timezone}). A patient cannot have two overlapping
              appointments, and conflicts are checked by the database under per-patient and per-dentist locks
              when saving.
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close">
            ✕
          </Button>
        </div>

        {formError ? (
          <Alert tone="error" onDismiss={() => setFormError(null)}>
            {formError}
          </Alert>
        ) : null}

        {mode === 'edit' && initial ? (
          <div className="appointment-summary">
            <div>
              <span className="muted small">Current booking</span>
              <div className="cell-main">
                {initial.patient_name} · {initial.dentist_name}
              </div>
              <div className="cell-sub">
                {formatDateTime(initial.starts_at, timezone)} – {formatTimeRange(initial.starts_at, initial.ends_at, timezone)}
              </div>
            </div>
            <div className="row">
              <Badge
                tone={
                  initial.status === 'scheduled'
                    ? 'brand'
                    : initial.status === 'completed'
                      ? 'success'
                      : initial.status === 'no_show'
                        ? 'warning'
                        : 'neutral'
                }
              >
                {appointmentStatusLabel(initial.status)}
              </Badge>
              {initial.conflict_override ? <Badge tone="warning">Conflict override</Badge> : null}
            </div>
          </div>
        ) : null}

        <form className="form-stack" onSubmit={handleSubmit} noValidate>
          <div className="form-grid">
            <Field label="Patient" htmlFor="appt-patient" required error={fieldErrors.patient} className="span-2">
              <select
                id="appt-patient"
                className="select"
                value={patientId}
                onChange={(event) => updateField(setPatientId, 'patient', event.target.value)}
              >
                <option value="">Select a patient…</option>
                {patients.map((patient) => {
                  const archived = Boolean(patient.archived_at);
                  const allowed = !archived || patient.id === initial?.patient_id;
                  return (
                    <option key={patient.id} value={patient.id} disabled={!allowed}>
                      {patient.full_name} ({patient.patient_code}){archived ? ' — archived' : ''}
                    </option>
                  );
                })}
              </select>
              {currentPatientArchived ? (
                <span className="field-hint">
                  This patient is archived. Existing appointments remain viewable, but archived patients cannot
                  be booked into new appointments.
                </span>
              ) : null}
            </Field>

            <Field label="Dentist" htmlFor="appt-dentist" required error={fieldErrors.dentist}>
              <select
                id="appt-dentist"
                className="select"
                value={dentistId}
                onChange={(event) => updateField(setDentistId, 'dentist', event.target.value)}
              >
                <option value="">Select a dentist…</option>
                {selectableDentists.map((dentist) => (
                  <option key={dentist.id} value={dentist.id}>
                    {dentist.full_name}
                    {dentist.specialization ? ` — ${dentist.specialization}` : ''}
                    {!dentist.active ? ' (inactive)' : ''}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Appointment date" htmlFor="appt-date" required error={fieldErrors.date}>
              <input
                id="appt-date"
                className="input"
                type="date"
                value={date}
                onChange={(event) => updateField(setDate, 'date', event.target.value)}
              />
            </Field>

            <Field label="Status" htmlFor="appt-status">
              <select
                id="appt-status"
                className="select"
                value={status}
                disabled={mode === 'create'}
                onChange={(event) => setStatus(event.target.value as AppointmentStatus)}
              >
                {APPOINTMENT_STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Start time" htmlFor="appt-start" required error={fieldErrors.start} hint="Clinic local time">
              <input
                id="appt-start"
                className="input"
                type="time"
                step={300}
                value={startTime}
                onChange={(event) => updateField(setStartTime, 'start', event.target.value)}
              />
            </Field>

            <Field label="Duration" htmlFor="appt-duration" required error={fieldErrors.duration}>
              <select
                id="appt-duration"
                className="select"
                value={duration}
                onChange={(event) => {
                  setDuration(Number(event.target.value));
                  setFieldErrors((prev) => ({ ...prev, duration: '' }));
                  setPatientConflicts([]);
                }}
              >
                {!DURATION_OPTIONS.includes(duration) ? (
                  <option value={duration}>{duration} minutes (current)</option>
                ) : null}
                {DURATION_OPTIONS.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes} minutes
                  </option>
                ))}
              </select>
            </Field>

            <div className="appt-end-row span-2">
              <span className="muted small">
                Ends at <strong>{endTime || '—'}</strong> ({timezone})
                {date && startTime ? ` on ${date}` : ''}
              </span>
            </div>

            <Field label="Appointment type" htmlFor="appt-type" required error={fieldErrors.type} className="span-2">
              <input
                id="appt-type"
                className="input"
                list="appointment-type-suggestions"
                value={appointmentType}
                onChange={(event) => updateField(setAppointmentType, 'type', event.target.value)}
                placeholder="e.g. Consultation"
              />
              <datalist id="appointment-type-suggestions">
                {APPOINTMENT_TYPE_SUGGESTIONS.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </Field>

            <Field label="Notes" htmlFor="appt-notes" hint="Optional" className="span-2">
              <textarea
                id="appt-notes"
                className="input textarea"
                rows={3}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="Any scheduling notes for the clinic team"
              />
            </Field>
          </div>

          <div className="row-end">
            {mode === 'edit' && initial && initial.status !== 'cancelled' ? (
              <Button
                type="button"
                variant="danger"
                disabled={saving}
                onClick={() => {
                  setFormError(null);
                  setConfirmingCancel(true);
                }}
              >
                Cancel appointment
              </Button>
            ) : null}
            <Button type="button" variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" loading={saving}>
              {mode === 'create' ? 'Check conflicts & book' : 'Save changes'}
            </Button>
          </div>
        </form>

        {mode === 'edit' && initial ? (
          <section className="appointment-history">
            <h3 className="section-title">Appointment history</h3>
            {historyLoading ? (
              <p className="muted small">Loading history…</p>
            ) : historyError ? (
              <Alert tone="error">{historyError}</Alert>
            ) : history.length === 0 ? (
              <p className="muted small">No history entries recorded yet.</p>
            ) : (
              <div className="history-list">
                {history.map((entry) => (
                  <div className="history-item" key={entry.id}>
                    <div className="history-dot" aria-hidden="true" />
                    <div>
                      <div className="cell-main">{describeHistory(entry)}</div>
                      <div className="cell-sub">{formatDateTime(entry.created_at, timezone)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}
