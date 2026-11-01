begin;
select no_plan();

select ok(private.cash_movement_net_in_bigint_range(0::numeric,0::numeric),'cash movement net guard accepts zero');
select ok(private.cash_movement_net_in_bigint_range(-9223372036854775808::numeric,9223372036854775807::numeric),'cash movement net guard accepts both bigint endpoints');
select ok(not private.cash_movement_net_in_bigint_range(-9000000000000000000::numeric,-18000000000000000000::numeric),'till-cash expense net underflow is detected using numeric intermediates');
select ok(not private.cash_movement_net_in_bigint_range(9223372036854775807::numeric,9223372036854775808::numeric),'cash-sale net overflow is detected using numeric intermediates');
select ok(not private.cash_movement_net_in_bigint_range(-9000000000000000000::numeric,-18000000000000000000::numeric),'bank-deposit net underflow is detected using numeric intermediates');
select ok(not private.cash_movement_net_in_bigint_range(9223372036854775808::numeric,9223372036854775808::numeric),'an already out-of-range ledger net is rejected before a writer proceeds');

select is(
  (select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.operation_types'::regclass and conname='operation_types_code_check'),
  'CHECK ((code ~ ''^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$''::text))',
  'operation registry uses the widened, multi-segment lowercase grammar'
);
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='sale.create'),'1:3','sale.create retains v1/v2 and adds v3');
select ok(not exists(select 1 from public.sale_payments) and not exists(select 1 from public.cash_movements),'cash migration does not fabricate historical tender or cash movements');
select ok((select count(*)=11 from public.expense_categories),'seven original and four approved Owner operating categories are seeded');
select ok((select bool_and(relrowsecurity) from pg_class where oid in ('public.sale_payments'::regclass,'public.expenses'::regclass,'public.bank_deposits'::regclass,'public.cash_counts'::regclass,'public.cash_opening_floats'::regclass,'public.cash_movements'::regclass,'public.cash_policies'::regclass)),'all authoritative cash tables enable RLS');
select ok(not has_table_privilege('authenticated','public.cash_movements','insert') and not has_table_privilege('authenticated','public.expenses','update') and not has_table_privilege('service_role','public.bank_deposits','delete'),'authenticated and service roles have no direct cash mutation grant');
select ok(
 not has_table_privilege('authenticated','public.sale_payments','select') and
 not has_table_privilege('authenticated','public.cash_movements','select') and
 not has_table_privilege('authenticated','public.expenses','select') and
 not has_table_privilege('authenticated','public.bank_deposits','select') and
 not has_table_privilege('authenticated','public.cash_counts','select') and
 not has_table_privilege('authenticated','public.cash_opening_floats','select') and
 not has_table_privilege('authenticated','public.cash_policies','select'),
 'authenticated cannot read raw bigint cash facts'
);
select ok(
 not has_table_privilege('service_role','public.sale_payments','select') and
 not has_table_privilege('service_role','public.cash_movements','select') and
 not has_table_privilege('service_role','public.expenses','select') and
 not has_table_privilege('service_role','public.bank_deposits','select') and
 not has_table_privilege('service_role','public.cash_counts','select') and
 not has_table_privilege('service_role','public.cash_opening_floats','select') and
 not has_table_privilege('service_role','public.cash_policies','select'),
 'service role uses API-safe cash read views instead of raw fact tables'
);
select ok(
 (select bool_and(data_type='text') from information_schema.columns where table_schema='public' and table_name in
  ('sale_payment_view','cash_movement_view','expense_view','bank_deposit_view','cash_count_view','cash_opening_float_view','cash_policy_view','sale_tender_view','cash_position_view','cash_session_reconciliation_view') and column_name like '%cents%'),
 'every public operational view returns monetary cents as text'
);
select ok(
 (select bool_and(p.prosecdef and p.proconfig @> array['search_path=""']) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname like 'read\_%\_view' escape '\'),
 'read helpers are narrowly scoped SECURITY DEFINER functions with an empty search path'
);
select ok(exists(select 1 from pg_trigger where tgname='cash_operation_guard_from_operation') and exists(select 1 from pg_trigger where tgname='cash_movements_guard'),'deferred provenance and trusted movement guards are installed');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.cash_position_view'::regclass),'cash position view uses invoker security');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.cash_session_reconciliation_view'::regclass),'cash reconciliation view uses invoker security');
select ok(
  (select bool_and(code ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$') from public.operation_types),
  'all registered canonical names satisfy the widened grammar'
);
select ok(
  (select count(*)=10 from public.operation_types where code in (
    'sale.create','purchase.record','purchase.receive','purchase.record_emergency',
    'inventory.convert','inventory.write_off','inventory.opening_balance',
    'expense.record','bank_deposit.record','cash.count'
  )),
  'all existing canonical and Sprint 8 operation names remain registered'
);
select lives_ok(
  $$insert into public.operation_types(code,min_payload_version,max_payload_version) values ('group_with_under.sub_action.action_2',1,1)$$,
  'registry preserves existing multi-segment syntax with underscores'
);
select is(
  private.parse_operation_envelope(jsonb_build_object('envelopeVersion',1,'operationId','71000000-0000-4000-8000-000000000001','operationType','bank_deposit.record','payloadVersion',1,'shopId','72000000-0000-4000-8000-000000000001','actorId','73000000-0000-4000-8000-000000000001','deviceId','74000000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','75000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb))->>'operation_type',
  'bank_deposit.record',
  'trusted operation envelope parser accepts the approved underscored namespace'
);
select throws_ok(
  $$select private.parse_operation_envelope(jsonb_build_object('envelopeVersion',1,'operationId','71000000-0000-4000-8000-000000000001','operationType','bank-deposit.record','payloadVersion',1,'shopId','72000000-0000-4000-8000-000000000001','actorId','73000000-0000-4000-8000-000000000001','deviceId','74000000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','75000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb))$$,
  '22023','invalid_envelope','trusted operation envelope parser rejects malformed name punctuation'
);
select throws_ok($$insert into public.operation_types(code,min_payload_version,max_payload_version) values ('Bank.deposit',1,1)$$,'23514',null,'reject uppercase operation name');
select throws_ok($$insert into public.operation_types(code,min_payload_version,max_payload_version) values ('bank-deposit.record',1,1)$$,'23514',null,'reject hyphen in operation name');
select throws_ok($$insert into public.operation_types(code,min_payload_version,max_payload_version) values ('_bank.record',1,1)$$,'23514',null,'reject leading underscore');
select throws_ok($$insert into public.operation_types(code,min_payload_version,max_payload_version) values ('1bank.record',1,1)$$,'23514',null,'reject leading digit');
select throws_ok($$insert into public.operation_types(code,min_payload_version,max_payload_version) values ('bank..record',1,1)$$,'23514',null,'reject empty operation segment');
select throws_ok($$insert into public.operation_types(code,min_payload_version,max_payload_version) values ('bank.',1,1)$$,'23514',null,'reject trailing separator');
select throws_ok($$insert into public.operation_types(code,min_payload_version,max_payload_version) values ('bank deposit.record',1,1)$$,'23514',null,'reject whitespace');
select throws_ok($$insert into public.operation_types(code,min_payload_version,max_payload_version) values ('bank/deposit.record',1,1)$$,'23514',null,'reject uncontrolled punctuation');

-- Trusted movement corruption probes. These fixtures only establish valid shop,
-- session, operation, and actor provenance; every attempted INSERT below is
-- rejected by the production cash movement CHECK/FK layer.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('71000000-0000-4000-8000-000000000010','authenticated','authenticated','cash-matrix@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('72000000-0000-4000-8000-000000000010','Cash movement matrix fixture');
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('71000000-0000-4000-8000-000000000011','authenticated','authenticated','cash-matrix-second@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('72000000-0000-4000-8000-000000000011','Cash movement foreign fixture');
insert into public.devices(shop_id,id,first_seen_by)
values('72000000-0000-4000-8000-000000000010','73000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010');
insert into public.devices(shop_id,id,first_seen_by)
values('72000000-0000-4000-8000-000000000011','73000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000011');
select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
values('74000000-0000-4000-8000-000000000010','72000000-0000-4000-8000-000000000010','open',now(),'71000000-0000-4000-8000-000000000010',(now() at time zone 'Africa/Johannesburg')::date);
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000010','72000000-0000-4000-8000-000000000010',1,null,'open','71000000-0000-4000-8000-000000000010','owner');
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
values('74000000-0000-4000-8000-000000000011','72000000-0000-4000-8000-000000000011','open',now(),'71000000-0000-4000-8000-000000000011',(now() at time zone 'Africa/Johannesburg')::date);
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000011','72000000-0000-4000-8000-000000000011',1,null,'open','71000000-0000-4000-8000-000000000011','owner');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
select set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
 actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','expense.record',1,1,
 sha256(convert_to('cash-matrix','UTF8')),1,'71000000-0000-4000-8000-000000000010','owner',
 '73000000-0000-4000-8000-000000000010',1,'74000000-0000-4000-8000-000000000010',now(),'Africa/Johannesburg','claimed');
insert into public.operation_payloads(shop_id,operation_id,payload)
values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','{}');
update public.operations set state='needs_attention',result_code='session_not_active',processed_at=clock_timestamp()
where shop_id='72000000-0000-4000-8000-000000000010' and operation_id='75000000-0000-4000-8000-000000000010';

-- Real source fixtures used for the provenance mismatch cases below. Helpers
-- are pg_temp-only and use the production guards/triggers unchanged.
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000010',true);
select set_config('avyl.catalogue_write','trusted',true);
insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
values('76000000-0000-4000-8000-000000000010','72000000-0000-4000-8000-000000000010','Cash matrix service','digital_service','each','entered_at_sale','71000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010');
select set_config('avyl.catalogue_write','untrusted',true);
select set_config('avyl.cash_policy_write','72000000-0000-4000-8000-000000000010:77000000-0000-4000-8000-000000000010',true);
insert into public.cash_policies(id,shop_id,version_number,petty_cash_target_cents,banking_weekdays,created_by)
values('77000000-0000-4000-8000-000000000010','72000000-0000-4000-8000-000000000010',1,0,array[1]::smallint[],'71000000-0000-4000-8000-000000000010');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000011',true);
select set_config('avyl.catalogue_write','trusted',true);
insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
values('76000000-0000-4000-8000-000000000011','72000000-0000-4000-8000-000000000011','Foreign cash matrix service','digital_service','each','entered_at_sale','71000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000011');
select set_config('avyl.catalogue_write','untrusted',true);
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000010',true);
select set_config('avyl.cash_policy_write','72000000-0000-4000-8000-000000000011:77000000-0000-4000-8000-000000000011',true);
insert into public.cash_policies(id,shop_id,version_number,petty_cash_target_cents,banking_weekdays,created_by)
values('77000000-0000-4000-8000-000000000011','72000000-0000-4000-8000-000000000011',1,0,array[1]::smallint[],'71000000-0000-4000-8000-000000000011');

create function pg_temp.cash_matrix_claim(target_operation uuid,target_type text,target_version integer,target_seq bigint)
returns void language plpgsql set search_path=''
as $function$
begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:'||target_operation::text,true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:'||target_operation::text,true);
 insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
  actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
 values('72000000-0000-4000-8000-000000000010',target_operation,target_type,target_version,1,
  sha256(convert_to(target_operation::text,'UTF8')),1,'71000000-0000-4000-8000-000000000010','owner',
  '73000000-0000-4000-8000-000000000010',target_seq,'74000000-0000-4000-8000-000000000010',now(),'Africa/Johannesburg','claimed');
 insert into public.operation_payloads(shop_id,operation_id,payload)
 values('72000000-0000-4000-8000-000000000010',target_operation,'{}');
end;
$function$;

create function pg_temp.cash_matrix_claim_b(target_operation uuid,target_type text,target_version integer,target_seq bigint)
returns void language plpgsql set search_path=''
as $function$
begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000011:'||target_operation::text,true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000011:'||target_operation::text,true);
 insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
  actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
 values('72000000-0000-4000-8000-000000000011',target_operation,target_type,target_version,1,
  sha256(convert_to(target_operation::text,'UTF8')),1,'71000000-0000-4000-8000-000000000011','owner',
  '73000000-0000-4000-8000-000000000011',target_seq,'74000000-0000-4000-8000-000000000011',now(),'Africa/Johannesburg','claimed');
 insert into public.operation_payloads(shop_id,operation_id,payload)
 values('72000000-0000-4000-8000-000000000011',target_operation,'{}');
 update public.operations set state='accepted',result_code=case when target_type='sale.create' then 'sale_recorded' when target_type='expense.record' then 'expense_recorded' else 'bank_deposit_recorded' end,processed_at=clock_timestamp()
 where shop_id='72000000-0000-4000-8000-000000000011' and operation_id=target_operation;
end;
$function$;

-- Fully valid source facts in shop B establish that the foreign-source probes
-- below target existing facts, not missing UUIDs. Each has its required effect.
select lives_ok($$do $x$ begin
 perform pg_temp.cash_matrix_claim_b('75000000-0000-4000-8000-000000000061','sale.create',2,1);
 perform set_config('avyl.sale_write','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000061',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000061',true);
 insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents) values('76000000-0000-4000-8000-000000000061','72000000-0000-4000-8000-000000000011','75000000-0000-4000-8000-000000000061','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000011',100);
 insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id) values(gen_random_uuid(),'72000000-0000-4000-8000-000000000011','76000000-0000-4000-8000-000000000061',1,'76000000-0000-4000-8000-000000000011','Foreign cash matrix service','digital_service','each','entered_at_sale',1,100,100,null);
 insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id) values('77000000-0000-4000-8000-000000000061','72000000-0000-4000-8000-000000000011','76000000-0000-4000-8000-000000000061','cash',100,null,'75000000-0000-4000-8000-000000000061','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000011');
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id) values('72000000-0000-4000-8000-000000000011','75000000-0000-4000-8000-000000000061','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000011','cash_sale',100,'in','77000000-0000-4000-8000-000000000061');
 perform pg_temp.cash_matrix_claim_b('75000000-0000-4000-8000-000000000062','expense.record',1,2);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000062',true);
 insert into public.expenses(id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,description,amount_cents,payment_source) values('76000000-0000-4000-8000-000000000062','72000000-0000-4000-8000-000000000011','75000000-0000-4000-8000-000000000062','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000011','other','Foreign matrix expense',100,'till_cash');
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id) values('72000000-0000-4000-8000-000000000011','75000000-0000-4000-8000-000000000062','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000011','cash_expense',100,'out','76000000-0000-4000-8000-000000000062');
 perform pg_temp.cash_matrix_claim_b('75000000-0000-4000-8000-000000000063','bank_deposit.record',1,3);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000063',true);
 insert into public.bank_deposits(id,shop_id,operation_id,shop_session_id,actor_user_id,amount_cents,banked_on,policy_id,available_before_cents,petty_cash_target_cents,expected_deposit_cents,variance_cents) values('76000000-0000-4000-8000-000000000063','72000000-0000-4000-8000-000000000011','75000000-0000-4000-8000-000000000063','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000011',100,current_date,'77000000-0000-4000-8000-000000000011',100,0,100,0);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id) values('72000000-0000-4000-8000-000000000011','75000000-0000-4000-8000-000000000063','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000011','bank_deposit',100,'out','76000000-0000-4000-8000-000000000063');
 set constraints all immediate; set constraints all deferred;
end $x$ $$,'shop B cash sale, till expense, and bank deposit sources are valid committed golden fixtures');

