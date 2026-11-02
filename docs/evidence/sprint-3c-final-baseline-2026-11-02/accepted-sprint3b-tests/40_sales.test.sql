begin;
select no_plan();

select has_table('public','sales','sales header exists');
select has_table('public','sale_lines','sale lines exist');
select ok((select relrowsecurity from pg_class where oid='public.sales'::regclass),'sales RLS enabled');
select ok((select relrowsecurity from pg_class where oid='public.sale_lines'::regclass),'sale line RLS enabled');
select ok(has_table_privilege('service_role','public.sales','select'),'service role may inspect sales');
select ok(not has_table_privilege('service_role','public.sales','insert'),'service role cannot write sales directly');
select ok(not has_table_privilege('authenticated','public.sales','insert'),'authenticated cannot write sales directly');
select ok(not has_table_privilege('anon','public.sale_lines','select'),'anon cannot read sale lines');
select ok(has_function_privilege('authenticated','public.create_sale(jsonb)','execute'),'authenticated can call typed create_sale');
select ok(not has_function_privilege('anon','public.create_sale(jsonb)','execute'),'anon cannot call create_sale');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='execute_operation'),'no generic operation execute endpoint exists');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='create_sale_with_local_fault'),'production migrations contain no local sales fault RPC');
select ok(not exists(select 1 from pg_trigger where tgname like 'sales_local_%'),'production migrations contain no local sales fault triggers');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='public.create_sale(jsonb)'::regprocedure),'create_sale pins empty search path');
select ok((select prosecdef from pg_proc where oid='public.create_sale(jsonb)'::regprocedure),'create_sale is SECURITY DEFINER');
select ok(exists(select 1 from pg_trigger where tgname='operation_sale_guard_from_operation' and tgdeferrable and tginitdeferred),'accepted operation to sale invariant is deferred');
select ok(exists(select 1 from pg_trigger where tgname='operation_sale_guard_from_sale' and tgdeferrable and tginitdeferred),'sale to operation invariant is deferred');
select ok(exists(select 1 from pg_constraint where conrelid='public.sale_lines'::regclass and conname='sale_lines_product_snapshot_fkey'),'product snapshots have composite provenance FK');
select ok(exists(select 1 from pg_constraint where conrelid='public.sale_lines'::regclass and conname='sale_lines_sellable_only_check'),'database forbids forged not_for_sale sale lines');
select ok(exists(select 1 from pg_constraint where conrelid='public.sale_lines'::regclass and conname='sale_lines_price_provenance_fkey'),'fixed prices have composite provenance FK');
select ok(exists(select 1 from pg_constraint where conrelid='public.sales'::regclass and conname='sales_operation_fkey'),'sale references stable operation relationship');
select ok(exists(select 1 from pg_trigger where tgname='sales_guard'),'sales mutation guard exists');
select ok(exists(select 1 from pg_trigger where tgname='sale_lines_guard'),'line mutation guard exists');
select ok(exists(select 1 from pg_trigger where tgname='sales_no_truncate'),'sales truncate blocked');
select ok(exists(select 1 from pg_trigger where tgname='sale_lines_no_truncate'),'sale line truncate blocked');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='sale.create'),'1:3','sale.create retains v1/v2 and adds v3 payloads');

select throws_ok($$update public.operation_types set max_payload_version=1 where code='sale.create'$$,'23514',null,'registry rejects maximum decrease');
select throws_ok($$update public.operation_types set min_payload_version=2 where code='sale.create'$$,'23514',null,'registry rejects minimum change');
select throws_ok($$update public.operation_types set code='sale.correct' where code='sale.create'$$,'23514',null,'registry rejects code change');
select throws_ok($$delete from public.operation_types where code='sale.create'$$,'23514',null,'registry rejects deletion');

