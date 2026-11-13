import { z } from 'zod';

const cents = z.string().regex(/^-?\d+$/);
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const instant = z.string().datetime({ offset: true });
const effectRisk = z.enum([
  'NO_EXTERNAL_EFFECT',
  'POSSIBLE_CASH_CUSTODY',
  'POSSIBLE_EXTERNAL_PAYMENT',
  'POSSIBLE_PHYSICAL_GOODS',
  'POSSIBLE_COMBINED',
  'UNKNOWN_EFFECT',
]);

const salesMetricsV1 = z
  .object({
    originalGrossCents: cents,
    signedCorrectionEffectsCents: cents,
    completedRefundPrincipalCents: cents,
    netCompletedSalesCents: cents,
    originalSaleTransactions: z.number().int().nonnegative(),
    refundedTransactions: z.number().int().nonnegative(),
    netBasketNumeratorCents: cents,
    netBasketDenominator: z.number().int().nonnegative(),
    cashTenderEffectCents: cents,
    cardTenderEffectCents: cents,
    creditTenderEffectCents: cents,
    legacyUnallocatedCents: cents,
    productsByQuantity: z
      .array(
        z
          .object({
            productId: z.string().uuid(),
            unitCode: z.string().min(1).max(32),
            netQuantity: z.string().regex(/^-?\d+(?:\.\d{1,3})?$/),
            netValueCents: cents,
          })
          .strict(),
      )
      .max(20),
    productsByValue: z
      .array(
        z
          .object({
            productId: z.string().uuid(),
            unitCode: z.string().min(1).max(32),
            netQuantity: z.string().regex(/^-?\d+(?:\.\d{1,3})?$/),
            netValueCents: cents,
          })
          .strict(),
      )
      .max(20),
    productsTruncated: z.boolean(),
    possibleEffects: z
      .object({
        count: z.number().int().nonnegative(),
        byCategoryRisk: z.array(
          z
            .object({
              operationCategory: z.string().min(1).max(80),
              effectRisk,
              operationCount: z.number().int().positive(),
              knownAmountCount: z.number().int().nonnegative(),
            })
            .strict(),
        ),
        operations: z
          .array(
            z
              .object({
                operationId: z.string().uuid(),
                operationCategory: z.string().min(1).max(80),
                state: z.enum(['awaiting_dependencies', 'rejected', 'needs_attention']),
                effectRisk,
                sessionId: z.string().uuid(),
                knownAmountCents: cents.nullable(),
                amountState: z.enum(['UNKNOWN_AMOUNT', 'KNOWN_REQUEST_AMOUNT']),
              })
              .strict(),
          )
          .max(100),
        truncated: z.boolean(),
      })
      .strict(),
  })
  .strict();

const reportPeriodV1 = z
  .object({
    kind: z.enum(['DAY', 'WEEK', 'MONTH']),
    from: localDate,
    toExclusive: localDate,
    status: z.enum(['NO_SESSIONS_IN_PERIOD', 'IN_PROGRESS', 'CLOSED']),
    sessionCount: z.number().int().nonnegative(),
    sessions: z
      .array(
        z
          .object({
            sessionId: z.string().uuid(),
            businessDate: localDate,
            state: z.enum(['OPEN', 'ACTIVE', 'CLOSING', 'CLOSED']),
            openedAt: instant,
            closedAt: instant.nullable(),
          })
          .strict(),
      )
      .max(400),
  })
  .strict();

export const ownerSalesReportV1Schema = z
  .object({
    definitionVersion: z.literal(1),
    report: z.literal('sales'),
    period: reportPeriodV1,
    asOf: instant,
    status: z.enum(['AVAILABLE', 'NO_SESSIONS_IN_PERIOD']),
    quality: z.enum(['GOOD', 'INCOMPLETE', 'NEEDS_ATTENTION', 'UNKNOWN']),
    assumptions: z.array(z.string().min(1).max(80)),
    metrics: salesMetricsV1.nullable(),
    reconciliation: z
      .object({
        R1: z.enum(['PASS', 'MISMATCH']),
        R7: z.enum(['PASS', 'MISMATCH']),
        lineOriginalGrossCents: cents,
        lineCorrectionEffectsCents: cents,
        originalTenderCents: cents,
        signedAmendmentTenderEffectsCents: cents,
        legacyRemainderCents: cents,
        R7CompletedRefundPrincipalCents: cents,
        R7PayoutEvidenceCents: cents,
        R7CreditReductionCents: cents,
      })
      .strict()
      .nullable(),
  })
  .strict();