create function pg_temp.cash_matrix_accept(target_operation uuid,target_code text)
returns void language plpgsql set search_path=''
as $function$
begin
 update public.operations set state='accepted',result_code=target_code,processed_at=clock_timestamp()
 where shop_id='72000000-0000-4000-8000-000000000010' and operation_id=target_operation;
end;
$function$;

create function pg_temp.cash_matrix_sale(target_operation uuid,target_sale uuid,target_payment uuid,target_method text,target_movement boolean,target_state text default 'accepted')
returns void language plpgsql set search_path=''
as $function$
begin
 perform pg_temp.cash_matrix_claim(target_operation,'sale.create',2,10+(select count(*) from public.operations));
 perform set_config('avyl.sale_write','72000000-0000-4000-8000-000000000010:'||target_operation::text,true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:'||target_operation::text,true);
 insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents)
 values(target_sale,'72000000-0000-4000-8000-000000000010',target_operation,'74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010',100);
 insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values(gen_random_uuid(),'72000000-0000-4000-8000-000000000010',target_sale,1,'76000000-0000-4000-8000-000000000010','Cash matrix service','digital_service','each','entered_at_sale',1,100,100,null);
 insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id)
 values(target_payment,'72000000-0000-4000-8000-000000000010',target_sale,target_method,100,case when target_method='card' then true else null end,target_operation,'74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010');
 if target_movement then
  if target_method='cash' then
   insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
   values('72000000-0000-4000-8000-000000000010',target_operation,'74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in',target_payment);
  else
   insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
   values('72000000-0000-4000-8000-000000000010',target_operation,'74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in',target_payment);
  end if;
 end if;
 if target_state='accepted' then perform pg_temp.cash_matrix_accept(target_operation,'sale_recorded');
 else update public.operations set state=target_state,result_code='payment_allocation_required',processed_at=clock_timestamp()
  where shop_id='72000000-0000-4000-8000-000000000010' and operation_id=target_operation; end if;
