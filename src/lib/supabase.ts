import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Prefer build-time Vite env; fall back to runtime /env.js written by the
// static server from the deployed branch environment values.
const runtimeEnv = typeof window !== 'undefined' ? window.__APP_ENV__ : undefined;
const url = (import.meta.env.VITE_SUPABASE_URL || runtimeEnv?.supabaseUrl || '').trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || runtimeEnv?.supabaseAnonKey || '').trim();

export const isSupabaseConfigured = url.length > 0 && anonKey.length > 0;

let client: SupabaseClient | null = null;

/**
 * Returns the shared browser Supabase client.
 * Only the public anon/publishable key is ever used in the browser; the
 * service-role key must never be referenced by frontend code.
 */
export function getSupabase(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error('Supabase is not configured for this environment.');
  }
  if (!client) {
    client = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
    });
  }
  return client;
}
