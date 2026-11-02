begin;
select plan(18);

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('44100000-0000-4000-8000-000000000001','authenticated','authenticated','credit-invalid-ledger@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('44110000-0000-4000-8000-000000000001','Invalid credit ledger fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('44120000-0000-4000-8000-000000000001','44110000-0000-4000-8000-000000000001','44100000-0000-4000-8000-000000000001','owner');
select set_config('avyl.customer_write','trusted:44110000-0000-4000-8000-000000000001:44140000-0000-4000-8000-000000000001',true);
insert into public.customers(shop_id,id,created_by) values
 ('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001','44100000-0000-4000-8000-000000000001');
select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date) values
 ('44150000-0000-4000-8000-000000000001','44110000-0000-4000-8000-000000000001','open',now(),
  '44100000-0000-4000-8000-000000000001',(now() at time zone 'Africa/Johannesburg')::date);
insert into public.devices(shop_id,id,first_seen_by) values
 ('44110000-0000-4000-8000-000000000001','44160000-0000-4000-8000-000000000001','44100000-0000-4000-8000-000000000001');
select set_config('avyl.legacy_credit_write','44110000-0000-4000-8000-000000000001:44140000-0000-4000-8000-000000000001:44170000-0000-4000-8000-000000000001',true);
insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id) values
 ('44170000-0000-4000-8000-000000000001','44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001',1,'legacy','legacy_known_date',10000,'2025-01-01','2025-04-01','44170000-0000-4000-8000-000000000001','44100000-0000-4000-8000-000000000001','44120000-0000-4000-8000-000000000001');
select set_config('avyl.legacy_credit_write','44110000-0000-4000-8000-000000000001:44140000-0000-4000-8000-000000000001:44170000-0000-4000-8000-000000000002',true);
insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id) values
 ('44170000-0000-4000-8000-000000000002','44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001',2,'legacy','legacy_known_date',6000,'2025-01-01','2025-04-01','44170000-0000-4000-8000-000000000002','44100000-0000-4000-8000-000000000001','44120000-0000-4000-8000-000000000001');