end;
$function$;

create function pg_temp.cash_matrix_expense(target_operation uuid,target_expense uuid,target_source text,target_movement boolean,target_state text default 'accepted')
returns void language plpgsql set search_path=''
as $function$
begin
 perform pg_temp.cash_matrix_claim(target_operation,'expense.record',1,100+(select count(*) from public.operations));
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:'||target_operation::text,true);
 insert into public.expenses(id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,description,amount_cents,payment_source)
 values(target_expense,'72000000-0000-4000-8000-000000000010',target_operation,'74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','other','Matrix expense',100,target_source);
 if target_movement then
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
  values('72000000-0000-4000-8000-000000000010',target_operation,'74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out',target_expense);
 end if;
 if target_state='accepted' then perform pg_temp.cash_matrix_accept(target_operation,'expense_recorded');
 else update public.operations set state=target_state,result_code='session_not_active',processed_at=clock_timestamp()
  where shop_id='72000000-0000-4000-8000-000000000010' and operation_id=target_operation; end if;
end;
$function$;

create function pg_temp.cash_matrix_deposit(target_operation uuid,target_deposit uuid,target_movement boolean,target_state text default 'accepted')
returns void language plpgsql set search_path=''
as $function$
begin
 perform pg_temp.cash_matrix_claim(target_operation,'bank_deposit.record',1,200+(select count(*) from public.operations));
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:'||target_operation::text,true);
 insert into public.bank_deposits(id,shop_id,operation_id,shop_session_id,actor_user_id,amount_cents,banked_on,policy_id,available_before_cents,petty_cash_target_cents,expected_deposit_cents,variance_cents)
 values(target_deposit,'72000000-0000-4000-8000-000000000010',target_operation,'74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010',100,current_date,'77000000-0000-4000-8000-000000000010',100,0,100,0);
 if target_movement then
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
  values('72000000-0000-4000-8000-000000000010',target_operation,'74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out',target_deposit);
 end if;
 if target_state='accepted' then perform pg_temp.cash_matrix_accept(target_operation,'bank_deposit_recorded');
 else update public.operations set state=target_state,result_code='session_not_active',processed_at=clock_timestamp()
  where shop_id='72000000-0000-4000-8000-000000000010' and operation_id=target_operation; end if;
end;
$function$;

select lives_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000020','76000000-0000-4000-8000-000000000020','77000000-0000-4000-8000-000000000020','cash',true);
 set constraints all immediate; set constraints all deferred;
end $x$ $$,'golden accepted cash sale, payment, and positive movement satisfy deferred guards');
select lives_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000021','76000000-0000-4000-8000-000000000021','77000000-0000-4000-8000-000000000021','card',false);
 set constraints all immediate; set constraints all deferred;
end $x$ $$,'golden accepted card payment with zero movement satisfies deferred guards');
select lives_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000022','76000000-0000-4000-8000-000000000022','till_cash',true);
 set constraints all immediate; set constraints all deferred;
end $x$ $$,'golden till-cash expense and negative movement satisfy deferred guards');
select lives_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000023','76000000-0000-4000-8000-000000000023','non_till',false);
 set constraints all immediate; set constraints all deferred;
end $x$ $$,'golden non-till expense with zero movement satisfies deferred guards');
select lives_ok($$do $x$ begin
 perform pg_temp.cash_matrix_deposit('75000000-0000-4000-8000-000000000024','76000000-0000-4000-8000-000000000024',true);
 set constraints all immediate; set constraints all deferred;
end $x$ $$,'golden bank deposit and negative movement satisfy deferred guards');

select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000020','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','77000000-0000-4000-8000-000000000061');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_sale_payment_id_operation_id_shop_s_fkey"','shop A movement cannot bind to an existing shop B cash payment');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000022','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000062');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_expense_id_operation_id_shop_sessio_fkey"','shop A movement cannot bind to an existing shop B till-cash expense');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000024','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000063');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_bank_deposit_id_operation_id_shop_s_fkey"','shop A movement cannot bind to an existing shop B bank deposit');

select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000025','76000000-0000-4000-8000-000000000025','77000000-0000-4000-8000-000000000025','cash',false);
 set constraints all immediate;
end $x$ $$,'23514','sale cash movement mismatch','accepted cash payment without movement is rejected by deferred assertion');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000026','76000000-0000-4000-8000-000000000026','till_cash',false);
 set constraints all immediate;
end $x$ $$,'23514','expense cash effect mismatch','accepted till-cash expense without movement is rejected by deferred assertion');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_deposit('75000000-0000-4000-8000-000000000027','76000000-0000-4000-8000-000000000027',false);
 set constraints all immediate;
end $x$ $$,'23514','accepted bank deposit requires one source and movement','accepted deposit without movement is rejected by deferred assertion');

select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000020','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','77000000-0000-4000-8000-000000000020');
end $x$ $$,'23505','duplicate key value violates unique constraint "cash_movement_sale_uidx"','duplicate cash_sale movement is rejected by source unique index');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000022','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000022');
end $x$ $$,'23505','duplicate key value violates unique constraint "cash_movement_expense_uidx"','duplicate cash_expense movement is rejected by source unique index');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000024','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000024');
end $x$ $$,'23505','duplicate key value violates unique constraint "cash_movement_deposit_uidx"','duplicate bank_deposit movement is rejected by source unique index');

select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000031','76000000-0000-4000-8000-000000000031','77000000-0000-4000-8000-000000000031','cash',false);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000031','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',99,'in','77000000-0000-4000-8000-000000000031');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_sale_payment_id_operation_id_shop_s_fkey"','wrong cash-sale movement amount against existing payment is rejected by composite FK');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000032','76000000-0000-4000-8000-000000000032','till_cash',false);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000032','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',99,'out','76000000-0000-4000-8000-000000000032');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_expense_id_operation_id_shop_sessio_fkey"','wrong cash-expense movement amount against existing expense is rejected by composite FK');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_deposit('75000000-0000-4000-8000-000000000033','76000000-0000-4000-8000-000000000033',false);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000033','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',99,'out','76000000-0000-4000-8000-000000000033');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_bank_deposit_id_operation_id_shop_s_fkey"','wrong bank-deposit movement amount against existing deposit is rejected by composite FK');

