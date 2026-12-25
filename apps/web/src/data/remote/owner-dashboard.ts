import {
  ownerCashSummaryV2Schema,
  cashDepositCustodyReaderV1Schema,
  cashDepositEligibleCustodiansV1Schema,
  ownerCreditSummarySchema,
  ownerFreshnessSummarySchema,
  ownerOperationsWorkforceV1Schema,
  ownerHomeSummaryEnvelopeSchema,
  parseOwnerActivityItemsPage,
  parseOwnerAttentionItemsPage,
  refundExecutionTasksSchema,
  ownerSalesSummarySchema,
  ownerSalesReportV1Schema,
  ownerCashReportV1Schema,
  ownerCashReportV5Schema,
  ownerCashReportV2Schema,
  ownerCashReportV3Schema,
  ownerCashReportV4Schema,
  ownerCreditCustomersPageV1Schema,
  ownerExpenseRegisterV1Schema,
  ownerExpenseRegisterV2Schema,
  ownerExpenseRegisterV3Schema,
  ownerLastVerifiedCashV1Schema,
  ownerCashCutoverProvenanceV1Schema,
  ownerSessionHistoryV1Schema,
  ownerProcurementReportV1Schema,
  ownerCreditReportV1Schema,
  ownerStockReportV1Schema,
  ownerRefundSettlementReportV1Schema,
  ownerProfitabilityReportV1Schema,
  ownerFinancialPerformanceV2Schema,
  ownerFinancialPositionV1Schema,
  validateOwnerFinancialPerformancePeriod,
  type OwnerFinancialPerformancePeriodInput,
  type OwnerFinancialPerformanceV2,
  type OwnerFinancialPositionV1,
  ownerAttentionQualityTotalsV1Schema,
  ownerSaleDetailV1Schema,
  ownerSaleDetailV2Schema,
  ownerSaleRefundPreviewV1Schema,
  ownerActivityFeedV2Schema,
  ownerSessionWindowsSchema,
  ownerStockSummarySchema,
  ownerInventoryValuationV1Schema,
  ownerCashVarianceSubjectSchema,
  ownerCashVarianceReviewStateSchema,
  ownerCashVarianceReviewCommandResultSchema,
  type OwnerActivityItemsPage,
  type OwnerAttentionItemsPage,
  type OwnerActivityFeedV2,
  type OwnerOperationsWorkforceV1,
} from '@avyl/sync-contracts';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

type Client = SupabaseClient<Database>;

