begin;

-- Bounded indexes for the dashboard's server-side session and product aggregates.
create index sales_shop_session_recorded_idx on public.sales(shop_id,shop_session_id,recorded_at desc,id desc);
create index sales_shop_recent_owner_idx on public.sales(shop_id,recorded_at desc,id desc);
create index sale_payments_credit_owner_idx on public.sale_payments(shop_id,sale_id) where method='credit';
create index operations_owner_attention_idx on public.operations(shop_id,received_at desc,('operation:'||operation_id::text) desc)
  where state in ('awaiting_dependencies','rejected','needs_attention');
-- Activity performs a bounded, cursor-aware index walk per canonical source.
create index session_history_owner_activity_idx on public.shop_session_state_history(shop_id,changed_at desc,('session:'||id::text) desc);
create index sales_owner_activity_idx on public.sales(shop_id,recorded_at desc,('sale:'||id::text) desc);
create index expenses_owner_activity_idx on public.expenses(shop_id,recorded_at desc,('expense:'||id::text) desc);
create index deposits_owner_activity_idx on public.bank_deposits(shop_id,recorded_at desc,('deposit:'||id::text) desc);
create index cash_counts_owner_activity_idx on public.cash_counts(shop_id,recorded_at desc,('cash_count:'||id::text) desc);
create index stock_counts_owner_activity_idx on public.stock_counts(shop_id,recorded_at desc,('stock_count:'||id::text) desc) where validity='valid';
create index stock_decisions_owner_activity_idx on public.stock_reconciliation_decisions(shop_id,recorded_at desc,('reconciliation:'||id::text) desc);
create index repayments_owner_activity_idx on public.credit_repayments(shop_id,recorded_at desc,('repayment:'||id::text) desc);
create index thresholds_owner_activity_idx on public.product_stock_threshold_history(shop_id,effective_at desc,('threshold:'||product_id::text||':'||lpad(version::text,10,'0')) desc);
create index session_closes_owner_activity_idx on public.shop_session_closes(shop_id,created_at desc,('close:'||close_id::text) desc);
create index cash_reviews_owner_activity_idx on public.owner_cash_variance_reviews(shop_id,recorded_at desc,('cash_review:'||review_command_id::text) desc);
create index receipt_lines_purchase_line_idx on public.receipt_lines(shop_id,purchase_line_id);

create function private.require_owner_dashboard(target_shop uuid)
returns void language plpgsql stable security definer set search_path=''
as $function$
begin
  if auth.uid() is null or not private.is_active_shop_owner(target_shop) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
end $function$;
revoke all on function private.require_owner_dashboard(uuid) from public,anon,authenticated,service_role;

-- The single canonical supersession-evidence predicate. A valid count from an
-- attempt with no later ACTIVE transition supersedes older undecided lines for a
-- product when it counted that product or evaluated it as inactive with zero
-- expected stock. A not_initialized exclusion is not supersession evidence.
-- Both the canonical projection and Owner candidate selection read this view.
create view private.stock_supersession_evidence as
  select n.shop_id,n.id count_id,n.shop_count_ordinal,nl.product_id
  from public.stock_counts n
  join public.stock_count_lines nl on nl.shop_id=n.shop_id and nl.count_id=n.id
  where n.validity='valid'
    and not exists(select 1 from public.shop_session_state_history rh where rh.shop_id=n.shop_id
      and rh.session_id=n.shop_session_id and rh.seq>n.closing_attempt_seq and rh.to_state='active')
  union all
  select n.shop_id,n.id,n.shop_count_ordinal,x.product_id
  from public.stock_counts n
  join public.stock_count_scope_exclusions x on x.shop_id=n.shop_id and x.count_id=n.id
    and x.exclusion_reason='inactive_zero_expected'
  where n.validity='valid'
    and not exists(select 1 from public.shop_session_state_history rh where rh.shop_id=n.shop_id
      and rh.session_id=n.shop_session_id and rh.seq>n.closing_attempt_seq and rh.to_state='active');
revoke all on private.stock_supersession_evidence from public,anon,authenticated,service_role;

-- Canonical reconciliation projection for one valid count. Owner candidate
-- selection calls this exact projection, then retains its unresolved lines.
create function private.stock_reconciliation_counts(p_shop_id uuid,p_count_ids uuid[])
returns jsonb language sql stable security definer set search_path=''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'countId',c.id,'sessionId',c.shop_session_id,'closingAttemptSeq',c.closing_attempt_seq,
    'countOrdinal',c.shop_count_ordinal,'recordedAt',c.recorded_at,
    'lines',coalesce((select jsonb_agg(jsonb_build_object(
      'productId',l.product_id,'productName',p.name,'unitCode',l.unit_code,'unitMaxDecimals',u.max_decimals,
      'expectedThousandths',(l.expected_quantity*1000)::bigint::text,
      'countedThousandths',(l.counted_quantity*1000)::bigint::text,
      'differenceThousandths',(l.difference*1000)::bigint::text,
      'state',case
        when l.difference=0 then 'zero_difference'
        when exists(select 1 from public.stock_reconciliation_decision_lines d where d.shop_id=l.shop_id and d.count_id=l.count_id and d.product_id=l.product_id and d.decision='approve') then 'adjusted'
        when exists(select 1 from public.stock_reconciliation_decision_lines d where d.shop_id=l.shop_id and d.count_id=l.count_id and d.product_id=l.product_id and d.decision='reject') then 'not_adjusted'
        when exists(select 1 from public.stock_count_line_unresolved_ops x where x.shop_id=l.shop_id and x.count_id=l.count_id and x.count_line_product_id=l.product_id)
          or exists(select 1 from public.stock_unresolved_physical_op_association_view x where x.shop_id=l.shop_id and x.count_id=l.count_id and x.product_id=l.product_id and not x.represented_by_count_adjustment) then 'pending_investigation'
        when exists(select 1 from private.stock_supersession_evidence e where e.shop_id=l.shop_id and e.product_id=l.product_id and e.shop_count_ordinal>c.shop_count_ordinal) then 'superseded'
        else 'pending' end,
      'decisionReason',(select d.reason_code from public.stock_reconciliation_decision_lines d where d.shop_id=l.shop_id and d.count_id=l.count_id and d.product_id=l.product_id limit 1),
      'unresolvedOperations',coalesce((
        select jsonb_agg(jsonb_build_object('operationId',ctx.operation_id,'operationType',ctx.operation_type,
          'productId',ctx.product_id,'derivedPhysicalQuantityThousandths',
          case when ctx.derived_physical_quantity is null then null else (ctx.derived_physical_quantity*1000)::bigint::text end,
          'quantityProvenanceStatus',ctx.quantity_provenance_status,'originalSessionId',ctx.original_session_id,
          'observedState',ctx.observed_state,'observedResultCode',ctx.observed_result_code,
          'currentState',ctx.current_state,'currentResultCode',ctx.current_result_code) order by ctx.operation_id)
        from (
          select x.operation_id,x.operation_type,x.product_id,x.derived_physical_quantity,
            x.quantity_provenance_status,x.original_session_id,x.observed_state,x.observed_result_code,
            o.state as current_state,o.result_code as current_result_code
          from public.stock_count_line_unresolved_ops x join public.operations o on o.shop_id=x.shop_id and o.operation_id=x.operation_id
          where x.shop_id=l.shop_id and x.count_id=l.count_id and x.count_line_product_id=l.product_id
          union all
          select v.operation_id,v.operation_type,v.product_id,v.derived_physical_quantity,
            v.quantity_provenance_status,v.original_session_id,v.current_state,v.current_result_code,
            v.current_state,v.current_result_code
          from public.stock_unresolved_physical_op_association_view v
          where v.shop_id=l.shop_id and v.count_id=l.count_id and v.product_id=l.product_id
            and not exists(select 1 from public.stock_count_line_unresolved_ops x where x.shop_id=v.shop_id and x.count_id=v.count_id and x.count_line_product_id=v.product_id and x.operation_id=v.operation_id)
        ) ctx),'[]'::jsonb)
    ) order by p.name,l.product_id)
      from public.stock_count_lines l join public.products p on p.id=l.product_id and p.shop_id=l.shop_id
      join public.units u on u.code=l.unit_code
      where l.shop_id=c.shop_id and l.count_id=c.id),'[]'::jsonb)
  ) order by c.shop_count_ordinal desc),'[]'::jsonb)
  from public.stock_counts c where c.shop_id=p_shop_id and c.id=any(coalesce(p_count_ids,'{}'::uuid[])) and c.validity='valid'
$function$;
revoke all on function private.stock_reconciliation_counts(uuid,uuid[]) from public,anon,authenticated,service_role;

create function private.owner_current_stock_reconciliation(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb;
begin
  with candidate_lines as (
    -- The newest applicable evidence sets the supersession boundary. Counts
    -- at or after that boundary may still contribute unresolved lines: later
    -- resumed attempts remain valid immutable rows but cannot supersede it.
    -- Evidence is the canonical supersession predicate, so a not_initialized
    -- exclusion never advances the boundary.
    select candidate_count.id count_id,p.id product_id
    from public.products p
    left join lateral (
      select c.shop_count_ordinal
      from public.stock_counts c
      where c.shop_id=p_shop_id
        and exists(select 1 from private.stock_supersession_evidence e
          where e.shop_id=c.shop_id and e.count_id=c.id and e.product_id=p.id)
      order by c.shop_count_ordinal desc limit 1
    ) latest_applicable on true
    join public.stock_counts candidate_count on candidate_count.shop_id=p_shop_id
      and candidate_count.validity='valid'
      and candidate_count.shop_count_ordinal>=coalesce(latest_applicable.shop_count_ordinal,0)
    join public.stock_count_lines candidate_line on candidate_line.shop_id=candidate_count.shop_id
      and candidate_line.count_id=candidate_count.id and candidate_line.product_id=p.id
      and candidate_line.difference<>0
    where p.shop_id=p_shop_id
    union
    -- Investigation state takes precedence over later counts in the canonical
    -- per-line projection, so retain only counts with currently unresolved
    -- operation associations in addition to the per-product latest evidence.
    select distinct x.count_id,x.count_line_product_id product_id
    from public.stock_count_line_unresolved_ops x
    join public.stock_count_lines l on l.shop_id=x.shop_id and l.count_id=x.count_id and l.product_id=x.count_line_product_id
    join public.stock_counts c on c.shop_id=x.shop_id and c.id=x.count_id and c.validity='valid'
    where x.shop_id=p_shop_id and l.difference<>0
    union
    select distinct x.count_id,x.product_id
    from public.stock_unresolved_physical_op_association_view x
    join public.stock_count_lines l on l.shop_id=x.shop_id and l.count_id=x.count_id and l.product_id=x.product_id
    join public.stock_counts c on c.shop_id=x.shop_id and c.id=x.count_id and c.validity='valid'
    where x.shop_id=p_shop_id and l.difference<>0 and not x.represented_by_count_adjustment
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'countId',document->'countId','sessionId',document->'sessionId',
      'closingAttemptSeq',document->'closingAttemptSeq','countOrdinal',document->'countOrdinal',
      'recordedAt',document->'recordedAt','lines',(
        select coalesce(jsonb_agg(line order by line->>'productName',line->>'productId'),'[]'::jsonb)
        from jsonb_array_elements(document->'lines') line
        where line->>'state' in ('pending','pending_investigation')
      )) order by (document->>'countOrdinal')::bigint desc),'[]'::jsonb) into result
  from jsonb_array_elements(private.stock_reconciliation_counts(p_shop_id,
    array(select distinct count_id from candidate_lines))) document
  where exists(select 1 from jsonb_array_elements(document->'lines') line
    where line->>'state' in ('pending','pending_investigation'));
  return coalesce(result,'[]'::jsonb);