select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000034','76000000-0000-4000-8000-000000000034','77000000-0000-4000-8000-000000000034','cash',false);
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000021',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000021',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000021',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000021','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','77000000-0000-4000-8000-000000000034');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_sale_payment_id_operation_id_shop_s_fkey"','cash-sale source cannot be crossed onto a different accepted operation');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000035','76000000-0000-4000-8000-000000000035','till_cash',false);
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000024','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000035');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_expense_id_operation_id_shop_sessio_fkey"','cash-expense source cannot be crossed onto a different accepted operation');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_deposit('75000000-0000-4000-8000-000000000036','76000000-0000-4000-8000-000000000036',false);
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000020','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000036');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_bank_deposit_id_operation_id_shop_s_fkey"','bank-deposit source cannot be crossed onto a different accepted operation');

-- Existing-source actor/session/shop corruption is rejected by the BEFORE
-- provenance guard, ahead of FK/unique checks, while the referenced fact is real.
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000020','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000011','cash_sale',100,'in','77000000-0000-4000-8000-000000000020');
end $x$ $$,'23514','cash fact provenance mismatch','cash-sale movement with wrong actor is rejected by provenance guard against existing payment');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000022','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000011','cash_expense',100,'out','76000000-0000-4000-8000-000000000022');
end $x$ $$,'23514','cash fact provenance mismatch','cash-expense movement with wrong actor is rejected by provenance guard against existing expense');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000024','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000011','bank_deposit',100,'out','76000000-0000-4000-8000-000000000024');
end $x$ $$,'23514','cash fact provenance mismatch','bank-deposit movement with wrong actor is rejected by provenance guard against existing deposit');

select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000020',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000020','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','77000000-0000-4000-8000-000000000020');
end $x$ $$,'23514','cash fact provenance mismatch','cash-sale movement with wrong session is rejected against existing payment');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000022',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000022','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000022');
end $x$ $$,'23514','cash fact provenance mismatch','cash-expense movement with wrong session is rejected against existing expense');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000024',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000024','74000000-0000-4000-8000-000000000011','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000024');
end $x$ $$,'23514','cash fact provenance mismatch','bank-deposit movement with wrong session is rejected against existing deposit');

select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000020',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000020',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
 values('72000000-0000-4000-8000-000000000011','75000000-0000-4000-8000-000000000020','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','77000000-0000-4000-8000-000000000020');
end $x$ $$,'23514','cash fact provenance mismatch','cash-sale source from shop A cannot be bound to movement shop B');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000022',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000022',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
 values('72000000-0000-4000-8000-000000000011','75000000-0000-4000-8000-000000000022','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000022');
end $x$ $$,'23514','cash fact provenance mismatch','cash-expense source from shop A cannot be bound to movement shop B');
select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000024',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000011:75000000-0000-4000-8000-000000000024',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
 values('72000000-0000-4000-8000-000000000011','75000000-0000-4000-8000-000000000024','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000024');
end $x$ $$,'23514','cash fact provenance mismatch','bank-deposit source from shop A cannot be bound to movement shop B');

-- Non-accepted sources with otherwise valid matching movement provenance are
-- rejected by deferred source/operation assertions (one per source family).
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000041','76000000-0000-4000-8000-000000000041','77000000-0000-4000-8000-000000000041','cash',true,'needs_attention');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','cash sale/payment and movement cannot belong to needs_attention operation');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000042','76000000-0000-4000-8000-000000000042','till_cash',true,'needs_attention');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','cash expense and movement cannot belong to needs_attention operation');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_deposit('75000000-0000-4000-8000-000000000043','76000000-0000-4000-8000-000000000043',true,'needs_attention');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','bank deposit and movement cannot belong to needs_attention operation');

select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000051','76000000-0000-4000-8000-000000000051','77000000-0000-4000-8000-000000000051','cash',false);
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','77000000-0000-4000-8000-000000000051');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_sale_payment_id_operation_id_shop_s_fkey"','cash movement cannot claim a needs_attention operation for an accepted sale payment');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000052','76000000-0000-4000-8000-000000000052','till_cash',false);
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000052');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_expense_id_operation_id_shop_sessio_fkey"','cash movement cannot claim a needs_attention operation for an accepted cash expense');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_deposit('75000000-0000-4000-8000-000000000053','76000000-0000-4000-8000-000000000053',false);
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000053');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_bank_deposit_id_operation_id_shop_s_fkey"','cash movement cannot claim a needs_attention operation for an accepted bank deposit');

select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000021',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000021',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000021',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000021','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','77000000-0000-4000-8000-000000000021');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_sale_payment_id_operation_id_shop_s_fkey"','card sale payment cannot be bound to cash movement composite FK');

select throws_ok($$do $x$ begin
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000023',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000023',true);
 perform set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000023',true);
 insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000023','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000023');
end $x$ $$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_expense_id_operation_id_shop_sessio_fkey"','non_till expense cannot be bound to cash movement composite FK');

-- cash_sale structural CHECK matrix: source shape, movement type, direction,
-- zero/multiple sources. All failures name the first enforced CHECK.
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
select set_config('avyl.cash_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000010',true);
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'in','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','cash_sale with wrong movement type is rejected by movement/source CHECK');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','cash_sale with wrong source column is rejected by movement/source CHECK');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check"','cash_sale with zero source columns is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id,expense_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','76000000-0000-4000-8000-000000000010','77000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check"','cash_sale with multiple source columns is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'out','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','cash_sale with wrong direction is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_adjustment',100,'in','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','invalid movement type/source shape is first rejected by direction/source CHECK');

-- cash_expense and bank_deposit have the analogous CHECK protections.
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','cash_expense source with wrong movement type is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'in','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','cash_expense with wrong direction is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','cash_expense with wrong source column is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check"','cash_expense with zero source columns is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id,bank_deposit_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000010','77000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check"','cash_expense with multiple source columns is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','cash_expense with bank_deposit source is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','bank_deposit source with wrong movement type is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'in','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','bank_deposit with wrong direction is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check1"','bank_deposit with wrong source column is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check"','bank_deposit with zero source columns is rejected');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id,expense_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000010','77000000-0000-4000-8000-000000000010')$$,'23514','new row for relation "cash_movements" violates check constraint "cash_movements_check"','bank_deposit with multiple source columns is rejected');

-- Source FKs are composite: a well-shaped movement with any missing source
-- cannot bind to a fabricated/orphan ID.
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_sale',100,'in','76000000-0000-4000-8000-000000000099')$$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_sale_payment_id_operation_id_shop_s_fkey"','orphan cash_sale source is rejected by composite source FK');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','cash_expense',100,'out','76000000-0000-4000-8000-000000000098')$$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_expense_id_operation_id_shop_sessio_fkey"','orphan cash_expense source is rejected by composite source FK');
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','bank_deposit',100,'out','76000000-0000-4000-8000-000000000097')$$,'23503','insert or update on table "cash_movements" violates foreign key constraint "cash_movements_shop_id_bank_deposit_id_operation_id_shop_s_fkey"','orphan bank_deposit source is rejected by composite source FK');

-- Target 42: a terminal non-accepted operation may remain as history, but it
-- cannot own an authoritative source or movement. Each throws_ok call runs in
-- a rollback-safe subtransaction after forcing deferred constraint triggers.
create function pg_temp.cash_matrix_nonaccepted(target_operation uuid,target_type text,target_state text,target_seq bigint)
returns void language plpgsql set search_path=''
as $function$
begin
 perform pg_temp.cash_matrix_claim(target_operation,target_type,case when target_type='sale.create' then 2 else 1 end,target_seq);
 update public.operations set state=target_state,
  result_code=case when target_state='rejected' then 'invalid_payload' else 'session_not_active' end,
  processed_at=clock_timestamp()
 where shop_id='72000000-0000-4000-8000-000000000010' and operation_id=target_operation;
end;
$function$;

