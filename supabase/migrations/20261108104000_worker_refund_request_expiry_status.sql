begin;

-- The cross-device Worker status reader must reflect the same authoritative
-- 24-hour expiry transition as the Owner queue and canonical writers.
do $worker_refund_request_expiry_status$
declare source text; old_text text; replacement text;
begin
  source := pg_catalog.pg_get_functiondef(
    'public.worker_refund_request_status_v1(uuid)'::regprocedure
  );
  if pg_catalog.strpos(source, 'STABLE') = 0 then
    raise exception 'worker_refund_request_status_stability_anchor_missing';
  end if;
  source := pg_catalog.replace(source, ' STABLE ', ' VOLATILE ');
  old_text := 'begin' || E'\n' || '  if actor is null';
  replacement := 'begin' || E'\n' ||
    '  perform private.expire_refund_approval_requests(p_shop_id);' || E'\n' ||
    '  if actor is null';
  if pg_catalog.strpos(source, old_text) = 0 then
    raise exception 'worker_refund_request_status_expiry_anchor_missing';
  end if;
  source := pg_catalog.replace(source, old_text, replacement);
  if pg_catalog.strpos(source, 'VOLATILE SECURITY DEFINER') = 0
    or pg_catalog.strpos(source, 'private.expire_refund_approval_requests(p_shop_id)') = 0
    or pg_catalog.strpos(source, 'search_path') = 0 then
    raise exception 'worker_refund_request_status_expiry_patch_incomplete';
  end if;
  execute source;
end
$worker_refund_request_expiry_status$;

commit;
