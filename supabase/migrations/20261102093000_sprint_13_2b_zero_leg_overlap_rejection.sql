-- Persist the canonical operation rejection before a zero-leg completion can
-- encounter unresolved positive count evidence. This leaves no orphan refund
-- authorization or speculative inventory movement.
do $refund_zero_leg_overlap_preflight$
declare source text; needle text; replacement text; cap_source text; tail text;
  old_fp text; new_fp text; marker text;
begin
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  needle:=$n$  session_row public.shop_sessions; created_at timestamptz:=clock_timestamp(); expired_auth record;$n$;
  replacement:=$r$  session_row public.shop_sessions; created_at timestamptz:=clock_timestamp(); expired_auth record;
  overlap_row record;$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_overlap_preflight_declaration_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  needle:=$n$  authid:=gen_random_uuid();
  perform set_config('avyl.refund_authorization_write',shop::text||':'||saleid::text||':'||opid::text||':'||creation::text,true);$n$;
  replacement:=$r$  if c_cash+c_card+reimb_cash+reimb_card=0 and ack<>'defer_to_count' then
    for line_item in select value from jsonb_array_elements(payload->'lines') x(value)
      where value->>'returnDisposition'='returned_sellable'
    loop
      select e.product_kind into effective_row from private.effective_sale_lines(shop,saleid) e
        where e.line_id=(line_item->>'sourceLineId')::uuid
          and e.is_replacement=(line_item->>'sourceType'='replacement_line');
      if effective_row.product_kind='physical' then
        select * into overlap_row from private.sale_correction_stock_overlap(shop,saleid,
          case when line_item->>'sourceType'='sale_line' then 'sale_line' else 'replacement_line' end,
          (line_item->>'sourceLineId')::uuid,session_row.id,
          (line_item->>'reverseQuantityThousandths')::numeric/1000);
        if overlap_row.disposition='unknown' then
          return private.finish_operation(shop,opid,'rejected','reconciliation_overlap_unknown','{}');
        elsif overlap_row.disposition='capacity_exceeded' then
          return private.finish_operation(shop,opid,'rejected','reconciliation_overlap_capacity_exceeded','{}');
        end if;
      end if;
    end loop;
  end if;
  authid:=gen_random_uuid();
  perform set_config('avyl.refund_authorization_write',shop::text||':'||saleid::text||':'||opid::text||':'||creation::text,true);$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_overlap_preflight_body_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);

  cap_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  marker:='public.sale_refund_authorize(jsonb)';
  needle:=pg_catalog.quote_literal(marker)||',';
  if pg_catalog.strpos(cap_source,needle)=0 then raise exception 'refund_overlap_capability_anchor_missing' using errcode='P0001'; end if;
  tail:=pg_catalog.substr(cap_source,pg_catalog.length(cap_source)
    -pg_catalog.strpos(pg_catalog.reverse(cap_source),pg_catalog.reverse(needle))+2);
  if pg_catalog.substr(tail,1,1)<>'''' then raise exception 'refund_overlap_capability_fingerprint_missing' using errcode='P0001'; end if;
  old_fp:=pg_catalog.substr(tail,2,64);
  new_fp:=pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef(marker::regprocedure),'sha256'),'hex');
  cap_source:=pg_catalog.replace(cap_source,needle||pg_catalog.quote_literal(old_fp),needle||pg_catalog.quote_literal(new_fp));
  execute cap_source;
end
$refund_zero_leg_overlap_preflight$;
revoke all on function private.assert_sprint13_2b_capabilities() from public,anon,authenticated,service_role;
select private.assert_sprint13_2b_capabilities();
