import { Link } from 'react-router-dom';
import { Banknote, Landmark, PackageSearch, type LucideIcon } from 'lucide-react';
import { WorkerUndoClosing } from './WorkerUndoClosing';

export type WorkerClosingStep = 'stock' | 'cash' | 'deposit';

const STEPS: readonly {
  readonly id: WorkerClosingStep;
  readonly to: string;
  readonly label: string;
  readonly hint: string;
  readonly icon: LucideIcon;
}[] = [
  {
    id: 'stock',
    to: '/worker/stock-count',
    label: 'Count stock',
    hint: 'What you can see',
    icon: PackageSearch,
  },
  {
    id: 'cash',
    to: '/worker/cash-count',
    label: 'Count cash',
    hint: 'Then close the shop',
    icon: Banknote,
  },
  {
    id: 'deposit',
    to: '/worker/cash-deposits',
    label: 'Bank deposit custody',
    hint: 'Only when cash is handed over',
    icon: Landmark,
  },
];

/**
 * The closing journey shared by the Worker closing screens. Every step is a plain link to its
 * existing route; the current step is marked for assistive technology and never disabled, so the
 * Worker can always move between the closing screens. It carries no stock or cash figures.
 */
export function WorkerClosingJourney({ current }: { readonly current: WorkerClosingStep }) {
  return (
    <div className="worker-count-journey-wrap">
      <nav aria-label="Closing steps" className="worker-count-journey">
        <ol>
          {STEPS.map((step, position) => {
            const Icon = step.icon;
            const isCurrent = step.id === current;
            return (
              <li key={step.id}>
                <Link
                  aria-current={isCurrent ? 'step' : undefined}
                  className="worker-count-journey-step"
                  data-current={isCurrent ? 'true' : undefined}
                  to={step.to}
                >
                  <span aria-hidden="true" className="worker-count-journey-badge">
                    <Icon size={16} />
                  </span>
                  <span className="worker-count-journey-text">
                    <strong>
                      <span className="worker-count-journey-number">{position + 1}. </span>
                      {step.label}
                    </strong>
                    <span>{step.hint}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      </nav>
      <WorkerUndoClosing />
    </div>
  );
}