create function pg_temp.cash_matrix_nonaccepted_control(target_operation uuid,target_type text,target_state text,target_seq bigint)
returns void language plpgsql set search_path=''
as $function$
begin
 perform pg_temp.cash_matrix_nonaccepted(target_operation,target_type,target_state,target_seq);
 set constraints all immediate;
 set constraints all deferred;
end;
$function$;

create function pg_temp.cash_matrix_closing_attempt(target_attempt integer)
returns void language plpgsql set search_path=''
as $function$
declare prior public.shop_session_state;
begin
 perform set_config('avyl.session_lifecycle','trusted',true);
 select state into prior from public.shop_sessions where id='74000000-0000-4000-8000-000000000010';
 if prior='open' then
  update public.shop_sessions set state='active' where id='74000000-0000-4000-8000-000000000010';
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
   values('74000000-0000-4000-8000-000000000010','72000000-0000-4000-8000-000000000010',target_attempt-1,'open','active','71000000-0000-4000-8000-000000000010','owner');
 else
  update public.shop_sessions set state='active' where id='74000000-0000-4000-8000-000000000010';
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
   values('74000000-0000-4000-8000-000000000010','72000000-0000-4000-8000-000000000010',target_attempt-1,prior,'active','71000000-0000-4000-8000-000000000010','owner');
 end if;
 update public.shop_sessions set state='closing' where id='74000000-0000-4000-8000-000000000010';
 insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
  values('74000000-0000-4000-8000-000000000010','72000000-0000-4000-8000-000000000010',target_attempt,'active','closing','71000000-0000-4000-8000-000000000010','owner');
 perform set_config('avyl.session_lifecycle','untrusted',true);
end;
$function$;

select lives_ok($$select pg_temp.cash_matrix_nonaccepted_control('75000000-0000-4000-8000-000000000070','sale.create','needs_attention',700)$$,'non-accepted sale.create without facts is durable history');
select lives_ok($$select pg_temp.cash_matrix_nonaccepted_control('75000000-0000-4000-8000-000000000071','sale.create','rejected',701)$$,'rejected sale.create without facts is durable history');
select lives_ok($$select pg_temp.cash_matrix_nonaccepted_control('75000000-0000-4000-8000-000000000072','expense.record','needs_attention',702)$$,'non-accepted expense.record without facts is durable history');
select lives_ok($$select pg_temp.cash_matrix_nonaccepted_control('75000000-0000-4000-8000-000000000073','expense.record','rejected',703)$$,'rejected expense.record without facts is durable history');
select lives_ok($$select pg_temp.cash_matrix_nonaccepted_control('75000000-0000-4000-8000-000000000074','bank_deposit.record','needs_attention',704)$$,'non-accepted bank_deposit.record without facts is durable history');
select lives_ok($$select pg_temp.cash_matrix_nonaccepted_control('75000000-0000-4000-8000-000000000075','bank_deposit.record','rejected',705)$$,'rejected bank_deposit.record without facts is durable history');
select lives_ok($$select pg_temp.cash_matrix_nonaccepted_control('75000000-0000-4000-8000-000000000076','cash.count','needs_attention',706)$$,'non-accepted cash.count without facts is durable history');
select lives_ok($$select pg_temp.cash_matrix_nonaccepted_control('75000000-0000-4000-8000-000000000077','cash.count','rejected',707)$$,'rejected cash.count without facts is durable history');

select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000080','76000000-0000-4000-8000-000000000080','77000000-0000-4000-8000-000000000080','cash',false,'needs_attention');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','needs_attention sale/payment fact without movement is rejected');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000081','76000000-0000-4000-8000-000000000081','77000000-0000-4000-8000-000000000081','cash',true,'needs_attention');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','needs_attention sale/payment plus cash movement is rejected');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_sale('75000000-0000-4000-8000-000000000082','76000000-0000-4000-8000-000000000082','77000000-0000-4000-8000-000000000082','cash',true,'rejected');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','rejected sale/payment plus cash movement is rejected');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000083','76000000-0000-4000-8000-000000000083','till_cash',false,'needs_attention');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','needs_attention expense fact without movement is rejected');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000084','76000000-0000-4000-8000-000000000084','till_cash',true,'needs_attention');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','needs_attention expense plus cash movement is rejected');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_expense('75000000-0000-4000-8000-000000000085','76000000-0000-4000-8000-000000000085','till_cash',true,'rejected');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','rejected expense plus cash movement is rejected');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_deposit('75000000-0000-4000-8000-000000000086','76000000-0000-4000-8000-000000000086',false,'needs_attention');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','needs_attention deposit fact without movement is rejected');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_deposit('75000000-0000-4000-8000-000000000087','76000000-0000-4000-8000-000000000087',true,'needs_attention');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','needs_attention deposit plus cash movement is rejected');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_deposit('75000000-0000-4000-8000-000000000088','76000000-0000-4000-8000-000000000088',true,'rejected');
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','rejected deposit plus cash movement is rejected');

-- Count rows must be tied to a real closing attempt. Cycle this fixture session
-- through legal lifecycle history, then probe rejected count ownership on two
-- separate attempts so every count is a valid root candidate.
select set_config('avyl.cash_float_write','72000000-0000-4000-8000-000000000010:78000000-0000-4000-8000-000000000010',true);
select lives_ok($$insert into public.cash_opening_floats(id,shop_id,shop_session_id,amount_cents,actor_user_id) values('78000000-0000-4000-8000-000000000010','72000000-0000-4000-8000-000000000010','74000000-0000-4000-8000-000000000010',10000,'71000000-0000-4000-8000-000000000010')$$,'valid Owner opening-float fact fixture exists for immutability test');
select set_config('avyl.cash_float_write','untrusted',true);
select lives_ok($$select pg_temp.cash_matrix_closing_attempt(3)$$,'fixture session enters first valid closing attempt');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_nonaccepted('75000000-0000-4000-8000-000000000090','cash.count','needs_attention',900);
 insert into public.cash_counts(id,shop_id,operation_id,shop_session_id,actor_user_id,closing_attempt_seq,basis_cents,basis_source,movement_watermark,movement_net_cents,expected_cents,counted_cents,variance_cents)
 values('78000000-0000-4000-8000-000000000090','72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000090','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010',3,0,'opening_float',0,0,0,0,0);
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','needs_attention cash.count fact is rejected without any movement');
select lives_ok($$select pg_temp.cash_matrix_closing_attempt(5)$$,'fixture session enters second valid closing attempt');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_matrix_nonaccepted('75000000-0000-4000-8000-000000000091','cash.count','rejected',901);
 insert into public.cash_counts(id,shop_id,operation_id,shop_session_id,actor_user_id,closing_attempt_seq,basis_cents,basis_source,movement_watermark,movement_net_cents,expected_cents,counted_cents,variance_cents)
 values('78000000-0000-4000-8000-000000000091','72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000091','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010',5,0,'opening_float',0,0,0,0,0);
 set constraints all immediate;
end $x$ $$,'23514','non-accepted operation owns cash facts','rejected cash.count fact is rejected without any movement');

