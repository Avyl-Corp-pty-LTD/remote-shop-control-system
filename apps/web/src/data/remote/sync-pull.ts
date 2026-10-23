import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canonicalizeUuid, PROJECTION_SCOPE_LIMITS } from '@avyl/sync';
import type { Database } from './database.types';
import { directRpcHeaders } from './direct-rpc-headers';
import { workerResolutionObservationSchema } from './operation-resolution';
import type { WorkerResolutionObservation } from './operation-resolution';

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const cents = z
  .string()
  .regex(/^-?(0|[1-9]\d{0,18})$/)
  .refine((value) => {
    const amount = BigInt(value);
    return amount >= -(1n << 63n) && amount <= (1n << 63n) - 1n;
  });
const thousandths = z.string().regex(/^-?(0|[1-9]\d{0,16})$/);
const timestamp = z.string().datetime({ offset: true });
const catalogueRowSchema = z
  .object({
    product_id: uuid,
    shop_id: uuid,
    name: z.string().min(1).max(200),
    kind: z.enum(['physical', 'digital_service']),
    unit_code: z.string().min(1).max(32),
    unit_max_decimals: z.number().int().min(0).max(3),
    pricing_mode: z.enum(['fixed', 'entered_at_sale', 'not_for_sale']),
    is_active: z.boolean(),
    price_id: uuid.nullable(),
    price_cents: cents.nullable(),
    price_effective_from: timestamp.nullable(),
    updated_at: timestamp,
  })
  .strict();
const sessionSchema = z
  .object({
    id: uuid,
    shop_id: uuid,
    state: z.enum(['open', 'active', 'closing', 'closed']),
    business_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    opened_at: timestamp,
    created_at: timestamp,
  })
  .strict();
const inventoryRowSchema = z
  .object({
    product_id: uuid,
    shop_id: uuid,
    expected_quantity_thousandths: thousandths,
    is_active: z.boolean(),
    is_sellable: z.boolean(),
    unit_code: z.string().min(1).max(32),
  })
  .strict();
const movementSchema = z.object({ shop_id: uuid, operation_id: uuid.nullable() }).strict();
const cashPositionSchema = z
  .object({
    shop_id: uuid,
    shop_session_id: uuid,
    state: z.enum(['open', 'active', 'closing', 'closed']),
    expected_cash_cents: cents.nullable(),
    basis_cents: cents.nullable(),
    movement_net_cents: cents.nullable(),
  })
  .strict();
const projectionReferenceSchema = z
  .object({
    product_id: uuid,
    shop_id: uuid,
    product_kind: z.enum(['physical', 'digital_service']),
  })
  .strict();

export interface WorkerCatalogueItem {
  readonly productId: string;
  readonly name: string;
  readonly kind: 'physical' | 'digital_service';
  readonly unitCode: string;
  readonly unitMaxDecimals: number;
  readonly pricingMode: 'fixed' | 'entered_at_sale' | 'not_for_sale';
  readonly isActive: boolean;
  readonly priceId: string | null;
  readonly priceCents: string | null;
  readonly priceEffectiveFrom: string | null;
}
export interface WorkerSession {
  readonly id: string;
  readonly state: 'open' | 'active' | 'closing' | 'closed';
  readonly businessDate: string;
  readonly openedAt: string;
}
export interface WorkerPullSnapshot {
  readonly shopId: string;
  readonly fetchedAt: string;
  readonly catalogue: readonly WorkerCatalogueItem[];
  readonly projectionProductReferences: readonly {
    readonly productId: string;
    readonly productKind: 'physical' | 'digital_service';
  }[];
  readonly sessions: readonly WorkerSession[];
  readonly inventory: {
    readonly items: readonly { productId: string; quantityThousandths: string }[];
    readonly movementOperationIds: readonly string[];
  };
  readonly cash: {
    readonly sessionId: string | null;
    readonly expectedCents: string | null;
    readonly movementOperationIds: readonly string[];
  };
}

export interface WorkerPullAuthorization {
  /** User identity and access token are read from the same Supabase session. */
  readonly actorId: string;
  /** In-memory credential resolved before acquiring the durable pull lease. */
  readonly accessToken: string;
}

