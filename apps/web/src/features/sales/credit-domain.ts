import { SALE_MAX_LINES } from '@avyl/domain';
import type { OperationEnvelopeV1, SaleCreatePayloadV3 } from '@avyl/sync-contracts';
import type { SaleCartLine } from './sale-domain';
import { saleLineTotalCents, saleTotalCents } from './sale-domain';

export interface CreditSaleSubmission {
  readonly reservationRequestId: string;
  readonly payload: SaleCreatePayloadV3;
  readonly totalCents: string;
  readonly paymentMethod: 'credit';
  readonly clientCreatedAt: string;
}

export interface PreparedCreditSaleSubmission extends CreditSaleSubmission {
  readonly operationId: string;
  readonly envelope: OperationEnvelopeV1;
}

export interface CreditCashSplit {
  readonly creditCents: bigint;
  readonly cashCents: bigint;
}

export type CreditOperationResultClass =
  | 'accepted'
  | 'not_recorded'
  | 'owner_review'
  | 'unconfirmed';

const ZERO_EFFECT_NEEDS_ATTENTION_CODES = new Set([
  'session_not_active',
  'product_inactive',
  'price_superseded',
  'line_total_mismatch',
]);

/** Classifies only canonical sale results whose server path proves the outcome. */
export function classifyCreditOperationResult(
  state: string,
  code: string | null,
): CreditOperationResultClass {
  if (state === 'accepted' && code === 'sale_recorded') return 'accepted';
  // The operation guards prohibit business facts for every rejected sale.
  if (state === 'rejected') return 'not_recorded';
  if (state === 'needs_attention' && code && ZERO_EFFECT_NEEDS_ATTENTION_CODES.has(code))
    return 'not_recorded';
  if (state === 'needs_attention') return 'owner_review';
  return 'unconfirmed';
}

export function splitCreditSale(totalCents: bigint, creditCents: bigint): CreditCashSplit {
  if (totalCents <= 0n || creditCents <= 0n || creditCents > totalCents)
    throw new RangeError('Credit amount must be between zero and the sale total.');
  return { creditCents, cashCents: totalCents - creditCents };
}

export function createCreditSaleSubmission(
  lines: readonly SaleCartLine[],
  customerId: string,
  creditCents: bigint,
  options: { readonly createId?: () => string; readonly createdAt?: () => string } = {},
): CreditSaleSubmission {
  if (lines.length === 0 || lines.length > SALE_MAX_LINES)
    throw new RangeError('Review the products before recording a credit sale.');
  const totalCents = saleTotalCents(lines);
  const split = splitCreditSale(totalCents, creditCents);
  const createId = options.createId ?? (() => crypto.randomUUID());
  const payments: SaleCreatePayloadV3['payments'] = [
    ...(split.cashCents > 0n
      ? [
          {
            paymentId: createId(),
            method: 'cash' as const,
            amountCents: split.cashCents.toString(),
          },
        ]
      : []),
    { paymentId: createId(), method: 'credit', amountCents: split.creditCents.toString() },
  ];
  const payload: SaleCreatePayloadV3 = {
    saleId: createId(),
    customerId,
    lines: lines.map((line) => ({
      lineId: createId(),
      productId: line.productId,
      pricingMode: 'fixed',
      quantityThousandths: line.quantityThousandths,
      priceId: line.priceId,
      expectedLineTotalCents: saleLineTotalCents(line).toString(),
    })),
    payments,
  };
  return {
    reservationRequestId: createId(),
    payload,
    totalCents: totalCents.toString(),
    paymentMethod: 'credit',
    clientCreatedAt: (options.createdAt ?? (() => new Date().toISOString()))(),
  };
}
