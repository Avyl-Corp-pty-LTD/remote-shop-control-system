begin;

do $refund_amendment_guard_capability_repin$
declare
  assertion_source text;
  old_fingerprint constant text := 'ad786b74d34b36386a734324a46ef6f9bf76c889310a1ecfa70e9ff553305d50';
  new_fingerprint text;
begin
  assertion_source := pg_catalog.pg_get_functiondef('private.assert_amendment_ledger_semantics()'::regprocedure);
  if pg_catalog.strpos(assertion_source, old_fingerprint) = 0 then
    raise exception 'amendment_guard_capability_fingerprint_anchor_missing' using errcode='P0001';
  end if;
  select pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef('private.guard_sale_amendment_write()'::regprocedure),'sha256'),'hex')
    into new_fingerprint;
  assertion_source := pg_catalog.replace(assertion_source, old_fingerprint, new_fingerprint);
  execute assertion_source;
end
$refund_amendment_guard_capability_repin$;

select private.assert_amendment_ledger_semantics();
select private.assert_sprint13c_capabilities();
select private.assert_closing_regime_capabilities();
select private.assert_sprint13_2b_capabilities();

commit;
