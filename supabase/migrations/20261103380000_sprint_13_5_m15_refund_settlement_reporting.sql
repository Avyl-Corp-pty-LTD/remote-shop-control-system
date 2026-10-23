begin;

-- Additive M-15 readers. The existing Sales v1 and Sale Detail v1 contracts
-- remain untouched. Payouts and credit reductions are aggregated separately
-- at amendment scope before they are joined, so multiple settlement rows can
-- never multiply one another.
create or replace function public.owner_report_refund_settlement_v1(
  p_shop_id uuid,p_period text,p_anchor_date date default null
) returns jsonb
language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare p record; principal numeric:=0; cash_sum numeric:=0; card_sum numeric:=0;
  credit_sum numeric:=0; settlement_sum numeric:=0; refund_count bigint:=0;
  mismatch boolean:=false; report_quality text:='GOOD'; report_status text;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select * into p from private.owner_report_period_v1(p_shop_id,p_period,p_anchor_date);
  if p.period_status='NO_SESSIONS_IN_PERIOD' then
    return jsonb_build_object('definitionVersion',1,'report','refund_settlement',
      'period',jsonb_build_object('kind',p_period,'from',p.from_date,'toExclusive',p.to_date,
        'status',p.period_status,'sessionCount',0,'sessions',p.sessions),
      'asOf',p.as_of,'status','NO_SESSIONS_IN_PERIOD','quality','UNKNOWN',
      'assumptions',jsonb_build_array('SESSION_OPENING_BUSINESS_DATE',
        'SETTLEMENT_FROM_COMPLETION_LINKED_CANONICAL_PAYOUTS_AND_REDUCTIONS'),
      'metrics',null,'reconciliation',null);
  end if;
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  completion as (
    select c.shop_id,c.authorization_id,c.sale_id,c.amendment_id,c.event_session_id,
      a.refund_value_cents::numeric authorized_principal,a.planned_reduction_cents::numeric expected_credit,
      coalesce(lines.amount,0)::numeric line_principal,
      coalesce(auth_cash.amount,0)::numeric expected_cash,
      coalesce(auth_card.amount,0)::numeric expected_card,
      coalesce(payout.cash,0)::numeric cash,coalesce(payout.card,0)::numeric card,
      coalesce(reduction.amount,0)::numeric credit
    from private.sale_refund_completions c
    join chosen s on s.id=c.event_session_id
    join private.sale_refund_authorizations a on a.shop_id=c.shop_id and a.id=c.authorization_id
      and a.sale_id=c.sale_id
    left join lateral (select sum(l.line_total_cents::numeric) amount
      from public.sale_amendment_lines l where l.shop_id=c.shop_id and l.amendment_id=c.amendment_id
        and l.line_role='reversed') lines on true
    left join lateral (select sum(l.amount_cents::numeric) amount
      from private.sale_refund_authorization_legs l where l.shop_id=c.shop_id
        and l.authorization_id=c.authorization_id and l.method='cash') auth_cash on true
    left join lateral (select sum(l.amount_cents::numeric) amount
      from private.sale_refund_authorization_legs l where l.shop_id=c.shop_id
        and l.authorization_id=c.authorization_id and l.method='card') auth_card on true
    left join lateral (select sum(x.amount_cents::numeric) filter(where x.method='cash') cash,
        sum(x.amount_cents::numeric) filter(where x.method='card') card
      from private.sale_refund_payouts x where x.shop_id=c.shop_id and x.amendment_id=c.amendment_id
        and x.authorization_id=c.authorization_id) payout on true
    left join lateral (select sum(r.amount_cents::numeric) amount
      from private.credit_obligation_reductions r where r.shop_id=c.shop_id
        and r.sale_amendment_id=c.amendment_id and r.sale_id=c.sale_id) reduction on true
    where c.shop_id=p_shop_id
  ), totals as (
    select count(*)::bigint count_value,coalesce(sum(line_principal),0) principal_value,
      coalesce(sum(cash),0) cash_value,coalesce(sum(card),0) card_value,
      coalesce(sum(credit),0) credit_value,coalesce(sum(cash+card+credit),0) settlement_value,
      coalesce(bool_or(line_principal<>authorized_principal or cash<>expected_cash
        or card<>expected_card or credit<>expected_credit
        or cash+card+credit<>line_principal),false) mismatch_value
    from completion
  ) select count_value,principal_value,cash_value,card_value,credit_value,settlement_value,mismatch_value
    into refund_count,principal,cash_sum,card_sum,credit_sum,settlement_sum,mismatch from totals;
  report_status:=case when p.period_status='NO_SESSIONS_IN_PERIOD' then 'NO_SESSIONS_IN_PERIOD' else 'AVAILABLE' end;
  if mismatch then report_quality:='NEEDS_ATTENTION';
  elsif p.period_status='IN_PROGRESS' then report_quality:='INCOMPLETE'; end if;
  return jsonb_build_object('definitionVersion',1,'report','refund_settlement',
    'period',jsonb_build_object('kind',p_period,'from',p.from_date,'toExclusive',p.to_date,
      'status',p.period_status,'sessionCount',p.session_count,'sessions',p.sessions),
    'asOf',p.as_of,'status',report_status,'quality',report_quality,
    'assumptions',jsonb_build_array('SESSION_OPENING_BUSINESS_DATE',
      'REFUNDS_REQUIRE_CANONICAL_COMPLETION','PAYOUTS_BY_RECORDED_METHOD',
      'CREDIT_REDUCTIONS_FROM_CANONICAL_LEDGER','SETTLEMENT_NOT_A_SECOND_REVENUE_DEDUCTION'),
    'metrics',jsonb_build_object('completedRefundCount',refund_count,
      'completedRefundPrincipalCents',principal::text,'cashPayoutCents',cash_sum::text,
      'cardPayoutCents',card_sum::text,'creditReductionCents',credit_sum::text,
      'totalSettlementEvidenceCents',settlement_sum::text),
    'reconciliation',jsonb_build_object('R7',case when mismatch then 'MISMATCH' else 'PASS' end,
      'completedRefundPrincipalCents',principal::text,'cashPayoutEvidenceCents',cash_sum::text,
      'cardPayoutEvidenceCents',card_sum::text,'creditReductionEvidenceCents',credit_sum::text,
      'totalSettlementEvidenceCents',settlement_sum::text));
