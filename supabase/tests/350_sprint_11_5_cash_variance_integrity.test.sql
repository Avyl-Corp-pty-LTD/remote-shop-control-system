begin;
select no_plan();

-- Copy the live cash-count CK6 definition into a scratch relation. This keeps
-- the test isolated from immutable production evidence while executing the
-- exact catalog expression installed on public.cash_counts.
create temporary table cash_count_variance_probe (
  basis_cents bigint not null,
  movement_net_cents bigint not null,
  expected_cents bigint not null,
  counted_cents bigint not null,
  variance_cents bigint not null
);
do $test$
declare ck6 text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid)
    into ck6
    from pg_catalog.pg_constraint c
   where c.conrelid='public.cash_counts'::regclass and c.conname='cash_counts_ck6';
  if ck6 is null then raise exception 'cash_counts_ck6_missing'; end if;
  execute 'alter table pg_temp.cash_count_variance_probe add constraint copied_cash_counts_ck6 '||ck6;
end;
$test$;

select lives_ok($$insert into cash_count_variance_probe(
  basis_cents,movement_net_cents,expected_cents,counted_cents,variance_cents
) values (9000,1000,10000,12500,2500)$$,
 'correct cash-count variance equals counted minus expected and is accepted');

select throws_ok($$insert into cash_count_variance_probe(
  basis_cents,movement_net_cents,expected_cents,counted_cents,variance_cents
) values (9000,1000,10000,12500,2499)$$,
 '23514',null,
 'database CHECK rejects a cash-count row whose variance differs from counted minus expected');

select * from finish();
rollback;