-- Target 47: construct one final accepted count fixture and exercise all 21
-- mutations as the database superuser. RLS/client grants cannot explain a pass.
select lives_ok($$select pg_temp.cash_matrix_closing_attempt(7)$$,'fixture session enters third valid closing attempt');
select lives_ok($$do $x$ begin
 perform pg_temp.cash_matrix_claim('75000000-0000-4000-8000-000000000092','cash.count',1,902);
 update public.operations set state='accepted',result_code='cash_counted',processed_at=clock_timestamp() where shop_id='72000000-0000-4000-8000-000000000010' and operation_id='75000000-0000-4000-8000-000000000092';
 insert into public.cash_counts(id,shop_id,operation_id,shop_session_id,actor_user_id,closing_attempt_seq,basis_cents,basis_source,movement_watermark,movement_net_cents,expected_cents,counted_cents,variance_cents)
 values('78000000-0000-4000-8000-000000000092','72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000092','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010',7,10000,'opening_float',0,0,10000,10000,0);
 set constraints all immediate; set constraints all deferred;
end $x$ $$,'accepted count fact exists for trusted immutability attempts');
select ok(
 (select bool_and(relowner=(select oid from pg_roles where rolname=current_user) and not relforcerowsecurity) from pg_class where oid in
  ('public.sale_payments'::regclass,'public.cash_movements'::regclass,'public.expenses'::regclass,'public.bank_deposits'::regclass,'public.cash_counts'::regclass,'public.cash_opening_floats'::regclass,'public.cash_policies'::regclass))
 and has_table_privilege(current_user,'public.sale_payments','truncate')
 and has_table_privilege(current_user,'public.cash_movements','truncate')
 and has_table_privilege(current_user,'public.expenses','truncate')
 and has_table_privilege(current_user,'public.bank_deposits','truncate')
 and has_table_privilege(current_user,'public.cash_counts','truncate')
 and has_table_privilege(current_user,'public.cash_opening_floats','truncate')
 and has_table_privilege(current_user,'public.cash_policies','truncate'),
 'immutability matrix runs as owner of every table with RLS bypass and TRUNCATE privilege'
);
select is((select count(*)::int from public.sale_payments where id='77000000-0000-4000-8000-000000000020'),1,'immutability target sale_payment exists');
select is((select count(*)::int from public.cash_movements where sale_payment_id='77000000-0000-4000-8000-000000000020'),1,'immutability target cash_movement exists');
select is((select count(*)::int from public.expenses where id='76000000-0000-4000-8000-000000000022'),1,'immutability target expense exists');
select is((select count(*)::int from public.bank_deposits where id='76000000-0000-4000-8000-000000000024'),1,'immutability target bank_deposit exists');
select is((select count(*)::int from public.cash_counts where id='78000000-0000-4000-8000-000000000092'),1,'immutability target cash_count exists');
select is((select count(*)::int from public.cash_opening_floats where id='78000000-0000-4000-8000-000000000010'),1,'immutability target opening float exists');
select is((select count(*)::int from public.cash_policies where id='77000000-0000-4000-8000-000000000010'),1,'immutability target cash policy exists');

select throws_ok($$update public.sale_payments set amount_cents=101 where shop_id='72000000-0000-4000-8000-000000000010' and id='77000000-0000-4000-8000-000000000020'$$,'23514','cash facts are immutable','sale_payments UPDATE is rejected by immutable trigger');
select throws_ok($$delete from public.sale_payments where shop_id='72000000-0000-4000-8000-000000000010' and id='77000000-0000-4000-8000-000000000020'$$,'23514','cash facts are immutable','sale_payments DELETE is rejected by immutable trigger');
select throws_ok($$truncate table public.sale_payments$$,'0A000','cannot truncate a table referenced in a foreign key constraint','sale_payments TRUNCATE is rejected by source/movement FK before trigger');
select throws_ok($$update public.cash_movements set amount_cents=amount_cents+1 where shop_id='72000000-0000-4000-8000-000000000010' and sale_payment_id='77000000-0000-4000-8000-000000000020'$$,'23514','cash facts are immutable','cash_movements UPDATE is rejected by immutable trigger');
select throws_ok($$delete from public.cash_movements where shop_id='72000000-0000-4000-8000-000000000010' and sale_payment_id='77000000-0000-4000-8000-000000000020'$$,'23514','cash facts are immutable','cash_movements DELETE is rejected by immutable trigger');
select throws_ok($$truncate table public.cash_movements$$,'23514','cash facts are immutable','cash_movements TRUNCATE is rejected by immutable trigger');
select throws_ok($$update public.expenses set description='Changed history' where shop_id='72000000-0000-4000-8000-000000000010' and id='76000000-0000-4000-8000-000000000022'$$,'23514','cash facts are immutable','expenses UPDATE is rejected by immutable trigger');
select throws_ok($$delete from public.expenses where shop_id='72000000-0000-4000-8000-000000000010' and id='76000000-0000-4000-8000-000000000022'$$,'23514','cash facts are immutable','expenses DELETE is rejected by immutable trigger');
select throws_ok($$truncate table public.expenses$$,'0A000','cannot truncate a table referenced in a foreign key constraint','expenses TRUNCATE is rejected by source/movement FK before trigger');
select throws_ok($$update public.bank_deposits set banked_on=banked_on+1 where shop_id='72000000-0000-4000-8000-000000000010' and id='76000000-0000-4000-8000-000000000024'$$,'23514','cash facts are immutable','bank_deposits UPDATE is rejected by immutable trigger');
select throws_ok($$delete from public.bank_deposits where shop_id='72000000-0000-4000-8000-000000000010' and id='76000000-0000-4000-8000-000000000024'$$,'23514','cash facts are immutable','bank_deposits DELETE is rejected by immutable trigger');
select throws_ok($$truncate table public.bank_deposits$$,'0A000','cannot truncate a table referenced in a foreign key constraint','bank_deposits TRUNCATE is rejected by source/movement FK before trigger');
select throws_ok($$update public.cash_counts set counted_cents=10001 where shop_id='72000000-0000-4000-8000-000000000010' and id='78000000-0000-4000-8000-000000000092'$$,'23514','cash facts are immutable','cash_counts UPDATE is rejected by immutable trigger');
select throws_ok($$delete from public.cash_counts where shop_id='72000000-0000-4000-8000-000000000010' and id='78000000-0000-4000-8000-000000000092'$$,'23514','cash facts are immutable','cash_counts DELETE is rejected by immutable trigger');
select throws_ok($$truncate table public.cash_counts$$,'0A000','cannot truncate a table referenced in a foreign key constraint','cash_counts TRUNCATE is rejected by its immutable close-result reference');
select throws_ok($$update public.cash_opening_floats set amount_cents=10001 where shop_id='72000000-0000-4000-8000-000000000010' and id='78000000-0000-4000-8000-000000000010'$$,'23514','cash configuration history is immutable','cash_opening_floats UPDATE is rejected by immutable trigger');
select throws_ok($$delete from public.cash_opening_floats where shop_id='72000000-0000-4000-8000-000000000010' and id='78000000-0000-4000-8000-000000000010'$$,'23514','cash configuration history is immutable','cash_opening_floats DELETE is rejected by immutable trigger');
select throws_ok($$truncate table public.cash_opening_floats$$,'23514','cash facts are immutable','cash_opening_floats TRUNCATE is rejected by immutable trigger');
select throws_ok($$update public.cash_policies set petty_cash_target_cents=1 where shop_id='72000000-0000-4000-8000-000000000010' and id='77000000-0000-4000-8000-000000000010'$$,'23514','cash configuration history is immutable','cash_policies UPDATE is rejected by immutable trigger');
select throws_ok($$delete from public.cash_policies where shop_id='72000000-0000-4000-8000-000000000010' and id='77000000-0000-4000-8000-000000000010'$$,'23514','cash configuration history is immutable','cash_policies DELETE is rejected by immutable trigger');
select throws_ok($$truncate table public.cash_policies$$,'0A000','cannot truncate a table referenced in a foreign key constraint','cash_policies TRUNCATE is rejected by deposit policy FK before trigger');