select is(floor((1000::numeric*2000+500)/1000)::bigint,2000::bigint,'rounding vector 1000 x 2000');
select is(floor((1500::numeric*2000+500)/1000)::bigint,3000::bigint,'rounding vector 1500 x 2000');
select is(floor((333::numeric*2500+500)/1000)::bigint,833::bigint,'rounding vector 333 x 2500');
select is(floor((334::numeric*2500+500)/1000)::bigint,835::bigint,'rounding vector 334 x 2500');
select is(floor((500::numeric*1+500)/1000)::bigint,1::bigint,'rounding vector 500 x 1');
select is(floor((1::numeric*499+500)/1000)::bigint,0::bigint,'1 x 499 detects forbidden zero-rounded amount');
select is(floor((1::numeric*1+500)/1000)::bigint,0::bigint,'1 x 1 detects forbidden zero-rounded amount');
select ok(floor((99999999999999::numeric*9223372036854775807+500)/1000)>9223372036854775807,'near overflow remains exact numeric until range check');
select is(2000::numeric+3000::numeric+833::numeric+835::numeric,6668::numeric,'line sum uses exact numeric arithmetic');

select is((select count(*)::integer from information_schema.views where table_schema='public' and table_name in ('sale_read_view','sale_line_read_view')),2,'security invoker sale read views exist');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.sale_read_view'::regclass),'sale view runs with caller privileges');
select ok((select pg_get_functiondef('public.sale_effective_line_rows()'::regprocedure) like '%quantity_thousandths%' and pg_get_functiondef('public.sale_effective_line_rows()'::regprocedure) like '%::text%'),'effective line reader exposes exact text transport');

