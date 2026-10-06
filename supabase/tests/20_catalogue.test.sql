begin;
select no_plan();

select has_type('public','product_kind','product kind enum exists');
select has_type('public','pricing_mode','pricing mode enum exists');
select has_table('public','products','products table exists');
select has_table('public','units','units table exists');
select has_table('public','product_prices','product prices table exists');
select has_view('public','shop_catalogue_current','current catalogue view exists');
select has_view('public','shop_product_price_history','exact owner history projection exists');
select ok((select relrowsecurity from pg_class where oid='public.products'::regclass),'products RLS enabled');
select ok((select relrowsecurity from pg_class where oid='public.product_prices'::regclass),'prices RLS enabled');
select is((select string_agg(code||':'||max_decimals,',' order by code) from public.units),'bag:0,each:0,litre:3,pack:0,tray:0','exact unit reference set is seeded');
select ok(exists(select 1 from pg_index where indrelid='public.product_prices'::regclass and indisunique and indpred is not null),'one-current-price partial unique index exists');
select ok(exists(select 1 from pg_constraint where conrelid='public.products'::regclass and conname='products_id_shop_unique'),'stable product/shop key exists');
select ok(exists(select 1 from pg_constraint where conrelid='public.products'::regclass and conname='products_id_kind_unique'),'stable product/kind key exists');
select ok(exists(select 1 from pg_constraint where conrelid='public.product_prices'::regclass and conname='product_prices_id_product_shop_unique'),'stable price reference key exists');
select ok(not has_table_privilege('authenticated','public.products','insert') and not has_table_privilege('authenticated','public.products','update') and not has_table_privilege('authenticated','public.products','delete'),'authenticated product DML denied');
select ok(not has_table_privilege('authenticated','public.product_prices','insert') and not has_table_privilege('authenticated','public.product_prices','update') and not has_table_privilege('authenticated','public.product_prices','delete'),'authenticated price DML denied');
select ok(has_function_privilege('authenticated','public.create_product(uuid,uuid,text,public.product_kind,text,public.pricing_mode,uuid,bigint)','execute'),'authenticated can call create RPC');
select ok(not has_function_privilege('anon','public.create_product(uuid,uuid,text,public.product_kind,text,public.pricing_mode,uuid,bigint)','execute'),'anon cannot call create RPC');
select ok(not has_function_privilege('authenticated','private.require_catalogue_owner(uuid)','execute'),'private auth helper hidden');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='public.set_product_price(uuid,uuid,bigint)'::regprocedure),'price RPC pins empty search path');
select ok((select prosecdef from pg_proc where oid='public.create_product(uuid,uuid,text,public.product_kind,text,public.pricing_mode,uuid,bigint)'::regprocedure),'create RPC is definer');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.shop_catalogue_current'::regclass),'catalogue view uses invoker security');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.shop_product_price_history'::regclass),'price history view uses invoker security');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('11000000-0000-4000-8000-000000000001','authenticated','authenticated','cat-owner@example.test','',now(),'{}','{}'),
 ('11000000-0000-4000-8000-000000000002','authenticated','authenticated','cat-worker@example.test','',now(),'{}','{}'),
 ('11000000-0000-4000-8000-000000000003','authenticated','authenticated','cat-outsider@example.test','',now(),'{}','{}'),
 ('11000000-0000-4000-8000-000000000004','authenticated','authenticated','cat-revoked@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('22000000-0000-4000-8000-000000000001','Catalogue Shop'),('22000000-0000-4000-8000-000000000002','Other Catalogue Shop');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('22000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000001','owner'),
 ('22000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000002','worker'),
 ('22000000-0000-4000-8000-000000000002','11000000-0000-4000-8000-000000000001','owner'),
 ('22000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000004','owner');

set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"11000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.create_product('33000000-0000-4000-8000-000000000001','22000000-0000-4000-8000-000000000001','Paraffin','physical','litre','fixed','44000000-0000-4000-8000-000000000001',1450)$$,'Owner creates physical fixed paraffin litre product');
select lives_ok($$select public.create_product('33000000-0000-4000-8000-000000000002','22000000-0000-4000-8000-000000000001','Airtime','digital_service','each','fixed','44000000-0000-4000-8000-000000000002',1000)$$,'Owner creates fixed digital item');
select lives_ok($$select public.create_product('33000000-0000-4000-8000-000000000003','22000000-0000-4000-8000-000000000001','Electricity','digital_service','each','entered_at_sale',null,null)$$,'Owner creates entered-at-sale digital product without placeholder price');
select lives_ok($$select public.create_product('33000000-0000-4000-8000-000000000006','22000000-0000-4000-8000-000000000001','Large valid price','digital_service','each','fixed','44000000-0000-4000-8000-000000000006',10000001)$$,'no arbitrary ten-million-cent database price cap');
select is((select price_cents from public.shop_catalogue_current where product_id='33000000-0000-4000-8000-000000000006'),'10000001'::text,'database preserves cents above the rejected arbitrary cap');
select lives_ok($$select public.set_product_active('33000000-0000-4000-8000-000000000006',false)$$,'high-price fixture retired before Worker projection checks');
select is((select count(*)::int from public.product_prices where product_id='33000000-0000-4000-8000-000000000003'),0,'entered-at-sale product has no price rows');
select is((select created_by from public.products where id='33000000-0000-4000-8000-000000000001'),'11000000-0000-4000-8000-000000000001'::uuid,'created_by derives from auth.uid');
select is((select created_by from public.product_prices where id='44000000-0000-4000-8000-000000000001'),'11000000-0000-4000-8000-000000000001'::uuid,'price creator derives from auth.uid');
select is((select price_cents from public.shop_catalogue_current where product_id='33000000-0000-4000-8000-000000000001'),'1450'::text,'current view returns exact fixed price cents');
select is((select coalesce(price_id::text,'null')||':'||coalesce(price_cents::text,'null')||':'||coalesce(price_effective_from::text,'null') from public.shop_catalogue_current where product_id='33000000-0000-4000-8000-000000000003'),'null:null:null','entered-at-sale view price fields are null');
select lives_ok($$select public.rename_product('33000000-0000-4000-8000-000000000001','Paraffin 1')$$,'Owner can rename');
select throws_ok($$select public.rename_product('33000000-0000-4000-8000-000000000003','Airtime')$$,'P0001','product_name_conflict','rename duplicate uses stable business error');
select throws_ok($$select public.rename_product('33000000-0000-4000-8000-000000000001','   ')$$,'P0001','invalid_product_name','blank rename uses stable business error');
select is((select updated_by from public.products where id='33000000-0000-4000-8000-000000000001'),'11000000-0000-4000-8000-000000000001'::uuid,'updated_by derives from auth.uid');
select lives_ok($$select public.set_product_active('33000000-0000-4000-8000-000000000001',false)$$,'Owner deactivates product');
select lives_ok($$select public.set_product_active('33000000-0000-4000-8000-000000000001',true)$$,'Owner reactivates product');
select lives_ok($$select public.set_product_price('44000000-0000-4000-8000-000000000011','33000000-0000-4000-8000-000000000001',1600)$$,'Owner changes fixed price');
select is((select count(*)::int from public.product_prices where product_id='33000000-0000-4000-8000-000000000001' and superseded_at is null),1,'exactly one current price remains');
select is((select superseded_at from public.product_prices where id='44000000-0000-4000-8000-000000000001'),(select effective_from from public.product_prices where id='44000000-0000-4000-8000-000000000011'),'price history transition timestamps chain exactly');
select throws_ok($$select public.set_product_price('44000000-0000-4000-8000-000000000012','33000000-0000-4000-8000-000000000001',1600)$$,'P0001','price_unchanged','identical amount is rejected');
select lives_ok($$select public.set_product_price('44000000-0000-4000-8000-000000000011','33000000-0000-4000-8000-000000000001',1600)$$,'same price ID and arguments safely replay');
select throws_ok($$select public.set_product_price('44000000-0000-4000-8000-000000000011','33000000-0000-4000-8000-000000000001',1700)$$,'P0001','price_id_conflict','same ID changed amount conflicts');
select throws_ok($$select public.create_product('33000000-0000-4000-8000-000000000004','22000000-0000-4000-8000-000000000001',' paraffin 1 ','physical','litre','fixed','44000000-0000-4000-8000-000000000004',200)$$,'P0001','product_conflict','normalized duplicate name rejected with stable business error');
select throws_ok($$select public.create_product('33000000-0000-4000-8000-000000000004','22000000-0000-4000-8000-000000000001','Invalid unit','digital_service','litre','fixed','44000000-0000-4000-8000-000000000004',200)$$,'P0001','invalid_product_rules','digital product must use each');
select throws_ok($$select public.create_product('33000000-0000-4000-8000-000000000004','22000000-0000-4000-8000-000000000001','Variable physical','physical','each','entered_at_sale',null,null)$$,'P0001','invalid_product_rules','physical variable pricing creation rejected');
select throws_ok($$select public.create_product('33000000-0000-4000-8000-000000000004','22000000-0000-4000-8000-000000000001','No fixed amount','physical','each','fixed',null,null)$$,'P0001','invalid_pricing_arguments','fixed product requires initial id and amount');
select throws_ok($$select public.create_product('33000000-0000-4000-8000-000000000004','22000000-0000-4000-8000-000000000001','Zero price','digital_service','each','fixed','44000000-0000-4000-8000-000000000004',0)$$,'P0001','invalid_price','nonpositive price rejected');
select throws_ok($$select public.create_product('33000000-0000-4000-8000-000000000004','22000000-0000-4000-8000-000000000001','Negative price','digital_service','each','fixed','44000000-0000-4000-8000-000000000004',-1)$$,'P0001','invalid_price','negative price rejected');
select throws_ok($$insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by) values ('33000000-0000-4000-8000-000000000005','22000000-0000-4000-8000-000000000001','Raw','physical','each','fixed','11000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000001')$$,'42501',null,'direct authenticated insert denied');
reset role;

