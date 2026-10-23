begin;

-- Sprint 13.5 additive readers. Existing dashboard readers and financial
-- writers remain frozen. Period population follows the canonical session
-- business_date, which is trigger-locked to the Johannesburg opening date.
create function private.owner_report_period_v1(
  p_shop_id uuid, p_period text, p_anchor_date date
) returns table (
  from_date date, to_date date, period_status text, session_count bigint,
  sessions jsonb, as_of timestamptz
)
language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare anchor_day date:=coalesce(p_anchor_date,(clock_timestamp() at time zone 'Africa/Johannesburg')::date);
  current_as_of timestamptz:=statement_timestamp(); has_open_session boolean;
begin
  if p_period is null or p_period not in ('DAY','WEEK','MONTH') then
    raise exception 'invalid_period' using errcode='22023';
  end if;
  if p_period='DAY' then from_date:=anchor_day; to_date:=anchor_day+1;
  elsif p_period='WEEK' then from_date:=date_trunc('week',anchor_day::timestamp)::date; to_date:=from_date+7;
  else from_date:=date_trunc('month',anchor_day::timestamp)::date; to_date:=(from_date+interval '1 month')::date;
  end if;
  select count(*)::bigint,
    coalesce(jsonb_agg(jsonb_build_object('sessionId',s.id,'businessDate',s.business_date,
      'state',upper(s.state::text),'openedAt',s.opened_at,'closedAt',s.closed_at)
      order by s.business_date,s.opened_at,s.id),'[]'::jsonb),
    exists(select 1 from public.shop_sessions active where active.shop_id=p_shop_id
      and active.business_date>=from_date and active.business_date<to_date and active.state<>'closed')
  into session_count,sessions,has_open_session
  from public.shop_sessions s where s.shop_id=p_shop_id
    and s.business_date>=from_date and s.business_date<to_date;
  if session_count>400 then raise exception 'invalid_period' using errcode='22023'; end if;
  if session_count=0 then period_status:='NO_SESSIONS_IN_PERIOD';
  elsif has_open_session then period_status:='IN_PROGRESS';
  else period_status:='CLOSED'; end if;
  as_of:=current_as_of;
  return next;
end
$function$;
revoke all on function private.owner_report_period_v1(uuid,text,date) from public,anon,authenticated,service_role;

