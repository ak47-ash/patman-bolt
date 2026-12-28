import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useClinic } from '../../clinic/ClinicProvider';
import Icon from '../../components/Icon';
import { Alert, Badge, Button, Card, Field } from '../../components/ui';
import { errorMessage, isExpiredSessionError } from '../../lib/errors';
import { ROLE_LABELS, ROLE_OPTIONS } from '../../lib/permissions';
import { getSupabase } from '../../lib/supabase';
import type { ClinicInvitation, ClinicRole, MemberStatus, TeamMember } from '../../lib/types';

interface CreatedInvite {
  email: string;
  role: ClinicRole;
  link: string;
  expiresAt: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusTone(status: MemberStatus): 'success' | 'warning' | 'neutral' {
  if (status === 'active') return 'success';
  if (status === 'invited') return 'warning';
  return 'neutral';
}

function statusLabel(status: MemberStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function normalizeMember(row: TeamMember): TeamMember {
  const profile = row.profiles as unknown;
  const first = Array.isArray(profile) ? (profile[0] ?? null) : profile;
  return { ...row, profiles: (first as TeamMember['profiles']) ?? null };
}

type MemberPatch = {
  role?: ClinicRole;
  status?: MemberStatus;
  can_view_clinical?: boolean;
  can_override_conflicts?: boolean;
};

/**
 * Team management: members (roles, status, clinical access flags) and clinic
 * invitations. Every mutation runs through security-definer RPCs or explicit
 * column grants, so the database — not this UI — decides who may change what.
 */
export default function TeamCard() {
  const sb = getSupabase();
  const { user, expireSession } = useAuth();
  const { clinic, role } = useClinic();
  const isAdmin = role === 'clinic_admin';
  const clinicId = clinic?.id ?? null;
  const currentUserId = user?.id ?? null;

  const [members, setMembers] = useState<TeamMember[]>([]);
  const [invitations, setInvitations] = useState<ClinicInvitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<ClinicRole>('receptionist');
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [createdInvite, setCreatedInvite] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!clinicId) return;
    setLoadError(null);

    const membersRes = await sb
      .from('clinic_members')
      .select(
        'id, clinic_id, user_id, role, status, can_view_clinical, can_override_conflicts, created_at, profiles (full_name, email)',
      )
      .eq('clinic_id', clinicId)
      .order('created_at', { ascending: true });

    if (membersRes.error) {
      if (isExpiredSessionError(membersRes.error)) {
        expireSession();
        return;
      }
      setLoadError(errorMessage(membersRes.error));
      setLoading(false);
      return;
    }

    const rows = ((membersRes.data ?? []) as unknown as TeamMember[]).map(normalizeMember);
    rows.sort((a, b) => {
      if (a.user_id === currentUserId) return -1;
      if (b.user_id === currentUserId) return 1;
      const aName = a.profiles?.full_name || a.profiles?.email || '';
      const bName = b.profiles?.full_name || b.profiles?.email || '';
      return aName.localeCompare(bName);
    });
    setMembers(rows);

    if (isAdmin) {
      const invRes = await sb
        .from('clinic_invitations')
        .select('id, clinic_id, email, role, expires_at, accepted_at, revoked_at, created_at')
        .eq('clinic_id', clinicId)
        .is('accepted_at', null)
        .is('revoked_at', null)
        .order('created_at', { ascending: false });

      if (invRes.error) {
        if (isExpiredSessionError(invRes.error)) {
          expireSession();
          return;
        }
        setLoadError(errorMessage(invRes.error));
        setLoading(false);
        return;
      }
      setInvitations((invRes.data ?? []) as ClinicInvitation[]);
    } else {
      setInvitations([]);
    }

    setLoading(false);
  }, [sb, clinicId, isAdmin, currentUserId, expireSession]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  const updateMember = async (member: TeamMember, patch: MemberPatch) => {
    setActionError(null);
    setBusyId(member.id);
    const args: Record<string, unknown> = { p_member_id: member.id };
    if (patch.role !== undefined) args.p_role = patch.role;
    if (patch.status !== undefined) args.p_status = patch.status;
    if (patch.can_view_clinical !== undefined) args.p_can_view_clinical = patch.can_view_clinical;
    if (patch.can_override_conflicts !== undefined) {
      args.p_can_override_conflicts = patch.can_override_conflicts;
    }

    const { error } = await sb.rpc('update_clinic_member', args);
    setBusyId(null);

    if (error) {
      if (isExpiredSessionError(error)) {
        expireSession();
        return;
      }
      setActionError(errorMessage(error));
      return;
    }
    await load();
  };

