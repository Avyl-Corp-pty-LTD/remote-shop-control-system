begin;

-- Keep every active Owner decision visible while bounding the terminal request
-- history returned by the same authenticated reader.
do $preserve_open_refund_exceptions$
declare source text; old_text text; replacement text;
begin
  source := pg_catalog.pg_get_functiondef(
    'public.owner_refund_approval_queue_v1(uuid)'::regprocedure
  );
  old_text := 'from (select * from private.sale_refund_approval_requests where shop_id=p_shop_id order by created_at desc limit 100) r';
  replacement := $query$from (
    select * from private.sale_refund_approval_requests
      where shop_id=p_shop_id and state in ('pending','approved')
    union all
    select terminal.* from (
      select * from private.sale_refund_approval_requests
        where shop_id=p_shop_id and state in ('declined','expired','used')
        order by created_at desc limit 100
    ) terminal
  ) r$query$;
  if pg_catalog.strpos(source, old_text) = 0 then
    raise exception 'preserve_open_refund_exceptions_source_anchor_missing';
  end if;
  source := pg_catalog.replace(source, old_text, replacement);
  if pg_catalog.strpos(source, 'state in (''pending'',''approved'')') = 0
    or pg_catalog.strpos(source, 'state in (''declined'',''expired'',''used'')') = 0
    or pg_catalog.strpos(source, 'limit 100') = 0 then
    raise exception 'preserve_open_refund_exceptions_patch_incomplete';
  end if;
  execute source;
end
$preserve_open_refund_exceptions$;

commit;
