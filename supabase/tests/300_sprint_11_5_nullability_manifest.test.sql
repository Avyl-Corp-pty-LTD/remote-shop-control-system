begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('30000000-0000-4000-8000-000000000001','authenticated','authenticated','nullability-owner@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('30100000-0000-4000-8000-000000000002','Nullability mutation fixture');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('30200000-0000-4000-8000-000000000002','30100000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001','owner');
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.enable_closing_regime_activation('nullability-v1','30000000-0000-4000-8000-000000000001')$$,'positive control: capability preflight enables the baseline schema');

create function pg_temp.nullability_rejects_both(target_table text,target_column text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare relation regclass; before_expr text[]; after_expr text[]; message text; enable_refused boolean:=false; activation_refused boolean:=false; pk_name text; pk_def text;
begin
  relation:=target_table::regclass;
  select c.conname,pg_catalog.pg_get_constraintdef(c.oid) into pk_name,pk_def from pg_catalog.pg_constraint c
    where c.conrelid=relation and c.contype='p' and target_column=any(
      select a.attname::text from unnest(c.conkey) k(attnum) join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum);
  if pk_name is not null then execute format('alter table %s drop constraint %I',relation,pk_name); end if;
  select array_agg(pg_catalog.pg_get_expr(c.conbin,c.conrelid) order by c.conname) into before_expr
    from pg_catalog.pg_constraint c where c.conrelid=relation and c.contype='c';
  execute format('alter table %s alter column %I drop not null',relation,target_column);
  select array_agg(pg_catalog.pg_get_expr(c.conbin,c.conrelid) order by c.conname) into after_expr
    from pg_catalog.pg_constraint c where c.conrelid=relation and c.contype='c';
  if before_expr is distinct from after_expr then
    execute format('alter table %s alter column %I set not null',relation,target_column);
    if pk_name is not null then execute format('alter table %s add constraint %I %s',relation,pk_name,pk_def); end if;
    raise exception 'check_expression_changed_when_nullability_changed:%',target_table||'.'||target_column;
  end if;
  begin
    begin
      perform public.enable_closing_regime_activation('nullability-v1','30000000-0000-4000-8000-000000000001');
    exception when others then
      get stacked diagnostics message=message_text;
      if message<>'closing_regime_capabilities_incomplete' then raise; end if;
      enable_refused:=true;
    end;
    begin
      perform public.activate_stock_count_regime('30100000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001');
    exception when others then
      get stacked diagnostics message=message_text;
      if message<>'closing_regime_capabilities_incomplete' then raise; end if;
      activation_refused:=true;
    end;
  exception when others then
    execute format('alter table %s alter column %I set not null',relation,target_column);
    if pk_name is not null then execute format('alter table %s add constraint %I %s',relation,pk_name,pk_def); end if;
    raise;
  end;
  execute format('alter table %s alter column %I set not null',relation,target_column);
  if pk_name is not null then execute format('alter table %s add constraint %I %s',relation,pk_name,pk_def); end if;
  return enable_refused and activation_refused;
end;
$function$;

select ok(pg_temp.nullability_rejects_both('public.cash_counts','closing_state'),'RN cash closing_state: exact CHECK expression remains unchanged; both activation paths refuse nullable discriminator');
select ok(pg_temp.nullability_rejects_both('public.cash_counts','counted_cents'),'RN cash counted_cents: unchanged CHECK expression does not authorize NULL');
select ok(pg_temp.nullability_rejects_both('public.cash_counts','count_regime'),'RN cash count_regime: UNKNOWN safety is enforced structurally');
select ok(pg_temp.nullability_rejects_both('public.cash_counts','basis_source'),'RN cash basis_source: capability preflight refuses nullable basis class');
select ok(pg_temp.nullability_rejects_both('public.cash_counts','movement_net_cents'),'RN cash movement_net_cents: capability preflight refuses nullable movement sum');
select ok(pg_temp.nullability_rejects_both('public.stock_counts','closing_to_state'),'RN stock closing_to_state: capability preflight refuses nullable state discriminator');
select ok(pg_temp.nullability_rejects_both('public.stock_counts','closing_attempt_seq'),'RN stock closing_attempt_seq: capability preflight refuses nullable attempt');
select ok(pg_temp.nullability_rejects_both('public.stock_counts','validity'),'RN stock validity: capability preflight refuses nullable validity discriminator');
select ok(pg_temp.nullability_rejects_both('public.shop_session_closes','closing_to_state'),'RN close closing_to_state: capability preflight refuses nullable state');
select ok(pg_temp.nullability_rejects_both('public.shop_session_closes','closed_to_state'),'RN close closed_to_state: capability preflight refuses nullable state');
select ok(pg_temp.nullability_rejects_both('public.shop_session_closes','mode'),'RN close mode: capability preflight refuses nullable mode');
select ok(pg_temp.nullability_rejects_both('public.shop_session_closes','cash_status'),'RN close cash_status: capability preflight refuses nullable status');
select ok(pg_temp.nullability_rejects_both('public.shop_session_closes','stock_status'),'RN close stock_status: capability preflight refuses nullable status');
select ok(pg_temp.nullability_rejects_both('public.shop_session_closes','closing_attempt_seq'),'RN close attempt: capability preflight refuses nullable attempt');
select ok(pg_temp.nullability_rejects_both('public.shop_session_closes','closed_history_seq'),'RN close history sequence: capability preflight refuses nullable sequence');
select ok(pg_temp.nullability_rejects_both('public.shop_session_close_exceptions','reason_code'),'RN exception reason_code: capability preflight refuses nullable reason');
select ok(pg_temp.nullability_rejects_both('public.shop_session_close_exceptions','authorizing_role'),'RN exception role: capability preflight refuses nullable authority');
select ok(pg_temp.nullability_rejects_both('public.shop_session_close_exception_items','item_code'),'RN exception item_code: capability preflight refuses nullable item');

create temporary table null_check_probe(value integer check(value > 0));
insert into null_check_probe values(null);
select is((select count(*)::integer from null_check_probe),1,'SQL CHECK accepts UNKNOWN for NULL; the unchanged expression alone cannot protect a required discriminator');
select ok((select attnotnull=false from pg_catalog.pg_attribute where attrelid='public.cash_counts'::regclass and attname='basis_cents'),'IN basis_cents remains intentionally nullable');
select ok((select attnotnull=false from pg_catalog.pg_attribute where attrelid='public.cash_counts'::regclass and attname='expected_cents'),'IN expected_cents remains intentionally nullable');
select ok((select attnotnull=false from pg_catalog.pg_attribute where attrelid='public.cash_counts'::regclass and attname='variance_cents'),'IN variance_cents remains intentionally nullable');
select ok((select attnotnull=false from pg_catalog.pg_attribute where attrelid='public.cash_counts'::regclass and attname='actor_role'),'IN legacy actor_role remains nullable');
select lives_ok('select private.assert_required_check_semantics()','intentional NULL manifest entries retain the final check contract');

create temporary table final_nullable_check_probe (
  count_regime integer not null,
  blind_context_id uuid,
  visibility_generation bigint,
  supersedes_count_id uuid,
  actor_role public.shop_role,
  basis_source text not null,
  basis_cents bigint,
  expected_cents bigint,
  variance_cents bigint,
  movement_net_cents bigint not null,
  counted_cents bigint not null,
  policy_id uuid,
  petty_cash_target_cents bigint,
  retained_expected_cents bigint,
  expected_deposit_cents bigint,
  constraint final_ck4 check (count_regime = 1 or (blind_context_id is not null and visibility_generation is not null and supersedes_count_id is null and actor_role is not distinct from 'worker'::public.shop_role)),
  constraint final_ck6 check (variance_cents is not distinct from (counted_cents::numeric - expected_cents::numeric) and expected_cents is not distinct from (basis_cents::numeric + movement_net_cents::numeric)),
  constraint final_ck7 check (num_nonnulls(policy_id,petty_cash_target_cents,retained_expected_cents,expected_deposit_cents)=0 or (num_nonnulls(policy_id,petty_cash_target_cents,retained_expected_cents,expected_deposit_cents)=4 and retained_expected_cents::numeric+expected_deposit_cents::numeric=counted_cents::numeric))
);
select lives_ok($$insert into final_nullable_check_probe(count_regime,actor_role,basis_source,movement_net_cents,counted_cents) values(1,null,'opening_float',0,100)$$,'final CK4 keeps nullable legacy actor role compatible');
select throws_ok($$insert into final_nullable_check_probe(count_regime,blind_context_id,visibility_generation,actor_role,basis_source,movement_net_cents,counted_cents) values(2,gen_random_uuid(),1,null,'opening_float',0,100)$$,
 '23514',null,'final CK4 rejects regime-2 NULL actor role rather than accepting UNKNOWN');
select throws_ok($$insert into final_nullable_check_probe(count_regime,visibility_generation,actor_role,basis_source,movement_net_cents,counted_cents) values(2,1,'worker','opening_float',0,100)$$,
 '23514',null,'final CK4 requires a blind context for regime 2');
select throws_ok($$insert into final_nullable_check_probe(count_regime,blind_context_id,actor_role,basis_source,movement_net_cents,counted_cents) values(2,gen_random_uuid(),'worker','opening_float',0,100)$$,
 '23514',null,'final CK4 requires a visibility generation for regime 2');
select throws_ok($$insert into final_nullable_check_probe(count_regime,blind_context_id,visibility_generation,supersedes_count_id,actor_role,basis_source,movement_net_cents,counted_cents) values(2,gen_random_uuid(),1,gen_random_uuid(),'worker','opening_float',0,100)$$,
 '23514',null,'final CK4 forbids a superseded count in regime 2');
select throws_ok($$insert into final_nullable_check_probe(count_regime,basis_source,basis_cents,expected_cents,variance_cents,movement_net_cents,counted_cents) values(1,'opening_float',null,100,0,0,100)$$,
 '23514',null,'final CK6 rejects expected cash without a basis');
select lives_ok($$insert into final_nullable_check_probe(count_regime,basis_source,basis_cents,expected_cents,variance_cents,movement_net_cents,counted_cents) values(1,'none',null,null,null,0,100)$$,
 'final CK6 accepts the intentionally nullable no-basis shape');
select throws_ok($$insert into final_nullable_check_probe(count_regime,basis_source,movement_net_cents,counted_cents,policy_id) values(1,'opening_float',0,100,gen_random_uuid())$$,
 '23514',null,'final CK7 rejects a partial policy snapshot');
select throws_ok($$insert into final_nullable_check_probe(count_regime,basis_source,movement_net_cents,counted_cents,policy_id,petty_cash_target_cents,retained_expected_cents,expected_deposit_cents) values(1,'opening_float',0,100,gen_random_uuid(),50,60,30)$$,
 '23514',null,'final CK7 rejects a retained/deposit sum that differs from actual count');

select * from finish();
rollback;
