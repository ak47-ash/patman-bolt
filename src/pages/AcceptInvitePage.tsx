import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { useClinic } from '../clinic/ClinicProvider';
import Icon from '../components/Icon';
import { Alert, Button } from '../components/ui';
import { errorMessage, isExpiredSessionError } from '../lib/errors';
import { getSupabase } from '../lib/supabase';

/**
 * Accept a clinic invitation. The token in the URL only grants a membership to
 * the signed-in user whose verified email matches the invited email — this is
 * validated inside the database RPC (not in the browser).
 */
export default function AcceptInvitePage() {
  const sb = getSupabase();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = (params.get('token') ?? '').trim();
  const { user, signOut, expireSession } = useAuth();
  const { refresh, setActiveClinic, memberships } = useClinic();

  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  const accept = async () => {
    if (!token) {
      setError('This invitation link is not valid.');
      return;
    }
    setError(null);
    setAccepting(true);
    const { data, error: rpcError } = await sb.rpc('accept_clinic_invitation', { p_token: token });
    setAccepting(false);

    if (rpcError) {
      if (isExpiredSessionError(rpcError)) {
        await expireSession();
        return;
      }
      setError(errorMessage(rpcError, 'Unable to accept this invitation. Please try again.'));
      return;
    }

    const clinicId = typeof data === 'string' ? data : null;
    await refresh();
    if (clinicId) setActiveClinic(clinicId);
    navigate('/', { replace: true });
  };

  const switchAccount = async () => {
    await signOut();
    navigate('/login', { replace: true, state: { from: `/accept-invite?token=${encodeURIComponent(token)}` } });
  };

  return (
    <div className="standalone-layout">
      <div className="standalone-panel stack">
        <div className="brand-row">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="tooth" size={20} />
          </span>
          <span className="brand-name">Patman</span>
        </div>

        <div className="card">
          <div className="card-head">
            <div className="card-head-copy">
              <h2>Clinic invitation</h2>
              <p>You have been invited to join a clinic on Patman.</p>
            </div>
          </div>
          <div className="card-body stack">
            {error ? (
              <Alert tone="error" onDismiss={() => setError(null)}>
                {error}
              </Alert>
            ) : null}
            {!token ? (
              <Alert tone="warning">
                No invitation token was found in this link. Open the link from your invitation again.
              </Alert>
            ) : null}

            <p className="muted">
              You are signed in as <strong>{user?.email ?? '—'}</strong>. The invitation only works for
              the email address it was sent to.
            </p>

            <div className="row-between">
              <Button variant="ghost" onClick={switchAccount}>
                Use another account
              </Button>
              <Button onClick={accept} loading={accepting} disabled={!token}>
                Accept invitation
              </Button>
            </div>
            {memberships.length === 0 ? (
              <p className="fineprint">
                Invited to the wrong address? Sign out and sign in with the invited email, or ask your
                clinic administrator for a new invitation.
              </p>
            ) : null}
          </div>
        </div>

        <p className="fineprint center">
          <Link to="/onboarding">Create a new clinic instead</Link>
        </p>
      </div>
    </div>
  );
}
