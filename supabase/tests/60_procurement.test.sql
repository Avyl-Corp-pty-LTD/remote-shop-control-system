begin;
-- Fixture: these suites model purchase orders created BEFORE the procurement cutover (rolled back with the transaction).
update private.procurement_policy set new_orders_allowed=true;

select no_plan();

select has_table('public','suppliers','supplier master data exists');
select has_table('public','purchases','immutable purchase headers exist');
select has_table('public','purchase_lines','purchase lines exist');
select has_table('public','purchase_line_costs','purchase economics are separate');
select has_table('public','receipts','receipt headers exist');
select has_table('public','receipt_lines','receipt source lines exist');
select ok((select relrowsecurity from pg_class where oid='public.purchase_line_costs'::regclass),'purchase cost RLS enabled');
select ok(not has_table_privilege('authenticated','public.purchase_line_costs','insert'),'authenticated cannot insert costs');
select ok(not has_table_privilege('service_role','public.purchase_line_costs','insert'),'service role cannot insert costs');
select ok(has_table_privilege('service_role','public.purchase_line_costs','select'),'service role has explicit cost select');
select ok(exists(select 1 from pg_policy where polrelid='public.purchase_line_costs'::regclass and polname='inventory_owner_read_costs'),'cost reads are owner-only at RLS');
select ok(exists(select 1 from pg_policy where polrelid='public.suppliers'::regclass and polname='inventory_owner_read_suppliers'),'supplier reads are owner-only at RLS');
select ok(exists(select 1 from pg_trigger where tgname='purchases_guard'),'purchase headers are guarded');
select ok(exists(select 1 from pg_trigger where tgname='purchase_lines_guard'),'purchase lines are guarded');
select ok(exists(select 1 from pg_trigger where tgname='purchase_line_costs_guard'),'cost facts are guarded');
select ok(exists(select 1 from pg_trigger where tgname='receipts_guard'),'receipt headers are guarded');
select ok(exists(select 1 from pg_trigger where tgname='receipt_lines_guard'),'receipt lines are guarded');
select ok(exists(select 1 from pg_trigger where tgname='receipts_no_truncate'),'receipt truncation is blocked');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='purchases' and column_name in ('status','payment_status','transport_cost_cents')),'purchase status, payment and transport are not stored');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='purchase_line_costs' and column_name='unit_cost_cents'),'only line total cost is authoritative');
select ok(to_regclass('public.purchase_line_fulfilment_view') is not null,'fulfilment is derived');
select ok(to_regclass('public.purchase_line_cost_view') is not null,'owner cost view exists');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.purchase_line_fulfilment_view'::regclass),'fulfilment view uses invoker security');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.purchase_line_cost_view'::regclass),'cost view uses invoker security');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='purchase_line_fulfilment_view' and column_name like '%cost%'),'worker fulfilment projection has no economics');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='purchase.record'),'1:1','purchase.record is v1 only');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='purchase.receive'),'1:1','purchase.receive is v1 only');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='purchase.record_emergency'),'1:2','emergency purchase accepts v1 (terminal/cutover) and v2 (Sprint 11.4)');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='inventory.convert'),'1:1','conversion is v1 only');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='inventory.write_off'),'1:1','write-off is v1 only');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='inventory.opening_balance'),'1:2','opening registers v1 and the cost-aware v2');
select is((select count(*)::int from public.operation_types where code in ('purchase.record','purchase.receive','purchase.record_emergency','inventory.convert','inventory.write_off','inventory.opening_balance')),6,'exactly six inventory operation types are registered');

-- Exercise the cost view as real RLS principals against a real, guarded cost row.
insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('71000000-0000-4000-8000-000000000001','authenticated','authenticated','inventory-cost-owner@example.test','',now(),'{}','{}'),
 ('71000000-0000-4000-8000-000000000002','authenticated','authenticated','inventory-cost-worker@example.test','',now(),'{}','{}'),
 ('71000000-0000-4000-8000-000000000003','authenticated','authenticated','inventory-cost-other-worker@example.test','',now(),'{}','{}'),
 ('71000000-0000-4000-8000-000000000004','authenticated','authenticated','inventory-cost-revoked@example.test','',now(),'{}','{}'),
 ('71000000-0000-4000-8000-000000000005','authenticated','authenticated','inventory-cost-foreign-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('72000000-0000-4000-8000-000000000001','Inventory cost-view fixture'),
 ('72000000-0000-4000-8000-000000000002','Foreign inventory cost-view fixture');
insert into public.shop_memberships(id,shop_id,user_id,role,revoked_at) values
 ('73000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001','owner',null),
 ('73000000-0000-4000-8000-000000000002','72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000002','worker',null),
 ('73000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000003','worker',null),
 ('73000000-0000-4000-8000-000000000004','72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000004','worker',now()+interval '1 second'),
 ('73000000-0000-4000-8000-000000000005','72000000-0000-4000-8000-000000000002','71000000-0000-4000-8000-000000000005','owner',null);

set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('74000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001')$$,'owner opens cost-view fixture session');
select lives_ok($$select public.create_product('75000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','Cost-view product','physical','each','not_for_sale',null,null)$$,'owner creates inventory-only cost-view product');
select lives_ok($$select public.create_supplier('7a000000-0000-4000-8000-000000000101','72000000-0000-4000-8000-000000000001','Local supplier')$$,'local Owner creates supplier for anti-oracle test');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000005',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000005","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('74000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000002')$$,'foreign Owner opens their shop session');
select lives_ok($$select public.create_supplier('7a000000-0000-4000-8000-000000000102','72000000-0000-4000-8000-000000000002','Foreign supplier')$$,'foreign Owner creates supplier for anti-oracle test');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.rename_supplier('7a000000-0000-4000-8000-000000000102','probe')$$,'P0002','supplier_not_found','foreign supplier rename matches unknown-supplier result');
select throws_ok($$select public.rename_supplier('7a000000-0000-4000-8000-000000000199','probe')$$,'P0002','supplier_not_found','unknown supplier rename has same result');
select throws_ok($$select public.set_supplier_active('7a000000-0000-4000-8000-000000000102',false)$$,'P0002','supplier_not_found','foreign supplier activation matches unknown-supplier result');
select throws_ok($$select public.set_supplier_active('7a000000-0000-4000-8000-000000000199',false)$$,'P0002','supplier_not_found','unknown supplier activation has same result');
reset role;

