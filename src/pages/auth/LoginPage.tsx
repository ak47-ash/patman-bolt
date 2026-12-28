import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { Alert, Button, Field } from '../../components/ui';
import AuthLayout from './AuthLayout';

export default function LoginPage() {
  const { signIn, notice, noticeTone, clearNotice } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Enter your email address and password.');
      return;
    }
    setSubmitting(true);
    const message = await signIn(email, password);
    setSubmitting(false);
    if (message) {
      setError(message);
      return;
    }
    navigate(from, { replace: true });
  };

  return (
    <AuthLayout title="Sign in" subtitle="Welcome back. Use your clinic account to continue.">
      <form className="form-stack" onSubmit={onSubmit} noValidate>
        {notice ? (
          <Alert tone={noticeTone} onDismiss={clearNotice}>
            {notice}
          </Alert>
        ) : null}
        {error ? <Alert tone="error">{error}</Alert> : null}

        <Field label="Email address" htmlFor="login-email" required>
          <input
            id="login-email"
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

        <Field label="Password" htmlFor="login-password" required>
          <input
            id="login-password"
            className="input"
            type="password"
            autoComplete="current-password"
            placeholder="Your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting}
          />
        </Field>

        <Button type="submit" block loading={submitting}>
          {submitting ? 'Signing in…' : 'Sign in'}
        </Button>

        <div className="auth-links">
          <Link to="/forgot-password">Forgot password?</Link>
          <span>
            New clinic? <Link to="/signup">Create an account</Link>
          </span>
        </div>
      </form>
    </AuthLayout>
  );
}
