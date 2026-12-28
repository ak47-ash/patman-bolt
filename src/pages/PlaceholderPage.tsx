import Icon from '../components/Icon';
import type { IconName } from '../lib/permissions';

interface PlaceholderPageProps {
  title: string;
  icon: IconName;
  description: string;
  planned: string[];
  note?: string;
}

/**
 * Placeholder for modules delivered in later chunks. Intentionally contains no
 * mock patients, appointments, invoices or clinical data.
 */
export default function PlaceholderPage({ title, icon, description, planned, note }: PlaceholderPageProps) {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
      </header>

      <div className="placeholder-panel">
        <div className="placeholder-icon">
          <Icon name={icon} size={24} />
        </div>
        <h2>{title} is coming next</h2>
        <p>
          This section is part of the application shell for Chunk 1. No records are created or stored here
          yet — the workflow will be built in a later chunk after administrator review.
        </p>
        {note ? <p className="subtle">{note}</p> : null}
        <ul className="auth-aside-list" style={{ textAlign: 'left', color: 'var(--text-muted)' }}>
          {planned.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