  const submitInvite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setInviteError(null);
    setCreatedInvite(null);
    setCopied(false);

    const email = inviteEmail.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email)) {
      setInviteError('Enter a valid email address for the invitee.');
      return;
    }
    if (!clinicId) return;

    setInviting(true);
    const { data, error } = await sb.rpc('create_clinic_invitation', {
      p_clinic_id: clinicId,
      p_email: email,
      p_role: inviteRole,
    });
    setInviting(false);

    if (error) {
      if (isExpiredSessionError(error)) {
        expireSession();
        return;
      }
      setInviteError(errorMessage(error));
      return;
    }

    const row = (Array.isArray(data) ? data[0] : data) as
      | { invitation_id?: string; token?: string; expires_at?: string }
      | null
      | undefined;

    if (!row?.token) {
      setInviteError('The invitation was created but no token was returned. Revoke it and try again.');
      await load();
      return;
    }

    const link = `${window.location.origin}/accept-invite?token=${encodeURIComponent(row.token)}`;
    setCreatedInvite({
      email,
      role: inviteRole,
      link,
      expiresAt: row.expires_at ?? '',
    });
    setInviteEmail('');
    await load();
  };

  const copyInviteLink = async () => {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(createdInvite.link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setInviteError('Could not copy automatically. Select the link and copy it manually.');
    }
  };

  const revokeInvitation = async (invitation: ClinicInvitation) => {
    setActionError(null);
    setBusyId(invitation.id);
    const { error } = await sb.rpc('revoke_clinic_invitation', { p_invitation_id: invitation.id });
    setBusyId(null);
    if (error) {
      if (isExpiredSessionError(error)) {
        expireSession();
        return;
      }
      setActionError(errorMessage(error));
      return;
    }
    await load();
  };

  return (
    <div className="stack">
      <Card
        title="Team members"
        description={`People with access to ${clinic?.name ?? 'this clinic'}. ${
          isAdmin
            ? 'Change roles, suspend access or adjust clinical permissions below.'
            : 'Only clinic administrators can change roles or access.'
        }`}
      >
        <div className="stack">
          {loadError ? <Alert tone="error">{loadError}</Alert> : null}
          {actionError ? (
            <Alert tone="error" onDismiss={() => setActionError(null)}>
              {actionError}
            </Alert>
          ) : null}

          {loading ? (
            <div className="loader-inline">
              <span className="spinner" aria-hidden="true" />
              <span>Loading team…</span>
            </div>
          ) : members.length === 0 ? (
            <div className="empty-state">
              <strong className="empty-title">No members found</strong>
              <p className="muted">Members appear here once they join the clinic.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Clinical records</th>
                    <th>Conflict override</th>
                    {isAdmin ? <th aria-label="Actions" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => {
                    const isSelf = member.user_id === currentUserId;
                    const locked = !isAdmin || isSelf || busyId === member.id;
                    const name = member.profiles?.full_name || member.profiles?.email || 'Team member';
                    const email = member.profiles?.email ?? '';
                    return (
                      <tr key={member.id} className={member.status !== 'active' ? 'muted-row' : undefined}>
                        <td>
                          <div className="cell-main">
                            {name}
                            {isSelf ? <span className="subtle"> (you)</span> : null}
                          </div>
                          {email && email !== name ? <div className="cell-sub">{email}</div> : null}
                        </td>
                        <td>
                          {isAdmin ? (
                            <select
                              className="select select-sm"
                              value={member.role}
                              disabled={locked}
                              aria-label={`Role for ${name}`}
                              onChange={(e) =>
                                void updateMember(member, { role: e.target.value as ClinicRole })
                              }
                            >
                              {ROLE_OPTIONS.map((option) => (
                                <option key={option} value={option}>
                                  {ROLE_LABELS[option]}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <Badge tone="neutral">{ROLE_LABELS[member.role]}</Badge>
                          )}
                        </td>
                        <td>
                          <Badge tone={statusTone(member.status)}>{statusLabel(member.status)}</Badge>
                        </td>
                        <td>
                          <label className="check-inline">
                            <input
                              type="checkbox"
                              checked={member.can_view_clinical}
                              disabled={locked || member.role === 'receptionist'}
                              onChange={(e) =>
                                void updateMember(member, { can_view_clinical: e.target.checked })
                              }
                            />
                            <span className="small">
                              {member.can_view_clinical ? 'Allowed' : 'No access'}
                            </span>
                          </label>
                        </td>
                        <td>
                          <label className="check-inline">
                            <input
                              type="checkbox"
                              checked={member.can_override_conflicts}
                              disabled={locked || member.role === 'receptionist'}
                              onChange={(e) =>
                                void updateMember(member, {
                                  can_override_conflicts: e.target.checked,
                                })
                              }
                            />
                            <span className="small">
                              {member.can_override_conflicts ? 'Allowed' : 'Not allowed'}
                            </span>
                          </label>
                        </td>
                        {isAdmin ? (
                          <td className="cell-actions">
                            {isSelf ? (
                              <span className="subtle">—</span>
                            ) : (
                              <Button
                                type="button"
                                variant={member.status === 'active' ? 'secondary' : 'primary'}
                                size="sm"
                                loading={busyId === member.id}
                                onClick={() =>
                                  void updateMember(member, {
                                    status: member.status === 'active' ? 'suspended' : 'active',
                                  })
                                }
                              >
                                {member.status === 'active' ? 'Suspend' : 'Reactivate'}
                              </Button>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      {isAdmin ? (
        <Card
          title="Invite a team member"
          description="Invitations are single use, tied to the invited email address and expire after seven days."
        >
          <div className="stack">
            <form className="stack" onSubmit={submitInvite} noValidate>
              {inviteError ? <Alert tone="error">{inviteError}</Alert> : null}
              <div className="form-grid">
                <Field label="Email address" htmlFor="invite-email" required>
                  <input
                    id="invite-email"
                    className="input"
                    type="email"
                    autoComplete="off"
                    placeholder="name@clinic.example"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    disabled={inviting}
                  />
                </Field>
                <Field label="Role" htmlFor="invite-role" required>
                  <select
                    id="invite-role"
                    className="select"
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as ClinicRole)}
                    disabled={inviting}
                  >
                    {ROLE_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {ROLE_LABELS[option]}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="row-end">
                <Button type="submit" loading={inviting}>
                  Create invitation
                </Button>
              </div>
            </form>

            {createdInvite ? (
              <div className="invite-link-box" role="status">
                <strong className="small">
                  Invitation link for {createdInvite.email} ({ROLE_LABELS[createdInvite.role]})
                </strong>
                <div className="invite-link-url">{createdInvite.link}</div>
                <div className="row-between">
                  <span className="subtle">
                    {createdInvite.expiresAt
                      ? `Expires ${formatDateTime(createdInvite.expiresAt)}.`
                      : 'Expires in seven days.'}{' '}
                    This link is shown once and cannot be retrieved later.
                  </span>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void copyInviteLink()}>
                    <Icon name="copy" size={15} />
                    {copied ? 'Copied' : 'Copy link'}
                  </Button>
                </div>
                <span className="subtle">
                  Share the link with the invitee. They sign in (or sign up) with this email address and
                  accept the invitation to join {clinic?.name ?? 'the clinic'}.
                </span>
              </div>
            ) : null}

            <div className="page-section">
              <h3 className="section-title">Pending invitations</h3>
              {invitations.length === 0 ? (
                <p className="muted small">No pending invitations.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Email</th>
                        <th>Role</th>
                        <th>Expires</th>
                        <th aria-label="Actions" />
                      </tr>
                    </thead>
                    <tbody>
                      {invitations.map((inv) => (
                        <tr key={inv.id}>
                          <td>{inv.email}</td>
                          <td>
                            <Badge tone="neutral">{ROLE_LABELS[inv.role]}</Badge>
                          </td>
                          <td className="small">{formatDateTime(inv.expires_at)}</td>
                          <td className="cell-actions">
                            <Button
                              type="button"
                              variant="danger"
                              size="sm"
                              loading={busyId === inv.id}
                              onClick={() => void revokeInvitation(inv)}
                            >
                              Revoke
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
