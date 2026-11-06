begin;

-- The accepted CK19 policy uses an inclusive integer range. Normalize both
-- the installed check expression and its capability reference to explicit
-- integer bounds. BETWEEN and these bounds accept the same values; doing both
-- is necessary because assert_required_check_semantics compares the installed
-- constraint against the expression in its helper. Pin the exact validated
-- predecessor and successor so this cannot bless an arbitrary check/function.
do $ck19_reference_normalization$
declare
  source text;
  actual_expression text;
  actual_columns text[];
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

  select
    pg_catalog.pg_get_expr(c.conbin, c.conrelid),
    array(
      select a.attname::text
      from unnest(c.conkey) with ordinality k(attnum, n)
      join pg_catalog.pg_attribute a
        on a.attrelid = c.conrelid and a.attnum = k.attnum
      order by k.n
    )
  into actual_expression, actual_columns
  from pg_catalog.pg_constraint c
  where c.conrelid = 'public.shop_session_close_exceptions'::regclass
    and c.conname = 'shop_session_close_exceptions_ck19'
    and c.contype = 'c';

  if actual_expression is distinct from
      '(((note IS NULL) OR (((length(note) >= 1) AND (length(note) <= 200)) AND (note !~ ''[[:cntrl:]]''::text) AND (note !~ ''[0-9]{13,}''::text))) AND (authorizing_role = ''owner''::shop_role))'
     or actual_columns is distinct from array['note', 'authorizing_role']::text[]
     or not exists (
       select 1 from pg_catalog.pg_constraint c
       where c.conrelid = 'public.shop_session_close_exceptions'::regclass
         and c.conname = 'shop_session_close_exceptions_ck19'
         and c.contype = 'c'
         and c.convalidated
     ) then
    raise exception 'sprint_3f_ck19_constraint_predecessor_mismatch' using errcode='P0001';
  end if;

  alter table public.shop_session_close_exceptions
    drop constraint shop_session_close_exceptions_ck19;

  alter table public.shop_session_close_exceptions
    add constraint shop_session_close_exceptions_ck19 check (
      (note IS NULL OR (
        length(note) >= 1
        AND length(note) <= 200
        AND note !~ '[[:cntrl:]]'
        AND note !~ '[0-9]{13,}'
      ))
      AND authorizing_role = 'owner'::public.shop_role
    ) not valid;

  alter table public.shop_session_close_exceptions
    validate constraint shop_session_close_exceptions_ck19;

  select pg_catalog.pg_get_expr(c.conbin, c.conrelid)
  into actual_expression
  from pg_catalog.pg_constraint c
  where c.conrelid = 'public.shop_session_close_exceptions'::regclass
    and c.conname = 'shop_session_close_exceptions_ck19'
    and c.contype = 'c';

  if actual_expression is distinct from
      '(((note IS NULL) OR ((length(note) >= 1) AND (length(note) <= 200) AND (note !~ ''[[:cntrl:]]''::text) AND (note !~ ''[0-9]{13,}''::text))) AND (authorizing_role = ''owner''::shop_role))'
     or not exists (
       select 1 from pg_catalog.pg_constraint c
       where c.conrelid = 'public.shop_session_close_exceptions'::regclass
         and c.conname = 'shop_session_close_exceptions_ck19'
         and c.contype = 'c'
         and c.convalidated
     ) then
    raise exception 'sprint_3f_ck19_constraint_successor_mismatch' using errcode='P0001';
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
