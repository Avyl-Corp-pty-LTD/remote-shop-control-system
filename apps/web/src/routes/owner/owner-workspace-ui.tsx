import type { ReactNode } from 'react';
import { CircleAlert, WifiOff } from 'lucide-react';
import '../../styles/luna-financial-performance.css';
import '../../styles/luna-owner-workspaces.css';

/*
 * Presentation pieces for Owner workspaces (Sales, Customers) in the Financial Performance visual
 * language. They emit the same LUNA panel and `luna-fp-*` classes that page uses, so both pages
 * share one surface, card, row and status system. They hold no business logic.
 */

export function WorkspacePanel({
  id,
  title,
  description,
  children,
  className,
  actions,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
  actions?: ReactNode;
}) {
  return (
    <section
      id={id}
      className={`owner-card luna-panel luna-fp-panel${className ? ` ${className}` : ''}`}
      aria-labelledby={`${id}-title`}
    >
      <div className="luna-ws-panel-head">
        <h2 id={`${id}-title`}>{title}</h2>
        {actions}
      </div>
      {description && <p className="luna-fp-panel-description">{description}</p>}
      {children}
    </section>
  );
}

/** A description on the left and its value or status on the right. Use inside `<dl>`. */
export function InfoRow({
  label,
  children,
  note,
  emphasis = false,
}: {
  label: ReactNode;
  children: ReactNode;
  note?: ReactNode;
  emphasis?: boolean;
}) {
  return (
    <div className={emphasis ? 'luna-fp-row luna-fp-row-total' : 'luna-fp-row'}>
      <dt>{label}</dt>
      <dd>{children}</dd>
      {note && <dd className="luna-fp-row-note">{note}</dd>}
    </div>
  );
}

export function MetricCard({
  id,
  label,
  value,
  definition,
}: {
  id: string;
  label: string;
  value: ReactNode;
  definition?: ReactNode;
}) {
  return (
    <article className="owner-card luna-panel luna-fp-metric" aria-labelledby={id}>
      <h3 id={id}>{label}</h3>
      <span className="luna-fp-value luna-fp-value-large">{value}</span>
      {definition && <p className="luna-fp-definition">{definition}</p>}
    </article>
  );
}

export function MetricSkeleton({ count, label }: { count: number; label: string }) {
  return (
    <section aria-busy="true" aria-label={label} className="luna-fp-skeleton">
      <p className="luna-fp-inline-status" role="status">
        {label}…
      </p>
      <div className="luna-fp-metrics" aria-hidden="true">
        {Array.from({ length: count }, (_, index) => (
          <div key={index} className="owner-card luna-panel luna-fp-metric luna-ws-skeleton-card">
            <span className="luna-fp-skeleton-line luna-fp-skeleton-short" />
            <span className="luna-fp-skeleton-line luna-fp-skeleton-value" />
            <span className="luna-fp-skeleton-line" />
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * A purposeful state panel. `empty` is a genuine "nothing here" result; `failure` means the
 * information could not be confirmed and must never read as empty; `offline` waits for a connection.
 */
export function StatePanel({
  kind,
  title,
  children,
  action,
}: {
  kind: 'empty' | 'failure' | 'offline';
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section
      className={`owner-card luna-panel luna-ws-state${kind === 'empty' ? '' : ' luna-fp-failure'}`}
      data-kind={kind}
      role={kind === 'failure' ? 'alert' : 'status'}
    >
      <h2>
        {kind === 'failure' && <CircleAlert aria-hidden="true" className="luna-fp-heading-icon" />}
        {kind === 'offline' && <WifiOff aria-hidden="true" className="luna-fp-heading-icon" />}
        {title}
      </h2>
      <div className="luna-ws-state-body">{children}</div>
      {action && <div className="luna-fp-actions">{action}</div>}
    </section>
  );
}
