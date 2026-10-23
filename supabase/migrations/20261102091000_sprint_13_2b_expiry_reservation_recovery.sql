-- Preserve credit reservations and operational task visibility for refund
-- plans that have crossed into execution before nominal expiry.
do $refund_expiry_reservation_recovery$
declare source text; needle text; replacement text; cap_source text; tail text;
  old_fp text; new_fp text; marker text;
begin
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  needle:=$n$and a.current_state in ('authorized','executing','executed')
        and a.expires_at>clock_timestamp();$n$;
  replacement:=$r$and a.current_state in ('authorized','executing','executed')
        and (a.current_state<>'authorized' or a.expires_at>clock_timestamp());$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_authorize_reservation_expiry_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);

  cap_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  marker:='public.sale_refund_authorize(jsonb)';
  needle:=pg_catalog.quote_literal(marker)||',';
  if pg_catalog.strpos(cap_source,needle)=0 then raise exception 'refund_expiry_capability_anchor_missing' using errcode='P0001'; end if;
  tail:=pg_catalog.substr(cap_source,pg_catalog.length(cap_source)
    -pg_catalog.strpos(pg_catalog.reverse(cap_source),pg_catalog.reverse(needle))+2);
  if pg_catalog.substr(tail,1,1)<>'''' then raise exception 'refund_expiry_capability_fingerprint_missing' using errcode='P0001'; end if;
  old_fp:=pg_catalog.substr(tail,2,64);
  new_fp:=pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef(marker::regprocedure),'sha256'),'hex');
  cap_source:=pg_catalog.replace(cap_source,needle||pg_catalog.quote_literal(old_fp),needle||pg_catalog.quote_literal(new_fp));
  execute cap_source;
end
$refund_expiry_reservation_recovery$;
revoke all on function private.assert_sprint13_2b_capabilities() from public,anon,authenticated,service_role;
select private.assert_sprint13_2b_capabilities();
