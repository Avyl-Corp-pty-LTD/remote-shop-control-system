begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('33000000-0000-4000-8000-000000000001','authenticated','authenticated','check-shape-owner@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('33100000-0000-4000-8000-000000000001','CHECK shape control fixture');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('33200000-0000-4000-8000-000000000001','33100000-0000-4000-8000-000000000001','33000000-0000-4000-8000-000000000001','owner');
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);

alter table public.cash_counts drop constraint cash_counts_ck1;
alter table public.cash_counts add constraint cash_counts_ck1_format_probe
  check ((((closing_state)::public.shop_session_state) = ('closing'::public.shop_session_state)));
select lives_ok($$select public.enable_closing_regime_activation('check-shape-v1','33000000-0000-4000-8000-000000000001')$$,
 'equivalent cast/parenthesis form and renamed CHECK pass exact cooked-expression verification');
alter table public.cash_counts drop constraint cash_counts_ck1_format_probe;
alter table public.cash_counts add constraint cash_counts_ck1 check (closing_state='closing') not valid;
select throws_ok($$select public.enable_closing_regime_activation('check-shape-v1','33000000-0000-4000-8000-000000000001')$$,
 'P0001','closing_regime_capabilities_incomplete','exact but NOT VALID CHECK is refused');
alter table public.cash_counts validate constraint cash_counts_ck1;
select lives_ok($$select public.enable_closing_regime_activation('check-shape-v1','33000000-0000-4000-8000-000000000001')$$,
 'validated exact CHECK restores capability preflight');

create temporary table check_behavior_probe(state public.shop_session_state);
alter table check_behavior_probe add constraint check_behavior_probe_ck check (state='closing');
select throws_ok($$insert into check_behavior_probe values('active')$$,'23514',null,
 'intended CHECK rejects a wrong session state');
alter table check_behavior_probe drop constraint check_behavior_probe_ck;
alter table check_behavior_probe add constraint check_behavior_probe_ck check (state='closing' or true);
select lives_ok($$insert into check_behavior_probe values('active')$$,
 'OR true mutant admits the same wrong state, proving the constraint is materially discriminating');

select * from finish();
rollback;