-- Prove the accepted-sale forward invariant fails before commit when no header exists.
insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('61000000-0000-4000-8000-000000000001','authenticated','authenticated','sales-invariant-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('60000000-0000-4000-8000-000000000001','Sales invariant fixture');
insert into public.shop_memberships(shop_id,user_id,role) values
('60000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000001','owner');
insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('61000000-0000-4000-8000-000000000002','authenticated','authenticated','sales-invariant-worker@example.test','',now(),'{}','{}'),
('61000000-0000-4000-8000-000000000003','authenticated','authenticated','sales-invariant-other@example.test','',now(),'{}','{}'),
('61000000-0000-4000-8000-000000000004','authenticated','authenticated','sales-invariant-revoked@example.test','',now(),'{}','{}');
insert into public.shop_memberships(shop_id,user_id,role,revoked_at) values
('60000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000002','worker',null),
('60000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000003','worker',null),
('60000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000004','worker',now());
insert into public.shops(id,name) values('60000000-0000-4000-8000-000000000002','Foreign price fixture');
insert into public.shop_memberships(shop_id,user_id,role) values('60000000-0000-4000-8000-000000000002','61000000-0000-4000-8000-000000000001','owner');
set local role authenticated;
select set_config('request.jwt.claim.sub','61000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"61000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('62000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001')$$,'create same-shop active-session fixture');
select lives_ok($$select public.activate_shop_session('62000000-0000-4000-8000-000000000001')$$,'activate invariant-test session');
reset role;
insert into public.devices(shop_id,id,first_seen_by) values
('60000000-0000-4000-8000-000000000001','63000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000001');
select throws_ok($$do $inner$
begin
  perform set_config('avyl.operation_claim','60000000-0000-4000-8000-000000000001:64000000-0000-4000-8000-000000000001',true);
  perform set_config('avyl.operation_execute','60000000-0000-4000-8000-000000000001:64000000-0000-4000-8000-000000000001',true);
  insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
    actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
  values ('60000000-0000-4000-8000-000000000001','64000000-0000-4000-8000-000000000001','sale.create',1,1,sha256(convert_to('sales invariant','UTF8')),1,
    '61000000-0000-4000-8000-000000000001','owner','63000000-0000-4000-8000-000000000001',1,
    '62000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
  insert into public.operation_payloads(shop_id,operation_id,payload) values
    ('60000000-0000-4000-8000-000000000001','64000000-0000-4000-8000-000000000001','{"saleId":"65000000-0000-4000-8000-000000000001","lines":[]}'::jsonb);
  update public.operations set state='accepted',result_code='sale_recorded',
    result_metadata='{"entity_refs":[{"type":"sale","id":"65000000-0000-4000-8000-000000000001"}]}'::jsonb,
    processed_at=clock_timestamp()
  where shop_id='60000000-0000-4000-8000-000000000001' and operation_id='64000000-0000-4000-8000-000000000001';
  set constraints operation_sale_guard_from_operation immediate;
end $inner$ $$,'23514','accepted sale.create must own exactly one sale','accepted sale.create without a header fails forced deferred guard and rolls back fixture');

-- Build one genuine accepted sale through the production RPC for guard/FK/CHECK probes.
set local role authenticated;
-- Canonical stock opening through the production RPC (Sprint 11.4): physical sales require it.
create function pg_temp.open_stock(target_shop uuid,target_session uuid,target_device uuid,target_actor uuid,target_operation uuid,target_opening uuid,target_line uuid,target_product uuid,target_quantity_thousandths text,target_sequence bigint)
returns jsonb language sql as $f$
select public.inventory_opening_balance(jsonb_build_object(
  'envelopeVersion',1,'operationId',target_operation,'operationType','inventory.opening_balance','payloadVersion',1,
  'shopId',target_shop,'actorId',target_actor,'deviceId',target_device,'localSequence',target_sequence,
  'shopSessionId',target_session,'clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('openingId',target_opening,'lines',jsonb_build_array(jsonb_build_object('lineId',target_line,'productId',target_product,'quantityThousandths',target_quantity_thousandths)))))
$f$;
select lives_ok($$select public.create_product('66000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed','67000000-0000-4000-8000-000000000001',1200)$$,'trusted fixture creates a fixed litre product and price');
select lives_ok($$select public.create_product('66000000-0000-4000-8000-000000000002','60000000-0000-4000-8000-000000000001','Alternate sale product','physical','litre','fixed','67000000-0000-4000-8000-000000000002',1300)$$,'alternate product enables price/product FK discrimination');
select lives_ok($$select pg_temp.open_stock('60000000-0000-4000-8000-000000000001','62000000-0000-4000-8000-000000000001','63000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000001','6c000000-0000-4000-8000-000000000001','6d000000-0000-4000-8000-000000000001','6e000000-0000-4000-8000-000000000001','66000000-0000-4000-8000-000000000001','5000',10)$$,'owner opens fixed litre stock before physical sales');
select lives_ok($$select pg_temp.open_stock('60000000-0000-4000-8000-000000000001','62000000-0000-4000-8000-000000000001','63000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000001','6c000000-0000-4000-8000-000000000002','6d000000-0000-4000-8000-000000000002','6e000000-0000-4000-8000-000000000002','66000000-0000-4000-8000-000000000002','5000',11)$$,'owner opens alternate litre stock before physical sales');
select lives_ok($$select public.create_product('66000000-0000-4000-8000-000000000003','60000000-0000-4000-8000-000000000002','Foreign sale product','physical','litre','fixed','67000000-0000-4000-8000-000000000003',1400)$$,'foreign product enables cross-shop price FK discrimination');
select lives_ok($$select public.create_product('66000000-0000-4000-8000-000000000004','60000000-0000-4000-8000-000000000001','Entered sale service','digital_service','each','entered_at_sale',null,null)$$,'entered product enables direct quantity coupling check');
select lives_ok($$select public.create_product('66000000-0000-4000-8000-000000000005','60000000-0000-4000-8000-000000000001','Inventory-only forged sale','physical','each','not_for_sale',null,null)$$,'inventory-only product exists for forged sale-line backstop test');
select lives_ok($$select public.create_sale(jsonb_build_object(
  'envelopeVersion',1,'operationId','68000000-0000-4000-8000-000000000001','operationType','sale.create','payloadVersion',2,
  'shopId','60000000-0000-4000-8000-000000000001','actorId','61000000-0000-4000-8000-000000000001',
  'deviceId','63000000-0000-4000-8000-000000000001','localSequence',2,
  'shopSessionId','62000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00',
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('saleId','69000000-0000-4000-8000-000000000001','payments',jsonb_build_array(jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000001','method','cash','amountCents','1200')),'lines',jsonb_build_array(
    jsonb_build_object('lineId','6a000000-0000-4000-8000-000000000001','productId','66000000-0000-4000-8000-000000000001',
      'pricingMode','fixed','quantityThousandths','1000','priceId','67000000-0000-4000-8000-000000000001','expectedLineTotalCents','1200')))))$$,'production RPC creates accepted sale and valid exact amount control');
reset role;
select throws_ok($$do $v2credit$
begin
  perform set_config('avyl.operation_claim','60000000-0000-4000-8000-000000000001:68000000-0000-4000-8000-000000000001',true);
  perform set_config('avyl.operation_execute','60000000-0000-4000-8000-000000000001:68000000-0000-4000-8000-000000000001',true);
  insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id)
  values('6b000000-0000-4000-8000-000000000002','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001','credit',1,null,
    '68000000-0000-4000-8000-000000000001','62000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000001');
  set constraints cash_operation_guard_from_payment immediate;
end $v2credit$ $$,'23514','v2 sale cannot have credit payment','trusted v2 sale write cannot attach a credit tender');
insert into public.devices(shop_id,id,first_seen_by) values
('60000000-0000-4000-8000-000000000001','63000000-0000-4000-8000-000000000002','61000000-0000-4000-8000-000000000002');
set local role authenticated;
select set_config('request.jwt.claim.sub','61000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"61000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.create_sale(jsonb_build_object(
  'envelopeVersion',1,'operationId','68000000-0000-4000-8000-000000000020','operationType','sale.create','payloadVersion',2,
  'shopId','60000000-0000-4000-8000-000000000001','actorId','61000000-0000-4000-8000-000000000002',
  'deviceId','63000000-0000-4000-8000-000000000002','localSequence',1,
  'shopSessionId','62000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:01:00+02:00',
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('saleId','69000000-0000-4000-8000-000000000020','payments',jsonb_build_array(jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000020','method','cash','amountCents','1200')),'lines',jsonb_build_array(
    jsonb_build_object('lineId','6a000000-0000-4000-8000-000000000020','productId','66000000-0000-4000-8000-000000000001',
      'pricingMode','fixed','quantityThousandths','1000','priceId','67000000-0000-4000-8000-000000000001','expectedLineTotalCents','1200')))))$$,'Worker creates a sale for database RLS visibility tests');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','61000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"61000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::integer from public.sales where shop_id='60000000-0000-4000-8000-000000000001' and id='69000000-0000-4000-8000-000000000020'),1,'Worker reads own sale');
select is((select count(*)::integer from public.sale_lines where shop_id='60000000-0000-4000-8000-000000000001' and sale_id='69000000-0000-4000-8000-000000000020'),1,'Worker reads own sale line');
select set_config('request.jwt.claim.sub','61000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"61000000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::integer from public.sales where shop_id='60000000-0000-4000-8000-000000000001' and id='69000000-0000-4000-8000-000000000020'),0,'different Worker cannot read sale');
select is((select count(*)::integer from public.sale_lines where shop_id='60000000-0000-4000-8000-000000000001' and sale_id='69000000-0000-4000-8000-000000000020'),0,'different Worker cannot read sale line');
select set_config('request.jwt.claim.sub','61000000-0000-4000-8000-000000000004',true);
select set_config('request.jwt.claims','{"sub":"61000000-0000-4000-8000-000000000004","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::integer from public.sales where shop_id='60000000-0000-4000-8000-000000000001' and id='69000000-0000-4000-8000-000000000020'),0,'revoked member cannot read sale');
select is((select count(*)::integer from public.sale_lines where shop_id='60000000-0000-4000-8000-000000000001' and sale_id='69000000-0000-4000-8000-000000000020'),0,'revoked member cannot read sale line');
select set_config('request.jwt.claim.sub','61000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"61000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::integer from public.sales where shop_id='60000000-0000-4000-8000-000000000001' and id='69000000-0000-4000-8000-000000000020'),1,'Owner reads Worker sale');
select is((select count(*)::integer from public.sale_lines where shop_id='60000000-0000-4000-8000-000000000001' and sale_id='69000000-0000-4000-8000-000000000020'),1,'Owner reads Worker sale line');
reset role;
select set_config('avyl.operation_claim','60000000-0000-4000-8000-000000000001:68000000-0000-4000-8000-000000000001',true);
select set_config('avyl.operation_execute','60000000-0000-4000-8000-000000000001:68000000-0000-4000-8000-000000000001',true);
select set_config('avyl.sale_write','60000000-0000-4000-8000-000000000001:68000000-0000-4000-8000-000000000001',true);
select lives_ok($$set constraints all immediate$$,'valid sale clears all deferred trigger events before truncate probes');
set constraints all deferred;
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-000000000010','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000005','Inventory-only forged sale','physical','each','not_for_sale',1,100,100,null)$$,'23514',null,'direct forged sale line for inventory-only product is rejected by database CHECK');
select throws_ok($$update public.sales set total_cents=1201 where shop_id='60000000-0000-4000-8000-000000000001' and id='69000000-0000-4000-8000-000000000001'$$,'23514','sales are immutable','sales UPDATE reaches and is rejected by mutation guard');
select throws_ok($$delete from public.sales where shop_id='60000000-0000-4000-8000-000000000001' and id='69000000-0000-4000-8000-000000000001'$$,'23514','sales are immutable','sales DELETE reaches and is rejected by mutation guard');
select throws_ok($$insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents)
 values('69000000-0000-4000-8000-000000000099','60000000-0000-4000-8000-000000000001','68000000-0000-4000-8000-000000000001','62000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000001',1200)$$,'23505','duplicate key value violates unique constraint "sales_shop_operation_unique"','one operation cannot own two sales');
select throws_ok($$update public.sale_lines set product_name='forged' where shop_id='60000000-0000-4000-8000-000000000001' and id='6a000000-0000-4000-8000-000000000001'$$,'23514','sale lines are immutable','sale line UPDATE reaches and is rejected by mutation guard');
select throws_ok($$delete from public.sale_lines where shop_id='60000000-0000-4000-8000-000000000001' and id='6a000000-0000-4000-8000-000000000001'$$,'23514','sale lines are immutable','sale line DELETE reaches and is rejected by mutation guard');
select throws_ok($$truncate table public.sale_lines$$,'0A000',null,'sale line TRUNCATE is blocked by the inventory source FK before its trigger');
select throws_ok($$truncate table public.sales$$,'0A000',null,'sales TRUNCATE is blocked by PostgreSQL FK dependency before its trigger');
select throws_ok($$truncate table public.sale_lines, public.sales$$,'0A000',null,'combined sale TRUNCATE is blocked by source FK dependencies');

select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-000000000002','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','digital_service','litre','fixed',1,1200,1200,'67000000-0000-4000-8000-000000000001')$$,'23503','insert or update on table "sale_lines" violates foreign key constraint "sale_lines_product_snapshot_fkey"','snapshot kind mismatch is rejected by product snapshot FK');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-000000000003','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','each','fixed',1,1200,1200,'67000000-0000-4000-8000-000000000001')$$,'23503','insert or update on table "sale_lines" violates foreign key constraint "sale_lines_product_snapshot_fkey"','snapshot unit mismatch is rejected by product snapshot FK');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-000000000004','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','entered_at_sale',1,1200,1200,null)$$,'23503','insert or update on table "sale_lines" violates foreign key constraint "sale_lines_product_snapshot_fkey"','snapshot pricing mode mismatch is rejected by product snapshot FK');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-000000000005','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed',0.333,2500,832,'67000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "sale_lines" violates check constraint "sale_lines_exact_amount_check"','wrong stored line total is rejected by exact amount CHECK');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-000000000006','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed',0.333,2500,833,'67000000-0000-4000-8000-000000000001')$$,'23503',null,'valid 333 x 2500 amount passes exact CHECK before provenance FK fails');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-000000000007','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed',0.001,1,1,'67000000-0000-4000-8000-000000000001')$$,'23514',null,'zero rounded positive line cannot satisfy positive exact amount CHECK');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-000000000008','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000004','Entered sale service','digital_service','each','entered_at_sale',1,1200,1200,'67000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "sale_lines" violates check constraint "sale_lines_pricing_reference_check"','entered-at-sale pricing reference mismatch reaches its CHECK');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-000000000009','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed',1,1200,1200,null)$$,'23514',null,'fixed line requires a price reference');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-00000000000e','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',101,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed',1,1200,1200,'67000000-0000-4000-8000-000000000001')$$,'23514','new row for relation "sale_lines" violates check constraint "sale_lines_line_number_check"','line 101 is outside the 1 to 100 persisted range');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-00000000000a','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed',1,1199,1199,'67000000-0000-4000-8000-000000000001')$$,'23503','insert or update on table "sale_lines" violates foreign key constraint "sale_lines_price_provenance_fkey"','price provenance rejects correct ID with forged unit amount');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-00000000000b','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000002','Alternate sale product','physical','litre','fixed',1,1200,1200,'67000000-0000-4000-8000-000000000001')$$,'23503',null,'price provenance rejects correct price ID paired with wrong product');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-00000000000c','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed',1,1400,1400,'67000000-0000-4000-8000-000000000003')$$,'23503',null,'price provenance rejects foreign-shop price reference without leaking it');
select throws_ok($$insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values('6a000000-0000-4000-8000-00000000000d','60000000-0000-4000-8000-000000000001','69000000-0000-4000-8000-000000000001',2,'66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed',1,1200,1200,'67000000-0000-4000-8000-000000000099')$$,'23503',null,'price provenance rejects nonexistent price ID');



