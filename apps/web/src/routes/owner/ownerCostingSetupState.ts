import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from '../../data/remote/database.types';
import { logReaderFailure, readerDiagnostic } from './ownerCostingCopy';

export const costingStatusSchema = z.object({
  state: z.enum([
    'NOT_RELEASED',
    'PREPARING',
    'BLOCKED',
    'AWAITING_AUTHORIZATION',
    'READY',
    'ACTIVE',
  ]),
  globalRelease: z.boolean(),
  shopAuthorizationAvailable: z.boolean(),
  positionCount: z.number().int().nonnegative(),
  missingDeclarations: z.number().int().nonnegative(),
  negativePositions: z.number().int().nonnegative(),
  unresolvedOperations: z.number().int().nonnegative(),
  // Retired by migration 20261120120000. Older servers still send these two; they are ignored.
  checkpointReady: z.boolean().optional(),
  reconciliationPending: z.boolean(),
  sessionConflict: z.boolean(),
  lastRefusalCode: z.string().nullable(),
  offlineCompleteness: z.string().optional(),
});
export const costingRevisionsSchema = z.array(
  z.object({
    productId: z.string().uuid(),
    revisionId: z.string().uuid(),
    revisionNumber: z.number().int().positive(),
    previousRevisionId: z.string().uuid().nullable(),
    declaredQuantityThousandths: z.string().regex(/^\d+$/u),
    basis: z.enum(['known', 'unknown']),
    valueMinor: z.string().regex(/^\d+$/u).nullable(),
    evidence: z.string(),
    stale: z.boolean(),
    actorId: z.string().uuid(),
    recordedAt: z.string(),
  }),
);

export type CostingStatus = z.infer<typeof costingStatusSchema>;
export type CostingRevision = z.infer<typeof costingRevisionsSchema>[number];

export type DeclarationCondition = 'missing' | 'stale' | 'current';

/** The latest revision per product (highest revision number). */
export function latestRevisionByProduct(revisions: readonly CostingRevision[]) {
  const latest = new Map<string, CostingRevision>();
  for (const revision of revisions) {
    const current = latest.get(revision.productId);
    if (!current || revision.revisionNumber > current.revisionNumber)
      latest.set(revision.productId, revision);
  }
  return latest;
}

/**
 * A declaration is current only when it exists, is not flagged stale by the server and was
 * made for exactly the quantity now on hand. Values are never scaled to a new quantity.
 */
export function declarationCondition(
  expectedQuantityThousandths: string,
  latest: CostingRevision | undefined,
): DeclarationCondition {
  if (!latest) return 'missing';
  if (latest.stale || latest.declaredQuantityThousandths !== expectedQuantityThousandths)
    return 'stale';
  return 'current';
}

export type ReaderLoadState = 'loading' | 'loaded' | 'failed';

export type CostingSetupState = {
  readonly status: CostingStatus | null;
  readonly revisions: readonly CostingRevision[];
  /** Load state of the costing status reader. */
  readonly loadState: ReaderLoadState;
  /** Support token for the last status read failure, or null. */
  readonly statusDiagnostic: string | null;
  /**
   * Load state of the opening declarations reader. It is read independently of status, so a
   * declarations failure never hides a successfully read costing status. While it is not
   * 'loaded', no declaration may be saved and activation stays unavailable.
   */
  readonly declarationsState: ReaderLoadState;
  readonly declarationsDiagnostic: string | null;
  /** Re-reads status and declarations. Rejects only when the status read fails. */
  readonly reload: () => Promise<void>;
};

async function readStatus(client: SupabaseClient<Database>, shopId: string) {
  const { data, error } = await client.rpc('inventory_costing_status_v1', { p_shop_id: shopId });
  if (error) throw error;
  return costingStatusSchema.parse(data);
}

async function readDeclarations(client: SupabaseClient<Database>, shopId: string) {
  const { data, error } = await client.rpc('inventory_costing_declarations_v1', {
    p_shop_id: shopId,
  });
  if (error) throw error;
  return costingRevisionsSchema.parse(data);
}

