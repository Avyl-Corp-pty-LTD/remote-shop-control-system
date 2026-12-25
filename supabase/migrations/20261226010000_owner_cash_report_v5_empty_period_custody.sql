begin;

-- Preserve the V4 no-session report shape while adding the V5 custody totals.
-- Empty reporting periods have no session-linked custody facts, so each total
-- is explicitly zero and the underlying cash metrics remain null.
create or replace function public.owner_report_cash_v5(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare result jsonb; from_date date; to_date date; session_rows jsonb; totals jsonb; custody_actual numeric; custody_expected numeric;
begin
  perform private.require_owner_dashboard(p_shop_id);
  result:=public.owner_report_cash_v4(p_shop_id,p_period,p_anchor_date);
  if result->>'status'='NO_SESSIONS_IN_PERIOD' then
    return result||jsonb_build_object('definitionVersion',5,'custody',jsonb_build_object(
      'cashRemovedFromTillCents','0','bankDeliveryReportedCents','0',
      'ownerReviewedCents','0','settlementConfirmedCents','0'));
  end if;
  from_date:=nullif(result->'period'->>'from','')::date; to_date:=nullif(result->'period'->>'toExclusive','')::date;
  select coalesce(sum(d.amount_cents::numeric),0),coalesce(sum(d.expected_deposit_cents::numeric),0)
    into custody_actual,custody_expected from public.bank_deposits d join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id
    where d.shop_id=p_shop_id and d.custody_request_id is not null and (from_date is null or s.business_date>=from_date) and (to_date is null or s.business_date<to_date);
  totals:=result->'metrics'->'totals';
  totals:=jsonb_set(totals,'{depositActualCents}',to_jsonb((coalesce((totals->>'depositActualCents')::numeric,0)-custody_actual)::text),true);
  totals:=jsonb_set(totals,'{depositExpectedCents}',to_jsonb((coalesce((totals->>'depositExpectedCents')::numeric,0)-custody_expected)::text),true);
  totals:=jsonb_set(totals,'{depositVarianceCents}',to_jsonb((coalesce((totals->>'depositVarianceCents')::numeric,0)-(custody_actual-custody_expected))::text),true);
  select coalesce(jsonb_agg(jsonb_set(jsonb_set(jsonb_set(x,'{depositActualCents}',to_jsonb((coalesce((x->>'depositActualCents')::numeric,0)-coalesce(c.amount,0))::text),true),
    '{depositExpectedCents}',to_jsonb((coalesce((x->>'depositExpectedCents')::numeric,0)-coalesce(c.expected,0))::text),true),
    '{depositVarianceCents}',to_jsonb((coalesce((x->>'depositVarianceCents')::numeric,0)-coalesce(c.amount,0)+coalesce(c.expected,0))::text),true)
    order by x->>'businessDate'),'[]'::jsonb) into session_rows
  from jsonb_array_elements(coalesce(result->'metrics'->'sessions','[]'::jsonb)) x
  left join lateral (select sum(d.amount_cents::numeric) amount,sum(d.expected_deposit_cents::numeric) expected from public.bank_deposits d
    join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id where d.shop_id=p_shop_id and d.custody_request_id is not null
      and s.id=(x->>'sessionId')::uuid) c on true;
  result:=jsonb_set(result,'{metrics,sessions}',session_rows,true);
  result:=jsonb_set(result,'{metrics,totals}',totals,true);
  return result||jsonb_build_object('definitionVersion',5,'custody',jsonb_build_object('cashRemovedFromTillCents',custody_actual::text,
    'bankDeliveryReportedCents',coalesce((select sum(d.amount_cents::numeric) from public.bank_deposits d join public.cash_deposit_events e
      on e.shop_id=d.shop_id and e.request_id=d.custody_request_id and e.event_type='DELIVERY_REPORTED'
      join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id where d.shop_id=p_shop_id
      and (from_date is null or s.business_date>=from_date) and (to_date is null or s.business_date<to_date)),0)::text,
    'ownerReviewedCents',coalesce((select sum(d.amount_cents::numeric) from public.bank_deposits d join public.cash_deposit_events e
      on e.shop_id=d.shop_id and e.request_id=d.custody_request_id and e.event_type='OWNER_REVIEWED'
      join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id where d.shop_id=p_shop_id
      and (from_date is null or s.business_date>=from_date) and (to_date is null or s.business_date<to_date)),0)::text,
    'settlementConfirmedCents','0'));
end
$function$;

alter function public.owner_report_cash_v5(uuid,text,date) owner to postgres;
revoke all on function public.owner_report_cash_v5(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_cash_v5(uuid,text,date) to authenticated;

do $postconditions$
begin
  if not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.owner_report_cash_v5(uuid,text,date)'::regprocedure
    and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
    and p.proconfig @> array['search_path=""','statement_timeout=10s']::text[]
    and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
    and pg_catalog.strpos(pg_catalog.pg_get_functiondef(p.oid),'NO_SESSIONS_IN_PERIOD')>0) then
    raise exception 'owner_cash_report_v5_empty_period_postcondition_failed' using errcode='P0001';
  end if;
end
$postconditions$;

commit;