create function pg_temp.make_sale_invariant_fixture(target_operation uuid,target_sale uuid,target_total bigint,target_line_numbers integer[],target_state text default 'accepted',target_type text default 'sale.create')
returns void language plpgsql set search_path = ''
as $function$
declare item record; line_index integer := 0;
begin
  perform set_config('avyl.operation_claim','60000000-0000-4000-8000-000000000001:'||target_operation::text,true);
  perform set_config('avyl.operation_execute','60000000-0000-4000-8000-000000000001:'||target_operation::text,true);
  perform set_config('avyl.sale_write','60000000-0000-4000-8000-000000000001:'||target_operation::text,true);
  insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
    actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
  values('60000000-0000-4000-8000-000000000001',target_operation,target_type,1,1,sha256(convert_to(target_operation::text,'UTF8')),1,
    '61000000-0000-4000-8000-000000000001','owner','63000000-0000-4000-8000-000000000001',100+(select count(*) from public.operations),
    '62000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
  insert into public.operation_payloads(shop_id,operation_id,payload) values
    ('60000000-0000-4000-8000-000000000001',target_operation,jsonb_build_object('saleId',target_sale,'lines','[]'::jsonb));
  update public.operations set state=target_state,result_code=case when target_state='accepted' then 'sale_recorded' else target_state end,result_metadata='{}'::jsonb,processed_at=clock_timestamp()
    where shop_id='60000000-0000-4000-8000-000000000001' and operation_id=target_operation;
  insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents)
    values(target_sale,'60000000-0000-4000-8000-000000000001',target_operation,'62000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000001',target_total);
  for item in select unnest(target_line_numbers) as line_number loop
    line_index := line_index+1;
    insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
      values(gen_random_uuid(),'60000000-0000-4000-8000-000000000001',target_sale,item.line_number,
        '66000000-0000-4000-8000-000000000001','Sale guard fixture','physical','litre','fixed',1,1200,1200,'67000000-0000-4000-8000-000000000001');
  end loop;
  set constraints public.sales_total_guard, public.sale_lines_total_guard immediate;