end
$function$;
revoke all on function public.owner_report_refund_settlement_v1(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_refund_settlement_v1(uuid,text,date) to authenticated;

create or replace function public.owner_sale_detail_v2(p_shop_id uuid,p_sale_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare result jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  with sale_row as (
    select s.*,o.actor_role from public.sales s join public.operations o
      on o.shop_id=s.shop_id and o.operation_id=s.operation_id
    where s.shop_id=p_shop_id and s.id=p_sale_id
  )
  select jsonb_build_object('definitionVersion',2,'saleId',s.id,'shopId',s.shop_id,
    'originalSessionId',s.shop_session_id,'recordedAt',s.recorded_at,
    'originalGrossCents',s.total_cents::text,'actorRole',s.actor_role::text,
    'lines',coalesce((select jsonb_agg(jsonb_build_object('lineId',l.id,'productId',l.product_id,
      'productName',l.product_name,'productKind',l.product_kind::text,'unitCode',l.unit_code,
      'quantity',l.quantity::text,'lineTotalCents',l.line_total_cents::text) order by l.line_number)
      from public.sale_lines l where l.shop_id=s.shop_id and l.sale_id=s.id),'[]'::jsonb),
    'tenders',coalesce((select jsonb_agg(jsonb_build_object('paymentId',pay.id,
      'method',pay.method::text,'amountCents',pay.amount_cents::text) order by pay.id)
      from public.sale_payments pay where pay.shop_id=s.shop_id and pay.sale_id=s.id),'[]'::jsonb),
    'amendments',coalesce((select jsonb_agg(jsonb_build_object('amendmentId',a.id,
      'kind',a.amendment_kind,'eventSessionId',a.event_session_id,'recordedAt',a.recorded_at,
      'actorRole',a.actor_role::text,
      'lines',(select coalesce(jsonb_agg(jsonb_build_object('lineId',l.id,'role',l.line_role,
        'productId',l.product_id,'unitCode',l.unit_code,'quantity',l.quantity::text,
        'lineTotalCents',l.line_total_cents::text,'returnDisposition',l.return_disposition,
        'inventoryEffectState',l.inventory_effect_state) order by l.line_number),'[]'::jsonb)
        from public.sale_amendment_lines l where l.shop_id=a.shop_id and l.amendment_id=a.id),
      'stockEffectAck',a.stock_effect_ack,
      'refundCompleted',c.authorization_id is not null,
      'refundSettlement',case when a.amendment_kind<>'refund' then null
        when c.authorization_id is null then jsonb_build_object('settlementState','NOT_COMPLETED',
          'authorizationId',null,'completionOperationId',null,'completedAt',null,'principalCents',null,
          'cashPayoutCents',null,'cardPayoutCents',null,'creditReductionCents',null,
          'totalSettlementEvidenceCents',null,'payoutRows','[]'::jsonb,'creditReductionRows','[]'::jsonb)
        else jsonb_build_object('settlementState',case when checks.matches then 'RECONCILED' else 'MISMATCH' end,
          'authorizationId',c.authorization_id,'completionOperationId',c.completion_operation_id,
          'completedAt',c.recorded_at,'principalCents',checks.principal::text,
          'cashPayoutCents',checks.cash::text,'cardPayoutCents',checks.card::text,
          'creditReductionCents',checks.credit::text,
          'totalSettlementEvidenceCents',(checks.cash+checks.card+checks.credit)::text,
          'payoutRows',coalesce(payout.rows,'[]'::jsonb),
          'creditReductionRows',coalesce(reduction.rows,'[]'::jsonb)) end)
      order by a.seq) from public.sale_amendments a
      left join private.sale_refund_completions c on c.shop_id=a.shop_id and c.amendment_id=a.id
        and c.sale_id=a.sale_id
      left join lateral (
        select coalesce((select sum(l.line_total_cents::numeric) from public.sale_amendment_lines l
            where l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'),0) principal,
          coalesce((select sum(p.amount_cents::numeric) from private.sale_refund_payouts p
            where p.shop_id=a.shop_id and p.amendment_id=a.id and p.authorization_id=c.authorization_id
              and p.method='cash'),0) cash,
          coalesce((select sum(p.amount_cents::numeric) from private.sale_refund_payouts p
            where p.shop_id=a.shop_id and p.amendment_id=a.id and p.authorization_id=c.authorization_id
              and p.method='card'),0) card,
          coalesce((select sum(r.amount_cents::numeric) from private.credit_obligation_reductions r
            where r.shop_id=a.shop_id and r.sale_amendment_id=a.id and r.sale_id=a.sale_id),0) credit,
          coalesce((select sum(x.amount_cents::numeric) from private.sale_refund_authorization_legs x
            where x.shop_id=c.shop_id and x.authorization_id=c.authorization_id and x.method='cash'),0)
            =coalesce((select sum(p.amount_cents::numeric) from private.sale_refund_payouts p
              where p.shop_id=a.shop_id and p.amendment_id=a.id and p.authorization_id=c.authorization_id
                and p.method='cash'),0)
          and coalesce((select sum(x.amount_cents::numeric) from private.sale_refund_authorization_legs x
            where x.shop_id=c.shop_id and x.authorization_id=c.authorization_id and x.method='card'),0)
            =coalesce((select sum(p.amount_cents::numeric) from private.sale_refund_payouts p
              where p.shop_id=a.shop_id and p.amendment_id=a.id and p.authorization_id=c.authorization_id
                and p.method='card'),0)
          and coalesce((select sum(r.amount_cents::numeric) from private.credit_obligation_reductions r
            where r.shop_id=a.shop_id and r.sale_amendment_id=a.id and r.sale_id=a.sale_id),0)
            =auth.planned_reduction_cents::numeric
          and coalesce((select sum(l.line_total_cents::numeric) from public.sale_amendment_lines l
            where l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'),0)
            =auth.refund_value_cents::numeric
          and coalesce((select sum(p.amount_cents::numeric) from private.sale_refund_payouts p
            where p.shop_id=a.shop_id and p.amendment_id=a.id and p.authorization_id=c.authorization_id
              and p.method='cash'),0)
            +coalesce((select sum(p.amount_cents::numeric) from private.sale_refund_payouts p
              where p.shop_id=a.shop_id and p.amendment_id=a.id and p.authorization_id=c.authorization_id
                and p.method='card'),0)
            +coalesce((select sum(r.amount_cents::numeric) from private.credit_obligation_reductions r
              where r.shop_id=a.shop_id and r.sale_amendment_id=a.id and r.sale_id=a.sale_id),0)
            =coalesce((select sum(l.line_total_cents::numeric) from public.sale_amendment_lines l
              where l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed'),0) matches
        from private.sale_refund_authorizations auth
        where auth.shop_id=c.shop_id and auth.id=c.authorization_id and auth.sale_id=c.sale_id
      ) checks on c.authorization_id is not null
      left join lateral (select jsonb_agg(jsonb_build_object('payoutId',p.id,
        'sourceTable','sale_refund_payouts','method',p.method,'amountCents',p.amount_cents::text,
        'eventSessionId',p.event_session_id,'recordedAt',p.recorded_at) order by p.recorded_at,p.id) rows
        from private.sale_refund_payouts p where p.shop_id=a.shop_id and p.amendment_id=a.id
          and p.authorization_id=c.authorization_id) payout on true
      left join lateral (select jsonb_agg(jsonb_build_object('reductionId',r.id,
        'sourceTable','credit_obligation_reductions','amountCents',r.amount_cents::text,
        'recordedAt',r.recorded_at) order by r.recorded_at,r.id) rows
        from private.credit_obligation_reductions r where r.shop_id=a.shop_id
          and r.sale_amendment_id=a.id and r.sale_id=a.sale_id) reduction on true
      where a.shop_id=s.shop_id and a.sale_id=s.id),'[]'::jsonb))
  into result from sale_row s;
  if result is null then raise exception 'sale_not_found' using errcode='P0002'; end if;
  return result;
end
$function$;
revoke all on function public.owner_sale_detail_v2(uuid,uuid) from public,anon,service_role;
grant execute on function public.owner_sale_detail_v2(uuid,uuid) to authenticated;

insert into private.refund_consumer_registry(consumer_signature,classification) values
  ('public.owner_attention_quality_totals(uuid)','lifecycle_reader'),
  ('public.owner_report_refund_settlement_v1(uuid,text,date)','financial_reader'),
  ('public.owner_sale_detail_v2(uuid,uuid)','financial_reader')
on conflict(consumer_signature) do update set classification=excluded.classification;
insert into private.credit_consumer_registry(consumer_signature,classification) values
  ('public.owner_report_refund_settlement_v1(uuid,text,date)','ledger_consumer'),
  ('public.owner_sale_detail_v2(uuid,uuid)','ledger_consumer'),
  ('public.owner_attention_quality_totals(uuid)','session_activity')
on conflict(consumer_signature) do update set classification=excluded.classification;

-- The accepted capability guard holds an exact reader registry; extend only
-- its JSON snapshot and retain all accepted entries.
do $credit_reader_registry_extension$
declare source text; old_fragment text; new_fragment text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  old_fragment:=$old$
        "public.owner_report_credit_v1(uuid,text,date)":"independent_conservation"
      }'::jsonb$old$;
  new_fragment:=$new$
        "public.owner_report_credit_v1(uuid,text,date)":"independent_conservation",
        "public.owner_report_refund_settlement_v1(uuid,text,date)":"ledger_consumer",
        "public.owner_sale_detail_v2(uuid,uuid)":"ledger_consumer",
        "public.owner_attention_quality_totals(uuid)":"session_activity"
      }'::jsonb$new$;
  if pg_catalog.strpos(source,new_fragment)>0 then
    null;
  elsif pg_catalog.strpos(source,old_fragment)=0 then
    raise exception 'sprint13_5_m15_credit_registry_extension_anchor_missing' using errcode='P0001';
  else
    execute pg_catalog.replace(source,old_fragment,new_fragment);
  end if;
end
$credit_reader_registry_extension$;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_2a_capabilities();
commit;