-- Target 5: an accepted v1 sale is pre-Sprint-8 history. It has its original
-- sale payload and line, but no fabricated payment or custody movement.
select lives_ok($$do $x$ declare historic_payload jsonb; begin
 historic_payload:=jsonb_build_object('saleId','76000000-0000-4000-8000-000000000110'::text,'lines',jsonb_build_array(
  jsonb_build_object('lineId','76000000-0000-4000-8000-000000000111'::text,'productId','76000000-0000-4000-8000-000000000010'::text,
   'pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','1234')));
 perform set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000110',true);
 perform set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000110',true);
 insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
 values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000110','sale.create',1,1,sha256(convert_to('historical-sale-v1','UTF8')),1,'71000000-0000-4000-8000-000000000010','owner','73000000-0000-4000-8000-000000000010',990,'74000000-0000-4000-8000-000000000010',now(),'Africa/Johannesburg','claimed');
 insert into public.operation_payloads(shop_id,operation_id,payload) values('72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000110',historic_payload);
 perform set_config('avyl.sale_write','72000000-0000-4000-8000-000000000010:75000000-0000-4000-8000-000000000110',true);
 insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents)
 values('76000000-0000-4000-8000-000000000110','72000000-0000-4000-8000-000000000010','75000000-0000-4000-8000-000000000110','74000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010',1234);
 insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('76000000-0000-4000-8000-000000000111','72000000-0000-4000-8000-000000000010','76000000-0000-4000-8000-000000000110',1,'76000000-0000-4000-8000-000000000010','Cash matrix service','digital_service','each','entered_at_sale',1,1234,1234,null);
 update public.operations set state='accepted',result_code='sale_recorded',processed_at=clock_timestamp()
 where shop_id='72000000-0000-4000-8000-000000000010' and operation_id='75000000-0000-4000-8000-000000000110';
 set constraints all immediate; set constraints all deferred;
end $x$ $$,'accepted historical sale.create v1 with valid payload and sale line survives all deferred Sprint 8 assertions');
select is((select count(*)::int from public.sales where shop_id='72000000-0000-4000-8000-000000000010' and id='76000000-0000-4000-8000-000000000110'),1,'historical accepted v1 sale remains present');
select is((select count(*)::int from public.sale_payments where shop_id='72000000-0000-4000-8000-000000000010' and sale_id='76000000-0000-4000-8000-000000000110'),0,'historical v1 sale has no backfilled payment');
select is((select count(*)::int from public.cash_movements where shop_id='72000000-0000-4000-8000-000000000010' and operation_id='75000000-0000-4000-8000-000000000110'),0,'historical v1 sale has no sale-derived cash movement');
insert into public.shop_memberships(id,shop_id,user_id,role) values('79000000-0000-4000-8000-000000000110','72000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000010','owner');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000010',true);
select is((select tender_recorded::text from public.sale_tender_view where shop_id='72000000-0000-4000-8000-000000000010' and sale_id='76000000-0000-4000-8000-000000000110'),'false','sale_tender_view reports no recorded tender for historical v1 sale');
select is((select legacy_v1_untendered::text from public.sale_tender_view where shop_id='72000000-0000-4000-8000-000000000010' and sale_id='76000000-0000-4000-8000-000000000110'),'true','sale_tender_view identifies historical v1 as untendered legacy history');
select is((select cash_amount_cents||':'||card_amount_cents from public.sale_tender_view where shop_id='72000000-0000-4000-8000-000000000010' and sale_id='76000000-0000-4000-8000-000000000110'),'0:0','historical tender view exposes zero recorded allocations rather than inferring tender');