end;
$function$;

create function pg_temp.make_operation_only(target_operation uuid,target_type text default 'sale.create')
returns void language plpgsql set search_path = ''
as $function$
begin
  perform set_config('avyl.operation_claim','60000000-0000-4000-8000-000000000001:'||target_operation::text,true);
  perform set_config('avyl.operation_execute','60000000-0000-4000-8000-000000000001:'||target_operation::text,true);
  insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
    actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
  values('60000000-0000-4000-8000-000000000001',target_operation,target_type,1,1,sha256(convert_to(target_operation::text,'UTF8')),1,
    '61000000-0000-4000-8000-000000000001','owner','63000000-0000-4000-8000-000000000001',1000+(select count(*) from public.operations),
    '62000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
  insert into public.operation_payloads(shop_id,operation_id,payload) values
    ('60000000-0000-4000-8000-000000000001',target_operation,'{"saleId":"69000000-0000-4000-8000-000000000098","lines":[]}'::jsonb);
  update public.operations set state='accepted',result_code='sale_recorded',result_metadata='{}'::jsonb,processed_at=clock_timestamp()
    where shop_id='60000000-0000-4000-8000-000000000001' and operation_id=target_operation;
end;
$function$;

select throws_ok($$do $x$ begin
  perform pg_temp.make_operation_only('68000000-0000-4000-8000-000000000040');
  perform set_config('avyl.sale_write','60000000-0000-4000-8000-000000000001:68000000-0000-4000-8000-000000000040',true);
  insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents) values
    ('69000000-0000-4000-8000-000000000040','60000000-0000-4000-8000-000000000001','68000000-0000-4000-8000-000000000040','62000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000002',1);
end $x$ $$,'23503','insert or update on table "sales" violates foreign key constraint "sales_operation_fkey"','actor mismatch is rejected by stable operation FK');
select throws_ok($$do $x$ begin
  perform pg_temp.make_operation_only('68000000-0000-4000-8000-000000000041');
  perform set_config('avyl.sale_write','60000000-0000-4000-8000-000000000001:68000000-0000-4000-8000-000000000041',true);
  insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents) values
    ('69000000-0000-4000-8000-000000000041','60000000-0000-4000-8000-000000000001','68000000-0000-4000-8000-000000000041','62000000-0000-4000-8000-000000000099','61000000-0000-4000-8000-000000000001',1);
