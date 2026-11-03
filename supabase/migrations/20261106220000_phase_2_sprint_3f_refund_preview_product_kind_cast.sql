begin;

-- Sprint 3F runtime verification found that the preview's plan path compared
-- the product_kind enum with an effective_kind text value. Keep the existing
-- predicate and normalize the enum operand explicitly. Pin both complete
-- definitions, function security, and the ledger predecessor so this forward
-- correction cannot bless an unrelated function body.
do $refund_preview_product_kind_cast$
declare
  source text;
  anchor text := 'source_row.product_kind is distinct from effective_kind';
  replacement text := 'source_row.product_kind::text is distinct from effective_kind';
begin
  if (select count(*) from supabase_migrations.schema_migrations) <> 184
     or (select max(version) from supabase_migrations.schema_migrations) <> '20261106210000'
     or not exists (select 1 from supabase_migrations.schema_migrations where version='20261106210000') then
    raise exception 'sprint_3f_refund_preview_product_kind_predecessor_ledger_mismatch' using errcode='P0001';
  end if;

  source := pg_catalog.pg_get_functiondef(
    'public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure
  );
  if encode(extensions.digest(source,'sha256'),'hex')
       is distinct from '069cb4bf728bff9383eace0c3cc673cdc7cf80b9c385c00e9707f67b08476748'
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))
       <> pg_catalog.length(anchor)
     or not exists (
       select 1 from pg_catalog.pg_proc p
       where p.oid='public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure
         and p.proowner='postgres'::regrole
         and p.prosecdef
         and p.provolatile='s'
         and p.proconfig @> array['search_path=""']::text[]
         and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
     ) then
    raise exception 'sprint_3f_refund_preview_product_kind_predecessor_mismatch' using errcode='P0001';
  end if;

  execute pg_catalog.replace(source,anchor,replacement);

  source := pg_catalog.pg_get_functiondef(
    'public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure
  );
  if encode(extensions.digest(source,'sha256'),'hex')
       is distinct from '81f7fa3e6b9c5c0a8f279c7dc87ab910ecec2496a45a00ccadb59e3a2c2d147f'
     or not exists (
       select 1 from pg_catalog.pg_proc p
       where p.oid='public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure
         and p.proowner='postgres'::regrole
         and p.prosecdef
         and p.provolatile='s'
         and p.proconfig @> array['search_path=""']::text[]
         and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
     ) then
    raise exception 'sprint_3f_refund_preview_product_kind_successor_mismatch' using errcode='P0001';
  end if;

  perform private.assert_refund_consumer_registry();
  perform private.assert_sprint13_2a_capabilities();
  perform private.assert_sprint13_2b_capabilities();
  perform private.assert_sprint13c_capabilities();
end
$refund_preview_product_kind_cast$;

commit;