-- Target 39: Session 0 anchors the 50,000-cent opening float. Session A is a
-- later, legitimately closed but uncounted historical session with +20,000
-- cash sale and -5,000 till expense. Session B must carry A's 65,000 result.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('71000000-0000-4000-8000-000000000120','authenticated','authenticated','cash-basis@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('72000000-0000-4000-8000-000000000120','Carried uncounted basis fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values('79000000-0000-4000-8000-000000000120','72000000-0000-4000-8000-000000000120','71000000-0000-4000-8000-000000000120','owner');
insert into public.devices(shop_id,id,first_seen_by) values('72000000-0000-4000-8000-000000000120','73000000-0000-4000-8000-000000000120','71000000-0000-4000-8000-000000000120');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000120',true);
select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date) values('74000000-0000-4000-8000-000000000120','72000000-0000-4000-8000-000000000120','open','2026-01-01 08:00:00+02','71000000-0000-4000-8000-000000000120','2026-01-01');
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values('74000000-0000-4000-8000-000000000120','72000000-0000-4000-8000-000000000120',1,null,'open','71000000-0000-4000-8000-000000000120','owner');
select set_config('avyl.cash_float_write','72000000-0000-4000-8000-000000000120:78000000-0000-4000-8000-000000000120',true);
insert into public.cash_opening_floats(id,shop_id,shop_session_id,amount_cents,actor_user_id) values('78000000-0000-4000-8000-000000000120','72000000-0000-4000-8000-000000000120','74000000-0000-4000-8000-000000000120',50000,'71000000-0000-4000-8000-000000000120');
select set_config('avyl.cash_float_write','untrusted',true);
update public.shop_sessions set state='active' where id='74000000-0000-4000-8000-000000000120';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values('74000000-0000-4000-8000-000000000120','72000000-0000-4000-8000-000000000120',2,'open','active','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closing' where id='74000000-0000-4000-8000-000000000120';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values('74000000-0000-4000-8000-000000000120','72000000-0000-4000-8000-000000000120',3,'active','closing','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closed',closed_at='2026-01-01 18:00:00+02',closed_by='71000000-0000-4000-8000-000000000120' where id='74000000-0000-4000-8000-000000000120';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values('74000000-0000-4000-8000-000000000120','72000000-0000-4000-8000-000000000120',4,'closing','closed','71000000-0000-4000-8000-000000000120','owner');
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date) values('74000000-0000-4000-8000-000000000121','72000000-0000-4000-8000-000000000120','open','2026-01-02 08:00:00+02','71000000-0000-4000-8000-000000000120','2026-01-02');
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values('74000000-0000-4000-8000-000000000121','72000000-0000-4000-8000-000000000120',1,null,'open','71000000-0000-4000-8000-000000000120','owner');
select set_config('avyl.catalogue_write','trusted',true);
insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by) values('76000000-0000-4000-8000-000000000120','72000000-0000-4000-8000-000000000120','Basis service','digital_service','each','entered_at_sale','71000000-0000-4000-8000-000000000120','71000000-0000-4000-8000-000000000120');
select set_config('avyl.catalogue_write','untrusted',true);
select is((select basis_cents||':'||basis_source from public.cash_position_view where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000121'),'50000:carried_uncounted','Session A begins from the known carried opening-float basis');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000120:75000000-0000-4000-8000-000000000120',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000120:75000000-0000-4000-8000-000000000120',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000120','75000000-0000-4000-8000-000000000120','sale.create',2,1,sha256(convert_to('basis-sale','UTF8')),1,'71000000-0000-4000-8000-000000000120','owner','73000000-0000-4000-8000-000000000120',1,'74000000-0000-4000-8000-000000000121',now(),'Africa/Johannesburg','claimed');
insert into public.operation_payloads(shop_id,operation_id,payload) values('72000000-0000-4000-8000-000000000120','75000000-0000-4000-8000-000000000120','{}');
update public.operations set state='accepted',result_code='sale_recorded',processed_at=clock_timestamp() where shop_id='72000000-0000-4000-8000-000000000120' and operation_id='75000000-0000-4000-8000-000000000120';
select set_config('avyl.sale_write','72000000-0000-4000-8000-000000000120:75000000-0000-4000-8000-000000000120',true);
select set_config('avyl.cash_write','72000000-0000-4000-8000-000000000120:75000000-0000-4000-8000-000000000120',true);
insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents) values('76000000-0000-4000-8000-000000000121','72000000-0000-4000-8000-000000000120','75000000-0000-4000-8000-000000000120','74000000-0000-4000-8000-000000000121','71000000-0000-4000-8000-000000000120',20000);
insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id) values('76000000-0000-4000-8000-000000000122','72000000-0000-4000-8000-000000000120','76000000-0000-4000-8000-000000000121',1,'76000000-0000-4000-8000-000000000120','Basis service','digital_service','each','entered_at_sale',1,20000,20000,null);
insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id) values('77000000-0000-4000-8000-000000000120','72000000-0000-4000-8000-000000000120','76000000-0000-4000-8000-000000000121','cash',20000,null,'75000000-0000-4000-8000-000000000120','74000000-0000-4000-8000-000000000121','71000000-0000-4000-8000-000000000120');
insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id) values('72000000-0000-4000-8000-000000000120','75000000-0000-4000-8000-000000000120','74000000-0000-4000-8000-000000000121','71000000-0000-4000-8000-000000000120','cash_sale',20000,'in','77000000-0000-4000-8000-000000000120');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000120:75000000-0000-4000-8000-000000000121',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000120:75000000-0000-4000-8000-000000000121',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000120','75000000-0000-4000-8000-000000000121','expense.record',1,1,sha256(convert_to('basis-expense','UTF8')),1,'71000000-0000-4000-8000-000000000120','owner','73000000-0000-4000-8000-000000000120',2,'74000000-0000-4000-8000-000000000121',now(),'Africa/Johannesburg','claimed');
insert into public.operation_payloads(shop_id,operation_id,payload) values('72000000-0000-4000-8000-000000000120','75000000-0000-4000-8000-000000000121','{}');
update public.operations set state='accepted',result_code='expense_recorded',processed_at=clock_timestamp() where shop_id='72000000-0000-4000-8000-000000000120' and operation_id='75000000-0000-4000-8000-000000000121';
select set_config('avyl.cash_write','72000000-0000-4000-8000-000000000120:75000000-0000-4000-8000-000000000121',true);
insert into public.expenses(id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,description,amount_cents,payment_source) values('76000000-0000-4000-8000-000000000123','72000000-0000-4000-8000-000000000120','75000000-0000-4000-8000-000000000121','74000000-0000-4000-8000-000000000121','71000000-0000-4000-8000-000000000120','utilities','Basis fixture expense',5000,'till_cash');
insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id) values('72000000-0000-4000-8000-000000000120','75000000-0000-4000-8000-000000000121','74000000-0000-4000-8000-000000000121','71000000-0000-4000-8000-000000000120','cash_expense',5000,'out','76000000-0000-4000-8000-000000000123');
select lives_ok($$do $x$ begin set constraints all immediate; set constraints all deferred; end $x$ $$,'carried-basis sale and expense sources with opposite movement signs satisfy all deferred assertions');
select set_config('avyl.session_lifecycle','trusted',true);
update public.shop_sessions set state='active' where id='74000000-0000-4000-8000-000000000121';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values('74000000-0000-4000-8000-000000000121','72000000-0000-4000-8000-000000000120',2,'open','active','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closing' where id='74000000-0000-4000-8000-000000000121';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values('74000000-0000-4000-8000-000000000121','72000000-0000-4000-8000-000000000120',3,'active','closing','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closed',closed_at='2026-01-02 18:00:00+02',closed_by='71000000-0000-4000-8000-000000000120' where id='74000000-0000-4000-8000-000000000121';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values('74000000-0000-4000-8000-000000000121','72000000-0000-4000-8000-000000000120',4,'closing','closed','71000000-0000-4000-8000-000000000120','owner');
select set_config('avyl.session_lifecycle','untrusted',true);
select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date) values('74000000-0000-4000-8000-000000000122','72000000-0000-4000-8000-000000000120','open','2026-01-03 08:00:00+02','71000000-0000-4000-8000-000000000120','2026-01-03');
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values('74000000-0000-4000-8000-000000000122','72000000-0000-4000-8000-000000000120',1,null,'open','71000000-0000-4000-8000-000000000120','owner');
select set_config('avyl.session_lifecycle','untrusted',true);
select is((select count(*)::int from public.cash_counts where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000121'),0,'prior cash movement session has no fabricated effective count');
select is((select effective_count_id::text from public.cash_session_reconciliation_view where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000121'),null,'prior cash reconciliation remains visibly uncounted');
select is((select basis_cents||':'||basis_source from public.cash_position_view where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000122'),'65000:carried_uncounted','next session carries 50,000 + 20,000 - 5,000 exactly');
select is((select expected_cash_cents from public.cash_position_view where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000122'),'65000','next session expected cash equals carried basis with no substituted zero');

-- M1: sessions opened before the one-time float must never inherit that later
-- float. Session identity and open order are considered before fallback math.
select set_config('avyl.session_lifecycle','trusted',true);
update public.shop_sessions set state='active' where id='74000000-0000-4000-8000-000000000122';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000122','72000000-0000-4000-8000-000000000120',2,'open','active','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closing' where id='74000000-0000-4000-8000-000000000122';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000122','72000000-0000-4000-8000-000000000120',3,'active','closing','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closed',closed_at='2026-01-03 18:00:00+02',closed_by='71000000-0000-4000-8000-000000000120' where id='74000000-0000-4000-8000-000000000122';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000122','72000000-0000-4000-8000-000000000120',4,'closing','closed','71000000-0000-4000-8000-000000000120','owner');
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date) values
 ('74000000-0000-4000-8000-000000000123','72000000-0000-4000-8000-000000000120','open','2025-12-30 08:00:00+02','71000000-0000-4000-8000-000000000120','2025-12-30');
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000123','72000000-0000-4000-8000-000000000120',1,null,'open','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='active' where id='74000000-0000-4000-8000-000000000123';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000123','72000000-0000-4000-8000-000000000120',2,'open','active','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closing' where id='74000000-0000-4000-8000-000000000123';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000123','72000000-0000-4000-8000-000000000120',3,'active','closing','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closed',closed_at='2025-12-30 18:00:00+02',closed_by='71000000-0000-4000-8000-000000000120' where id='74000000-0000-4000-8000-000000000123';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000123','72000000-0000-4000-8000-000000000120',4,'closing','closed','71000000-0000-4000-8000-000000000120','owner');
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date) values
 ('74000000-0000-4000-8000-000000000124','72000000-0000-4000-8000-000000000120','open','2025-12-31 08:00:00+02','71000000-0000-4000-8000-000000000120','2025-12-31');
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000124','72000000-0000-4000-8000-000000000120',1,null,'open','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='active' where id='74000000-0000-4000-8000-000000000124';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000124','72000000-0000-4000-8000-000000000120',2,'open','active','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closing' where id='74000000-0000-4000-8000-000000000124';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000124','72000000-0000-4000-8000-000000000120',3,'active','closing','71000000-0000-4000-8000-000000000120','owner');
update public.shop_sessions set state='closed',closed_at='2025-12-31 18:00:00+02',closed_by='71000000-0000-4000-8000-000000000120' where id='74000000-0000-4000-8000-000000000124';
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
values('74000000-0000-4000-8000-000000000124','72000000-0000-4000-8000-000000000120',4,'closing','closed','71000000-0000-4000-8000-000000000120','owner');
select set_config('avyl.session_lifecycle','untrusted',true);
select is((select basis_cents from public.cash_position_view where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000123'),null,'pre-float S0 has no basis after a later float is initialized');
select is((select basis_source from public.cash_position_view where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000123'),'no_basis','pre-float S0 remains no_basis');
select is((select basis_source from public.cash_position_view where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000124'),'no_basis','pre-float S1 remains no_basis despite S0 and later opening float');
select is((select basis_cents||':'||basis_source from public.cash_position_view where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000120'),'50000:opening_float','S2 float session retains its opening-float basis');
select is((select basis_cents||':'||basis_source from public.cash_position_view where shop_id='72000000-0000-4000-8000-000000000120' and shop_session_id='74000000-0000-4000-8000-000000000122'),'65000:carried_uncounted','future carried_uncounted basis still works after pre-float sessions are excluded');

select ok(not has_function_privilege('authenticated','private.parse_cash_cents(text)','EXECUTE'), 'decimal-cent parser is not an application RPC surface');
select ok(not has_function_privilege('anon','private.parse_cash_cents(text)','EXECUTE'), 'decimal-cent parser is not executable by anon');
select ok(not has_function_privilege('service_role','private.parse_cash_cents(text)','EXECUTE'), 'decimal-cent parser is not executable by service_role');

select * from finish();
rollback;
