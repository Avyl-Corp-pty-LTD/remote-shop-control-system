begin;

-- Owner customer management reads the canonical customer credit position.
-- Register that direct consumer in the existing credit capability contract.
insert into private.credit_consumer_registry(consumer_signature,classification)
values('public.owner_customer_management(uuid)','ledger_consumer');

-- The capability assertion freezes the exact registry as JSON. Extend that
-- assertion by one reviewed identity and fail closed if the source has drifted.
do $sprint14_credit_consumer$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:=$anchor$        "public.owner_home_summary(uuid)":"ledger_consumer"$anchor$;
  replacement:=anchor||E',\n        "public.owner_customer_management(uuid)":"ledger_consumer"';
  if pg_catalog.strpos(source,anchor)=0 or
      pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))
        <>pg_catalog.length(anchor) then
    raise exception 'sprint14_credit_consumer_assertion_anchor_missing' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  execute source;
end
$sprint14_credit_consumer$;

select private.assert_sprint13_2a_capabilities();

commit;