export const workerPullSnapshotSchema = z
  .object({
    shopId: uuid,
    fetchedAt: timestamp,
    catalogue: z
      .array(
        z
          .object({
            productId: uuid,
            name: z.string().min(1).max(200),
            kind: z.enum(['physical', 'digital_service']),
            unitCode: z.string().min(1).max(32),
            unitMaxDecimals: z.number().int().min(0).max(3),
            pricingMode: z.enum(['fixed', 'entered_at_sale', 'not_for_sale']),
            isActive: z.boolean(),
            priceId: uuid.nullable(),
            priceCents: cents.nullable(),
            priceEffectiveFrom: timestamp.nullable(),
          })
          .strict(),
      )
      .max(PROJECTION_SCOPE_LIMITS.catalogueProducts),
    projectionProductReferences: z
      .array(
        z
          .object({ productId: uuid, productKind: z.enum(['physical', 'digital_service']) })
          .strict(),
      )
      .max(PROJECTION_SCOPE_LIMITS.productIds),
    sessions: z
      .array(
        z
          .object({
            id: uuid,
            state: z.enum(['open', 'active', 'closing', 'closed']),
            businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            openedAt: timestamp,
          })
          .strict(),
      )
      .max(PROJECTION_SCOPE_LIMITS.sessions),
    inventory: z
      .object({
        items: z
          .array(z.object({ productId: uuid, quantityThousandths: thousandths }).strict())
          .max(PROJECTION_SCOPE_LIMITS.inventoryBalances),
        movementOperationIds: z.array(uuid).max(PROJECTION_SCOPE_LIMITS.operationIds),
      })
      .strict(),
    cash: z
      .object({
        sessionId: uuid.nullable(),
        expectedCents: cents.nullable(),
        movementOperationIds: z.array(uuid).max(PROJECTION_SCOPE_LIMITS.operationIds),
      })
      .strict(),
  })
  .strict();

/**
 * Snapshot contract v2 (Sprint 11.4): explicit `contractVersion: 2`, canonical per-product initialization,
 * threshold value and version, and the safe in-transit quantity. It carries no cost, supplier identity or
 * actor data, and it never changes the v1 shape.
 */
const initializationStateSchema = z.enum([
  'not_initialized',
  'negative_expected',
  'out_of_stock',
  'low_stock',
  'in_stock',
]);
export const workerPullSnapshotV2Schema = workerPullSnapshotSchema
  .extend({
    contractVersion: z.literal(2),
    inventory: z
      .object({
        items: z
          .array(z.object({ productId: uuid, quantityThousandths: thousandths }).strict())
          .max(PROJECTION_SCOPE_LIMITS.inventoryBalances),
        movementOperationIds: z.array(uuid).max(PROJECTION_SCOPE_LIMITS.operationIds),
        initialization: z
          .array(
            z
              .object({
                productId: uuid,
                isInitialized: z.boolean(),
                isActive: z.boolean(),
                isSellable: z.boolean(),
                expectedQuantityThousandths: thousandths,
                lowStockThresholdThousandths: thousandths.nullable(),
                thresholdVersion: z.number().int().min(1).nullable(),
                inTransitThousandths: thousandths,
                state: initializationStateSchema,
              })
              .strict(),
          )
          .max(PROJECTION_SCOPE_LIMITS.catalogueProducts),
      })
      .strict(),
  })
  .strict();
export type WorkerPullSnapshotV2 = z.infer<typeof workerPullSnapshotV2Schema>;

/**
 * Parses either contract. A payload without `contractVersion` is a legacy version 1 snapshot, so existing
 * persisted projections keep working; unknown versions and mixed shapes are rejected, never guessed.
 */
export function parseWorkerPullSnapshotByVersion(
  input: unknown,
):
  | { readonly contractVersion: 1; readonly snapshot: WorkerPullSnapshot }
  | { readonly contractVersion: 2; readonly snapshot: WorkerPullSnapshotV2 } {
  const version =
    typeof input === 'object' && input !== null && 'contractVersion' in input
      ? (input as { contractVersion: unknown }).contractVersion
      : 1;
  if (version === 2)
    return { contractVersion: 2, snapshot: workerPullSnapshotV2Schema.parse(input) };
  if (version === 1)
    return {
      contractVersion: 1,
      snapshot: workerPullSnapshotSchema.parse(input) as WorkerPullSnapshot,
    };
  throw new TypeError('Unsupported worker snapshot contract version.');
}