insert into public.devices(shop_id,id,first_seen_by) values
 ('72000000-0000-4000-8000-000000000001','76000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000001',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
 actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000001','purchase.record_emergency',1,1,
 sha256(convert_to('cost-view-operation','UTF8')),1,'71000000-0000-4000-8000-000000000001','owner',
 '76000000-0000-4000-8000-000000000001',1,'74000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000001',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000001',true);
insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_name,purchase_date)
values('78000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000001',
 '74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001','emergency_local','Synthetic local supplier','2026-10-06');
insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity)
values('79000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000001',
 '75000000-0000-4000-8000-000000000001','each','Cost-view product',2);
insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents)
values('72000000-0000-4000-8000-000000000001','79000000-0000-4000-8000-000000000001',8000);
insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id)
values('78000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000001','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');
insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity)
values('79000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000003','78000000-0000-4000-8000-000000000001','79000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',2);
insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id)
values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',2,'receipt','79000000-0000-4000-8000-000000000003','77000000-0000-4000-8000-000000000001','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');

-- Seed one valid row for every movement source using trusted local transaction
-- context. These rows also let the tests execute the immutable guards directly.
set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.create_product('75000000-0000-4000-8000-000000000002','72000000-0000-4000-8000-000000000001','Conversion output fixture','physical','each','not_for_sale',null,null)$$,'owner creates second physical inventory item');
select lives_ok($$select public.create_product('75000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000001','Opening fixture item','physical','each','not_for_sale',null,null)$$,'owner creates fresh opening inventory item');
select lives_ok($$select public.create_product('75000000-0000-4000-8000-000000000004','72000000-0000-4000-8000-000000000001','Sale provenance product A','physical','each','fixed','90000000-0000-4000-8000-000000000001',100)$$,'owner creates fixed physical sale source product A');
select lives_ok($$select public.create_product('75000000-0000-4000-8000-000000000005','72000000-0000-4000-8000-000000000001','Sale provenance product B','physical','each','fixed','90000000-0000-4000-8000-000000000002',100)$$,'owner creates fixed physical sale source product B');
reset role;

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000001',true);
update public.operations set state='accepted',result_code='emergency_stock_recorded',result_metadata='{"entity_refs":[{"type":"purchase","id":"78000000-0000-4000-8000-000000000001"},{"type":"receipt","id":"78000000-0000-4000-8000-000000000003"}]}'::jsonb,processed_at=clock_timestamp() where shop_id='72000000-0000-4000-8000-000000000001' and operation_id='77000000-0000-4000-8000-000000000001';
select lives_ok($$select private.assert_inventory_source('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000001')$$,'accepted emergency purchase with receipt and movement passes source assertion');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002','purchase.receive',1,1,sha256(convert_to('receipt-facts','UTF8')),1,'71000000-0000-4000-8000-000000000001','owner','76000000-0000-4000-8000-000000000001',2,'74000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003','inventory.convert',1,1,sha256(convert_to('conversion-facts','UTF8')),1,'71000000-0000-4000-8000-000000000001','owner','76000000-0000-4000-8000-000000000001',3,'74000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004','inventory.write_off',1,1,sha256(convert_to('writeoff-facts','UTF8')),1,'71000000-0000-4000-8000-000000000001','owner','76000000-0000-4000-8000-000000000001',4,'74000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005','inventory.opening_balance',1,1,sha256(convert_to('opening-facts','UTF8')),1,'71000000-0000-4000-8000-000000000001','owner','76000000-0000-4000-8000-000000000001',5,'74000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000006','purchase.receive',1,1,sha256(convert_to('receipt-mismatch-operation','UTF8')),1,'71000000-0000-4000-8000-000000000001','owner','76000000-0000-4000-8000-000000000001',6,'74000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000007',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007','sale.create',1,1,sha256(convert_to('sale-source-control','UTF8')),1,'71000000-0000-4000-8000-000000000001','owner','76000000-0000-4000-8000-000000000001',7,'74000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000007',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000007',true);
select set_config('avyl.sale_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000007',true);
insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents)
values('69000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001',200);
insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
values('6a000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',1,'75000000-0000-4000-8000-000000000004','Sale provenance product A','physical','each','fixed',2,100,200,'90000000-0000-4000-8000-000000000001');
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000007',true);
insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id)
values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000004','each',-2,'sale','6a000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id)
values('78000000-0000-4000-8000-000000000002','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');
insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity)
values('79000000-0000-4000-8000-000000000002','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000002','78000000-0000-4000-8000-000000000001','79000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',2);
insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id)
values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',2,'receipt','79000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
insert into public.inventory_conversions(id,shop_id,operation_id,shop_session_id,actor_user_id)
values('7a000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');
insert into public.conversion_lines(id,shop_id,conversion_id,role,product_id,unit_code,quantity,declared_loss)
values
 ('7b000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','7a000000-0000-4000-8000-000000000001','input','75000000-0000-4000-8000-000000000001','each',2,0),
 ('7b000000-0000-4000-8000-000000000002','72000000-0000-4000-8000-000000000001','7a000000-0000-4000-8000-000000000001','output','75000000-0000-4000-8000-000000000002','each',1,0);
insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,conversion_line_id,operation_id,shop_session_id,actor_user_id)
values
 ('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-2,'conversion_input','7b000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001'),
 ('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000002','each',1,'conversion_output','7b000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
insert into public.stock_write_offs(id,shop_id,operation_id,shop_session_id,actor_user_id)
values('7c000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');
insert into public.stock_write_off_lines(id,shop_id,write_off_id,product_id,unit_code,quantity,reason_code)
values('7d000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','7c000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',1,'damaged');
insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,write_off_line_id,operation_id,shop_session_id,actor_user_id)
values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-1,'write_off','7d000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
insert into public.inventory_openings(id,shop_id,operation_id,shop_session_id,actor_user_id)
values('7e000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');
insert into public.inventory_opening_lines(id,shop_id,opening_id,product_id,unit_code,quantity)
values('7f000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','7e000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000003','each',3);
insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,opening_line_id,operation_id,shop_session_id,actor_user_id)
values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000003','each',3,'opening_balance','7f000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');
select is((select count(*)::int from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and receipt_line_id='79000000-0000-4000-8000-000000000002'),1,'valid receipt source has one movement');
select is((select quantity_delta from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and receipt_line_id='79000000-0000-4000-8000-000000000002'),2::numeric,'valid receipt movement is positive exact quantity');
select is((select count(*)::int from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and conversion_line_id='7b000000-0000-4000-8000-000000000001'),1,'valid conversion input has one movement');
select is((select quantity_delta from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and conversion_line_id='7b000000-0000-4000-8000-000000000001'),-2::numeric,'valid conversion input is negative exact quantity');
select is((select count(*)::int from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and conversion_line_id='7b000000-0000-4000-8000-000000000002'),1,'valid conversion output has one movement');
select is((select quantity_delta from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and conversion_line_id='7b000000-0000-4000-8000-000000000002'),1::numeric,'valid conversion output is positive exact quantity');
select is((select count(*)::int from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and write_off_line_id='7d000000-0000-4000-8000-000000000001'),1,'valid write-off source has one movement');
select is((select quantity_delta from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and write_off_line_id='7d000000-0000-4000-8000-000000000001'),-1::numeric,'valid write-off movement is negative exact quantity');
select is((select count(*)::int from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and opening_line_id='7f000000-0000-4000-8000-000000000001'),1,'valid opening source has one movement');
select is((select quantity_delta from public.inventory_movements where shop_id='72000000-0000-4000-8000-000000000001' and opening_line_id='7f000000-0000-4000-8000-000000000001'),3::numeric,'valid opening movement is positive exact quantity');

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
update public.operations set state='accepted',result_code='receipt_recorded',result_metadata='{"entity_refs":[{"type":"receipt","id":"78000000-0000-4000-8000-000000000002"}]}'::jsonb,processed_at=clock_timestamp() where shop_id='72000000-0000-4000-8000-000000000001' and operation_id='77000000-0000-4000-8000-000000000002';
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
update public.operations set state='accepted',result_code='conversion_recorded',result_metadata='{"entity_refs":[{"type":"conversion","id":"7a000000-0000-4000-8000-000000000001"}]}'::jsonb,processed_at=clock_timestamp() where shop_id='72000000-0000-4000-8000-000000000001' and operation_id='77000000-0000-4000-8000-000000000003';
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
update public.operations set state='accepted',result_code='write_off_recorded',result_metadata='{"entity_refs":[{"type":"write_off","id":"7c000000-0000-4000-8000-000000000001"}]}'::jsonb,processed_at=clock_timestamp() where shop_id='72000000-0000-4000-8000-000000000001' and operation_id='77000000-0000-4000-8000-000000000004';
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
update public.operations set state='accepted',result_code='opening_recorded',result_metadata='{"entity_refs":[{"type":"opening","id":"7e000000-0000-4000-8000-000000000001"}]}'::jsonb,processed_at=clock_timestamp() where shop_id='72000000-0000-4000-8000-000000000001' and operation_id='77000000-0000-4000-8000-000000000005';
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000007',true);
update public.operations set state='accepted',result_code='sale_recorded',result_metadata='{"entity_refs":[{"type":"sale","id":"69000000-0000-4000-8000-000000000001"}]}'::jsonb,processed_at=clock_timestamp() where shop_id='72000000-0000-4000-8000-000000000001' and operation_id='77000000-0000-4000-8000-000000000007';
select lives_ok($$set constraints inventory_source_operation_guard, inventory_source_movement_guard, opening_earliest_guard immediate$$,'accepted controls satisfy the deferred inventory source/movement assertions');
select lives_ok($$select private.assert_inventory_source('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007')$$,'physical sale source/movement invariant accepts exact control');
select lives_ok($$select private.assert_inventory_source('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002')$$,'receipt source/movement invariant accepts exact control');
select lives_ok($$select private.assert_inventory_source('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'conversion input/output source invariant accepts exact controls');
select lives_ok($$select private.assert_inventory_source('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004')$$,'write-off source/movement invariant accepts exact control');
select lives_ok($$select private.assert_inventory_source('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005')$$,'opening source/movement invariant accepts exact control');

select ok(exists(select 1 from pg_constraint where conrelid='public.purchase_lines'::regclass and contype='u' and pg_get_constraintdef(oid) like '%shop_id, purchase_id, id, product_id%'),'purchase lines expose the composite receipt provenance key');
select ok(exists(select 1 from pg_constraint where conrelid='public.receipts'::regclass and contype='u' and pg_get_constraintdef(oid) like '%shop_id, id, purchase_id%'),'receipts expose the composite purchase provenance key');
select lives_ok($$select private.assert_inventory_source('72000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000102')$$,'non-accepted operation with no inventory facts remains valid history');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id)
values('78000000-0000-4000-8000-000000000004','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000006','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000008',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000008','purchase.record',1,1,sha256(convert_to('receipt-fk-second-purchase','UTF8')),1,'71000000-0000-4000-8000-000000000001','owner','76000000-0000-4000-8000-000000000001',8,'74000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000008',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000008',true);
insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_id,supplier_name,purchase_date)
values('78000000-0000-4000-8000-000000000005','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000008','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001','owner_procurement','7a000000-0000-4000-8000-000000000101','Local supplier','2026-10-06');
insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity)
values('79000000-0000-4000-8000-000000000005','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000005','75000000-0000-4000-8000-000000000001','each','Cost-view product',1);
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000009',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000009','purchase.receive',1,1,sha256(convert_to('receipt-fk-second-receipt','UTF8')),1,'71000000-0000-4000-8000-000000000001','owner','76000000-0000-4000-8000-000000000001',9,'74000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000009',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000009',true);
insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id)
values('78000000-0000-4000-8000-000000000006','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000005','77000000-0000-4000-8000-000000000009','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001');
select throws_ok($$select private.assert_inventory_source('72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000006')$$,'23514','non-accepted operation cannot own inventory facts','non-accepted operation with inventory fact is rejected');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
select throws_ok($$insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity) values('79000000-0000-4000-8000-000000000101','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000004','78000000-0000-4000-8000-000000000001','79000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000005','each',1)$$,'23503',null,'receipt line cannot claim a product different from its purchase line');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000009',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000009',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000009',true);
select throws_ok($$insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity) values('79000000-0000-4000-8000-000000000102','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000006','78000000-0000-4000-8000-000000000005','79000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',1)$$,'23503',null,'receipt line purchase must match its purchase-line purchase');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000006',true);
select throws_ok($$insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity) values('79000000-0000-4000-8000-000000000103','72000000-0000-4000-8000-000000000001','78000000-0000-4000-8000-000000000004','78000000-0000-4000-8000-000000000005','79000000-0000-4000-8000-000000000005','75000000-0000-4000-8000-000000000001','each',1)$$,'23503',null,'receipt line purchase must match its receipt purchase');
alter table public.receipt_lines disable trigger receipt_lines_guard;
select throws_ok($$insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity) values('79000000-0000-4000-8000-000000000104','72000000-0000-4000-8000-000000000002','78000000-0000-4000-8000-000000000004','78000000-0000-4000-8000-000000000001','79000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000006','each',1)$$,'23503',null,'receipt line cannot cross shops');
alter table public.receipt_lines enable trigger receipt_lines_guard;

