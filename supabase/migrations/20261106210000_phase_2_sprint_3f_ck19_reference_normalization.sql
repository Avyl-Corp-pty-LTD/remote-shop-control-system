begin;

-- The accepted CK19 policy uses an inclusive integer range. PostgreSQL 17.11
-- deparses BETWEEN into a nested BoolExpr, while the equivalent explicit
-- integer bounds in the installed constraint deparse into a flattened AND.
-- Keep the existing fail-closed catalog comparison and correct only its
-- canonical reference expression. Pin the complete predecessor and successor
-- definitions so this cannot bless an arbitrary installed function body.
do $ck19_reference_normalization$
declare
  source text;
  anchor text := 'length(note) BETWEEN 1 AND 200';
  replacement text := 'length(note) >= 1 AND length(note) <= 200';
begin
  if (select count(*) from supabase_migrations.schema_migrations) <> 183
     or (select max(version) from supabase_migrations.schema_migrations) <> '20261106200000'
     or not exists (select 1 from supabase_migrations.schema_migrations where version='20261106200000') then
    raise exception 'sprint_3f_ck19_reference_predecessor_ledger_mismatch' using errcode='P0001';
  end if;

  source := pg_catalog.pg_get_functiondef(
    'private.assert_required_check_semantics_sprint12()'::regprocedure
  );
  if encode(extensions.digest(source,'sha256'),'hex')
       is distinct from '28f0e8deb709d4375614894a1fe5630d4f08a27dca04259b26a6a079932ee74a'
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))
       <> pg_catalog.length(anchor) then
    raise exception 'sprint_3f_ck19_reference_predecessor_mismatch' using errcode='P0001';
  end if;

  execute pg_catalog.replace(source,anchor,replacement);

  source := pg_catalog.pg_get_functiondef(
    'private.assert_required_check_semantics_sprint12()'::regprocedure
  );
  if encode(extensions.digest(source,'sha256'),'hex')
       is distinct from '0f1fb99d7b7aaa10eb59c7b744bca8da5d5091379a076d5bd24bc3f7a208d63a'
     or not exists (
       select 1 from pg_catalog.pg_proc p
       where p.oid='private.assert_required_check_semantics_sprint12()'::regprocedure
         and p.proowner='postgres'::regrole
         and p.prosecdef
         and p.proconfig @> array['search_path=""']::text[]
         and p.proacl='{postgres=X/postgres}'::aclitem[]
     ) then
    raise exception 'sprint_3f_ck19_reference_successor_mismatch' using errcode='P0001';
  end if;

  perform private.assert_required_check_semantics();
end
$ck19_reference_normalization$;

commit;
