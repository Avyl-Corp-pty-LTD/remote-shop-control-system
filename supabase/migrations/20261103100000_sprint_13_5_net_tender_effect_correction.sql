begin;

-- M-05/R1 uses all signed canonical amendment tender effects (refund only after completion);
-- R7 separately corroborates payout and credit-reduction consequences.
create or replace function public.owner_report_sales_v1(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare p record; original_gross numeric; correction_effect numeric; refund_principal numeric;
  transaction_count bigint; refunded_count bigint; cash_effect numeric; card_effect numeric;
  credit_effect numeric; unallocated numeric; line_original numeric; line_corrections numeric;
  tender_original numeric; correction_tenders numeric; refund_payouts numeric; refund_credit_reductions numeric;
  quality text:='GOOD'; r1_status text:='PASS'; r7_status text:='PASS';
begin
  perform private.require_owner_dashboard(p_shop_id);
  select * into p from private.owner_report_period_v1(p_shop_id,p_period,p_anchor_date);
  if p.period_status='NO_SESSIONS_IN_PERIOD' then
    return jsonb_build_object('definitionVersion',1,'report','sales','period',jsonb_build_object(
      'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
      'sessionCount',0,'sessions',p.sessions),'asOf',p.as_of,'status','NO_SESSIONS_IN_PERIOD',
      'quality','UNKNOWN','assumptions',jsonb_build_array('SESSION_OPENING_BUSINESS_DATE'),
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
  amendment_tender as (
    select coalesce(sum(t.amount_cents::numeric*t.direction) filter(where t.tender_type='cash'),0) cash,
      coalesce(sum(t.amount_cents::numeric*t.direction) filter(where t.tender_type='card'),0) card,
      coalesce(sum(t.amount_cents::numeric*t.direction) filter(where t.tender_type='credit'),0) credit
    from public.sale_amendments a join chosen c on c.id=a.event_session_id
    join public.sale_amendment_tenders t on t.shop_id=a.shop_id and t.amendment_id=a.id
    where a.shop_id=p_shop_id and (a.amendment_kind='correction' or (a.amendment_kind='refund'
      and exists(select 1 from private.sale_refund_completions completed where completed.shop_id=a.shop_id and completed.amendment_id=a.id)))
  ),
  legacy as (
    select coalesce(sum((s.total_cents::numeric-coalesce(pay.paid,0))) filter(where o.payload_version=1),0) amount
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
  from corrections c cross join refunds r cross join original_payments op cross join amendment_tender ct
    cross join legacy lg cross join line_checks lc;

  if refund_principal<>refund_payouts+refund_credit_reductions or exists(
      select 1 from private.sale_refund_completions c
      join private.sale_refund_authorizations a on a.shop_id=c.shop_id and a.id=c.authorization_id
      left join lateral (select coalesce(sum(l.line_total_cents::numeric),0) value
        from public.sale_amendment_lines l where l.shop_id=c.shop_id and l.amendment_id=c.amendment_id and l.line_role='reversed') lines on true
      left join lateral (select coalesce(sum(x.amount_cents::numeric),0) value from private.sale_refund_payouts x
        where x.shop_id=c.shop_id and x.authorization_id=c.authorization_id) payouts on true
      left join lateral (select coalesce(sum(x.amount_cents::numeric),0) value from private.credit_obligation_reductions x
        where x.shop_id=c.shop_id and x.sale_amendment_id=c.amendment_id) reductions on true
      where c.shop_id=p_shop_id and exists(select 1 from jsonb_array_elements(p.sessions) q
        where (q->>'sessionId')::uuid=c.event_session_id)
        and (a.refund_value_cents::numeric<>lines.value or payouts.value+reductions.value<>a.refund_value_cents::numeric
          or reductions.value<>a.planned_reduction_cents::numeric
          or payouts.value<>a.cash_reversal_cents::numeric+a.card_reversal_cents::numeric+a.reimb_cash_cents::numeric+a.reimb_card_cents::numeric)) then
    r7_status:='MISMATCH';
  end if;
  if original_gross<>line_original or correction_effect<>line_corrections
    or unallocated<0
    or tender_original+correction_tenders+unallocated<>original_gross+correction_effect-refund_principal then
    r1_status:='MISMATCH';
  end if;
  if r1_status<>'PASS' or r7_status<>'PASS' then quality:='NEEDS_ATTENTION';
  elsif p.period_status='IN_PROGRESS' then quality:='INCOMPLETE'; end if;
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
    'reconciliation',jsonb_build_object('R1',r1_status,'R7',r7_status,
      'lineOriginalGrossCents',line_original::text,'lineCorrectionEffectsCents',line_corrections::text,
      'originalTenderCents',tender_original::text,'signedAmendmentTenderEffectsCents',correction_tenders::text,
      'legacyRemainderCents',unallocated::text,'R7CompletedRefundPrincipalCents',refund_principal::text,
      'R7PayoutEvidenceCents',refund_payouts::text,'R7CreditReductionCents',refund_credit_reductions::text));
end
$function$;
revoke all on function public.owner_report_sales_v1(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_sales_v1(uuid,text,date) to authenticated;
commit;