select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.products set unit_code='pack',updated_at=clock_timestamp()+interval '1 second',updated_by=auth.uid() where id='33000000-0000-4000-8000-000000000001';
end $test$ $$,'23514','product mutation is not an allowed trusted metadata change','unit_code immutability guard rejects a trusted metadata-shaped update');
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.products set kind='digital_service',updated_at=clock_timestamp()+interval '1 second',updated_by=auth.uid() where id='33000000-0000-4000-8000-000000000001';
end $test$ $$,'23514','product mutation is not an allowed trusted metadata change','kind immutability guard rejects a trusted metadata-shaped update');
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.products set pricing_mode='entered_at_sale',updated_at=clock_timestamp()+interval '1 second',updated_by=auth.uid() where id='33000000-0000-4000-8000-000000000001';
end $test$ $$,'23514','product mutation is not an allowed trusted metadata change','pricing_mode immutability guard rejects a trusted metadata-shaped update');
select throws_ok($$delete from public.products where id='33000000-0000-4000-8000-000000000001'$$,'23514',null,'product delete guard blocks deletion');
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
    values('33000000-0000-4000-8000-000000000007','22000000-0000-4000-8000-000000000001','Missing initial price','physical','each','fixed',auth.uid(),auth.uid());
  set constraints product_pricing_from_product immediate;
