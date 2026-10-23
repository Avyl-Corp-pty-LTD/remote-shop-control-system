import type {
  AttentionEnvelope,
  OwnerAttentionItem,
  RefundExecutionTask,
} from '@avyl/sync-contracts';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { getSupabaseClient } from '../../data/remote/client';
import { formatOwnerMoney, formatOwnerTime } from './owner-formatters';
import { RefundDetailPanel } from './RefundPresentation';
import { useOwnerRead } from './use-owner-read';

/** Items that failed the strict contract stay visible, with no actions and no destination (design §12.1). */
export function UnrecognisedAttentionItem({
  item,
}: {
  item: Extract<OwnerAttentionItem, { kind: 'unrecognised' | 'placeholder' }>;
}) {
  return (
    <section className="owner-attention-unrecognised" aria-label="Unrecognised attention item">
      <p role="status">
        Attention item this version of AVYL can&apos;t show yet. It is still open. Update AVYL or
        refresh.
      </p>
      <p>
        Severity:{' '}
        {item.severity === 'UNKNOWN'
          ? 'Unknown'
          : {
              CRITICAL: 'Critical',
              ACTION_REQUIRED: 'Action required',
              WARNING: 'Warning',
              INFORMATIONAL: 'Information',
            }[item.severity]}
      </p>
      {item.openedAt && (
        <p>
          Opened <time dateTime={item.openedAt}>{formatOwnerTime(item.openedAt)}</time>
        </p>
      )}
    </section>
  );
}

function refundTaskStatus(task: RefundExecutionTask): string {
  if (task.action === 'start') return 'Not started yet';
  if (task.attemptOutcome === 'unresolved')
    return 'Started; nobody has reported whether it went through';
  return 'Reported as not done';
}

function readRefundTasks(shopId: string) {
  const state = getSupabaseClient();
  if (state.kind !== 'ready') throw new Error('Refund steps are unavailable.');
  return ownerDashboardReads.refundTasks(state.client, shopId);
}

/**
 * O-5 read-only refund status (design §7.6). It shows the strict Attention detail and the refund
 * steps still open for this authorisation. It offers no actions and never claims that money moved.
 */
export function RefundStatusPanel({ item }: { item: AttentionEnvelope }) {
  const tasks = useOwnerRead('refundTasks', null, readRefundTasks);
  const own = tasks.data?.tasks.filter((task) => task.authorizationId === item.canonicalRef.id);
  return (
    <section className="owner-refund-status" aria-label="Refund status">
      <RefundDetailPanel value={item} />
      <section aria-labelledby={`refund-steps-${item.canonicalRef.id}`}>
        <h3 id={`refund-steps-${item.canonicalRef.id}`}>Refund steps still open</h3>
        {tasks.isError ? (
          <p role="status">Refund steps are unavailable.</p>
        ) : !tasks.data ? (
          <p role="status">Loading refund steps…</p>
        ) : own && own.length > 0 ? (
          <ul>
            {own.map((task) => (
              <li key={`${task.method}:${task.attemptId ?? 'none'}`}>
                {task.method === 'cash' ? 'Cash' : 'Card'} ·{' '}
                {formatOwnerMoney(task.amountToExecuteCents) ?? 'Amount unavailable'} ·{' '}
                {refundTaskStatus(task)}
              </li>
            ))}
          </ul>
        ) : (
          <p>No refund step is listed as still open. The refund may still need finalising.</p>
        )}
      </section>
    </section>
  );
}
