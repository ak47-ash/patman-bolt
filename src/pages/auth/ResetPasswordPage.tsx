import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { Alert, Button, Field } from '../../components/ui';
import AuthLayout from './AuthLayout';

const MIN_PASSWORD_LENGTH = 8;

/**
 * Landing page for Supabase password-recovery links. The Supabase client
 * exchanges the recovery code for a short-lived session when the page loads;
 * without that session (expired or reused link) we ask for a fresh email.
 */
export default function ResetPasswordPage() {
  const { session, loading, updatePassword } = useAuth();
  const navigate = useNavigate();

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirmPassword) {
      setError('The passwords do not match.');
      return;
    }

    setSubmitting(true);
    const message = await updatePassword(password);
    setSubmitting(false);
    if (message) {
      setError(message);
      return;
    }
    navigate('/', { replace: true });
  };

  if (loading) {
    return (
      <AuthLayout title="Checking reset link…">
        <div className="loader-inline">
          <span className="spinner" aria-hidden="true" />
          Verifying your password reset link.
        </div>
      </AuthLayout>
    );
  }

  if (!session) {
    return (
      <AuthLayout title="Reset link expired" subtitle="This password reset link is no longer valid.">
        <div className="form-stack">
          <Alert tone="warning">
            Password reset links can only be used once and expire quickly. Request a new one to continue.
          </Alert>
          <Link className="btn btn-primary btn-block" to="/forgot-password">
            Request a new reset link
          </Link>
          <div className="auth-links">
            <Link to="/login">Back to sign in</Link>
            <span />
          </div>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Choose a new password" subtitle="Enter and confirm your new password below.">
      <form className="form-stack" onSubmit={onSubmit} noValidate>
        {error ? <Alert tone="error">{error}</Alert> : null}

        <Field
          label="New password"
          htmlFor="reset-password"
          required
          hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
        >
          <input
            id="reset-password"
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder="New password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting}
            autoFocus
          />
        </Field>

        <Field label="Confirm new password" htmlFor="reset-confirm" required>
          <input
            id="reset-confirm"
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder="Re-enter the new password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={submitting}
          />
        </Field>

        <Button type="submit" block loading={submitting}>
          {submitting ? 'Updating password…' : 'Update password'}
        </Button>
      </form>
    </AuthLayout>
  );
}