function salePaymentMethodLabel(method: string | null): string {
  switch (method) {
    case 'cash':
      return 'Cash';
    case 'card':
      return 'Card';
    case 'credit':
      return 'Credit';
    default:
      return 'Payment unavailable';
  }
}
export const ownerClosingContextSchema = z
  .object({
    asOf: z.string().datetime({ offset: true }),
    sessionId: z.string().uuid(),
    state: z.enum(['open', 'active', 'closing', 'closed']),
    closingAttemptSeq: z.number().int().positive().nullable(),
    closingStartedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();
/** Fallback logging carries codes and the attention id only (design §12.1). */
function logUnrecognisedItems<T extends OwnerAttentionItemsPage | OwnerActivityItemsPage>(
  module: 'attention' | 'activity',
  page: T,
): T {
  for (const item of page.items as readonly (
    | OwnerAttentionItemsPage['items'][number]
    | OwnerActivityItemsPage['items'][number]
  )[]) {
    if (item.kind === 'envelope' || item.kind === 'event') continue;
    console.warn('contract_item_unrecognised', {
      code: 'contract_item_unrecognised',
      module,
      ...('attentionId' in item && item.attentionId ? { attentionId: item.attentionId } : {}),
    });
  }
  return page;
}
const attentionItemsPage = {
  parse: (value: unknown) => logUnrecognisedItems('attention', parseOwnerAttentionItemsPage(value)),
};
const activityItemsPage = {
  parse: (value: unknown) => logUnrecognisedItems('activity', parseOwnerActivityItemsPage(value)),
};

async function parseRpc<T>(
  result: PromiseLike<{ data: unknown; error: { message: string } | null }>,
  schema: { parse(value: unknown): T },
): Promise<T> {
  const { data, error } = await result;
  // The PostgREST error stays attached as `cause` so callers can log a support diagnostic
  // (for example PGRST202 or 25006); the user-facing message is unchanged.
  if (error) throw new Error('Owner information is unavailable.', { cause: error });
  return schema.parse(data);
}

export type OwnerFinancialPerformanceReadErrorCode =
  | 'NOT_AUTHORIZED'
  | 'AUTHENTICATION_EXPIRED'
  | 'INVALID_PERIOD'
  | 'UNAVAILABLE'
  | 'TRANSIENT_READ_FAILURE';

export class OwnerFinancialPerformanceReadError extends Error {
  readonly code: OwnerFinancialPerformanceReadErrorCode;
  /**
   * A short technical token for application logs only (a PostgreSQL/PostgREST code, a transport
   * marker, or response-schema issue paths). It never carries shop data and is never shown.
   */
  readonly diagnostic: string | null;

  constructor(code: OwnerFinancialPerformanceReadErrorCode, diagnostic: string | null = null) {
    super(code);
    this.name = 'OwnerFinancialPerformanceReadError';
    this.code = code;
    this.diagnostic = diagnostic;
  }
}

/** Diagnostic prefix for a response that failed the accepted Sprint 4B contract schema. */
export const FINANCIAL_PERFORMANCE_SCHEMA_DIAGNOSTIC = 'response_schema';

function schemaIssuePaths(error: unknown): string {
  const issues =
    error && typeof error === 'object' && 'issues' in error && Array.isArray(error.issues)
      ? (error.issues as { path?: unknown }[])
      : [];
  const paths = issues
    .slice(0, 5)
    .map((issue) => (Array.isArray(issue.path) ? issue.path.join('.') : ''))
    .map((path) => path || '(root)');
  return `${FINANCIAL_PERFORMANCE_SCHEMA_DIAGNOSTIC}:${paths.join(',') || 'unknown'}`;
}

function johannesburgToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

async function readOwnerFinancialPerformance(
  client: Client,
  shopId: string,
  period: OwnerFinancialPerformancePeriodInput,
): Promise<OwnerFinancialPerformanceV2> {
  let validated: OwnerFinancialPerformancePeriodInput;
  try {
    validated = validateOwnerFinancialPerformancePeriod(period, johannesburgToday());
  } catch {
    throw new OwnerFinancialPerformanceReadError('INVALID_PERIOD', 'client_period_validation');
  }
  let result: Awaited<ReturnType<typeof client.rpc<'owner_financial_performance_v2'>>>;
  try {
    result = await client.rpc('owner_financial_performance_v2', {
      p_shop_id: shopId,
      p_from_date: validated.fromDate,
      p_to_date_exclusive: validated.toDateExclusive,
    });
  } catch {
    throw new OwnerFinancialPerformanceReadError('TRANSIENT_READ_FAILURE', 'transport_rejected');
  }
  const { data, error } = result;
  if (error) {
    const code = error.code ?? '';
    const diagnostic = `rpc:${code || 'none'}:${result.status ?? 'unknown'}`;
    if (code === '42501')
      throw new OwnerFinancialPerformanceReadError('NOT_AUTHORIZED', diagnostic);
    // An expired or rejected access token is a sign-in problem, not missing data.
    if (code === 'PGRST301' || code === 'PGRST303' || result.status === 401)
      throw new OwnerFinancialPerformanceReadError('AUTHENTICATION_EXPIRED', diagnostic);
    if (code === '22023')
      throw new OwnerFinancialPerformanceReadError('INVALID_PERIOD', diagnostic);
    // postgrest-js resolves (never rejects) a failed fetch as status 0 with an empty code.
    if (
      code === '57014' ||
      code.startsWith('08') ||
      code === 'PGRST000' ||
      result.status === 0 ||
      result.status === 502 ||
      result.status === 503 ||
      result.status === 504
    )
      throw new OwnerFinancialPerformanceReadError('TRANSIENT_READ_FAILURE', diagnostic);
    throw new OwnerFinancialPerformanceReadError('UNAVAILABLE', diagnostic);
  }
  try {
    return ownerFinancialPerformanceV2Schema.parse(data);
  } catch (parseError) {
    throw new OwnerFinancialPerformanceReadError('UNAVAILABLE', schemaIssuePaths(parseError));
  }
}

export type OwnerFinancialPositionReadErrorCode =
  | 'INVALID_AS_OF_DATE'
  | 'NOT_AUTHORIZED'
  | 'AUTHENTICATION_EXPIRED'
  | 'TRANSIENT_READ_FAILURE'
  | 'UNAVAILABLE';

export class OwnerFinancialPositionReadError extends Error {
  readonly code: OwnerFinancialPositionReadErrorCode;
  /** Log-only technical token (RPC code/status, transport marker or schema issue paths). */
  readonly diagnostic: string | null;

  constructor(code: OwnerFinancialPositionReadErrorCode, diagnostic: string | null = null) {
    super(code);
    this.name = 'OwnerFinancialPositionReadError';
    this.code = code;
    this.diagnostic = diagnostic;
  }
}

async function readOwnerFinancialPosition(
  client: Client,
  shopId: string,
  asOfBusinessDate: string,
): Promise<OwnerFinancialPositionV1> {
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/u.test(asOfBusinessDate)
    ? new Date(`${asOfBusinessDate}T00:00:00.000Z`)
    : null;
  if (
    !parsedDate ||
    Number.isNaN(parsedDate.valueOf()) ||
    parsedDate.toISOString().slice(0, 10) !== asOfBusinessDate ||
    asOfBusinessDate > johannesburgToday()
  )
    throw new OwnerFinancialPositionReadError('INVALID_AS_OF_DATE', 'client_date_validation');
  let result: Awaited<ReturnType<typeof client.rpc<'owner_financial_position_v1'>>>;
  try {
    result = await client.rpc('owner_financial_position_v1', {
      p_shop_id: shopId,
      p_as_of_business_date: asOfBusinessDate,
    });
  } catch {
    throw new OwnerFinancialPositionReadError('TRANSIENT_READ_FAILURE', 'transport_rejected');
  }
  if (result.error) {
    const code = result.error.code ?? '';
    const diagnostic = `rpc:${code || 'none'}:${result.status ?? 'unknown'}`;
    if (code === '42501') throw new OwnerFinancialPositionReadError('NOT_AUTHORIZED', diagnostic);
    // An expired or rejected access token is a sign-in problem, not missing data.
    if (code === 'PGRST301' || code === 'PGRST303' || result.status === 401)
      throw new OwnerFinancialPositionReadError('AUTHENTICATION_EXPIRED', diagnostic);
    if (code === '22023')
      throw new OwnerFinancialPositionReadError('INVALID_AS_OF_DATE', diagnostic);
    // postgrest-js resolves (never rejects) a failed fetch as status 0 with an empty code.
    if (
      code === '57014' ||
      code.startsWith('08') ||
      code === 'PGRST000' ||
      result.status === 0 ||
      result.status === 502 ||
      result.status === 503 ||
      result.status === 504
    )
      throw new OwnerFinancialPositionReadError('TRANSIENT_READ_FAILURE', diagnostic);
    throw new OwnerFinancialPositionReadError('UNAVAILABLE', diagnostic);
  }
  let report: OwnerFinancialPositionV1;
  try {
    report = ownerFinancialPositionV1Schema.parse(result.data);
  } catch (parseError) {
    throw new OwnerFinancialPositionReadError('UNAVAILABLE', schemaIssuePaths(parseError));
  }
  // A response for another shop or business date must never be shown for this request.
  if (report.shopId !== shopId || report.asOfBusinessDate !== asOfBusinessDate)
    throw new OwnerFinancialPositionReadError('UNAVAILABLE', 'response_request_mismatch');
  return report;
}

export const ownerDashboardReads = {
  home: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('owner_home_summary', { p_shop_id: shopId }),
      ownerHomeSummaryEnvelopeSchema,
    ),
  session: (client: Client, shopId: string) =>
    parseRpc(client.rpc('owner_session_windows', { p_shop_id: shopId }), ownerSessionWindowsSchema),
  sales: (
    client: Client,
    shopId: string,
    window: 'TODAY' | '7_TRADING_SESSIONS' | '30_TRADING_SESSIONS',
  ) =>
    parseRpc(
      client.rpc('owner_sales_summary', { p_shop_id: shopId, p_window: window }),
      ownerSalesSummarySchema,
    ),
  salesWithDetails: async (
    client: Client,
    shopId: string,
    window: 'TODAY' | '7_TRADING_SESSIONS' | '30_TRADING_SESSIONS',
  ) => {
    const summary = await parseRpc(
      client.rpc('owner_sales_summary', { p_shop_id: shopId, p_window: window }),
      ownerSalesSummarySchema,
    );
    const saleIds = summary.recentSales.map((sale) => sale.saleId);
    const topProductIds = [
      ...new Set([
        ...summary.topProductsByQuantity.map((product) => product.productId),
        ...summary.topProductsByRevenue.map((product) => product.productId),
      ]),
    ];
    const [lineResult, paymentResult, productResult] = await Promise.all([
      saleIds.length
        ? client
            .from('sale_line_read_view')
            .select('sale_id,product_name,product_kind')
            .eq('shop_id', shopId)
            .in('sale_id', saleIds)
        : Promise.resolve({ data: [], error: null }),
      saleIds.length
        ? client
            .from('sale_payment_view')
            .select('sale_id,method')
            .eq('shop_id', shopId)
            .in('sale_id', saleIds)
        : Promise.resolve({ data: [], error: null }),
      topProductIds.length
        ? client.from('products').select('id,kind').eq('shop_id', shopId).in('id', topProductIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (lineResult.error || paymentResult.error || productResult.error)
      throw new Error('Owner information is unavailable.');
    const recentSaleDetails = summary.recentSales.map((sale) => ({
      saleId: sale.saleId,
      lines: (lineResult.data ?? [])
        .filter((line) => line.sale_id === sale.saleId)
        .map((line) => ({
          name: line.product_name ?? 'Product name unavailable',
          kind: line.product_kind,
        })),
      paymentMethods: [
        ...new Set(
          (paymentResult.data ?? [])
            .filter((payment) => payment.sale_id === sale.saleId)
            .map((payment) => salePaymentMethodLabel(payment.method)),
        ),
      ],
    }));
    const topProductKinds = Object.fromEntries(
      (productResult.data ?? []).map((product) => [product.id, product.kind]),
    );
    return { ...summary, recentSaleDetails, topProductKinds };
  },
  salesReportV1: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_sales_v1', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerSalesReportV1Schema,
    ),
  refundSettlementReportV1: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_refund_settlement_v1', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerRefundSettlementReportV1Schema,
    ),
  profitabilityReportV1: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_profitability_v1', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerProfitabilityReportV1Schema,
    ),
  financialPerformance: readOwnerFinancialPerformance,
  financialPositionV1: readOwnerFinancialPosition,
  cashReportV1: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_cash_v1', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerCashReportV1Schema,
    ),
  cashReportV5: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_cash_v5', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerCashReportV5Schema,
    ),
  cashReportV2: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_cash_v2', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerCashReportV2Schema,
    ),
  cashReportV3: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_cash_v3', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerCashReportV3Schema,
    ),
  cashReportV4: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_cash_v4', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerCashReportV4Schema,
    ),
  expenseRegisterV1: (
    client: Client,
    shopId: string,
    filters: {
      fromDate: string | null;
      toDateExclusive: string | null;
      category: string | null;
      paymentSource: 'till_cash' | 'non_till' | null;
      limit: number;
      cursor: { recordedAt: string; expenseId: string } | null;
    },
  ) =>
    parseRpc(
      client.rpc('owner_expense_register_v1', {
        p_shop_id: shopId,
        ...(filters.fromDate === null ? {} : { p_from_date: filters.fromDate }),
        ...(filters.toDateExclusive === null
          ? {}
          : { p_to_date_exclusive: filters.toDateExclusive }),
        ...(filters.category === null ? {} : { p_category: filters.category }),
        ...(filters.paymentSource === null ? {} : { p_payment_source: filters.paymentSource }),
        p_limit: filters.limit,
        ...(filters.cursor === null ? {} : { p_cursor: filters.cursor }),
      }),
      ownerExpenseRegisterV1Schema,
    ),
  expenseRegisterV2: (
    client: Client,
    shopId: string,
    filters: {
      fromDate: string | null;
      toDateExclusive: string | null;
      category: string | null;
      paymentSource: 'till_cash' | 'non_till' | null;
      limit: number;
      cursor: { recordedAt: string; expenseId: string } | null;
    },
  ) =>
    parseRpc(
      client.rpc('owner_expense_register_v2', {
        p_shop_id: shopId,
        ...(filters.fromDate === null ? {} : { p_from_date: filters.fromDate }),
        ...(filters.toDateExclusive === null
          ? {}
          : { p_to_date_exclusive: filters.toDateExclusive }),
        ...(filters.category === null ? {} : { p_category: filters.category }),
        ...(filters.paymentSource === null ? {} : { p_payment_source: filters.paymentSource }),
        p_limit: filters.limit,
        ...(filters.cursor === null ? {} : { p_cursor: filters.cursor }),
      }),
      ownerExpenseRegisterV2Schema,
    ),
  expenseRegisterV3: (
    client: Client,
    shopId: string,
    filters: {
      fromDate: string | null;
      toDateExclusive: string | null;
      category: string | null;
      paymentSource: 'till_cash' | 'non_till' | null;
      limit: number;
      cursor: { recordedAt: string; expenseId: string } | null;
    },
  ) =>
    parseRpc(
      client.rpc('owner_expense_register_v3', {
        p_shop_id: shopId,
        ...(filters.fromDate === null ? {} : { p_from_date: filters.fromDate }),
        ...(filters.toDateExclusive === null
          ? {}
          : { p_to_date_exclusive: filters.toDateExclusive }),
        ...(filters.category === null ? {} : { p_category: filters.category }),
        ...(filters.paymentSource === null ? {} : { p_payment_source: filters.paymentSource }),
        p_limit: filters.limit,
        ...(filters.cursor === null ? {} : { p_cursor: filters.cursor }),
      }),
      ownerExpenseRegisterV3Schema,
    ),
  sessionHistoryV1: (
    client: Client,
    shopId: string,
    limit: number,
    cursor: { businessDate: string; openedAt: string; sessionId: string } | null,
  ) =>
    parseRpc(
      client.rpc('owner_session_history_v1', {
        p_shop_id: shopId,
        p_limit: limit,
        ...(cursor === null ? {} : { p_cursor: cursor }),
      }),
      ownerSessionHistoryV1Schema,
    ),
  cashCutoverProvenanceV1: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('owner_cash_cutover_provenance_v1', { p_shop_id: shopId }),
      ownerCashCutoverProvenanceV1Schema,
    ),
  lastVerifiedCashV1: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('owner_last_verified_cash_v1', { p_shop_id: shopId }),
      ownerLastVerifiedCashV1Schema,
    ),
  creditCustomersPageV1: (
    client: Client,
    shopId: string,
    limit: number,
    afterCustomerRef: string | null,
  ) =>
    parseRpc(
      client.rpc('owner_credit_customers_page_v1', {
        p_shop_id: shopId,
        p_limit: limit,
        ...(afterCustomerRef === null ? {} : { p_after_customer_ref: afterCustomerRef }),
      }),
      ownerCreditCustomersPageV1Schema,
    ),
  procurementReportV1: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_procurement_v1', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerProcurementReportV1Schema,
    ),
  creditReportV1: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_credit_v1', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerCreditReportV1Schema,
    ),
  stockReportV1: (
    client: Client,
    shopId: string,
    period: 'DAY' | 'WEEK' | 'MONTH',
    anchorDate: string,
  ) =>
    parseRpc(
      client.rpc('owner_report_stock_v1', {
        p_shop_id: shopId,
        p_period: period,
        p_anchor_date: anchorDate,
      }),
      ownerStockReportV1Schema,
    ),
  saleDetailV1: (client: Client, shopId: string, saleId: string) =>
    parseRpc(
      client.rpc('owner_sale_detail_v1', { p_shop_id: shopId, p_sale_id: saleId }),
      ownerSaleDetailV1Schema,
    ),
  saleDetailV2: (client: Client, shopId: string, saleId: string) =>
    parseRpc(
      client.rpc('owner_sale_detail_v2', { p_shop_id: shopId, p_sale_id: saleId }),
      ownerSaleDetailV2Schema,
    ),
  saleRefundPreviewV1: (client: Client, shopId: string, saleId: string, plan: unknown = null) =>
    parseRpc(
      client.rpc('owner_sale_refund_preview_v1', {
        p_shop_id: shopId,
        p_sale_id: saleId,
        p_plan: plan as never,
      }),
      ownerSaleRefundPreviewV1Schema,
    ),
  workerSaleRefundPreviewV1: (
    client: Client,
    shopId: string,
    saleId: string,
    plan: unknown = null,
  ) =>
    parseRpc(
      client.rpc('worker_sale_refund_preview_v1', {
        p_shop_id: shopId,
        p_sale_id: saleId,
        p_plan: plan as never,
      }),
      ownerSaleRefundPreviewV1Schema,
    ),
  freshness: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('owner_freshness_summary', { p_shop_id: shopId }),
      ownerFreshnessSummarySchema,
    ),
  operationsWorkforceV1: (client: Client, shopId: string): Promise<OwnerOperationsWorkforceV1> =>
    parseRpc(
      client.rpc('owner_operations_workforce_v1', { p_shop_id: shopId }),
      ownerOperationsWorkforceV1Schema,
    ),
  attention: (
    client: Client,
    shopId: string,
    limit = 50,
    cursor: OwnerAttentionItemsPage['nextCursor'] = null,
  ) =>
    parseRpc(
      client.rpc('owner_attention_page', { p_shop_id: shopId, p_limit: limit, p_cursor: cursor }),
      attentionItemsPage,
    ),
  attentionQualityTotalsV1: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('owner_attention_quality_totals', { p_shop_id: shopId }),
      ownerAttentionQualityTotalsV1Schema,
    ),
  activity: (
    client: Client,
    shopId: string,
    limit = 50,
    cursor: OwnerActivityItemsPage['nextCursor'] = null,
  ) =>
    parseRpc(
      client.rpc('owner_activity_page', { p_shop_id: shopId, p_limit: limit, p_cursor: cursor }),
      activityItemsPage,
    ),
  activityFeedV2: (
    client: Client,
    shopId: string,
    limit = 50,
    cursor: OwnerActivityFeedV2['nextCursor'] = null,
    eventClass: string | null = null,
    sessionId: string | null = null,
    from: string | null = null,
    to: string | null = null,
  ) =>
    parseRpc(
      client.rpc('owner_activity_feed_v2', {
        p_shop_id: shopId,
        p_limit: limit,
        p_cursor: cursor,
        // Generated types model defaulted args as optional, not nullable; null is still sent on the wire (exactOptionalPropertyTypes forbids undefined).
        p_event_class: eventClass as string,
        p_session_id: sessionId as string,
        p_from: from as string,
        p_to: to as string,
      }),
      ownerActivityFeedV2Schema,
    ),
  refundTasks: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('refund_execution_tasks', { p_shop_id: shopId }),
      refundExecutionTasksSchema,
    ),
  cash: (client: Client, shopId: string) =>
    parseRpc(client.rpc('owner_cash_summary_v2', { p_shop_id: shopId }), ownerCashSummaryV2Schema),
  cashDepositCustody: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('cash_deposit_custody_v1', { p_shop_id: shopId }),
      cashDepositCustodyReaderV1Schema,
    ),
  cashDepositEligibleCustodians: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('cash_deposit_eligible_custodians_v1', { p_shop_id: shopId }),
      cashDepositEligibleCustodiansV1Schema,
    ),
  stock: (client: Client, shopId: string) =>
    parseRpc(client.rpc('owner_stock_summary', { p_shop_id: shopId }), ownerStockSummarySchema),
  inventoryValuationV1: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('owner_inventory_valuation_v1', { p_shop_id: shopId }),
      ownerInventoryValuationV1Schema,
    ),
  credit: (client: Client, shopId: string) =>
    parseRpc(client.rpc('owner_credit_summary', { p_shop_id: shopId }), ownerCreditSummarySchema),
  closingContext: (client: Client, shopId: string, sessionId: string) =>
    parseRpc(
      client.rpc('owner_closing_context', { p_shop_id: shopId, p_session_id: sessionId }),
      ownerClosingContextSchema,
    ),
  cashVarianceSubject: (client: Client, shopId: string, countId: string) =>
    parseRpc(
      client.rpc('owner_cash_variance_subject', { p_shop_id: shopId, p_cash_count_id: countId }),
      ownerCashVarianceSubjectSchema,
    ),
  cashVarianceReviewState: (client: Client, shopId: string, countId: string) =>
    parseRpc(
      client.rpc('get_cash_variance_review_state', { p_shop_id: shopId, p_cash_count_id: countId }),
      ownerCashVarianceReviewStateSchema,
    ),
};

