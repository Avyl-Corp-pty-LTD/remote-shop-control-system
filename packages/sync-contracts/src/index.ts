import { z } from 'zod';

/** The intentionally generic first wire contract; business operation kinds are not defined here. */
export const operationEnvelopeV1Schema = z.object({
  schemaVersion: z.literal(1),
  operationId: z.string().uuid(),
  operationKind: z.string().min(1),
  createdAt: z.string().datetime({ offset: true }),
  payload: z.record(z.string(), z.unknown()),
});

export type OperationEnvelopeV1 = z.infer<typeof operationEnvelopeV1Schema>;
