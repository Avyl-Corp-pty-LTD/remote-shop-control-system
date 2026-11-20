import type { SetupSessionAvailability } from '../../features/sessions/ensure-setup-session';
import {
  declarationCondition,
  latestRevisionByProduct,
  type CostingRevision,
  type CostingStatus,
  type ReaderLoadState,
} from './ownerCostingSetupState';

export type ReadinessState = 'ready' | 'blocked' | 'unknown';

export type ReadinessRow = {
  readonly id: 'costs' | 'session' | 'pending' | 'reconciliation' | 'authorization' | 'server';
  readonly label: string;
  readonly state: ReadinessState;
  readonly text: string;
  /** Where the Owner can fix a blocked row, when LUNA has such a place. */
  readonly link?:
    | { readonly label: string; readonly to: string }
    | { readonly label: string; readonly anchor: string };
};

export type ReadinessBadge = {
  readonly text: string;
  readonly tone: 'ready' | 'attention' | 'waiting' | 'neutral';
};

export type Readiness = {
  readonly rows: readonly ReadinessRow[];
  /** True only when every authoritative prerequisite is satisfied. */
  readonly allReady: boolean;
  readonly badge: ReadinessBadge;
};

type Input = {
  readonly status: CostingStatus;
  /** Products that currently have stock: the only ones that need a cost. */
  readonly stockedRows: readonly {
    readonly productId: string;
    readonly expectedQuantityThousandths: string;
  }[];
  readonly revisions: readonly CostingRevision[];
  readonly declarationsState: ReaderLoadState;
  readonly canSync: boolean;
  /** Activation no longer needs trading: a current open/active session, or none (one is opened on Activate). */
  readonly session: SetupSessionAvailability;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Builds the five readiness rows from what the server reported plus the current declarations.
 * Nothing here is invented: a row is "ready" only when its authoritative source says so, and a
 * source that could not be read is "unknown", never ready.
 */
export function activationReadiness(input: Input): Readiness {
  const { status } = input;
  const latest = latestRevisionByProduct(input.revisions);
  const needCost = input.stockedRows.filter(
    (row) =>
      declarationCondition(row.expectedQuantityThousandths, latest.get(row.productId)) !==
      'current',
  ).length;
  const costsAnchor = { label: 'Open the product table', anchor: 'costing-products-title' };

  const costs: ReadinessRow =
    input.declarationsState !== 'loaded'
      ? {
          id: 'costs',
          label: 'Product costs',
          state: 'unknown',
          text:
            input.declarationsState === 'failed'
              ? 'Saved costs could not be read, so LUNA cannot tell whether every product has one. Use Refresh.'
              : 'Checking saved costs…',
        }
      : needCost > 0 || status.missingDeclarations > 0
        ? {
            id: 'costs',
            label: 'Product costs',
            state: 'blocked',
            text: `${plural(
              Math.max(needCost, status.missingDeclarations),
              'product still needs',
              'products still need',
            )} a cost. Press Details on the product and enter what you paid, or mark it unknown.`,
            link: costsAnchor,
          }
        : {
            id: 'costs',
            label: 'Product costs',
            state: 'ready',
            text:
              input.stockedRows.length === 0
                ? 'No products have stock, so no costs are needed.'
                : 'Every product with stock has a current cost, or is marked unknown.',
          };

  const session: ReadinessRow = !input.canSync
    ? {
        id: 'session',
        label: 'Shop session',
        state: 'blocked',
        text: 'You are offline. Activation needs a connection.',
      }
    : status.sessionConflict
      ? {
          id: 'session',
          label: 'Shop session',
          state: 'blocked',
          text: 'Another shop session is still active or closing. Close it first.',
        }
      : input.session === 'unavailable'
        ? {
            id: 'session',
            label: 'Shop session',
            state: 'blocked',
            text: 'The shop session could not be confirmed, or the shop is closing. Refresh, or finish closing, then try again.',
          }
        : {
            id: 'session',
            label: 'Shop session',
            state: 'ready',
            text:
              input.session === 'open'
                ? 'The shop is open for setup, not trading. Workers cannot sell until you start trading, and activating costing does not start it.'
                : input.session === 'active'
                  ? 'The shop is trading. Costing can be activated now; sales made from then on are costed.'
                  : 'LUNA opens the shop for setup when you press Activate. Trading does not start.',
          };

  const pending: ReadinessRow =
    status.unresolvedOperations > 0
      ? {
          id: 'pending',
          label: 'Pending operations',
          state: 'blocked',
          text: `${plural(status.unresolvedOperations, 'operation is', 'operations are')} still unresolved. Resolve ${status.unresolvedOperations === 1 ? 'it' : 'them'} first.`,
          link: { label: 'Open Shop Attention', to: '/owner/attention' },
        }
      : {
          id: 'pending',
          label: 'Pending operations',
          state: 'ready',
          text: 'LUNA has no unfinished operations on record. Work saved only on a device that has not reached LUNA cannot be seen here.',
        };

  const reconciliation: ReadinessRow =
    status.negativePositions > 0
      ? {
          id: 'reconciliation',
          label: 'Stock reconciliation',
          state: 'blocked',
          text: `${plural(status.negativePositions, 'product has', 'products have')} negative stock that must be reconciled.`,
          link: { label: 'Open stock reconciliation', to: '/owner/stock?view=reconciliation' },
        }
      : status.reconciliationPending
        ? {
            id: 'reconciliation',
            label: 'Stock reconciliation',
            state: 'blocked',
            text: 'A stock count has differences that are not reconciled yet.',
            link: { label: 'Open stock reconciliation', to: '/owner/stock?view=reconciliation' },
          }
        : {
            id: 'reconciliation',
            label: 'Stock reconciliation',
            state: 'ready',
            text: 'No stock differences are waiting for a decision.',
          };

  const authorization: ReadinessRow = status.shopAuthorizationAvailable
    ? {
        id: 'authorization',
        label: 'Activation authorization',
        state: 'ready',
        text: 'Costing is released and available for this shop.',
      }
    : {
        id: 'authorization',
        label: 'Activation authorization',
        state: 'blocked',
        text: 'Costing activation is on hold for this shop. There is nothing for you to do.',
      };

  const checks: ReadinessRow[] = [costs, session, pending, reconciliation, authorization];
  // The server's own verdict is authoritative. Every row above is derived from fields the server
  // reported, so if all of them are ready but the server still does not say READY, the app and the server
  // disagree (for example the server has not been updated). Never call that ready.
  const server: ReadinessRow[] =
    checks.every((row) => row.state === 'ready') && status.state !== 'READY'
      ? [
          {
            id: 'server',
            label: 'LUNA server check',
            state: 'blocked',
            text: `LUNA’s server does not yet report this shop as ready (it says ${status.state}). Refresh the status. If this stays, the server may be out of date: do not activate, and contact AVYL support.`,
          },
        ]
      : [];
  const rows: readonly ReadinessRow[] = [...checks, ...server];
  const allReady = rows.every((row) => row.state === 'ready');
  const blocked = rows.filter((row) => row.state === 'blocked');
  const unknown = rows.some((row) => row.state === 'unknown');
  const badge: ReadinessBadge = allReady
    ? { text: 'Ready to activate', tone: 'ready' }
    : unknown && blocked.length === 0
      ? { text: 'Checking', tone: 'neutral' }
      : blocked.length === 1 && blocked[0]!.id === 'authorization' && !unknown
        ? { text: 'On hold', tone: 'waiting' }
        : {
            text: `${blocked.length + (unknown ? 1 : 0)} ${blocked.length + (unknown ? 1 : 0) === 1 ? 'check needs' : 'checks need'} attention`,
            tone: 'attention',
          };
  return { rows, allReady, badge };
}