export function ownerQueryKey<T extends string>(
  shopId: string,
  generation: number,
  module: T,
  params?: unknown,
) {
  return ['owner', shopId, generation, module, params ?? null] as const;
}

const acceptedAsOf = new Map<string, string>();
export function acceptOwnerSnapshot<T extends { asOf: string }>(
  key: readonly unknown[],
  value: T,
  previous: T | undefined,
): T {
  const serialized = JSON.stringify(key);
  const latest = acceptedAsOf.get(serialized) ?? previous?.asOf;
  if (latest && Date.parse(value.asOf) < Date.parse(latest)) {
    if (previous) return previous;
    throw new Error('Owner information is unavailable.');
  }
  acceptedAsOf.set(serialized, value.asOf);
  return value;
}

const receiptTimes = new Map<string, number>();
const acceptedReviewRevision = new Map<string, number>();
const reviewCommandIds = new Map<string, string>();
export function recordOwnerReceipt(
  key: readonly unknown[],
  asOf: string,
  now = performance.now(),
): void {
  const serialized = JSON.stringify(key);
  if (acceptedAsOf.get(serialized) === asOf) receiptTimes.set(serialized, now);
}
export function ownerResponseAge(
  key: readonly unknown[],
  now = performance.now(),
): 'CURRENT' | 'RECENT' | 'STALE' | 'UNKNOWN' {
  const received = receiptTimes.get(JSON.stringify(key));
  if (received === undefined) return 'UNKNOWN';
  const age = Math.max(0, now - received);
  return age <= 60_000 ? 'CURRENT' : age <= 300_000 ? 'RECENT' : 'STALE';
}

