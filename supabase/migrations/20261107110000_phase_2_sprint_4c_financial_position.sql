begin;

create or replace function public.owner_financial_position_v1(p_shop_id uuid, p_as_of_business_date date)
returns jsonb
language plpgsql stable security definer
set search_path=''
set statement_timeout='10s'
as $function$
declare
  today_local date := (statement_timestamp() at time zone 'Africa/Johannesburg')::date;
  snapshot_at timestamptz := statement_timestamp();
  cash_receipts numeric;
  cash_outflows numeric;
  cash_count_cents bigint;
  cash_count_expected bigint;
  cash_count_variance bigint;
  cash_counted_at timestamptz;
  v_cash_count_id uuid;
  cash_count_session uuid;
  cash_count_review_status text := 'NOT_COUNTED';
  cash_handed_over numeric := 0;
  cash_unreviewed_custody numeric := 0;
  cash_count_confirmed boolean := false;
  receivable_cents numeric;
  open_obligations bigint;
  customer_count bigint;
  receivable_integrity boolean := true;
  receivable_unsupported_correction boolean := false;
  receivable_legacy_cutoff_gap boolean := false;
  inventory_classification text := 'UNAVAILABLE';
  inventory_total_cents text;
  inventory_known_cents text;
  uncosted_products bigint;
  inventory_integrity boolean := true;
  inventory_has_unknown boolean := false;
  inventory_has_stock boolean := false;
  costing_activation_date date;
  inventory_sources text[] := array[
    'public.inventory_movements','private.inventory_cost_entries',
    'private.inventory_costing_opening_declarations','private.inventory_costing_activations'
  ];
  inventory_reasons text[] := array[]::text[];
  complete_classification text;
  completeness_reasons text[] := array[]::text[];
  cash_classification text;
  cash_reasons text[] := array[]::text[];
  receivable_classification text;
  receivable_reasons text[] := array[]::text[];
  result jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_as_of_business_date is null or p_as_of_business_date > today_local then
    raise exception 'invalid_as_of_date' using errcode='22023';
  end if;

  -- Business-date membership comes from the owning session, preserving sessions
  -- that opened before midnight and remained active after midnight.
  select coalesce(sum(m.amount_cents::numeric) filter(where m.direction='in'),0),
         coalesce(sum(m.amount_cents::numeric) filter(where m.direction='out'),0)
    into cash_receipts,cash_outflows
    from public.cash_movements m
    join public.shop_sessions s on s.shop_id=m.shop_id and s.id=m.shop_session_id
   where m.shop_id=p_shop_id and s.business_date<=p_as_of_business_date;

  -- A session closing count is a physical till count. Opening floats and
  -- movement totals are never presented as physical cash on hand.
  select cc.counted_cents,cc.expected_cents,cc.variance_cents,cc.recorded_at,cc.id,s.id
    into cash_count_cents,cash_count_expected,cash_count_variance,cash_counted_at,v_cash_count_id,cash_count_session
    from public.shop_sessions s
    join public.shop_session_closes cl on cl.shop_id=s.shop_id and cl.session_id=s.id
      and cl.mode='normal' and cl.cash_status='satisfied' and cl.cash_count_id is not null
    join public.cash_counts cc on cc.shop_id=cl.shop_id and cc.id=cl.cash_count_id
      and cc.shop_session_id=s.id and cc.closing_attempt_seq=cl.closing_attempt_seq
    where s.shop_id=p_shop_id and s.business_date<=p_as_of_business_date
      and s.state='closed'
      and cc.recorded_at < ((p_as_of_business_date+1)::timestamp at time zone 'Africa/Johannesburg')
      and not exists(select 1 from public.cash_counts successor
        where successor.shop_id=cc.shop_id and successor.supersedes_count_id=cc.id)
      and not exists(select 1 from public.shop_sessions later
        where later.shop_id=s.shop_id and later.business_date<=p_as_of_business_date
          and (later.business_date,later.opened_at,later.id)>(s.business_date,s.opened_at,s.id))
    limit 1;
  cash_count_confirmed := found;
  if cash_count_confirmed then
    cash_count_review_status := case when cash_count_variance=0 then 'NOT_APPLICABLE'
      else coalesce((select case review.disposition when 'REVIEWED' then 'CLOSED' when 'REOPENED' then 'OPEN' end
        from public.owner_cash_variance_reviews review
        where review.shop_id=p_shop_id and review.cash_count_id=v_cash_count_id
          and review.recorded_at < ((p_as_of_business_date+1)::timestamp at time zone 'Africa/Johannesburg')
        order by review.revision desc limit 1),'OPEN') end;
  end if;
  if not cash_count_confirmed then
    cash_reasons := array_append(cash_reasons,'No normal, verified closing cash count exists for the latest session on or before the selected business date.');
  elsif cash_count_review_status='OPEN' then
    cash_reasons := array_append(cash_reasons,'The latest verified cash count has an unreconciled variance.');
  end if;
  cash_classification := case when cash_count_confirmed and cash_count_review_status<>'OPEN'
    then 'CONFIRMED' else 'INCOMPLETE' end;

  select coalesce(sum(d.amount_cents::numeric),0),
    coalesce(sum(d.amount_cents::numeric) filter(where not exists(
      select 1 from public.cash_deposit_events reviewed
       where reviewed.shop_id=d.shop_id and reviewed.request_id=d.custody_request_id
         and reviewed.event_type='OWNER_REVIEWED'
         and reviewed.recorded_at < ((p_as_of_business_date+1)::timestamp at time zone 'Africa/Johannesburg'))),0)
    into cash_handed_over,cash_unreviewed_custody
    from public.bank_deposits d
    join public.cash_deposit_requests r on r.shop_id=d.shop_id and r.request_id=d.custody_request_id
      and r.shop_session_id=d.shop_session_id and r.amount_cents=d.amount_cents
    join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id
    join public.cash_deposit_events handed on handed.shop_id=d.shop_id and handed.request_id=d.custody_request_id
      and handed.event_type='HANDED_OVER' and handed.amount_cents=d.amount_cents
      and handed.custodian_user_id=d.custodian_user_id and handed.actor_user_id=d.handed_over_by
      and handed.recorded_at < ((p_as_of_business_date+1)::timestamp at time zone 'Africa/Johannesburg')
   where d.shop_id=p_shop_id and d.custody_request_id is not null
     and s.business_date<=p_as_of_business_date
     and d.handed_over_at < ((p_as_of_business_date+1)::timestamp at time zone 'Africa/Johannesburg');

  -- Receivables are reconstructed from immutable obligations, allocated
  -- repayments and accepted refund reductions. Each event follows its
  -- session's business_date; repayment principal is a reduction, never revenue.
  with obligations as (
    select o.shop_id,o.customer_id,o.id,o.original_cents::numeric amount
      from public.credit_obligations o
      left join public.operations op on op.shop_id=o.shop_id and op.operation_id=o.operation_id
      left join public.shop_sessions s on s.shop_id=op.shop_id and s.id=op.shop_session_id
     where o.shop_id=p_shop_id and ((o.source='legacy' and o.recorded_at < ((p_as_of_business_date+1)::timestamp at time zone 'Africa/Johannesburg'))
       or (o.source='sale' and s.business_date<=p_as_of_business_date))
  ), paid as (
    select a.shop_id,a.obligation_id,sum(a.amount_cents::numeric) amount
      from public.credit_repayment_allocations a
      join public.credit_repayments r on r.shop_id=a.shop_id and r.id=a.repayment_id
      join public.shop_sessions s on s.shop_id=r.shop_id and s.id=r.shop_session_id
     where a.shop_id=p_shop_id and s.business_date<=p_as_of_business_date
     group by a.shop_id,a.obligation_id
  ), reduced as (
    select x.shop_id,x.obligation_id,sum(x.amount_cents::numeric) amount
      from private.credit_obligation_reductions x
      join public.sale_amendments a on a.shop_id=x.shop_id and a.id=x.sale_amendment_id
      join public.shop_sessions s on s.shop_id=a.shop_id and s.id=a.event_session_id
     where x.shop_id=p_shop_id and s.business_date<=p_as_of_business_date
     group by x.shop_id,x.obligation_id
  ), balances as (
    select o.customer_id,o.id,o.amount-coalesce(p.amount,0)-coalesce(r.amount,0) remaining
      from obligations o left join paid p on p.shop_id=o.shop_id and p.obligation_id=o.id
      left join reduced r on r.shop_id=o.shop_id and r.obligation_id=o.id
  )
  select coalesce(sum(remaining),0),count(*) filter(where remaining>0),
         count(distinct customer_id) filter(where remaining>0),
         coalesce(bool_and(remaining>=0),true)
    into receivable_cents,open_obligations,customer_count,receivable_integrity
    from balances;
  select exists(
    select 1 from public.sale_amendments a
    join public.shop_sessions s on s.shop_id=a.shop_id and s.id=a.event_session_id
    join public.sale_amendment_tenders t on t.shop_id=a.shop_id and t.amendment_id=a.id
    where a.shop_id=p_shop_id and a.amendment_kind='correction'
      and t.tender_type='credit' and s.business_date<=p_as_of_business_date
  ) into receivable_unsupported_correction;
  select exists(select 1 from public.credit_obligations o where o.shop_id=p_shop_id
    and o.source='legacy' and (o.issued_on is null or o.issued_on<=p_as_of_business_date)
    and o.recorded_at >= ((p_as_of_business_date+1)::timestamp at time zone 'Africa/Johannesburg'))
    into receivable_legacy_cutoff_gap;
  receivable_integrity := receivable_integrity and not receivable_unsupported_correction and not receivable_legacy_cutoff_gap;
  receivable_classification := case when receivable_integrity then 'CONFIRMED' else 'INCOMPLETE' end;
  if not receivable_integrity then
    receivable_cents := null;
    receivable_reasons := array_append(receivable_reasons,'The reconstructed credit balance is incomplete or failed its integrity checks; the total is withheld.');
    if receivable_unsupported_correction then
      receivable_reasons := array_append(receivable_reasons,'A credit-tender sale correction is recorded but is not represented by an obligation adjustment ledger; the receivable total is withheld.');
    end if;
    if receivable_legacy_cutoff_gap then
      receivable_reasons := array_append(receivable_reasons,'A legacy balance with an effective date on or before the selected date was recorded later, so the earlier balance cannot be reconstructed.');
    end if;
  end if;

  -- Historical quantity and cost state are reconstructed from immutable
  -- movement/cost ledgers through each source session's business date. The
  -- opening declaration is effective only from the costing activation date.
  select s.business_date into costing_activation_date
    from private.inventory_costing_activations a
    join public.operations op on op.shop_id=a.shop_id and op.operation_id=a.operation_id
    join public.shop_sessions s on s.shop_id=op.shop_id and s.id=op.shop_session_id
   where a.shop_id=p_shop_id and s.business_date<=p_as_of_business_date;
  with stock as (
    select m.product_id,sum(m.quantity_delta*1000) stock_milli
      from public.inventory_movements m join public.shop_sessions s
        on s.shop_id=m.shop_id and s.id=m.shop_session_id
     where m.shop_id=p_shop_id and s.business_date<=p_as_of_business_date
     group by m.product_id
  ), entries as (
    select e.product_id,
      sum(e.costed_quantity_numerator*1000/e.costed_quantity_denominator) costed_milli,
      sum(e.uncosted_quantity_numerator*1000/e.uncosted_quantity_denominator) uncosted_milli,
      sum(coalesce(e.value_minor_numerator*1000000/e.value_minor_denominator,0)) value_subminor,
      bool_and(e.cost_state in ('KNOWN','UNKNOWN','PARTIAL')
        and mod(e.costed_quantity_numerator*1000,e.costed_quantity_denominator)=0
        and mod(e.uncosted_quantity_numerator*1000,e.uncosted_quantity_denominator)=0
        and (e.value_minor_numerator is null or mod(e.value_minor_numerator*1000000,e.value_minor_denominator)=0)) valid
      from private.inventory_cost_entries e join public.shop_sessions s
        on s.shop_id=e.shop_id and s.id=e.shop_session_id
     where e.shop_id=p_shop_id and e.entry_purpose in ('inventory_movement','cost_adjustment')
       and s.business_date<=p_as_of_business_date and costing_activation_date is not null
     group by e.product_id
  ), openings as (
    select d.product_id,
      sum(case when d.cost_state='KNOWN' then d.quantity_milli else 0 end) costed_milli,
      sum(case when d.cost_state='UNKNOWN' then d.quantity_milli else 0 end) uncosted_milli,
      sum(coalesce(d.value_subminor,0)) value_subminor,
      bool_and(d.quantity_milli>=0 and d.quantity_milli=trunc(d.quantity_milli)
        and (d.cost_state='UNKNOWN' or (d.cost_state='KNOWN' and d.value_subminor>=0
          and d.value_subminor=trunc(d.value_subminor)))) valid
      from private.inventory_costing_opening_declarations d
     where d.shop_id=p_shop_id and costing_activation_date is not null
     group by d.product_id
  ), ids as (
    select product_id from stock union select product_id from entries union select product_id from openings
  ), positions as (
    select ids.product_id,coalesce(st.stock_milli,0) stock_milli,
      coalesce(e.costed_milli,0)+coalesce(o.costed_milli,0) costed_milli,
      coalesce(e.uncosted_milli,0)+coalesce(o.uncosted_milli,0) uncosted_milli,
      coalesce(e.value_subminor,0)+coalesce(o.value_subminor,0) value_subminor,
      coalesce(e.valid,true) and coalesce(o.valid,true) valid
      from ids left join stock st using(product_id) left join entries e using(product_id)
        left join openings o using(product_id)
  )
  select coalesce(bool_or(stock_milli<>0),false),
    coalesce(bool_or(uncosted_milli<>0),false),
    count(*) filter(where uncosted_milli<>0),
    coalesce(bool_and(valid and stock_milli>=0 and costed_milli>=0 and uncosted_milli>=0
      and costed_milli+uncosted_milli=stock_milli
      and (costed_milli<>0 or value_subminor=0)
      and value_subminor>=0),true),
    case when bool_or(costed_milli<>0) and bool_and(valid and stock_milli>=0
      and costed_milli>=0 and uncosted_milli>=0 and costed_milli+uncosted_milli=stock_milli
      and (costed_milli<>0 or value_subminor=0) and value_subminor>=0)
      then private.cost_round_half_even(sum(value_subminor),1000000)::text else null end
    into inventory_has_stock,inventory_has_unknown,uncosted_products,inventory_integrity,inventory_known_cents
    from positions;
  inventory_integrity := inventory_integrity and not exists(
    select 1 from public.inventory_movements m join public.shop_sessions s
      on s.shop_id=m.shop_id and s.id=m.shop_session_id
     where m.shop_id=p_shop_id and s.business_date<=p_as_of_business_date
       and m.ledger_seq_basis='legacy_unsequenced');

  if inventory_has_stock and costing_activation_date is null then
    inventory_classification := 'UNAVAILABLE'; inventory_known_cents := null;
    inventory_reasons := array_append(inventory_reasons,'Physical stock exists before a costing activation effective on or before the selected date; carrying value is unknown.');
  elsif not inventory_integrity then
    inventory_classification := 'INCOMPLETE';
    inventory_total_cents := null; inventory_known_cents := null;
    inventory_reasons := array_append(inventory_reasons,'Historical quantity, cost coverage, or exact cost-entry reconciliation failed; the inventory total is withheld.');
  elsif not inventory_has_stock then
    inventory_classification := 'CONFIRMED';
    inventory_total_cents := '0'; inventory_known_cents := '0'; uncosted_products := 0;
  elsif inventory_has_unknown then
    inventory_classification := 'INCOMPLETE'; inventory_total_cents := null;
    inventory_reasons := array_append(inventory_reasons,'Some remaining stock has unknown unit cost; the known-cost subtotal is not a complete valuation.');
  else
    inventory_classification := 'CONFIRMED';
    inventory_total_cents := coalesce(inventory_known_cents,'0');
  end if;

  if cash_classification='INCOMPLETE' then
    completeness_reasons := array_append(completeness_reasons,'Physical cash on hand is not confirmed by a closing count.');
  end if;
  if receivable_classification='INCOMPLETE' then
    completeness_reasons := completeness_reasons || receivable_reasons;
  end if;
  if inventory_classification<>'CONFIRMED' then
    completeness_reasons := completeness_reasons || inventory_reasons;
  end if;
  completeness_reasons := array_append(completeness_reasons,'Shop obligations are not comprehensively recorded in an authoritative payable ledger.');
  -- Recorded obligations are not comprehensive in the current schema, so an
  -- overall confirmed or merely incomplete financial position is not honest.
  complete_classification := 'UNAVAILABLE';

  result := jsonb_build_object(
    'contractVersion',1,'report','owner_financial_position_v1','shopId',p_shop_id::text,
    'asOfBusinessDate',p_as_of_business_date,'timezone','Africa/Johannesburg','currency','ZAR',
    'snapshotAt',snapshot_at,
    'completeness',jsonb_build_object('classification',complete_classification,'reasons',to_jsonb(completeness_reasons)),
    'cash',jsonb_build_object('classification',cash_classification,'reasons',to_jsonb(cash_reasons),
      'sources',jsonb_build_array('public.cash_movements','public.shop_sessions','public.shop_session_closes','public.cash_counts','public.owner_cash_variance_reviews'),
      'recordedReceiptsCents',cash_receipts::text,'recordedOutflowsCents',cash_outflows::text,
      'recordedNetMovementCents',(cash_receipts-cash_outflows)::text,
      'handedOverToCustodyCents',cash_handed_over::text,'unreviewedCustodyCents',cash_unreviewed_custody::text,
      'physicalCashOnHandCents',case when cash_count_confirmed then cash_count_cents::text else null end,
      'verifiedCountExpectedCents',case when cash_count_confirmed then cash_count_expected::text else null end,
      'verifiedCountVarianceCents',case when cash_count_confirmed then cash_count_variance::text else null end,
      'verifiedCountReviewStatus',cash_count_review_status,
      'verifiedCountAt',case when cash_count_confirmed then cash_counted_at else null end),
    'customerReceivables',jsonb_build_object('classification',receivable_classification,
      'reasons',to_jsonb(receivable_reasons),
      'sources',jsonb_build_array('public.credit_obligations','public.credit_repayments',
        'public.credit_repayment_allocations','private.credit_obligation_reductions','public.sale_amendments'),
      'outstandingCents',case when receivable_cents is null then null else receivable_cents::text end,
      'openObligationCount',case when receivable_cents is null then null else open_obligations end,
      'customerCount',case when receivable_cents is null then null else customer_count end),
    'inventory',jsonb_build_object('classification',inventory_classification,
      'reasons',to_jsonb(inventory_reasons),'sources',to_jsonb(inventory_sources),
      'carryingValueCents',inventory_total_cents,'knownCostSubtotalCents',inventory_known_cents,
      'uncostedProductCount',uncosted_products,'historicalValuationSupported',inventory_classification<>'UNAVAILABLE'),
    'recordedObligations',jsonb_build_object('classification','UNAVAILABLE',
      'reasons',jsonb_build_array('No comprehensive authoritative supplier, expense-payable or other shop-obligation ledger is present.'),
      'sources','[]'::jsonb,'totalCents',null,'categories','[]'::jsonb),
    'limitations',jsonb_build_array(
      'This report is not a complete balance sheet and does not calculate equity or net worth.',
      'Amounts reflect the latest committed source facts visible in one PostgreSQL snapshot; later accepted corrections can restate historical business dates.',
      'No supplier, tax, payroll, loan, rent accrual or other payable is inferred from purchases or expenses.')
  );
  return result;