-- Real alternate provenance rows let FK and source assertions reject mismatches
-- for the intended reason rather than because the referenced identity is absent.
set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.activate_shop_session('74000000-0000-4000-8000-000000000001')$$,'fixture first session activates before creating a real second session');
select lives_ok($$select public.begin_shop_closing('74000000-0000-4000-8000-000000000001')$$,'fixture first session begins closing');
select lives_ok($$select public.close_shop_session('74000000-0000-4000-8000-000000000001')$$,'fixture first session closes through the trusted lifecycle');
select lives_ok($$select public.open_shop_session('74000000-0000-4000-8000-000000000002','72000000-0000-4000-8000-000000000001')$$,'same-shop alternate session is a real session row');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000005',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000005","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('74000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000002')$$,'foreign shop has a real session for cross-shop composite-FK tests');
select lives_ok($$select public.create_product('75000000-0000-4000-8000-000000000006','72000000-0000-4000-8000-000000000002','Foreign movement product','physical','each','fixed','90000000-0000-4000-8000-000000000003',100)$$,'foreign shop has a real matching physical product');
reset role;

insert into public.devices(shop_id,id,first_seen_by) values('72000000-0000-4000-8000-000000000002','76000000-0000-4000-8000-000000000002','71000000-0000-4000-8000-000000000005');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000002:77000000-0000-4000-8000-000000000101',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000101','sale.create',1,1,sha256(convert_to('foreign-sale-provenance','UTF8')),1,'71000000-0000-4000-8000-000000000005','owner','76000000-0000-4000-8000-000000000002',1,'74000000-0000-4000-8000-000000000003',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000002:77000000-0000-4000-8000-000000000102',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000102','purchase.receive',1,1,sha256(convert_to('foreign-receipt-provenance','UTF8')),1,'71000000-0000-4000-8000-000000000005','owner','76000000-0000-4000-8000-000000000002',2,'74000000-0000-4000-8000-000000000003',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000002:77000000-0000-4000-8000-000000000103',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000103','inventory.convert',1,1,sha256(convert_to('foreign-conversion-provenance','UTF8')),1,'71000000-0000-4000-8000-000000000005','owner','76000000-0000-4000-8000-000000000002',3,'74000000-0000-4000-8000-000000000003',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000002:77000000-0000-4000-8000-000000000104',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000104','inventory.write_off',1,1,sha256(convert_to('foreign-writeoff-provenance','UTF8')),1,'71000000-0000-4000-8000-000000000005','owner','76000000-0000-4000-8000-000000000002',4,'74000000-0000-4000-8000-000000000003',now(),'Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000002:77000000-0000-4000-8000-000000000105',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('72000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000105','inventory.opening_balance',1,1,sha256(convert_to('foreign-opening-provenance','UTF8')),1,'71000000-0000-4000-8000-000000000005','owner','76000000-0000-4000-8000-000000000002',5,'74000000-0000-4000-8000-000000000003',now(),'Africa/Johannesburg','claimed');

create function pg_temp.mutate_inventory_then_assert(p_mutation text,p_shop uuid,p_operation uuid)
returns void language plpgsql as $function$
begin execute p_mutation; perform private.assert_inventory_source(p_shop,p_operation); end
$function$;
create function pg_temp.insert_foreign_shop_movement(p_source_column text,p_movement_type text,p_source_id uuid,p_operation_id uuid,p_delta numeric)
returns void language plpgsql as $function$
declare statement text; op_shop uuid:='72000000-0000-4000-8000-000000000002';
begin
 perform set_config('avyl.operation_claim',op_shop::text||':'||p_operation_id::text,true);
 perform set_config('avyl.operation_execute',op_shop::text||':'||p_operation_id::text,true);
 perform set_config('avyl.inventory_write',op_shop::text||':'||p_operation_id::text,true);
 if p_source_column not in ('sale_line_id','receipt_line_id','conversion_line_id','write_off_line_id','opening_line_id') then raise exception 'invalid local test source selector'; end if;
 statement:=format('insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,%I,operation_id,shop_session_id,actor_user_id) values ($1,$2,''physical'',''each'',$3,$4,$5,$6,$7,$8)',p_source_column);
 execute statement using op_shop,'75000000-0000-4000-8000-000000000006'::uuid,p_delta,p_movement_type,p_source_id,p_operation_id,'74000000-0000-4000-8000-000000000003'::uuid,'71000000-0000-4000-8000-000000000005'::uuid;