export function acceptOwnerReviewState<T extends { revision: number }>(
  key: readonly unknown[],
  value: T,
  previous: T | undefined,
): T {
  const serialized = JSON.stringify(key);
  const latest = acceptedReviewRevision.get(serialized) ?? previous?.revision;
  if (latest !== undefined && value.revision < latest) {
    if (previous) return previous;
    throw new Error('Cash review information is unavailable.');
  }
  acceptedReviewRevision.set(serialized, value.revision);
  return value;
}

export function ownerModulePrefix(shopId: string, generation: number, module: string) {
  return ['owner', shopId, generation, module] as const;
}

export async function invalidateOwnerModules(
  queryClient: { invalidateQueries(options: { queryKey: readonly unknown[] }): Promise<unknown> },
  shopId: string,
  generation: number,
  modules: readonly string[],
) {
  await Promise.all(
    [...new Set(modules)].map((module) =>
      queryClient.invalidateQueries({ queryKey: ownerModulePrefix(shopId, generation, module) }),
    ),
  );
}

function reviewIntentKey(
  shopId: string,
  generation: number,
  countId: string,
  disposition: 'REVIEWED' | 'REOPENED',
  expectedRevision: number,
) {
  return JSON.stringify([shopId, generation, countId, disposition, expectedRevision]);
}

