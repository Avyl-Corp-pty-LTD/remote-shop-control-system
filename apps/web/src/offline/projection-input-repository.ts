import { expenseRecordPayloadV2Schema, saleCreatePayloadV2Schema } from '@avyl/sync-contracts';
import { canonicalizeUuid, selectEffectiveObservation } from '@avyl/sync';
import type { ProjectionOperation, SanitizedProjectionInput } from '@avyl/sync';
import type { LocalResultRecord } from '../data/local/database';
import { isRecognizableTypedOutbox } from '../data/local/outbox-repository';

type LocalOutboxValue = Record<string, unknown>;

/** design §8.3.1 step 1 via the shared selector; only verified sets cross this boundary (C-7). */
function effectiveObservation(row: LocalOutboxValue) {
  const effective = selectEffectiveObservation(row);
  if (effective.source === 'none') return undefined;
  return {
    verifiedDomains: effective.verifiedDomains,
    verifiedProducts: effective.verifiedProducts,
  };
}

function normalizedId(row: LocalOutboxValue, field: string): string {
  const value = row[field];
  if (typeof value !== 'string') throw new TypeError(`Invalid local projection ${field}.`);
  return canonicalizeUuid(value, `projection.${field}`);
}

export function toSanitizedProjectionInput(
  value: unknown,
  result?: LocalResultRecord,
): ProjectionOperation | null {
  if (!isRecognizableTypedOutbox(value)) throw new TypeError('Corrupt local projection row.');
  const row = value as unknown as LocalOutboxValue;
  if (row.operationType !== 'sale.create' && row.operationType !== 'expense.record') return null;
  if (row.payloadVersion !== 2)
    throw new TypeError('Unsupported local physical operation version.');
  const operationId = normalizedId(row, 'operationId');
  const shopId = normalizedId(row, 'shopId');
  const shopSessionId = normalizedId(row, 'shopSessionId');
  const localSequence = row.localSequence;
  if (!Number.isSafeInteger(localSequence) || (localSequence as number) < 1)
    throw new TypeError('Invalid local projection sequence.');
  let inventoryLines: SanitizedProjectionInput['inventoryLines'] = [];
  let cashDeltaCents: string;
  if (row.operationType === 'sale.create') {
    const parsed = saleCreatePayloadV2Schema.safeParse(row.payload);
    if (!parsed.success) throw new TypeError('Corrupt local sale projection input.');
    inventoryLines = parsed.data.lines.map((line) => ({
      productId: canonicalizeUuid(line.productId, 'productId'),
      quantityThousandths: line.quantityThousandths,
    }));
    cashDeltaCents = parsed.data.payments
      .filter((payment) => payment.method === 'cash')
      .reduce((sum, payment) => sum + BigInt(payment.amountCents), 0n)
      .toString();
  } else {
    const parsed = expenseRecordPayloadV2Schema.safeParse(row.payload);
    if (!parsed.success) throw new TypeError('Corrupt local expense projection input.');
    cashDeltaCents =
      parsed.data.paymentSource === 'till_cash'
        ? (-BigInt(parsed.data.amountCents)).toString()
        : '0';
  }
  const domains = row.observedPhysicalDomains as ('inventory' | 'cash')[] | undefined;
  const observation = effectiveObservation(row);
  const input: SanitizedProjectionInput = {
    operationId,
    shopId,
    shopSessionId,
    operationType: row.operationType,
    payloadVersion: 2,
    localSequence: localSequence as number,
    inventoryLines,
    cashDeltaCents,
    resultCode: result?.resultCode ?? null,
    observedPhysicalDomains: [...new Set(domains ?? [])].sort(),
    ...(observation ? { resolutionObservation: observation } : {}),
  };
  return {
    envelope: {
      operationId,
      shopId,
      shopSessionId,
      operationType: row.operationType,
      localSequence,
    },
    safeInput: input,
    deliveryState: row.deliveryState as ProjectionOperation['deliveryState'],
    businessOutcome:
      result?.businessOutcome ?? (row.businessOutcome as ProjectionOperation['businessOutcome']),
    ...(input.resolutionObservation ? { resolutionObservation: input.resolutionObservation } : {}),
    ...(input.observedPhysicalDomains.length
      ? { observedPhysicalDomains: input.observedPhysicalDomains }
      : {}),
  };
}

/**
 * Converts immutable local envelopes into the only operation material projection may see.
 * Expense descriptions and every other non-physical payload field stay behind this boundary.
 */
export function toSanitizedProjectionInputs(
  rows: readonly LocalOutboxValue[],
  results: readonly LocalResultRecord[],
): ProjectionOperation[] {
  const resultById = new Map(results.map((result) => [result.operationId, result]));
  return rows.flatMap((row) => {
    const operationId = normalizedId(row, 'operationId');
    const operation = toSanitizedProjectionInput(row, resultById.get(operationId));
    return operation ? [operation] : [];
  });
}
