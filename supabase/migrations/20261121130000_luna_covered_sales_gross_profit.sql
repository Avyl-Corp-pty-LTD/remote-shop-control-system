begin;

-- Covered-sales gross profit (CEO decision D6). Contract: docs/proposals/LUNA_COVERED_SALES_GROSS_PROFIT_CONTRACT_2026-11-20.md
-- (independently approved). Reader-only: no ledger table, immutable entry or sale snapshot is touched (D5).
--
-- public.owner_financial_performance_v2 returns exactly what v1 returns (v1 is called unchanged, so its gate,
-- validation, snapshot and every figure keep their semantics) plus a `coveredGrossProfit` block: gross profit on
-- WHOLE sale groups that are fully costed, with revenue and COGS from the same groups, the excluded revenue and a
-- fixed disclosure. It is never total shop profit. Overall gross profit in v1 stays unavailable without complete
-- coverage.
--
-- Group = (shop, original sale). A group is covered only if every physical cost movement across its whole lifetime
-- is fully costed (KNOWN with a value, recorded at or after activation), no required movement is missing, every
-- refund's original acquisition cost is KNOWN, and the period reconciles. Anything else excludes the whole group.
-- COGS is rounded half-even per business date and then summed, the same unit v1 uses, so at full coverage the covered
-- figures equal the overall figures exactly.

create function private.fp_covered_sales_v1(p_shop_id uuid, p_from_date date, p_to_date_exclusive date, p_v1 jsonb)
returns jsonb
language plpgsql
stable security definer
set search_path=''
set statement_timeout='10s'
as $function$
declare
  activated_at timestamptz; sess_count bigint; sess_ids uuid[];
  base jsonb:=jsonb_build_object('scope','fully_costed_sales_only',
    'disclosure','Gross profit on fully costed physical sales only. Excludes digital services. This is not total shop profit.');
  inc_n bigint; exc_n bigint; groups_n bigint; cov_rev numeric; exc_rev numeric; cov_cogs numeric; cov_gp numeric;
  margin numeric; bp numeric; reasons jsonb; reason_sum bigint; v1_net numeric; overall_avail text; overall_cogs numeric;
  r8 text:='PASS'; r9 text:='PASS'; r10 text:='PASS'; availability text; checks jsonb;
  zero jsonb:=jsonb_build_object('includedSaleCount',0,'excludedSaleCount',0,'coveredRevenueCents','0','coveredCogsCents','0',
    'coveredGrossProfitCents','0','coveredMarginPercent',null,'excludedPhysicalRevenueCents','0','coverageBasisPoints',null,
    'excludedReasons','[]'::jsonb);
  nulls jsonb:=jsonb_build_object('includedSaleCount',null,'excludedSaleCount',null,'coveredRevenueCents',null,'coveredCogsCents',null,
    'coveredGrossProfitCents',null,'coveredMarginPercent',null,'excludedPhysicalRevenueCents',null,'coverageBasisPoints',null,
    'excludedReasons','[]'::jsonb);
