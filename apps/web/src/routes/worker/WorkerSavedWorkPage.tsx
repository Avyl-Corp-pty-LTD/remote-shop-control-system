import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ChevronRight, LoaderCircle } from 'lucide-react';
import { formatCents } from '@avyl/domain';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { readOwnWorkerSavedItemStatuses, type WorkerSavedItemStatus } from './saved-item-data';
import { SavedItemChip } from './SavedItemChip';
import { WorkerShell } from './WorkerShell';
import { WorkerPageHeader } from './WorkerWorkspace';
import { groupSavedWork } from './worker-saved-work';
import {
  useWorkerSyncInspection,
  workerConnection,
  workerConnectionLabel,
} from './useWorkerShellStatus';

function plural(count: number, one: string, many: string) {
  return count === 1 ? one : many;
}

function savedAt(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Time not available'
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function amount(cents: string | null) {
  if (cents === null) return null;
  try {
    return formatCents(cents);
  } catch {
    return null;
  }
}

function SavedWorkRow({ item }: { readonly item: WorkerSavedItemStatus }) {
  const total = amount(item.totalCents);
  return (
    <li>
      <Link className="worker-luna-saved-row" to={`/worker/saved/${item.operationId}`}>
        <span className="worker-luna-saved-row-main">
          <strong>{item.typeLabel}</strong>
          <span>{savedAt(item.createdAt)}</span>
        </span>
        {total ? <span className="worker-luna-saved-row-amount">{total}</span> : null}
        <SavedItemChip headline={item.headline} />
        <ChevronRight aria-hidden="true" className="worker-luna-saved-row-chevron" size={18} />
      </Link>
    </li>
  );
}

/**
 * Saved work & sync is the tablet's own delivery log for the signed-in Worker in this shop. It is
 * read from the device outbox and settlement only; it is not sales history and never claims a
 * server result the tablet has not received.
 */
function WorkerSavedWorkContent({
  shopId,
  actorId,
}: {
  readonly shopId: string;
  readonly actorId: string;
}) {
  const { startupState } = useAccess();
  const { inspection, syncing } = useWorkerSyncInspection();
  const [items, setItems] = useState<readonly WorkerSavedItemStatus[] | null>(null);
  const [failed, setFailed] = useState(false);
  const connection = workerConnection(startupState);

  const refresh = useCallback(async () => {
    try {
      setItems(await readOwnWorkerSavedItemStatuses(localDatabase, shopId, actorId));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [actorId, shopId]);

  useEffect(() => {
    const initial = window.setTimeout(() => void refresh(), 0);
    const onChange = () => void refresh();
    window.addEventListener('avyl:projection-changed', onChange);
    window.addEventListener('avyl:operation-enqueued', onChange);
    window.addEventListener('avyl:sync-activity-changed', onChange);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener('avyl:projection-changed', onChange);
      window.removeEventListener('avyl:operation-enqueued', onChange);
      window.removeEventListener('avyl:sync-activity-changed', onChange);
    };
  }, [refresh]);

  const groups = items ? groupSavedWork(items) : [];
  const pending = inspection?.inspectionAvailable ? (inspection.pendingSyncCount ?? 0) : null;
  const attention = inspection?.inspectionAvailable
    ? (inspection.recoveryOrAttentionCount ?? 0)
    : null;
  const unsavedExpenses = inspection?.unsavedDraftCount ?? 0;
  const stockPending = inspection?.stockResultPendingCount ?? 0;
  const stockDrafts = inspection?.stockDraftCount ?? 0;
  const resolutionPending = inspection?.resolutionRequestPendingCount ?? 0;
  const unrecordedCard = inspection?.unrecordedApprovedCardSaleCount ?? 0;
  const otherWork =
    unsavedExpenses + stockPending + stockDrafts + resolutionPending + unrecordedCard;

  return (
    <WorkerShell>
      <div className="worker-luna-workspace worker-luna-saved">
        <WorkerPageHeader
          eyebrow="THIS TABLET"
          title="Saved work & sync"
          titleId="worker-saved-title"
        >
          <p>
            What this tablet has saved for your account in this shop, and whether the server has
            recorded it. This is not sales history.
          </p>
        </WorkerPageHeader>

        <dl aria-label="Sync status" className="worker-luna-sync-summary" role="group">
          <div>
            <dt>Connection</dt>
            <dd>{workerConnectionLabel[connection]}</dd>
          </div>
          <div>
            <dt>Sending</dt>
            <dd aria-live="polite">
              {syncing ? (
                <>
                  <LoaderCircle aria-hidden="true" className="worker-spin" size={16} /> Syncing now
                </>
              ) : connection === 'offline' ? (
                'Paused until the internet returns'
              ) : (
                'Not sending right now'
              )}
            </dd>
          </div>
          <div>
            <dt>Waiting to sync</dt>
            <dd>{pending === null ? 'Not checked' : pending}</dd>
          </div>
          <div>
            <dt>Needs review</dt>
            <dd>{attention === null ? 'Not checked' : attention}</dd>
          </div>
        </dl>
        {inspection && !inspection.inspectionAvailable ? (
          <p className="worker-luna-notice worker-luna-notice-warn" role="status">
            <AlertCircle aria-hidden="true" size={20} />
            <span>
              Saved work could not be checked on this tablet. Ask the Owner if you are unsure.
            </span>
          </p>
        ) : null}

        {otherWork > 0 ? (
          <section aria-labelledby="worker-saved-other-title" className="worker-luna-group">
            <div className="worker-luna-group-head">
              <h2 id="worker-saved-other-title">Other work on this tablet</h2>
            </div>
            <ul className="worker-luna-exceptions">
              {unrecordedCard > 0 ? (
                <li>
                  <Link className="worker-luna-exception" to="/worker/sale">
                    <AlertCircle aria-hidden="true" size={20} />
                    <span>
                      <strong>
                        {unrecordedCard} approved card{' '}
                        {plural(unrecordedCard, 'sale is', 'sales are')} not confirmed as recorded
                      </strong>
                      <span>Open New sale to continue it. Do not process the card again.</span>
                    </span>
                    <ChevronRight aria-hidden="true" size={18} />
                  </Link>
                </li>
              ) : null}
              {unsavedExpenses > 0 ? (
                <li>
                  <Link className="worker-luna-exception" to="/worker/expense">
                    <AlertCircle aria-hidden="true" size={20} />
                    <span>
                      <strong>
                        {unsavedExpenses} {plural(unsavedExpenses, 'expense is', 'expenses are')}{' '}
                        not saved yet
                      </strong>
                      <span>Do not take cash from the till for it.</span>
                    </span>
                    <ChevronRight aria-hidden="true" size={18} />
                  </Link>
                </li>
              ) : null}
              {stockPending > 0 ? (
                <li className="worker-luna-exception">
                  <AlertCircle aria-hidden="true" size={20} />
                  <span>
                    <strong>
                      {stockPending} stock {plural(stockPending, 'action is', 'actions are')} still
                      being confirmed
                    </strong>
                    <span>It stays on this tablet and will not be sent again.</span>
                  </span>
                </li>
              ) : null}
              {stockDrafts > 0 ? (
                <li className="worker-luna-exception">
                  <AlertCircle aria-hidden="true" size={20} />
                  <span>
                    <strong>
                      {stockDrafts} stock {plural(stockDrafts, 'entry was', 'entries were')} not
                      sent
                    </strong>
                    <span>Nothing was recorded and no stock moved.</span>
                  </span>
                </li>
              ) : null}
              {resolutionPending > 0 ? (
                <li className="worker-luna-exception">
                  <AlertCircle aria-hidden="true" size={20} />
                  <span>
                    <strong>
                      {resolutionPending} {plural(resolutionPending, 'request', 'requests')} to the
                      Owner still being confirmed
                    </strong>
                    <span>Do not send it again from another tablet.</span>
                  </span>
                </li>
              ) : null}
            </ul>
          </section>
        ) : null}

        {failed ? (
          <div className="worker-luna-notice worker-luna-notice-warn" role="alert">
            <AlertCircle aria-hidden="true" size={20} />
            <div>
              <p>Saved work could not be read on this tablet.</p>
              <button className="worker-text-button" onClick={() => void refresh()} type="button">
                Try again
              </button>
            </div>
          </div>
        ) : items === null ? (
          <p role="status">Checking saved work…</p>
        ) : items.length === 0 ? (
          <p className="worker-luna-empty">Nothing is saved on this tablet for your account yet.</p>
        ) : (
          groups.map(({ group, items: rows }) => (
            <section
              aria-labelledby={`worker-saved-${group.id}-title`}
              className={`worker-luna-group worker-luna-saved-group worker-luna-saved-${group.id}`}
              key={group.id}
            >
              <div className="worker-luna-group-head">
                <h2 id={`worker-saved-${group.id}-title`}>
                  {group.title} <span className="worker-luna-count">{rows.length}</span>
                </h2>
                <p className="worker-luna-group-intro">
                  {group.summary}
                  {group.doNotRepeat ? (
                    <strong className="worker-luna-do-not-repeat">
                      {' '}
                      Do not enter these again.
                    </strong>
                  ) : null}
                </p>
              </div>
              <ul className="worker-luna-saved-rows">
                {rows.map((item) => (
                  <SavedWorkRow item={item} key={item.operationId} />
                ))}
              </ul>
            </section>
          ))
        )}

        {items && items.length > 0 ? (
          <p className="worker-luna-footnote">
            Shows the 20 newest items and every item that still needs action. Open an item for its
            full status, tablet reference and recovery steps.
          </p>
        ) : null}
      </div>
    </WorkerShell>
  );
}

export default function WorkerSavedWorkPage() {
  const { account } = useAccess();
  if (!account?.shopId || !account.userId)
    return (
      <section aria-live="polite" className="worker-startup-screen" role="status">
        <LoaderCircle aria-hidden="true" className="worker-spin" size={24} />
        <h1>Loading shop…</h1>
      </section>
    );
  return (
    <WorkerSavedWorkContent
      actorId={account.userId}
      key={`${account.shopId}:${account.userId}`}
      shopId={account.shopId}
    />
  );
}
