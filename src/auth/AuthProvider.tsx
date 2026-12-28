import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { getSupabase } from '../lib/supabase';
import { errorMessage } from '../lib/errors';

export type NoticeTone = 'info' | 'error';

export interface AuthContextValue {
  session: Session | null;
  user: User | null;
  loading: boolean;
  /** Persistent banner such as "session expired" shown on the login screen. */
  notice: string | null;
  noticeTone: NoticeTone;
  /** True after a password-recovery link was opened (PASSWORD_RECOVERY event). */
  passwordRecovery: boolean;
  signIn(email: string, password: string): Promise<string | null>;
  signUp(
    email: string,
    password: string,
    fullName: string,
  ): Promise<{ error: string | null; needsEmailConfirmation: boolean }>;
  signOut(): Promise<void>;
  requestPasswordReset(email: string): Promise<string | null>;
  updatePassword(password: string): Promise<string | null>;
  expireSession(): Promise<void>;
  clearNotice(): void;
  clearPasswordRecovery(): void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Please sign in again.';

export function AuthProvider({ children }: { children: ReactNode }) {
  const sb = getSupabase();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<NoticeTone>('info');
  const [passwordRecovery, setPasswordRecovery] = useState(false);

  const hadSession = useRef(false);
  const suppressSignedOutNotice = useRef(false);

  useEffect(() => {
    let cancelled = false;

    const { data: sub } = sb.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordRecovery(true);
      }
      if (event === 'SIGNED_OUT') {
        if (!suppressSignedOutNotice.current && hadSession.current) {
          setNotice(SESSION_EXPIRED_MESSAGE);
          setNoticeTone('error');
        }
        suppressSignedOutNotice.current = false;
      }
      if (event === 'SIGNED_IN') {
        // A fresh sign-in clears any stale expiry banner.
        setNotice(null);
      }
      hadSession.current = Boolean(nextSession);
      setSession(nextSession);
      setLoading(false);
    });

    sb.auth
      .getSession()
      .then(({ data }) => {
        if (cancelled) return;
        hadSession.current = Boolean(data.session);
        setSession(data.session);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [sb]);

  // Safety net: if a session passes its expiry and cannot be refreshed, force
  // the user back to the login screen instead of leaving a dead session.
  useEffect(() => {
    const interval = window.setInterval(async () => {
      const { data } = await sb.auth.getSession();
      const current = data.session;
      if (!current) return;
      const expiresAt = (current.expires_at ?? 0) * 1000;
      if (expiresAt > 0 && expiresAt <= Date.now()) {
        const { data: refreshed, error } = await sb.auth.refreshSession();
        if (error || !refreshed.session) {
          suppressSignedOutNotice.current = true;
          setNotice(SESSION_EXPIRED_MESSAGE);
          setNoticeTone('error');
          await sb.auth.signOut();
        }
      }
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [sb]);

  const signIn = useCallback(
    async (email: string, password: string): Promise<string | null> => {
      const { error } = await sb.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
      if (error) return errorMessage(error, 'Unable to sign in. Please try again.');
      setNotice(null);
      return null;
    },
    [sb],
  );

  const signUp = useCallback(
    async (
      email: string,
      password: string,
      fullName: string,
    ): Promise<{ error: string | null; needsEmailConfirmation: boolean }> => {
      const { data, error } = await sb.auth.signUp({
        email: email.trim().toLowerCase(),
        password,
        options: {
          data: { full_name: fullName.trim() },
          emailRedirectTo: `${window.location.origin}/login`,
        },
      });
      if (error) return { error: errorMessage(error, 'Unable to create the account. Please try again.'), needsEmailConfirmation: false };
      return { error: null, needsEmailConfirmation: !data.session };
    },
    [sb],
  );

  const signOut = useCallback(async (): Promise<void> => {
    suppressSignedOutNotice.current = true;
    setNotice(null);
    setPasswordRecovery(false);
    await sb.auth.signOut();
  }, [sb]);

  const requestPasswordReset = useCallback(
    async (email: string): Promise<string | null> => {
      const { error } = await sb.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) return errorMessage(error, 'Unable to send the reset email. Please try again.');
      return null;
    },
    [sb],
  );

  const updatePassword = useCallback(
    async (password: string): Promise<string | null> => {
      const { error } = await sb.auth.updateUser({ password });
      if (error) return errorMessage(error, 'Unable to update the password. Please try again.');
      setPasswordRecovery(false);
      return null;
    },
    [sb],
  );

  const expireSession = useCallback(async (): Promise<void> => {
    suppressSignedOutNotice.current = true;
    setNotice(SESSION_EXPIRED_MESSAGE);
    setNoticeTone('error');
    await sb.auth.signOut();
  }, [sb]);

  const clearNotice = useCallback(() => setNotice(null), []);
  const clearPasswordRecovery = useCallback(() => setPasswordRecovery(false), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      loading,
      notice,
      noticeTone,
      passwordRecovery,
      signIn,
      signUp,
      signOut,
      requestPasswordReset,
      updatePassword,
      expireSession,
      clearNotice,
      clearPasswordRecovery,
    }),
    [
      session,
      loading,
      notice,
      noticeTone,
      passwordRecovery,
      signIn,
      signUp,
      signOut,
      requestPasswordReset,
      updatePassword,
      expireSession,
      clearNotice,
      clearPasswordRecovery,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
