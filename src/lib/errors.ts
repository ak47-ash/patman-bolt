type ErrorLike = {
  message?: string;
  code?: string;
  details?: string;
  hint?: string;
  status?: number;
};

function asErrorLike(error: unknown): ErrorLike {
  if (!error) return {};
  if (typeof error === 'string') return { message: error };
  if (typeof error === 'object') return error as ErrorLike;
  return {};
}

/**
 * Detects auth/session expiry problems so callers can bounce the user back to
 * the login screen instead of showing a generic failure.
 */
export function isExpiredSessionError(error: unknown): boolean {
  const e = asErrorLike(error);
  const code = e.code ?? '';
  const message = (e.message ?? '').toLowerCase();
  if (code === 'PGRST301' || code === 'PGRST303' || code === '42501_JWT') return true;
  if (code === '401' || e.status === 401) return true;
  return (
    message.includes('jwt expired') ||
    message.includes('jwt is expired') ||
    message.includes('invalid jwt') ||
    message.includes('invalid claim: missing sub claim') ||
    message.includes('session not found')
  );
}

/**
 * Converts Supabase / PostgreSQL error payloads into user-facing copy.
 */
export function errorMessage(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  const e = asErrorLike(error);
  const raw = (e.message ?? '').trim();
  const lower = raw.toLowerCase();

  if (!raw) return fallback;

  if (lower.includes('invalid login credentials')) return 'Incorrect email or password. Please try again.';
  if (lower.includes('email not confirmed')) return 'Please confirm your email address before signing in.';
  if (lower.includes('user already registered') || lower.includes('already been registered')) {
    return 'An account with this email already exists. Try signing in instead.';
  }
  if (lower.includes('password should be at least')) return 'Please choose a password of at least 8 characters.';
  if (lower.includes('email rate limit') || lower.includes('over_email_send_rate_limit')) {
    return 'Too many emails requested. Please wait a few minutes and try again.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Too many attempts. Please wait a moment and try again.';
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network request failed')) {
    return 'Unable to reach the server. Check your internet connection and try again.';
  }
  if (lower.includes('row-level security') || lower.includes('permission denied')) {
    return 'You do not have permission to perform this action for this clinic.';
  }
  if (lower.includes('duplicate key') && lower.includes('slug')) {
    return 'That clinic name is already in use. Please try a different name.';
  }
  return raw;
}

export function isExpiredSessionMessage(error: unknown): boolean {
  return isExpiredSessionError(error);
}
