begin;

-- An executed cash handover is still an unfinished refund until the canonical
-- finalizer creates the amendment and till movement. Surface that next action
-- to Workers who have an active shop membership.
do $worker_refund_finalize_reader$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.refund_execution_tasks(uuid)'::regprocedure);
  anchor:=$anchor$return jsonb_build_object('status','AVAILABLE','asOf',clock_timestamp(),'tasks',rows);$anchor$;
  replacement:=$replacement$rows:=rows||coalesce((
    select jsonb_agg(jsonb_build_object(
      'authorizationId',a.id,'saleId',a.sale_id,'state',a.current_state,
      'authorizedAt',a.authorized_at,'expiresAt',a.expires_at,'authorizedBy',a.authorized_by,
      'authorizedRole',a.authorized_role,'amountCents',a.refund_value_cents::text,
      'method','cash','amountToExecuteCents','0','action','finalize',
      'attemptId',null,'attemptOutcome',null,'executionSessionId',null,'cardLegExecuted',false))
    from private.sale_refund_authorizations a
    where a.shop_id=p_shop_id and a.current_state='executed' and a.authorized_role='worker'
      and exists(select 1 from private.sale_refund_authorization_legs l
        where l.shop_id=a.shop_id and l.authorization_id=a.id and l.method='cash')
      and not exists(select 1 from private.sale_refund_authorization_legs l
        where l.shop_id=a.shop_id and l.authorization_id=a.id and l.method<>'cash')
      and not exists(select 1 from private.sale_refund_completions c
        where c.shop_id=a.shop_id and c.authorization_id=a.id)
      and not exists(select 1 from private.sale_refund_authorization_legs l
        where l.shop_id=a.shop_id and l.authorization_id=a.id and not exists(
          select 1 from private.sale_refund_attempts x where x.shop_id=l.shop_id
            and x.authorization_id=l.authorization_id and x.method=l.method and x.outcome='executed'))
      and not exists(select 1 from private.sale_refund_attempts x
        where x.shop_id=a.shop_id and x.authorization_id=a.id and x.outcome='unresolved')
  ),'[]'::jsonb);
  return jsonb_build_object('status','AVAILABLE','asOf',clock_timestamp(),'tasks',rows);$replacement$;
  if pg_catalog.strpos(source,anchor)=0 then raise exception 'worker_refund_finalize_reader_anchor_missing'; end if;
  execute pg_catalog.replace(source,anchor,replacement);
  perform private.assert_refund_consumer_registry();
end
$worker_refund_finalize_reader$;

commit;