begin
  select a.activated_at into activated_at from private.inventory_costing_activations a where a.shop_id=p_shop_id;
  select coalesce(array_agg(s.id),'{}'::uuid[]),count(*) into sess_ids,sess_count from public.shop_sessions s
    where s.shop_id=p_shop_id and s.business_date>=p_from_date and s.business_date<p_to_date_exclusive;
  if sess_count=0 then
    return base||zero||jsonb_build_object('availability','NO_SESSIONS_IN_PERIOD','checks',
      jsonb_build_object('R-P8','NOT_APPLICABLE','R-P9','NOT_APPLICABLE','R-P10','NOT_APPLICABLE'));
  end if;
  if activated_at is null then
    return base||nulls||jsonb_build_object('availability','NOT_ACTIVATED','checks',
      jsonb_build_object('R-P8','NOT_APPLICABLE','R-P9','NOT_APPLICABLE','R-P10','NOT_APPLICABLE'));
  end if;
  -- Rule 5: a period that does not reconcile never gets a covered figure.
  if coalesce(p_v1->'reconciliation'->>'profitability','')<>'PASS'
     or p_v1->'reconciliation'->>'physicalSalesCrossCheck' is not distinct from 'MISMATCH'
     or p_v1->'reconciliation'->>'sales' is not distinct from 'MISMATCH'
     or nullif(p_v1->'revenue'->>'physicalNetRecognizedSalesCents','') is null then
    return base||nulls||jsonb_build_object('availability','INTEGRITY_ERROR','checks',
      jsonb_build_object('R-P8','NOT_APPLICABLE','R-P9','NOT_APPLICABLE','R-P10','NOT_APPLICABLE'));
  end if;
  v1_net:=(p_v1->'revenue'->>'physicalNetRecognizedSalesCents')::numeric;
  overall_avail:=p_v1->'physicalCogs'->>'availability';
  overall_cogs:=nullif(p_v1->'physicalCogs'->>'amountCents','')::numeric;

  with chosen as materialized (select unnest(sess_ids) id),
  o as (
    select s.id sale_id,sum(l.line_total_cents::numeric) amt
    from public.sales s join chosen q on q.id=s.shop_session_id
    join public.sale_lines l on l.shop_id=s.shop_id and l.sale_id=s.id and l.product_kind='physical'
    where s.shop_id=p_shop_id group by s.id
  ), c as (
    select l.sale_id,sum(l.line_total_cents::numeric*case l.line_role when 'reversed' then -1 else 1 end) amt
    from public.sale_amendments a join chosen q on q.id=a.event_session_id
    join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.product_kind='physical'
    where a.shop_id=p_shop_id and a.amendment_kind='correction' group by l.sale_id
  ), r as (
    select l.sale_id,sum(l.line_total_cents::numeric) amt
    from private.sale_refund_completions f join chosen q on q.id=f.event_session_id
    join public.sale_amendments a on a.shop_id=f.shop_id and a.id=f.amendment_id and a.amendment_kind='refund'
    join public.sale_amendment_lines l on l.shop_id=a.shop_id and l.amendment_id=a.id and l.line_role='reversed' and l.product_kind='physical'
    where f.shop_id=p_shop_id group by l.sale_id
  ), pm as (
    select sl.sale_id from public.inventory_movements m join chosen q on q.id=m.shop_session_id
    join public.sale_lines sl on sl.shop_id=m.shop_id and sl.id=m.sale_line_id
    where m.shop_id=p_shop_id and m.product_kind='physical' and m.movement_type='sale'
    union
    select al.sale_id from public.inventory_movements m join chosen q on q.id=m.shop_session_id
    join public.sale_amendment_lines al on al.shop_id=m.shop_id and al.id=m.sale_amendment_line_id
    where m.shop_id=p_shop_id and m.product_kind='physical'
      and m.movement_type in ('correction_replace','correction_restore','refund_restore')
  ), g as materialized (
    select sale_id from o union select sale_id from c union select sale_id from r union select sale_id from pm
  ), life as (
    select sl.sale_id,m.id,m.movement_type,m.shop_session_id,m.recorded_at
    from g join public.sale_lines sl on sl.shop_id=p_shop_id and sl.sale_id=g.sale_id
    join public.inventory_movements m on m.shop_id=sl.shop_id and m.sale_line_id=sl.id
      and m.movement_type='sale' and m.product_kind='physical'
    union all
    select al.sale_id,m.id,m.movement_type,m.shop_session_id,m.recorded_at
    from g join public.sale_amendment_lines al on al.shop_id=p_shop_id and al.sale_id=g.sale_id
    join public.inventory_movements m on m.shop_id=al.shop_id and m.sale_amendment_line_id=al.id
      and m.movement_type in ('correction_replace','correction_restore','refund_restore') and m.product_kind='physical'
  ), ev as (
    select life.*,e.entry_id,e.cost_state,e.value_minor_numerator,e.value_minor_denominator
    from life left join private.inventory_cost_entries e on e.shop_id=p_shop_id and e.movement_id=life.id
      and e.entry_purpose='inventory_movement' and life.recorded_at>=activated_at
  ), evf as (
    select sale_id,
      bool_or(entry_id is null and recorded_at>=activated_at) no_entry,
      bool_or(recorded_at<activated_at) pre,
      bool_or(cost_state='UNKNOWN') unk,
      bool_or(cost_state='PARTIAL') part,
      bool_or(movement_type='refund_restore' and not (entry_id is not null and cost_state='KNOWN' and value_minor_numerator is not null)) rr_bad,
      bool_or(not (entry_id is not null and cost_state='KNOWN' and value_minor_numerator is not null)) any_bad
    from ev group by sale_id
  ), miss as (
    select sl.sale_id,count(*) n from g join public.sale_lines sl on sl.shop_id=p_shop_id and sl.sale_id=g.sale_id and sl.product_kind='physical'
    where not exists(select 1 from public.inventory_movements m where m.shop_id=sl.shop_id and m.sale_line_id=sl.id and m.movement_type='sale')
    group by sl.sale_id
    union all
    select al.sale_id,count(*) from g join public.sale_amendment_lines al on al.shop_id=p_shop_id and al.sale_id=g.sale_id and al.product_kind='physical'
    join public.sale_amendments a on a.shop_id=al.shop_id and a.id=al.amendment_id and a.amendment_kind='correction'
    where (al.line_role='replacement' and al.inventory_effect_state='replacement_posted'
        and not exists(select 1 from public.inventory_movements m where m.shop_id=al.shop_id and m.sale_amendment_line_id=al.id and m.movement_type='correction_replace'))
      or (al.line_role='reversed' and al.inventory_effect_state='restore_posted'
        and not exists(select 1 from public.inventory_movements m where m.shop_id=al.shop_id and m.sale_amendment_line_id=al.id and m.movement_type='correction_restore'))
    group by al.sale_id
    union all
    select al.sale_id,count(*) from g join public.sale_amendment_lines al on al.shop_id=p_shop_id and al.sale_id=g.sale_id
      and al.product_kind='physical' and al.line_role='reversed' and al.inventory_effect_state='restore_posted'
    join public.sale_amendments a on a.shop_id=al.shop_id and a.id=al.amendment_id and a.amendment_kind='refund'
    join private.sale_refund_completions f on f.shop_id=a.shop_id and f.amendment_id=a.id
    where not exists(select 1 from public.inventory_movements m where m.shop_id=al.shop_id and m.sale_amendment_line_id=al.id and m.movement_type='refund_restore')
    group by al.sale_id
  ), mf as (
    select sale_id,sum(n) mn from miss group by sale_id
  ), ro as (
    select al.sale_id,count(*) rn
    from g join public.sale_amendment_lines al on al.shop_id=p_shop_id and al.sale_id=g.sale_id
      and al.line_role='reversed' and al.product_kind='physical'
    join public.sale_amendments a on a.shop_id=al.shop_id and a.id=al.amendment_id and a.amendment_kind='refund'
    join private.sale_refund_completions f on f.shop_id=a.shop_id and f.amendment_id=a.id
    where not exists(select 1 from public.inventory_movements om
      join private.inventory_cost_entries oe on oe.shop_id=om.shop_id and oe.movement_id=om.id
        and oe.entry_purpose='inventory_movement' and oe.cost_state='KNOWN' and oe.value_minor_numerator is not null
        and om.recorded_at>=activated_at
      where om.shop_id=al.shop_id and ((al.original_sale_line_id is not null and om.sale_line_id=al.original_sale_line_id)
        or (al.original_amendment_line_id is not null and om.sale_amendment_line_id=al.original_amendment_line_id)))
    group by al.sale_id
  ), cls as (
    select g.sale_id,coalesce(o.amt,0)+coalesce(c.amt,0)-coalesce(r.amt,0) rev,
      case when coalesce(mf.mn,0)>0 then 'REQUIRED_MOVEMENT_MISSING'
        when coalesce(evf.no_entry,false) then 'MOVEMENT_COST_ENTRY_MISSING'
        when coalesce(evf.pre,false) then 'PRE_ACTIVATION_EVENT'
        when coalesce(evf.unk,false) then 'UNKNOWN_COST'
        when coalesce(evf.part,false) then 'PARTIAL_COST'
        when coalesce(ro.rn,0)>0 then 'REFUND_ORIGINAL_COST_UNKNOWN'
        when coalesce(evf.rr_bad,false) then 'REFUND_RESTORATION_COST_UNKNOWN'
        when coalesce(evf.any_bad,false) then 'MOVEMENT_COST_ENTRY_MISSING'
        else null end reason
    from g left join o using(sale_id) left join c using(sale_id) left join r using(sale_id)
      left join mf using(sale_id) left join evf using(sale_id) left join ro using(sale_id)
  ), day_cogs as (
    -- exact sub-minor COGS of covered groups, per business date of the movement's session
    select sess.business_date,-sum(ev.value_minor_numerator*1000000/ev.value_minor_denominator)
        filter(where ev.value_minor_numerator is not null and ev.value_minor_denominator>0) exact
    from ev join chosen q on q.id=ev.shop_session_id
    join public.shop_sessions sess on sess.shop_id=p_shop_id and sess.id=ev.shop_session_id
    join cls on cls.sale_id=ev.sale_id and cls.reason is null
    group by sess.business_date
  ), reason_counts as (
    select reason,count(*) n from cls where reason is not null group by reason
  )
  select (select count(*) from cls where reason is null),
    (select count(*) from cls where reason is not null),
    (select count(*) from cls),
    coalesce((select sum(rev) from cls where reason is null),0),
    coalesce((select sum(rev) from cls where reason is not null),0),
    coalesce((select sum(sign(exact)*private.cost_round_half_even(abs(exact),1000000)) from day_cogs),0),
    coalesce((select jsonb_agg(jsonb_build_object('reason',reason,'saleCount',n) order by
      array_position(array['REQUIRED_MOVEMENT_MISSING','MOVEMENT_COST_ENTRY_MISSING','PRE_ACTIVATION_EVENT','UNKNOWN_COST',
        'PARTIAL_COST','REFUND_ORIGINAL_COST_UNKNOWN','REFUND_RESTORATION_COST_UNKNOWN'],reason)) from reason_counts),'[]'::jsonb),
    coalesce((select sum(n) from reason_counts),0)
  into inc_n,exc_n,groups_n,cov_rev,exc_rev,cov_cogs,reasons,reason_sum;

  -- Reconciliation checks (contract section 5).
  if cov_rev+exc_rev<>v1_net then r8:='MISMATCH'; end if;
  if overall_avail='AVAILABLE' and exc_n=0 and overall_cogs is distinct from cov_cogs then r9:='MISMATCH'; end if;
  if overall_avail='PARTIAL_COST_COVERAGE' and exc_n<1 then r9:='MISMATCH'; end if;
  if inc_n+exc_n<>groups_n or reason_sum<>exc_n then r10:='MISMATCH'; end if;
  checks:=jsonb_build_object('R-P8',r8,'R-P9',r9,'R-P10',r10);
  if 'MISMATCH' in (r8,r9,r10) then
    return base||nulls||jsonb_build_object('availability','INTEGRITY_ERROR','checks',checks);
  end if;

  cov_gp:=cov_rev-cov_cogs;
  if cov_rev>0 and inc_n>0 then
    margin:=sign(cov_gp)*private.cost_round_half_even(abs(cov_gp*10000),cov_rev);
  end if;
  if cov_rev>=0 and exc_rev>=0 and cov_rev+exc_rev>0 then
    bp:=private.cost_round_half_even(cov_rev*10000,cov_rev+exc_rev);
  end if;
  availability:=case when inc_n=0 then 'NO_COVERED_SALES' else 'AVAILABLE' end;
  return base||jsonb_build_object('availability',availability,
    'includedSaleCount',inc_n,'excludedSaleCount',exc_n,
    'coveredRevenueCents',cov_rev::text,'coveredCogsCents',cov_cogs::text,'coveredGrossProfitCents',cov_gp::text,
    'coveredMarginPercent',case when margin is null then null else
      (case when margin<0 then '-' else '' end)||trunc(abs(margin)/100)::text||'.'||lpad(mod(abs(margin),100)::text,2,'0') end,
    'excludedPhysicalRevenueCents',exc_rev::text,'coverageBasisPoints',case when bp is null then null else bp::text end,
    'excludedReasons',reasons,'checks',checks);