/** Diagnostic for a costing page with no usable Supabase client (for example missing config). */
export const CLIENT_UNAVAILABLE = 'CLIENT_UNAVAILABLE';

type SetupReadings = {
  /** The client and shop these readings belong to. Readings for any other pair are never shown. */
  readonly client: SupabaseClient<Database> | null;
  readonly shopId: string | null;
  readonly status: CostingStatus | null;
  readonly revisions: readonly CostingRevision[];
  readonly loadState: ReaderLoadState;
  readonly statusDiagnostic: string | null;
  readonly declarationsState: ReaderLoadState;
  readonly declarationsDiagnostic: string | null;
};

const EMPTY: Omit<SetupReadings, 'client' | 'shopId'> = {
  status: null,
  revisions: [],
  loadState: 'loading',
  statusDiagnostic: null,
  declarationsState: 'loading',
  declarationsDiagnostic: null,
};

export function useCostingSetupState(
  client: SupabaseClient<Database> | null,
  shopId: string | null,
): CostingSetupState {
  const [readings, setReadings] = useState<SetupReadings>({ client, shopId, ...EMPTY });
  const generation = useRef(0);

  /**
   * Reads status and declarations independently: each result is shown as soon as it settles, so a
   * slow or hung declarations read never holds back a status that has already loaded. Resolves or
   * rejects with the status read only.
   */
  const reload = useCallback(async () => {
    if (!client || !shopId) throw new Error('Cost setup is unavailable.');
    const mine = ++generation.current;
    // A newer read, or a different shop/client, supersedes this one.
    const current = () => mine === generation.current;
    const apply = (patch: Partial<Omit<SetupReadings, 'client' | 'shopId'>>) => {
      if (!current()) return;
      setReadings((previous) =>
        previous.client === client && previous.shopId === shopId
          ? { ...previous, ...patch }
          : { client, shopId, ...EMPTY, ...patch },
      );
    };
    // Until fresh revisions arrive, saves and activation stay unavailable.
    apply({ declarationsState: 'loading', declarationsDiagnostic: null });
    void readDeclarations(client, shopId).then(
      (revisions) =>
        apply({ revisions, declarationsState: 'loaded', declarationsDiagnostic: null }),
      (error: unknown) => {
        if (!current()) return;
        const diagnostic = readerDiagnostic(error);
        logReaderFailure('inventory_costing_declarations_v1', diagnostic);
        apply({ revisions: [], declarationsState: 'failed', declarationsDiagnostic: diagnostic });
      },
    );
    try {
      const status = await readStatus(client, shopId);
      apply({ status, loadState: 'loaded', statusDiagnostic: null });
    } catch (error) {
      if (current()) {
        const diagnostic = readerDiagnostic(error);
        logReaderFailure('inventory_costing_status_v1', diagnostic);
        apply({ status: null, loadState: 'failed', statusDiagnostic: diagnostic });
      }
      throw error;
    }
  }, [client, shopId]);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    if (!client || !shopId) {
      // No usable client: say so instead of loading forever. Nothing is read or logged.
      setReadings({
        client,
        shopId,
        ...EMPTY,
        loadState: 'failed',
        statusDiagnostic: CLIENT_UNAVAILABLE,
        declarationsState: 'failed',
        declarationsDiagnostic: CLIENT_UNAVAILABLE,
      });
    } else {
      setReadings({ client, shopId, ...EMPTY });
      // Failure state is recorded inside reload(); nothing more to do here.
      void reload().catch(() => undefined);
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    return () => {
      generation.current += 1; // invalidate any read still in flight
    };
  }, [client, shopId, reload]);

  // Mask during the render where the client or shop has changed but the effect has not yet run:
  // another shop's status, refusal code or declarations must never be shown, even for one frame.
  const current = readings.client === client && readings.shopId === shopId ? readings : EMPTY;
  return {
    status: current.status,
    revisions: current.revisions,
    loadState: current.loadState,
    statusDiagnostic: current.statusDiagnostic,
    declarationsState: current.declarationsState,
    declarationsDiagnostic: current.declarationsDiagnostic,
    reload,
  };
}
