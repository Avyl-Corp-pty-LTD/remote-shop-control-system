begin;

-- Keep empty periods as an available empty purchase set instead of null metrics.
create or replace function public.owner_report_procurement_v1(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare p record; purchase_rows jsonb; totals jsonb; report_quality text:='GOOD'; missing_costs bigint;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select * into p from private.owner_report_period_v1(p_shop_id,p_period,p_anchor_date);
  if p.period_status='NO_SESSIONS_IN_PERIOD' then
    return jsonb_build_object('definitionVersion',1,'report','procurement','period',jsonb_build_object(
      'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
      'sessionCount',0,'sessions',p.sessions),'asOf',p.as_of,'status','NO_SESSIONS_IN_PERIOD',
      'quality','UNKNOWN','metrics',null);
  end if;
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  purchase_scope as (
    select x.* from public.purchases x join chosen s on s.id=x.shop_session_id where x.shop_id=p_shop_id
  ),
  line_facts as (
    select l.id line_id,l.purchase_id,x.origin,l.product_id,l.product_name,l.unit_code,l.quantity,
      c.line_cost_cents,
      coalesce(received.quantity,0) received_quantity,
      greatest(l.quantity-coalesce(received.quantity,0),0) in_transit_quantity
    from public.purchase_lines l join purchase_scope x on x.shop_id=l.shop_id and x.id=l.purchase_id
    left join public.purchase_line_costs c on c.shop_id=l.shop_id and c.purchase_line_id=l.id
    left join lateral (select sum(r.quantity) quantity from public.receipt_lines r
      where r.shop_id=l.shop_id and r.purchase_line_id=l.id) received on true
  ),
  purchase_doc as (
    select x.id purchase_id,x.purchase_date,x.shop_session_id purchase_session_id,x.origin,x.supplier_name,
      coalesce((select jsonb_agg(jsonb_build_object('lineId',l.line_id,'productId',l.product_id,
        'productName',l.product_name,'unitCode',l.unit_code,'purchasedQuantity',l.quantity::text,
        'receivedQuantity',l.received_quantity::text,'inTransitQuantity',l.in_transit_quantity::text,
        'lineCostCents',l.line_cost_cents::text) order by l.line_id)
        from line_facts l where l.purchase_id=x.id),'[]'::jsonb) lines,
      coalesce((select jsonb_agg(jsonb_build_object('expenseId',e.id,'paymentSessionId',e.shop_session_id,
        'amountCents',e.amount_cents::text,'paymentSource',e.payment_source,'recordedAt',e.recorded_at)
        order by e.recorded_at,e.id) from public.expenses e where e.shop_id=x.shop_id and e.purchase_id=x.id
          and e.category_code='purchase_payment'),'[]'::jsonb) payments,
      coalesce((select jsonb_agg(jsonb_build_object('receiptId',r.id,'receiptSessionId',r.shop_session_id,
        'recordedAt',r.recorded_at,'lines',(select coalesce(jsonb_agg(jsonb_build_object(
          'receiptLineId',rl.id,'purchaseLineId',rl.purchase_line_id,'productId',rl.product_id,
          'unitCode',rl.unit_code,'quantity',rl.quantity::text) order by rl.id),'[]'::jsonb)
          from public.receipt_lines rl where rl.shop_id=r.shop_id and rl.receipt_id=r.id)) order by r.recorded_at,r.id)
        from public.receipts r where r.shop_id=x.shop_id and r.purchase_id=x.id),'[]'::jsonb) receipts
    from purchase_scope x
  )
  select (select coalesce(jsonb_agg(jsonb_build_object('purchaseId',d.purchase_id,'purchaseDate',d.purchase_date,
      'purchaseSessionId',d.purchase_session_id,'origin',d.origin,'supplier',d.supplier_name,
      'lines',d.lines,'payments',d.payments,'receipts',d.receipts) order by d.purchase_date,d.purchase_id),'[]'::jsonb) from purchase_doc d),
    jsonb_build_object('purchaseCount',(select count(*) from purchase_scope),
      'lineCount',(select count(*) from line_facts),
      'costedLineSubtotalCents',(select coalesce(sum(line_cost_cents::numeric),0)::text from line_facts),
      'costedLineCount',(select count(*) from line_facts where line_cost_cents is not null),
      'missingCostLineCount',(select count(*) from line_facts where line_cost_cents is null),
      'purchasePaymentCents',(select coalesce(sum(e.amount_cents::numeric),0)::text from public.expenses e
        join purchase_scope x on x.shop_id=e.shop_id and x.id=e.purchase_id where e.shop_id=p_shop_id and e.category_code='purchase_payment'),
      'inTransitLines',(select coalesce(jsonb_agg(jsonb_build_object('purchaseId',lf.purchase_id,'lineId',lf.line_id,
        'productId',lf.product_id,'productName',lf.product_name,'unitCode',lf.unit_code,
        'quantity',lf.in_transit_quantity::text) order by lf.purchase_id,lf.line_id) filter(where lf.in_transit_quantity>0 and lf.origin='owner_procurement'),'[]'::jsonb)
        from line_facts lf))
  into purchase_rows,totals;
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  purchase_scope as (select x.* from public.purchases x join chosen s on s.id=x.shop_session_id where x.shop_id=p_shop_id)
  select count(*) into missing_costs from public.purchase_lines l join purchase_scope x on x.shop_id=l.shop_id and x.id=l.purchase_id
    left join public.purchase_line_costs c on c.shop_id=l.shop_id and c.purchase_line_id=l.id where c.purchase_line_id is null;
  if missing_costs>0 or p.period_status='IN_PROGRESS' then report_quality:='INCOMPLETE'; end if;
  return jsonb_build_object('definitionVersion',1,'report','procurement','period',jsonb_build_object(
    'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
    'sessionCount',p.session_count,'sessions',p.sessions),'asOf',p.as_of,'status','AVAILABLE',
    'quality',report_quality,'metrics',jsonb_build_object('purchases',purchase_rows,'totals',totals,
      'costedLineBasis','RECORDED_PURCHASE_LINE_COST_ONLY','purchasePaymentIsSeparateFromReceipt',true));
end
$function$;
revoke all on function public.owner_report_procurement_v1(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_procurement_v1(uuid,text,date) to authenticated;
commit;
