import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { Alert, Button, Field } from '../../components/ui';
import AuthLayout from './AuthLayout';

export default function ForgotPasswordPage() {
  const { requestPasswordReset } = useAuth();

  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!email.trim()) {
      setError('Enter the email address associated with your account.');
      return;
    }
    setSubmitting(true);
    const message = await requestPasswordReset(email);
    setSubmitting(false);
    if (message) {
      setError(message);
      return;
    }
    setSent(true);
  };

  return (
    <AuthLayout title="Reset your password" subtitle="We will email you a secure link to choose a new password.">
      {sent ? (
        <div className="form-stack">
          <Alert tone="success">
            If an account exists for <strong>{email.trim().toLowerCase()}</strong>, a password reset link is
            on its way. The link expires shortly, so use it soon.
          </Alert>
          <p className="subtle">Did not receive it? Check your spam folder or try again in a few minutes.</p>
          <Link className="btn btn-secondary btn-block" to="/login">
            Back to sign in
          </Link>
        </div>
      ) : (
        <form className="form-stack" onSubmit={onSubmit} noValidate>
          {error ? <Alert tone="error">{error}</Alert> : null}

          <Field label="Email address" htmlFor="forgot-email" required>
            <input
              id="forgot-email"
              className="input"
              type="email"
              autoComplete="email"
              placeholder="you@clinic.in"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={submitting}
              autoFocus
            />
          </Field>

          <Button type="submit" block loading={submitting}>
            {submitting ? 'Sending link…' : 'Send reset link'}
          </Button>

          <div className="auth-links">
            <Link to="/login">Back to sign in</Link>
            <span />
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
