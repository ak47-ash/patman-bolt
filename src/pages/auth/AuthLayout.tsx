import type { ReactNode } from 'react';
import Icon from '../../components/Icon';

interface AuthLayoutProps {
  title: string;
  subtitle?: string;
  children: ReactNode;
}

/** Split-screen shell shared by login, signup, forgot-password and reset pages. */
export default function AuthLayout({ title, subtitle, children }: AuthLayoutProps) {
  return (
    <div className="auth-layout">
      <aside className="auth-aside">
        <div className="auth-brand">
          <span className="sidebar-brand-mark">
            <Icon name="tooth" size={20} />
          </span>
          Patman
        </div>
        <div className="auth-aside-copy">
          <h2>Run your dental practice from one calm workspace.</h2>
          <p>
            Patients, appointments, treatment plans and billing for modern dental clinics — organised,
            private and ready for the front desk.
          </p>
          <ul className="auth-aside-list">
            <li>Every clinic is a separate workspace with isolated records</li>
            <li>Role-based access for administrators, dentists and receptionists</li>
            <li>Built for Indian clinics — INR billing and Asia/Kolkata by default</li>
          </ul>
        </div>
        <div className="auth-aside-foot">Designed for multi-clinic dental practices in India.</div>
      </aside>

      <main className="auth-panel">
        <div className="auth-card">
          <div className="auth-mobile-brand">
            <span className="sidebar-brand-mark" style={{ width: 30, height: 30 }}>
              <Icon name="tooth" size={17} />
            </span>
            Patman
          </div>
          <div className="auth-card-head">
            <h1>{title}</h1>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
