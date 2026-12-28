import { useState } from 'react';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Badge } from '../../components/ui';
import { ROLE_LABELS } from '../../lib/permissions';
import ClinicSettingsCard from './ClinicSettingsCard';
import DentistsCard from './DentistsCard';
import TeamCard from './TeamCard';

type SettingsTab = 'clinic' | 'team' | 'dentists';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'clinic', label: 'Clinic details' },
  { id: 'team', label: 'Team' },
  { id: 'dentists', label: 'Dentists' },
];

export default function SettingsPage() {
  const { clinic, role } = useClinic();
  const [tab, setTab] = useState<SettingsTab>('clinic');

  if (!clinic || !role) return null;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Settings</h1>
          <p>
            {clinic.name} · <Badge tone="brand">{ROLE_LABELS[role]}</Badge>
          </p>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Settings sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`tab${tab === t.id ? ' active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'clinic' ? <ClinicSettingsCard /> : null}
      {tab === 'team' ? <TeamCard /> : null}
      {tab === 'dentists' ? <DentistsCard /> : null}

      {tab !== 'clinic' && role !== 'clinic_admin' ? (
        <div className="page-section">
          <Alert tone="info">
            Team and dentist changes are restricted to clinic administrators by database rules.
          </Alert>
        </div>
      ) : null}
    </div>
  );
}