-- The trusted allocation guard and all constraints remain enabled.  Only the
-- deferred conservation check is postponed until the explicit named force.
select set_config('avyl.operation_claim','44110000-0000-4000-8000-000000000001:44180000-0000-4000-8000-000000000001',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('44110000-0000-4000-8000-000000000001','44180000-0000-4000-8000-000000000001','credit.repayment.record',1,1,decode(repeat('00',32),'hex'),1,'44100000-0000-4000-8000-000000000001','owner','44160000-0000-4000-8000-000000000001',1,'44150000-0000-4000-8000-000000000001','2026-10-18T10:00:00+02','Africa/Johannesburg','claimed');
select set_config('avyl.operation_execute','44110000-0000-4000-8000-000000000001:44180000-0000-4000-8000-000000000001',true);
update public.operations set state='accepted',result_code='repayment_recorded',processed_at=now()
 where shop_id='44110000-0000-4000-8000-000000000001' and operation_id='44180000-0000-4000-8000-000000000001';
select set_config('avyl.repayment_write','44110000-0000-4000-8000-000000000001:44180000-0000-4000-8000-000000000001',true);
insert into public.credit_repayments(id,shop_id,customer_id,operation_id,shop_session_id,actor_user_id,method,amount_cents,terminal_approved,recorded_at)
values('44190000-0000-4000-8000-000000000001','44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001','44180000-0000-4000-8000-000000000001','44150000-0000-4000-8000-000000000001','44100000-0000-4000-8000-000000000001','card',10001,true,'2025-04-02T10:00:00+02');
select set_config('avyl.repayment_allocation_write','44110000-0000-4000-8000-000000000001:44190000-0000-4000-8000-000000000001',true);
insert into public.credit_repayment_allocations(shop_id,repayment_id,customer_id,obligation_id,allocation_seq,amount_cents)
values('44110000-0000-4000-8000-000000000001','44190000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001','44170000-0000-4000-8000-000000000001',1,10001);

select is((select remaining_cents::text from private.credit_obligation_ledger('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001') where ledger_seq=1),'-1','M16A raw arithmetic remains negative');
select is((select ledger_valid from private.credit_obligation_ledger('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001') where ledger_seq=1),false,'M16B over-settled obligation is invalid');
-- A healthy tenant caller must not execute the checked ledger against an
-- unrelated invalid shop merely because the public view requests all shops.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('44100000-0000-4000-8000-000000000002','authenticated','authenticated','credit-valid-ledger@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('44110000-0000-4000-8000-000000000002','Valid isolated credit ledger fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('44120000-0000-4000-8000-000000000002','44110000-0000-4000-8000-000000000002','44100000-0000-4000-8000-000000000002','owner');
select set_config('avyl.customer_write','trusted:44110000-0000-4000-8000-000000000002:44140000-0000-4000-8000-000000000002',true);
insert into public.customers(shop_id,id,created_by) values
 ('44110000-0000-4000-8000-000000000002','44140000-0000-4000-8000-000000000002','44100000-0000-4000-8000-000000000002');
select set_config('avyl.legacy_credit_write','44110000-0000-4000-8000-000000000002:44140000-0000-4000-8000-000000000002:44170000-0000-4000-8000-000000000003',true);
insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id) values
 ('44170000-0000-4000-8000-000000000003','44110000-0000-4000-8000-000000000002','44140000-0000-4000-8000-000000000002',1,'legacy','legacy_known_date',5000,'2025-01-01','2025-04-01','44170000-0000-4000-8000-000000000003','44100000-0000-4000-8000-000000000002','44120000-0000-4000-8000-000000000002');
select set_config('request.jwt.claim.sub','44100000-0000-4000-8000-000000000002',true);
select is((select count(*)::integer from private.read_credit_obligations('44110000-0000-4000-8000-000000000002')),1,
 'valid tenant reads its own ledger while unrelated tenant is corrupt');
select is((select count(*)::integer from private.read_credit_obligations('44110000-0000-4000-8000-000000000001')),0,
 'valid tenant cannot read an unauthorised corrupt tenant');
select is((select count(*)::integer from public.credit_obligation_view),1,
 'public obligation view scopes validation to active caller memberships');
select set_config('request.jwt.claim.sub','44100000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claim.role','authenticated',true);
select throws_ok($$select * from private.customer_credit_state('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001','2025-05-01')$$,'P0001','credit_obligation_ledger_invalid','customer state fails closed');
select throws_ok($$select * from private.customer_credit_state_now('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001')$$,'P0001','credit_obligation_ledger_invalid','current state fails closed');
select throws_ok($$select * from private.credit_position_current('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001')$$,'P0001','credit_obligation_ledger_invalid','position fails closed');
select throws_ok($$select * from private.credit_delinquency_state('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001','2025-05-01')$$,'P0001','credit_obligation_ledger_invalid','delinquency fails closed without cross-obligation offset');
select throws_ok($$select * from private.credit_delinquency_state_now('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001')$$,'P0001','credit_obligation_ledger_invalid','current delinquency fails closed');
select throws_ok($$select * from private.read_credit_obligations('44110000-0000-4000-8000-000000000001')$$,'P0001','credit_obligation_ledger_invalid','obligation reader fails closed');
select throws_ok($$select * from public.credit_obligation_view$$,'P0001','credit_obligation_ledger_invalid','public obligation view fails closed for its authorised corrupt tenant');
select throws_ok($$select private.assert_customer_credit_ledger('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001')$$,'P0001','credit_obligation_ledger_invalid','customer-level ledger guard raises directly on an over-settled obligation');
select throws_ok($$select * from private.checked_credit_obligation_ledger('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001')$$,'P0001','credit_obligation_ledger_invalid','checked ledger fails closed');
select throws_ok($$select public.list_customer_credit_obligations('44110000-0000-4000-8000-000000000001','44140000-0000-4000-8000-000000000001')$$,'P0001','credit_obligation_ledger_invalid','customer obligation list fails closed');
select throws_ok($$select public.owner_credit_summary('44110000-0000-4000-8000-000000000001')$$,'P0001','credit_obligation_ledger_invalid','owner credit summary fails closed');
select throws_ok($$select public.owner_attention_page('44110000-0000-4000-8000-000000000001')$$,'P0001','credit_obligation_ledger_invalid','owner credit attention fails closed');
select throws_ok($$set constraints credit_settlement_conservation_guard immediate$$,'23514',null,'named settlement guard rejects the impossible state');

select * from finish();
rollback;