export function isDefinitiveReviewRpcError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; status?: unknown };
  if (typeof candidate.status === 'number') {
    if (candidate.status >= 400 && candidate.status < 500) return true;
    if (candidate.status >= 500 && candidate.status < 600) return false;
  }
  return typeof candidate.code === 'string' && /^[0-9A-Z]{5}$/u.test(candidate.code);
}

export async function reviewCashVariance(
  client: Client,
  input: {
    shopId: string;
    generation: number;
    sessionId: string;
    closingAttemptSeq: number;
    countId: string;
    disposition: 'REVIEWED' | 'REOPENED';
    expectedRevision: number;
  },
) {
  const key = reviewIntentKey(
    input.shopId,
    input.generation,
    input.countId,
    input.disposition,
    input.expectedRevision,
  );
  const commandId = reviewCommandIds.get(key) ?? crypto.randomUUID();
  reviewCommandIds.set(key, commandId);
  const { data, error } = await client.rpc('review_cash_variance', {
    p_shop_id: input.shopId,
    p_session_id: input.sessionId,
    p_closing_attempt_seq: input.closingAttemptSeq,
    p_cash_count_id: input.countId,
    p_disposition: input.disposition,
    p_note: '',
    p_expected_revision: input.expectedRevision,
    p_review_command_id: commandId,
  });
  if (error) {
    if (isDefinitiveReviewRpcError(error)) reviewCommandIds.delete(key);
    throw error;
  }
  const parsed = ownerCashVarianceReviewCommandResultSchema.parse(data);
  reviewCommandIds.delete(key);
  // The command ledger's `current` is an immutable replay snapshot. Never
  // return it as query data or render it as canonical current state.
  return { outcome: parsed.outcome, code: parsed.code, revision: parsed.revision };
}

export function clearOwnerReviewIntentState() {
  reviewCommandIds.clear();
  acceptedReviewRevision.clear();
}
