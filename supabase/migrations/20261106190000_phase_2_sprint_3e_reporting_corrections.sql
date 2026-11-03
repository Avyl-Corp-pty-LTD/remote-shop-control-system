begin;

-- R-1/L-1 reporting correction. Each predecessor and successor function body is
-- pinned; source rewrites below fail closed if the accepted reader shape changed.
do $reporting$
declare
  source text;
  anchor text;
  replacement text;
  saved_owner oid;
  saved_acl aclitem[];
  saved_config text[];
begin
  select p.proowner,p.proacl,p.proconfig into saved_owner,saved_acl,saved_config
    from pg_catalog.pg_proc p where p.oid='public.owner_attention_page(uuid,integer,jsonb)'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure);
  if encode(extensions.digest(source,'sha256'),'hex')<>'aa7e1ff35142a75eb20f82974f8228bf23e9bf484be9467fe21faa63c6549ad9' then
    raise exception 'sprint_3e_reporting_attention_predecessor_mismatch' using errcode='P0001';
  end if;
  anchor:=$anchor$where d.shop_id=p_shop_id and d.variance_cents::numeric<>0 and s.state<>'closed'$anchor$;
  replacement:=$replacement$where d.shop_id=p_shop_id and d.variance_cents::numeric<>0 and s.state<>'closed'
      and not (d.custody_request_id is not null and exists(
        select 1 from public.cash_deposit_requests r join public.cash_deposit_events e
          on e.shop_id=r.shop_id and e.request_id=r.request_id and e.event_type='HANDED_OVER'
        where r.shop_id=d.shop_id and r.request_id=d.custody_request_id and r.shop_session_id=d.shop_session_id
          and r.amount_cents=d.amount_cents and e.amount_cents=d.amount_cents
          and e.custodian_user_id=d.custodian_user_id and e.actor_user_id=d.handed_over_by))$replacement$;
  if pg_catalog.strpos(source,anchor)=0 or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))<>pg_catalog.length(anchor) then
    raise exception 'sprint_3e_reporting_attention_deposit_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,anchor,replacement);

  anchor:=$anchor$  ), claim_items as ($anchor$;
  replacement:=$replacement$  ), custody_items as (
    select jsonb_build_object('attentionId','custody_outstanding:'||r.request_id,'type','W8','severity','WARNING','effectRisk',null,
      'status','OPEN','openedAt',d.handed_over_at,
      'canonicalRef',jsonb_build_object('kind','cash_deposit_request','id',r.request_id,'sessionId',r.shop_session_id),
      'titleCode','W8','params',jsonb_build_object('amountCents',d.amount_cents::text,'reasonCode','custody_outstanding'),
      'childReasons','[]'::jsonb,'actionRoute','cash','quality','NEEDS_ATTENTION','sourceLatestAt',d.handed_over_at) item
    from public.cash_deposit_requests r
    join public.bank_deposits d on d.shop_id=r.shop_id and d.custody_request_id=r.request_id
      and d.shop_session_id=r.shop_session_id and d.amount_cents=r.amount_cents
    where r.shop_id=p_shop_id
      and exists(select 1 from public.cash_deposit_events h where h.shop_id=r.shop_id and h.request_id=r.request_id
        and h.event_type='HANDED_OVER' and h.amount_cents=d.amount_cents
        and h.custodian_user_id=d.custodian_user_id and h.actor_user_id=d.handed_over_by)
      and not exists(select 1 from public.cash_deposit_events v where v.shop_id=r.shop_id and v.request_id=r.request_id
        and v.event_type='OWNER_REVIEWED')
  ), claim_items as ($replacement$;
  if pg_catalog.strpos(source,anchor)=0 or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))<>pg_catalog.length(anchor) then
    raise exception 'sprint_3e_reporting_attention_custody_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  anchor:=$anchor$  ), all_items as (select item from claim_items union all select item from refund_items union all select item from op_items union all select item from cash_items$anchor$;
  replacement:=$replacement$  ), all_items as (select item from custody_items union all select item from claim_items union all select item from refund_items union all select item from op_items union all select item from cash_items$replacement$;
  if pg_catalog.strpos(source,anchor)=0 then raise exception 'sprint_3e_reporting_attention_union_anchor_mismatch' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  anchor:=$anchor$item->>'type' in ('A3','A4','W1','W6')$anchor$;
  replacement:=$replacement$item->>'type' in ('A3','A4','W1','W6','W8')$replacement$;
  if pg_catalog.strpos(source,anchor)=0 then raise exception 'sprint_3e_reporting_attention_rank_anchor_mismatch' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  execute source||';';

  if (select p.proowner from pg_catalog.pg_proc p where p.oid='public.owner_attention_page(uuid,integer,jsonb)'::regprocedure) is distinct from saved_owner
    or (select p.proacl from pg_catalog.pg_proc p where p.oid='public.owner_attention_page(uuid,integer,jsonb)'::regprocedure) is distinct from saved_acl
    or (select p.proconfig from pg_catalog.pg_proc p where p.oid='public.owner_attention_page(uuid,integer,jsonb)'::regprocedure) is distinct from saved_config then
    raise exception 'sprint_3e_reporting_attention_security_postcondition_failed' using errcode='P0001';
  end if;
end
$reporting$;

-- Activity page v1 retains historical deposit semantics and labels custody only
-- when the request, exact amount, named custodian and handover event agree.
do $activity_page$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_activity_page(uuid,integer,jsonb)'::regprocedure);
  if encode(extensions.digest(source,'sha256'),'hex')<>'5c71571cc0401e5322cb8eff52bbd707e5589ad99e1f32bf6157099d5673a629' then
    raise exception 'sprint_3e_reporting_activity_page_predecessor_mismatch' using errcode='P0001';
  end if;
  anchor:=$anchor$(select * from (select d.recorded_at at,'deposit.recorded' type,o.actor_role::text actor,jsonb_build_object('kind','deposit','id',d.id) ref,'deposit_recorded' summary,'deposit:'||d.id::text id from public.bank_deposits d join public.operations o on o.shop_id=d.shop_id and o.operation_id=d.operation_id where d.shop_id=p_shop_id and (cursor_time is null or (d.recorded_at,'deposit:'||d.id::text)<(cursor_time,cursor_id)) order by d.recorded_at desc,('deposit:'||d.id::text) desc limit lim+1) q)$anchor$;
  replacement:=$replacement$(select * from (select d.recorded_at at,
      case when d.custody_request_id is not null then 'cash.custody_handed_over' else 'deposit.recorded' end type,
      o.actor_role::text actor,jsonb_build_object('kind','deposit','id',d.id) ref,
      case when d.custody_request_id is not null then 'cash_custody_handed_over' else 'deposit_recorded' end summary,
      'deposit:'||d.id::text id from public.bank_deposits d join public.operations o on o.shop_id=d.shop_id and o.operation_id=d.operation_id
      where d.shop_id=p_shop_id and (cursor_time is null or (d.recorded_at,'deposit:'||d.id::text)<(cursor_time,cursor_id))
      order by d.recorded_at desc,('deposit:'||d.id::text) desc limit lim+1) q)$replacement$;
  if pg_catalog.strpos(source,anchor)<>1 and pg_catalog.strpos(source,anchor)=0 then raise exception 'sprint_3e_reporting_activity_page_deposit_anchor_mismatch' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  anchor:=$anchor$jsonb_build_object('eventType',type,'actorRole',actor,'serverTime',at,'canonicalRef',ref,'summaryCode',summary)$anchor$;
  replacement:=$replacement$jsonb_build_object('eventType',type,'actorRole',actor,'serverTime',at,'canonicalRef',ref,'summaryCode',summary,
      'amountCents',(select d.amount_cents::text from public.bank_deposits d where (ref->>'kind')='deposit' and d.id::text=(ref->>'id')),
      'actorUserId',(select case when d.custody_request_id is not null then d.handed_over_by else o.actor_user_id end from public.bank_deposits d
        join public.operations o on o.shop_id=d.shop_id and o.operation_id=d.operation_id
        where (ref->>'kind')='deposit' and d.id::text=(ref->>'id')))$replacement$;
  if pg_catalog.strpos(source,anchor)=0 then raise exception 'sprint_3e_reporting_activity_page_payload_anchor_mismatch' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  execute source||';';
end
$activity_page$;

-- Activity feed v2 distinguishes a till handover from an actual historical
-- deposit, and carries amount, named actor, operation and source provenance.
do $activity_feed$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamp with time zone,timestamp with time zone)'::regprocedure);
  if encode(extensions.digest(source,'sha256'),'hex')<>'d21b93244596982454b4fe0f9fcd92f166266831266a532886bbc614e331ba75' then
    raise exception 'sprint_3e_reporting_activity_feed_predecessor_mismatch' using errcode='P0001';
  end if;
  anchor:=$anchor$    select d.shop_id,d.recorded_at,'deposit:'||d.id::text,'cash','deposit.recorded','deposit_recorded',
      d.shop_session_id,d.operation_id,o.client_created_at,o.actor_role::text,'bank_deposits',d.id::text,
      'deposit',d.id,'BUSINESS_EFFECT_RECORDED','/owner/cash'
    from public.bank_deposits d join public.operations o on o.shop_id=d.shop_id and o.operation_id=d.operation_id where d.shop_id=p_shop_id$anchor$;
  replacement:=$replacement$    select d.shop_id,d.recorded_at,'deposit:'||d.id::text,'cash',
      case when d.custody_request_id is not null then 'cash.custody_handed_over' else 'deposit.recorded' end,
      case when d.custody_request_id is not null then 'cash_custody_handed_over' else 'deposit_recorded' end,
      d.shop_session_id,d.operation_id,o.client_created_at,o.actor_role::text,'bank_deposits',d.id::text,
      'deposit',d.id,'BUSINESS_EFFECT_RECORDED','/owner/cash'
    from public.bank_deposits d join public.operations o on o.shop_id=d.shop_id and o.operation_id=d.operation_id where d.shop_id=p_shop_id$replacement$;
  if pg_catalog.strpos(source,anchor)=0 then raise exception 'sprint_3e_reporting_activity_feed_deposit_anchor_mismatch' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  anchor:=$anchor$      'clientCreatedAt',x.client_created_at,'actorRole',x.actor_role,
      'actorRef',(select op.device_id from public.operations op where op.shop_id=x.shop_id and op.operation_id=x.operation_id),$anchor$;
  replacement:=$replacement$      'clientCreatedAt',x.client_created_at,'actorRole',x.actor_role,
      'actorRef',(select op.device_id from public.operations op where op.shop_id=x.shop_id and op.operation_id=x.operation_id),
      'actorUserId',case when x.source_table='bank_deposits' then (select case when d.custody_request_id is not null then d.handed_over_by else op.actor_user_id end
        from public.bank_deposits d join public.operations op on op.shop_id=d.shop_id and op.operation_id=d.operation_id
        where d.shop_id=x.shop_id and d.id::text=x.source_id) else null end,
      'amountCents',case when x.source_table='bank_deposits' then (select d.amount_cents::text from public.bank_deposits d
        where d.shop_id=x.shop_id and d.id::text=x.source_id) else null end,$replacement$;
  if pg_catalog.strpos(source,anchor)=0 then raise exception 'sprint_3e_reporting_activity_feed_payload_anchor_mismatch' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  execute source||';';