end
$function$;

alter function private.fp_covered_sales_v1(uuid,date,date,jsonb) owner to postgres;
revoke all on function private.fp_covered_sales_v1(uuid,date,date,jsonb) from public,anon,authenticated,service_role;

create function public.owner_financial_performance_v2(
  p_shop_id uuid,
  p_from_date date,
  p_to_date_exclusive date
)
returns jsonb
language plpgsql stable security definer
set search_path=''
set statement_timeout='10s'
as $function$
declare v1 jsonb; covered jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  v1:=public.owner_financial_performance_v1(p_shop_id,p_from_date,p_to_date_exclusive);
  covered:=private.fp_covered_sales_v1(p_shop_id,p_from_date,p_to_date_exclusive,v1);
  return v1||jsonb_build_object('contractVersion',2,'report','owner_financial_performance_v2',
    'coveredGrossProfit',covered,
    'provenance',(v1->'provenance')||jsonb_build_array(jsonb_build_object('component','coveredGrossProfit',
      'source','owner_financial_performance_v2','contractVersion',2,
      'rule','Whole sale groups whose every physical cost movement is fully costed; revenue and COGS from the same groups; never total shop profit')));
end
$function$;

alter function public.owner_financial_performance_v2(uuid,date,date) owner to postgres;
revoke all on function public.owner_financial_performance_v2(uuid,date,date) from public,anon,service_role;
grant execute on function public.owner_financial_performance_v2(uuid,date,date) to authenticated;