end $x$ $$,'23503','insert or update on table "sales" violates foreign key constraint "sales_operation_fkey"','session mismatch is rejected by stable operation FK');
select throws_ok($$do $x$ begin
  perform pg_temp.make_operation_only('68000000-0000-4000-8000-000000000042');
  perform set_config('avyl.operation_claim','60000000-0000-4000-8000-000000000002:68000000-0000-4000-8000-000000000042',true);
  perform set_config('avyl.operation_execute','60000000-0000-4000-8000-000000000002:68000000-0000-4000-8000-000000000042',true);
  perform set_config('avyl.sale_write','60000000-0000-4000-8000-000000000002:68000000-0000-4000-8000-000000000042',true);
  insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents) values
    ('69000000-0000-4000-8000-000000000042','60000000-0000-4000-8000-000000000002','68000000-0000-4000-8000-000000000042','62000000-0000-4000-8000-000000000001','61000000-0000-4000-8000-000000000001',1);
end $x$ $$,'23503','insert or update on table "sales" violates foreign key constraint "sales_operation_fkey"','shop mismatch is rejected by stable operation FK');

select throws_ok($$do $x$ begin
  perform pg_temp.make_sale_invariant_fixture('68000000-0000-4000-8000-000000000030','69000000-0000-4000-8000-000000000030',1200,array[1],'rejected','sale.create');
  set constraints public.operation_sale_guard_from_sale immediate;
end $x$ $$,'23514','sale requires matching accepted sale.create operation','sale linked to rejected operation is rejected by deferred operation-sale invariant');
select throws_ok($$do $x$ begin
  perform pg_temp.make_sale_invariant_fixture('68000000-0000-4000-8000-000000000031','69000000-0000-4000-8000-000000000031',1200,array[1],'needs_attention','sale.create');
  set constraints public.operation_sale_guard_from_sale immediate;
end $x$ $$,'23514','sale requires matching accepted sale.create operation','sale linked to needs_attention operation is rejected by deferred invariant');
select throws_ok($$do $x$ begin
  perform pg_temp.make_sale_invariant_fixture('68000000-0000-4000-8000-000000000032','69000000-0000-4000-8000-000000000032',1200,array[1],'awaiting_dependencies','sale.create');
  set constraints public.operation_sale_guard_from_sale immediate;
end $x$ $$,'23514','sale requires matching accepted sale.create operation','sale linked to awaiting operation is rejected by deferred invariant');
insert into public.operation_types(code,min_payload_version,max_payload_version) values('system.probe',1,1) on conflict (code) do nothing;
select throws_ok($$do $x$ begin
  perform pg_temp.make_sale_invariant_fixture('68000000-0000-4000-8000-000000000033','69000000-0000-4000-8000-000000000033',1200,array[1],'accepted','system.probe');
  set constraints public.operation_sale_guard_from_sale immediate;
end $x$ $$,'23514','sale requires matching accepted sale.create operation','sale linked to wrong operation type is rejected by the deferred source invariant');
select throws_ok($$select pg_temp.make_sale_invariant_fixture('68000000-0000-4000-8000-000000000010','69000000-0000-4000-8000-000000000010',1199,array[1])$$,'23514','sale total does not equal line total sum','deferred total guard rejects wrong header total');
select throws_ok($$select pg_temp.make_sale_invariant_fixture('68000000-0000-4000-8000-000000000011','69000000-0000-4000-8000-000000000011',1200,array[]::integer[])$$,'23514','sale requires 1 to 100 contiguous lines','deferred line guard rejects zero lines');
select throws_ok($$select pg_temp.make_sale_invariant_fixture('68000000-0000-4000-8000-000000000012','69000000-0000-4000-8000-000000000012',1200,array[2])$$,'23514','sale requires 1 to 100 contiguous lines','deferred line guard rejects numbering starting at two');
select throws_ok($$select pg_temp.make_sale_invariant_fixture('68000000-0000-4000-8000-000000000013','69000000-0000-4000-8000-000000000013',2400,array[1,3])$$,'23514','sale requires 1 to 100 contiguous lines','deferred line guard rejects a line-number gap');
select lives_ok($$select pg_temp.make_sale_invariant_fixture('68000000-0000-4000-8000-000000000014','69000000-0000-4000-8000-000000000014',2400,array[1,2])$$,'deferred guard accepts contiguous 1..n lines with exact total');

-- Corrections now enter only through the registered canonical command.
select ok(exists(select 1 from public.operation_types where code='sale.correct')
  and not exists(select 1 from public.operation_types where code='sale.amendment.test'),
  'sale.correct is the only correction command; legacy test operation is absent');
select ok(not has_table_privilege('service_role','public.sale_amendments','insert')
  and not has_table_privilege('authenticated','public.sale_amendments','insert'),
  'sale corrections cannot be constructed by direct amendment-row writes');

select * from finish();
rollback;