end
$function$;
alter table public.inventory_movements disable trigger inventory_movements_guard;
select throws_ok($$select pg_temp.mutate_inventory_then_assert('delete from public.inventory_movements where sale_line_id=''6a000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007')$$,'23514','sale source movement invariant failed','missing physical sale movement reaches the source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set quantity_delta=-1 where sale_line_id=''6a000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007')$$,'23514','sale source movement invariant failed','wrong sale quantity reaches the source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set product_id=''75000000-0000-4000-8000-000000000005'' where sale_line_id=''6a000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007')$$,'23514','sale source movement invariant failed','wrong sale product reaches the source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set operation_id=''77000000-0000-4000-8000-000000000004'' where sale_line_id=''6a000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007')$$,'23514','sale source movement invariant failed','wrong sale operation reaches the source assertion using another accepted operation');
select throws_ok($$select pg_temp.insert_foreign_shop_movement('sale_line_id','sale','6a000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000101',-2)$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_sale_line_id_fkey"','sale source from another shop is rejected by its typed composite FK');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000007',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000007',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000007',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000004','each',-2,'sale','6a000000-0000-4000-8000-000000000099','77000000-0000-4000-8000-000000000007','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_sale_line_id_fkey"','orphan sale movement is rejected by its typed source FK');
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000004','each',-2,'sale','6a000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23505','duplicate key value violates unique constraint "inventory_movement_sale_source_uidx"','second sale movement is rejected by its source unique index');
select throws_ok($$update public.inventory_movements set quantity_delta=2 where sale_line_id='6a000000-0000-4000-8000-000000000001'$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_sign"','positive sale movement is rejected by the sign CHECK');
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000004','each',-2,'sale','79000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000007','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_check"','sale type cannot be paired with a receipt source column');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000004','each',2,'receipt','6a000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_check"','receipt type cannot be paired with a sale source column');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set shop_session_id=''74000000-0000-4000-8000-000000000002'' where sale_line_id=''6a000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','sale session mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set actor_user_id=''71000000-0000-4000-8000-000000000002'' where sale_line_id=''6a000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000007')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','sale actor mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set shop_session_id=''74000000-0000-4000-8000-000000000002'' where receipt_line_id=''79000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','receipt session mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set actor_user_id=''71000000-0000-4000-8000-000000000002'' where receipt_line_id=''79000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','receipt actor mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set shop_session_id=''74000000-0000-4000-8000-000000000002'' where conversion_line_id=''7b000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','conversion input session mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set actor_user_id=''71000000-0000-4000-8000-000000000002'' where conversion_line_id=''7b000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','conversion input actor mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set shop_session_id=''74000000-0000-4000-8000-000000000002'' where conversion_line_id=''7b000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','conversion output session mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set actor_user_id=''71000000-0000-4000-8000-000000000002'' where conversion_line_id=''7b000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','conversion output actor mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set shop_session_id=''74000000-0000-4000-8000-000000000002'' where write_off_line_id=''7d000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','write-off session mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set actor_user_id=''71000000-0000-4000-8000-000000000002'' where write_off_line_id=''7d000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','write-off actor mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set shop_session_id=''74000000-0000-4000-8000-000000000002'' where opening_line_id=''7f000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','opening session mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set actor_user_id=''71000000-0000-4000-8000-000000000002'' where opening_line_id=''7f000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"','opening actor mismatch is rejected by the operation/session/actor composite FK');
select throws_ok($$select pg_temp.insert_foreign_shop_movement('receipt_line_id','receipt','79000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000102',2)$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_receipt_line_id_fkey"','receipt source from another shop is rejected by its typed composite FK');
select throws_ok($$select pg_temp.insert_foreign_shop_movement('conversion_line_id','conversion_input','7b000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000103',-2)$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_conversion_line_id_fkey"','conversion input source from another shop is rejected by its typed composite FK');
select throws_ok($$select pg_temp.insert_foreign_shop_movement('conversion_line_id','conversion_output','7b000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000103',1)$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_conversion_line_id_fkey"','conversion output source from another shop is rejected by its typed composite FK');
select throws_ok($$select pg_temp.insert_foreign_shop_movement('write_off_line_id','write_off','7d000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000104',-1)$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_write_off_line_id_fkey"','write-off source from another shop is rejected by its typed composite FK');
select throws_ok($$select pg_temp.insert_foreign_shop_movement('opening_line_id','opening_balance','7f000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000105',3)$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_opening_line_id_fkey"','opening source from another shop is rejected by its typed composite FK');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('delete from public.inventory_movements where receipt_line_id=''79000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002')$$,'23514','receipt movement invariant failed','missing receipt movement reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('delete from public.inventory_movements where conversion_line_id=''7b000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23514','conversion movement invariant failed','missing conversion input reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('delete from public.inventory_movements where conversion_line_id=''7b000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23514','conversion movement invariant failed','missing conversion output reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('delete from public.inventory_movements where write_off_line_id=''7d000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004')$$,'23514','write-off movement invariant failed','missing write-off movement reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('delete from public.inventory_movements where opening_line_id=''7f000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005')$$,'23514','opening movement invariant failed','missing opening movement reaches deferred source assertion');

select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set quantity_delta=1 where receipt_line_id=''79000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002')$$,'23514','receipt movement invariant failed','wrong receipt quantity reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set quantity_delta=-1 where conversion_line_id=''7b000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23514','conversion movement invariant failed','wrong conversion input quantity reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set quantity_delta=2 where conversion_line_id=''7b000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23514','conversion movement invariant failed','wrong conversion output quantity reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set quantity_delta=-2 where write_off_line_id=''7d000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004')$$,'23514','write-off movement invariant failed','wrong write-off quantity reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set quantity_delta=2 where opening_line_id=''7f000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005')$$,'23514','opening movement invariant failed','wrong opening quantity reaches deferred source assertion');

select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set product_id=''75000000-0000-4000-8000-000000000002'' where receipt_line_id=''79000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002')$$,'23514','receipt movement invariant failed','wrong receipt product reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set product_id=''75000000-0000-4000-8000-000000000002'' where conversion_line_id=''7b000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23514','conversion movement invariant failed','wrong conversion input product reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set product_id=''75000000-0000-4000-8000-000000000001'' where conversion_line_id=''7b000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23514','conversion movement invariant failed','wrong conversion output product reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set product_id=''75000000-0000-4000-8000-000000000002'' where write_off_line_id=''7d000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004')$$,'23514','write-off movement invariant failed','wrong write-off product reaches deferred source assertion');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set product_id=''75000000-0000-4000-8000-000000000001'' where opening_line_id=''7f000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005')$$,'23514','opening movement invariant failed','wrong opening product reaches deferred source assertion');

select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set operation_id=''77000000-0000-4000-8000-000000000003'' where receipt_line_id=''79000000-0000-4000-8000-000000000002''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002')$$,'23514','receipt movement invariant failed','wrong receipt operation reaches deferred source assertion using another accepted operation');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set operation_id=''77000000-0000-4000-8000-000000000002'' where conversion_line_id=''7b000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003')$$,'23514','conversion movement invariant failed','wrong conversion operation reaches deferred source assertion using another accepted operation');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set operation_id=''77000000-0000-4000-8000-000000000003'' where write_off_line_id=''7d000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004')$$,'23514','write-off movement invariant failed','wrong write-off operation reaches deferred source assertion using another accepted operation');
select throws_ok($$select pg_temp.mutate_inventory_then_assert('update public.inventory_movements set operation_id=''77000000-0000-4000-8000-000000000004'' where opening_line_id=''7f000000-0000-4000-8000-000000000001''','72000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005')$$,'23514','opening movement invariant failed','wrong opening operation reaches deferred source assertion using another accepted operation');
alter table public.inventory_movements enable trigger inventory_movements_guard;

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',2,'receipt','79000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23505','duplicate key value violates unique constraint "inventory_movement_receipt_source_uidx"','second receipt movement is rejected by source unique index');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,conversion_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-2,'conversion_input','7b000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23505','duplicate key value violates unique constraint "inventory_movement_conversion_source_uidx"','second conversion input movement is rejected by source unique index');
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,conversion_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000002','each',1,'conversion_output','7b000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23505','duplicate key value violates unique constraint "inventory_movement_conversion_source_uidx"','second conversion output movement is rejected by source unique index');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,write_off_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-1,'write_off','7d000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23505','duplicate key value violates unique constraint "inventory_movement_write_off_source_uidx"','second write-off movement is rejected by source unique index');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,opening_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000003','each',3,'opening_balance','7f000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23505','duplicate key value violates unique constraint "inventory_movement_opening_source_uidx"','second opening movement is rejected by source unique index');

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-2,'receipt','79000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_sign"','receipt negative sign is rejected by the sign CHECK');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,conversion_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',2,'conversion_input','7b000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_sign"','conversion input positive sign is rejected by the sign CHECK');
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,conversion_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000002','each',-1,'conversion_output','7b000000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_sign"','conversion output negative sign is rejected by the sign CHECK');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,write_off_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',1,'write_off','7d000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000004','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_sign"','write-off positive sign is rejected by the sign CHECK');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,opening_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000003','each',-3,'opening_balance','7f000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000005','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_sign"','opening negative sign is rejected by the sign CHECK');

