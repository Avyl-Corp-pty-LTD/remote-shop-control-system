import type { CostingStatus } from './ownerCostingSetupState';

export type BannerTone = 'neutral' | 'attention' | 'waiting' | 'ready' | 'active';

export type CostingBannerCopy = {
  readonly title: string;
  readonly body: string;
  readonly tone: BannerTone;
};

/** Translate only the blockers the server actually reported. Nothing is inferred. */
export function costingBlockers(status: CostingStatus): string[] {
  const blockers: string[] = [];
  if (status.negativePositions > 0)
    blockers.push(
      `${status.negativePositions} ${status.negativePositions === 1 ? 'product has' : 'products have'} negative stock that must be reconciled.`,
    );
  if (status.unresolvedOperations > 0)
    blockers.push(
      `${status.unresolvedOperations} ${status.unresolvedOperations === 1 ? 'operation is' : 'operations are'} still unresolved.`,
    );
  if (status.missingDeclarations > 0)
    blockers.push(
      `${status.missingDeclarations} ${status.missingDeclarations === 1 ? 'product needs' : 'products need'} a current opening cost declaration.`,
    );
  if (status.reconciliationPending) blockers.push('A stock reconciliation is still pending.');
  if (status.sessionConflict)
    blockers.push('Another shop session conflicts with the activation checkpoint. Close it first.');
  if (!status.checkpointReady)
    blockers.push(
      'The shop readiness checkpoint has not been recorded, or it has expired (checkpoints last 30 minutes).',
    );
  return blockers;
}

export function costingBannerCopy(status: CostingStatus): CostingBannerCopy {
  switch (status.state) {
    case 'NOT_RELEASED':
      return {
        title: 'Costing is not yet released',
        body: 'Your shop can view potential sales value, but acquisition-cost valuation and activation are not available yet.',
        tone: 'neutral',
      };
    case 'PREPARING':
      return {
        title: 'Opening cost details need attention',
        body:
          status.missingDeclarations > 0
            ? `${status.missingDeclarations} ${status.missingDeclarations === 1 ? 'product with stock still needs' : 'products with stock still need'} a valid opening cost declaration. Complete Step 1 below.`
            : 'Review the opening cost details below, then confirm shop readiness.',
        tone: 'attention',
      };
    case 'BLOCKED':
      return {
        title: 'Costing setup needs attention',
        body: 'Resolve the items listed below before costing can be activated.',
        tone: 'attention',
      };
    case 'AWAITING_AUTHORIZATION':
      return {
        title: 'Waiting for AVYL authorization',
        body: 'Your setup checks are complete. AVYL must issue the controlled, shop-specific authorization before you can activate costing. There is nothing more for you to do here.',
        tone: 'waiting',
      };
    case 'READY':
      return {
        title: 'Ready for final Owner review',
        body: 'All requirements are met. Review the opening quantities and cost declarations in Step 3. Activation is permanent and cannot be undone.',
        tone: 'ready',
      };
    case 'ACTIVE':
      return {
        title: 'Costing is active',
        body: 'LUNA now tracks recorded acquisition cost. To record costs on future stock, add them when you record purchases in Procurement.',
        tone: 'active',
      };
  }
}

/**
 * A short support token for a failed costing reader: the PostgREST/PostgreSQL code when there is
 * one (PGRST202 = function missing from this backend, 25006 = read-only transaction, 42501 = not
 * authorized), RESPONSE_SHAPE when the reply did not match the contract, otherwise UNKNOWN.
 * It never carries shop data.
 */
export function readerDiagnostic(error: unknown): string {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const record = current as { code?: unknown; name?: unknown; cause?: unknown };
    if (typeof record.code === 'string' && /^[A-Z0-9_]{2,40}$/u.test(record.code))
      return record.code;
    if (record.name === 'ZodError') return 'RESPONSE_SHAPE';
    current = record.cause;
  }
  return 'UNKNOWN';
}

/** Log one line per reader failure for engineering support. No shop data is logged. */
export function logReaderFailure(reader: string, diagnostic: string) {
  console.warn(`[owner-costing] ${reader} failed: ${diagnostic}`);
}

export const coverageLabel = {
  NO_STOCK: 'No stock',
  COMPLETE: 'Complete',
  PARTIAL: 'Partial',
  UNKNOWN: 'Unknown',
  INTEGRITY_ERROR: 'Needs review',
} as const;

export const exclusionLabel = {
  NEGATIVE_STOCK: 'Negative stock',
  INACTIVE: 'Product is inactive',
  NOT_FOR_SALE: 'Not for sale',
  NOT_FIXED_PRICE: 'No fixed selling price',
  MISSING_PRICE: 'No current selling price',
} as const;
