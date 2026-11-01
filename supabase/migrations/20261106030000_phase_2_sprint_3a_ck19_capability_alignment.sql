-- CK19 was originally declared with BETWEEN, as recorded in the approved
-- closing-regime capability manifest. Recreate only that constraint with the
-- same approved expression so PostgreSQL's deparser produces the same tree.
-- The prior expression is checked exactly before replacement; this migration
-- cannot silently replace a missing, weakened, or otherwise changed check.
begin;

do $migration$
declare
  actual_expression text;
  actual_columns text[];
begin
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
      '(((note IS NULL) OR ((length(note) >= 1) AND (length(note) <= 200) AND (note !~ ''[[:cntrl:]]''::text) AND (note !~ ''[0-9]{13,}''::text))) AND (authorizing_role = ''owner''::shop_role))'
     or actual_columns is distinct from array['note', 'authorizing_role']::text[]
     or not exists (
       select 1 from pg_catalog.pg_constraint c
       where c.conrelid = 'public.shop_session_close_exceptions'::regclass
         and c.conname = 'shop_session_close_exceptions_ck19'
         and c.contype = 'c'
         and c.convalidated
     ) then
    raise exception 'CK19_alignment_precondition_failed';
  end if;
end;
$migration$;

alter table public.shop_session_close_exceptions
  drop constraint shop_session_close_exceptions_ck19;

alter table public.shop_session_close_exceptions
  add constraint shop_session_close_exceptions_ck19 check (
    (note IS NULL OR (
      length(note) BETWEEN 1 AND 200
      AND note !~ '[[:cntrl:]]'
      AND note !~ '[0-9]{13,}'
    ))
    AND authorizing_role = 'owner'::public.shop_role
  ) not valid;

alter table public.shop_session_close_exceptions
  validate constraint shop_session_close_exceptions_ck19;

do $verification$
begin
  perform private.assert_required_check_semantics();
end;
$verification$;

commit;