export type OwnerSalesReportV1 = z.infer<typeof ownerSalesReportV1Schema>;

const refundSettlementAmounts = z
  .object({
    completedRefundCount: z.number().int().nonnegative(),
    completedRefundPrincipalCents: cents,
    cashPayoutCents: cents,
    cardPayoutCents: cents,
    creditReductionCents: cents,
    totalSettlementEvidenceCents: cents,
  })
  .strict();

export const ownerRefundSettlementReportV1Schema = z
  .object({
    definitionVersion: z.literal(1),
    report: z.literal('refund_settlement'),
    period: reportPeriodV1,
    asOf: instant,
    status: z.enum(['AVAILABLE', 'NO_SESSIONS_IN_PERIOD']),
    quality: z.enum(['GOOD', 'INCOMPLETE', 'NEEDS_ATTENTION', 'UNKNOWN']),
    assumptions: z.array(z.string().min(1).max(80)),
    metrics: refundSettlementAmounts.nullable(),
    reconciliation: z
      .object({
        R7: z.enum(['PASS', 'MISMATCH']),
        completedRefundPrincipalCents: cents,
        cashPayoutEvidenceCents: cents,
        cardPayoutEvidenceCents: cents,
        creditReductionEvidenceCents: cents,
        totalSettlementEvidenceCents: cents,
      })
      .strict()
      .nullable(),
  })
  .strict()
  .superRefine((report, context) => {
    if (!report.metrics || !report.reconciliation) return;
    const metrics = report.metrics;
    const settlement =
      BigInt(metrics.cashPayoutCents) +
      BigInt(metrics.cardPayoutCents) +
      BigInt(metrics.creditReductionCents);
    if (settlement !== BigInt(metrics.totalSettlementEvidenceCents)) {
      context.addIssue({
        code: 'custom',
        message: 'total settlement evidence must sum to its canonical consequence categories',
      });
    }
    if (
      report.reconciliation.R7 === 'PASS' &&
      (settlement !== BigInt(metrics.completedRefundPrincipalCents) ||
        BigInt(report.reconciliation.totalSettlementEvidenceCents) !== settlement)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'R7 PASS requires independent principal and settlement totals to agree',
      });
    }
  });
export type OwnerRefundSettlementReportV1 = z.infer<typeof ownerRefundSettlementReportV1Schema>;

