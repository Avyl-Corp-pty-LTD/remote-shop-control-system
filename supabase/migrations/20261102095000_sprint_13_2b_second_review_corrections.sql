-- Second independent review: preserve executing credit reservations after expiry,
-- require enabled truncation guards, and remove superseded zero-leg exception handling.
begin;

do $second_review_refund_corrections$
declare
  source text;
  needle text;
  replacement text;
  cap_source text;
  marker text;
  tail text;
  old_fp text;
  new_fp text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_refund_plan(uuid,uuid)'::regprocedure);
  needle:=$n$and a.current_state in ('authorized','executing','executed') and a.expires_at>clock_timestamp();$n$;
  replacement:=$r$and a.current_state in ('authorized','executing','executed')
        and (a.current_state<>'authorized' or a.expires_at>clock_timestamp());$r$;
  if pg_catalog.strpos(source,needle)>0 then
    source:=pg_catalog.replace(source,needle,replacement);
    execute source;
  elsif pg_catalog.strpos(source,$state$a.current_state<>'authorized' or a.expires_at>clock_timestamp()$state$)=0 then
    raise exception 'second_review_plan_reservation_anchor_missing' using errcode='P0001';
  end if;

  -- The preflight persists unknown zero-leg overlap as an operation rejection
  -- before an authorization exists. Keep the completion writer's unrelated
  -- check violations visible instead of retaining an unreachable broad catch.
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  needle:=$n$    begin
      perform private.sale_refund_complete(shop,authid,opid,'immediate');
    exception when check_violation then
      if sqlerrm='reconciliation_overlap_unknown' then
        return private.finish_operation(shop,opid,'rejected','reconciliation_overlap_unknown','{}');
      end if;
      raise;
    end;$n$;
  replacement:=$r$    perform private.sale_refund_complete(shop,authid,opid,'immediate');$r$;
  if pg_catalog.strpos(source,needle)=0 then
    raise exception 'second_review_zero_leg_exception_anchor_missing' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;

  cap_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  needle:=$n$and t.tgname=c.relname||'_no_truncate'
        and not t.tgisinternal and t.tgtype=34)<>11 then$n$;
  replacement:=$r$and t.tgname=c.relname||'_no_truncate'
        and not t.tgisinternal and t.tgtype=34 and t.tgenabled in ('O','A'))<>11 then$r$;
  if pg_catalog.strpos(cap_source,needle)=0 then
    raise exception 'second_review_truncate_capability_anchor_missing' using errcode='P0001';
  end if;
  cap_source:=pg_catalog.replace(cap_source,needle,replacement);

  foreach marker in array array[
    'private.assert_refund_plan(uuid,uuid)',
    'public.sale_refund_authorize(jsonb)'
  ] loop
    needle:=pg_catalog.quote_literal(marker)||',';
    if pg_catalog.strpos(cap_source,needle)=0 then
      raise exception 'second_review_capability_fingerprint_anchor_missing:%',marker using errcode='P0001';
    end if;
    tail:=pg_catalog.substr(cap_source,pg_catalog.length(cap_source)
      -pg_catalog.strpos(pg_catalog.reverse(cap_source),pg_catalog.reverse(needle))+2);
    if pg_catalog.substr(tail,1,1)<>'''' then
      raise exception 'second_review_capability_fingerprint_missing:%',marker using errcode='P0001';
    end if;
    old_fp:=pg_catalog.substr(tail,2,64);
    new_fp:=pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef(marker::regprocedure),'sha256'),'hex');
    cap_source:=pg_catalog.replace(cap_source,needle||pg_catalog.quote_literal(old_fp),needle||pg_catalog.quote_literal(new_fp));
  end loop;
  execute cap_source;
end
$second_review_refund_corrections$;

revoke all on function private.assert_sprint13_2b_capabilities() from public,anon,authenticated,service_role;
select private.assert_sprint13_2b_capabilities();
commit;
