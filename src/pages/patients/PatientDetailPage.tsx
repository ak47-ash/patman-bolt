import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import AppointmentDialog from '../calendar/AppointmentDialog';
import { useAuth } from '../../auth/AuthProvider';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Badge, Button, Card, Spinner } from '../../components/ui';
import {
  appointmentStatusLabel,
  formatDateTime,
  formatTimeRange,
  localDateString,
  type Appointment,
  type BookablePatient,
  type CalendarDentist,
} from '../../lib/appointments';
import { errorMessage, isExpiredSessionError } from '../../lib/errors';
import { canAccessClinical } from '../../lib/permissions';
import {
  computeAge,
  contactPreferenceLabel,
  formatClinicDateTime,
  formatDateOnly,
  formatPhone,
  isUuid,
  sexLabel,
  todayDateOnly,
  type Patient,
} from '../../lib/patients';
import { getSupabase } from '../../lib/supabase';
import {
  formatMoney,
  treatmentPlanStatusLabel,
  type TreatmentPlan as TreatmentPlanRow,
  type TreatmentPlanStatus,
} from '../../lib/treatmentPlans';
import TreatmentPlanDialog from '../treatmentplans/TreatmentPlanDialog';

type DetailTab =
  | 'information'
  | 'appointments'
  | 'medical-records'
  | 'treatment-plans'
  | 'billing'
  | 'treatment-notes';

interface TabDefinition {
  id: DetailTab;
  label: string;
  clinical?: boolean;
  emptyTitle?: string;
  emptyBody?: string;
}

const TABS: ReadonlyArray<TabDefinition> = [
  { id: 'information', label: 'Patient Information' },
  { id: 'appointments', label: 'Appointments' },
  {
    id: 'medical-records',
    label: 'Medical Records',
    clinical: true,
    emptyTitle: 'No medical records yet',
    emptyBody:
      'Digital X-rays, intra-oral photos and other documents will appear here once the medical records module is implemented.',
  },
  {
    id: 'treatment-plans',
    label: 'Treatment Plans',
    emptyTitle: 'No treatment plans yet',
    emptyBody:
      'Treatment plans offered to this patient will appear here once the treatment plans module is implemented.',
  },
  {
    id: 'billing',
    label: 'Billing',
    emptyTitle: 'No invoices yet',
    emptyBody:
      'Invoices and payments for this patient will appear here once the billing module is implemented.',
  },
  {
    id: 'treatment-notes',
    label: 'Treatment Notes',
    clinical: true,
    emptyTitle: 'No treatment notes yet',
    emptyBody:
      'Clinical treatment notes and attachments will appear here once the treatment notes module is implemented.',
  },
];

function appointmentStatusTone(status: string): 'brand' | 'success' | 'warning' | 'neutral' {
  if (status === 'scheduled') return 'brand';
  if (status === 'completed') return 'success';
  if (status === 'no_show') return 'warning';
  return 'neutral';
}

function DetailRow({
  label,
  children,
  empty = false,
}: {
  label: string;
  children: ReactNode;
  empty?: boolean;
}) {
  return (
    <div className="detail-row">
      <dt>{label}</dt>
      <dd className={empty ? 'empty' : ''}>{children}</dd>
    </div>
  );
}