end
$activity_feed$;

do $cash_v2_predecessor$
declare owner_oid oid; acl_value aclitem[]; config_value text[];
begin
  select p.proowner,p.proacl,p.proconfig into owner_oid,acl_value,config_value from pg_catalog.pg_proc p
    where p.oid='public.owner_cash_summary_v2(uuid)'::regprocedure;
  if encode(extensions.digest(pg_catalog.pg_get_functiondef('public.owner_cash_summary_v2(uuid)'::regprocedure),'sha256'),'hex')<>'2d3b3c1f7b54f006397ae8f733f9269d54133f2e6a908199ccc4dd90202c7886'
    or owner_oid is distinct from 'postgres'::regrole::oid or acl_value is distinct from '{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
    or config_value is distinct from array['search_path=""']::text[] then
    raise exception 'sprint_3e_reporting_cash_v2_predecessor_mismatch' using errcode='P0001';
  end if;
end
$cash_v2_predecessor$;

create or replace function public.owner_cash_summary_v2(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb; sid uuid; historical jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  result:=public.owner_cash_summary(p_shop_id); sid:=nullif(result->>'sessionId','')::uuid;
  if sid is null then return result||jsonb_build_object('contractVersion',2,'custody',jsonb_build_object('outstandingHandoverCents','0','items','[]'::jsonb)); end if;
  select coalesce(jsonb_agg(jsonb_build_object('depositId',d.id,'recordedAt',d.recorded_at,
    'bankedOn',d.banked_on,'expectedCents',d.expected_deposit_cents::text,'actualCents',d.amount_cents::text,'varianceCents',d.variance_cents::text)
    order by d.recorded_at desc,d.id desc),'[]'::jsonb) into historical
    from public.bank_deposits d where d.shop_id=p_shop_id and d.shop_session_id=sid and d.custody_request_id is null;
  return result||jsonb_build_object('contractVersion',2,'deposits',historical,
    'custody',jsonb_build_object('outstandingHandoverCents',coalesce((select sum(d.amount_cents::numeric) from public.bank_deposits d
      join public.cash_deposit_requests r on r.shop_id=d.shop_id and r.request_id=d.custody_request_id
        and r.shop_session_id=d.shop_session_id and r.amount_cents=d.amount_cents
      where d.shop_id=p_shop_id and d.shop_session_id=sid and d.custody_request_id is not null
        and exists(select 1 from public.cash_deposit_events h where h.shop_id=d.shop_id and h.request_id=d.custody_request_id
          and h.event_type='HANDED_OVER' and h.custodian_user_id=d.custodian_user_id and h.actor_user_id=d.handed_over_by)
        and not exists(select 1 from public.cash_deposit_events e where e.shop_id=d.shop_id
          and e.request_id=d.custody_request_id and e.event_type='OWNER_REVIEWED'))::text,'0'),
      'items',public.cash_deposit_custody_v1(p_shop_id)->'items'));
end
$function$;

alter function public.owner_cash_summary_v2(uuid) owner to postgres;
revoke all on function public.owner_cash_summary_v2(uuid) from public,anon,service_role;
grant execute on function public.owner_cash_summary_v2(uuid) to authenticated;

-- Update the accepted static assertion for its changed attention reader. The
-- assertion function itself is guarded by its exact predecessor and metadata.
do $repin_attention$
declare source text; saved_owner oid; saved_acl aclitem[]; saved_config text[];
begin
  select p.proowner,p.proacl,p.proconfig into saved_owner,saved_acl,saved_config
    from pg_catalog.pg_proc p where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  if encode(extensions.digest(source,'sha256'),'hex')<>'f9a4c4c99c71a40505dea44649cba2e1c3272220bc7d88c4e2da3dc3e39adae8' then
    raise exception 'sprint_3e_reporting_capability_predecessor_mismatch' using errcode='P0001';
  end if;
  if pg_catalog.strpos(source,'aa7e1ff35142a75eb20f82974f8228bf23e9bf484be9467fe21faa63c6549ad9')=0 then
    raise exception 'sprint_3e_reporting_attention_pin_anchor_missing' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,'aa7e1ff35142a75eb20f82974f8228bf23e9bf484be9467fe21faa63c6549ad9',
    '0e5edb408862e1d69c601f4266f5576adb5cbabc4040ab6d6ddbe53f65e4bbad');
  execute source||';';
  if encode(extensions.digest(pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure),'sha256'),'hex')<>'90103d7400ef339e944fd1129130f46607c90d4ca72ebbbc2a075300bf8fbd8f'
    or (select p.proowner from pg_catalog.pg_proc p where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure) is distinct from saved_owner
    or (select p.proacl from pg_catalog.pg_proc p where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure) is distinct from saved_acl
    or (select p.proconfig from pg_catalog.pg_proc p where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure) is distinct from saved_config then
    raise exception 'sprint_3e_reporting_capability_repin_postcondition_failed' using errcode='P0001';
  end if;
