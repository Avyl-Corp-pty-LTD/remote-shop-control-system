begin;

-- Human-readable labels are included only in Owner-scoped readers. The user
-- identifier remains present for deterministic matching and authorization.
do $owner_refund_names$
declare source text; old text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_refund_policy_v1(uuid)'::regprocedure);
  old:='''workerUserId'',a.worker_user_id,''perRefundCents''';
  replacement:='''workerUserId'',a.worker_user_id,''workerDisplayName'',coalesce(nullif(btrim(u.raw_user_meta_data->>''display_name''),''''),''Worker ''||right(a.worker_user_id::text,4)),''perRefundCents''';
  if position(old in source)=0 then raise exception 'owner_refund_policy_worker_name_anchor_missing'; end if;
  source:=replace(source,old,replacement);
  old:='from private.shop_refund_worker_authority a where a.shop_id=p_shop_id';
  replacement:='from private.shop_refund_worker_authority a left join auth.users u on u.id=a.worker_user_id where a.shop_id=p_shop_id';
  if position(old in source)=0 then raise exception 'owner_refund_policy_worker_join_anchor_missing'; end if;
  source:=replace(source,old,replacement);
  execute source;

  source:=pg_catalog.pg_get_functiondef('public.owner_refund_approval_queue_v1(uuid)'::regprocedure);
  old:='''workerUserId'',r.worker_user_id,''policyVersion''';
  replacement:='''workerUserId'',r.worker_user_id,''workerDisplayName'',coalesce(nullif(btrim((select u.raw_user_meta_data->>''display_name'' from auth.users u where u.id=r.worker_user_id)),''''),''Worker ''||right(r.worker_user_id::text,4)),''policyVersion''';
  if position(old in source)=0 then raise exception 'owner_refund_queue_worker_name_anchor_missing'; end if;
  source:=replace(source,old,replacement);
  execute source;
end
$owner_refund_names$;

-- Workers can revisit their own exception requests on another device. This
-- reader does not require a live session because it exposes status only; the
-- canonical authorization writer still requires an active session.
create function public.worker_refund_request_status_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid:=auth.uid();
begin
  if actor is null or not exists(
    select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor
      and m.role='worker' and m.revoked_at is null
  ) then raise exception 'not_authorized' using errcode='42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'requestId',r.id,'saleId',r.sale_id,'policyVersion',r.policy_version,
      'businessDate',r.business_date,'payload',r.request_payload,
      'cashAmountCents',r.requested_cash_cents::text,'escalationCode',r.escalation_code,
      'createdAt',r.created_at,'expiresAt',r.expires_at,'state',r.state,
      'decisionNote',r.decision_note
    ) order by r.created_at desc)
    from (
      select * from private.sale_refund_approval_requests
      where shop_id=p_shop_id and worker_user_id=actor
      order by created_at desc limit 50
    ) r
  ),'[]'::jsonb);
end
$function$;

alter function public.worker_refund_request_status_v1(uuid) owner to postgres;
revoke all on function public.worker_refund_request_status_v1(uuid) from public,anon,service_role;
grant execute on function public.worker_refund_request_status_v1(uuid) to authenticated;

commit;