const profitabilityCents = z.string().regex(/^-?(0|[1-9]\d{0,37})$/);
const profitabilityAvailability = z.enum([
  'NOT_ACTIVATED',
  'PARTIAL_COST_COVERAGE',
  'AVAILABLE',
  'INTEGRITY_ERROR',
  'MARGIN_UNDEFINED_ZERO_SALES',
  'MARGIN_UNDEFINED_NEGATIVE_SALES',
]);
export const ownerProfitabilityReportV1Schema = z
  .object({
    definitionVersion: z.literal(1),
    report: z.literal('profitability'),
    period: reportPeriodV1,
    asOf: instant,
    status: z.enum(['AVAILABLE', 'NO_SESSIONS_IN_PERIOD']),
    quality: z.enum(['PASS', 'MISMATCH', 'UNAVAILABLE']),
    revenue: z
      .object({
        physicalNetSalesCents: profitabilityCents,
        digitalNetSalesCents: profitabilityCents,
        netCompletedSalesCents: profitabilityCents,
      })
      .strict()
      .nullable(),
    cost: z
      .object({
        availability: profitabilityAvailability,
        physicalCogsCents: profitabilityCents.nullable(),
        exactSubminor: profitabilityCents.nullable(),
        exactMinusRoundedSubminor: profitabilityCents.nullable(),
        requiredEventCount: z.number().int().nonnegative(),
        coveredEventCount: z.number().int().nonnegative(),
        missingEventCount: z.number().int().nonnegative(),
        missingReasons: z
          .array(
            z
              .object({
                reason: z.string().min(1).max(80),
                eventCount: z.number().int().positive(),
              })
              .strict(),
          )
          .max(20),
        noCogsReversalPostedCount: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
    grossProfit: z
      .object({
        availability: profitabilityAvailability,
        physicalProductGrossProfitCents: profitabilityCents.nullable(),
        physicalGrossMarginPercent: z
          .string()
          .regex(/^-?\d{1,38}\.\d{2}$/)
          .nullable(),
        disclosure: z.literal('Excludes digital services'),
      })
      .strict()
      .nullable(),
    inventoryLosses: z
      .object({
        status: z.enum(['AVAILABLE', 'PARTIAL', 'UNKNOWN', 'NOT_ACTIVATED', 'INTEGRITY_ERROR']),
        writeOffCents: profitabilityCents.nullable(),
        negativeAdjustmentCents: profitabilityCents.nullable(),
        conversionLossCents: profitabilityCents.nullable(),
        unknownLossCount: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
    reconciliation: z
      .object({
        'R-P1': z.enum(['PASS', 'MISMATCH', 'NOT_APPLICABLE']),
        'R-P2': z.enum(['PASS', 'MISMATCH', 'NOT_APPLICABLE']),
        'R-P3': z.enum(['PASS', 'MISMATCH', 'NOT_APPLICABLE']),
        'R-P4': z.enum(['PASS', 'MISMATCH', 'NOT_APPLICABLE']),
        'R-P5': z.enum(['PASS', 'MISMATCH', 'NOT_APPLICABLE']),
        'R-P6': z.enum(['PASS', 'MISMATCH', 'NOT_APPLICABLE']),
        'R-P7': z.enum(['PASS', 'MISMATCH', 'NOT_APPLICABLE']),
      })
      .strict()
      .nullable(),
    limitations: z.array(z.string().min(1).max(120)).max(20),
  })
  .strict()
  .superRefine((report, context) => {
    if (!report.revenue || !report.cost || !report.grossProfit || !report.reconciliation) return;
    const withheld = ['NOT_ACTIVATED', 'PARTIAL_COST_COVERAGE', 'INTEGRITY_ERROR'].includes(
      report.cost.availability,
    );
    if (
      withheld &&
      (report.cost.physicalCogsCents !== null ||
        report.grossProfit.physicalProductGrossProfitCents !== null)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'withheld cost coverage cannot carry a COGS or gross-profit amount',
      });
    }
    if (!withheld && report.cost.physicalCogsCents === null) {
      context.addIssue({
        code: 'custom',
        message: 'available cost coverage requires a supported COGS amount',
      });
    }
    if (
      BigInt(report.revenue.physicalNetSalesCents) + BigInt(report.revenue.digitalNetSalesCents) !==
      BigInt(report.revenue.netCompletedSalesCents)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'physical and digital revenue must reconcile to approved net sales',
      });
    }
    const failedCheck = Object.values(report.reconciliation).some(
      (result) => result === 'MISMATCH',
    );
    if (failedCheck !== (report.quality === 'MISMATCH')) {
      context.addIssue({
        code: 'custom',
        message: 'reconciliation mismatch and report quality must agree',
      });
    }
    if (
      report.quality === 'MISMATCH' &&
      report.grossProfit.physicalProductGrossProfitCents !== null
    ) {
      context.addIssue({
        code: 'custom',
        message: 'integrity failures must withhold physical gross profit',
      });
    }
  });
export type OwnerProfitabilityReportV1 = z.infer<typeof ownerProfitabilityReportV1Schema>;

