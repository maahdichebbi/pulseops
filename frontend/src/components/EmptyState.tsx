import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  tone?: 'neutral' | 'good';
}

/** Centered icon + title + message (+ optional action) for "nothing here" states. */
export function EmptyState({ icon: Icon, title, children, action, tone = 'neutral' }: EmptyStateProps) {
  return (
    <div className={`empty-state empty-state-${tone}`}>
      <div className="empty-state-icon" aria-hidden="true">
        <Icon size={22} />
      </div>
      <div className="empty-state-title">{title}</div>
      {children && <div className="empty-state-text">{children}</div>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}
