import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { useClinic } from '../clinic/ClinicProvider';
import { ROLE_LABELS, visibleNavItems } from '../lib/permissions';
import Icon from './Icon';
import { Badge } from './ui';

function initials(name: string | null | undefined, fallback: string): string {
  const source = (name ?? fallback).trim();
  if (!source) return '?';
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/** Authenticated application frame: sidebar navigation, clinic switcher, top bar. */
export default function AppShell() {
  const { user, signOut } = useAuth();
  const { membership, memberships, clinic, setActiveClinic } = useClinic();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  const items = visibleNavItems(membership);
  const displayName =
    (user?.user_metadata?.full_name as string | undefined)?.trim() || user?.email || 'Clinic user';
  const email = user?.email ?? '';

  const onSignOut = async () => {
    setSigningOut(true);
    await signOut();
    setSigningOut(false);
  };

  return (
    <div className={`app-shell${navOpen ? ' nav-open' : ''}`}>
      <button
        type="button"
        className="mobile-overlay"
        aria-label="Close navigation"
        onClick={() => setNavOpen(false)}
      />

      <aside className="sidebar" aria-label="Primary navigation">
        <div className="sidebar-brand">
          <span className="sidebar-brand-mark">
            <Icon name="tooth" size={19} />
          </span>
          <div className="sidebar-brand-text">
            <strong>Patman</strong>
            <span>Dental Clinic Suite</span>
          </div>
        </div>

        <nav aria-label="Main">
          <div className="sidebar-section-label">Workspace</div>
          <div className="nav-list" style={{ marginTop: 8 }}>
            {items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
              >
                <Icon name={item.icon} size={17} />
                <span>{item.label}</span>
              </NavLink>
            ))}
          </div>
        </nav>

        <div className="sidebar-foot">
          <div className="sidebar-user">
            <span className="avatar">{initials(displayName, email)}</span>
            <div className="sidebar-user-copy">
              <strong>{displayName}</strong>
              <span>{membership ? ROLE_LABELS[membership.role] : email}</span>
            </div>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onSignOut} disabled={signingOut}>
            <Icon name="logout" size={16} />
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button
            type="button"
            className="btn btn-ghost btn-sm menu-toggle"
            onClick={() => setNavOpen((open) => !open)}
            aria-label="Open navigation"
            aria-expanded={navOpen}
          >
            <Icon name="menu" size={18} />
          </button>

          <div className="topbar-clinic">
            {memberships.length > 1 ? (
              <>
                <label htmlFor="clinic-switcher" className="subtle">
                  Clinic
                </label>
                <select
                  id="clinic-switcher"
                  className="select"
                  style={{ width: 'auto', minWidth: 180, minHeight: 34, padding: '0.3rem 0.5rem' }}
                  value={clinic?.id ?? ''}
                  onChange={(e) => setActiveClinic(e.target.value)}
                >
                  {memberships.map((m) => (
                    <option key={m.clinic.id} value={m.clinic.id}>
                      {m.clinic.name}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <span className="topbar-clinic-name">{clinic?.name}</span>
            )}
          </div>

          <div className="topbar-spacer" />

          <div className="topbar-role">
            {membership ? <Badge tone="brand">{ROLE_LABELS[membership.role]}</Badge> : null}
          </div>
        </header>

        <main id="main-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