end $function$;
revoke all on function private.owner_current_stock_reconciliation(uuid) from public,anon,authenticated,service_role;

-- Count state (decision 13.4) for one count document from the FULL canonical
-- projection. It needs terminal lines (adjusted, not_adjusted, superseded), so
-- it must never be fed the unresolved-only Owner reconciliation set.
create function private.stock_count_state(p_count_document jsonb)
returns text language sql immutable set search_path=''
as $function$
  select case
    when bool_or(line->>'state'='pending_investigation') then 'BLOCKED'
    when bool_or(line->>'state'='pending') then 'RECONCILIATION_REQUIRED'
    when bool_or(line->>'state'='superseded') then 'DISCREPANCY'
    when bool_or(line->>'state' in ('adjusted','not_adjusted')) then 'RECONCILED'
    else 'SUBMITTED' end
  from jsonb_array_elements(coalesce(p_count_document->'lines','[]'::jsonb)) line
$function$;
revoke all on function private.stock_count_state(jsonb) from public,anon,authenticated,service_role;

create or replace function public.list_stock_reconciliation(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid:=(select auth.uid()); role_name public.shop_role; result jsonb;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into role_name from public.shop_memberships m
    where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found or role_name<>'owner' then raise exception 'not_authorized' using errcode='42501'; end if;
  select private.stock_reconciliation_counts(p_shop_id,coalesce(array_agg(c.id order by c.shop_count_ordinal desc),'{}'::uuid[]))
    into result from public.stock_counts c where c.shop_id=p_shop_id and c.validity='valid';
  return result;
end $function$;

-- Every window uses the frozen total order: unknown legacy sessions first by
-- (opened_at,id), then ordinal sessions by ordinal and id. business_date is label only.
create function public.owner_session_windows(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare now_at timestamptz:=clock_timestamp(); result jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  with ordered as (
    select s.*,row_number() over(order by
      case when s.session_order_basis='unknown' then 0 else 1 end,
      case when s.session_order_basis='unknown' then s.opened_at end,
      case when s.session_order_basis<>'unknown' then s.session_ordinal end,
      s.id) as position
    from public.shop_sessions s where s.shop_id=p_shop_id
  ), current_session as (select * from ordered order by position desc limit 1)
  select jsonb_build_object(
    'asOf',now_at,
    'currentSession',case when c.id is null then null else jsonb_build_object(
      'sessionId',c.id,'state',upper(c.state::text),'businessDate',c.business_date,
      'openedAt',c.opened_at,'closedAt',c.closed_at,'ordinal',c.session_ordinal,
      'orderBasis',c.session_order_basis,'inProgress',c.state<>'closed',
      'continuesPastMidnight',(c.state='active' and c.business_date < (now_at at time zone 'Africa/Johannesburg')::date)) end,
    'status',case when c.id is null then 'NO_CURRENT_BUSINESS_SESSION' else 'AVAILABLE' end,
    'windows',jsonb_build_object(
      'TODAY',case when c.id is null then null else jsonb_build_object('sessionIds',jsonb_build_array(c.id),'count',1,'inProgress',c.state<>'closed','orderUncertain',c.session_order_basis='unknown') end,
      '7_TRADING_SESSIONS',case when not exists(select 1 from ordered) then null else (select jsonb_build_object('sessionIds',jsonb_agg(x.id order by x.position),'count',count(*)::int,'inProgress',bool_or(x.id=c.id),'orderUncertain',bool_or(x.session_order_basis='unknown')) from (select * from ordered order by position desc limit 7) x) end,
      '30_TRADING_SESSIONS',case when not exists(select 1 from ordered) then null else (select jsonb_build_object('sessionIds',jsonb_agg(x.id order by x.position),'count',count(*)::int,'inProgress',bool_or(x.id=c.id),'orderUncertain',bool_or(x.session_order_basis='unknown')) from (select * from ordered order by position desc limit 30) x) end),
    'sessionCount',(select count(*)::int from ordered)) into result
  from (select 1) seed left join current_session c on true;
  return result;
end $function$;

create function public.owner_sales_summary(p_shop_id uuid,p_window text default 'TODAY')
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare now_at timestamptz:=clock_timestamp(); result jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_window not in ('TODAY','7_TRADING_SESSIONS','30_TRADING_SESSIONS') then raise exception 'invalid_window' using errcode='22023'; end if;
  with ordered as (
    select s.id,s.session_order_basis,row_number() over(order by case when s.session_order_basis='unknown' then 0 else 1 end,
      case when s.session_order_basis='unknown' then s.opened_at end,case when s.session_order_basis<>'unknown' then s.session_ordinal end,s.id) pos
    from public.shop_sessions s where s.shop_id=p_shop_id
  ), chosen as (select * from ordered order by pos desc limit case p_window when 'TODAY' then 1 when '7_TRADING_SESSIONS' then 7 else 30 end),
  current_id as (select id from ordered order by pos desc limit 1),
  rows as (select s.*,o.payload_version,coalesce(sum(p.amount_cents) filter(where p.method='cash'),0)::numeric cash_cents,
      coalesce(sum(p.amount_cents) filter(where p.method='card'),0)::numeric card_cents
    from public.sales s join chosen c on c.id=s.shop_session_id
    join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id
    left join public.sale_payments p on p.shop_id=s.shop_id and p.sale_id=s.id
    where s.shop_id=p_shop_id group by s.shop_id,s.id,o.payload_version),
  totals as (select coalesce(sum(total_cents::numeric),0) gross,count(*)::bigint tx,
      coalesce(sum(cash_cents),0) cash,coalesce(sum(card_cents),0) card,
      coalesce(sum(case when payload_version=3 then total_cents::numeric-cash_cents-card_cents else 0 end),0) credit,
      coalesce(sum(case when payload_version=1 then total_cents::numeric-cash_cents-card_cents else 0 end),0) tender_unknown from rows)
  select jsonb_build_object('asOf',now_at,
    'quality',case when not exists(select 1 from chosen) then 'GOOD'
      when exists(select 1 from public.operations o join chosen c on c.id=o.shop_session_id where o.shop_id=p_shop_id and o.operation_type='sale.create' and o.state='needs_attention')
        or exists(select 1 from public.operations o join chosen c on c.id=o.shop_session_id
          where o.shop_id=p_shop_id and o.operation_type='sale.create' and o.state='rejected'
            and private.owner_operation_effect_risk(o.shop_id,o.operation_id,o.operation_type)<>'NO_EXTERNAL_EFFECT') then 'NEEDS_ATTENTION'
      when exists(select 1 from public.operations o join chosen c on c.id=o.shop_session_id where o.shop_id=p_shop_id and o.operation_type='sale.create' and o.state='awaiting_dependencies') then 'INCOMPLETE'
      when (select tender_unknown from totals)>0 then 'INCOMPLETE' else 'GOOD' end,
    'window',p_window,'status',case when exists(select 1 from chosen) then 'AVAILABLE' when p_window='TODAY' then 'NO_CURRENT_BUSINESS_SESSION' else 'NO_TRADING_SESSIONS' end,
    'grossSalesCents',case when not exists(select 1 from chosen) then null else (select gross::text from totals) end,
    'transactionCount',case when not exists(select 1 from chosen) then null else (select tx from totals) end,
    'cashCents',case when not exists(select 1 from chosen) then null else (select cash::text from totals) end,
    'cardCents',case when not exists(select 1 from chosen) then null else (select card::text from totals) end,
    'creditCents',case when not exists(select 1 from chosen) then null else (select credit::text from totals) end,
    'unallocatedTenderCents',case when not exists(select 1 from chosen) then null else (select tender_unknown::text from totals) end,
    'averageBasketNumeratorCents',case when not exists(select 1 from chosen) then null else (select gross::text from totals) end,
    'averageBasketDenominator',case when not exists(select 1 from chosen) then null else (select tx from totals) end,
    'sessions',coalesce((select jsonb_agg(q.item order by q.pos) from (
      select c.pos,jsonb_build_object('sessionId',s.id,'state',upper(s.state::text),'businessDate',s.business_date,
        'grossSalesCents',coalesce(sum(r.total_cents::numeric),0)::text,'transactionCount',count(r.id)::bigint,
        'inProgress',(s.id=(select id from current_id) and s.state<>'closed')) item
      from chosen c join public.shop_sessions s on s.id=c.id left join rows r on r.shop_session_id=s.id
      group by c.pos,s.id,s.state,s.business_date) q), '[]'::jsonb),
    'topProductsByQuantity',coalesce((select jsonb_agg(jsonb_build_object('productId',q.product_id,'productName',q.product_name,
      'unitCode',q.unit_code,'quantityThousandths',q.quantity_thousandths::text,'grossSalesCents',q.gross_cents::text)
      order by q.quantity_thousandths desc,q.product_id) from (select l.product_id,max(l.product_name) product_name,l.unit_code,
        (sum(l.quantity)*1000)::bigint quantity_thousandths,sum(l.line_total_cents::numeric) gross_cents
        from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id join chosen c on c.id=s.shop_session_id
        where l.shop_id=p_shop_id group by l.product_id,l.unit_code order by sum(l.quantity) desc,l.product_id limit 20) q),'[]'::jsonb),
    'topProductsByRevenue',coalesce((select jsonb_agg(jsonb_build_object('productId',q.product_id,'productName',q.product_name,
      'unitCode',q.unit_code,'quantityThousandths',q.quantity_thousandths::text,'grossSalesCents',q.gross_cents::text)
      order by q.gross_cents desc,q.product_id) from (select l.product_id,max(l.product_name) product_name,l.unit_code,
        (sum(l.quantity)*1000)::bigint quantity_thousandths,sum(l.line_total_cents::numeric) gross_cents
        from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id join chosen c on c.id=s.shop_session_id
        where l.shop_id=p_shop_id group by l.product_id,l.unit_code order by sum(l.line_total_cents::numeric) desc,l.product_id limit 20) q),'[]'::jsonb),
    'recentSales',coalesce((select jsonb_agg(jsonb_build_object('saleId',x.id,'sessionId',x.shop_session_id,'recordedAt',x.recorded_at,
      'grossCents',x.total_cents::text,'cashCents',x.cash_cents::text,'cardCents',x.card_cents::text,
      'creditCents',(case when x.payload_version=3 then x.total_cents::numeric-x.cash_cents-x.card_cents else 0 end)::text,
      'unallocatedTenderCents',(case when x.payload_version=1 then x.total_cents::numeric-x.cash_cents-x.card_cents else 0 end)::text,'actorRole',o.actor_role::text)
      order by x.recorded_at desc,x.id desc) from (select r.* from rows r order by r.recorded_at desc,r.id desc limit 20) x
      join public.operations o on o.shop_id=x.shop_id and o.operation_id=x.operation_id), '[]'::jsonb)) into result from totals;
  return result;
end $function$;

create function private.owner_possible_unsynced(p_shop_id uuid)
returns boolean language sql stable security definer set search_path=''
as $function$
  select exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.state in ('open','active','closing'))
    and exists(select 1 from public.devices d
      join public.device_actors a on a.shop_id=d.shop_id and a.device_id=d.id
      join public.shop_memberships m on m.id=a.membership_id and m.shop_id=a.shop_id and m.role='worker' and m.revoked_at is null
      left join public.worker_sync_checkin_heads h on h.shop_id=d.shop_id and h.device_id=d.id and h.membership_id=m.id
      where d.shop_id=p_shop_id and (h.device_id is null or clock_timestamp()-h.observed_at>interval '15 minutes' or h.pending_count>0));
$function$;
revoke all on function private.owner_possible_unsynced(uuid) from public,anon,authenticated,service_role;

-- One canonical operation effect classifier is shared by Attention and module quality.
create function private.owner_operation_effect_risk(p_shop_id uuid,p_operation_id uuid,p_operation_type text)
returns text language sql stable security definer set search_path=''
as $function$
  with source as (
    select p.payload from (select 1) seed
    left join public.operation_payloads p on p.shop_id=p_shop_id and p.operation_id=p_operation_id
  ), effects as (
    select payload,
      case when jsonb_typeof(payload->'lines')='array' then exists(
        select 1 from jsonb_array_elements(payload->'lines') line
        join public.products product on product.shop_id=p_shop_id and product.id=case
          when line->>'productId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then (line->>'productId')::uuid end where product.kind='physical') else false end has_physical,
      case when jsonb_typeof(payload->'payments')='array' then exists(
        select 1 from jsonb_array_elements(payload->'payments') payment where payment->>'method'='cash') else false end has_cash,
      case when jsonb_typeof(payload->'payments')='array' then exists(
        select 1 from jsonb_array_elements(payload->'payments') payment where payment->>'method'='card') else false end has_card
    from source
  )
  select case
    when p_operation_type='sale.create' then case
      when payload is null or jsonb_typeof(payload->'lines') is distinct from 'array'
        or jsonb_typeof(payload->'payments') is distinct from 'array' then 'UNKNOWN_EFFECT'
      when has_physical and (has_cash or has_card) then 'POSSIBLE_COMBINED'
      when has_physical then 'POSSIBLE_PHYSICAL_GOODS'
      when has_cash then 'POSSIBLE_CASH_CUSTODY'
      when has_card then 'POSSIBLE_EXTERNAL_PAYMENT'
      else 'NO_EXTERNAL_EFFECT' end
    when p_operation_type='expense.record' then case when payload->>'paymentSource'='till_cash' then 'POSSIBLE_CASH_CUSTODY' when payload->>'paymentSource'='non_till' then 'POSSIBLE_EXTERNAL_PAYMENT' else 'UNKNOWN_EFFECT' end
    when p_operation_type='credit.repayment.record' then case when payload->>'method'='cash' then 'POSSIBLE_CASH_CUSTODY' when payload->>'method'='card' then 'POSSIBLE_EXTERNAL_PAYMENT' else 'UNKNOWN_EFFECT' end
    when p_operation_type='bank_deposit.record' then 'POSSIBLE_CASH_CUSTODY'
    when p_operation_type='purchase.record_emergency' then case when payload->>'paymentSource' in ('till_cash','non_till') then 'POSSIBLE_COMBINED' else 'UNKNOWN_EFFECT' end
    when p_operation_type in ('purchase.receive','inventory.convert','inventory.write_off') then 'POSSIBLE_PHYSICAL_GOODS'
    when p_operation_type in ('cash.count','stock.count_submit','stock.reconciliation_decide','purchase.record','inventory.opening_balance') then 'NO_EXTERNAL_EFFECT'
    else 'UNKNOWN_EFFECT' end from effects
$function$;
revoke all on function private.owner_operation_effect_risk(uuid,uuid,text) from public,anon,authenticated,service_role;

-- Walk canonical movement history backwards only until the active stock-risk
-- episode begins. A threshold transition is the stable fallback for low stock.
create function private.owner_stock_level_opened_at(
  p_shop_id uuid,p_product_id uuid,p_state text,p_expected_quantity numeric,
  p_threshold numeric,p_threshold_changed_at timestamptz,p_product_created_at timestamptz
) returns timestamptz language sql stable security definer set search_path=''
as $function$
  with recursive walk as (
    select movement.id movement_id,movement.recorded_at,movement.quantity_delta,movement.movement_type,
      p_expected_quantity after_balance,p_expected_quantity-movement.quantity_delta before_balance,1 step
    from (select m.* from public.inventory_movements m where m.shop_id=p_shop_id and m.product_id=p_product_id
      order by m.recorded_at desc,m.id desc limit 1) movement
    union all
    select previous.id,previous.recorded_at,previous.quantity_delta,previous.movement_type,
      walk.before_balance,walk.before_balance-previous.quantity_delta,walk.step+1
    from walk
    join lateral (select m.* from public.inventory_movements m where m.shop_id=p_shop_id and m.product_id=p_product_id
      and (m.recorded_at,m.id)<(walk.recorded_at,walk.movement_id)
      order by m.recorded_at desc,m.id desc limit 1) previous on true
    where not ((p_state='out_of_stock' and walk.before_balance>0 and walk.after_balance=0)
      or (p_state='low_stock' and walk.before_balance>p_threshold and walk.after_balance<=p_threshold))
      and walk.movement_type<>'opening_balance'
  ), crossing as (
    select w.recorded_at from walk w where
      (p_state='out_of_stock' and w.before_balance>0 and w.after_balance=0)
      or (p_state='low_stock' and w.before_balance>p_threshold and w.after_balance<=p_threshold)
    order by w.step limit 1
  ), initialized as (
    select w.recorded_at from walk w where w.movement_type='opening_balance' order by w.step desc limit 1
  )
  select case when p_state='low_stock'
    then coalesce((select recorded_at from crossing),p_threshold_changed_at,(select recorded_at from initialized),p_product_created_at)
    else coalesce((select recorded_at from crossing),(select recorded_at from initialized),p_product_created_at) end
$function$;
revoke all on function private.owner_stock_level_opened_at(uuid,uuid,text,numeric,numeric,timestamptz,timestamptz) from public,anon,authenticated,service_role;

create function public.owner_cash_summary(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb; now_at timestamptz:=clock_timestamp(); sid uuid;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select (x->'currentSession'->>'sessionId')::uuid into sid from (select public.owner_session_windows(p_shop_id) x) q;
  if sid is null then return jsonb_build_object('asOf',now_at,'status','NO_CURRENT_BUSINESS_SESSION','quality','UNKNOWN'); end if;
  select jsonb_build_object('asOf',now_at,'status','AVAILABLE',
    'sessionId',sid,'expectedCents',p.expected_cash_cents,'basisSource',p.basis_source,
    'retainedTargetCents',p.petty_cash_target_cents,'expectedDepositCents',p.bankable_now_cents,
    'basisState',case when p.basis_source is null then 'NOT_ESTABLISHED' when p.expected_cash_cents is null then 'EXPECTED_UNKNOWN' else 'ESTABLISHED' end,
    'quality',case when p.expected_cash_cents is null then 'UNKNOWN'
      when (c.id is not null and c.variance_cents::numeric<>0 and private.cash_variance_review_state(p_shop_id,c.id)->>'status'<>'CLOSED')
        or exists(select 1 from public.operations o where o.shop_id=p_shop_id and o.shop_session_id=sid and o.state in ('needs_attention','rejected')
          and o.operation_type in ('sale.create','expense.record','credit.repayment.record','bank_deposit.record')
          and private.owner_operation_effect_risk(o.shop_id,o.operation_id,o.operation_type)<>'NO_EXTERNAL_EFFECT') then 'NEEDS_ATTENTION'
      when ((c.id is null and (select state from public.shop_sessions where shop_id=p_shop_id and id=sid)='closing')
        or exists(select 1 from public.operations o where o.shop_id=p_shop_id and o.shop_session_id=sid and o.state='awaiting_dependencies'
          and o.operation_type in ('sale.create','expense.record','credit.repayment.record','bank_deposit.record'))
        or private.owner_possible_unsynced(p_shop_id)) then 'INCOMPLETE' else 'GOOD' end,
    'possibleUnsynced',private.owner_possible_unsynced(p_shop_id),
    'movementNetCents',p.movement_net_cents,'latestCount',case when c.id is null then null else jsonb_build_object(
      'countId',c.id,'attemptSeq',c.closing_attempt_seq,'countedCents',c.counted_cents,'expectedCents',c.expected_cents,
      'varianceCents',c.variance_cents,'recordedAt',c.recorded_at,'review',jsonb_build_object(
        'status',case when c.variance_cents::numeric=0 then 'NOT_APPLICABLE' else private.cash_variance_review_state(p_shop_id,c.id)->>'status' end,
        'disposition',private.cash_variance_review_state(p_shop_id,c.id)->'disposition')) end,
    'countState',case when c.id is null then 'NOT_SUBMITTED' else 'SUBMITTED' end,
    'movementTotals',jsonb_build_object(
      'cashSalesCents',coalesce((select sum(cm.delta_cents::numeric)::text from public.cash_movements cm where cm.shop_id=p_shop_id and cm.shop_session_id=sid and cm.movement_type='cash_sale'),'0'),
      'cashExpensesCents',coalesce((select sum(cm.delta_cents::numeric)::text from public.cash_movements cm where cm.shop_id=p_shop_id and cm.shop_session_id=sid and cm.movement_type='cash_expense'),'0'),
      'depositsCents',coalesce((select sum(cm.delta_cents::numeric)::text from public.cash_movements cm where cm.shop_id=p_shop_id and cm.shop_session_id=sid and cm.movement_type='bank_deposit'),'0'),
      'repaymentsCents',coalesce((select sum(cm.delta_cents::numeric)::text from public.cash_movements cm where cm.shop_id=p_shop_id and cm.shop_session_id=sid and cm.movement_type='cash_repayment'),'0')),
    'deposits',coalesce((select jsonb_agg(jsonb_build_object('depositId',d.id,'recordedAt',d.recorded_at,'bankedOn',d.banked_on,
      'expectedCents',d.expected_deposit_cents::text,'actualCents',d.amount_cents::text,'varianceCents',d.variance_cents::text)
      order by d.recorded_at desc,d.id desc) from (select bd.* from public.bank_deposits bd where bd.shop_id=p_shop_id and bd.shop_session_id=sid order by bd.recorded_at desc,bd.id desc limit 20) d),'[]'::jsonb),
    'awaitingCashOperations',(select count(*)::int from public.operations o where o.shop_id=p_shop_id and o.shop_session_id=sid
      and o.state in ('awaiting_dependencies','needs_attention') and o.operation_type in ('sale.create','expense.record','credit.repayment.record','bank_deposit.record')))
    into result from public.cash_position_view p
    left join lateral (select cc.* from public.cash_count_view cc where cc.shop_id=p_shop_id and cc.shop_session_id=sid and cc.is_effective_tip order by cc.recorded_at desc,cc.id desc limit 1) c on true
    where p.shop_id=p_shop_id and p.shop_session_id=sid;
  return coalesce(result,jsonb_build_object('asOf',now_at,'status','UNAVAILABLE','quality','UNKNOWN'));
end $function$;

create function public.owner_stock_summary(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb; now_at timestamptz:=clock_timestamp(); session_doc jsonb; v_session_id uuid;
  v_session_state text; attempt_seq integer; v_count_id uuid; count_state text; quality_state text; reconciliation_doc jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  session_doc:=public.owner_session_windows(p_shop_id);
  reconciliation_doc:=private.owner_current_stock_reconciliation(p_shop_id);
  v_session_id:=(session_doc->'currentSession'->>'sessionId')::uuid;
  v_session_state:=session_doc->'currentSession'->>'state';
  if v_session_id is null or v_session_state<>'CLOSING' then
    count_state:='NO_CLOSING_IN_PROGRESS';
  else
    select max(h.seq) into attempt_seq from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=v_session_id and h.to_state='closing';
    select c.id into v_count_id from public.stock_counts c where c.shop_id=p_shop_id and c.shop_session_id=v_session_id and c.closing_attempt_seq=attempt_seq and c.validity='valid';
    if v_count_id is null then count_state:='NOT_SUBMITTED';
    else
      -- Full canonical projection of only the current attempt's count; the
      -- unresolved set above omits the terminal lines this state needs.
      count_state:=private.stock_count_state(private.stock_reconciliation_counts(p_shop_id,array[v_count_id])->0);
    end if;
  end if;
  with stock as (
    select b.*,coalesce(t.low_stock_threshold,0)*1000 threshold_thousandths
    from public.inventory_balance_view b left join lateral (select h.low_stock_threshold from public.product_stock_threshold_history h
      where h.shop_id=b.shop_id and h.product_id=b.product_id order by h.version desc limit 1) t on true
    where b.shop_id=p_shop_id
  ), receiving as (
    select l.id,l.quantity-coalesce(sum(rl.quantity),0) remaining from public.purchase_lines l
      join public.purchases pu on pu.shop_id=l.shop_id and pu.id=l.purchase_id
      left join public.receipt_lines rl on rl.shop_id=l.shop_id and rl.purchase_line_id=l.id
      where l.shop_id=p_shop_id and pu.origin='owner_procurement' group by l.shop_id,l.id,l.quantity
  ), reconciliation as (
    select count(*) filter(where line->>'state' in ('pending','pending_investigation'))::integer unresolved,
      count(*) filter(where line->>'state'='pending')::integer required
    from jsonb_array_elements(reconciliation_doc) count_doc
    cross join lateral jsonb_array_elements(count_doc->'lines') line
  )
  select jsonb_build_object('asOf',now_at,'sourceAsOf',now_at,'status','AVAILABLE','quality',case
      when exists(select 1 from stock where is_active and not is_initialized) then 'UNKNOWN'
      when count_state in ('BLOCKED','RECONCILIATION_REQUIRED') or exists(select 1 from stock where expected_quantity_thousandths::numeric<0)
        or exists(select 1 from public.receipt_excess_attention a where a.shop_id=p_shop_id)
        or exists(select 1 from jsonb_array_elements(reconciliation_doc) c cross join lateral jsonb_array_elements(c->'lines') l where l->>'state' in ('pending','pending_investigation')) then 'NEEDS_ATTENTION'
      when count_state='NOT_SUBMITTED' or private.owner_possible_unsynced(p_shop_id) then 'INCOMPLETE' else 'GOOD' end,
    'possibleUnsynced',private.owner_possible_unsynced(p_shop_id),
    'countState',count_state,'countSessionId',v_session_id,'closingAttemptSeq',attempt_seq,
    'counts',jsonb_build_object('physical',count(*),'active',count(*) filter(where is_active),
      'inactive',count(*) filter(where not is_active),
      'negative',count(*) filter(where expected_quantity_thousandths::numeric<0),
      'notInitialized',count(*) filter(where is_active and not is_initialized),
      'sellable',count(*) filter(where is_active and is_sellable),
      'inStockWithThreshold',count(*) filter(where is_active and is_initialized and threshold_thousandths>0 and expected_quantity_thousandths::numeric>threshold_thousandths),
      'outOfStock',count(*) filter(where is_active and is_sellable and is_initialized and expected_quantity_thousandths::numeric=0),
      'lowStock',count(*) filter(where is_active and is_initialized and threshold_thousandths>0 and expected_quantity_thousandths::numeric>0 and expected_quantity_thousandths::numeric<=threshold_thousandths),
      'missingThreshold',count(*) filter(where is_active and is_initialized and threshold_thousandths=0)),
    'unresolvedDiscrepancyCount',(select unresolved from reconciliation),
    'reconciliationRequiredCount',(select required from reconciliation),
    'receivingExceptionCount',(select count(*)::integer from public.receipt_excess_attention where shop_id=p_shop_id),
    'inTransitThousandths',(select coalesce(sum(remaining)*1000,0)::bigint::text from receiving where remaining>0)) into result
  from stock;
  return result;
end $function$;

-- Walk Sales in canonical chronology and stop as soon as 20 Credit-tender
-- Sales are found. The per-sale probe uses the partial Credit payment index.
create function private.owner_recent_credit_sales(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare sale_row record; credit_cents numeric; result jsonb:='[]'::jsonb; found_count integer:=0;
begin
  for sale_row in
    select s.id,s.shop_session_id,s.recorded_at,s.total_cents
    from public.sales s where s.shop_id=p_shop_id order by s.recorded_at desc,s.id desc
  loop
    select sum(sp.amount_cents::numeric) into credit_cents from public.sale_payments sp
      where sp.shop_id=p_shop_id and sp.sale_id=sale_row.id and sp.method='credit';
    if credit_cents is not null then
      result:=result||jsonb_build_array(jsonb_build_object('saleId',sale_row.id,'sessionId',sale_row.shop_session_id,
        'recordedAt',sale_row.recorded_at,'grossCents',sale_row.total_cents::text,'creditCents',credit_cents::text));
      found_count:=found_count+1;
      exit when found_count=20;
    end if;
  end loop;
  return result;
end $function$;
revoke all on function private.owner_recent_credit_sales(uuid) from public,anon,authenticated,service_role;

create function public.owner_credit_summary(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb; now_at timestamptz:=clock_timestamp(); today date:=private.johannesburg_date(clock_timestamp()); sid uuid;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select (x->'currentSession'->>'sessionId')::uuid into sid from (select public.owner_session_windows(p_shop_id) x) q;
  with customers as (
    select c.id,profile.name,profile.surname,st.outstanding_cents,st.available_headroom_cents,st.eligibility_reason,
      ds.overdue_outstanding,ds.has_unpaid_overdue,ds.ban_active,ds.ban_until_exclusive,
      (select min(o.due_on) from public.credit_obligations o where o.shop_id=c.shop_id and o.customer_id=c.id
       and o.original_cents::numeric>coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a where a.shop_id=o.shop_id and a.obligation_id=o.id),0)) oldest_due
    from public.customers c
    left join lateral (select v.name,v.surname from public.customer_profile_versions v where v.shop_id=c.shop_id and v.customer_id=c.id order by v.version_no desc limit 1) profile on true
    cross join lateral private.customer_credit_state_now(p_shop_id,c.id) st
    cross join lateral private.credit_delinquency_state_now(p_shop_id,c.id) ds where c.shop_id=p_shop_id
  )
  select jsonb_build_object('asOf',now_at,'asOfDate',today,'status','AVAILABLE',
    'outstandingCents',coalesce(sum(outstanding_cents::numeric),0)::text,'customerCount',count(*) filter(where outstanding_cents>0),
    'overdueCents',coalesce(sum(overdue_outstanding),0)::text,'overdueCustomers',count(*) filter(where has_unpaid_overdue),
    'bannedCustomers',count(*) filter(where ban_active),
    'customersWithHeadroom',count(*) filter(where available_headroom_cents>0),
    'repaymentsCurrentSessionCents',case when sid is null then null else coalesce((select sum(r.amount_cents::numeric)::text from public.credit_repayments r where r.shop_id=p_shop_id and r.shop_session_id=sid),'0') end,
    'quality',case when count(*) filter(where has_unpaid_overdue)>0 then 'NEEDS_ATTENTION' else 'GOOD' end,
    'recentCreditSales',private.owner_recent_credit_sales(p_shop_id),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('customerRef',left(md5(p_shop_id::text||':'||c.id::text),12),
      'name',c.name,'surname',c.surname,'outstandingCents',c.outstanding_cents::text,'overdueCents',c.overdue_outstanding::text,
      'oldestOpenDueOn',c.oldest_due,'banActive',c.ban_active,'banUntilExclusive',c.ban_until_exclusive,
      'availableHeadroomCents',c.available_headroom_cents::text,'eligibilityReason',c.eligibility_reason)
      order by c.has_unpaid_overdue desc,c.oldest_due nulls last,c.outstanding_cents desc,c.id) from (select * from customers c where c.outstanding_cents>0 order by c.has_unpaid_overdue desc,c.oldest_due nulls last,c.outstanding_cents desc,c.id limit 50) c),'[]'::jsonb))
    into result from customers;
  return result;
end $function$;

create function public.owner_freshness_summary(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare now_at timestamptz:=clock_timestamp(); result jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select jsonb_build_object('asOf',now_at,'status','AVAILABLE',
    'quality',case when exists(select 1 from public.devices d where d.shop_id=p_shop_id and exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id where a.shop_id=d.shop_id and a.device_id=d.id and m.role='worker')
        and not exists(select 1 from public.worker_sync_checkin_heads h where h.shop_id=d.shop_id and h.device_id=d.id)) then 'UNKNOWN'
      when exists(select 1 from public.worker_sync_checkin_heads h join public.shop_memberships m on m.id=h.membership_id
        where h.shop_id=p_shop_id and m.revoked_at is null and m.role='worker' and (now_at-h.observed_at>interval '15 minutes' or h.pending_count>0)) then 'NEEDS_ATTENTION' else 'GOOD' end,
    'lastOperationAt',(select max(o.received_at) from public.operations o where o.shop_id=p_shop_id),
    'devices',coalesce((select jsonb_agg(jsonb_build_object('deviceId',d.id,'observedAt',h.observed_at,'deviceLabel',h.device_label,
      'appVersion',h.app_version,'reportedPendingCount',case when h.device_id is null then null else h.pending_count::text end,
      'enrolled',exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id
        where a.shop_id=d.shop_id and a.device_id=d.id and m.role='worker' and m.revoked_at is null),
      'freshness',case when h.device_id is null then 'UNKNOWN'
        when not exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id
          where a.shop_id=h.shop_id and a.device_id=h.device_id and m.user_id=h.actor_user_id and m.id=h.membership_id and m.role='worker' and m.revoked_at is null) then 'UNKNOWN'
        when now_at-h.observed_at<=interval '15 minutes' then 'CURRENT' when now_at-h.observed_at<=interval '60 minutes' then 'RECENT' else 'STALE' end)
      order by h.observed_at desc nulls last,d.id) from (select * from public.devices x where x.shop_id=p_shop_id
        and exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id
          where a.shop_id=x.shop_id and a.device_id=x.id and m.role='worker') order by x.id limit 20) d
      left join public.worker_sync_checkin_heads h on h.shop_id=d.shop_id and h.device_id=d.id),'[]'::jsonb)) into result;
  return result;
