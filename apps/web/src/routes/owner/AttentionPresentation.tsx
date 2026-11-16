import { Link } from 'react-router-dom';
import { AlertTriangle, CircleHelp, Info, ShieldAlert } from 'lucide-react';
import type { AttentionEnvelope, OwnerAttentionItem } from '@avyl/sync-contracts';
import { formatOwnerQuantity, formatOwnerTime } from './owner-formatters';
import { Money } from './OwnerMoney';
import { UnrecognisedAttentionItem } from './AttentionItemViews';
import {
  attentionTitle,
  isRefundAttention,
  reasonCopy,
  riskCopy,
  severityClassName,
  severityCopy,
  severityText,
  type AttentionEntry,
} from './attention-presentation';

/* Small Attention components shared by Shop Attention and the Home preview. */

export function SeverityIcon({ severity }: { severity: OwnerAttentionItem['severity'] }) {
  return severity === 'CRITICAL' ? (
    <ShieldAlert aria-hidden="true" />
  ) : severity === 'WARNING' ? (
    <AlertTriangle aria-hidden="true" />
  ) : severity === 'INFORMATIONAL' ? (
    <Info aria-hidden="true" />
  ) : (
    <CircleHelp aria-hidden="true" />
  );
}

/** A severity badge: an icon plus the canonical severity in words (never colour alone). */
export function SeverityBadge({ severity }: { severity: OwnerAttentionItem['severity'] }) {
  return (
    <span className="luna-attn-severity" data-severity={severity}>
      <SeverityIcon severity={severity} />
      {severityText(severity)}
    </span>
  );
}

function AttentionAmount({ item }: { item: AttentionEnvelope }) {
  if (item.params.amountCents === undefined || item.type === 'A4') return null;
  // An approved refund amount is not a payout; only a reported and finalised refund moves money.
  return (
    <p>
      {isRefundAttention(item) && 'Authorised amount: '}
      <Money cents={item.params.amountCents} />
    </p>
  );
}

export function AttentionEnvelopeSummary({ item }: { item: AttentionEnvelope }) {
  return (
    <>
      <AttentionAmount item={item} />
      {item.params.reasonCode && <p>{reasonCopy[item.params.reasonCode]}</p>}
      {item.params.productName && <p>{item.params.productName}</p>}
      {item.params.customerName && <p>{item.params.customerName}</p>}
      {item.params.quantityThousandths && (
        <p>{formatOwnerQuantity(item.params.quantityThousandths, 'units')}</p>
      )}
      {item.effectRisk && <p>{riskCopy[item.effectRisk]}</p>}
    </>
  );
}

/** Home preview link: the Attention page itself for items reviewed there. */
function HomeDestinationLink({ item }: { item: AttentionEnvelope }) {
  if (item.actionRoute === 'refund') {
    return item.canonicalRef.saleId ? (
      <Link to={`/owner/reports/sale/${item.canonicalRef.saleId}`}>
        Open original sale and refund history
      </Link>
    ) : null;
  }
  const label = {
    attention: 'Open Attention',
    cash: 'Open Cash',
    stock: 'Open Stock',
    credit: 'Open Credit',
    sales: 'Open Sales',
    system: 'System status',
  }[item.actionRoute];
  return (
    <Link to={item.actionRoute === 'system' ? '/owner#system' : `/owner/${item.actionRoute}`}>
      {label}
    </Link>
  );
}

/** Read-only rows for the Home Attention preview (no review controls). */
export function AttentionPreviewRows({ entries }: { entries: readonly AttentionEntry[] }) {
  return (
    <ol className="owner-attention-list">
      {entries.map(({ item: entry, key }) => {
        if (entry.kind !== 'envelope')
          return (
            <li
              key={key}
              className={`owner-attention owner-attention-unrecognised-row${severityClassName(entry.severity)}`}
            >
              <span className="owner-severity-label">
                <SeverityIcon severity={entry.severity} /> {severityText(entry.severity)}
              </span>
              <div>
                <h3>Unrecognised attention item</h3>
                <UnrecognisedAttentionItem item={entry} />
              </div>
            </li>
          );
        const item = entry.value;
        return (
          <li key={key} className={`owner-attention${severityClassName(item.severity)}`}>
            <span className="owner-severity-label">
              <SeverityIcon severity={item.severity} /> {severityCopy[item.severity]}
            </span>
            <div>
              <h3>{attentionTitle(item)}</h3>
              <AttentionEnvelopeSummary item={item} />
              <time dateTime={item.openedAt}>{formatOwnerTime(item.openedAt)}</time>
              {item.childReasons.length > 0 && (
                <details>
                  <summary>Supporting details</summary>
                  <ul>
                    {item.childReasons.map((reason, i) => (
                      <li key={`${reason.reasonCode}:${i}`}>{reasonCopy[reason.reasonCode]}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
            <HomeDestinationLink item={item} />
          </li>
        );
      })}
    </ol>
  );
}
