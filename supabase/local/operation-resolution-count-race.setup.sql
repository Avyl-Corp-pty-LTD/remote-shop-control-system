\set ON_ERROR_STOP on
begin;
do $safety$
begin
  if current_database()<>'postgres' or current_setting('server_version_num')::integer / 10000<>17
     or (select count(*) from supabase_migrations.schema_migrations)<>111
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'resolution_count_race_requires_verified_disposable_rcss';
  end if;
end
$safety$;
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('13330000-0000-4000-8000-000000000005','authenticated','authenticated','resolution-count-owner@example.test','',now(),'{}','{}');
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('13330000-0000-4000-8000-000000000006','authenticated','authenticated','resolution-count-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('13331000-0000-4000-8000-000000000005','13.3 count race fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('13332000-0000-4000-8000-000000000005','13331000-0000-4000-8000-000000000005','13330000-0000-4000-8000-000000000005','owner'),
 ('13332000-0000-4000-8000-000000000006','13331000-0000-4000-8000-000000000005','13330000-0000-4000-8000-000000000006','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('13331000-0000-4000-8000-000000000005','13333000-0000-4000-8000-000000000005','13330000-0000-4000-8000-000000000005'),
 ('13331000-0000-4000-8000-000000000005','13333000-0000-4000-8000-000000000006','13330000-0000-4000-8000-000000000005'),
 ('13331000-0000-4000-8000-000000000005','13333000-0000-4000-8000-000000000007','13330000-0000-4000-8000-000000000006'),
 ('13331000-0000-4000-8000-000000000005','13333000-0000-4000-8000-000000000008','13330000-0000-4000-8000-000000000005');
select set_config('request.jwt.claim.sub','13330000-0000-4000-8000-000000000005',true);
select set_config('request.jwt.claims','{"sub":"13330000-0000-4000-8000-000000000005","role":"authenticated","aud":"authenticated"}',true);
create temporary table count_scope_fixture(result jsonb);
grant all on count_scope_fixture to authenticated;
set local role authenticated;
select public.register_device_actor('13331000-0000-4000-8000-000000000005','13333000-0000-4000-8000-000000000005');
select public.register_device_actor('13331000-0000-4000-8000-000000000005','13333000-0000-4000-8000-000000000006');
select public.register_device_actor('13331000-0000-4000-8000-000000000005','13333000-0000-4000-8000-000000000008');
select set_config('request.jwt.claim.sub','13330000-0000-4000-8000-000000000006',true);
select set_config('request.jwt.claims','{"sub":"13330000-0000-4000-8000-000000000006","role":"authenticated","aud":"authenticated"}',true);
select public.register_device_actor('13331000-0000-4000-8000-000000000005','13333000-0000-4000-8000-000000000007');
select set_config('request.jwt.claim.sub','13330000-0000-4000-8000-000000000005',true);
select set_config('request.jwt.claims','{"sub":"13330000-0000-4000-8000-000000000005","role":"authenticated","aud":"authenticated"}',true);
select public.create_product('13334000-0000-4000-8000-000000000005','13331000-0000-4000-8000-000000000005',
  'Count race physical item','physical','each','fixed','13335000-0000-4000-8000-000000000005',100);
select public.open_shop_session('13336000-0000-4000-8000-000000000005','13331000-0000-4000-8000-000000000005');
select public.activate_shop_session('13336000-0000-4000-8000-000000000005');
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select public.enable_closing_regime_activation('resolution-count-race-v1','13330000-0000-4000-8000-000000000005');
select public.activate_stock_count_regime('13331000-0000-4000-8000-000000000005','13330000-0000-4000-8000-000000000005');
reset role;
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select public.inventory_opening_balance(jsonb_build_object('envelopeVersion',1,'operationId','13337000-0000-4000-8000-000000000005',
  'operationType','inventory.opening_balance','payloadVersion',1,'shopId','13331000-0000-4000-8000-000000000005',
  'actorId','13330000-0000-4000-8000-000000000005','actorMembershipId','13332000-0000-4000-8000-000000000005',
  'deviceId','13333000-0000-4000-8000-000000000005','localSequence',1,'shopSessionId','13336000-0000-4000-8000-000000000005',
  'clientCreatedAt','2026-10-21T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',
  '{"openingId":"13338000-0000-4000-8000-000000000005","lines":[{"lineId":"13339000-0000-4000-8000-000000000005","productId":"13334000-0000-4000-8000-000000000005","quantityThousandths":"5000"}]}'::jsonb));
select public.create_sale(jsonb_build_object('envelopeVersion',1,'operationId','13337000-0000-4000-8000-000000000006',
  'operationType','sale.create','payloadVersion',2,'shopId','13331000-0000-4000-8000-000000000005',
  'actorId','13330000-0000-4000-8000-000000000005','actorMembershipId','13332000-0000-4000-8000-000000000005',
  'deviceId','13333000-0000-4000-8000-000000000005','localSequence',2,'shopSessionId','13336000-0000-4000-8000-000000000005',
  'clientCreatedAt','2026-10-21T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',
  '{"saleId":"13338000-0000-4000-8000-000000000006","payments":[{"paymentId":"13339000-0000-4000-8000-000000000006","method":"card","amountCents":"100","terminalApproved":true}],"lines":[{"lineId":"13339000-0000-4000-8000-000000000007","productId":"13334000-0000-4000-8000-000000000005","pricingMode":"fixed","quantityThousandths":"1000","priceId":"13335000-0000-4000-8000-000000000005","expectedLineTotalCents":"100"}]}'::jsonb));
select public.begin_shop_closing_v2('13336000-0000-4000-8000-000000000005',3);
select set_config('request.jwt.claim.sub','13330000-0000-4000-8000-000000000006',true);
select set_config('request.jwt.claims','{"sub":"13330000-0000-4000-8000-000000000006","role":"authenticated","aud":"authenticated"}',true);
insert into count_scope_fixture select public.list_count_scope('13331000-0000-4000-8000-000000000005','13336000-0000-4000-8000-000000000005');
select public.stock_count_submit(jsonb_build_object('envelopeVersion',1,'operationId','13337000-0000-4000-8000-000000000007',
  'operationType','stock.count_submit','payloadVersion',1,'shopId','13331000-0000-4000-8000-000000000005',
  'actorId','13330000-0000-4000-8000-000000000006','actorMembershipId','13332000-0000-4000-8000-000000000006',
  'deviceId','13333000-0000-4000-8000-000000000007','localSequence',1,'shopSessionId','13336000-0000-4000-8000-000000000005',
  'clientCreatedAt','2026-10-21T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',
  jsonb_build_object('countId','13338000-0000-4000-8000-000000000007',
    'closingAttemptSeq',((select result->'blindContext' from count_scope_fixture)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from count_scope_fixture),'localUnsyncedPhysicalCount',0,
    'lines',jsonb_build_array(jsonb_build_object('productId','13334000-0000-4000-8000-000000000005',
      'unitCode','each','entryMarker','entered','countedQuantityThousandths','5000')))));
select set_config('request.jwt.claim.sub','13330000-0000-4000-8000-000000000005',true);
select set_config('request.jwt.claims','{"sub":"13330000-0000-4000-8000-000000000005","role":"authenticated","aud":"authenticated"}',true);
select public.close_shop_session_with_exception('13336000-0000-4000-8000-000000000005',3,
  '1333d000-0000-4000-8000-000000000005','device_or_system_failure',null,array['cash_count_missing']);
select public.open_shop_session('13336000-0000-4000-8000-000000000006','13331000-0000-4000-8000-000000000005');
select public.activate_shop_session('13336000-0000-4000-8000-000000000006');
commit;