end $function$;

-- Small Home composition: headline facts only, with independent availability
-- so one failed constituent cannot be misrepresented as zero activity.
create function public.owner_home_summary(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare now_at timestamptz:=clock_timestamp(); sessions jsonb; sales jsonb; cash jsonb; stock jsonb; credit jsonb; attention jsonb; fresh jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  begin sessions:=public.owner_session_windows(p_shop_id); exception when others then sessions:=jsonb_build_object('status','UNAVAILABLE'); end;
  begin sales:=public.owner_sales_summary(p_shop_id,'TODAY'); exception when others then sales:=jsonb_build_object('status','UNAVAILABLE','quality','UNKNOWN'); end;
  begin cash:=public.owner_cash_summary(p_shop_id); exception when others then cash:=jsonb_build_object('status','UNAVAILABLE','quality','UNKNOWN'); end;
  begin stock:=public.owner_stock_summary(p_shop_id); exception when others then stock:=jsonb_build_object('status','UNAVAILABLE','quality','UNKNOWN'); end;
  begin credit:=public.owner_credit_summary(p_shop_id); exception when others then credit:=jsonb_build_object('status','UNAVAILABLE','quality','UNKNOWN'); end;
  begin attention:=public.owner_attention_page(p_shop_id,100,null); exception when others then attention:=jsonb_build_object('status','UNAVAILABLE'); end;
  begin fresh:=public.owner_freshness_summary(p_shop_id); exception when others then fresh:=jsonb_build_object('status','UNAVAILABLE','quality','UNKNOWN'); end;
  return jsonb_build_object('asOf',now_at,
    'quality',case when sessions->>'status'='UNAVAILABLE' or sales->>'quality'='UNKNOWN' or cash->>'quality'='UNKNOWN' or stock->>'quality'='UNKNOWN' or credit->>'quality'='UNKNOWN' or fresh->>'quality'='UNKNOWN' or attention->>'status'='UNAVAILABLE' then 'UNKNOWN'
      when coalesce(sales->>'quality','GOOD')='NEEDS_ATTENTION' or coalesce(cash->>'quality','GOOD')='NEEDS_ATTENTION' or coalesce(stock->>'quality','GOOD')='NEEDS_ATTENTION' or coalesce(credit->>'quality','GOOD')='NEEDS_ATTENTION' or coalesce(fresh->>'quality','GOOD')='NEEDS_ATTENTION' or coalesce((attention->'totals'->>'actionable')::integer,0)>0 then 'NEEDS_ATTENTION'
      when sessions->>'status'='NO_CURRENT_BUSINESS_SESSION' or sales->>'status'='UNAVAILABLE' or cash->>'status'='UNAVAILABLE' or stock->>'status'='UNAVAILABLE' or credit->>'status'='UNAVAILABLE' or attention->>'status'='UNAVAILABLE' or fresh->>'status'='UNAVAILABLE' or sales->>'quality'='INCOMPLETE' or cash->>'quality'='INCOMPLETE' or stock->>'quality'='INCOMPLETE' or credit->>'quality'='INCOMPLETE' or fresh->>'quality'='INCOMPLETE' then 'INCOMPLETE' else 'GOOD' end,
    'currentSession',case when sessions->>'status'='UNAVAILABLE' then jsonb_build_object('status','UNAVAILABLE') else jsonb_build_object('status',sessions->>'status','session',case when sessions->'currentSession' is null or sessions->'currentSession'='null'::jsonb then null else jsonb_build_object('sessionId',sessions->'currentSession'->'sessionId','state',sessions->'currentSession'->'state','businessDate',sessions->'currentSession'->'businessDate','inProgress',sessions->'currentSession'->'inProgress') end) end,
    'sales',jsonb_build_object('status',sales->>'status','quality',sales->>'quality','grossSalesCents',sales->'grossSalesCents','transactionCount',sales->'transactionCount'),
    'cash',jsonb_build_object('status',cash->>'status','quality',cash->>'quality','basisState',cash->'basisState','expectedCents',cash->'expectedCents','countState',cash->'countState','varianceCents',cash->'latestCount'->'varianceCents','possibleUnsynced',cash->'possibleUnsynced'),
    'stock',jsonb_build_object('status',stock->>'status','quality',stock->>'quality','counts',stock->'counts','countState',stock->'countState','possibleUnsynced',stock->'possibleUnsynced'),
    'credit',jsonb_build_object('status',credit->>'status','quality',credit->>'quality','outstandingCents',credit->'outstandingCents','overdueCents',credit->'overdueCents','bannedCustomers',credit->'bannedCustomers'),
    'attention',jsonb_build_object('status',attention->>'status','actionableCount',attention->'totals'->'actionable','hasMore',attention->'hasMore'),
    'freshness',jsonb_build_object('status',fresh->>'status','quality',fresh->>'quality','devices',coalesce((select jsonb_agg(jsonb_build_object('freshness',d->>'freshness') order by d->>'freshness') from jsonb_array_elements(coalesce(fresh->'devices','[]'::jsonb)) d),'[]'::jsonb)));
end $function$;

-- The item list and totals derive from one canonical grouped set. Pages are
-- cursor-paginated with a hard maximum of 100 items.
create function public.owner_attention_page(p_shop_id uuid,p_limit integer default 100,p_cursor jsonb default null)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare items jsonb; asof timestamptz:=clock_timestamp(); lim integer; total_items integer; next_cursor jsonb; totals_json jsonb;
  cursor_time timestamptz; cursor_id text; cursor_severity integer; cursor_category integer;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_limit is null or p_limit<1 then raise exception 'invalid_limit' using errcode='22023'; end if;
  lim:=least(p_limit,100);
  if p_cursor is not null then
    if jsonb_typeof(p_cursor)<>'object' or (select count(*) from jsonb_object_keys(p_cursor))<>4
      or not(p_cursor?'severityRank' and p_cursor?'categoryRank' and p_cursor?'openedAt' and p_cursor?'attentionId') then
      raise exception 'invalid_cursor' using errcode='22023';
    end if;
    begin cursor_time:=(p_cursor->>'openedAt')::timestamptz; cursor_id:=p_cursor->>'attentionId';
      cursor_severity:=(p_cursor->>'severityRank')::integer; cursor_category:=(p_cursor->>'categoryRank')::integer;
      if cursor_time is null or cursor_id is null or length(cursor_id)>128 or cursor_severity not between 1 and 4 or cursor_category not between 1 and 6 then raise exception 'bad cursor'; end if;
    exception when others then raise exception 'invalid_cursor' using errcode='22023'; end;
  end if;
  with op_items as (
    select jsonb_build_object('attentionId','operation:'||o.operation_id,'type',
      case when o.state='awaiting_dependencies' then case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then 'A2' else 'W7' end
        when o.state='needs_attention' then case when e.risk='NO_EXTERNAL_EFFECT' then 'A1' else 'C1' end
        when e.risk='NO_EXTERNAL_EFFECT' then 'A1' else case when e.offline_ack then 'C1' else 'A1' end end,
      'severity',case when o.state='awaiting_dependencies' then case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then 'ACTION_REQUIRED' else 'WARNING' end
        when o.state='needs_attention' and e.risk<>'NO_EXTERNAL_EFFECT' then 'CRITICAL'
        when o.state='rejected' and e.risk='NO_EXTERNAL_EFFECT' then 'INFORMATIONAL'
        when o.state='rejected' and e.offline_ack then 'CRITICAL' else 'ACTION_REQUIRED' end,
      'effectRisk',e.risk,'status','OPEN','openedAt',o.received_at,
      'canonicalRef',jsonb_build_object('kind','operation','id',o.operation_id,'sessionId',o.shop_session_id),
      'titleCode',case when o.state='awaiting_dependencies' then case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then 'A2' else 'W7' end
        when o.state='needs_attention' then case when e.risk='NO_EXTERNAL_EFFECT' then 'A1' else 'C1' end
        when e.risk='NO_EXTERNAL_EFFECT' then 'A1' else case when e.offline_ack then 'C1' else 'A1' end end,
      'params',jsonb_build_object('reasonCode','operation_needs_attention','payloadVersion',o.payload_version),
      'childReasons',(case when o.state='awaiting_dependencies' then jsonb_build_array(jsonb_build_object('reasonCode','awaiting_dependencies','canonicalRef',jsonb_build_object('kind','shop_session','id',s.id),'severity','ACTION_REQUIRED')) else '[]'::jsonb end) ||
        (case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then jsonb_build_array(jsonb_build_object('reasonCode','closing_blocked_by_operation','canonicalRef',jsonb_build_object('kind','operation','id',o.operation_id,'sessionId',s.id),'severity','ACTION_REQUIRED')) else '[]'::jsonb end),
      'actionRoute','attention','quality',case when o.state='awaiting_dependencies' then 'INCOMPLETE' else 'NEEDS_ATTENTION' end,'sourceLatestAt',o.received_at) item
    from public.operations o join public.shop_sessions s on s.shop_id=o.shop_id and s.id=o.shop_session_id
    cross join lateral (select private.owner_operation_effect_risk(o.shop_id,o.operation_id,o.operation_type) risk,
      (o.operation_type in ('sale.create','expense.record') and o.payload_version=2) as offline_ack
    ) e
    where o.shop_id=p_shop_id and o.state in ('awaiting_dependencies','rejected','needs_attention')
      and not (o.state='rejected' and e.risk='NO_EXTERNAL_EFFECT')
  ), cash_items as (
    select jsonb_build_object('attentionId','cash_variance:'||c.id,'type','A4','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',c.recorded_at,'canonicalRef',jsonb_build_object('kind','cash_count','id',c.id,'sessionId',c.shop_session_id,'attemptSeq',c.closing_attempt_seq),
      'titleCode','A4','params',jsonb_build_object('amountCents',c.variance_cents::text,'reasonCode',case when r.disposition='REOPENED' then 'cash_variance_reopened' else 'cash_variance_unreviewed' end),
      'childReasons','[]'::jsonb,'actionRoute','cash','quality','NEEDS_ATTENTION','sourceLatestAt',c.recorded_at) item
    from public.cash_counts c left join lateral (select rv.disposition from public.owner_cash_variance_reviews rv where rv.shop_id=c.shop_id and rv.cash_count_id=c.id order by rv.revision desc limit 1) r on true
    where c.shop_id=p_shop_id and c.variance_cents::numeric<>0 and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id)
      and r.disposition is distinct from 'REVIEWED'
  ), basis_items as (
    select jsonb_build_object('attentionId','basis_unverified:'||p.shop_session_id,'type','W6','severity','WARNING','effectRisk',null,
      'status','OPEN','openedAt',s.opened_at,'canonicalRef',jsonb_build_object('kind','shop_session','id',s.id),
      'titleCode','W6','params',jsonb_build_object('reasonCode','basis_unverified'),
      'childReasons','[]'::jsonb,'actionRoute','cash','quality','UNKNOWN','sourceLatestAt',s.opened_at) item
    from public.cash_position_view p join public.shop_sessions s on s.shop_id=p.shop_id and s.id=p.shop_session_id
    where p.shop_id=p_shop_id and p.basis_source='carried_uncounted'
      and s.id=(select (x->'currentSession'->>'sessionId')::uuid from (select public.owner_session_windows(p_shop_id) x) q)
  ), closing_items as (
    select jsonb_build_object('attentionId','closing:'||s.id||':'||(prereq.prereq_json->>'closingAttemptSeq'),'type','A3','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',h.changed_at,'canonicalRef',jsonb_build_object('kind','shop_session','id',s.id,'sessionId',s.id,'attemptSeq',(prereq.prereq_json->>'closingAttemptSeq')::integer),
      'titleCode','A3','params',jsonb_build_object('smallInteger',jsonb_array_length(prereq.prereq_json->'missingItems'),'reasonCode',case when prereq.prereq_json->'missingItems' ? 'cash_count_missing' then 'cash_count_missing' else 'stock_count_missing' end),
      'childReasons',coalesce((select jsonb_agg(jsonb_build_object('reasonCode',missing.value#>>'{}','canonicalRef',jsonb_build_object('kind','shop_session','id',s.id,'sessionId',s.id,'attemptSeq',(prereq.prereq_json->>'closingAttemptSeq')::integer),'severity','ACTION_REQUIRED'))
        from jsonb_array_elements(prereq.prereq_json->'missingItems') missing(value)),'[]'::jsonb),
      'actionRoute','attention','quality','INCOMPLETE','sourceLatestAt',h.changed_at) item
    from (select * from public.shop_sessions where shop_id=p_shop_id and state='closing'
      and exists(select 1 from public.closing_regime_activations a where a.shop_id=p_shop_id)) s
    cross join lateral (select public.get_session_close_prerequisites(p_shop_id,s.id) prereq_json) prereq
    join lateral (select history.changed_at from public.shop_session_state_history history where history.shop_id=s.shop_id and history.session_id=s.id and history.to_state='closing' order by history.seq desc limit 1) h on true
    where jsonb_array_length(prereq.prereq_json->'missingItems')>0
  ), stock_items as (
    select jsonb_build_object('attentionId','stock_negative:'||p.id||':'||m.movement_id,'type','A7','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',m.recorded_at,'canonicalRef',jsonb_build_object('kind','product','id',p.id),
      'titleCode','A7','params',jsonb_build_object('quantityThousandths',b.expected_quantity_thousandths,'productName',p.name,'reasonCode','negative_expected_stock'),
      'childReasons','[]'::jsonb,'actionRoute','stock','quality','NEEDS_ATTENTION','sourceLatestAt',m.recorded_at) item
    from public.inventory_balance_view b join public.products p on p.shop_id=b.shop_id and p.id=b.product_id
    join lateral (
      with balances as (
        select movement.id movement_id,movement.recorded_at,
          sum(movement.quantity_delta) over(order by movement.recorded_at,movement.id) balance
        from public.inventory_movements movement where movement.shop_id=b.shop_id and movement.product_id=b.product_id
      ), transitions as (
        select balances.*,lag(balance,1,0) over(order by recorded_at,movement_id) prior_balance from balances
      ) select movement_id,recorded_at from transitions where balance<0 and prior_balance>=0 order by recorded_at desc,movement_id desc limit 1
    ) m on true
    where b.shop_id=p_shop_id and b.expected_quantity_thousandths::numeric<0
  ), deposit_items as (
    select jsonb_build_object('attentionId','deposit_variance:'||d.id,'type','W1','severity','WARNING','effectRisk',null,
      'status','OPEN','openedAt',d.recorded_at,'canonicalRef',jsonb_build_object('kind','deposit','id',d.id,'sessionId',d.shop_session_id),
      'titleCode','W1','params',jsonb_build_object('amountCents',d.variance_cents::text,'reasonCode','deposit_variance'),
      'childReasons','[]'::jsonb,'actionRoute','cash','quality','NEEDS_ATTENTION','sourceLatestAt',d.recorded_at) item
    from public.bank_deposits d join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id
    where d.shop_id=p_shop_id and d.variance_cents::numeric<>0 and s.state<>'closed'
  ), stock_level_items as (
    select jsonb_build_object('attentionId',case when state='low_stock' then 'stock_level:'||product_id||':low' else 'stock_level:'||product_id||':out' end,
      'type',case when state='low_stock' then 'W2' else 'W3' end,'severity','WARNING','effectRisk',null,'status','OPEN',
      'openedAt',private.owner_stock_level_opened_at(p_shop_id,product_id,state,expected::numeric/1000,threshold,threshold_changed_at,product_created_at),
      'canonicalRef',jsonb_build_object('kind','product','id',product_id),
      'titleCode',case when state='low_stock' then 'W2' else 'W3' end,
      'params',jsonb_build_object('quantityThousandths',expected,'reasonCode',case when state='low_stock' then 'low_stock' else 'out_of_stock' end),
      'childReasons','[]'::jsonb,'actionRoute','stock','quality','NEEDS_ATTENTION','sourceLatestAt',null) item
    from (select b.product_id,b.expected_quantity_thousandths expected,p.created_at product_created_at,
      t.low_stock_threshold threshold,
      (select h.effective_at from public.product_stock_threshold_history h where h.shop_id=b.shop_id and h.product_id=b.product_id order by h.version desc limit 1) threshold_changed_at,
      case when b.expected_quantity_thousandths::numeric=0 then 'out_of_stock' else 'low_stock' end state
      from public.inventory_balance_view b join public.products p on p.shop_id=b.shop_id and p.id=b.product_id
      left join lateral (select h.low_stock_threshold from public.product_stock_threshold_history h where h.shop_id=b.shop_id and h.product_id=b.product_id order by h.version desc limit 1) t on true
      where b.shop_id=p_shop_id and b.is_active and b.is_initialized and ((b.expected_quantity_thousandths::numeric=0 and b.is_sellable) or (t.low_stock_threshold is not null and b.expected_quantity_thousandths::numeric>0 and b.expected_quantity_thousandths::numeric<=t.low_stock_threshold*1000))) stock
  ), threshold_items as (
    select jsonb_build_object('attentionId','unthresholded:'||p_shop_id,'type','I1','severity','INFORMATIONAL','effectRisk',null,
      'status','OPEN','openedAt',min(p.created_at),'canonicalRef',jsonb_build_object('kind','shop','id',p_shop_id),
      'titleCode','I1','params',jsonb_build_object('productCount',count(*)::integer,'reasonCode','unthresholded_product'),
      'childReasons',coalesce((select jsonb_agg(jsonb_build_object('reasonCode','unthresholded_product',
        'canonicalRef',jsonb_build_object('kind','product','id',bp.product_id),'severity','INFORMATIONAL') order by bp.product_id)
        from (select b.product_id from public.inventory_balance_view b left join lateral (select h.low_stock_threshold from public.product_stock_threshold_history h where h.shop_id=b.shop_id and h.product_id=b.product_id order by h.version desc limit 1) t on true
          where b.shop_id=p_shop_id and b.is_active and b.is_initialized and t.low_stock_threshold is null order by b.product_id limit 10) bp),'[]'::jsonb),
      'actionRoute','stock','quality','GOOD','sourceLatestAt',null) item
    from public.inventory_balance_view b join public.products p on p.shop_id=b.shop_id and p.id=b.product_id
    left join lateral (select h.low_stock_threshold from public.product_stock_threshold_history h where h.shop_id=b.shop_id and h.product_id=b.product_id order by h.version desc limit 1) t on true
    where b.shop_id=p_shop_id and b.is_active and b.is_initialized and t.low_stock_threshold is null
    having count(*)>0
  ), excess_items as (
    select jsonb_build_object('attentionId','excess_report:'||a.id,'type','A8','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',a.recorded_at,'canonicalRef',jsonb_build_object('kind','receipt_report','id',a.id),
      'titleCode','A8','params',jsonb_build_object('quantityThousandths',(a.submitted_thousandths-a.remaining_thousandths)::text,
        'productName',left(pl.product_name,80),'reasonCode','excess_delivery'),
      'childReasons','[]'::jsonb,'actionRoute','stock','quality','NEEDS_ATTENTION','sourceLatestAt',a.recorded_at) item
    from public.receipt_excess_attention a join public.purchase_lines pl on pl.shop_id=a.shop_id and pl.id=a.purchase_line_id
    where a.shop_id=p_shop_id
  ), credit_items as (
    select jsonb_build_object('attentionId',case when has_unpaid_overdue then 'credit_overdue:'||customer_id else 'credit_ban:'||customer_id end,
      'type',case when has_unpaid_overdue then 'A9' else 'W4' end,'severity',case when has_unpaid_overdue then 'ACTION_REQUIRED' else 'WARNING' end,
      'effectRisk',null,'status','OPEN','openedAt',coalesce(first_overdue_at,ban_started_on::timestamptz,customer_created_at),'canonicalRef',jsonb_build_object('kind','customer','id',customer_id),
      'titleCode',case when has_unpaid_overdue then 'A9' else 'W4' end,
      'params',jsonb_build_object('amountCents',overdue_outstanding::text,'reasonCode',case when has_unpaid_overdue then 'overdue_obligation' else 'credit_ban_active' end),
      'childReasons',case when has_unpaid_overdue and ban_active then jsonb_build_array(jsonb_build_object('reasonCode','credit_ban_active',
        'canonicalRef',jsonb_build_object('kind','customer','id',customer_id),'severity','WARNING')) else '[]'::jsonb end,
      'actionRoute','credit','quality','NEEDS_ATTENTION','sourceLatestAt',null) item
    from (select c.id customer_id,d.overdue_outstanding,d.has_unpaid_overdue,d.ban_active,d.ban_start_on ban_started_on, c.created_at customer_created_at,
        (select min(o.due_on)::timestamptz from public.credit_obligations o where o.shop_id=c.shop_id and o.customer_id=c.id
          and o.due_on<=private.johannesburg_date(asof)
          and o.original_cents::numeric>coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a
            where a.shop_id=o.shop_id and a.obligation_id=o.id),0)) first_overdue_at
      from public.customers c cross join lateral private.credit_delinquency_state_now(p_shop_id,c.id) d where c.shop_id=p_shop_id
      and (d.has_unpaid_overdue or d.ban_active)) credit
    where has_unpaid_overdue or ban_active
  ), discrepancy_items as (
    select jsonb_build_object('attentionId','stock_discrepancy:'||(count_doc->>'countId')||':'||(line->>'productId'),'type','A6','severity','ACTION_REQUIRED','effectRisk',null,
      'status','OPEN','openedAt',count_doc->>'recordedAt','canonicalRef',jsonb_build_object('kind','stock_count','id',count_doc->>'countId','sessionId',count_doc->>'sessionId','attemptSeq',(count_doc->>'closingAttemptSeq')::integer),
      'titleCode','A6','params',jsonb_build_object('quantityThousandths',line->>'differenceThousandths',
        'reasonCode',case when line->>'state'='pending_investigation' then 'stock_discrepancy_blocked' else 'stock_discrepancy_unresolved' end),
      'childReasons',case when line->>'state'='pending_investigation' then coalesce((
        select jsonb_agg(jsonb_build_object('reasonCode','stock_discrepancy_blocked',
          'canonicalRef',jsonb_build_object('kind','operation','id',op->>'operationId'),'severity','ACTION_REQUIRED') order by op->>'operationId')
        from (select value op from jsonb_array_elements(line->'unresolvedOperations') limit 10) blocked),
        jsonb_build_array(jsonb_build_object('reasonCode','stock_discrepancy_blocked',
          'canonicalRef',jsonb_build_object('kind','stock_count','id',count_doc->>'countId'),'severity','ACTION_REQUIRED')))
        else '[]'::jsonb end,
      'actionRoute','stock','quality','NEEDS_ATTENTION','sourceLatestAt',count_doc->>'recordedAt') item
    from jsonb_array_elements(private.owner_current_stock_reconciliation(p_shop_id)) count_doc
    cross join lateral jsonb_array_elements(count_doc->'lines') line
    where line->>'state' in ('pending','pending_investigation')
  ), freshness_items as (
    select jsonb_build_object('attentionId','device_freshness:'||d.id,'type','W5','severity','WARNING','effectRisk',null,
      'status','OPEN','openedAt',coalesce(h.observed_at,d.first_seen_at),
      'canonicalRef',jsonb_build_object('kind','device','id',d.id),
      'titleCode','W5','params',jsonb_build_object('reasonCode',case when not enrollment.enrolled or (h.device_id is not null and not enrollment.valid_head) then 'device_not_enrolled' when coalesce(h.pending_count,0)>0 then 'worker_pending_work' when fresh.freshness='UNKNOWN' then 'worker_checkin_unknown' else 'worker_checkin_stale' end,
      'smallInteger',case when h.device_id is null then null else least(h.pending_count,10000) end),
      'childReasons','[]'::jsonb,'actionRoute','system','quality',case when fresh.freshness='UNKNOWN' then 'UNKNOWN' else 'NEEDS_ATTENTION' end,
      'sourceLatestAt',h.observed_at) item
    from public.devices d
    left join public.worker_sync_checkin_heads h on h.shop_id=d.shop_id and h.device_id=d.id
    cross join lateral (select
      exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id
        where a.shop_id=d.shop_id and a.device_id=d.id and m.role='worker' and m.revoked_at is null) enrolled,
      exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id
        where a.shop_id=d.shop_id and a.device_id=d.id and m.user_id=h.actor_user_id and m.id=h.membership_id
          and m.role='worker' and m.revoked_at is null) valid_head) enrollment
    cross join lateral (select case when h.device_id is null or not enrollment.valid_head then 'UNKNOWN'
      when asof-h.observed_at<=interval '15 minutes' then 'CURRENT'
      when asof-h.observed_at<=interval '60 minutes' then 'RECENT' else 'STALE' end freshness) fresh
    where d.shop_id=p_shop_id
      and exists(select 1 from public.device_actors a join public.shop_memberships m on m.id=a.membership_id
        where a.shop_id=d.shop_id and a.device_id=d.id and m.role='worker')
      and (fresh.freshness<>'CURRENT' or coalesce(h.pending_count,0)>0 or not enrollment.enrolled)
  ), all_items as (select item from op_items union all select item from cash_items union all select item from basis_items union all select item from closing_items union all select item from stock_items
    union all select item from deposit_items union all select item from stock_level_items union all select item from threshold_items
    union all select item from excess_items union all select item from credit_items union all select item from discrepancy_items union all select item from freshness_items),
  ranked as (select item,
      case item->>'severity' when 'CRITICAL' then 1 when 'ACTION_REQUIRED' then 2 when 'WARNING' then 3 else 4 end severity_rank,
      case when item->>'type' in ('A3','A4','W1','W6') or (item->>'type' in ('C1','A1','A2','W7') and item->>'effectRisk' in ('POSSIBLE_CASH_CUSTODY','POSSIBLE_EXTERNAL_PAYMENT','POSSIBLE_COMBINED')) then 1
        when item->>'type' in ('A6','A7','A8') then 2 when item->>'type' in ('C1','A1','A2','W7') then 3
        when item->>'type' in ('A9','W4') then 4 when item->>'type' in ('W2','W3','I1') then 5 else 6 end category_rank,
      (item->>'openedAt')::timestamptz opened_at,item->>'attentionId' attention_id from all_items),
  bounded as (select * from ranked where cursor_time is null or (severity_rank,category_rank,opened_at,attention_id)>(cursor_severity,cursor_category,cursor_time,cursor_id)
    order by severity_rank,category_rank,opened_at,attention_id limit lim+1),
  numbered as (select bounded.*,row_number() over(order by severity_rank,category_rank,opened_at,attention_id) rn from bounded),
  totals as (select count(*)::integer open_parents,
      count(*) filter(where item->>'severity'='CRITICAL')::integer critical,
      count(*) filter(where item->>'severity'='ACTION_REQUIRED')::integer action_required,
      count(*) filter(where item->>'severity'='WARNING')::integer warning,
      count(*) filter(where item->>'severity'='INFORMATIONAL')::integer informational,
      count(*) filter(where item->>'severity' in ('CRITICAL','ACTION_REQUIRED'))::integer actionable,
      count(*) filter(where category_rank=1)::integer cash_integrity,count(*) filter(where category_rank=2)::integer stock_integrity,
      count(*) filter(where category_rank=3)::integer unresolved_operations,count(*) filter(where category_rank=4)::integer credit,
      count(*) filter(where category_rank=5)::integer stock_level,count(*) filter(where category_rank=6)::integer freshness,
      count(*) filter(where item->>'effectRisk'='NO_EXTERNAL_EFFECT')::integer no_effect,
      count(*) filter(where item->>'effectRisk'='POSSIBLE_CASH_CUSTODY')::integer cash_effect,
      count(*) filter(where item->>'effectRisk'='POSSIBLE_EXTERNAL_PAYMENT')::integer payment_effect,
      count(*) filter(where item->>'effectRisk'='POSSIBLE_PHYSICAL_GOODS')::integer physical_effect,
      count(*) filter(where item->>'effectRisk'='POSSIBLE_COMBINED')::integer combined_effect,
      count(*) filter(where item->>'effectRisk'='UNKNOWN_EFFECT')::integer unknown_effect from ranked)
  select coalesce((select jsonb_agg(item order by severity_rank,category_rank,opened_at,attention_id) filter(where rn<=lim) from numbered),'[]'::jsonb),
    totals.open_parents,
    (select jsonb_build_object('severityRank',severity_rank,'categoryRank',category_rank,'openedAt',opened_at,'attentionId',attention_id) from numbered where rn=lim and exists(select 1 from numbered where rn=lim+1)),
    jsonb_build_object('openParents',totals.open_parents,'critical',totals.critical,'actionRequired',totals.action_required,'warning',totals.warning,'informational',totals.informational,'actionable',totals.actionable,
      'categories',jsonb_build_object('cashIntegrity',totals.cash_integrity,'stockIntegrity',totals.stock_integrity,'unresolvedOperations',totals.unresolved_operations,'credit',totals.credit,'stockLevel',totals.stock_level,'freshness',totals.freshness),
      'effectRisk',jsonb_build_object('NO_EXTERNAL_EFFECT',totals.no_effect,'POSSIBLE_CASH_CUSTODY',totals.cash_effect,'POSSIBLE_EXTERNAL_PAYMENT',totals.payment_effect,'POSSIBLE_PHYSICAL_GOODS',totals.physical_effect,'POSSIBLE_COMBINED',totals.combined_effect,'UNKNOWN_EFFECT',totals.unknown_effect))
    into items,total_items,next_cursor,totals_json from totals;
  return jsonb_build_object('asOf',asof,'status','AVAILABLE','items',items,'count',total_items,'totals',totals_json,'hasMore',next_cursor is not null,'nextCursor',next_cursor);
