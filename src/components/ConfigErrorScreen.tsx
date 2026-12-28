import Icon from './Icon';

/**
 * Rendered when the public Supabase environment variables are missing, so the
 * app fails loudly and safely instead of issuing unauthenticated requests.
 */
export default function ConfigErrorScreen() {
  return (
    <div className="loader-screen">
      <div className="card" style={{ maxWidth: 520, width: '100%' }}>
        <div className="card-body stack">
          <div className="placeholder-icon">
            <Icon name="shield" size={24} />
          </div>
          <div>
            <h1 style={{ fontSize: '1.25rem' }}>Supabase configuration missing</h1>
            <p className="muted" style={{ marginTop: 8 }}>
              Patman needs a Supabase project URL and its public anon (publishable) key before it can sign
              you in. Set the following environment variables and restart the app:
            </p>
          </div>
          <ul className="auth-aside-list" style={{ margin: 0, color: 'var(--text-muted)' }}>
            <li>
              <code>VITE_SUPABASE_URL</code> — your Supabase project URL (https://…supabase.co)
            </li>
            <li>
              <code>VITE_SUPABASE_ANON_KEY</code> — the project&apos;s public anon / publishable key
            </li>
          </ul>
          <p className="subtle">
            Only the public anon key belongs in the browser. Never add the service-role key here.
          </p>
        </div>
      </div>
    </div>
  );
}
