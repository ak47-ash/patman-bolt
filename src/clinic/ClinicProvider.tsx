import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useAuth } from '../auth/AuthProvider';
import { getSupabase } from '../lib/supabase';
import { errorMessage, isExpiredSessionError } from '../lib/errors';
import type { Clinic, ClinicRole, Membership } from '../lib/types';

interface ClinicContextValue {
  loading: boolean;
  error: string | null;
  memberships: Membership[];
  membership: Membership | null;
  clinic: Clinic | null;
  role: ClinicRole | null;
  refresh(): Promise<void>;
  setActiveClinic(clinicId: string): void;
  updateClinicLocal(clinic: Clinic): void;
}

const ClinicContext = createContext<ClinicContextValue | undefined>(undefined);

const STORAGE_PREFIX = 'patman.activeClinic:';

interface MembershipRow {
  id: string;
  role: ClinicRole;
  status: Membership['status'];
  can_view_clinical: boolean;
  can_override_conflicts: boolean;
  clinics: Clinic | null;
}

/**
 * Loads the signed-in user's clinic memberships and exposes the active clinic.
 * All data comes through Supabase RLS-protected queries using the anon key.
 */
export function ClinicProvider({ children }: { children: ReactNode }) {
  const { user, expireSession } = useAuth();
  const sb = getSupabase();
  const userId = user?.id ?? null;

  const [rows, setRows] = useState<Membership[]>([]);
  const [activeId, setActiveId] = useState<string | null>(() => {
    if (!userId) return null;
    try {
      return window.localStorage.getItem(`${STORAGE_PREFIX}${userId}`);
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!userId) {
      setRows([]);
      setLoading(false);
      return;
    }
    setError(null);
    const { data, error: queryError } = await sb
      .from('clinic_members')
      .select(
        'id, role, status, can_view_clinical, can_override_conflicts, clinics (id, name, slug, phone, email, address_line1, address_line2, city, state, pincode, country, timezone, currency, gstin, invoice_prefix, created_at, updated_at)',
      )
      .eq('user_id', userId)
      .eq('status', 'active');

    if (queryError) {
      if (isExpiredSessionError(queryError)) {
        await expireSession();
        return;
      }
      setError(errorMessage(queryError, 'Unable to load clinic details. Please try again.'));
      setLoading(false);
      return;
    }

    const memberships: Membership[] = ((data ?? []) as unknown as MembershipRow[])
      .filter((row) => row.clinics)
      .map((row) => ({
        membershipId: row.id,
        role: row.role,
        status: row.status,
        can_view_clinical: row.can_view_clinical,
        can_override_conflicts: row.can_override_conflicts,
        clinic: row.clinics as Clinic,
      }));

    setRows(memberships);
    setLoading(false);
  }, [sb, userId, expireSession]);

  useEffect(() => {
    setLoading(true);
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!userId) return;
    try {
      if (activeId) window.localStorage.setItem(`${STORAGE_PREFIX}${userId}`, activeId);
      else window.localStorage.removeItem(`${STORAGE_PREFIX}${userId}`);
    } catch {
      /* storage unavailable — selection simply won't persist */
    }
  }, [activeId, userId]);

  const membership = useMemo(() => {
    if (rows.length === 0) return null;
    return rows.find((m) => m.clinic.id === activeId) ?? rows[0];
  }, [rows, activeId]);

  const setActiveClinic = useCallback((clinicId: string) => setActiveId(clinicId), []);

  const updateClinicLocal = useCallback((clinic: Clinic) => {
    setRows((prev) =>
      prev.map((row) => (row.clinic.id === clinic.id ? { ...row, clinic } : row)),
    );
  }, []);

  const value = useMemo<ClinicContextValue>(
    () => ({
      loading,
      error,
      memberships: rows,
      membership,
      clinic: membership?.clinic ?? null,
      role: membership?.role ?? null,
      refresh,
      setActiveClinic,
      updateClinicLocal,
    }),
    [loading, error, rows, membership, refresh, setActiveClinic, updateClinicLocal],
  );

  return <ClinicContext.Provider value={value}>{children}</ClinicContext.Provider>;
}

export function useClinic(): ClinicContextValue {
  const ctx = useContext(ClinicContext);
  if (!ctx) throw new Error('useClinic must be used inside ClinicProvider');
  return ctx;
}