end $test$ $$,'23514','fixed products require exactly one current price','deferred invariant rejects fixed product without current price');
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
    values('33000000-0000-4000-8000-000000000008','22000000-0000-4000-8000-000000000001','Variable has price','digital_service','each','entered_at_sale',auth.uid(),auth.uid());
  insert into public.product_prices(id,product_id,shop_id,price_cents,created_by)
    values('44000000-0000-4000-8000-000000000008','33000000-0000-4000-8000-000000000008','22000000-0000-4000-8000-000000000001',100,auth.uid());
  set constraints product_pricing_from_price immediate;
end $test$ $$,'23514','entered-at-sale products cannot have price history','deferred invariant rejects price history for entered-at-sale product');
select throws_ok($$insert into public.units(code,name,max_decimals) values('invalid-unit','Invalid',4)$$,'23514',null,'unit decimal precision cannot exceed three');

set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"11000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::int from public.shop_catalogue_current),3,'Worker view exposes active own-shop products');
select is((select count(*)::int from public.product_prices where product_id='33000000-0000-4000-8000-000000000001'),1,'Worker cannot read superseded price history');
select throws_ok($$select public.set_product_price('44000000-0000-4000-8000-000000000012','33000000-0000-4000-8000-000000000001',1800)$$,'42501','not_authorized','Worker price write denied');
select throws_ok($$select public.rename_product('33000000-0000-4000-8000-000000000001','Worker edit')$$,'42501','not_authorized','Worker metadata write denied');
select throws_ok($$select public.set_product_active('33000000-0000-4000-8000-000000000001',false)$$,'42501','not_authorized','Worker activation write denied');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"11000000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::int from public.shop_catalogue_current),0,'outsider sees no catalogue through invoker view');
select throws_ok($$select public.rename_product('33000000-0000-4000-8000-000000000001','Outsider')$$,'P0002','product_not_found','outsider cannot distinguish foreign product in rename');
select throws_ok($$select public.rename_product('33000000-0000-4000-8000-000000000099','Outsider')$$,'P0002','product_not_found','unknown product rename has same anti-oracle result');
select throws_ok($$select public.set_product_active('33000000-0000-4000-8000-000000000001',false)$$,'P0002','product_not_found','outsider cannot distinguish foreign product in activation');
select throws_ok($$select public.set_product_active('33000000-0000-4000-8000-000000000099',false)$$,'P0002','product_not_found','unknown product activation has same anti-oracle result');
select throws_ok($$select public.set_product_price('44000000-0000-4000-8000-000000000099','33000000-0000-4000-8000-000000000001',1800)$$,'P0002','product_not_found','outsider cannot distinguish foreign product in price change');
select throws_ok($$select public.set_product_price('44000000-0000-4000-8000-000000000099','33000000-0000-4000-8000-000000000099',1800)$$,'P0002','product_not_found','unknown product price change has same anti-oracle result');
reset role;

