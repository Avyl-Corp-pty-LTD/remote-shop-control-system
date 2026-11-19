import type { ReactNode } from 'react';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';

/** Page heading used by the Worker workspaces: one h1, an optional eyebrow and a short line. */
export function WorkerPageHeader({
  eyebrow,
  title,
  titleId,
  children,
}: {
  readonly eyebrow?: string;
  readonly title: string;
  readonly titleId: string;
  readonly children?: ReactNode;
}) {
  return (
    <header className="worker-luna-page-header">
      {eyebrow ? <p className="worker-eyebrow">{eyebrow}</p> : null}
      <h1 id={titleId}>{title}</h1>
      {children ? <div className="worker-luna-page-intro">{children}</div> : null}
    </header>
  );
}

/**
 * One Worker action. An available action is a link to its existing focused route; an unavailable
 * one stays visible as a disabled control with the reason beside it, so nothing is hidden and
 * nothing looks usable when the authoritative state says it is not.
 */
export function WorkerActionTile({
  id,
  to,
  icon: Icon,
  title,
  description,
  available = true,
  unavailableReason,
  emphasis = 'normal',
}: {
  readonly id: string;
  readonly to: string;
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description?: string;
  readonly available?: boolean;
  readonly unavailableReason?: string;
  readonly emphasis?: 'normal' | 'attention';
}) {
  const helpId = `${id}-help`;
  const titleId = `${id}-title`;
  const help = available ? description : (unavailableReason ?? description);
  const body = (
    <>
      <span aria-hidden="true" className="worker-luna-tile-icon">
        <Icon size={22} />
      </span>
      <span className="worker-luna-tile-text">
        <span className="worker-luna-tile-title" id={titleId}>
          {title}
        </span>
        {help ? (
          <span className="worker-luna-tile-help" id={helpId}>
            {help}
          </span>
        ) : null}
      </span>
      {available ? (
        <ChevronRight aria-hidden="true" className="worker-luna-tile-chevron" size={18} />
      ) : null}
    </>
  );
  const className = `worker-luna-tile${emphasis === 'attention' ? ' worker-luna-tile-attention' : ''}`;
  return available ? (
    <Link
      aria-describedby={help ? helpId : undefined}
      aria-labelledby={titleId}
      className={className}
      to={to}
    >
      {body}
    </Link>
  ) : (
    <button
      aria-describedby={help ? helpId : undefined}
      aria-labelledby={titleId}
      className={className}
      disabled
      type="button"
    >
      {body}
    </button>
  );
}

/** A titled group of related actions inside a workspace. */
export function WorkerActionGroup({
  id,
  title,
  description,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly description?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="worker-luna-group" id={id}>
      <div className="worker-luna-group-head">
        <h2 id={`${id}-title`}>{title}</h2>
        {description ? <div className="worker-luna-group-intro">{description}</div> : null}
      </div>
      <div className="worker-luna-tiles">{children}</div>
    </section>
  );
}
