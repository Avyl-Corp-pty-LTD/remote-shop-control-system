begin;

-- Each canonical Activity v2 source has a shop-scoped server-time/source-id
-- ordering index. The stock-count index is deliberately unfiltered: invalidating
-- a count changes current reconciliation state, not the fact that it was recorded.
create index if not exists activity_purchase_page_idx
  on public.purchases(shop_id,recorded_at desc,('purchase:'||id::text) desc);
create index if not exists activity_receipt_page_idx
  on public.receipts(shop_id,recorded_at desc,('receipt:'||id::text) desc);
create index if not exists activity_conversion_page_idx
  on public.inventory_conversions(shop_id,recorded_at desc,('conversion:'||id::text) desc);
create index if not exists activity_write_off_page_idx
  on public.stock_write_offs(shop_id,recorded_at desc,('write_off:'||id::text) desc);
create index if not exists activity_opening_page_idx
  on public.inventory_openings(shop_id,recorded_at desc,('opening:'||id::text) desc);
create index if not exists activity_stock_count_history_page_idx
  on public.stock_counts(shop_id,recorded_at desc,('stock_count:'||id::text) desc);
create index if not exists activity_price_page_idx
  on public.product_prices(shop_id,created_at desc,('price:'||id::text) desc);
create index if not exists activity_customer_page_idx
  on public.customers(shop_id,created_at desc,('customer:'||id::text) desc);
create index if not exists activity_credit_limit_page_idx
  on public.customer_credit_limits(shop_id,recorded_at desc,
    ('credit_limit:'||customer_id::text||':'||lpad(version_no::text,10,'0')) desc);
create index if not exists activity_resolution_page_idx
  on rcss_resolution.resolution_records(shop_id,recorded_at desc,('resolution:'||id::text) desc);
create index if not exists activity_refund_completion_page_idx
  on private.sale_refund_completions(shop_id,recorded_at desc,('refund:'||authorization_id::text) desc);

commit;
