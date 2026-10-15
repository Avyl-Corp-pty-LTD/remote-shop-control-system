begin;

-- A count line has one terminal Owner decision. The RPC also checks this under
-- the product lock; this index preserves the invariant for trusted direct
-- writers and malformed-state probes.
create unique index stock_reconciliation_decision_count_line_uidx
  on public.stock_reconciliation_decision_lines(shop_id,count_id,product_id);

commit;