select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',2,'receipt','79000000-0000-4000-8000-000000000099','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_receipt_line_id_fkey"','orphan receipt movement is rejected by its typed source FK');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000003',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,conversion_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-1,'conversion_input','7b000000-0000-4000-8000-000000000099','77000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_conversion_line_id_fkey"','orphan conversion movement is rejected by its typed source FK');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000004',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,write_off_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-1,'write_off','7d000000-0000-4000-8000-000000000099','77000000-0000-4000-8000-000000000004','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_write_off_line_id_fkey"','orphan write-off movement is rejected by its typed source FK');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000005',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,opening_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000003','each',1,'opening_balance','7f000000-0000-4000-8000-000000000099','77000000-0000-4000-8000-000000000005','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23503','insert or update on table "inventory_movements" violates foreign key constraint "inventory_movements_shop_id_opening_line_id_fkey"','orphan opening movement is rejected by its typed source FK');
select set_config('avyl.operation_claim','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.operation_execute','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select set_config('avyl.inventory_write','72000000-0000-4000-8000-000000000001:77000000-0000-4000-8000-000000000002',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',2,'receipt','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_check"','zero source columns are rejected by source CHECK');
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,sale_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',2,'receipt','79000000-0000-4000-8000-000000000002','6a000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_one_source"','two source columns are rejected by source CHECK');
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-1,'sale','6a000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','movement operation type mismatch','sale movement is rejected under purchase.receive operation type by guard');
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,write_off_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-1,'write_off','7d000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','movement operation type mismatch','write-off movement is rejected under purchase.receive operation type by guard');
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id) values('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','each',-1,'receipt','6a000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "inventory_movements" violates check constraint "inventory_movements_check"','receipt type cannot be paired with sale source column');
select lives_ok($$set constraints inventory_source_operation_guard, inventory_source_movement_guard, opening_earliest_guard immediate$$,'valid inventory fixture events are settled before mutation probes');