export default function PatientDetailPage() {
  const sb = getSupabase();
  const location = useLocation();
  const { patientId } = useParams<{ patientId: string }>();
  const { expireSession } = useAuth();
  const { clinic, membership } = useClinic();
  const clinicId = clinic?.id ?? null;

  const timezone = clinic?.timezone ?? 'Asia/Kolkata';
  const initialFlash = (location.state as { flash?: string } | null)?.flash ?? null;

  const [patient, setPatient] = useState<Patient | null>(null);
  const [creatorLabel, setCreatorLabel] = useState('Unknown user');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [tab, setTab] = useState<DetailTab>('information');
  const [flash, setFlash] = useState<string | null>(initialFlash);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);

  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [appointmentsLoading, setAppointmentsLoading] = useState(false);
  const [appointmentsError, setAppointmentsError] = useState<string | null>(null);
  const [appointmentsReloadKey, setAppointmentsReloadKey] = useState(0);
  const [dentists, setDentists] = useState<CalendarDentist[]>([]);
  const [appointmentDialog, setAppointmentDialog] = useState<{
    mode: 'create' | 'edit';
    initial: Appointment | null;
  } | null>(null);

  const [plans, setPlans] = useState<TreatmentPlanRow[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [plansReloadKey, setPlansReloadKey] = useState(0);
  const [planDialog, setPlanDialog] = useState<{
    mode: 'create' | 'edit';
    initial: TreatmentPlanRow | null;
  } | null>(null);

  useEffect(() => {
    if (!clinicId) return;
    if (!isUuid(patientId)) {
      setLoading(false);
      setNotFound(true);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);
    setNotFound(false);

    const run = async () => {
      const { data, error: queryError } = await sb
        .from('patients')
        .select('*')
        .eq('id', patientId)
        .eq('clinic_id', clinicId)
        .maybeSingle();

      if (!active) return;
      if (queryError) {
        setError(errorMessage(queryError, 'Unable to load this patient. Please try again.'));
        setLoading(false);
        return;
      }
      if (!data) {
        setPatient(null);
        setNotFound(true);
        setLoading(false);
        return;
      }

      const loaded = data as Patient;
      setPatient(loaded);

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
      setLoading(false);
    };

    void run();
    return () => {
      active = false;
    };
  }, [sb, clinicId, patientId, reloadKey]);

  useEffect(() => {
    if (!showArchive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !archiving) setShowArchive(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showArchive, archiving]);

  useEffect(() => {
    if (!clinicId || !patient || !patientId || !isUuid(patientId) || tab !== 'appointments') return;
    let active = true;
    setAppointmentsLoading(true);
    setAppointmentsError(null);
    void (async () => {
      const [appointmentResult, dentistResult] = await Promise.all([
        sb
          .from('appointments')
          .select(
            'id, clinic_id, patient_id, dentist_id, starts_at, ends_at, appointment_type, notes, status, conflict_override, conflict_override_by, conflict_override_at, created_by, created_at, updated_by, updated_at',
          )
          .eq('clinic_id', clinicId)
          .eq('patient_id', patientId)
          .order('starts_at', { ascending: false }),
        sb
          .from('dentists')
          .select('id, full_name, specialization, archived_at')
          .eq('clinic_id', clinicId)
          .order('full_name', { ascending: true }),
      ]);
      if (!active) return;
      const firstError = appointmentResult.error ?? dentistResult.error;
      if (firstError) {
        if (isExpiredSessionError(firstError)) {
          await expireSession();
          return;
        }
        setAppointmentsError(errorMessage(firstError, 'Unable to load appointments. Please try again.'));
        setAppointmentsLoading(false);
        return;
      }

      const dentistRows = (dentistResult.data ?? []) as Array<{
        id: string;
        full_name: string;
        specialization: string | null;
        archived_at: string | null;
      }>;
      const nextDentists: CalendarDentist[] = dentistRows.map((dentist) => ({
        id: dentist.id,
        full_name: dentist.full_name,
        specialization: dentist.specialization,
        active: dentist.archived_at === null,
      }));
      const dentistNames = new Map(nextDentists.map((dentist) => [dentist.id, dentist.full_name]));
      setDentists(nextDentists);
      setAppointments(
        (appointmentResult.data ?? []).map((raw) => {
          const row = raw as unknown as Appointment;
          return {
            ...row,
            patient_name: patient.full_name,
            patient_code: patient.patient_code,
            dentist_name: dentistNames.get(row.dentist_id) ?? 'Dentist',
          };
        }),
      );
      setAppointmentsLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [sb, clinicId, patient, patientId, tab, expireSession, appointmentsReloadKey]);

  useEffect(() => {
    if (!clinicId || !patient || !patientId || !isUuid(patientId) || tab !== 'treatment-plans') return;
    let active = true;
    setPlansLoading(true);
    setPlansError(null);
    void (async () => {
      const { data, error: queryError } = await sb
        .from('treatment_plans')
        .select('*')
        .eq('clinic_id', clinicId)
        .eq('patient_id', patientId)
        .order('offered_at', { ascending: false })
        .order('created_at', { ascending: false });
      if (!active) return;
      if (queryError) {
        if (isExpiredSessionError(queryError)) {
          await expireSession();
          return;
        }
        setPlansError(
          errorMessage(queryError, 'Unable to load treatment plans. Please try again.'),
        );
      } else {
        setPlans((data ?? []) as unknown as TreatmentPlanRow[]);
      }
      setPlansLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [sb, clinicId, patient, patientId, tab, expireSession, plansReloadKey]);

  async function handleArchive() {
    if (!patient || archiving) return;
    setArchiving(true);
    setActionError(null);
    const { error: archiveError } = await sb.rpc('archive_patient', {
      p_patient_id: patient.id,
    });
    if (archiveError) {
      setArchiving(false);
      setShowArchive(false);
      setActionError(
        errorMessage(
          archiveError,
          'Unable to archive this patient. Only clinic administrators and dentists can archive patients.',
        ),
      );
      return;
    }
    const archivedAt = new Date().toISOString();
    setPatient((prev) => (prev ? { ...prev, archived_at: archivedAt } : prev));
    setArchiving(false);
    setShowArchive(false);
    setFlash('Patient archived. The record is kept for audit and historical purposes.');
  }

  if (loading) {
    return (
      <div className="page">
        <div className="loader-inline" style={{ padding: '40px 0' }}>
          <Spinner large />
          <span>Loading patient…</span>
        </div>
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="page">
        <header className="page-header">
          <div>
            <h1>Patient record</h1>
            <p>Patient profile</p>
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

  if (error || !patient) {
    return (
      <div className="page">
        <header className="page-header">
          <div>
            <h1>Patient record</h1>
            <p>Patient profile</p>
          </div>
        </header>
        <Card>
          <Alert tone="error" onDismiss={() => setError(null)}>
            {error ?? 'Unable to load this patient. Please try again.'}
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

  const age = computeAge(patient.date_of_birth, timezone);
  const ageSummary = age === null ? 'Age unknown' : `${age} year${age === 1 ? '' : 's'}`;
  const isArchived = Boolean(patient.archived_at);
  const role = membership?.role;
  const canArchive = !isArchived && (role === 'clinic_admin' || role === 'dentist');
  const clinicalAllowed = canAccessClinical(membership);

  const activeTab = TABS.find((item) => item.id === tab) ?? TABS[0];
  const bookablePatient: BookablePatient = {
    id: patient.id,
    patient_code: patient.patient_code,
    full_name: patient.full_name,
    phone: patient.phone,
    archived_at: patient.archived_at ?? null,
  };

  function renderTabContent() {
    if (!patient) return null;
    if (activeTab.id === 'information') {
      return (
        <div className="grid-2">
          <Card title="Patient information">
            <dl className="detail-list">
              <DetailRow label="Patient ID">
                <span className="mono">{patient.patient_code}</span>
              </DetailRow>
              <DetailRow label="Patient name">{patient.full_name}</DetailRow>
              <DetailRow label="Date of birth">{formatDateOnly(patient.date_of_birth)}</DetailRow>
              <DetailRow label="Age">{age === null ? '—' : `${age} years`}</DetailRow>
              <DetailRow label="Sex">{sexLabel(patient.sex)}</DetailRow>
              <DetailRow label="Phone">{formatPhone(patient.phone)}</DetailRow>
              <DetailRow label="Email" empty={!patient.email}>
                {patient.email || 'Not provided'}
              </DetailRow>
              <DetailRow label="Address" empty={!patient.address}>
                {patient.address ? <span className="pre-line">{patient.address}</span> : 'Not provided'}
              </DetailRow>
              <DetailRow label="Insured">{patient.insured ? 'Yes' : 'No'}</DetailRow>
              <DetailRow label="Contact preference">
                {contactPreferenceLabel(patient.contact_preference)}
              </DetailRow>
            </dl>
          </Card>

          <Card
            title="Record information"
            description="Generated automatically by the clinic system."
          >
            <dl className="detail-list">
              <DetailRow label="Status">
                <Badge tone={isArchived ? 'warning' : 'success'}>
                  {isArchived ? 'Archived' : 'Active'}
                </Badge>
              </DetailRow>
              <DetailRow label="Registration date">
                {formatClinicDateTime(patient.created_at, timezone)}
              </DetailRow>
              <DetailRow label="Created by">{creatorLabel}</DetailRow>
              <DetailRow label="Last updated">
                {formatClinicDateTime(patient.updated_at, timezone)}
              </DetailRow>
              {isArchived ? (
                <DetailRow label="Archived at">
                  {formatClinicDateTime(patient.archived_at, timezone)}
                </DetailRow>
              ) : null}
            </dl>
          </Card>
        </div>
      );
    }

    if (activeTab.id === 'appointments') {
      return (
        <Card
          title="Appointments"
          description="All appointments for this patient in the current clinic."
          actions={
            !isArchived ? (
              <Button
                size="sm"
                disabled={appointmentsLoading}
                onClick={() => setAppointmentDialog({ mode: 'create', initial: null })}
              >
                + Book appointment
              </Button>
            ) : null
          }
        >
          {appointmentsLoading ? (
            <div className="loader-inline" style={{ padding: '24px 0' }}>
              <Spinner />
              <span>Loading appointments…</span>
            </div>
          ) : appointmentsError ? (
            <>
              <Alert tone="error" onDismiss={() => setAppointmentsError(null)}>
                {appointmentsError}
              </Alert>
              <div className="row" style={{ marginTop: 12 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setAppointmentsReloadKey((key) => key + 1)}
                >
                  Try again
                </Button>
              </div>
            </>
          ) : appointments.length === 0 ? (
            <div className="empty-state">
              <strong className="empty-title">No appointments yet</strong>
              <p>
                {isArchived
                  ? 'This patient has no appointments recorded.'
                  : 'Book an appointment for this patient using the button above.'}
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Date &amp; time</th>
                    <th>Dentist</th>
                    <th>Type</th>
                    <th>Status</th>
                    <th>Notes</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {appointments.map((appointment) => (
                    <tr key={appointment.id}>
                      <td>
                        <div className="cell-main">{formatDateTime(appointment.starts_at, timezone)}</div>
                        <div className="cell-sub">
                          {formatTimeRange(appointment.starts_at, appointment.ends_at, timezone)}
                        </div>
                      </td>
                      <td>{appointment.dentist_name}</td>
                      <td>{appointment.appointment_type}</td>
                      <td>
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <Badge tone={appointmentStatusTone(appointment.status)}>
                            {appointmentStatusLabel(appointment.status)}
                          </Badge>
                          {appointment.conflict_override ? (
                            <Badge tone="warning">Conflict override</Badge>
                          ) : null}
                        </div>
                      </td>
                      <td>
                        {appointment.notes ? (
                          <span className="pre-line">{appointment.notes}</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <div className="table-actions">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setAppointmentDialog({ mode: 'edit', initial: appointment })}
                          >
                            View
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      );
    }

    if (activeTab.id === 'treatment-plans') {
      const planStatusTone = (status: TreatmentPlanStatus): 'brand' | 'success' | 'warning' =>
        status === 'accepted' ? 'success' : status === 'declined' ? 'warning' : 'brand';
      return (
        <Card
          title="Treatment plans"
          description="Treatments offered to this patient, with the proposed price, date offered and who offered them."
          actions={
            !isArchived ? (
              <Button
                size="sm"
                disabled={plansLoading}
                onClick={() => setPlanDialog({ mode: 'create', initial: null })}
              >
                + New plan
              </Button>
            ) : null
          }
        >
          {plansLoading ? (
            <div className="loader-inline" style={{ padding: '24px 0' }}>
              <Spinner />
              <span>Loading treatment plans…</span>
            </div>
          ) : plansError ? (
            <>
              <Alert tone="error" onDismiss={() => setPlansError(null)}>
                {plansError}
              </Alert>
              <div className="row" style={{ marginTop: 12 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPlansReloadKey((key) => key + 1)}
                >
                  Try again
                </Button>
              </div>
            </>
          ) : plans.length === 0 ? (
            <div className="empty-state">
              <strong className="empty-title">No treatment plans yet</strong>
              <p>
                {isArchived
                  ? 'This patient has no treatment plans recorded.'
                  : 'Offer a treatment plan to this patient using the button above.'}
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Treatment</th>
                    <th>Price</th>
                    <th>Offered on</th>
                    <th>Status</th>
                    <th>Notes</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {plans.map((plan) => (
                    <tr key={plan.id}>
                      <td className="cell-main">{plan.treatment_description}</td>
                      <td className="mono">
                        {formatMoney(plan.proposed_price, clinic?.currency ?? 'INR')}
                      </td>
                      <td>{plan.offered_at}</td>
                      <td>
                        <Badge tone={planStatusTone(plan.status)}>
                          {treatmentPlanStatusLabel(plan.status)}
                        </Badge>
                      </td>
                      <td>
                        {plan.notes ? (
                          <span className="pre-line">{plan.notes}</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <div className="table-actions">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setPlanDialog({ mode: 'edit', initial: plan })}
                          >
                            Edit
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      );
    }

    if (activeTab.clinical && !clinicalAllowed) {
      return (
        <Card title={activeTab.label}>
          <Alert tone="info">
            Your role does not have access to clinical records for this patient. Ask a clinic
            administrator if you need clinical access.
          </Alert>
        </Card>
      );
    }

    return (
      <Card title={activeTab.label}>
        <div className="empty-state">
          <strong className="empty-title">{activeTab.emptyTitle}</strong>
          <p>{activeTab.emptyBody}</p>
        </div>
      </Card>
    );
  }

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <div className="patient-heading">
            <h1>{patient.full_name}</h1>
            <Badge tone={isArchived ? 'warning' : 'success'}>
              {isArchived ? 'Archived' : 'Active'}
            </Badge>
            <span className="copy-pill">{patient.patient_code}</span>
          </div>
          <p>
            {ageSummary} · {sexLabel(patient.sex)} · {formatPhone(patient.phone)}
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Link to="/patients" className="btn btn-secondary">
            Back to patients
          </Link>
          {!isArchived ? (
            <Link to={`/patients/${patient.id}/edit`} className="btn btn-secondary">
              Edit patient
            </Link>
          ) : null}
          {canArchive ? (
            <Button variant="danger" onClick={() => setShowArchive(true)}>
              Archive patient
            </Button>
          ) : null}
        </div>
      </header>

      {flash ? (
        <Alert tone="success" onDismiss={() => setFlash(null)}>
          {flash}
        </Alert>
      ) : null}

      {actionError ? (
        <Alert tone="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Alert>
      ) : null}

      {isArchived ? (
        <Alert tone="info">
          This patient is archived. The record is retained for audit and historical reference and can
          no longer be edited.
        </Alert>
      ) : null}

      <div className="tabs" role="tablist" aria-label="Patient sections">
        {TABS.map((item) => {
          const isActive = item.id === tab;
          const locked = Boolean(item.clinical) && !clinicalAllowed;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`patient-tab-${item.id}`}
              aria-selected={isActive}
              aria-controls={`patient-panel-${item.id}`}
              className={`tab${isActive ? ' active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
              {locked ? ' 🔒' : ''}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`patient-panel-${activeTab.id}`}
        aria-labelledby={`patient-tab-${activeTab.id}`}
      >
        {renderTabContent()}
      </div>

      {appointmentDialog ? (
        <AppointmentDialog
          mode={appointmentDialog.mode}
          initial={appointmentDialog.initial}
          initialPatientId={patient.id}
          initialDate={
            appointmentDialog.mode === 'create'
              ? localDateString(new Date().toISOString(), timezone)
              : undefined
          }
          dentists={dentists}
          patients={[bookablePatient]}
          timezone={timezone}
          onClose={() => setAppointmentDialog(null)}
          onSaved={() => {
            setAppointmentDialog(null);
            setAppointmentsReloadKey((key) => key + 1);
          }}
        />
      ) : null}

      {planDialog ? (
        <TreatmentPlanDialog
          mode={planDialog.mode}
          initial={planDialog.initial}
          initialPatientId={patient.id}
          patients={[
            {
              id: patient.id,
              patient_code: patient.patient_code,
              full_name: patient.full_name,
              phone: patient.phone,
              archived_at: patient.archived_at ?? null,
            },
          ]}
          timezone={timezone}
          onClose={() => setPlanDialog(null)}
          onSaved={() => {
            setPlanDialog(null);
            setPlansReloadKey((key) => key + 1);
          }}
        />
      ) : null}

      {showArchive ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !archiving) setShowArchive(false);
          }}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-patient-title"
          >
            <h2 id="archive-patient-title">Archive this patient?</h2>
            <p>
              {patient.full_name} will be removed from the active patient list but kept for audit and
              any clinical or financial history. The record will no longer be editable.
            </p>
            <div className="modal-actions">
              <Button
                variant="secondary"
                onClick={() => setShowArchive(false)}
                disabled={archiving}
              >
                Cancel
              </Button>
              <Button variant="danger" loading={archiving} onClick={() => void handleArchive()}>
                Archive patient
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
