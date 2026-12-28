import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Badge, Button, Card, Spinner } from '../../components/ui';
import type { BookablePatient } from '../../lib/appointments';
import { errorMessage, isExpiredSessionError } from '../../lib/errors';
import { isUuid } from '../../lib/patients';
import { getSupabase } from '../../lib/supabase';
import {
  formatMoney,
  treatmentPlanStatusLabel,
  type TreatmentPlanRow,
  type TreatmentPlanStatus,
} from '../../lib/treatmentPlans';
import TreatmentPlanDialog from './TreatmentPlanDialog';

function statusTone(status: TreatmentPlanStatus): 'brand' | 'success' | 'warning' {
  if (status === 'accepted') return 'success';
  if (status === 'declined') return 'warning';
  return 'brand';
}

export default function TreatmentPlansPage() {
  const sb = getSupabase();
  const { expireSession } = useAuth();
  const { clinic } = useClinic();
  const clinicId = clinic?.id ?? null;

  const [rows, setRows] = useState<TreatmentPlanRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [statusFilter, setStatusFilter] = useState<'all' | TreatmentPlanStatus>('all');

  const [patients, setPatients] = useState<BookablePatient[]>([]);
  const [dialog, setDialog] = useState<{ mode: 'create' | 'edit'; initial: TreatmentPlanRow | null } | null>(
    null,
  );

  const loadPlans = useCallback(async () => {
    if (!clinicId) return;
    setLoading(true);
    setError(null);
    const { data, error: queryError } = await sb
      .from('treatment_plans')
      .select(
        'id, clinic_id, patient_id, treatment_description, proposed_price, offered_at, offered_by, status, notes, created_by, created_at, updated_at, patients (full_name, patient_code)',
      )
      .eq('clinic_id', clinicId)
      .order('offered_at', { ascending: false })
      .order('created_at', { ascending: false });
    if (queryError) {
      if (isExpiredSessionError(queryError)) {
        await expireSession();
        return;
      }
      setError(errorMessage(queryError, 'Unable to load treatment plans. Please try again.'));
      setLoading(false);
      return;
    }
    setRows((data ?? []) as unknown as TreatmentPlanRow[]);
    setLoading(false);
  }, [sb, clinicId, expireSession]);

  const loadPatients = useCallback(async () => {
    if (!clinicId) return;
    const { data, error: queryError } = await sb
      .from('patients')
      .select('id, patient_code, full_name, phone, archived_at')
      .eq('clinic_id', clinicId)
      .order('full_name', { ascending: true });
    if (queryError) return;
    setPatients((data ?? []) as unknown as BookablePatient[]);
  }, [sb, clinicId]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans, reloadKey]);

  useEffect(() => {
    void loadPatients();
  }, [loadPatients]);

  if (loading) {
    return (
      <div className="page">
        <div className="loader-inline" style={{ padding: '40px 0' }}>
          <Spinner large />
          <span>Loading treatment plans…</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="page">
        <header className="page-header">
          <div>
            <h1>Treatment Plans</h1>
            <p>Treatments offered to your patients</p>
          </div>
        </header>
        <Card>
          <Alert tone="error" onDismiss={() => setError(null)}>
            {error}
          </Alert>
          <div className="row" style={{ marginTop: 14 }}>
            <Button variant="secondary" onClick={() => setReloadKey((key) => key + 1)}>
              Try again
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const visible = rows.filter((row) => statusFilter === 'all' || row.status === statusFilter);
  const totals = visible.reduce(
    (acc, row) => {
      acc.count += 1;
      if (row.status === 'accepted') acc.acceptedValue += Number(row.proposed_price) || 0;
      if (row.status === 'proposed') acc.proposedValue += Number(row.proposed_price) || 0;
      return acc;
    },
    { count: 0, acceptedValue: 0, proposedValue: 0 },
  );
  const currency = clinic?.currency ?? 'INR';

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Treatment Plans</h1>
          <p>Treatments offered to your patients</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <select
            className="select select-sm"
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}
          >
            <option value="all">All statuses</option>
            <option value="proposed">Proposed</option>
            <option value="accepted">Accepted</option>
            <option value="declined">Declined</option>
          </select>
          <Button onClick={() => setDialog({ mode: 'create', initial: null })}>+ New plan</Button>
        </div>
      </header>

      {visible.length === 0 ? (
        <Card>
          <div className="empty-state">
            <strong className="empty-title">
              {rows.length === 0 ? 'No treatment plans yet' : 'No plans match this filter'}
            </strong>
            <p>
              {rows.length === 0
                ? 'Offer a treatment to a patient to see it listed here. You can also add plans from a patient’s record.'
                : 'Try a different status filter to see more plans.'}
            </p>
          </div>
        </Card>
      ) : (
        <Card
          title={`${totals.count} plan${totals.count === 1 ? '' : 's'}`}
          description={`Accepted value ${formatMoney(totals.acceptedValue, currency)} · Proposed value ${formatMoney(
            totals.proposedValue,
            currency,
          )}`}
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Patient</th>
                  <th>Treatment</th>
                  <th>Price</th>
                  <th>Offered on</th>
                  <th>Status</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => {
                  const patient = row.patients;
                  return (
                    <tr key={row.id}>
                      <td>
                        {patient && isUuid(row.patient_id) ? (
                          <Link to={`/patients/${row.patient_id}`} className="cell-main">
                            {patient.full_name}
                          </Link>
                        ) : (
                          <span className="cell-main">{patient?.full_name ?? 'Unknown patient'}</span>
                        )}
                        <div className="cell-sub">{patient?.patient_code ?? ''}</div>
                      </td>
                      <td>
                        <div className="cell-main">{row.treatment_description}</div>
                        {row.notes ? <div className="cell-sub">{row.notes}</div> : null}
                      </td>
                      <td className="mono">{formatMoney(row.proposed_price, currency)}</td>
                      <td>{row.offered_at}</td>
                      <td>
                        <Badge tone={statusTone(row.status)}>{treatmentPlanStatusLabel(row.status)}</Badge>
                      </td>
                      <td>
                        <div className="table-actions">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setDialog({ mode: 'edit', initial: row })}
                          >
                            Edit
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {dialog ? (
        <TreatmentPlanDialog
          mode={dialog.mode}
          initial={dialog.initial}
          patients={patients}
          timezone={clinic?.timezone ?? 'Asia/Kolkata'}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setReloadKey((key) => key + 1);
          }}
        />
      ) : null}
    </div>
  );
}