export interface WorkerPullSource {
  /** Contract requested from the server. Absent means version 1 (test and legacy sources). */
  readonly contractVersion?: 1 | 2;
  resolveAuthorization?(): Promise<WorkerPullAuthorization | null>;
  recordCheckIn?(input: {
    readonly shopId: string;
    readonly deviceId: string;
    readonly passSeq: number;
    readonly checkInId: string;
    readonly pendingCount: number;
    readonly authorization: WorkerPullAuthorization;
  }): Promise<unknown>;
  readSnapshot?(
    shopId: string,
    relevantSessionIds: readonly string[],
    relevantOperationIds: readonly string[],
    relevantProductIds: readonly string[],
    authorization?: WorkerPullAuthorization,
    signal?: AbortSignal,
  ): Promise<unknown>;
  readResolutionObservations?(
    shopId: string,
    deviceId: string,
    operationIds: readonly string[],
    authorization?: WorkerPullAuthorization,
  ): Promise<readonly WorkerResolutionObservation[]>;
  catalogue?(shopId: string): Promise<unknown>;
  sessions?(shopId: string, relevantSessionIds: readonly string[]): Promise<unknown>;
  inventory?(shopId: string): Promise<{
    readonly balances: unknown;
    readonly movements: unknown;
    /** Required for the version 2 contract; forbidden for version 1. */
    readonly initialization?: unknown;
  }>;
  cash?(
    shopId: string,
    sessionId: string | null,
  ): Promise<{ readonly position: unknown; readonly movements: unknown }>;
}

export class WorkerPullError extends Error {
  readonly code:
    | 'remote_read_failed'
    | 'request_timeout'
    | 'malformed_remote_data'
    | 'authorization_denied'
    | 'auth_unavailable'
    | 'projection_scope_exceeded';
  readonly status: number | undefined;
  readonly remoteCode: string | undefined;
  constructor(
    code: WorkerPullError['code'],
    details: { status?: number; remoteCode?: string } = {},
  ) {
    super(code);
    this.name = 'WorkerPullError';
    this.code = code;
    this.status = details.status;
    this.remoteCode = details.remoteCode;
  }
}

export const WORKER_PULL_REQUEST_TIMEOUT_MS = 20_000;
export const WORKER_PULL_AUTH_TIMEOUT_MS = 5_000;

function remoteFailure(error: unknown, status?: number): WorkerPullError {
  const message =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code: unknown }).code)
      : '';
  return new WorkerPullError(
    status === 401 || message === '42501' || message === 'PGRST301'
      ? 'authorization_denied'
      : message === '22023'
        ? 'projection_scope_exceeded'
        : 'remote_read_failed',
    { ...(status === undefined ? {} : { status }), ...(message ? { remoteCode: message } : {}) },
  );
}