end $function$;

create function public.owner_activity_page(p_shop_id uuid,p_limit integer default 100,p_cursor jsonb default null)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare lim integer; items jsonb; next_cursor jsonb; now_at timestamptz:=clock_timestamp(); cursor_time timestamptz; cursor_id text;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_limit is null or p_limit<1 then raise exception 'invalid_limit' using errcode='22023'; end if;
  lim:=least(p_limit,100);
  if p_cursor is not null then
    if jsonb_typeof(p_cursor)<>'object' or (select count(*) from jsonb_object_keys(p_cursor))<>2 or not(p_cursor?'serverTime' and p_cursor?'eventId') then
      raise exception 'invalid_cursor' using errcode='22023';
    end if;
    begin cursor_time:=(p_cursor->>'serverTime')::timestamptz; cursor_id:=p_cursor->>'eventId';
      if cursor_time is null or cursor_id is null or length(cursor_id)>80 then raise exception 'bad cursor'; end if;
    exception when others then raise exception 'invalid_cursor' using errcode='22023'; end;
  end if;
  with events as (
    -- Cursor and limit are applied independently to every canonical source.
    -- A source's first lim+1 rows are sufficient for the global first lim+1.
    (select * from (select h.changed_at at,'session.'||lower(h.to_state::text) type,coalesce(h.actor_role::text,'unknown') actor,jsonb_build_object('kind','shop_session','id',h.session_id) ref,'session_state_changed' summary,'session:'||h.id::text id from public.shop_session_state_history h where h.shop_id=p_shop_id and (cursor_time is null or (h.changed_at,'session:'||h.id::text)<(cursor_time,cursor_id)) order by h.changed_at desc,('session:'||h.id::text) desc limit lim+1) q)
    union all (select * from (select s.recorded_at at,'sale.recorded' type,o.actor_role::text actor,jsonb_build_object('kind','sale','id',s.id) ref,'sale_recorded' summary,'sale:'||s.id::text id from public.sales s join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id where s.shop_id=p_shop_id and (cursor_time is null or (s.recorded_at,'sale:'||s.id::text)<(cursor_time,cursor_id)) order by s.recorded_at desc,('sale:'||s.id::text) desc limit lim+1) q)
    union all (select * from (select e.recorded_at at,'expense.recorded' type,o.actor_role::text actor,jsonb_build_object('kind','operation','id',e.operation_id) ref,'expense_recorded' summary,'expense:'||e.id::text id from public.expenses e join public.operations o on o.shop_id=e.shop_id and o.operation_id=e.operation_id where e.shop_id=p_shop_id and (cursor_time is null or (e.recorded_at,'expense:'||e.id::text)<(cursor_time,cursor_id)) order by e.recorded_at desc,('expense:'||e.id::text) desc limit lim+1) q)
    union all (select * from (select d.recorded_at at,'deposit.recorded' type,o.actor_role::text actor,jsonb_build_object('kind','deposit','id',d.id) ref,'deposit_recorded' summary,'deposit:'||d.id::text id from public.bank_deposits d join public.operations o on o.shop_id=d.shop_id and o.operation_id=d.operation_id where d.shop_id=p_shop_id and (cursor_time is null or (d.recorded_at,'deposit:'||d.id::text)<(cursor_time,cursor_id)) order by d.recorded_at desc,('deposit:'||d.id::text) desc limit lim+1) q)
    union all (select * from (select c.recorded_at at,'cash.counted' type,o.actor_role::text actor,jsonb_build_object('kind','cash_count','id',c.id) ref,'cash_count_submitted' summary,'cash_count:'||c.id::text id from public.cash_counts c join public.operations o on o.shop_id=c.shop_id and o.operation_id=c.operation_id where c.shop_id=p_shop_id and (cursor_time is null or (c.recorded_at,'cash_count:'||c.id::text)<(cursor_time,cursor_id)) order by c.recorded_at desc,('cash_count:'||c.id::text) desc limit lim+1) q)
    union all (select * from (select c.recorded_at at,'stock.count_submitted' type,o.actor_role::text actor,jsonb_build_object('kind','stock_count','id',c.id) ref,'stock_count_submitted' summary,'stock_count:'||c.id::text id from public.stock_counts c join public.operations o on o.shop_id=c.shop_id and o.operation_id=c.operation_id where c.shop_id=p_shop_id and c.validity='valid' and (cursor_time is null or (c.recorded_at,'stock_count:'||c.id::text)<(cursor_time,cursor_id)) order by c.recorded_at desc,('stock_count:'||c.id::text) desc limit lim+1) q)
    union all (select * from (select d.recorded_at at,'stock.reconciliation_decided' type,o.actor_role::text actor,jsonb_build_object('kind','stock_count','id',d.count_id) ref,'stock_reconciliation_decided' summary,'reconciliation:'||d.id::text id from public.stock_reconciliation_decisions d join public.operations o on o.shop_id=d.shop_id and o.operation_id=d.operation_id where d.shop_id=p_shop_id and (cursor_time is null or (d.recorded_at,'reconciliation:'||d.id::text)<(cursor_time,cursor_id)) order by d.recorded_at desc,('reconciliation:'||d.id::text) desc limit lim+1) q)
    union all (select * from (select r.recorded_at at,'credit.repayment_recorded' type,o.actor_role::text actor,jsonb_build_object('kind','customer','id',r.customer_id) ref,'credit_repayment_recorded' summary,'repayment:'||r.id::text id from public.credit_repayments r join public.operations o on o.shop_id=r.shop_id and o.operation_id=r.operation_id where r.shop_id=p_shop_id and (cursor_time is null or (r.recorded_at,'repayment:'||r.id::text)<(cursor_time,cursor_id)) order by r.recorded_at desc,('repayment:'||r.id::text) desc limit lim+1) q)
    union all (select * from (select t.effective_at at,'stock.threshold_changed' type,'unknown'::text actor,jsonb_build_object('kind','product','id',t.product_id) ref,'stock_threshold_changed' summary,'threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0') id from public.product_stock_threshold_history t where t.shop_id=p_shop_id and (cursor_time is null or (t.effective_at,'threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0'))<(cursor_time,cursor_id)) order by t.effective_at desc,('threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0')) desc limit lim+1) q)
    union all (select * from (select c.created_at at,case when c.mode='exception' then 'session.exception_closed' else 'session.closed' end type,coalesce(h.actor_role::text,'unknown') actor,jsonb_build_object('kind','shop_session','id',c.session_id) ref,case when c.mode='exception' then 'session_exception_closed' else 'session_closed' end summary,'close:'||c.close_id::text id from public.shop_session_closes c left join public.shop_session_state_history h on h.shop_id=c.shop_id and h.session_id=c.session_id and h.seq=c.closed_history_seq where c.shop_id=p_shop_id and (cursor_time is null or (c.created_at,'close:'||c.close_id::text)<(cursor_time,cursor_id)) order by c.created_at desc,('close:'||c.close_id::text) desc limit lim+1) q)
    union all (select * from (select r.recorded_at at,'cash_variance.'||lower(r.disposition) type,coalesce(r.actor_role::text,'unknown') actor,jsonb_build_object('kind','cash_count','id',r.cash_count_id) ref,'cash_variance_review_'||lower(r.disposition) summary,'cash_review:'||r.review_command_id::text id from public.owner_cash_variance_reviews r where r.shop_id=p_shop_id and (cursor_time is null or (r.recorded_at,'cash_review:'||r.review_command_id::text)<(cursor_time,cursor_id)) order by r.recorded_at desc,('cash_review:'||r.review_command_id::text) desc limit lim+1) q)
    union all (select * from (select o.received_at at,'operation.'||o.state type,o.actor_role::text actor,jsonb_build_object('kind','operation','id',o.operation_id) ref,'operation_requires_attention' summary,'operation:'||o.operation_id::text id from public.operations o where o.shop_id=p_shop_id and o.state in ('needs_attention','rejected') and (cursor_time is null or (o.received_at,'operation:'||o.operation_id::text)<(cursor_time,cursor_id)) order by o.received_at desc,('operation:'||o.operation_id::text) desc limit lim+1) q)
  ), picked as (select * from events order by at desc,id desc limit lim+1),
  numbered as (select picked.*,row_number() over(order by at desc,id desc) rn from picked)
  select coalesce(jsonb_agg(jsonb_build_object('eventType',type,'actorRole',actor,'serverTime',at,'canonicalRef',ref,'summaryCode',summary) order by at desc,id desc) filter(where rn<=lim),'[]'::jsonb),
    (select jsonb_build_object('serverTime',at,'eventId',id) from numbered where rn=lim and exists(select 1 from numbered where rn=lim+1))
    into items,next_cursor from numbered;
  return jsonb_build_object('asOf',now_at,'status','AVAILABLE','items',items,'limit',lim,'hasMore',next_cursor is not null,'nextCursor',next_cursor);
end $function$;

revoke all on function public.owner_session_windows(uuid),public.owner_sales_summary(uuid,text),public.owner_cash_summary(uuid),
  public.owner_stock_summary(uuid),public.owner_credit_summary(uuid),public.owner_freshness_summary(uuid),
  public.owner_home_summary(uuid),public.owner_attention_page(uuid,integer,jsonb),public.owner_activity_page(uuid,integer,jsonb) from public,anon,service_role;
grant execute on function public.owner_session_windows(uuid),public.owner_sales_summary(uuid,text),public.owner_cash_summary(uuid),
  public.owner_stock_summary(uuid),public.owner_credit_summary(uuid),public.owner_freshness_summary(uuid),
  public.owner_home_summary(uuid),public.owner_attention_page(uuid,integer,jsonb),public.owner_activity_page(uuid,integer,jsonb) to authenticated;

commit;
