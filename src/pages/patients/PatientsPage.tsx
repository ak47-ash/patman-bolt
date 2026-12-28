import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Button, Card, Field, Spinner } from '../../components/ui';
import Icon from '../../components/Icon';
import { errorMessage } from '../../lib/errors';
import {
  PATIENTS_PAGE_SIZE,
  computeAge,
  formatClinicDate,
  formatPhone,
  ilikePattern,
  normalizePhoneSearch,
  sexLabel,
  type PatientListRow,
} from '../../lib/patients';
import { getSupabase } from '../../lib/supabase';

export default function PatientsPage() {
  const sb = getSupabase();
  const { clinic } = useClinic();
  const clinicId = clinic?.id ?? null;

  const [nameInput, setNameInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [filters, setFilters] = useState({ name: '', phone: '' });
  const [page, setPage] = useState(0);

  const [rows, setRows] = useState<PatientListRow[]>([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const timezone = clinic?.timezone ?? 'Asia/Kolkata';

  // Debounced live search as the user types; an explicit Search submit is also available.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      const nextName = nameInput.trim();
      const nextPhone = phoneInput.trim();
      setFilters((prev) =>
        prev.name === nextName && prev.phone === nextPhone ? prev : { name: nextName, phone: nextPhone },
      );
      setPage(0);
    }, 350);
    return () => window.clearTimeout(handle);
  }, [nameInput, phoneInput]);

  useEffect(() => {
    if (!clinicId) return;
    let active = true;

    const run = async () => {
      setLoading(true);
      setError(null);

      const phoneDigits = normalizePhoneSearch(filters.phone);
      if (filters.phone && !phoneDigits) {
        setRows([]);
        setCount(0);
        setLoading(false);
        return;
      }

      let query = sb
        .from('patients')
        .select('id, patient_code, full_name, date_of_birth, sex, phone, insured, created_at', {
          count: 'exact',
        })
        .eq('clinic_id', clinicId)
        .is('archived_at', null);

      if (filters.name) query = query.ilike('full_name', ilikePattern(filters.name));
      if (phoneDigits) query = query.ilike('phone', `%${phoneDigits}%`);

      const from = page * PATIENTS_PAGE_SIZE;
      const { data, error: queryError, count: total } = await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, from + PATIENTS_PAGE_SIZE - 1);

      if (!active) return;

      if (queryError) {
        setError(errorMessage(queryError, 'Unable to load patients. Please try again.'));
        setRows([]);
        setCount(0);
      } else {
        setRows((data ?? []) as PatientListRow[]);
        setCount(total ?? 0);
      }
      setLoading(false);
    };

    void run();
    return () => {
      active = false;
    };
  }, [sb, clinicId, filters.name, filters.phone, page, reloadKey]);

  const hasFilters = filters.name !== '' || filters.phone !== '';
  const totalPages = Math.max(1, Math.ceil(count / PATIENTS_PAGE_SIZE));
  const rangeStart = count === 0 ? 0 : page * PATIENTS_PAGE_SIZE + 1;
  const rangeEnd = Math.min(count, (page + 1) * PATIENTS_PAGE_SIZE);

  function applySearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({ name: nameInput.trim(), phone: phoneInput.trim() });
    setPage(0);
  }

  function clearSearch() {
    setNameInput('');
    setPhoneInput('');
    setFilters({ name: '', phone: '' });
    setPage(0);
  }

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Patients</h1>
          <p>Register patients and keep their clinic records easy to find.</p>
        </div>
        <Link to="/patients/new" className="btn btn-primary">
          <Icon name="plus" size={16} />
          Add Patient
        </Link>
      </header>

      {error ? (
        <Alert tone="error" onDismiss={() => setError(null)}>
          <p>{error}</p>
          <div style={{ marginTop: 10 }}>
            <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
              Try again
            </Button>
          </div>
        </Alert>
      ) : null}

      <Card title="Patient list" description="Only patients belonging to the current clinic are shown.">
        <form className="search-grid" onSubmit={applySearch}>
          <Field label="Search by patient name" htmlFor="patient-search-name">
            <input
              id="patient-search-name"
              className="input"
              type="search"
              placeholder="Start typing a name"
              value={nameInput}
              onChange={(event) => setNameInput(event.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field label="Search by phone number" htmlFor="patient-search-phone">
            <input
              id="patient-search-phone"
              className="input"
              type="search"
              placeholder="e.g. 98765 43210 or +91 98765 43210"
              value={phoneInput}
              onChange={(event) => setPhoneInput(event.target.value)}
              autoComplete="off"
              inputMode="tel"
            />
          </Field>
          <div className="search-actions">
            <Button type="submit" variant="secondary">
              Search
            </Button>
            {hasFilters || nameInput || phoneInput ? (
              <Button type="button" variant="ghost" onClick={clearSearch}>
                Clear
              </Button>
            ) : null}
          </div>
        </form>

        {loading ? (
          <div className="loader-inline" style={{ padding: '28px 0' }}>
            <Spinner />
            <span>Loading patients…</span>
          </div>
        ) : rows.length === 0 ? (
          <div className="empty-state">
            <strong className="empty-title">
              {hasFilters ? 'No patients match your search' : 'No patients registered yet'}
            </strong>
            <p>
              {hasFilters
                ? 'Try a different name or phone number, or clear the search to see all patients.'
                : 'Add your first patient to create a clinic record.'}
            </p>
            {!hasFilters ? (
              <Link to="/patients/new" className="btn btn-primary">
                <Icon name="plus" size={16} />
                Add Patient
              </Link>
            ) : (
              <Button type="button" variant="secondary" onClick={clearSearch}>
                Clear search
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Patient ID</th>
                    <th scope="col">Patient Name</th>
                    <th scope="col">Age</th>
                    <th scope="col">Sex</th>
                    <th scope="col">Phone</th>
                    <th scope="col">Insurance status</th>
                    <th scope="col">Registration date</th>
                    <th scope="col" className="cell-actions">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((patient) => {
                    const age = computeAge(patient.date_of_birth, timezone);
                    return (
                      <tr key={patient.id}>
                        <td>
                          <span className="mono">{patient.patient_code}</span>
                        </td>
                        <td>
                          {patient.full_name}
                        </td>
                        <td>{age === null ? '—' : age}</td>
                        <td>{sexLabel(patient.sex)}</td>
                        <td>{formatPhone(patient.phone)}</td>
                        <td>
                          <span className={`badge ${patient.insured ? 'badge-success' : 'badge-neutral'}`}>
                            {patient.insured ? 'Insured' : 'Not insured'}
                          </span>
                        </td>
                        <td>{formatClinicDate(patient.created_at, timezone)}</td>
                        <td className="cell-actions">
                          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                            <Link to={`/patients/${patient.id}`} className="btn btn-secondary btn-sm">
                              View
                            </Link>
                            <Link to={`/patients/${patient.id}/edit`} className="btn btn-secondary btn-sm">
                              Edit
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="pagination">
              <span className="pagination-info">
                Showing {rangeStart}–{rangeEnd} of {count} patient{count === 1 ? '' : 's'}
              </span>
              <div className="row" style={{ gap: 8 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPage((current) => Math.max(0, current - 1))}
                  disabled={page === 0 || loading}
                >
                  Previous
                </Button>
                <span className="pagination-info" aria-live="polite">
                  Page {page + 1} of {totalPages}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPage((current) => Math.min(totalPages - 1, current + 1))}
                  disabled={page + 1 >= totalPages || loading}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