/** One server statement reads existing worker views and their operation IDs coherently. */
export function createSupabaseWorkerPullSource(
  client: SupabaseClient<Database>,
  fetchRequest: typeof fetch = globalThis.fetch.bind(globalThis),
  options: { readonly contractVersion?: 1 | 2 } = {},
): WorkerPullSource {
  // Production requests the version 2 contract; version 1 stays available for compatibility.
  const contractVersion = options.contractVersion ?? 2;
  const rpcName = contractVersion === 2 ? 'worker_sync_snapshot_v2' : 'worker_sync_snapshot';
  // Do not use client.rpc here: supabase-js fetchWithAuth obtains a session for
  // every request and can refresh after the durable pull lease is held.
  const configuration = client as unknown as {
    readonly supabaseUrl: string;
    readonly supabaseKey: string;
    readonly headers: Record<string, string>;
    readonly rest: { readonly schemaName?: string };
  };
  return {
    contractVersion,
    async resolveAuthorization() {
      const { data, error } = await client.auth.getSession();
      if (error) throw new WorkerPullError('auth_unavailable');
      const session = data.session;
      if (!session?.user.id || !session.access_token) return null;
      try {
        return {
          actorId: canonicalizeUuid(session.user.id, 'session.user.id'),
          accessToken: session.access_token,
        };
      } catch {
        return null;
      }
    },
    async recordCheckIn({ shopId, deviceId, passSeq, checkInId, pendingCount, authorization }) {
      const headers = directRpcHeaders(
        {
          supabaseKey: configuration.supabaseKey,
          headers: configuration.headers,
          ...(configuration.rest.schemaName ? { schemaName: configuration.rest.schemaName } : {}),
        },
        authorization.accessToken,
      );
      const controller = new AbortController();
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, WORKER_PULL_REQUEST_TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetchRequest(
          `${configuration.supabaseUrl.replace(/\/+$/u, '')}/rest/v1/rpc/worker_sync_check_in`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              p_shop_id: shopId,
              p_device_id: deviceId,
              p_pass_seq: passSeq,
              p_check_in_id: checkInId,
              p_app_version: __AVYL_APP_VERSION__,
              p_pending_count: pendingCount,
              p_device_label: 'Web browser',
            }),
            signal: controller.signal,
          },
        );
      } catch (error) {
        if (timedOut) throw new WorkerPullError('request_timeout');
        throw error;
      } finally {
        clearTimeout(timeout);
      }
      if (timedOut) throw new WorkerPullError('request_timeout');
      if (!response.ok)
        throw new WorkerPullError('remote_read_failed', { status: response.status });
      return response.json() as Promise<unknown>;
    },
    async readSnapshot(
      shopId,
      relevantSessionIds,
      relevantOperationIds,
      relevantProductIds,
      authorization,
    ) {
      if (!authorization?.accessToken) throw new WorkerPullError('auth_unavailable');
      const controller = new AbortController();
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, WORKER_PULL_REQUEST_TIMEOUT_MS);
      let response: Response;
      let data: unknown = null;
      try {
        const headers = directRpcHeaders(
          {
            supabaseKey: configuration.supabaseKey,
            headers: configuration.headers,
            ...(configuration.rest.schemaName ? { schemaName: configuration.rest.schemaName } : {}),
          },
          authorization.accessToken,
        );
        response = await fetchRequest(
          `${configuration.supabaseUrl.replace(/\/+$/u, '')}/rest/v1/rpc/${rpcName}`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              p_shop_id: shopId,
              p_relevant_session_ids: [...relevantSessionIds],
              p_relevant_operation_ids: [...relevantOperationIds],
              p_relevant_product_ids: [...relevantProductIds],
            }),
            signal: controller.signal,
          },
        );
        try {
          data = await response.json();
        } catch {
          // Preserve HTTP status. The snapshot validator rejects missing or
          // malformed JSON on a successful response.
        }
      } catch (error) {
        if (timedOut) throw new WorkerPullError('request_timeout');
        throw error;
      } finally {
        clearTimeout(timeout);
      }
      if (timedOut) throw new WorkerPullError('request_timeout');
      if (!response.ok) {
        const body = typeof data === 'object' && data !== null ? data : {};
        throw remoteFailure(body, response.status);
      }
      return data;
    },
    async readResolutionObservations(shopId, deviceId, operationIds, authorization) {
      if (!authorization?.accessToken) throw new WorkerPullError('auth_unavailable');
      const controller = new AbortController();
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, WORKER_PULL_REQUEST_TIMEOUT_MS);
      try {
        const headers = directRpcHeaders(
          {
            supabaseKey: configuration.supabaseKey,
            headers: configuration.headers,
            ...(configuration.rest.schemaName ? { schemaName: configuration.rest.schemaName } : {}),
          },
          authorization.accessToken,
        );
        const response = await fetchRequest(
          `${configuration.supabaseUrl.replace(/\/+$/u, '')}/rest/v1/rpc/worker_resolution_observations`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              p_shop_id: shopId,
              p_device_id: deviceId,
              p_operation_ids: [...operationIds],
            }),
            signal: controller.signal,
          },
        );
        if (!response.ok)
          throw new WorkerPullError('remote_read_failed', { status: response.status });
        const raw: unknown = await response.json();
        return z.array(workerResolutionObservationSchema).parse(raw);
      } catch (error) {
        if (timedOut) throw new WorkerPullError('request_timeout');
        if (error instanceof WorkerPullError) throw error;
        throw new WorkerPullError('remote_read_failed');
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

/** The contract a persisted or freshly pulled snapshot was produced under. */
export function snapshotContractVersion(
  snapshot: WorkerPullSnapshot | WorkerPullSnapshotV2,
): 1 | 2 {
  return 'contractVersion' in snapshot && snapshot.contractVersion === 2 ? 2 : 1;
}

export async function pullWorkerSnapshot(
  source: WorkerPullSource,
  rawShopId: string,
  relevantSessionIds: readonly string[],
  fetchedAt = new Date().toISOString(),
  relevantOperationIds: readonly string[] = [],
  relevantProductIds: readonly string[] = [],
  authorization?: WorkerPullAuthorization,
): Promise<WorkerPullSnapshot | WorkerPullSnapshotV2> {
  try {
    const shopId = canonicalizeUuid(rawShopId, 'shopId');
    const sessionsRequested = [
      ...new Set(relevantSessionIds.map((id) => canonicalizeUuid(id, 'sessionId'))),
    ];
    const operationsRequested = [
      ...new Set(relevantOperationIds.map((id) => canonicalizeUuid(id, 'operationId'))),
    ];
    const productsRequested = [
      ...new Set(relevantProductIds.map((id) => canonicalizeUuid(id, 'productId'))),
    ];
    if (
      sessionsRequested.length > PROJECTION_SCOPE_LIMITS.sessionIds ||
      operationsRequested.length > PROJECTION_SCOPE_LIMITS.operationIds ||
      productsRequested.length > PROJECTION_SCOPE_LIMITS.productIds
    )
      throw new WorkerPullError('projection_scope_exceeded');
    const time = timestamp.parse(fetchedAt);
    let rawCatalogue: unknown;
    let rawSessions: unknown;
    let rawProjectionReferences: unknown = null;
    let rawInventory: {
      readonly balances: unknown;
      readonly movements: unknown;
      readonly initialization?: unknown;
    };
    let rawSnapshotVersion: 1 | 2 | undefined;
    let rawCash: { readonly position: unknown; readonly movements: unknown };
    if (source.readSnapshot) {
      const atomic = z
        .object({
          shop_id: uuid,
          snapshot_version: z.union([z.literal(1), z.literal(2)]).optional(),
          catalogue: z.unknown(),
          sessions: z.unknown(),
          projection_product_references: z
            .array(projectionReferenceSchema)
            .max(PROJECTION_SCOPE_LIMITS.productIds),
          inventory: z
            .object({
              balances: z.unknown(),
              movements: z.unknown(),
              initialization: z.unknown().optional(),
            })
            .strict(),
          cash: z.object({ position: z.unknown(), movements: z.unknown() }).strict(),
        })
        .strict()
        .parse(
          await source.readSnapshot(
            shopId,
            sessionsRequested,
            operationsRequested,
            productsRequested,
            authorization,
          ),
        );
      if (atomic.shop_id !== shopId)
        throw new TypeError('Remote snapshot is outside requested shop scope.');
      // The version must match what was requested; a mixed or unversioned v2 payload is rejected.
      const requested = source.contractVersion ?? 1;
      const hasInitialization = atomic.inventory.initialization !== undefined;
      if (requested === 2) {
        if (atomic.snapshot_version !== 2 || !hasInitialization)
          throw new TypeError('Remote snapshot does not match the requested contract version.');
      } else if (atomic.snapshot_version !== undefined || hasInitialization) {
        throw new TypeError('Remote snapshot does not match the requested contract version.');
      }
      rawSnapshotVersion = requested;
      rawCatalogue = atomic.catalogue;
      rawSessions = atomic.sessions;
      rawProjectionReferences = atomic.projection_product_references;
      rawInventory = atomic.inventory;
      rawCash = atomic.cash;
    } else if (source.catalogue && source.sessions && source.inventory && source.cash) {
      [rawCatalogue, rawSessions, rawInventory, rawCash] = await Promise.all([
        source.catalogue(shopId),
        source.sessions(shopId, sessionsRequested),
        source.inventory(shopId),
        source.cash(shopId, null),
      ]);
      // The split adapter applies the same contract rule as the single-statement path: version 2 needs
      // the canonical initialization, and version 1 must not carry it.
      const requested = source.contractVersion ?? 1;
      const hasInitialization = rawInventory.initialization !== undefined;
      if (requested === 2 ? !hasInitialization : hasInitialization)
        throw new TypeError('Remote snapshot does not match the requested contract version.');
      rawSnapshotVersion = requested;
    } else {
      throw new TypeError('Worker pull source is incomplete.');
    }
    const catalogue = z
      .array(catalogueRowSchema)
      .max(PROJECTION_SCOPE_LIMITS.catalogueProducts)
      .parse(rawCatalogue);
    const sessions = z
      .array(sessionSchema)
      .max(PROJECTION_SCOPE_LIMITS.sessions)
      .parse(rawSessions);
    const projectionReferences =
      rawProjectionReferences === null
        ? catalogue
            .filter((row) => productsRequested.includes(row.product_id))
            .map((row) => ({
              product_id: row.product_id,
              shop_id: row.shop_id,
              product_kind: row.kind,
            }))
        : z
            .array(projectionReferenceSchema)
            .max(PROJECTION_SCOPE_LIMITS.productIds)
            .parse(rawProjectionReferences);
    if (catalogue.some((row) => !row.is_active || row.pricing_mode === 'not_for_sale'))
      throw new TypeError('Worker catalogue contains a non-sellable product.');
    if (projectionReferences.some((row) => !productsRequested.includes(row.product_id)))
      throw new TypeError('Projection reference is outside the requested product scope.');
    const activeSessions = sessions.filter((row) => row.state === 'active');
    if (activeSessions.length > 1)
      throw new TypeError('More than one authoritative active session was returned.');
    const active = activeSessions[0];
    const cashRaw = rawCash;
    const balances = z
      .array(inventoryRowSchema)
      .max(PROJECTION_SCOPE_LIMITS.inventoryBalances)
      .parse(rawInventory.balances);
    const inventoryMovements = z
      .array(movementSchema)
      .max(PROJECTION_SCOPE_LIMITS.operationIds)
      .parse(rawInventory.movements);
    const cashPosition = cashPositionSchema.nullable().parse(cashRaw.position);
    const cashMovements = z
      .array(movementSchema)
      .max(PROJECTION_SCOPE_LIMITS.operationIds)
      .parse(cashRaw.movements);
    const ensureScope = (row: { shop_id: string }) => {
      if (row.shop_id !== shopId)
        throw new TypeError('Remote row is outside requested shop scope.');
    };
    for (const row of [
      ...catalogue,
      ...sessions,
      ...projectionReferences,
      ...balances,
      ...inventoryMovements,
      ...cashMovements,
    ])
      ensureScope(row);
    if (cashPosition) ensureScope(cashPosition);
    if (cashPosition && active && cashPosition.shop_session_id !== active.id)
      throw new TypeError('Cash position does not match the authoritative active session.');
    const operationIds = (rows: readonly z.infer<typeof movementSchema>[]) =>
      [...new Set(rows.flatMap((row) => (row.operation_id ? [row.operation_id] : [])))].sort();
    const base = {
      shopId,
      fetchedAt: time,
      catalogue: catalogue.map((row) => ({
        productId: row.product_id,
        name: row.name,
        kind: row.kind,
        unitCode: row.unit_code,
        unitMaxDecimals: row.unit_max_decimals,
        pricingMode: row.pricing_mode,
        isActive: row.is_active,
        priceId: row.price_id,
        priceCents: row.price_cents,
        priceEffectiveFrom: row.price_effective_from,
      })),
      projectionProductReferences: projectionReferences
        .map((row) => ({ productId: row.product_id, productKind: row.product_kind }))
        .sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0)),
      sessions: sessions
        .map((row) => ({
          id: row.id,
          state: row.state,
          businessDate: row.business_date,
          openedAt: row.opened_at,
        }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      inventory: {
        items: balances
          .map((row) => ({
            productId: row.product_id,
            quantityThousandths: row.expected_quantity_thousandths,
          }))
          .sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0)),
        movementOperationIds: operationIds(inventoryMovements),
      },
      cash: {
        sessionId: cashPosition?.shop_session_id ?? active?.id ?? null,
        expectedCents: cashPosition?.expected_cash_cents ?? null,
        movementOperationIds: operationIds(cashMovements),
      },
    };
    if (rawSnapshotVersion === 2) {
      // Version 2 initialization is the canonical expected quantity; balance rows omit zero and
      // uninitialized products, so the projection base is taken from it.
      const initialization = rawInventory.initialization;
      const canonicalItems = Array.isArray(initialization)
        ? initialization.map(
            (entry: { productId: string; expectedQuantityThousandths: string }) => ({
              productId: entry.productId,
              quantityThousandths: entry.expectedQuantityThousandths,
            }),
          )
        : [];
      return workerPullSnapshotV2Schema.parse({
        ...base,
        contractVersion: 2,
        inventory: {
          ...base.inventory,
          items: canonicalItems
            .slice()
            .sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0)),
          initialization,
        },
      });
    }
    return workerPullSnapshotSchema.parse(base);
  } catch (error) {
    if (error instanceof WorkerPullError) throw error;
    throw new WorkerPullError(
      error instanceof z.ZodError || error instanceof TypeError
        ? 'malformed_remote_data'
        : 'remote_read_failed',
    );
  }
}
