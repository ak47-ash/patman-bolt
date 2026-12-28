import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { useClinic } from '../clinic/ClinicProvider';
import { Badge, Card } from '../components/ui';
import Icon from '../components/Icon';
import {
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  TIMEZONE_OPTIONS,
  canAccessClinical,
  canManageClinic,
  visibleNavItems,
} from '../lib/permissions';

function formatAddress(clinic: {
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  country: string;
}): string {
  const parts = [
    clinic.address_line1,
    clinic.address_line2,
    [clinic.city, clinic.state].filter(Boolean).join(', '),
    [clinic.pincode, clinic.country].filter(Boolean).join(' '),
  ].filter((part) => part && part.trim().length > 0);
  return parts.join('\n');
}

function timezoneLabel(value: string): string {
  return TIMEZONE_OPTIONS.find((t) => t.value === value)?.label ?? value;
}

export default function DashboardPage() {
  const { user } = useAuth();
  const { clinic, membership } = useClinic();

  if (!clinic || !membership) return null;

  const fullName = (user?.user_metadata?.full_name as string | undefined)?.trim();
  const greetingName = fullName || user?.email?.split('@')[0] || 'there';
  const address = formatAddress(clinic);
  const clinicalAccess = canAccessClinical(membership);
  const admin = canManageClinic(membership.role);
  const sections = visibleNavItems(membership).filter((item) => item.to !== '/' && item.to !== '/settings');

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Welcome, {greetingName}</h1>
          <p>Here is a quick look at your clinic and your access. Use the navigation to move around the workspace.</p>
        </div>
        {admin ? (
          <Link to="/settings" className="btn btn-secondary">
            <Icon name="settings" size={16} />
            Clinic settings
          </Link>
        ) : null}
      </header>

      <div className="grid-2">
        <Card
          title="Clinic details"
          description="Saved in the Supabase clinic record. Administrators can edit these in Settings."
        >
          <dl className="detail-list">
            <div className="detail-row">
              <dt>Clinic name</dt>
              <dd>{clinic.name}</dd>
            </div>
            <div className="detail-row">
              <dt>Address</dt>
              <dd className={address ? undefined : 'empty'} style={{ whiteSpace: 'pre-line' }}>
                {address || 'Not added yet'}
              </dd>
            </div>
            <div className="detail-row">
              <dt>Phone</dt>
              <dd className={clinic.phone ? undefined : 'empty'}>{clinic.phone || 'Not added yet'}</dd>
            </div>
            <div className="detail-row">
              <dt>Email</dt>
              <dd className={clinic.email ? undefined : 'empty'}>{clinic.email || 'Not added yet'}</dd>
            </div>
            <div className="detail-row">
              <dt>Timezone</dt>
              <dd>{timezoneLabel(clinic.timezone)}</dd>
            </div>
            <div className="detail-row">
              <dt>Currency</dt>
              <dd>{clinic.currency}</dd>
            </div>
          </dl>
        </Card>

        <div className="stack">
          <Card title="Your access" description="Your role and what it unlocks in this clinic.">
            <div className="stack-sm">
              <div className="row">
                <Badge tone="brand">{ROLE_LABELS[membership.role]}</Badge>
                <span className="subtle">
                  Signed in as {user?.email ?? 'unknown'}
                </span>
              </div>
              <p className="muted">{ROLE_DESCRIPTIONS[membership.role]}</p>
            </div>
            <hr className="divider" style={{ margin: '14px 0' }} />
            <dl className="detail-list">
              <div className="detail-row">
                <dt>Clinical records</dt>
                <dd>
                  {clinicalAccess ? (
                    <Badge tone="success">Allowed</Badge>
                  ) : (
                    <Badge tone="neutral">Restricted for this role</Badge>
                  )}
                </dd>
              </div>
              <div className="detail-row">
                <dt>Clinic settings</dt>
                <dd>
                  {admin ? (
                    <Badge tone="success">Can edit</Badge>
                  ) : (
                    <Badge tone="neutral">View only</Badge>
                  )}
                </dd>
              </div>
              <div className="detail-row">
                <dt>Sections available</dt>
                <dd>{sections.map((s) => s.label).join(', ')}</dd>
              </div>
            </dl>
          </Card>

          <Card title="Foundation ready" description="Chunk 1 delivers the workspace, not the clinical modules yet.">
            <p className="muted">
              Accounts, clinics, roles and settings are wired to Supabase Auth and protected by Row Level
              Security. Patient management, scheduling, billing and clinical records arrive in later chunks,
              so those sections show placeholders for now.
            </p>
            {!clinicalAccess ? (
              <p className="subtle" style={{ marginTop: 10 }}>
                Clinical sections such as Medical Records and Treatment Notes are hidden from your role.
              </p>
            ) : null}
          </Card>
        </div>
      </div>
    </div>
  );
}
