begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('45100000-0000-4000-8000-000000000001','authenticated','authenticated','sprint13-3-classifier@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('45110000-0000-4000-8000-000000000001','13.3 exposure fixture');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('45120000-0000-4000-8000-000000000001','45110000-0000-4000-8000-000000000001','45100000-0000-4000-8000-000000000001','owner');
select set_config('request.jwt.claim.sub','45100000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"45100000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select public.create_product('45130000-0000-4000-8000-000000000001','45110000-0000-4000-8000-000000000001',
  'Service product','digital_service','each','entered_at_sale',null,null);

select ok(not rcss_resolution.no_external_effect_v1('sale.create',1)
  and not rcss_resolution.no_external_effect_v1('sale.create',2)
  and not rcss_resolution.no_external_effect_v1('sale.create',3)
  and not rcss_resolution.no_external_effect_v1('sale.refund.attempt_start',1),
  'effect carrying sales and a physical refund attempt are never classified as no-effect');
select ok(rcss_resolution.no_external_effect_v1('sale.refund.authorize',1)
  and rcss_resolution.no_external_effect_v1('resolution.verify',1),
  'only the versioned reviewed no-effect type list is accepted');

create temporary table classifier_rows as
select * from rcss_resolution.resolution_exposure_v1(
  '45110000-0000-4000-8000-000000000001','sale.create',3,
  '{"saleId":"45140000-0000-4000-8000-000000000001","customerId":"45150000-0000-4000-8000-000000000001","lines":[{"lineId":"45160000-0000-4000-8000-000000000001","productId":"45130000-0000-4000-8000-000000000001","pricingMode":"entered_at_sale","quantityThousandths":"1000","unitPriceCents":"100"}],"payments":[{"paymentId":"45170000-0000-4000-8000-000000000001","method":"credit","amountCents":"100"}]}'::jsonb);
select ok((select count(*)=2 and count(*) filter(where domain='service' and product_id='45130000-0000-4000-8000-000000000001')=1
    and count(*) filter(where domain='credit_receivable')=1 and bool_and(derivation_status='derived')
  from classifier_rows),
  'DER-R1: a service-only credit sale is classified as service plus credit exposure');
select ok((select not bool_or(domain='none') from classifier_rows),
  'DER-R1: the service-credit sale cannot enter the no-effect outcome');
select ok((select count(*)=2 and count(*) filter(where domain='service' and product_id='45130000-0000-4000-8000-000000000001' and claimed_quantity=2)=1
    and count(*) filter(where domain='unknown' and derivation_status='tender_unspecified')=1
  from rcss_resolution.resolution_exposure_v1('45110000-0000-4000-8000-000000000001','sale.create',1,
   '{"saleId":"45140000-0000-4000-8000-000000000002","lines":[
     {"lineId":"45160000-0000-4000-8000-000000000002","productId":"45130000-0000-4000-8000-000000000001","pricingMode":"entered_at_sale","quantityThousandths":"1000","unitPriceCents":"100"},
     {"lineId":"45160000-0000-4000-8000-000000000003","productId":"45130000-0000-4000-8000-000000000001","pricingMode":"entered_at_sale","quantityThousandths":"1000","unitPriceCents":"100"}]}'::jsonb)),
  'duplicate valid product lines produce one deterministic exposure row with summed quantity');
select ok((select count(*)=1 and min(domain)='unknown' and min(derivation_status)='payload_invalid'
  from rcss_resolution.resolution_exposure_v1('45110000-0000-4000-8000-000000000001','sale.create',3,'{}'::jsonb)),
  'malformed sale payloads fail closed as unknown');
select ok((select count(*)=1 and min(domain)='unknown' and min(derivation_status)='version_unsupported'
  from rcss_resolution.resolution_exposure_v1('45110000-0000-4000-8000-000000000001','sale.create',99,'{}'::jsonb)),
  'unsupported sale payload versions fail closed as unknown');
select ok((select count(*)=2 and count(*) filter(where domain='service')=1
    and count(*) filter(where domain='unknown' and derivation_status='tender_unspecified')=1
  from rcss_resolution.resolution_exposure_v1('45110000-0000-4000-8000-000000000001','sale.create',1,
   '{"saleId":"45140000-0000-4000-8000-000000000001","lines":[{"lineId":"45160000-0000-4000-8000-000000000001","productId":"45130000-0000-4000-8000-000000000001","pricingMode":"entered_at_sale","quantityThousandths":"1000","unitPriceCents":"100"}]}'::jsonb)),
  'sale v1 with no tender detail remains unknown and cannot close');
select ok((select count(*)=2 and count(*) filter(where domain='unknown' and derivation_status='product_unresolved')=1
    and count(*) filter(where domain='credit_receivable')=1
  from rcss_resolution.resolution_exposure_v1('45110000-0000-4000-8000-000000000001','sale.create',3,
   '{"saleId":"45140000-0000-4000-8000-000000000001","customerId":"45150000-0000-4000-8000-000000000001","lines":[{"lineId":"45160000-0000-4000-8000-000000000001","productId":"45130000-0000-4000-8000-000000000099","pricingMode":"entered_at_sale","quantityThousandths":"1000","unitPriceCents":"100"}],"payments":[{"paymentId":"45170000-0000-4000-8000-000000000001","method":"credit","amountCents":"100"}]}'::jsonb)),
  'a product from another shop or an unresolved product is unknown, never inferred from an ID');
select ok((select count(*)=7 and bool_and(domain='unknown' and derivation_status='derivation_unsupported')
  from (values ('expense.record',1),('purchase.record_emergency',1),('purchase.record_emergency',2),
      ('purchase.receive',1),('inventory.convert',1),('inventory.write_off',1),('sale.correct',1)) v(operation_type,payload_version)
  cross join lateral rcss_resolution.resolution_exposure_v1('45110000-0000-4000-8000-000000000001',
    v.operation_type,v.payload_version,'{}'::jsonb) e),
  'L-02: each frozen parser-unsupported operation version uses derivation_unsupported');
select is((select derivation_status from rcss_resolution.resolution_exposure_v1(
  '45110000-0000-4000-8000-000000000001','unregistered.operation',1,'{}'::jsonb)),
  'type_unsupported','an unregistered operation type remains separately classified as type_unsupported');

select * from finish();
rollback;
