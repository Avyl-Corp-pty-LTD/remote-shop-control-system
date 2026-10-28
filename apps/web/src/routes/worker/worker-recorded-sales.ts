import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';

type Client = SupabaseClient<Database>;

function paymentMethodLabel(method: string | null): string {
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

export interface WorkerRecordedDigitalSale {
  readonly saleId: string;
  readonly operationId: string;
  readonly recordedAt: string;
  readonly totalCents: string;
  readonly productNames: readonly string[];
  readonly paymentMethod: string;
}

export async function readWorkerRecordedDigitalSales(
  client: Client,
  shopId: string,
  actorId: string,
): Promise<readonly WorkerRecordedDigitalSale[]> {
  const { data: sales, error: salesError } = await client
    .from('sale_read_view')
    .select('sale_id,operation_id,recorded_at,total_cents')
    .eq('shop_id', shopId)
    .eq('actor_user_id', actorId)
    .order('recorded_at', { ascending: false })
    .limit(30);
  if (salesError) throw new Error('Recorded sales are unavailable.');
  const rows = (sales ?? []).filter(
    (
      sale,
    ): sale is typeof sale & {
      sale_id: string;
      operation_id: string;
      recorded_at: string;
      total_cents: string;
    } => Boolean(sale.sale_id && sale.operation_id && sale.recorded_at && sale.total_cents),
  );
  if (!rows.length) return [];
  const ids = rows.map((sale) => sale.sale_id);
  const [{ data: lines, error: linesError }, { data: payments, error: paymentsError }] =
    await Promise.all([
      client
        .from('sale_line_read_view')
        .select('sale_id,product_name,product_kind')
        .eq('shop_id', shopId)
        .in('sale_id', ids),
      client
        .from('sale_payment_view')
        .select('sale_id,method')
        .eq('shop_id', shopId)
        .eq('actor_user_id', actorId)
        .in('sale_id', ids),
    ]);
  if (linesError || paymentsError) throw new Error('Recorded sales are unavailable.');
  const digitalSaleIds = new Set(
    (lines ?? [])
      .filter((line) => line.product_kind === 'digital_service')
      .map((line) => line.sale_id),
  );
  return rows
    .filter((sale) => digitalSaleIds.has(sale.sale_id))
    .map((sale) => {
      const saleLines = (lines ?? []).filter((line) => line.sale_id === sale.sale_id);
      const salePayments = (payments ?? []).filter((payment) => payment.sale_id === sale.sale_id);
      return {
        saleId: sale.sale_id,
        operationId: sale.operation_id,
        recordedAt: sale.recorded_at,
        totalCents: sale.total_cents,
        productNames: saleLines.map((line) => line.product_name ?? 'Product name unavailable'),
        paymentMethod: [
          ...new Set(salePayments.map((payment) => paymentMethodLabel(payment.method))),
        ].join(' + '),
      };
    });
}
