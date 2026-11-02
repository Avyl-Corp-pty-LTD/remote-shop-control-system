begin;
select plan(4);
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('44300000-0000-4000-8000-000000000001','authenticated','authenticated','credit-order@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('44310000-0000-4000-8000-000000000001','Credit event order probe');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('44320000-0000-4000-8000-000000000001','44310000-0000-4000-8000-000000000001','44300000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by)
values('44310000-0000-4000-8000-000000000001','44330000-0000-4000-8000-000000000001','44300000-0000-4000-8000-000000000001');
select set_config('avyl.customer_write','trusted:44310000-0000-4000-8000-000000000001:44340000-0000-4000-8000-000000000001',true);
insert into public.customers(shop_id,id,created_by)
values('44310000-0000-4000-8000-000000000001','44340000-0000-4000-8000-000000000001','44300000-0000-4000-8000-000000000001');
select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
values('44350000-0000-4000-8000-000000000001','44310000-0000-4000-8000-000000000001','open',
 '2025-04-01T10:00:00+02','44300000-0000-4000-8000-000000000001','2025-04-01');
select set_config('avyl.legacy_credit_write',
 '44310000-0000-4000-8000-000000000001:44340000-0000-4000-8000-000000000001:44360000-0000-4000-8000-000000000001',true);
insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,
 issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id)
values('44360000-0000-4000-8000-000000000001','44310000-0000-4000-8000-000000000001',
 '44340000-0000-4000-8000-000000000001',1,'legacy','legacy_known_date',10000,
 '2025-01-01','2025-04-01','44360000-0000-4000-8000-000000000001',
 '44300000-0000-4000-8000-000000000001','44320000-0000-4000-8000-000000000001');
select set_config('avyl.operation_claim','44310000-0000-4000-8000-000000000001:44370000-0000-4000-8000-000000000001',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
 actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('44310000-0000-4000-8000-000000000001','44370000-0000-4000-8000-000000000001','credit.repayment.record',1,1,
 decode(repeat('00',32),'hex'),1,'44300000-0000-4000-8000-000000000001','owner',
 '44330000-0000-4000-8000-000000000001',1,'44350000-0000-4000-8000-000000000001',
 '2025-04-01T10:00:00+02','Africa/Johannesburg','claimed');
select set_config('avyl.operation_execute','44310000-0000-4000-8000-000000000001:44370000-0000-4000-8000-000000000001',true);
update public.operations set state='accepted',result_code='repayment_recorded',processed_at=clock_timestamp()
where shop_id='44310000-0000-4000-8000-000000000001' and operation_id='44370000-0000-4000-8000-000000000001';
select set_config('avyl.repayment_write','44310000-0000-4000-8000-000000000001:44370000-0000-4000-8000-000000000001',true);
insert into public.credit_repayments(id,shop_id,customer_id,operation_id,shop_session_id,actor_user_id,method,amount_cents,
 terminal_approved,recorded_at)
values('44380000-0000-4000-8000-000000000001','44310000-0000-4000-8000-000000000001',
 '44340000-0000-4000-8000-000000000001','44370000-0000-4000-8000-000000000001',
 '44350000-0000-4000-8000-000000000001','44300000-0000-4000-8000-000000000001','card',10000,true,
 '2025-04-02T00:00:00+02');
select set_config('avyl.repayment_allocation_write','44310000-0000-4000-8000-000000000001:44380000-0000-4000-8000-000000000001',true);
insert into public.credit_repayment_allocations(shop_id,repayment_id,customer_id,obligation_id,allocation_seq,amount_cents)
values('44310000-0000-4000-8000-000000000001','44380000-0000-4000-8000-000000000001',
 '44340000-0000-4000-8000-000000000001','44360000-0000-4000-8000-000000000001',1,10000);
set constraints credit_settlement_conservation_guard immediate;
select is((select event_order from private.credit_decrement_events('44310000-0000-4000-8000-000000000001',
 '44340000-0000-4000-8000-000000000001')),1,'decrement occurs after onset at equal event time');
select is((select has_unpaid_overdue from private.credit_delinquency_state('44310000-0000-4000-8000-000000000001',
 '44340000-0000-4000-8000-000000000001','2025-04-02')),false,'same-instant full repayment clears current overdue');
select is((select ban_start_on from private.credit_delinquency_state('44310000-0000-4000-8000-000000000001',
 '44340000-0000-4000-8000-000000000001','2025-04-02')),'2025-04-02'::date,
 'M5B onset precedes decrement and starts the episode');
select ok((select prosrc like '%order by event_at,event_order,tiebreak_id%' from pg_proc
 where oid='private.credit_delinquency_state(uuid,uuid,date)'::regprocedure),
 'M5 deterministic trace order includes the tiebreak after semantic event order');
select * from finish();
rollback;