const cashReportSessionV1 = z
  .object({
    sessionId: z.string().uuid(),
    businessDate: localDate,
    state: z.enum(['OPEN', 'ACTIVE', 'CLOSING', 'CLOSED']),
    openedAt: instant,
    closedAt: instant.nullable(),
    openingCashCents: cents.nullable(),
    openingBasisSource: z.string().nullable(),
    openingBasisKnown: z.boolean(),
    movementNetCents: cents,
    expectedClosingCashCents: cents.nullable(),
    countId: z.string().uuid().nullable(),
    countedCashCents: cents.nullable(),
    cashVarianceCents: cents.nullable(),
    stockCountId: z.string().uuid().nullable(),
    stockCountValidity: z.enum(['valid', 'invalidated']).nullable(),
    stockCountVarianceByUnit: z
      .array(
        z
          .object({
            unitCode: z.string().min(1).max(32),
            absoluteVarianceQuantity: z.string().regex(/^\d+(?:\.\d{1,3})?$/),
          })
          .strict(),
      )
      .nullable(),
    depositActualCents: cents,
    depositExpectedCents: cents,
    depositVarianceCents: cents,
  })
  .strict();

export const ownerCashReportV1Schema = z
  .object({
    definitionVersion: z.literal(1),
    report: z.literal('cash'),
    period: reportPeriodV1,
    asOf: instant,
    assumptions: z.array(z.string().min(1).max(80)),
    status: z.enum(['AVAILABLE', 'NO_SESSIONS_IN_PERIOD']),
    quality: z.enum(['GOOD', 'INCOMPLETE', 'NEEDS_ATTENTION', 'UNKNOWN']),
    metrics: z
      .object({
        sessions: z.array(cashReportSessionV1).max(400),
        totals: z
          .object({
            movementTypes: z.array(
              z
                .object({ movementType: z.string(), deltaCents: cents, count: z.number().int() })
                .strict(),
            ),
            expenseCategories: z.array(
              z
                .object({
                  category: z.string(),
                  isOperatingExpense: z.boolean(),
                  amountCents: cents,
                  count: z.number().int(),
                })
                .strict(),
            ),
            operatingExpenseCents: cents,
            tillCashExpenseCents: cents,
            nonTillExpenseCents: cents,
            depositActualCents: cents,
            depositExpectedCents: cents,
            depositVarianceCents: cents,
          })
          .strict(),
      })
      .strict()
      .nullable(),
    reconciliation: z
      .object({
        R2: z.enum(['PASS', 'MISMATCH', 'UNKNOWN']),
        expectedClosingEqualsOpeningPlusMovements: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type OwnerCashReportV1 = z.infer<typeof ownerCashReportV1Schema>;

export const ownerProcurementReportV1Schema = z
  .object({
    definitionVersion: z.literal(1),
    report: z.literal('procurement'),
    period: reportPeriodV1,
    asOf: instant,
    assumptions: z.array(z.string().min(1).max(80)),
    status: z.enum(['AVAILABLE', 'NO_SESSIONS_IN_PERIOD']),
    quality: z.enum(['GOOD', 'INCOMPLETE', 'NEEDS_ATTENTION', 'UNKNOWN']),
    metrics: z
      .object({
        purchases: z.array(
          z
            .object({
              purchaseId: z.string().uuid(),
              purchaseDate: localDate,
              purchaseSessionId: z.string().uuid(),
              origin: z.enum(['owner_procurement', 'emergency_local']),
              supplier: z.string().min(1).max(120),
              lines: z.array(
                z
                  .object({
                    lineId: z.string().uuid(),
                    productId: z.string().uuid(),
                    productName: z.string().min(1).max(120),
                    unitCode: z.string().min(1).max(32),
                    purchasedQuantity: z.string(),
                    receivedQuantity: z.string(),
                    inTransitQuantity: z.string(),
                    lineCostCents: cents.nullable(),
                  })
                  .strict(),
              ),
              payments: z.array(
                z
                  .object({
                    expenseId: z.string().uuid(),
                    paymentSessionId: z.string().uuid(),
                    amountCents: cents,
                    paymentSource: z.enum(['till_cash', 'non_till']),
                    recordedAt: instant,
                  })
                  .strict(),
              ),
              receipts: z.array(
                z
                  .object({
                    receiptId: z.string().uuid(),
                    receiptSessionId: z.string().uuid(),
                    recordedAt: instant,
                    lines: z.array(
                      z
                        .object({
                          receiptLineId: z.string().uuid(),
                          purchaseLineId: z.string().uuid(),
                          productId: z.string().uuid(),
                          unitCode: z.string().min(1).max(32),
                          quantity: z.string(),
                        })
                        .strict(),
                    ),
                  })
                  .strict(),
              ),
            })
            .strict(),
        ),
        totals: z
          .object({
            purchaseCount: z.number().int().nonnegative(),
            lineCount: z.number().int().nonnegative(),
            costedLineSubtotalCents: cents,
            costedLineCount: z.number().int().nonnegative(),
            missingCostLineCount: z.number().int().nonnegative(),
            purchasePaymentCents: cents,
            inTransitLines: z.array(
              z
                .object({
                  purchaseId: z.string().uuid(),
                  lineId: z.string().uuid(),
                  productId: z.string().uuid(),
                  productName: z.string().min(1).max(120),
                  unitCode: z.string().min(1).max(32),
                  quantity: z.string(),
                })
                .strict(),
            ),
          })
          .strict(),
        costedLineBasis: z.literal('RECORDED_PURCHASE_LINE_COST_ONLY'),
        purchasePaymentIsSeparateFromReceipt: z.literal(true),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type OwnerProcurementReportV1 = z.infer<typeof ownerProcurementReportV1Schema>;

const reportReconciliationStatus = z.enum(['PASS', 'MISMATCH', 'UNKNOWN']);
export const ownerCreditReportV1Schema = z
  .object({
    definitionVersion: z.literal(1),
    report: z.literal('credit'),
    period: reportPeriodV1,
    asOf: instant,
    assumptions: z.array(z.string().min(1).max(80)),
    status: z.enum(['AVAILABLE', 'PARTIAL', 'NO_SESSIONS_IN_PERIOD']),
    quality: z.enum(['GOOD', 'INCOMPLETE', 'NEEDS_ATTENTION', 'UNKNOWN']),
    metrics: z
      .object({
        creditIssuedCents: cents,
        repaymentsCollectedCents: cents,
        repaymentAllocationsCents: cents,
        unallocatedCollectionsCents: cents,
        openingOutstandingCents: cents.nullable(),
        endingOutstandingCents: cents.nullable(),
        refundCreditReductionsCents: cents,
        aging: z
          .object({
            notYetDueCents: cents,
            overdue1To30Cents: cents,
            overdue31To60Cents: cents,
            overdue61To90Cents: cents,
            overdueOver90Cents: cents,
            overdueCustomerCount: z.number().int().nonnegative(),
          })
          .strict()
          .nullable(),
        historicalBanState: z.literal('NOT_RECORDED'),
      })
      .strict()
      .nullable(),
    reconciliation: z
      .object({
        R4: reportReconciliationStatus,
        openingOutstandingCents: cents,
        endingOutstandingCents: cents,
        issuedCents: cents,
        allocatedRepaymentsCents: cents,
        refundReductionsCents: cents,
        differenceCents: cents,
        expectedDifferenceCents: cents,
      })
      .strict()
      .nullable(),
  })
  .strict();
export type OwnerCreditReportV1 = z.infer<typeof ownerCreditReportV1Schema>;

export const ownerStockReportV1Schema = z
  .object({
    definitionVersion: z.literal(1),
    report: z.literal('stock'),
    period: reportPeriodV1,
    asOf: instant,
    assumptions: z.array(z.string().min(1).max(80)),
    status: z.enum(['AVAILABLE', 'PARTIAL', 'NO_SESSIONS_IN_PERIOD']),
    quality: z.enum(['GOOD', 'INCOMPLETE', 'NEEDS_ATTENTION', 'UNKNOWN']),
    metrics: z
      .object({
        products: z.array(
          z
            .object({
              productId: z.string().uuid(),
              productName: z.string().min(1).max(120),
              productKind: z.literal('physical'),
              unitCode: z.string().min(1).max(32),
              active: z.boolean(),
              beginningQuantity: z.string(),
              inPeriodMovement: z.string(),
              endingQuantity: z.string(),
              countVariance: z.string(),
              movementCount: z.number().int().nonnegative(),
            })
            .strict(),
        ),
        productCount: z.number().int().nonnegative(),
        movementLedgerWatermark: cents,
        nativeUnitsPreserved: z.literal(true),
        lossFactsAreExplanatory: z.literal(true),
        historicalBasis: z.enum(['LEGACY_UNSEQUENCED', 'RECORDED_LEDGER']),
      })
      .strict()
      .nullable(),
    reconciliation: z
      .object({
        R3: reportReconciliationStatus,
        comparedAtLedgerWatermark: cents,
        balanceProjectionConsistent: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type OwnerStockReportV1 = z.infer<typeof ownerStockReportV1Schema>;

export const ownerAttentionQualityTotalsV1Schema = z
  .object({
    definitionVersion: z.literal(1),
    asOf: instant,
    status: z.enum(['AVAILABLE', 'PARTIAL']),
    freshness: z.enum(['CURRENT', 'STALE', 'UNKNOWN']),
    openParents: z.number().int().nonnegative(),
    assessedCount: z.number().int().nonnegative(),
    couldNotBeFullyAssessed: z.number().int().nonnegative(),
    qualityCounts: z
      .object({
        GOOD: z.number().int().nonnegative(),
        INCOMPLETE: z.number().int().nonnegative(),
        NEEDS_ATTENTION: z.number().int().nonnegative(),
        UNKNOWN: z.number().int().nonnegative(),
      })
      .strict(),
    severityCounts: z
      .object({
        critical: z.number().int().nonnegative(),
        actionRequired: z.number().int().nonnegative(),
        warning: z.number().int().nonnegative(),
        informational: z.number().int().nonnegative(),
        actionable: z.number().int().nonnegative(),
      })
      .strict(),
    categoryCounts: z
      .object({
        cashIntegrity: z.number().int().nonnegative(),
        stockIntegrity: z.number().int().nonnegative(),
        unresolvedOperations: z.number().int().nonnegative(),
        credit: z.number().int().nonnegative(),
        stockLevel: z.number().int().nonnegative(),
        freshness: z.number().int().nonnegative(),
      })
      .strict(),
    allClear: z.boolean(),
    itemsTruncated: z.boolean(),
  })
  .strict()
  .superRefine((value, context) => {
    const assessedFromQualities = Object.values(value.qualityCounts).reduce(
      (sum, count) => sum + count,
      0,
    );
    if (value.assessedCount + value.couldNotBeFullyAssessed !== value.openParents) {
      context.addIssue({
        code: 'custom',
        message: 'attention assessment counts must reconcile to open parents',
      });
    }
    if (assessedFromQualities !== value.assessedCount) {
      context.addIssue({
        code: 'custom',
        message: 'attention quality counts must reconcile to assessed items',
      });
    }
    if (
      value.allClear &&
      (value.status !== 'AVAILABLE' ||
        value.freshness !== 'CURRENT' ||
        value.openParents !== 0 ||
        value.assessedCount !== 0 ||
        value.couldNotBeFullyAssessed !== 0 ||
        Object.values(value.qualityCounts).some((count) => count !== 0) ||
        Object.values(value.severityCounts).some((count) => count !== 0) ||
        Object.values(value.categoryCounts).some((count) => count !== 0) ||
        value.itemsTruncated)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'allClear requires a complete current empty set',
      });
    }
  });
export type OwnerAttentionQualityTotalsV1 = z.infer<typeof ownerAttentionQualityTotalsV1Schema>;

export const ownerSaleDetailV1Schema = z
  .object({
    definitionVersion: z.literal(1),
    asOf: instant,
    saleId: z.string().uuid(),
    shopId: z.string().uuid(),
    originalSessionId: z.string().uuid(),
    recordedAt: instant,
    originalGrossCents: cents,
    actorRole: z.enum(['owner', 'worker']),
    lines: z.array(
      z
        .object({
          lineId: z.string().uuid(),
          productId: z.string().uuid(),
          productName: z.string().min(1).max(120),
          productKind: z.string().min(1).max(32),
          unitCode: z.string().min(1).max(32),
          quantity: z.string().regex(/^\d+(?:\.\d{1,3})?$/),
          lineTotalCents: cents,
        })
        .strict(),
    ),
    tenders: z.array(
      z
        .object({
          paymentId: z.string().uuid(),
          method: z.enum(['cash', 'card']),
          amountCents: cents,
        })
        .strict(),
    ),
    amendments: z.array(
      z
        .object({
          amendmentId: z.string().uuid(),
          kind: z.enum(['correction', 'refund']),
          eventSessionId: z.string().uuid(),
          recordedAt: instant,
          actorRole: z.enum(['owner', 'worker']),
          lines: z.array(
            z
              .object({
                lineId: z.string().uuid(),
                role: z.enum(['reversed', 'replacement']),
                productId: z.string().uuid(),
                unitCode: z.string().min(1).max(32),
                quantity: z.string().regex(/^\d+(?:\.\d{1,3})?$/),
                lineTotalCents: cents,
                returnDisposition: z.string().nullable(),
                inventoryEffectState: z.string(),
              })
              .strict(),
          ),
          stockEffectAck: z.enum(['none', 'defer_to_count']),
          refundCompleted: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export type OwnerSaleDetailV1 = z.infer<typeof ownerSaleDetailV1Schema>;

const refundPayoutSourceV1 = z
  .object({
    payoutId: z.string().uuid(),
    sourceTable: z.literal('sale_refund_payouts'),
    method: z.enum(['cash', 'card']),
    amountCents: cents,
    eventSessionId: z.string().uuid(),
    recordedAt: instant,
  })
  .strict();

const creditReductionSourceV1 = z
  .object({
    reductionId: z.string().uuid(),
    sourceTable: z.literal('credit_obligation_reductions'),
    amountCents: cents,
    recordedAt: instant,
  })
  .strict();

const refundSettlementDetailV2 = z
  .object({
    settlementState: z.enum(['NOT_COMPLETED', 'RECONCILED', 'MISMATCH', 'UNKNOWN']),
    authorizationId: z.string().uuid().nullable(),
    completionOperationId: z.string().uuid().nullable(),
    completedAt: instant.nullable(),
    principalCents: cents.nullable(),
    cashPayoutCents: cents.nullable(),
    cardPayoutCents: cents.nullable(),
    creditReductionCents: cents.nullable(),
    totalSettlementEvidenceCents: cents.nullable(),
    payoutRows: z.array(refundPayoutSourceV1),
    creditReductionRows: z.array(creditReductionSourceV1),
  })
  .strict()
  .superRefine((settlement, context) => {
    if (
      settlement.settlementState === 'NOT_COMPLETED' ||
      settlement.settlementState === 'UNKNOWN'
    ) {
      if (settlement.principalCents !== null || settlement.totalSettlementEvidenceCents !== null) {
        context.addIssue({
          code: 'custom',
          message: 'incomplete refund settlement amounts must remain unavailable',
        });
      }
      return;
    }
    const amounts = [
      settlement.principalCents,
      settlement.cashPayoutCents,
      settlement.cardPayoutCents,
      settlement.creditReductionCents,
      settlement.totalSettlementEvidenceCents,
    ];
    if (amounts.some((amount) => amount === null)) {
      context.addIssue({
        code: 'custom',
        message: 'completed refund settlement amounts must be present',
      });
      return;
    }
    const evidence =
      BigInt(settlement.cashPayoutCents!) +
      BigInt(settlement.cardPayoutCents!) +
      BigInt(settlement.creditReductionCents!);
    if (evidence !== BigInt(settlement.totalSettlementEvidenceCents!)) {
      context.addIssue({
        code: 'custom',
        message: 'refund settlement total must equal cash, card and credit evidence',
      });
    }
    if (
      settlement.settlementState === 'RECONCILED' &&
      evidence !== BigInt(settlement.principalCents!)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'reconciled refund evidence must equal refund principal',
      });
    }
  });

export const ownerSaleDetailV2Schema = ownerSaleDetailV1Schema
  .extend({
    definitionVersion: z.literal(2),
    amendments: ownerSaleDetailV1Schema.shape.amendments.element
      .extend({
        refundSettlement: refundSettlementDetailV2.nullable(),
      })
      .array(),
  })
  .strict();
export type OwnerSaleDetailV2 = z.infer<typeof ownerSaleDetailV2Schema>;

const activityEventV2Schema = z
  .object({
    definitionVersion: z.literal(2),
    shopId: z.string().uuid(),
    eventId: z.string().min(1).max(100),
    eventClass: z.enum([
      'BUSINESS_EVENT',
      'OWNER_DECISION',
      'LIFECYCLE_STEP',
      'EXCEPTION_SIGNAL',
      'INTEGRITY',
    ]),
    sourceClass: z.enum([
      'cash',
      'catalogue',
      'credit',
      'customer',
      'inventory',
      'operation',
      'purchase',
      'refund',
      'resolution',
      'sale',
      'session',
    ]),
    eventType: z.string().regex(/^[a-z][a-z0-9_.]{1,63}$/),
    summaryCode: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
    serverTime: instant,
    recordedAt: instant,
    eventSessionId: z.string().uuid().nullable(),
    sessionId: z.string().uuid().nullable(),
    operationId: z.string().uuid().nullable(),
    clientCreatedAt: instant.nullable(),
    actorRole: z.enum(['owner', 'worker', 'unknown']),
    actorRef: z.string().uuid().nullable(),
    actorUserId: z.string().uuid().nullable().optional(),
    amountCents: z
      .string()
      .regex(/^-?(0|[1-9][0-9]{0,37})$/)
      .nullable()
      .optional(),
    effectStatus: z.enum([
      'RECORDED_EVENT',
      'BUSINESS_EFFECT_RECORDED',
      'FINANCIAL_EFFECT_FINALISED',
      'INVENTORY_EFFECT_RECORDED',
      'OBSERVATION_RECORDED',
      'FINANCIAL_EFFECT_RECORDED',
      'CATALOGUE_EFFECT_RECORDED',
      'CUSTOMER_RECORD_CREATED',
      'CUSTOMER_CREDIT_POLICY_RECORDED',
      'OWNER_DECISION_RECORDED',
      'LIFECYCLE_STEP_RECORDED',
      'COMMAND_ACCEPTED_EFFECT_NOT_IMPLIED',
      'COMMAND_REJECTED_EFFECT_NOT_IMPLIED',
      'EFFECT_UNRESOLVED',
    ]),
    source: z.object({ table: z.string().min(1).max(80), id: z.string().min(1).max(100) }).strict(),
    sourceId: z.string().min(1).max(100),
    canonicalRef: z
      .object({
        kind: z.enum([
          'shop_session',
          'sale',
          'expense',
          'deposit',
          'cash_count',
          'stock_count',
          'credit_repayment',
          'purchase',
          'receipt',
          'inventory_conversion',
          'stock_write_off',
          'inventory_opening',
          'product_price',
          'customer',
          'resolution_record',
          'refund_authorization',
          'local_recovery_claim',
          'operation',
        ]),
        id: z.string().min(1).max(100),
      })
      .strict(),
    detailRoute: z.union([
      z.enum([
        '/owner',
        '/owner/sales',
        '/owner/cash',
        '/owner/stock',
        '/owner/credit',
        // Customer credit-access decisions (owner_customer_credit_control) link to Customers.
        '/owner/customers',
        '/owner/catalogue',
        '/owner/attention',
      ]),
      z
        .string()
        .regex(
          /^\/owner\/reports\/sale\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
        ),
    ]),
  })
  .strict();

export const ownerActivityFeedV2Schema = z
  .object({
    definitionVersion: z.literal(2),
    asOf: instant,
    status: z.literal('AVAILABLE'),
    quality: z.enum(['COMPLETE', 'PARTIAL']),
    eventClassFilter: z.enum([
      'ALL',
      'BUSINESS_EVENT',
      'OWNER_DECISION',
      'LIFECYCLE_STEP',
      'EXCEPTION_SIGNAL',
      'INTEGRITY',
    ]),
    sessionFilter: z.string().uuid().nullable(),
    from: instant.nullable(),
    toExclusive: instant.nullable(),
    items: z.array(activityEventV2Schema).max(100),
    count: z.number().int().nonnegative(),
    hasMore: z.boolean(),
    nextCursor: z
      .object({
        serverTime: instant,
        eventId: z.string().max(100),
        scopeKey: z.string().length(64),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type OwnerActivityFeedV2 = z.infer<typeof ownerActivityFeedV2Schema>;
