begin;
create or replace function private.owner_activity_event_class_v1(
  p_event_type text,p_source_class text,p_effect_status text,p_actor_role text
) returns text language sql immutable security definer set search_path=''
as $function$
  select case
    when p_actor_role is null or p_actor_role='unknown' then 'INTEGRITY'
    when p_effect_status in ('COMMAND_REJECTED_EFFECT_NOT_IMPLIED','EFFECT_UNRESOLVED') then 'EXCEPTION_SIGNAL'
    when p_effect_status='OWNER_DECISION_RECORDED'
      or p_event_type in ('catalogue.price_changed','customer.credit_limit_changed','catalogue.threshold_changed') then 'OWNER_DECISION'
    when p_effect_status='COMMAND_ACCEPTED_EFFECT_NOT_IMPLIED'
      or p_event_type like 'sale.refund.transition.%'
      or p_event_type like 'sale.refund.attempt_%'
      or p_event_type like 'refund.authorization.%' or p_event_type like 'refund.attempt.%'
      or p_event_type like 'refund.report.%' then 'LIFECYCLE_STEP'
    else 'BUSINESS_EVENT'
  end
$function$;
revoke all on function private.owner_activity_event_class_v1(text,text,text,text) from public,anon,authenticated,service_role;

create index if not exists activity_refund_transition_page_idx
  on private.sale_refund_authorization_transitions(shop_id,recorded_at desc,
    ('refund_transition:'||authorization_id::text||':'||lpad(seq::text,10,'0')) desc);
create index if not exists activity_refund_attempt_page_idx
  on private.sale_refund_attempts(shop_id,started_at desc,('refund_attempt:'||id::text) desc);
create index if not exists activity_refund_report_page_idx
  on private.sale_refund_attempt_reports(shop_id,recorded_at desc,
    ('refund_report:'||attempt_id::text||':'||lpad(seq::text,10,'0')) desc);
create index if not exists activity_refund_payout_page_idx
  on private.sale_refund_payouts(shop_id,recorded_at desc,('refund_payout:'||id::text) desc);
create index if not exists activity_recovery_claim_page_idx
  on rcss_resolution.local_recovery_claims(shop_id,recorded_at desc,('local_claim:'||id::text) desc);

