begin;
do $approval_result$
declare source text; old_fingerprint text; new_fingerprint text; capabilities text;
begin
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  source:=replace(source,
    'return private.finish_operation(shop,opid,''accepted'',''refund_approval_pending'',jsonb_build_object(''requestId'',policy_check->>''requestId''));',
    'return private.finish_operation(shop,opid,''accepted'',''refund_approval_pending'',jsonb_build_object(''entity_refs'',jsonb_build_array(jsonb_build_object(''type'',''refund_approval_request'',''id'',policy_check->>''requestId''))));');
  if position('''refund_approval_request''' in source)=0 then raise exception 'refund_approval_result_provenance_patch_failed'; end if;
  execute source;
  new_fingerprint:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure),'sha256'),'hex');
  old_fingerprint:='8abcfa8955c854b2a22a7010464a0ec7f6ea31b77a39597840a0829c059d3f2b';
  capabilities:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  if position(old_fingerprint in capabilities)=0 then raise exception 'refund_approval_capability_pin_missing'; end if;
  capabilities:=replace(capabilities,old_fingerprint,new_fingerprint);
  execute capabilities;
end
$approval_result$;
select private.assert_sprint13_2b_capabilities();
commit;
