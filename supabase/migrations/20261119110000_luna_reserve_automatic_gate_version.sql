begin;

-- The begin-closing preflight (20261118100000) ignores a gate row whose capability version is
-- 'automatic-new-shop-v1', because that value marks the superseded implicit gate. An operator must therefore not be
-- able to enable the gate under that name: it would silently disable the preflight they meant to turn on.
-- The value is reserved; enable_closing_regime_activation refuses it with the same not_authorized error it uses for
-- every other invalid version, before it records anything.

do $reserve$
declare
  s text; anchor constant text := 'length(p_capability_version) not between 1 and 64'; n integer;
begin
  s := pg_catalog.pg_get_functiondef('public.enable_closing_regime_activation(text,uuid)'::regprocedure);
  if pg_catalog.strpos(s, 'automatic-new-shop-v1') > 0 then return; end if;
  n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, anchor, ''))) / pg_catalog.length(anchor);
  if n <> 1 then raise exception 'enable_closing_regime_activation anchor: expected 1, found %', n using errcode = 'P0001'; end if;
  execute pg_catalog.replace(s, anchor, anchor || E' or p_capability_version = ''automatic-new-shop-v1''');
end $reserve$;

commit;
