import { z } from 'zod';
import { canonicalizeUuid, canonicalizeUuidList, RFC_UUID_PATTERN } from './identifiers';
import { SNAPSHOT_RESOURCE_TYPES, type SnapshotRecord } from './model';

const uuid = z
  .string()
  .regex(RFC_UUID_PATTERN)
  .transform((value) => value.toLowerCase());
const snapshotInputSchema = z
  .object({
    shopId: uuid,
    resourceType: z.enum(SNAPSHOT_RESOURCE_TYPES),
    payload: z.unknown(),
    fetchedAt: z.string().datetime({ offset: true }),
    operationIds: z.array(uuid).max(2048).optional(),
    contractVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  })
  .strict();

export function parseSnapshotInput(input: unknown): Omit<SnapshotRecord, 'id'> {
  const parsed = snapshotInputSchema.parse(input);
  const operationIds = parsed.operationIds
    ? canonicalizeUuidList(parsed.operationIds, 'operationIds')
    : undefined;
  if (operationIds && new Set(operationIds).size !== operationIds.length)
    throw new TypeError('Snapshot operationIds must be unique.');
  return {
    shopId: canonicalizeUuid(parsed.shopId, 'snapshot.shopId'),
    resourceType: parsed.resourceType,
    payload: parsed.payload,
    fetchedAt: new Date(parsed.fetchedAt).toISOString(),
    ...(operationIds ? { operationIds } : {}),
    ...(parsed.contractVersion ? { contractVersion: parsed.contractVersion } : {}),
  };
}
