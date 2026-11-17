import { getSupabaseClient } from '../../data/remote/client';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { formatOwnerMoney } from './owner-formatters';
import { formatBusinessDate } from './report-period';
import { useOwnerRead } from './use-owner-read';

function readClient() {
  const client = getSupabaseClient();
  if (client.kind !== 'ready') throw new Error('Owner information is unavailable.');
  return client.client;
}

/**
 * Says where the cash carried across the closing-regime cutover came from. It reads the server's immutable record
 * and prints only what that record contains: nothing here computes, adds or relabels a value. It renders nothing
 * when the shop has no cutover anchor, while loading, or if the reader fails (the figure is supplementary).
 */
export function CashCutoverProvenance() {
  const read = useOwnerRead('cash-cutover-provenance', null, (shop) =>
    ownerDashboardReads.cashCutoverProvenanceV1(readClient(), shop),
  );
  const data = read.data;
  if (!data || !data.anchored) return null;
  const amount = formatOwnerMoney(data.countedCents);
  return (
    <div
      className="owner-card luna-panel luna-fp-banner"
      data-status="INFO"
      role="status"
      data-testid="cash-cutover-provenance"
    >
      <p className="luna-fp-banner-title">Carried-forward cash basis</p>
      <div className="luna-fp-muted luna-cash-banner-body">
        <p>
          Cash carried into the new closing method came from your last recorded count before closing
          was activated: <strong>{amount ?? 'an amount that could not be shown'}</strong>, counted
          in the {formatBusinessDate(data.anchorBusinessDate)} session. LUNA used that existing
          record as the starting point. It did not add a count, an opening float or any cash
          movement, and the earlier records are unchanged.
        </p>
        <p>
          {data.supersededBySessionBusinessDate
            ? `Since the ${formatBusinessDate(data.supersededBySessionBusinessDate)} session the starting point has been your Workers’ blind counts.`
            : 'Until the first blind count is closed, expected cash for the next session starts from this figure.'}
        </p>
      </div>
    </div>
  );
}