-- Register the new reader as a financial consumer for the refund and credit conservation registries, exactly as
-- v1 is registered, and pin its definition in the credit capability assertion.
insert into private.refund_consumer_registry(consumer_signature,classification)
values ('public.owner_financial_performance_v2(uuid,date,date)','financial_reader'),
       ('private.fp_covered_sales_v1(uuid,date,date,jsonb)','financial_reader')
on conflict(consumer_signature) do nothing;
insert into private.credit_consumer_registry(consumer_signature,classification)
values ('public.owner_financial_performance_v2(uuid,date,date)','ledger_consumer'),
       ('private.fp_covered_sales_v1(uuid,date,date,jsonb)','ledger_consumer')
on conflict(consumer_signature) do nothing;

do $covered_manifest_extension$
declare source text; anchor text; replacement text; digest_anchor text; actual_fingerprint text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:=$anchor$        "public.owner_financial_performance_v1(uuid,date,date)":"ledger_consumer"$anchor$;
  replacement:=anchor||E',\n        "public.owner_financial_performance_v2(uuid,date,date)":"ledger_consumer"'
    ||E',\n        "private.fp_covered_sales_v1(uuid,date,date,jsonb)":"ledger_consumer"';
  if pg_catalog.strpos(source,replacement)>0 then
    null;
  elsif pg_catalog.strpos(source,anchor)=0 or
      pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))<>pg_catalog.length(anchor) then
    raise exception 'covered_sales_credit_consumer_assertion_anchor_missing' using errcode='P0001';
  else
    execute pg_catalog.replace(source,anchor,replacement);
  end if;

  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  if pg_catalog.strpos(source,'public.owner_financial_performance_v2(uuid,date,date)'',''')=0 then
    digest_anchor:=') expected(signature,fingerprint) loop';
    if pg_catalog.strpos(source,digest_anchor)=0
       or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,digest_anchor,''))<>pg_catalog.length(digest_anchor) then
      raise exception 'covered_sales_reader_digest_anchor_mismatch' using errcode='P0001';
    end if;
    actual_fingerprint:=pg_catalog.encode(extensions.digest(
      pg_catalog.pg_get_functiondef('public.owner_financial_performance_v2(uuid,date,date)'::regprocedure),'sha256'),'hex');
    execute pg_catalog.replace(source,digest_anchor,
      E',\n    (''public.owner_financial_performance_v2(uuid,date,date)'','''||actual_fingerprint||E''')\n  ) expected(signature,fingerprint) loop');
  end if;
end
$covered_manifest_extension$;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_2a_capabilities();
select private.assert_sprint13_2b_capabilities();
select private.assert_sprint13c_capabilities();
select private.assert_closing_regime_capabilities();

do $covered_postconditions$
begin
  if not exists(select 1 from pg_catalog.pg_proc p
      where p.oid='public.owner_financial_performance_v2(uuid,date,date)'::regprocedure
        and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
        and p.proconfig @> array['search_path=""','statement_timeout=10s']::text[]
        and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
        and pg_catalog.strpos(p.prosrc,'private.require_owner_dashboard(p_shop_id)')>0)
     or has_function_privilege('anon','public.owner_financial_performance_v2(uuid,date,date)','EXECUTE')
     or has_function_privilege('service_role','public.owner_financial_performance_v2(uuid,date,date)','EXECUTE')
     or not has_function_privilege('authenticated','public.owner_financial_performance_v2(uuid,date,date)','EXECUTE')
     or has_function_privilege('authenticated','private.fp_covered_sales_v1(uuid,date,date,jsonb)','EXECUTE') then
    raise exception 'covered_sales_reader_contract_invalid' using errcode='P0001';
  end if;
end
$covered_postconditions$;

commit;