set constraints all immediate;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
select throws_ok($$truncate public.product_prices,public.products$$,'0A000',null,'referenced product and price history cannot be truncated');
select throws_ok($$truncate public.product_prices$$,'0A000',null,'referenced price history cannot be truncated');
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.product_prices set price_cents=1601 where id='44000000-0000-4000-8000-000000000011';
end $test$ $$,'23514','price row identity and terms are immutable','trusted mutation cannot change current price_cents');
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.product_prices set effective_from=effective_from+interval '1 second' where id='44000000-0000-4000-8000-000000000011';
end $test$ $$,'23514','price row identity and terms are immutable','trusted mutation cannot change current effective_from');
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.product_prices set created_by='11000000-0000-4000-8000-000000000002' where id='44000000-0000-4000-8000-000000000011';
end $test$ $$,'23514','price row identity and terms are immutable','trusted mutation cannot change current created_by');
set constraints product_pricing_from_product,product_pricing_from_price deferred;
select lives_ok($$select public.set_product_price('44000000-0000-4000-8000-000000000012','33000000-0000-4000-8000-000000000001',1700)$$,'prepare a legitimately superseded row for timestamp transition test');
set constraints product_pricing_from_product,product_pricing_from_price immediate;
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.product_prices set superseded_at=superseded_at+interval '1 second' where id='44000000-0000-4000-8000-000000000011';
end $test$ $$,'23514','price supersession may occur only once','timestamp1 to timestamp2 supersession is rejected');
select throws_ok($$do $test$ begin
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.product_prices set superseded_at=null where id='44000000-0000-4000-8000-000000000001';
end $test$ $$,'23514','price supersession may occur only once','price cannot be unsuperseded');

update public.shop_memberships set revoked_at=now() where shop_id='22000000-0000-4000-8000-000000000001' and user_id='11000000-0000-4000-8000-000000000004';
set local role authenticated;
select set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000004',true);
select set_config('request.jwt.claims','{"sub":"11000000-0000-4000-8000-000000000004","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::int from public.shop_catalogue_current),0,'revoked Owner sees no catalogue');
select throws_ok($$select public.set_product_active('33000000-0000-4000-8000-000000000001',false)$$,'42501','not_authorized','revoked Owner cannot mutate');
reset role;

set local role anon;
select set_config('request.jwt.claim.sub','',true);
select throws_ok($$select count(*) from public.shop_catalogue_current$$,'42501',null,'anonymous cannot query catalogue view');
reset role;
select * from finish();
rollback;
