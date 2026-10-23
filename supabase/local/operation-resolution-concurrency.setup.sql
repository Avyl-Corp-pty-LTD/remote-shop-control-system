\set ON_ERROR_STOP on
begin;

do $safety$
begin
  if current_database()<>'postgres'
     or current_setting('server_version_num')::integer / 10000 <> 17
     or (select count(*) from supabase_migrations.schema_migrations) <> 111
     or to_regprocedure('public.resolution_verify(jsonb)') is null
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'resolution_concurrency_requires_verified_rcss_local_database';
  end if;
end
$safety$;

create or replace function public.sprint_13_3_test_barrier()
returns trigger language plpgsql security invoker set search_path=''
as $function$
begin
  if current_setting('avyl.test_resolution_barrier',true)='B1' then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'rcss-test-barrier:'||current_setting('avyl.test_resolution_barrier_key',true),0));
  end if;
  return new;
end
$function$;
revoke all on function public.sprint_13_3_test_barrier() from public,anon,authenticated,service_role;
drop trigger if exists zz_sprint_13_3_test_barrier on rcss_resolution.resolution_records;
create trigger zz_sprint_13_3_test_barrier before insert on rcss_resolution.resolution_records
for each row execute function public.sprint_13_3_test_barrier();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('13330000-0000-4000-8000-000000000001','authenticated','authenticated','resolution-race-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('13331000-0000-4000-8000-000000000001','13.3 deterministic concurrency fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('13332000-0000-4000-8000-000000000001','13331000-0000-4000-8000-000000000001','13330000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by) values
 ('13331000-0000-4000-8000-000000000001','13333000-0000-4000-8000-000000000001','13330000-0000-4000-8000-000000000001'),
 ('13331000-0000-4000-8000-000000000001','13333000-0000-4000-8000-000000000002','13330000-0000-4000-8000-000000000001');
select set_config('request.jwt.claim.sub','13330000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"13330000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select public.create_product('13334000-0000-4000-8000-000000000001','13331000-0000-4000-8000-000000000001',
  'Concurrency physical item','physical','each','fixed','13335000-0000-4000-8000-000000000001',100);
select public.open_shop_session('13336000-0000-4000-8000-000000000001','13331000-0000-4000-8000-000000000001');
select public.create_sale(jsonb_build_object('envelopeVersion',1,'operationId','13337000-0000-4000-8000-000000000001',
  'operationType','sale.create','payloadVersion',1,'shopId','13331000-0000-4000-8000-000000000001',
  'actorId','13330000-0000-4000-8000-000000000001','actorMembershipId','13332000-0000-4000-8000-000000000001',
  'deviceId','13333000-0000-4000-8000-000000000001','localSequence',1,
  'shopSessionId','13336000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-21T10:00:00+02:00',
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',
  '{"saleId":"13338000-0000-4000-8000-000000000001","lines":[{"lineId":"13339000-0000-4000-8000-000000000001","productId":"13334000-0000-4000-8000-000000000001","pricingMode":"fixed","quantityThousandths":"1000","priceId":"13335000-0000-4000-8000-000000000001","expectedLineTotalCents":"100"}]}'::jsonb));
select public.activate_shop_session('13336000-0000-4000-8000-000000000001');
select public.inventory_opening_balance(jsonb_build_object('envelopeVersion',1,'operationId','13337000-0000-4000-8000-000000000003',
  'operationType','inventory.opening_balance','payloadVersion',1,'shopId','13331000-0000-4000-8000-000000000001',
  'actorId','13330000-0000-4000-8000-000000000001','actorMembershipId','13332000-0000-4000-8000-000000000001',
  'deviceId','13333000-0000-4000-8000-000000000001','localSequence',2,
  'shopSessionId','13336000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-21T10:00:00+02:00',
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',
  '{"openingId":"13338000-0000-4000-8000-000000000003","lines":[{"lineId":"13339000-0000-4000-8000-000000000003","productId":"13334000-0000-4000-8000-000000000001","quantityThousandths":"5000"}]}'::jsonb));
select public.create_sale(jsonb_build_object('envelopeVersion',1,'operationId','13337000-0000-4000-8000-000000000002',
  'operationType','sale.create','payloadVersion',2,'shopId','13331000-0000-4000-8000-000000000001',
  'actorId','13330000-0000-4000-8000-000000000001','actorMembershipId','13332000-0000-4000-8000-000000000001',
  'deviceId','13333000-0000-4000-8000-000000000001','localSequence',3,
  'shopSessionId','13336000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-21T10:00:00+02:00',
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',
  '{"saleId":"13338000-0000-4000-8000-000000000002","payments":[{"paymentId":"13339000-0000-4000-8000-000000000002","method":"card","amountCents":"100","terminalApproved":true}],"lines":[{"lineId":"13339000-0000-4000-8000-000000000004","productId":"13334000-0000-4000-8000-000000000001","pricingMode":"fixed","quantityThousandths":"1000","priceId":"13335000-0000-4000-8000-000000000001","expectedLineTotalCents":"100"}]}'::jsonb));
select public.sale_refund_authorize(jsonb_build_object('envelopeVersion',1,'operationId','13337000-0000-4000-8000-000000000004',
  'operationType','sale.refund.authorize','payloadVersion',1,'shopId','13331000-0000-4000-8000-000000000001',
  'actorId','13330000-0000-4000-8000-000000000001','actorMembershipId','13332000-0000-4000-8000-000000000001',
  'deviceId','13333000-0000-4000-8000-000000000001','localSequence',4,
  'shopSessionId','13336000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-21T10:00:00+02:00',
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',
  '{"saleId":"13338000-0000-4000-8000-000000000002","expectedRevision":0,"lines":[{"sourceType":"sale_line","sourceLineId":"13339000-0000-4000-8000-000000000004","reverseQuantityThousandths":"1000","returnDisposition":"returned_sellable"}],"tenderInstruction":{"cashReversalCents":"0","cardReversalCents":"100","creditReversalCents":"0"},"reimbursementInstruction":{"cashCents":"0","cardCents":"0"},"stockEffectAck":"defer_to_count","reasonCode":"customer_return"}'::jsonb));
commit;
