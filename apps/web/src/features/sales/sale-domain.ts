import {
  calculateLineTotalCents,
  formatQuantity,
  parseQuantity,
  quantityFitsUnit,
  sumLineTotals,
  UNITS,
  type UnitCode,
} from '@avyl/domain';
import type { CatalogueProductProjection } from '../../data/local/database';
import type { SaleCreatePayloadV2 } from '@avyl/sync-contracts';

export type CashCardPaymentMethod = 'cash' | 'card';
export type SalePaymentMethod = CashCardPaymentMethod | 'credit';

export interface SaleCartLine {
  readonly productId: string;
  readonly name: string;
  readonly unitCode: UnitCode;
  readonly unitMaxDecimals: number;
  readonly priceId: string;
  readonly unitPriceCents: string;
  readonly quantityThousandths: string;
}

export interface SaleSubmission {
  readonly operationId: string;
  readonly payload: SaleCreatePayloadV2;
  readonly totalCents: string;
  readonly paymentMethod: CashCardPaymentMethod;
  readonly clientCreatedAt: string;
}

export interface SaleCreationOptions {
  readonly createId?: () => string;
  readonly cardTerminalApproved?: true;
}

export function canonicalSaleUnit(product: CatalogueProductProjection): UnitCode | null {
  if (!(product.unitCode in UNITS)) return null;
  const unitCode = product.unitCode as UnitCode;
  return UNITS[unitCode].maxDecimals === product.unitMaxDecimals ? unitCode : null;
}

export function isPhysicalCatalogueProduct(product: CatalogueProductProjection): boolean {
  return (
    product.kind === 'physical' &&
    product.isActive &&
    product.pricingMode === 'fixed' &&
    canonicalSaleUnit(product) !== null
  );
}

export function hasFixedSalePrice(product: CatalogueProductProjection): boolean {
  return (
    typeof product.priceId === 'string' &&
    product.priceId.length > 0 &&
    typeof product.priceCents === 'string' &&
    /^[1-9]\d{0,18}$/u.test(product.priceCents) &&
    BigInt(product.priceCents) <= 9_223_372_036_854_775_807n
  );
}

export function saleQuantityLabel(line: SaleCartLine): string {
  return formatQuantity(BigInt(line.quantityThousandths), line.unitCode);
}

export function saleLineTotalCents(line: SaleCartLine): bigint {
  return calculateLineTotalCents({
    quantityThousandths: BigInt(line.quantityThousandths),
    unitPriceCents: BigInt(line.unitPriceCents),
  });
}

export function saleTotalCents(lines: readonly SaleCartLine[]): bigint {
  return sumLineTotals(lines.map(saleLineTotalCents));
}

export function makeSaleCartLine(product: CatalogueProductProjection): SaleCartLine {
  const unitCode = canonicalSaleUnit(product);
  if (!isPhysicalCatalogueProduct(product) || !unitCode || !hasFixedSalePrice(product))
    throw new TypeError('This product is not available for sale.');
  return {
    productId: product.id,
    name: product.name,
    unitCode,
    unitMaxDecimals: product.unitMaxDecimals,
    priceId: product.priceId!,
    unitPriceCents: product.priceCents!,
    quantityThousandths: '1000',
  };
}

export function replaceLineQuantity(line: SaleCartLine, enteredQuantity: string): SaleCartLine {
  const quantity = parseQuantity(enteredQuantity, line.unitCode);
  if (!quantityFitsUnit(quantity, line.unitCode))
    throw new RangeError(`Quantity must use the supported ${UNITS[line.unitCode].name} precision.`);
  const next = { ...line, quantityThousandths: quantity.toString() };
  saleLineTotalCents(next);
  return next;
}

export function changeLineByOneUnit(line: SaleCartLine, direction: 1 | -1): SaleCartLine | null {
  const current = BigInt(line.quantityThousandths);
  const next = current + BigInt(direction) * 1000n;
  if (next <= 0n) return null;
  if (!quantityFitsUnit(next, line.unitCode))
    throw new RangeError(`Quantity must use the supported ${UNITS[line.unitCode].name} precision.`);
  const updated = { ...line, quantityThousandths: next.toString() };
  saleLineTotalCents(updated);
  return updated;
}

export function calculateCashChange(totalCents: bigint, tenderedCents: bigint): bigint | null {
  if (totalCents <= 0n || tenderedCents < 0n) throw new RangeError('Invalid cash amount.');
  return tenderedCents < totalCents ? null : tenderedCents - totalCents;
}

export function createSaleSubmission(
  lines: readonly SaleCartLine[],
  paymentMethod: CashCardPaymentMethod,
  options: SaleCreationOptions = {},
): SaleSubmission {
  if (lines.length === 0) throw new RangeError('Add a product before recording a sale.');
  if (paymentMethod === 'card' && options.cardTerminalApproved !== true)
    throw new TypeError('Card sales require confirmed terminal approval.');
  const total = saleTotalCents(lines);
  const createId = options.createId ?? (() => crypto.randomUUID());
  const operationId = createId();
  const payload: SaleCreatePayloadV2 = {
    saleId: createId(),
    lines: lines.map((line) => ({
      lineId: createId(),
      productId: line.productId,
      pricingMode: 'fixed',
      quantityThousandths: line.quantityThousandths,
      priceId: line.priceId,
      expectedLineTotalCents: saleLineTotalCents(line).toString(),
    })),
    payments: [
      paymentMethod === 'cash'
        ? { paymentId: createId(), method: 'cash', amountCents: total.toString() }
        : {
            paymentId: createId(),
            method: 'card',
            amountCents: total.toString(),
            terminalApproved: true,
          },
    ],
  };
  return {
    operationId,
    payload,
    totalCents: total.toString(),
    paymentMethod,
    clientCreatedAt: new Date().toISOString(),
  };
}
