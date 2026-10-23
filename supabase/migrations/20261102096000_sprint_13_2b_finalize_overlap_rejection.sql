-- Persist the exact overlap rejection while rolling back only attempted
-- finalization writes. Acknowledged external refunds continue to defer under
-- the frozen §14.5 rule and do not enter this exception branch.
begin;

do $refund_finalize_overlap_rejection$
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
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_finalize(jsonb)'::regprocedure);
  needle:=$n$  amendment:=private.sale_refund_complete(shop,authid,opid,'finalize');$n$;
  replacement:=$r$  begin
    amendment:=private.sale_refund_complete(shop,authid,opid,'finalize');
  exception when check_violation then
    if sqlerrm='reconciliation_overlap_unknown' then
      return private.finish_operation(shop,opid,'rejected','reconciliation_overlap_unknown','{}');
    end if;
    raise;
  end;$r$;
  if pg_catalog.strpos(source,needle)=0 then
    raise exception 'refund_finalize_overlap_rejection_anchor_missing' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;

  cap_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  marker:='public.sale_refund_finalize(jsonb)';
  needle:=pg_catalog.quote_literal(marker)||',';
  if pg_catalog.strpos(cap_source,needle)=0 then
    raise exception 'refund_finalize_overlap_capability_anchor_missing' using errcode='P0001';
  end if;
  tail:=pg_catalog.substr(cap_source,pg_catalog.length(cap_source)
    -pg_catalog.strpos(pg_catalog.reverse(cap_source),pg_catalog.reverse(needle))+2);
  if pg_catalog.substr(tail,1,1)<>'''' then
    raise exception 'refund_finalize_overlap_fingerprint_missing' using errcode='P0001';
  end if;
  old_fp:=pg_catalog.substr(tail,2,64);
  new_fp:=pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef(marker::regprocedure),'sha256'),'hex');
  cap_source:=pg_catalog.replace(cap_source,needle||pg_catalog.quote_literal(old_fp),needle||pg_catalog.quote_literal(new_fp));
  execute cap_source;
end
$refund_finalize_overlap_rejection$;

revoke all on function public.sale_refund_finalize(jsonb) from public,anon,service_role;
grant execute on function public.sale_refund_finalize(jsonb) to authenticated;
revoke all on function private.assert_sprint13_2b_capabilities() from public,anon,authenticated,service_role;
select private.assert_sprint13_2b_capabilities();
commit;