create function public.owner_report_sales_v1(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare p record; original_gross numeric; correction_effect numeric; refund_principal numeric;
  transaction_count bigint; refunded_count bigint; cash_effect numeric; card_effect numeric;
  credit_effect numeric; unallocated numeric; line_original numeric; line_corrections numeric;
  tender_original numeric; correction_tenders numeric; refund_payouts numeric; refund_credit_reductions numeric;
  quality text:='COMPLETE'; reconcile_status text:='PASS';
begin
  perform private.require_owner_dashboard(p_shop_id);
  select * into p from private.owner_report_period_v1(p_shop_id,p_period,p_anchor_date);
  if p.period_status='NO_SESSIONS_IN_PERIOD' then
    return jsonb_build_object('definitionVersion',1,'report','sales','period',jsonb_build_object(
      'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
      'sessionCount',0,'sessions',p.sessions),'asOf',p.as_of,'status','NO_SESSIONS_IN_PERIOD',
      'quality','UNAVAILABLE','assumptions',jsonb_build_array('SESSION_OPENING_BUSINESS_DATE'),
      'metrics',null,'reconciliation',null);
  end if;
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  sales_in_scope as (
    select s.* from public.sales s join chosen c on c.id=s.shop_session_id where s.shop_id=p_shop_id
  ),
  original_payments as (
    select coalesce(sum(pay.cash),0) cash,coalesce(sum(pay.card),0) card,
      coalesce(sum(credit.amount),0) credit,
      coalesce(sum(pay.cash+pay.card+credit.amount),0) paid
    from sales_in_scope s
    cross join lateral (select coalesce(sum(x.amount_cents::numeric) filter(where x.method='cash'),0) cash,
      coalesce(sum(x.amount_cents::numeric) filter(where x.method='card'),0) card
      from public.sale_payments x where x.shop_id=s.shop_id and x.sale_id=s.id) pay
    cross join lateral (select coalesce(sum(x.original_cents::numeric),0) amount
      from private.checked_credit_obligation_ledger(s.shop_id,null) x
      where x.sale_id=s.id and x.source='sale') credit
  ),
  corrections as (
    select coalesce(sum(l.line_total_cents::numeric * case l.line_role when 'reversed' then -1 else 1 end),0) value
    from public.sale_amendments a join chosen c on c.id=a.event_session_id
    join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
    where a.shop_id=p_shop_id and a.amendment_kind='correction'
  ),
  refunds as (
    select coalesce(sum(l.line_total_cents::numeric),0) value,count(distinct a.sale_id)::bigint tx
    from private.sale_refund_completions c
    join chosen s on s.id=c.event_session_id
    join public.sale_amendments a on a.shop_id=c.shop_id and a.id=c.amendment_id and a.amendment_kind='refund'
    join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'
    where c.shop_id=p_shop_id
  ),
  correction_tender as (
    select coalesce(sum(t.amount_cents::numeric*t.direction) filter(where t.tender_type='cash'),0) cash,
      coalesce(sum(t.amount_cents::numeric*t.direction) filter(where t.tender_type='card'),0) card,
      coalesce(sum(t.amount_cents::numeric*t.direction) filter(where t.tender_type='credit'),0) credit
    from public.sale_amendments a join chosen c on c.id=a.event_session_id
    join public.sale_amendment_tenders t on t.shop_id=a.shop_id and t.amendment_id=a.id
    where a.shop_id=p_shop_id and a.amendment_kind='correction'
  ),
  legacy as (
    select coalesce(sum(greatest(s.total_cents::numeric-coalesce(pay.paid,0),0)) filter(where o.payload_version=1),0) amount
    from sales_in_scope s join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id
    left join lateral (select sum(x.amount_cents::numeric) paid from public.sale_payments x
      where x.shop_id=s.shop_id and x.sale_id=s.id) pay on true
  ),
  line_checks as (
    select coalesce((select sum(l.line_total_cents::numeric) from sales_in_scope s
      join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id),0) original_lines,
      coalesce((select sum(l.line_total_cents::numeric*case l.line_role when 'reversed' then -1 else 1 end)
        from public.sale_amendments a join chosen c on c.id=a.event_session_id
        join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id
        where a.shop_id=p_shop_id and a.amendment_kind='correction'),0) correction_lines
  ),
  refunds_payouts as (
    select coalesce(sum(x.amount_cents::numeric),0) amount from private.sale_refund_payouts x
    join chosen c on c.id=x.event_session_id where x.shop_id=p_shop_id
  ),
  refund_reductions as (
    select coalesce(sum(r.amount_cents::numeric),0) amount from private.credit_obligation_reductions r
    join public.sale_amendments a on a.shop_id=r.shop_id and a.id=r.sale_amendment_id
    join chosen c on c.id=a.event_session_id where r.shop_id=p_shop_id and a.amendment_kind='refund'
  )
  select (select coalesce(sum(total_cents::numeric),0) from sales_in_scope),c.value,r.value,
    (select count(*) from sales_in_scope),r.tx,
    coalesce(op.cash,0)+ct.cash,coalesce(op.card,0)+ct.card,coalesce(op.credit,0)+ct.credit,
    lg.amount,lc.original_lines,lc.correction_lines,coalesce(op.paid,0),
    ct.cash+ct.card+ct.credit,(select amount from refunds_payouts),(select amount from refund_reductions)
  into original_gross,correction_effect,refund_principal,transaction_count,refunded_count,
    cash_effect,card_effect,credit_effect,unallocated,line_original,line_corrections,
    tender_original,correction_tenders,refund_payouts,refund_credit_reductions
  from corrections c cross join refunds r cross join original_payments op cross join correction_tender ct
    cross join legacy lg cross join line_checks lc;

  if original_gross<>line_original or correction_effect<>line_corrections
    or tender_original+correction_tenders+unallocated<>original_gross+correction_effect then
    quality:='INTEGRITY_CONFLICT'; reconcile_status:='MISMATCH';
  end if;
  if p.period_status='IN_PROGRESS' then quality:='PARTIAL'; end if;
  return jsonb_build_object('definitionVersion',1,'report','sales','period',jsonb_build_object(
      'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
      'sessionCount',p.session_count,'sessions',p.sessions),
    'asOf',p.as_of,'status','AVAILABLE','quality',quality,
    'assumptions',jsonb_build_array('SESSION_OPENING_BUSINESS_DATE','ADJUSTMENTS_BY_EVENT_SESSION',
      'REFUNDS_REQUIRE_CANONICAL_COMPLETION','NO_COST_BASIS'),
    'metrics',jsonb_build_object('originalGrossCents',original_gross::text,
      'signedCorrectionEffectsCents',correction_effect::text,'completedRefundPrincipalCents',refund_principal::text,
      'netCompletedSalesCents',(original_gross+correction_effect-refund_principal)::text,
      'originalSaleTransactions',transaction_count,'refundedTransactions',refunded_count,
      'netBasketNumeratorCents',(original_gross+correction_effect-refund_principal)::text,
      'netBasketDenominator',transaction_count,'cashTenderEffectCents',cash_effect::text,
      'cardTenderEffectCents',card_effect::text,'creditTenderEffectCents',credit_effect::text,
      'legacyUnallocatedCents',unallocated::text),
    'reconciliation',jsonb_build_object('R1',reconcile_status,
      'lineOriginalGrossCents',line_original::text,'lineCorrectionEffectsCents',line_corrections::text,
      'originalTenderCents',tender_original::text,'signedCorrectionTenderCents',correction_tenders::text,
      'legacyRemainderCents',unallocated::text,'R7CompletedRefundPrincipalCents',refund_principal::text,
      'R7PayoutEvidenceCents',refund_payouts::text,'R7CreditReductionCents',refund_credit_reductions::text));
end
$function$;
revoke all on function public.owner_report_sales_v1(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_sales_v1(uuid,text,date) to authenticated;

create function public.owner_sale_detail_v1(p_shop_id uuid,p_sale_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare result jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select jsonb_build_object('definitionVersion',1,'saleId',s.id,'shopId',s.shop_id,
    'originalSessionId',s.shop_session_id,'recordedAt',s.recorded_at,'originalGrossCents',s.total_cents::text,
    'actorRole',o.actor_role::text,'lines',coalesce((select jsonb_agg(jsonb_build_object(
      'lineId',l.id,'productId',l.product_id,'productName',l.product_name,'productKind',l.product_kind::text,
      'unitCode',l.unit_code,'quantity',l.quantity::text,'lineTotalCents',l.line_total_cents::text)
      order by l.line_number) from public.sale_lines l where l.shop_id=s.shop_id and l.sale_id=s.id),'[]'::jsonb),
    'tenders',coalesce((select jsonb_agg(jsonb_build_object('paymentId',p.id,'method',p.method::text,
      'amountCents',p.amount_cents::text) order by p.id) from public.sale_payments p
      where p.shop_id=s.shop_id and p.sale_id=s.id),'[]'::jsonb),
    'amendments',coalesce((select jsonb_agg(jsonb_build_object('amendmentId',a.id,'kind',a.amendment_kind,
      'eventSessionId',a.event_session_id,'recordedAt',a.recorded_at,'actorRole',a.actor_role::text,
      'lines',(select coalesce(jsonb_agg(jsonb_build_object('lineId',l.id,'role',l.line_role,
        'productId',l.product_id,'unitCode',l.unit_code,'quantity',l.quantity::text,
        'lineTotalCents',l.line_total_cents::text,'returnDisposition',l.return_disposition,
        'inventoryEffectState',l.inventory_effect_state) order by l.line_number),'[]'::jsonb)
        from public.sale_amendment_lines l where l.shop_id=a.shop_id and l.amendment_id=a.id),
      'stockEffectAck',a.stock_effect_ack,
      'refundCompleted',exists(select 1 from private.sale_refund_completions c
        where c.shop_id=a.shop_id and c.amendment_id=a.id)) order by a.seq)
      from public.sale_amendments a where a.shop_id=s.shop_id and a.sale_id=s.id),'[]'::jsonb))
  into result from public.sales s join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id
  where s.shop_id=p_shop_id and s.id=p_sale_id;
  if result is null then raise exception 'sale_not_found' using errcode='P0002'; end if;
  return result;
end
$function$;
revoke all on function public.owner_sale_detail_v1(uuid,uuid) from public,anon,service_role;
grant execute on function public.owner_sale_detail_v1(uuid,uuid) to authenticated;

insert into private.refund_consumer_registry(consumer_signature,classification) values
  ('public.owner_report_sales_v1(uuid,text,date)','financial_reader'),
  ('public.owner_sale_detail_v1(uuid,uuid)','financial_reader')
on conflict(consumer_signature) do update set classification=excluded.classification;
insert into private.credit_consumer_registry(consumer_signature,classification) values
  ('public.owner_report_sales_v1(uuid,text,date)','ledger_consumer')
on conflict(consumer_signature) do update set classification=excluded.classification;

-- The accepted credit-consumer guard compares an exact registry snapshot.
-- Extend that snapshot additively for this new canonical financial reader;
-- preserve all prior entries and their classifications byte-for-byte.
do $credit_reader_registry_extension$
declare source text; old_fragment text; new_fragment text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  old_fragment:=$old$
        "public.owner_activity_page(uuid,integer,jsonb)":"session_activity"
      }'::jsonb$old$;
  new_fragment:=$new$
        "public.owner_activity_page(uuid,integer,jsonb)":"session_activity",
        "public.owner_report_sales_v1(uuid,text,date)":"ledger_consumer"
      }'::jsonb$new$;
  if pg_catalog.strpos(source,old_fragment)=0 then
    raise exception 'sprint13_5_credit_registry_extension_anchor_missing' using errcode='P0001';
  end if;
  execute pg_catalog.replace(source,old_fragment,new_fragment);
end
$credit_reader_registry_extension$;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_2a_capabilities();
commit;
