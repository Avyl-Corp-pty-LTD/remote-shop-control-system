begin;

-- The SECURITY DEFINER status reader must verify active same-shop Worker
-- membership before invoking the expiry writer for that shop.
do $refund_request_expiry_authorization_order$
declare source text; old_text text; replacement text;
begin
  source := pg_catalog.pg_get_functiondef(
    'public.worker_refund_request_status_v1(uuid)'::regprocedure
  );
  old_text := $anchor$  perform private.expire_refund_approval_requests(p_shop_id);
  if actor is null or not exists(
    select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor
      and m.role='worker' and m.revoked_at is null
  ) then raise exception 'not_authorized' using errcode='42501'; end if;$anchor$;
  replacement := $replacement$  if actor is null or not exists(
    select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor
      and m.role='worker' and m.revoked_at is null
  ) then raise exception 'not_authorized' using errcode='42501'; end if;
  perform private.expire_refund_approval_requests(p_shop_id);$replacement$;
  if pg_catalog.strpos(source, old_text) = 0 then
    raise exception 'refund_request_expiry_authorization_anchor_missing';
  end if;
  source := pg_catalog.replace(source, old_text, replacement);
  if pg_catalog.strpos(source, 'not_authorized') = 0
    or pg_catalog.strpos(source, 'perform private.expire_refund_approval_requests(p_shop_id)') = 0 then
    raise exception 'refund_request_expiry_authorization_patch_incomplete';
  end if;
  execute source;
end
$refund_request_expiry_authorization_order$;

commit;
