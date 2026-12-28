import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { Alert, Button, Field } from '../../components/ui';
import AuthLayout from './AuthLayout';

const MIN_PASSWORD_LENGTH = 8;

export default function SignupPage() {
  const { signUp } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirmationSent, setConfirmationSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!fullName.trim()) {
      setError('Enter the name you would like displayed for your clinic account.');
      return;
    }
    if (!email.trim()) {
      setError('Enter your email address.');
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirmPassword) {
      setError('The passwords do not match.');
      return;
    }

    setSubmitting(true);
    const result = await signUp(email, password, fullName);
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
      return;
    }
    if (result.needsEmailConfirmation) {
      setConfirmationSent(true);
      return;
    }
    navigate('/', { replace: true });
  };

  if (confirmationSent) {
    return (
      <AuthLayout title="Check your inbox" subtitle="One more step to activate your clinic account.">
        <div className="form-stack">
          <Alert tone="success">
            We sent a confirmation link to <strong>{email.trim().toLowerCase()}</strong>. Open it to confirm
            your email, then sign in.
          </Alert>
          <p className="subtle">
            Cannot find the email? Check your spam folder, or wait a minute and try signing in.
          </p>
          <Link className="btn btn-primary btn-block" to="/login">
            Go to sign in
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create your account"
      subtitle="The first account for a clinic becomes its administrator."
    >
      <form className="form-stack" onSubmit={onSubmit} noValidate>
        {error ? <Alert tone="error">{error}</Alert> : null}

        <Field label="Full name" htmlFor="signup-name" required>
          <input
            id="signup-name"
            className="input"
            type="text"
            autoComplete="name"
            placeholder="Dr. Asha Sharma"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            disabled={submitting}
            autoFocus
          />
        </Field>

        <Field label="Email address" htmlFor="signup-email" required>
          <input
            id="signup-email"
            className="input"
            type="email"
            autoComplete="email"
            placeholder="you@clinic.in"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
          />
        </Field>

        <Field
          label="Password"
          htmlFor="signup-password"
          required
          hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
        >
          <input
            id="signup-password"
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder="Create a password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting}
          />
        </Field>

        <Field label="Confirm password" htmlFor="signup-confirm" required>
          <input
            id="signup-confirm"
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder="Re-enter the password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={submitting}
          />
        </Field>

        <Button type="submit" block loading={submitting}>
          {submitting ? 'Creating account…' : 'Create account'}
        </Button>

        <div className="auth-links">
          <span />
          <span>
            Already registered? <Link to="/login">Sign in</Link>
          </span>
        </div>
      </form>
    </AuthLayout>
  );
}
