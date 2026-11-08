begin;

-- Keep the Owner queue bounded while making its existing decision history
-- visible. The reader still expires elapsed requests before it reports them.
do $owner_refund_decision_history$
declare source text; old_text text; replacement text;
begin
  source := pg_catalog.pg_get_functiondef(
    'public.owner_refund_approval_queue_v1(uuid)'::regprocedure
  );
  old_text := 'from private.sale_refund_approval_requests r where r.shop_id=p_shop_id and r.state in (''pending'',''approved'',''expired'')';
  replacement := 'from (select * from private.sale_refund_approval_requests where shop_id=p_shop_id order by created_at desc limit 100) r';
  if pg_catalog.strpos(source, old_text) = 0 then
    raise exception 'owner_refund_decision_history_source_anchor_missing';
  end if;
  source := pg_catalog.replace(source, old_text, replacement);

  old_text := '''decisionNote'',r.decision_note';
  replacement := '''decisionNote'',r.decision_note,''decidedAt'',r.decided_at';
  if pg_catalog.strpos(source, old_text) = 0 then
    raise exception 'owner_refund_decision_history_timestamp_anchor_missing';
  end if;
  source := pg_catalog.replace(source, old_text, replacement);

  if pg_catalog.strpos(source, 'limit 100') = 0
    or pg_catalog.strpos(source, '''decidedAt'',r.decided_at') = 0 then
    raise exception 'owner_refund_decision_history_patch_incomplete';
  end if;
  execute source;
end
$owner_refund_decision_history$;

commit;