end
$repin_attention$;

do $reporting_capabilities$
declare spec record; actual_owner oid; actual_acl aclitem[]; actual_config text[];
begin
  for spec in select * from (values
    ('public.owner_attention_page(uuid,integer,jsonb)','0e5edb408862e1d69c601f4266f5576adb5cbabc4040ab6d6ddbe53f65e4bbad','search_path=""'),
    ('public.owner_activity_page(uuid,integer,jsonb)','c57345bf8f2e2e0da34b68df88d94cebb7c017cce3714ac072f63592e8baafcf','search_path=""'),
    ('public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamp with time zone,timestamp with time zone)','397405560e818e78c8fea95dc8f036067f61f70f377427e0fa390d0a65db0c9c','search_path="",statement_timeout=10s'),
    ('public.owner_cash_summary_v2(uuid)','8f80776ff8568a2a48c1e981773e0b3b8e114c234a7c4e3147be6354c410bdfa','search_path=""')
  ) expected(signature,fingerprint,config) loop
    select p.proowner,p.proacl,p.proconfig into actual_owner,actual_acl,actual_config
      from pg_catalog.pg_proc p where p.oid=spec.signature::regprocedure;
    if encode(extensions.digest(pg_catalog.pg_get_functiondef(spec.signature::regprocedure),'sha256'),'hex') is distinct from spec.fingerprint
      or actual_owner is distinct from 'postgres'::regrole::oid
      or not (select p.prosecdef from pg_catalog.pg_proc p where p.oid=spec.signature::regprocedure)
      or actual_config is distinct from string_to_array(spec.config,',')
      or actual_acl is distinct from '{postgres=X/postgres,authenticated=X/postgres}'::aclitem[] then
      raise exception 'sprint_3e_reporting_reader_capability_mismatch:%',spec.signature using errcode='P0001';
    end if;
  end loop;
  perform private.assert_sprint13_2a_capabilities();
  perform private.assert_sprint13c_capabilities();
  if not rcss_resolution.resolution_boundary_intact() then
    raise exception 'sprint_3e_reporting_c1_c7_boundary_failed' using errcode='P0001';
  end if;
end
$reporting_capabilities$;

commit;
