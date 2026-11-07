import {
  ownerShopAnalyticsPeriodInputSchema,
  ownerShopAnalyticsV1Schema,
  type OwnerShopAnalyticsPeriodInput,
  type OwnerShopAnalyticsV1,
} from '@avyl/sync-contracts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

type Client = SupabaseClient<Database>;

export type OwnerShopAnalyticsErrorCode =
  | 'NOT_AUTHORIZED'
  | 'AUTHENTICATION_EXPIRED'
  | 'INVALID_PERIOD'
  | 'TRANSIENT_READ_FAILURE'
  | 'UNAVAILABLE';

export class OwnerShopAnalyticsReadError extends Error {
  constructor(
    readonly code: OwnerShopAnalyticsErrorCode,
    readonly diagnostic: string | null = null,
  ) {
    super(code);
    this.name = 'OwnerShopAnalyticsReadError';
  }
}

function todayInJohannesburg(): string {
  const fields = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = Object.fromEntries(fields.map(({ type, value }) => [type, value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function validatePeriod(input: OwnerShopAnalyticsPeriodInput): OwnerShopAnalyticsPeriodInput {
  const parsed = ownerShopAnalyticsPeriodInputSchema.safeParse(input);
  if (!parsed.success)
    throw new OwnerShopAnalyticsReadError('INVALID_PERIOD', 'client_period_validation');
  const today = todayInJohannesburg();
  const from = Date.parse(`${parsed.data.fromDate}T00:00:00Z`);
  const to = Date.parse(`${parsed.data.toDateExclusive}T00:00:00Z`);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  if (
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    !Number.isFinite(todayMs) ||
    new Date(from).toISOString().slice(0, 10) !== parsed.data.fromDate ||
    new Date(to).toISOString().slice(0, 10) !== parsed.data.toDateExclusive ||
    parsed.data.toDateExclusive <= parsed.data.fromDate ||
    (to - from) / 86_400_000 > 366 ||
    parsed.data.fromDate > today ||
    parsed.data.toDateExclusive > new Date(todayMs + 86_400_000).toISOString().slice(0, 10)
  )
    throw new OwnerShopAnalyticsReadError('INVALID_PERIOD', 'client_period_validation');
  return parsed.data;
}

export async function readOwnerShopAnalytics(
  client: Client,
  shopId: string,
  period: OwnerShopAnalyticsPeriodInput,
): Promise<OwnerShopAnalyticsV1> {
  const validated = validatePeriod(period);
  let response: Awaited<ReturnType<typeof client.rpc<'owner_shop_analytics_v1'>>>;
  try {
    response = await client.rpc('owner_shop_analytics_v1', {
      p_shop_id: shopId,
      p_from_date: validated.fromDate,
      p_to_date_exclusive: validated.toDateExclusive,
      p_granularity: validated.granularity,
    });
  } catch {
    throw new OwnerShopAnalyticsReadError('TRANSIENT_READ_FAILURE', 'transport_rejected');
  }
  if (response.error) {
    const code = response.error.code ?? '';
    const diagnostic = `rpc:${code || 'none'}:${response.status ?? 'unknown'}`;
    if (code === '42501') throw new OwnerShopAnalyticsReadError('NOT_AUTHORIZED', diagnostic);
    if (code === 'PGRST301' || code === 'PGRST303' || response.status === 401)
      throw new OwnerShopAnalyticsReadError('AUTHENTICATION_EXPIRED', diagnostic);
    if (code === '22023') throw new OwnerShopAnalyticsReadError('INVALID_PERIOD', diagnostic);
    if (
      code === '57014' ||
      code.startsWith('08') ||
      code === 'PGRST000' ||
      response.status === 0 ||
      response.status === 502 ||
      response.status === 503 ||
      response.status === 504
    )
      throw new OwnerShopAnalyticsReadError('TRANSIENT_READ_FAILURE', diagnostic);
    throw new OwnerShopAnalyticsReadError('UNAVAILABLE', diagnostic);
  }
  try {
    const report = ownerShopAnalyticsV1Schema.parse(response.data);
    if (
      report.shop.id !== shopId ||
      report.period.from !== validated.fromDate ||
      report.period.toExclusive !== validated.toDateExclusive ||
      report.period.granularity !== validated.granularity
    )
      throw new Error('request_mismatch');
    return report;
  } catch {
    throw new OwnerShopAnalyticsReadError('UNAVAILABLE', 'response_schema_or_request_mismatch');
  }
}
