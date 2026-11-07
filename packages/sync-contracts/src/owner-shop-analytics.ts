import { z } from 'zod';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const instant = z.string().datetime({ offset: true });
const cents = z.string().regex(/^-?\d+$/u);
const quantity = z.string().regex(/^-?\d+(?:\.\d{1,3})?$/u);
const availability = z.enum(['CONFIRMED', 'INCOMPLETE', 'UNAVAILABLE']);

export const ownerShopAnalyticsPeriodInputSchema = z
  .object({
    fromDate: date,
    toDateExclusive: date,
    granularity: z.enum(['DAY', 'WEEK', 'MONTH']),
  })
  .strict();
export type OwnerShopAnalyticsPeriodInput = z.infer<typeof ownerShopAnalyticsPeriodInputSchema>;

const trendBucket = z
  .object({
    from: date,
    toExclusive: date,
    status: availability,
    salesCents: cents.nullable(),
    transactionCount: cents.nullable(),
    unitsSold: quantity.nullable(),
    averageTransactionCents: cents.nullable(),
  })
  .strict();

export const ownerShopAnalyticsV1Schema = z
  .object({
    contractVersion: z.literal(1),
    report: z.literal('owner_shop_analytics_v1'),
    shop: z.object({ id: uuid, name: z.string().min(1) }).strict(),
    currency: z.literal('ZAR'),
    period: z
      .object({
        from: date,
        toExclusive: date,
        timezone: z.literal('Africa/Johannesburg'),
        granularity: z.enum(['DAY', 'WEEK', 'MONTH']),
        status: z.enum(['SETTLED_HISTORICAL', 'LIVE_REVISABLE', 'INCOMPLETE']),
        sessionCount: z.number().int().nonnegative().max(400),
        comparableFrom: date,
        comparableToExclusive: date,
      })
      .strict(),
    asOf: instant,
    sales: z
      .object({
        status: availability,
        salesCents: cents.nullable(),
        transactionCount: cents.nullable(),
        unitsSold: quantity.nullable(),
        averageTransactionCents: cents.nullable(),
        trend: z.array(trendBucket).max(366),
      })
      .strict(),
    products: z
      .object({
        status: availability,
        items: z
          .array(
            z
              .object({
                productId: uuid,
                name: z.string().min(1),
                unitCode: z.string().min(1),
                unitsSold: quantity,
                salesCents: cents,
                contributionBps: cents.nullable(),
                rank: z.number().int().positive(),
                active: z.boolean(),
                costCents: cents.nullable(),
                costStatus: availability,
              })
              .strict(),
          )
          .max(100),
        limit: z.literal(100),
        truncated: z.boolean(),
        costAvailability: availability,
      })
      .strict(),
    comparison: z
      .object({
        status: availability,
        salesDeltaCents: cents.nullable(),
        salesChangeBasisPoints: cents.nullable(),
        transactionsDelta: cents.nullable(),
        unitsSoldDelta: quantity.nullable(),
        priorSalesCents: cents.nullable(),
        priorTransactionCount: cents.nullable(),
        priorPeriodFrom: date,
        priorPeriodToExclusive: date,
      })
      .strict(),
    payments: z
      .object({
        status: availability,
        basis: z.literal('GROSS_ORIGINAL_SALE_TENDER'),
        refundsIncluded: z.literal(false),
        creditRepaymentsIncluded: z.literal(false),
        digitalValueIncluded: z.literal(false),
        tenders: z
          .array(z.object({ method: z.string().min(1), amountCents: cents }).strict())
          .max(10),
      })
      .strict(),
    inventory: z
      .object({
        status: availability,
        quantityUnit: z.literal('PRODUCT_NATIVE_UNIT'),
        financialValueAvailable: z.literal(false),
        items: z
          .array(
            z
              .object({
                productId: uuid,
                name: z.string().min(1),
                unitCode: z.string().min(1),
                received: quantity,
                sold: quantity,
                writtenOff: quantity,
                countAdjustment: quantity,
                otherAdjustment: quantity,
                remainingQuantity: quantity.nullable(),
              })
              .strict(),
          )
          .max(1000),
        truncated: z.boolean(),
        limit: z.literal(1000),
      })
      .strict(),
    completeness: z
      .object({
        classification: availability,
        reasons: z.array(z.string().min(1)).max(32),
        sales4BStatus: z.string().min(1),
        sales4BReconciliation: z.string().min(1),
        trendReconciliation: z.enum(['PASS', 'MISMATCH']),
      })
      .strict(),
    limitations: z.array(z.string().min(1)).max(32),
  })
  .strict()
  .superRefine((report, context) => {
    if (report.period.toExclusive <= report.period.from)
      context.addIssue({
        code: 'custom',
        path: ['period'],
        message: 'The period must be non-empty.',
      });
    if (
      report.comparison.salesChangeBasisPoints !== null &&
      report.comparison.priorSalesCents === '0'
    )
      context.addIssue({
        code: 'custom',
        path: ['comparison'],
        message: 'A zero baseline cannot have a percentage.',
      });
    if (report.payments.refundsIncluded || report.payments.creditRepaymentsIncluded)
      context.addIssue({
        code: 'custom',
        path: ['payments'],
        message: 'Payment mix is original tender only.',
      });
  });

export type OwnerShopAnalyticsV1 = z.infer<typeof ownerShopAnalyticsV1Schema>;
