begin;
insert into private.credit_consumer_registry(consumer_signature,classification)
values ('public.worker_sale_refund_preview_v1(uuid,uuid,jsonb)','approved_direct_source_exception')
on conflict(consumer_signature) do update set classification=excluded.classification;

do $repin$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:=$anchor$        "public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)":"approved_direct_source_exception"$anchor$;
  replacement:=anchor||E',\n        "public.worker_sale_refund_preview_v1(uuid,uuid,jsonb)":"approved_direct_source_exception"';
  if pg_catalog.strpos(source,anchor)=0 or pg_catalog.strpos(source,'public.worker_sale_refund_preview_v1(uuid,uuid,jsonb)')>0 then
    raise exception 'worker_refund_credit_manifest_anchor_mismatch';
  end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  execute source;
end
$repin$;
select private.assert_sprint13_2a_capabilities();
select private.assert_refund_consumer_registry();
commit;
