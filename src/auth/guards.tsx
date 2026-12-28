import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from './AuthProvider';
import { useClinic } from '../clinic/ClinicProvider';
import { FullPageLoader } from '../components/ui';

/**
 * Requires an authenticated Supabase session. Unauthenticated visitors are
 * redirected to /login and returned to the requested page after signing in.
 */
export function RequireAuth() {
  const { session, loading } = useAuth();
  const location = useLocation();

  if (loading) return <FullPageLoader label="Checking your session…" />;
  if (!session) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  return <Outlet />;
}

/** Login / signup / forgot-password pages: hidden once authenticated. */
export function GuestOnly() {
  const { session, loading } = useAuth();

  if (loading) return <FullPageLoader label="Loading…" />;
  if (session) return <Navigate to="/" replace />;
  return <Outlet />;
}

/**
 * Requires a signed-in user who belongs to at least one clinic. Users without
 * a clinic are sent to onboarding; returning users with an accepted invitation
 * are sent there when they arrive through an invite link.
 */
export function RequireClinic() {
  const { loading, memberships } = useClinic();

  if (loading) return <FullPageLoader label="Loading your clinic…" />;
  if (memberships.length === 0) return <Navigate to="/onboarding" replace />;
  return <Outlet />;
}

/**
 * Clinical pages are hidden from roles without clinical-record permission
 * (receptionists by default). This is a UX guard; Supabase RLS enforces it.
 */
export function RequireClinicalAccess() {
  const { loading, membership } = useClinic();

  if (loading) return <FullPageLoader label="Loading…" />;
  if (!membership?.can_view_clinical) return <Navigate to="/" replace />;
  return <Outlet />;
}

/** Layout route that wraps the protected app pages with clinic context. */
export function ClinicGate({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