create or replace function public.owner_activity_feed_v2(
  p_shop_id uuid,p_limit integer default 50,p_cursor jsonb default null,
  p_event_class text default null,p_session_id uuid default null,
  p_from timestamptz default null,p_to timestamptz default null
) returns jsonb
language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare lim integer; cursor_at timestamptz; cursor_event text; scope_key text;
  items jsonb; total_rows bigint; has_more boolean; next_cursor jsonb; response_as_of timestamptz:=statement_timestamp();
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_limit is null or p_limit<1 then raise exception 'invalid_limit' using errcode='22023'; end if;
  if p_event_class is not null and p_event_class not in
    ('BUSINESS_EVENT','OWNER_DECISION','LIFECYCLE_STEP','EXCEPTION_SIGNAL','INTEGRITY') then
    raise exception 'invalid_event_class' using errcode='22023';
  end if;
  if p_from is not null and p_to is not null and p_from>=p_to then
    raise exception 'invalid_time_range' using errcode='22023';
  end if;
  lim:=least(p_limit,100);
  scope_key:=encode(extensions.digest(concat_ws('|',coalesce(p_event_class,'ALL'),
    coalesce(p_session_id::text,''),coalesce(p_from::text,''),coalesce(p_to::text,'')),'sha256'),'hex');
  if p_cursor is not null then
    if jsonb_typeof(p_cursor)<>'object' or (select count(*) from jsonb_object_keys(p_cursor))<>3
      or not(p_cursor?'serverTime' and p_cursor?'eventId' and p_cursor?'scopeKey')
      or p_cursor->>'scopeKey'<>scope_key then raise exception 'invalid_cursor' using errcode='22023'; end if;
    begin
      cursor_at:=(p_cursor->>'serverTime')::timestamptz;
      cursor_event:=p_cursor->>'eventId';
      if cursor_at is null or cursor_event is null or length(cursor_event)>100 then raise exception 'bad cursor'; end if;
    exception when others then raise exception 'invalid_cursor' using errcode='22023'; end;
  end if;
  with events as (
    select h.shop_id,h.changed_at server_time,'session:'||h.id::text event_id,'session'::text event_class,
      'session.'||lower(h.to_state::text) event_type,'session_state_changed'::text summary_code,
      h.session_id event_session_id,null::uuid operation_id,null::timestamptz client_created_at,
      h.actor_role::text actor_role,'shop_session_state_history'::text source_table,h.id::text source_id,
      'shop_session'::text ref_kind,h.session_id ref_id,'RECORDED_EVENT'::text effect_status,'/owner'::text detail_route
    from public.shop_session_state_history h where h.shop_id=p_shop_id
    union all
    select s.shop_id,s.recorded_at,'sale:'||s.id::text,'sale',
      case when exists(select 1 from private.checked_credit_obligation_ledger(s.shop_id,null) l
        where l.sale_id=s.id and l.source='sale') then 'sale.credit_recorded' else 'sale.recorded' end,
      'sale_recorded',s.shop_session_id,s.operation_id,o.client_created_at,o.actor_role::text,
      'sales',s.id::text,'sale',s.id,'BUSINESS_EFFECT_RECORDED','/owner/sales'
    from public.sales s join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id
    where s.shop_id=p_shop_id
    union all
    select a.shop_id,a.recorded_at,'amendment:'||a.id::text,'sale','sale.corrected','sale_correction_recorded',
      a.event_session_id,a.operation_id,o.client_created_at,a.actor_role::text,'sale_amendments',a.id::text,
      'sale',a.sale_id,'BUSINESS_EFFECT_RECORDED','/owner/sales'
    from public.sale_amendments a join public.operations o on o.shop_id=a.shop_id and o.operation_id=a.operation_id
    where a.shop_id=p_shop_id and a.amendment_kind='correction'
    union all
    select c.shop_id,c.recorded_at,'refund:'||c.authorization_id::text,'refund','sale.refund.completed',
      'refund_completed',c.event_session_id,c.completion_operation_id,o.client_created_at,c.actor_role::text,
      'sale_refund_completions',c.authorization_id::text,'sale',c.sale_id,'FINANCIAL_EFFECT_FINALISED','/owner/sales'
    from private.sale_refund_completions c join public.operations o
      on o.shop_id=c.shop_id and o.operation_id=c.completion_operation_id where c.shop_id=p_shop_id
    union all
    select e.shop_id,e.recorded_at,'expense:'||e.id::text,'cash','expense.recorded','expense_recorded',
      e.shop_session_id,e.operation_id,o.client_created_at,o.actor_role::text,'expenses',e.id::text,
      'expense',e.id,'BUSINESS_EFFECT_RECORDED','/owner/cash'
    from public.expenses e join public.operations o on o.shop_id=e.shop_id and o.operation_id=e.operation_id where e.shop_id=p_shop_id
    union all
    select d.shop_id,d.recorded_at,'deposit:'||d.id::text,'cash','deposit.recorded','deposit_recorded',
      d.shop_session_id,d.operation_id,o.client_created_at,o.actor_role::text,'bank_deposits',d.id::text,
      'deposit',d.id,'BUSINESS_EFFECT_RECORDED','/owner/cash'
    from public.bank_deposits d join public.operations o on o.shop_id=d.shop_id and o.operation_id=d.operation_id where d.shop_id=p_shop_id
    union all
    select c.shop_id,c.recorded_at,'cash_count:'||c.id::text,'cash','cash.counted','cash_count_submitted',
      c.shop_session_id,c.operation_id,o.client_created_at,o.actor_role::text,'cash_counts',c.id::text,
      'cash_count',c.id,'OBSERVATION_RECORDED','/owner/cash'
    from public.cash_counts c join public.operations o on o.shop_id=c.shop_id and o.operation_id=c.operation_id where c.shop_id=p_shop_id
    union all
    select c.shop_id,c.recorded_at,'stock_count:'||c.id::text,'inventory','stock.count_submitted','stock_count_submitted',
      c.shop_session_id,c.operation_id,o.client_created_at,o.actor_role::text,'stock_counts',c.id::text,
      'stock_count',c.id,'OBSERVATION_RECORDED','/owner/stock'
    from public.stock_counts c join public.operations o on o.shop_id=c.shop_id and o.operation_id=c.operation_id where c.shop_id=p_shop_id
    union all
    select r.shop_id,r.recorded_at,'repayment:'||r.id::text,'credit','credit.repayment.recorded','repayment_recorded',
      r.shop_session_id,r.operation_id,o.client_created_at,o.actor_role::text,'credit_repayments',r.id::text,
      'credit_repayment',r.id,'FINANCIAL_EFFECT_RECORDED','/owner/credit'
    from public.credit_repayments r join public.operations o on o.shop_id=r.shop_id and o.operation_id=r.operation_id where r.shop_id=p_shop_id
    union all
    select p.shop_id,p.recorded_at,'purchase:'||p.id::text,'purchase','purchase.recorded','purchase_recorded',
      p.shop_session_id,p.operation_id,o.client_created_at,o.actor_role::text,'purchases',p.id::text,
      'purchase',p.id,'BUSINESS_EFFECT_RECORDED','/owner/stock'
    from public.purchases p join public.operations o on o.shop_id=p.shop_id and o.operation_id=p.operation_id where p.shop_id=p_shop_id
    union all
    select r.shop_id,r.recorded_at,'receipt:'||r.id::text,'purchase','purchase.received','receipt_recorded',
      r.shop_session_id,r.operation_id,o.client_created_at,o.actor_role::text,'receipts',r.id::text,
      'receipt',r.id,'INVENTORY_EFFECT_RECORDED','/owner/stock'
    from public.receipts r join public.operations o on o.shop_id=r.shop_id and o.operation_id=r.operation_id where r.shop_id=p_shop_id
    union all
    select c.shop_id,c.recorded_at,'conversion:'||c.id::text,'inventory','inventory.converted','stock_conversion_recorded',
      c.shop_session_id,c.operation_id,o.client_created_at,o.actor_role::text,'inventory_conversions',c.id::text,
      'inventory_conversion',c.id,'INVENTORY_EFFECT_RECORDED','/owner/stock'
    from public.inventory_conversions c join public.operations o on o.shop_id=c.shop_id and o.operation_id=c.operation_id where c.shop_id=p_shop_id
    union all
    select w.shop_id,w.recorded_at,'write_off:'||w.id::text,'inventory','inventory.write_off.recorded','stock_write_off_recorded',
      w.shop_session_id,w.operation_id,o.client_created_at,o.actor_role::text,'stock_write_offs',w.id::text,
      'stock_write_off',w.id,'INVENTORY_EFFECT_RECORDED','/owner/stock'
    from public.stock_write_offs w join public.operations o on o.shop_id=w.shop_id and o.operation_id=w.operation_id where w.shop_id=p_shop_id
    union all
    select i.shop_id,i.recorded_at,'opening:'||i.id::text,'inventory','inventory.opening_recorded','inventory_opening_recorded',
      i.shop_session_id,i.operation_id,o.client_created_at,o.actor_role::text,'inventory_openings',i.id::text,
      'inventory_opening',i.id,'INVENTORY_EFFECT_RECORDED','/owner/stock'
    from public.inventory_openings i join public.operations o on o.shop_id=i.shop_id and o.operation_id=i.operation_id where i.shop_id=p_shop_id
    union all
    select pp.shop_id,pp.created_at,'price:'||pp.id::text,'catalogue','catalogue.price_changed','product_price_changed',
      null::uuid,null::uuid,null::timestamptz,'unknown'::text,'product_prices',pp.id::text,
      'product_price',pp.id,'CATALOGUE_EFFECT_RECORDED','/owner/catalogue'
    from public.product_prices pp where pp.shop_id=p_shop_id
    union all
    select c.shop_id,c.created_at,'customer:'||c.id::text,'customer','customer.registered','customer_registered',
      null::uuid,null::uuid,null::timestamptz,'unknown'::text,'customers',c.id::text,
      'customer',c.id,'CUSTOMER_RECORD_CREATED','/owner/credit'
    from public.customers c where c.shop_id=p_shop_id
    union all
    select l.shop_id,l.recorded_at,'credit_limit:'||l.customer_id::text||':'||l.version_no::text,'customer',
      'customer.credit_limit_changed','customer_credit_limit_changed',null::uuid,null::uuid,null::timestamptz,
      'unknown'::text,'customer_credit_limits',l.customer_id::text,'customer',l.customer_id,
      'CUSTOMER_CREDIT_POLICY_RECORDED','/owner/credit'
    from public.customer_credit_limits l where l.shop_id=p_shop_id
    union all
    select r.shop_id,r.recorded_at,'resolution:'||r.id::text,'resolution','operation.resolution_recorded',
      'resolution_decision_recorded',r.session_id,r.operation_id,o.client_created_at,r.actor_role::text,
      'rcss_resolution.resolution_records',r.id::text,'resolution_record',r.id,'OWNER_DECISION_RECORDED','/owner/attention'
    from rcss_resolution.resolution_records r join public.operations o on o.shop_id=r.shop_id and o.operation_id=r.operation_id
    where r.shop_id=p_shop_id
    union all
    select o.shop_id,o.processed_at,'operation:'||o.operation_id::text,'operation',
      'operation.'||o.state,'operation_'||o.state,o.shop_session_id,o.operation_id,o.client_created_at,o.actor_role::text,
      'operations',o.operation_id::text,'operation',o.operation_id,
      case when o.state='accepted' then 'COMMAND_ACCEPTED_EFFECT_NOT_IMPLIED'
        when o.state='rejected' then 'COMMAND_REJECTED_EFFECT_NOT_IMPLIED' else 'EFFECT_UNRESOLVED' end,
      '/owner/attention'
    from public.operations o where o.shop_id=p_shop_id and o.state in ('accepted','rejected','needs_attention')
    union all
    select d.shop_id,d.recorded_at,'reconciliation:'||d.id::text,'inventory','stock.reconciliation_decided','stock_reconciliation_decided',
      o.shop_session_id,d.operation_id,o.client_created_at,o.actor_role::text,'stock_reconciliation_decisions',d.id::text,
      'stock_count',d.count_id,'OWNER_DECISION_RECORDED','/owner/stock'
    from public.stock_reconciliation_decisions d join public.operations o
      on o.shop_id=d.shop_id and o.operation_id=d.operation_id where d.shop_id=p_shop_id
    union all
    select t.shop_id,t.effective_at,'threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0'),'catalogue',
      'catalogue.threshold_changed','stock_threshold_changed',null::uuid,null::uuid,null::timestamptz,'owner'::text,
      'product_stock_threshold_history',t.product_id::text||':'||t.version::text,'product_price',t.product_id,
      'OWNER_DECISION_RECORDED','/owner/catalogue'
    from public.product_stock_threshold_history t where t.shop_id=p_shop_id
    union all
    select c.shop_id,c.created_at,'close:'||c.close_id::text,'session',
      case when c.mode='exception' then 'session.exception_closed' else 'session.closed' end,
      case when c.mode='exception' then 'session_exception_closed' else 'session_closed' end,
      c.session_id,null::uuid,null::timestamptz,h.actor_role::text,'shop_session_closes',c.close_id::text,
      'shop_session',c.session_id,'BUSINESS_EFFECT_RECORDED','/owner'
    from public.shop_session_closes c left join public.shop_session_state_history h
      on h.shop_id=c.shop_id and h.session_id=c.session_id and h.seq=c.closed_history_seq where c.shop_id=p_shop_id
    union all
    select r.shop_id,r.recorded_at,'cash_review:'||r.review_command_id::text,'cash',
      'cash_variance.'||lower(r.disposition),'cash_variance_review_'||lower(r.disposition),
      r.shop_session_id,null::uuid,null::timestamptz,r.actor_role::text,'owner_cash_variance_reviews',
      r.review_command_id::text,'cash_count',r.cash_count_id,'OWNER_DECISION_RECORDED','/owner/cash'
    from public.owner_cash_variance_reviews r where r.shop_id=p_shop_id
    union all
    select t.shop_id,t.recorded_at,'refund_transition:'||t.authorization_id::text||':'||lpad(t.seq::text,10,'0'),
      'refund','sale.refund.transition.'||lower(t.to_state),'refund_state_changed',t.session_id,t.operation_id,
      o.client_created_at,t.actor_role::text,'sale_refund_authorization_transitions',
      t.authorization_id::text||':'||t.seq::text,'refund_authorization',t.authorization_id,
      'LIFECYCLE_STEP_RECORDED','/owner/attention'
    from private.sale_refund_authorization_transitions t join public.operations o
      on o.shop_id=t.shop_id and o.operation_id=t.operation_id where t.shop_id=p_shop_id
    union all
    select a.shop_id,a.started_at,'refund_attempt:'||a.id::text,'refund','sale.refund.attempt_started',
      'refund_attempt_started',a.execution_session_id,a.start_operation_id,o.client_created_at,a.started_role::text,
      'sale_refund_attempts',a.id::text,'refund_authorization',a.authorization_id,
      'LIFECYCLE_STEP_RECORDED','/owner/attention'
    from private.sale_refund_attempts a join public.operations o
      on o.shop_id=a.shop_id and o.operation_id=a.start_operation_id where a.shop_id=p_shop_id
    union all
    select r.shop_id,r.recorded_at,'refund_report:'||r.attempt_id::text||':'||lpad(r.seq::text,10,'0'),
      'refund','sale.refund.attempt_reported','refund_attempt_reported',r.report_session_id,r.operation_id,
      o.client_created_at,r.reporter_role::text,'sale_refund_attempt_reports',r.attempt_id::text||':'||r.seq::text,
      'refund_authorization',r.authorization_id,'LIFECYCLE_STEP_RECORDED','/owner/attention'
    from private.sale_refund_attempt_reports r join public.operations o
      on o.shop_id=r.shop_id and o.operation_id=r.operation_id where r.shop_id=p_shop_id
    union all
    select p.shop_id,p.recorded_at,'refund_payout:'||p.id::text,'refund','sale.refund.payout_recorded',
      'refund_payout_recorded',p.event_session_id,p.completion_operation_id,o.client_created_at,o.actor_role::text,
      'sale_refund_payouts',p.id::text,'sale',p.sale_id,'FINANCIAL_EFFECT_RECORDED','/owner/sales'
    from private.sale_refund_payouts p join public.operations o
      on o.shop_id=p.shop_id and o.operation_id=p.completion_operation_id where p.shop_id=p_shop_id
    union all
    select c.shop_id,c.recorded_at,'local_claim:'||c.id::text,'resolution','local_recovery.claim_registered',
      'local_recovery_claim_registered',c.submit_session_id,c.submit_operation_id,o.client_created_at,
      c.submitted_role::text,'rcss_resolution.local_recovery_claims',c.id::text,'local_recovery_claim',c.id,
      'EFFECT_UNRESOLVED','/owner/attention'
    from rcss_resolution.local_recovery_claims c join public.operations o
      on o.shop_id=c.shop_id and o.operation_id=c.submit_operation_id where c.shop_id=p_shop_id
  ), filtered as (
    select e.* from events e where (p_event_class is null or
      private.owner_activity_event_class_v1(e.event_type,e.event_class,e.effect_status,e.actor_role)=p_event_class)
      and (p_session_id is null or e.event_session_id=p_session_id)
      and (p_from is null or e.server_time>=p_from) and (p_to is null or e.server_time<p_to)
      and (cursor_at is null or (e.server_time,e.event_id)<(cursor_at,cursor_event))
    order by e.server_time desc,e.event_id desc limit lim+1
  ), page as (
    select * from filtered order by server_time desc,event_id desc limit lim
  )
  select coalesce(jsonb_agg(jsonb_build_object('definitionVersion',2,'shopId',x.shop_id,'eventId',x.event_id,
      'eventClass',private.owner_activity_event_class_v1(x.event_type,x.event_class,x.effect_status,x.actor_role),
      'sourceClass',x.event_class,'eventType',x.event_type,'summaryCode',x.summary_code,
      'serverTime',x.server_time,'recordedAt',x.server_time,
      'eventSessionId',x.event_session_id,'sessionId',x.event_session_id,'operationId',x.operation_id,
      'clientCreatedAt',x.client_created_at,'actorRole',x.actor_role,
      'actorRef',(select op.device_id from public.operations op where op.shop_id=x.shop_id and op.operation_id=x.operation_id),
      'effectStatus',x.effect_status,'sourceId',x.source_id,
      'source',jsonb_build_object('table',x.source_table,'id',x.source_id),
      'canonicalRef',jsonb_build_object('kind',x.ref_kind,'id',x.ref_id),
      'detailRoute',x.detail_route) order by x.server_time desc,x.event_id desc),'[]'::jsonb),
    (select count(*) from filtered),((select count(*) from filtered)>lim),
    (select jsonb_build_object('serverTime',last_row.server_time,'eventId',last_row.event_id,'scopeKey',scope_key)
      from (select server_time,event_id from page order by server_time asc,event_id asc limit 1) last_row)
  into items,total_rows,has_more,next_cursor from page x;
  return jsonb_build_object('definitionVersion',2,'asOf',response_as_of,'status','AVAILABLE',
    'quality','COMPLETE','eventClassFilter',coalesce(p_event_class,'ALL'),'sessionFilter',p_session_id,
    'from',p_from,'toExclusive',p_to,'items',items,'count',total_rows,'hasMore',has_more,'nextCursor',
    case when has_more then next_cursor else null end);
end
$function$;

revoke all on function public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamptz,timestamptz) from public,anon,service_role;
grant execute on function public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamptz,timestamptz) to authenticated;
commit;