end
$function$;

alter function public.owner_financial_position_v1(uuid,date) owner to postgres;
revoke all on function public.owner_financial_position_v1(uuid,date) from public,anon,service_role;
grant execute on function public.owner_financial_position_v1(uuid,date) to authenticated;

-- This reader consumes the checked credit ledger and is an Owner financial
-- reader. Keep the established Sprint 3 discovery registries authoritative.
insert into private.refund_consumer_registry(consumer_signature,classification)
values ('public.owner_financial_position_v1(uuid,date)','financial_reader')
on conflict(consumer_signature) do update set classification=excluded.classification;
insert into private.credit_consumer_registry(consumer_signature,classification)
values ('public.owner_financial_position_v1(uuid,date)','approved_direct_source_exception')
on conflict(consumer_signature) do update set classification=excluded.classification;

-- Extend the inherited credit capability assertion in the same bounded way
-- used by the accepted Sprint 4B reader. Its body hash pins this SQL reader.
do $credit_manifest_extension$
declare source text; anchor text; replacement text; digest_anchor text; fingerprint text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:=$anchor$        "public.owner_financial_performance_v1(uuid,date,date)":"ledger_consumer"$anchor$;
  replacement:=anchor||E',\n        "public.owner_financial_position_v1(uuid,date)":"approved_direct_source_exception"';
  if pg_catalog.strpos(source,replacement)>0 then
    null;
  elsif pg_catalog.strpos(source,anchor)=0 or
      pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))<>pg_catalog.length(anchor) then
    raise exception 'sprint4c_credit_consumer_assertion_anchor_missing' using errcode='P0001';
  else
    execute pg_catalog.replace(source,anchor,replacement);
  end if;

  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  digest_anchor:=') expected(signature,fingerprint) loop';
  replacement:=E',\n    (''public.owner_financial_position_v1(uuid,date)'',''SPRINT4C_READER_DIGEST'')\n  ) expected(signature,fingerprint) loop';
  if pg_catalog.strpos(source,digest_anchor)=0 or
      pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,digest_anchor,''))<>pg_catalog.length(digest_anchor) then
    raise exception 'sprint4c_financial_reader_digest_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,digest_anchor,replacement);
  fingerprint:=pg_catalog.encode(extensions.digest(
    pg_catalog.pg_get_functiondef('public.owner_financial_position_v1(uuid,date)'::regprocedure),'sha256'),'hex');
  if pg_catalog.strpos(source,'SPRINT4C_READER_DIGEST')=0 or
      pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,'SPRINT4C_READER_DIGEST',''))<>pg_catalog.length('SPRINT4C_READER_DIGEST') then
    raise exception 'sprint4c_financial_reader_digest_placeholder_mismatch' using errcode='P0001';
  end if;
  execute pg_catalog.replace(source,'SPRINT4C_READER_DIGEST',fingerprint);
end
$credit_manifest_extension$;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_2a_capabilities();

commit;
