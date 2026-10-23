import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  CircleDot,
  Clock,
  type LucideIcon,
} from 'lucide-react';
import {
  workerHeadlineCopy,
  type WorkerHeadlineKey,
} from '../../features/resolution/worker-presentation';

const ICONS: Record<WorkerHeadlineKey, { readonly icon: LucideIcon; readonly tone: string }> = {
  pending_sync: { icon: Clock, tone: 'pending' },
  pending_check: { icon: CircleDashed, tone: 'pending' },
  awaiting_dependency: { icon: Clock, tone: 'pending' },
  accepted: { icon: Check, tone: 'ok' },
  confirmed_by_shop_records: { icon: CheckCircle2, tone: 'ok' },
  rejected: { icon: CircleAlert, tone: 'attention' },
  needs_attention: { icon: CircleAlert, tone: 'attention' },
  local_recovery: { icon: CircleDot, tone: 'attention' },
  claim_unconfirmed: { icon: CircleDashed, tone: 'attention' },
  claim_submitted: { icon: CircleDot, tone: 'pending' },
  claim_envelope_unreadable: { icon: AlertTriangle, tone: 'alarm' },
  integrity_alarm: { icon: AlertTriangle, tone: 'alarm' },
};

/** Status chip: icon plus words, never colour alone (design §6.1, A11Y-T1). */
export function SavedItemChip({ headline }: { readonly headline: WorkerHeadlineKey }) {
  const { icon: Icon, tone } = ICONS[headline];
  return (
    <strong className={`worker-saved-chip worker-saved-chip-${tone}`}>
      <Icon aria-hidden="true" size={16} />
      {workerHeadlineCopy[headline].label}
    </strong>
  );
}
