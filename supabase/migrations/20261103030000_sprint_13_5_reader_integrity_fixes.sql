begin;

-- Keep the tenant identity on every v2 event in the response contract.
do $activity_event_shop_identity$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef(
    'public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamp with time zone,timestamp with time zone)'::regprocedure);
  if pg_catalog.strpos(source,'''shopId'',x.shop_id')=0 then
    anchor:=$old$jsonb_build_object('eventId',x.event_id,'eventClass',x.event_class$old$;
    replacement:=$new$jsonb_build_object('shopId',x.shop_id,'eventId',x.event_id,'eventClass',x.event_class$new$;
    if pg_catalog.strpos(source,anchor)=0 then raise exception 'activity_event_tenant_anchor_missing' using errcode='P0001'; end if;
    execute pg_catalog.replace(source,anchor,replacement);
  end if;
end
$activity_event_shop_identity$;

-- Use a boolean for open-session state and reject a null period selector.
do $report_period_helper_fix$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('private.owner_report_period_v1(uuid,text,date)'::regprocedure);
  if pg_catalog.strpos(source,'has_open_session boolean')=0 then
    source:=pg_catalog.replace(source,
      'current_as_of timestamptz:=statement_timestamp();',
      'current_as_of timestamptz:=statement_timestamp(); has_open_session boolean;');
    source:=pg_catalog.replace(source,
      'if p_period not in (''DAY'',''WEEK'',''MONTH'') then',
      'if p_period is null or p_period not in (''DAY'',''WEEK'',''MONTH'') then');
    source:=pg_catalog.replace(source,'into session_count,sessions,period_status',
      'into session_count,sessions,has_open_session');
    source:=pg_catalog.replace(source,'elsif period_status then','elsif has_open_session then');
    if pg_catalog.strpos(source,'has_open_session')=0 then raise exception 'report_period_helper_fix_failed' using errcode='P0001'; end if;
    execute source;
  end if;
end
$report_period_helper_fix$;

commit;