-- Exercise the mutation guards against persisted authoritative facts, not only grants.
select throws_ok($$update public.purchases set purchase_date=purchase_date where shop_id='72000000-0000-4000-8000-000000000001' and id='78000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','purchase UPDATE reaches mutation guard');
select throws_ok($$delete from public.purchases where shop_id='72000000-0000-4000-8000-000000000001' and id='78000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','purchase DELETE reaches mutation guard');
select throws_ok($$update public.purchase_lines set quantity=quantity where shop_id='72000000-0000-4000-8000-000000000001' and id='79000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','purchase line UPDATE reaches mutation guard');
select throws_ok($$delete from public.purchase_lines where shop_id='72000000-0000-4000-8000-000000000001' and id='79000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','purchase line DELETE reaches mutation guard');
select throws_ok($$update public.purchase_line_costs set line_cost_cents=8000 where shop_id='72000000-0000-4000-8000-000000000001' and purchase_line_id='79000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','purchase cost UPDATE reaches mutation guard');
select throws_ok($$delete from public.purchase_line_costs where shop_id='72000000-0000-4000-8000-000000000001' and purchase_line_id='79000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','purchase cost DELETE reaches mutation guard');
select throws_ok($$update public.receipts set recorded_at=recorded_at where shop_id='72000000-0000-4000-8000-000000000001' and id='78000000-0000-4000-8000-000000000002'$$,'23514','inventory facts are immutable','receipt UPDATE reaches mutation guard');
select throws_ok($$delete from public.receipts where shop_id='72000000-0000-4000-8000-000000000001' and id='78000000-0000-4000-8000-000000000002'$$,'23514','inventory facts are immutable','receipt DELETE reaches mutation guard');
select throws_ok($$update public.receipt_lines set quantity=quantity where shop_id='72000000-0000-4000-8000-000000000001' and id='79000000-0000-4000-8000-000000000002'$$,'23514','inventory facts are immutable','receipt line UPDATE reaches mutation guard');
select throws_ok($$delete from public.receipt_lines where shop_id='72000000-0000-4000-8000-000000000001' and id='79000000-0000-4000-8000-000000000002'$$,'23514','inventory facts are immutable','receipt line DELETE reaches mutation guard');
select throws_ok($$update public.inventory_movements set quantity_delta=quantity_delta where receipt_line_id='79000000-0000-4000-8000-000000000002'$$,'23514','inventory movements are immutable','movement UPDATE reaches mutation guard');
select throws_ok($$delete from public.inventory_movements where receipt_line_id='79000000-0000-4000-8000-000000000002'$$,'23514','inventory movements are immutable','movement DELETE reaches mutation guard');
select throws_ok($$update public.inventory_conversions set recorded_at=recorded_at where shop_id='72000000-0000-4000-8000-000000000001' and id='7a000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','conversion UPDATE reaches mutation guard');
select throws_ok($$delete from public.inventory_conversions where shop_id='72000000-0000-4000-8000-000000000001' and id='7a000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','conversion DELETE reaches mutation guard');
select throws_ok($$update public.conversion_lines set quantity=quantity where shop_id='72000000-0000-4000-8000-000000000001' and id='7b000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','conversion line UPDATE reaches mutation guard');
select throws_ok($$delete from public.conversion_lines where shop_id='72000000-0000-4000-8000-000000000001' and id='7b000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','conversion line DELETE reaches mutation guard');
select throws_ok($$update public.stock_write_offs set recorded_at=recorded_at where shop_id='72000000-0000-4000-8000-000000000001' and id='7c000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','write-off UPDATE reaches mutation guard');
select throws_ok($$delete from public.stock_write_offs where shop_id='72000000-0000-4000-8000-000000000001' and id='7c000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','write-off DELETE reaches mutation guard');
select throws_ok($$update public.stock_write_off_lines set quantity=quantity where shop_id='72000000-0000-4000-8000-000000000001' and id='7d000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','write-off line UPDATE reaches mutation guard');
select throws_ok($$delete from public.stock_write_off_lines where shop_id='72000000-0000-4000-8000-000000000001' and id='7d000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','write-off line DELETE reaches mutation guard');
select throws_ok($$update public.inventory_openings set recorded_at=recorded_at where shop_id='72000000-0000-4000-8000-000000000001' and id='7e000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','opening UPDATE reaches mutation guard');
select throws_ok($$delete from public.inventory_openings where shop_id='72000000-0000-4000-8000-000000000001' and id='7e000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','opening DELETE reaches mutation guard');
select throws_ok($$update public.inventory_opening_lines set quantity=quantity where shop_id='72000000-0000-4000-8000-000000000001' and id='7f000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','opening line UPDATE reaches mutation guard');
select throws_ok($$delete from public.inventory_opening_lines where shop_id='72000000-0000-4000-8000-000000000001' and id='7f000000-0000-4000-8000-000000000001'$$,'23514','inventory facts are immutable','opening line DELETE reaches mutation guard');
select throws_ok($$truncate table public.purchases$$,'0A000',null,'purchase TRUNCATE is blocked by its source-line FK dependency');
select throws_ok($$truncate table public.purchase_lines$$,'0A000',null,'purchase-line TRUNCATE is blocked by cost/receipt FK dependencies');
select throws_ok($$truncate table public.purchase_line_costs$$,'23514','inventory facts are immutable','purchase-cost TRUNCATE reaches statement guard');
select throws_ok($$truncate table public.receipts$$,'0A000',null,'receipt TRUNCATE is blocked by its line FK dependency');
select throws_ok($$truncate table public.receipt_lines$$,'0A000',null,'receipt-line TRUNCATE is blocked by movement FK dependency');
select ok(exists(select 1 from pg_trigger where tgrelid='public.inventory_movements'::regclass
    and tgname='inventory_movements_no_truncate' and not tgisinternal and tgtype=34),
  'inventory movements retain their immutable TRUNCATE statement trigger');
create temporary table inventory_movement_truncate_guard_probe(id integer);
create trigger inventory_movement_truncate_guard_probe
  before truncate on inventory_movement_truncate_guard_probe
  for each statement execute function private.reject_inventory_truncate();
select throws_ok($$truncate table pg_temp.inventory_movement_truncate_guard_probe$$,
  '23514','inventory facts are immutable','the actual inventory immutability trigger function rejects TRUNCATE');
drop table inventory_movement_truncate_guard_probe;
select throws_ok($$truncate table public.inventory_conversions$$,'0A000',null,'conversion TRUNCATE is blocked by its line FK dependency');
select throws_ok($$truncate table public.conversion_lines$$,'0A000',null,'conversion-line TRUNCATE is blocked by movement FK dependency');
select throws_ok($$truncate table public.stock_write_offs$$,'0A000',null,'write-off TRUNCATE is blocked by its line FK dependency');
select throws_ok($$truncate table public.stock_write_off_lines$$,'0A000',null,'write-off-line TRUNCATE is blocked by movement FK dependency');
select throws_ok($$truncate table public.inventory_openings$$,'0A000',null,'opening TRUNCATE is blocked by its line FK dependency');
select throws_ok($$truncate table public.inventory_opening_lines$$,'0A000',null,'opening-line TRUNCATE is blocked by movement FK dependency');

