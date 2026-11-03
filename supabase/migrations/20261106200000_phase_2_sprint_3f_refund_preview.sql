begin;

-- Sprint 3F adds an Owner-only, read-only plan preview. It calls the same
-- canonical effective-line, effective-tender and checked-credit projections
-- as sale_refund_authorize, and uses its cents rounding and denial rules. The
-- authorization RPC remains the commit-time authority and is not changed.
do $preflight$
begin
  if (select max(version) from supabase_migrations.schema_migrations)<>'20261106190000'
    or not exists(select 1 from supabase_migrations.schema_migrations where version='20261106190000')
    or encode(extensions.digest(pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure),'sha256'),'hex')
      is distinct from '90103d7400ef339e944fd1129130f46607c90d4ca72ebbbc2a075300bf8fbd8f'
    or to_regprocedure('public.sale_refund_authorize(jsonb)') is null
    or to_regprocedure('private.effective_sale_lines(uuid,uuid)') is null
    or to_regprocedure('private.effective_sale_tenders(uuid,uuid)') is null
    or to_regprocedure('private.checked_credit_obligation_ledger(uuid,uuid)') is null then
    raise exception 'sprint_3f_refund_preview_predecessor_mismatch' using errcode='P0001';
  end if;
end
$preflight$;

create function public.owner_sale_refund_preview_v1(p_shop_id uuid,p_sale_id uuid,p_plan jsonb default null)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare sale_row public.sales; line_row record; source_row record; open_auth record;
  revision bigint; max_refund numeric:=0; potential_refund numeric:=0; cash_cap numeric:=0; card_cap numeric:=0; credit_cap numeric:=0;
  customer uuid; obligation uuid; credit_remaining numeric:=0; reserved_credit numeric:=0;
  card_repayment_cap numeric:=0; card_reimbursement_used numeric:=0;
  line_values jsonb:='[]'::jsonb; tender_values jsonb; credit_values jsonb;
  plan_line jsonb; plan_lines jsonb; source_kind text; source_id uuid; source_quantity numeric; effective_quantity numeric; effective_kind text;
  prior_quantity numeric; prior_value numeric; line_value numeric; requested_value numeric:=0;
  p_cash numeric; p_card numeric; p_credit numeric; p_reimb_cash numeric; p_reimb_card numeric; reduction numeric;
  p_ack text; denial text:=null; seen_sources text[]:='{}'::text[]; duplicate_source boolean;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select s.* into sale_row from public.sales s where s.shop_id=p_shop_id and s.id=p_sale_id;
  if sale_row.id is null then
    return jsonb_build_object('contractVersion',1,'asOf',statement_timestamp(),'saleId',null,'saleReference',null,
      'revision','0','eligible',false,'denialReasonCode','sale_not_found','maximumRefundCents','0',
      'potentialAfterReservationReleaseCents','0','lines','[]'::jsonb,
      'tenders',jsonb_build_object('cashCents','0','cardCents','0','creditCents','0'),
      'creditConstraints',jsonb_build_object('obligationExists',false,'remainingAfterRefundReservationsCents','0',
        'reservedReductionCents','0','cardReimbursementCapacityCents','0','policyCode','debt_first_remainder_reimbursement'),
      'authorizationHistory','[]'::jsonb,'existingAuthorization',null,
      'planPreview',case when p_plan is null then null else jsonb_build_object('eligible',false,
        'denialReasonCode','sale_not_found','refundAmountCents','0','expectedRevision',null) end);
  end if;
  revision:=private.sale_amendment_revision(p_shop_id,p_sale_id);

  select a.id,a.current_state,a.expires_at,a.refund_value_cents,a.cash_reversal_cents,
    a.card_reversal_cents,a.credit_reversal_cents into open_auth
  from private.sale_refund_authorizations a where a.shop_id=p_shop_id and a.sale_id=p_sale_id
    and a.current_state in ('authorized','executing','executed')
    and (a.current_state<>'authorized' or a.expires_at>statement_timestamp())
  order by a.authorized_at desc,a.id desc limit 1;

  select coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='cash'),0),
    coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='card'),0),
    coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='credit'),0)
    into cash_cap,card_cap,credit_cap from private.effective_sale_tenders(p_shop_id,p_sale_id) t;

  select o.customer_id,o.id into customer,obligation from public.credit_obligations o
    where o.shop_id=p_shop_id and o.sale_id=p_sale_id and o.source='sale';
  if obligation is not null then
    select coalesce(l.remaining_cents,0) into credit_remaining
    from private.checked_credit_obligation_ledger(p_shop_id,customer) l where l.obligation_id=obligation;
    select coalesce(sum(a.planned_reduction_cents::numeric),0) into reserved_credit
    from private.sale_refund_authorizations a join private.sale_refund_authorization_credit c
      on c.shop_id=a.shop_id and c.authorization_id=a.id
    where c.shop_id=p_shop_id and c.obligation_id=obligation and a.current_state in ('authorized','executing','executed')
      and (a.current_state<>'authorized' or a.expires_at>statement_timestamp());
    credit_remaining:=greatest(credit_remaining-reserved_credit,0);
    select coalesce(sum(a.amount_cents::numeric),0) into card_repayment_cap
    from public.credit_repayment_allocations a join public.credit_repayments r
      on r.shop_id=a.shop_id and r.id=a.repayment_id
    where a.shop_id=p_shop_id and a.customer_id=customer and a.obligation_id=obligation and r.method='card';
    select coalesce(sum(x.reimbursement_cents::numeric),0) into card_reimbursement_used
    from private.sale_refund_payout_reimbursements x where x.shop_id=p_shop_id and x.customer_id=customer
      and x.obligation_id=obligation and x.method='card';
  end if;

  for line_row in
    select e.line_id,e.product_id,e.product_name,e.product_kind,e.unit_code,e.quantity,e.line_total_cents,e.is_replacement,
      src.unit_price_cents,
      coalesce(reversed.all_quantity,0) all_reversed_quantity,
      coalesce(reversed.all_value,0) all_reversed_value,
      coalesce(refunded.refund_quantity,0) refunded_quantity,
      coalesce(reserved.reserved_quantity,0) reserved_quantity
    from private.effective_sale_lines(p_shop_id,p_sale_id) e
    join lateral (
      select l.unit_price_cents from public.sale_lines l where not e.is_replacement
        and l.shop_id=p_shop_id and l.sale_id=p_sale_id and l.id=e.line_id
      union all
      select l.unit_price_cents from public.sale_amendment_lines l where e.is_replacement
        and l.shop_id=p_shop_id and l.sale_id=p_sale_id and l.id=e.line_id and l.line_role='replacement'
    ) src on true
    left join lateral (
      select sum(x.quantity) all_quantity,sum(x.line_total_cents::numeric) all_value
      from public.sale_amendment_lines x where x.shop_id=p_shop_id and x.sale_id=p_sale_id and x.line_role='reversed'
        and ((not e.is_replacement and x.original_sale_line_id=e.line_id)
          or (e.is_replacement and x.original_amendment_line_id=e.line_id))
    ) reversed on true
    left join lateral (
      select sum(x.quantity) refund_quantity from public.sale_amendment_lines x
      join public.sale_amendments a on a.shop_id=x.shop_id and a.id=x.amendment_id
      where x.shop_id=p_shop_id and x.sale_id=p_sale_id and x.line_role='reversed' and a.amendment_kind='refund'
        and ((not e.is_replacement and x.original_sale_line_id=e.line_id)
          or (e.is_replacement and x.original_amendment_line_id=e.line_id))
    ) refunded on true
    left join lateral (
      select sum(l.quantity) reserved_quantity from private.sale_refund_authorization_lines l
      join private.sale_refund_authorizations a on a.shop_id=l.shop_id and a.id=l.authorization_id
      where l.shop_id=p_shop_id and l.sale_id=p_sale_id and a.current_state in ('authorized','executing','executed')
        and (a.current_state<>'authorized' or a.expires_at>statement_timestamp())
        and ((not e.is_replacement and l.original_sale_line_id=e.line_id)
          or (e.is_replacement and l.original_amendment_line_id=e.line_id))
    ) reserved on true
    order by e.product_name,e.line_id
  loop
    -- This is the exact cumulative rounding expression used by
    -- sale_refund_authorize for a quantity equal to the unreserved remainder.
    source_quantity:=greatest(line_row.quantity-line_row.reserved_quantity,0);
    line_value:=floor(((line_row.all_reversed_quantity+source_quantity)*1000*line_row.unit_price_cents+500)/1000)
      -line_row.all_reversed_value;
    max_refund:=max_refund+greatest(line_value,0);
    potential_refund:=potential_refund+greatest(
      floor(((line_row.all_reversed_quantity+line_row.quantity)*1000*line_row.unit_price_cents+500)/1000)
        -line_row.all_reversed_value,0);
    line_values:=line_values||jsonb_build_array(jsonb_build_object(
      'sourceType',case when line_row.is_replacement then 'replacement_line' else 'sale_line' end,
      'sourceLineId',line_row.line_id,'productName',line_row.product_name,'productKind',line_row.product_kind,
      'unitCode',line_row.unit_code,'unitPriceCents',line_row.unit_price_cents::text,
      'originalQuantityThousandths',((line_row.quantity+line_row.all_reversed_quantity)*1000)::bigint::text,
      'refundedQuantityThousandths',(line_row.refunded_quantity*1000)::bigint::text,
      'reservedQuantityThousandths',(line_row.reserved_quantity*1000)::bigint::text,
      'remainingEligibleQuantityThousandths',(source_quantity*1000)::bigint::text,
      'maximumRefundCents',case when open_auth.id is null then greatest(line_value,0)::bigint::text else '0' end,
      'returnDispositions',case when line_row.product_kind='physical'
        then jsonb_build_array('returned_sellable','returned_damaged','returned_expired','not_returned')
        else jsonb_build_array('digital') end));
  end loop;
  tender_values:=jsonb_build_object('cashCents',cash_cap::bigint::text,'cardCents',card_cap::bigint::text,
    'creditCents',credit_cap::bigint::text);
  credit_values:=jsonb_build_object('obligationExists',obligation is not null,
    'remainingAfterRefundReservationsCents',credit_remaining::bigint::text,
    'reservedReductionCents',reserved_credit::bigint::text,
    'cardReimbursementCapacityCents',greatest(card_repayment_cap-card_reimbursement_used,0)::bigint::text,
    'policyCode','debt_first_remainder_reimbursement');

  if p_plan is not null then
    -- Validate the candidate plan with the same payload shape, order, source
    -- projections, amount formula, tender limits and credit policy as the
    -- canonical writer. This is advisory only; authorize rechecks at commit.
    if jsonb_typeof(p_plan)<>'object' or (select count(*) from jsonb_object_keys(p_plan))<>7
      or not(p_plan?'saleId' and p_plan?'expectedRevision' and p_plan?'lines' and p_plan?'tenderInstruction'
        and p_plan?'reimbursementInstruction' and p_plan?'stockEffectAck' and p_plan?'reasonCode')
      or p_plan->>'saleId'<>p_sale_id::text or jsonb_typeof(p_plan->'expectedRevision')<>'number'
      or coalesce(p_plan->>'expectedRevision','') !~ '^(0|[1-9][0-9]{0,18})$'
      or jsonb_typeof(p_plan->'lines')<>'array' or jsonb_array_length(p_plan->'lines') not between 1 and 200
      or jsonb_typeof(p_plan->'tenderInstruction')<>'object'
      or jsonb_typeof(p_plan->'reimbursementInstruction')<>'object'
      or jsonb_typeof(p_plan->'stockEffectAck')<>'string' or p_plan->>'stockEffectAck' not in ('none','defer_to_count')
      or jsonb_typeof(p_plan->'reasonCode')<>'string' or coalesce(p_plan->>'reasonCode','') !~ '^[a-z][a-z0-9_]{0,63}$'
      or (select count(*) from jsonb_object_keys(p_plan->'tenderInstruction'))<>3
      or not(p_plan->'tenderInstruction'?'cashReversalCents' and p_plan->'tenderInstruction'?'cardReversalCents'
        and p_plan->'tenderInstruction'?'creditReversalCents')
      or (select count(*) from jsonb_object_keys(p_plan->'reimbursementInstruction'))<>2
      or not(p_plan->'reimbursementInstruction'?'cashCents' and p_plan->'reimbursementInstruction'?'cardCents')
      or exists(select 1 from jsonb_each(p_plan->'tenderInstruction') x where jsonb_typeof(x.value)<>'string'
        or x.value#>>'{}' !~ '^(0|[1-9][0-9]{0,18})$')
      or exists(select 1 from jsonb_each(p_plan->'reimbursementInstruction') x where jsonb_typeof(x.value)<>'string'
        or x.value#>>'{}' !~ '^(0|[1-9][0-9]{0,18})$') then
      denial:='invalid_payload';
    elsif (p_plan->>'expectedRevision')::numeric>9223372036854775806::numeric then denial:='invalid_payload';
    elsif (p_plan->>'expectedRevision')::bigint<>revision then denial:='sale_revision_conflict';
    elsif open_auth.id is not null then denial:='refund_authorization_open';
    else
      p_cash:=(p_plan->'tenderInstruction'->>'cashReversalCents')::numeric;
      p_card:=(p_plan->'tenderInstruction'->>'cardReversalCents')::numeric;
      p_credit:=(p_plan->'tenderInstruction'->>'creditReversalCents')::numeric;
      p_reimb_cash:=(p_plan->'reimbursementInstruction'->>'cashCents')::numeric;
      p_reimb_card:=(p_plan->'reimbursementInstruction'->>'cardCents')::numeric;
      if greatest(p_cash,p_card,p_credit,p_reimb_cash,p_reimb_card)>9223372036854775807::numeric then
        denial:='amount_out_of_range';
      end if;
      plan_lines:=p_plan->'lines';
      for plan_line in select value from jsonb_array_elements(plan_lines) x(value) loop
        if denial is not null then exit; end if;
        if jsonb_typeof(plan_line)<>'object' or (select count(*) from jsonb_object_keys(plan_line))<>4
          or not(plan_line?'sourceType' and plan_line?'sourceLineId' and plan_line?'reverseQuantityThousandths' and plan_line?'returnDisposition')
          or jsonb_typeof(plan_line->'sourceType')<>'string' or jsonb_typeof(plan_line->'sourceLineId')<>'string'
          or plan_line->>'sourceType' not in ('sale_line','replacement_line') or not private.inventory_uuid(plan_line->>'sourceLineId')
          or jsonb_typeof(plan_line->'reverseQuantityThousandths')<>'string'
          or coalesce(plan_line->>'reverseQuantityThousandths','') !~ '^[1-9][0-9]{0,13}$'
          or jsonb_typeof(plan_line->'returnDisposition')<>'string'
          or plan_line->>'returnDisposition' not in ('returned_sellable','returned_damaged','returned_expired','not_returned','digital') then
          denial:='invalid_payload'; exit;
        end if;
        source_kind:=plan_line->>'sourceType'; source_id:=(plan_line->>'sourceLineId')::uuid;
        duplicate_source:=(source_kind||':'||source_id::text)=any(seen_sources);
        if duplicate_source then denial:='refund_duplicate_source_line'; exit; end if;
        seen_sources:=array_append(seen_sources,source_kind||':'||source_id::text);
        source_quantity:=(plan_line->>'reverseQuantityThousandths')::numeric/1000;
        select e.product_kind into effective_kind from private.effective_sale_lines(p_shop_id,p_sale_id) e
        where e.line_id=source_id and e.is_replacement=(source_kind='replacement_line');
        if not found then denial:='refund_line_not_effective'; exit; end if;
        select e.quantity into effective_quantity from private.effective_sale_lines(p_shop_id,p_sale_id) e
        where e.line_id=source_id and e.is_replacement=(source_kind='replacement_line');
        if effective_quantity is null or source_quantity>effective_quantity then
          denial:='refund_line_not_effective'; exit; end if;
        if source_kind='sale_line' then
          select l.product_kind,l.unit_price_cents into source_row from public.sale_lines l
          where l.shop_id=p_shop_id and l.sale_id=p_sale_id and l.id=source_id;
          select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_quantity,prior_value
          from public.sale_amendment_lines l where l.shop_id=p_shop_id and l.sale_id=p_sale_id
            and l.line_role='reversed' and l.original_sale_line_id=source_id;
        else
          select l.product_kind,l.unit_price_cents into source_row from public.sale_amendment_lines l
          where l.shop_id=p_shop_id and l.sale_id=p_sale_id and l.id=source_id and l.line_role='replacement';
          select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_quantity,prior_value
          from public.sale_amendment_lines l where l.shop_id=p_shop_id and l.sale_id=p_sale_id
            and l.line_role='reversed' and l.original_amendment_line_id=source_id;
        end if;
        if source_row.product_kind is null or source_row.product_kind is distinct from effective_kind
          or (source_row.product_kind='physical' and plan_line->>'returnDisposition'='digital')
          or (source_row.product_kind<>'physical' and plan_line->>'returnDisposition'<>'digital') then denial:='refund_line_invalid'; exit; end if;
        line_value:=floor(((prior_quantity+source_quantity)*1000*source_row.unit_price_cents+500)/1000)-prior_value;
        if line_value<0 or line_value>9223372036854775807::numeric then denial:='refund_line_amount_invalid'; exit; end if;
        requested_value:=requested_value+line_value;
      end loop;
      if denial is null then
        if cash_cap<0 or card_cap<0 or credit_cap<0 then denial:='sale_financial_state_invalid';
        elsif p_cash>cash_cap or p_card>card_cap or p_credit>credit_cap
          or p_cash+p_card+p_credit<>requested_value then denial:='refund_tender_allocation_invalid'; end if;
      end if;
      if denial is null and p_credit>0 and obligation is null then denial:='credit_obligation_not_found'; end if;
      reduction:=least(p_credit,credit_remaining);
      if denial is null and p_credit<least(requested_value,credit_remaining) then denial:='debt_first_violation'; end if;
      if denial is null and (p_reimb_cash+p_reimb_card<>p_credit-reduction
          or p_reimb_card>greatest(card_repayment_cap-card_reimbursement_used,0)) then denial:='credit_reimbursement_invalid'; end if;
      p_ack:=p_plan->>'stockEffectAck';
      if denial is null and (p_cash+p_card+p_reimb_cash+p_reimb_card)>0 and p_ack<>'defer_to_count'
        and exists(select 1 from jsonb_array_elements(plan_lines) x
          join lateral private.effective_sale_lines(p_shop_id,p_sale_id) e on e.line_id=(x.value->>'sourceLineId')::uuid
            and e.is_replacement=(x.value->>'sourceType'='replacement_line')
          where x.value->>'returnDisposition'='returned_sellable' and e.product_kind='physical') then
        denial:='stock_effect_ack_required';
      end if;
    end if;
  end if;

  if cash_cap>=0 and card_cap>=0 and credit_cap>=0 then
    max_refund:=least(max_refund,cash_cap+card_cap+case when obligation is null then 0 else credit_cap end);
    potential_refund:=least(potential_refund,cash_cap+card_cap+case when obligation is null then 0 else credit_cap end);
  else max_refund:=0;
    potential_refund:=0;
  end if;
  return jsonb_build_object('contractVersion',1,'asOf',statement_timestamp(),'saleId',sale_row.id,'saleReference',sale_row.id::text,
    'revision',revision::text,'eligible',open_auth.id is null and max_refund>0,
    'denialReasonCode',case when cash_cap<0 or card_cap<0 or credit_cap<0 then 'sale_financial_state_invalid'
      when open_auth.id is not null then 'refund_authorization_open'
      when max_refund<=0 then 'refund_line_not_effective' else null end,
    'maximumRefundCents',case when open_auth.id is null then max_refund::bigint::text else '0' end,
    'potentialAfterReservationReleaseCents',potential_refund::bigint::text,'lines',line_values,'tenders',tender_values,
    'creditConstraints',credit_values,
    'authorizationHistory',coalesce((select jsonb_agg(jsonb_build_object(
      'authorizationId',a.id,'operationId',a.operation_id,'state',a.current_state,
      'authorizedAt',a.authorized_at,'expiresAt',a.expires_at,'refundAmountCents',a.refund_value_cents::text)
      order by a.authorized_at desc,a.id desc) from (
        select h.* from private.sale_refund_authorizations h
        where h.shop_id=p_shop_id and h.sale_id=p_sale_id
        order by h.authorized_at desc,h.id desc limit 100
      ) a),'[]'::jsonb),
    'existingAuthorization',case when open_auth.id is null then null else jsonb_build_object(
      'authorizationId',open_auth.id,'state',open_auth.current_state,'expiresAt',open_auth.expires_at,
      'refundAmountCents',open_auth.refund_value_cents::text,
      'cashAmountCents',open_auth.cash_reversal_cents::text,'cardAmountCents',open_auth.card_reversal_cents::text,
      'creditAmountCents',open_auth.credit_reversal_cents::text,
      'cancelPermitted',open_auth.current_state='authorized' and not exists(select 1
        from private.sale_refund_attempts x where x.shop_id=p_shop_id and x.authorization_id=open_auth.id
          and x.outcome in ('unresolved','executed')),
      'finalizePermitted',open_auth.current_state='executed' and not exists(select 1
        from private.sale_refund_attempts x where x.shop_id=p_shop_id and x.authorization_id=open_auth.id
          and x.outcome='unresolved') and not exists(select 1
        from private.sale_refund_authorization_legs l where l.shop_id=p_shop_id and l.authorization_id=open_auth.id
          and (select count(*) from private.sale_refund_attempts x where x.shop_id=l.shop_id
            and x.authorization_id=l.authorization_id and x.method=l.method and x.outcome='executed')<>1),
      'legs',coalesce((select jsonb_agg(jsonb_build_object('method',l.method,
        'amountCents',l.amount_cents::text,'tenderCents',l.tender_reversal_cents::text,
        'reimbursementCents',l.reimbursement_cents::text) order by case l.method when 'card' then 1 else 2 end)
        from private.sale_refund_authorization_legs l where l.shop_id=p_shop_id and l.authorization_id=open_auth.id),'[]'::jsonb),
      'attempts',coalesce((select jsonb_agg(jsonb_build_object('attemptId',x.id,'method',x.method,
        'outcome',x.outcome,'executionSessionId',x.execution_session_id,'startedAt',x.started_at)
        order by x.started_at,x.id) from private.sale_refund_attempts x
        where x.shop_id=p_shop_id and x.authorization_id=open_auth.id),'[]'::jsonb),
      'reservedLines',coalesce((select jsonb_agg(jsonb_build_object(
        'sourceType',case when l.source_type='sale_line' then 'sale_line' else 'replacement_line' end,
        'sourceLineId',coalesce(l.original_sale_line_id,l.original_amendment_line_id),
        'quantityThousandths',(l.quantity*1000)::bigint::text,'amountCents',l.planned_value_cents::text)
        order by l.line_number) from private.sale_refund_authorization_lines l
        where l.shop_id=p_shop_id and l.authorization_id=open_auth.id),'[]'::jsonb)) end,
    'planPreview',case when p_plan is null then null else jsonb_build_object('eligible',denial is null,
      'denialReasonCode',denial,'refundAmountCents',requested_value::bigint::text,
      'expectedRevision',p_plan->>'expectedRevision') end);
end
$function$;

alter function public.owner_sale_refund_preview_v1(uuid,uuid,jsonb) owner to postgres;
revoke all on function public.owner_sale_refund_preview_v1(uuid,uuid,jsonb) from public,anon,service_role;
grant execute on function public.owner_sale_refund_preview_v1(uuid,uuid,jsonb) to authenticated;

-- Register the read explicitly with both financial-consumer registries. Its
-- credit query uses the checked obligation ledger and the same refund writer
-- reservation/reimbursement constraints; the RPC returns no customer PII.
insert into private.refund_consumer_registry(consumer_signature,classification)
values ('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)','financial_reader')
on conflict(consumer_signature) do update set classification=excluded.classification;
-- owner_cash_summary_v2 delegates to owner_cash_summary, which consumes refund
-- completion and payout evidence. Keep its exact discovered identity covered by
-- the reader registry before the inherited assertion runs.
insert into private.refund_consumer_registry(consumer_signature,classification)
values ('public.owner_cash_summary_v2(uuid)','financial_reader')
on conflict(consumer_signature) do update set classification=excluded.classification;
insert into private.credit_consumer_registry(consumer_signature,classification)
values ('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)','approved_direct_source_exception')
on conflict(consumer_signature) do update set classification=excluded.classification;

do $credit_manifest_repin$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:=$anchor$        "public.owner_activity_page(uuid,integer,jsonb)":"session_activity"$anchor$;
  replacement:=anchor||E',\n        "public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)":"approved_direct_source_exception"';
  if encode(extensions.digest(source,'sha256'),'hex')<>'90103d7400ef339e944fd1129130f46607c90d4ca72ebbbc2a075300bf8fbd8f'
    or pg_catalog.strpos(source,anchor)=0
    or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))<>pg_catalog.length(anchor) then
    raise exception 'sprint_3f_credit_manifest_predecessor_or_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  execute source;
  if (select p.proowner from pg_catalog.pg_proc p where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure)
      is distinct from 'postgres'::regrole::oid
    or not (select p.prosecdef and p.proconfig @> array['search_path=""'] from pg_catalog.pg_proc p
      where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure)
    or (select jsonb_object_agg(consumer_signature,classification) from private.credit_consumer_registry)
      ->>'public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)' is distinct from 'approved_direct_source_exception' then
    raise exception 'sprint_3f_credit_manifest_postcondition_failed' using errcode='P0001';
  end if;
end
$credit_manifest_repin$;

do $postconditions$
begin
  if not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure
      and p.prosecdef and p.provolatile='s' and p.proconfig @> array['search_path=""']
      and p.proowner='postgres'::regrole::oid
      and has_function_privilege('authenticated',p.oid,'EXECUTE')
      and not has_function_privilege('anon',p.oid,'EXECUTE')
      and not has_function_privilege('service_role',p.oid,'EXECUTE')
      and position('private.require_owner_dashboard(p_shop_id)' in p.prosrc)>0)
    or (select count(*) from private.refund_catalog_consumer_discovery()
      where consumer_signature='public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)')<>1 then
    raise exception 'sprint_3f_refund_preview_authority_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_refund_consumer_registry();
  perform private.assert_sprint13_2a_capabilities();
  perform private.assert_sprint13_2b_capabilities();
  perform private.assert_sprint13c_capabilities();
end
$postconditions$;

commit;
