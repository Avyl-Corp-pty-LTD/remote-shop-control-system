begin;

-- owner_sale_detail_v2 (20261103380000) omitted the `asOf` snapshot instant that
-- owner_sale_detail_v1 returns and that the shared client contract
-- (ownerSaleDetailV2Schema extends the V1 schema) requires. Against a live
-- database the Owner Sale details page therefore rejected every response as
-- unavailable; only mocked responses carried `asOf`. Add it exactly as V1 does.
-- Read-only reader: no writer, grant, formula or other field changes. Idempotent.
do $sale_detail_v2_as_of$
declare
  source text;
  anchor text := $anchor$jsonb_build_object('definitionVersion',2,'saleId',s.id,$anchor$;
  replacement text := $replacement$jsonb_build_object('definitionVersion',2,'asOf',statement_timestamp(),'saleId',s.id,$replacement$;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_sale_detail_v2(uuid,uuid)'::regprocedure);
  if pg_catalog.strpos(source,'''asOf''')>0 then
    return;
  end if;
  if pg_catalog.strpos(source,anchor)=0 then
    raise exception 'sprint13_5_sale_detail_v2_as_of_anchor_missing' using errcode='P0001';
  end if;
  execute pg_catalog.replace(source,anchor,replacement);
end
$sale_detail_v2_as_of$;

commit;