set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::int from public.purchase_line_cost_view where shop_id='72000000-0000-4000-8000-000000000001' and purchase_line_id='79000000-0000-4000-8000-000000000001'),1,'owner sees exactly one cost-view row');
select is((select line_cost_cents from public.purchase_line_cost_view where shop_id='72000000-0000-4000-8000-000000000001' and purchase_line_id='79000000-0000-4000-8000-000000000001'),'8000','owner sees exact line cost');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::int from public.purchase_line_cost_view where shop_id='72000000-0000-4000-8000-000000000001' and purchase_line_id='79000000-0000-4000-8000-000000000001'),0,'worker receives no cost-view row');
select is((select count(*)::int from public.purchase_lines where shop_id='72000000-0000-4000-8000-000000000001' and id='79000000-0000-4000-8000-000000000001'),0,'Sprint 11.4 Worker raw purchase-line read is denied by RLS (narrow readers serve Worker stock and receiving)');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::int from public.purchase_line_cost_view where shop_id='72000000-0000-4000-8000-000000000001'),0,'different worker receives no cost rows');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000004',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000004","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::int from public.purchase_line_cost_view where shop_id='72000000-0000-4000-8000-000000000001'),0,'revoked worker receives no cost rows');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000005',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000005","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::int from public.purchase_line_cost_view where shop_id='72000000-0000-4000-8000-000000000001'),0,'foreign-shop owner receives no cost rows');
reset role;
set local role anon;
select throws_ok($$select count(*) from public.purchase_line_cost_view$$,'42501',null,'anon cannot query owner cost view');
reset role;

-- Delayed emergency submission is dated by its older bound session, not by receipt time.
insert into public.shops(id,name) values('72000000-0000-4000-8000-000000000003','Emergency business-date fixture');
insert into public.shop_memberships(id,shop_id,user_id,role,revoked_at) values('73000000-0000-4000-8000-000000000006','72000000-0000-4000-8000-000000000003','71000000-0000-4000-8000-000000000001','owner',null);
insert into public.devices(shop_id,id,first_seen_by) values('72000000-0000-4000-8000-000000000003','76000000-0000-4000-8000-000000000003','71000000-0000-4000-8000-000000000001');
select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
values('74000000-0000-4000-8000-000000000004','72000000-0000-4000-8000-000000000003','open',(((clock_timestamp() at time zone 'Africa/Johannesburg')::date-1)::timestamp+time '10:00') at time zone 'Africa/Johannesburg','71000000-0000-4000-8000-000000000001',(clock_timestamp() at time zone 'Africa/Johannesburg')::date-1);
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
values('74000000-0000-4000-8000-000000000004','72000000-0000-4000-8000-000000000003',1,null,'open','71000000-0000-4000-8000-000000000001','owner',clock_timestamp());
set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"71000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.activate_shop_session('74000000-0000-4000-8000-000000000004')$$,'older business-date session becomes active');
create function pg_temp.open_stock(target_shop uuid,target_session uuid,target_device uuid,target_actor uuid,target_operation uuid,target_opening uuid,target_line uuid,target_product uuid,target_quantity_thousandths text,target_sequence bigint)
returns jsonb language sql as $f$
select public.inventory_opening_balance(jsonb_build_object(
  'envelopeVersion',1,'operationId',target_operation,'operationType','inventory.opening_balance','payloadVersion',1,
  'shopId',target_shop,'actorId',target_actor,'deviceId',target_device,'localSequence',target_sequence,
  'shopSessionId',target_session,'clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('openingId',target_opening,'lines',jsonb_build_array(jsonb_build_object('lineId',target_line,'productId',target_product,'quantityThousandths',target_quantity_thousandths)))))
$f$;
select lives_ok($$select public.create_product('75000000-0000-4000-8000-000000000007','72000000-0000-4000-8000-000000000003','Delayed emergency item','physical','each','not_for_sale',null,null)$$,'delayed emergency fixture product created');
select lives_ok($$select pg_temp.open_stock('72000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000004','76000000-0000-4000-8000-000000000003','71000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000301','7e000000-0000-4000-8000-000000000301','7f000000-0000-4000-8000-000000000301','75000000-0000-4000-8000-000000000007','0',2)$$,'zero stock opening initializes the delayed emergency item (no movement)');
set constraints inventory_source_operation_guard, inventory_source_movement_guard, opening_earliest_guard deferred;
select is((public.purchase_record_emergency(jsonb_build_object(
 'envelopeVersion',1,'operationId','77000000-0000-4000-8000-000000000201','operationType','purchase.record_emergency','payloadVersion',2,
 'shopId','72000000-0000-4000-8000-000000000003','actorId','71000000-0000-4000-8000-000000000001','deviceId','76000000-0000-4000-8000-000000000003','localSequence',1,
 'shopSessionId','74000000-0000-4000-8000-000000000004','clientCreatedAt','2026-10-06T23:30:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='72000000-0000-4000-8000-000000000003' and m.user_id='71000000-0000-4000-8000-000000000001' and m.revoked_at is null),
 'payload',jsonb_build_object('purchaseId','78000000-0000-4000-8000-000000000201','receiptId','78000000-0000-4000-8000-000000000202','supplierName','Late Local Supply','reason','urgent_restock','paymentSource','non_till','paymentAmountCents','1000','lines',jsonb_build_array(jsonb_build_object('purchaseLineId','79000000-0000-4000-8000-000000000201','receiptLineId','79000000-0000-4000-8000-000000000202','productId','75000000-0000-4000-8000-000000000007','quantityThousandths','1000','lineCostCents',null)))
)))->>'code','emergency_purchase_recorded','late emergency submission (v2) is accepted');
select is((select purchase_date from public.purchases where shop_id='72000000-0000-4000-8000-000000000003' and id='78000000-0000-4000-8000-000000000201'),(select business_date from public.shop_sessions where id='74000000-0000-4000-8000-000000000004'),'emergency purchase uses bound session business date');
select ok((select (o.received_at at time zone 'Africa/Johannesburg')::date<>s.business_date from public.operations o join public.shop_sessions s on s.id=o.shop_session_id where o.shop_id='72000000-0000-4000-8000-000000000003' and o.operation_id='77000000-0000-4000-8000-000000000201'),'server receipt date differs from session date in delayed submission control');
reset role;

select * from finish();
rollback;
