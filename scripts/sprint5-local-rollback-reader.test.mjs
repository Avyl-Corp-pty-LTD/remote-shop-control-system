import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_DISPOSABLE_TEST_TARGET as target } from './sprint4-test-target-identity.mjs';

// This gate uses only the exact loopback LOCAL_DISPOSABLE_TEST database. The
// migration, synthetic identities and reader calls share one transaction and
// are rolled back before the runner exits. No canonical or hosted DB is reset.
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', ...options });
}

const inspected = JSON.parse(run('docker', ['inspect', target.containerName]))[0];
const network = inspected?.NetworkSettings?.Networks?.[target.networkName];
const volumes = inspected?.Mounts?.filter(
  (mount) => mount.Type === 'volume' && mount.Destination === '/var/lib/postgresql/data',
);
if (
  inspected?.Id !== target.containerId ||
  inspected?.Image !== target.imageId ||
  inspected?.State?.Running !== true ||
  network?.NetworkID !== target.networkId ||
  volumes?.length !== 1 ||
  volumes[0].Name !== target.volumeName
)
  throw new Error('Sprint 5 rollback test refused: the exact local disposable container changed.');

const migrationPath = resolve(
  root,
  'supabase/migrations/20261107120000_phase_2_sprint_5_owner_analytics.sql',
);
const migration = readFileSync(migrationPath, 'utf8')
  .replace(/^begin;\s*/u, '')
  .replace(/\s*commit;\s*$/u, '');
const fixtureSql = `
do $sprint5_analytics_rollback_fixtures$
declare
  owner_id uuid:=gen_random_uuid(); worker_id uuid:=gen_random_uuid();
  other_owner_id uuid:=gen_random_uuid(); revoked_id uuid:=gen_random_uuid();
  primary_shop uuid:=gen_random_uuid(); other_shop uuid:=gen_random_uuid();
  revoked_membership uuid:=gen_random_uuid(); report jsonb; today date:=(statement_timestamp() at time zone 'Africa/Johannesburg')::date;
  owner_device uuid:=gen_random_uuid(); worker_device uuid:=gen_random_uuid(); session_id uuid:=gen_random_uuid();
  product_a uuid:=gen_random_uuid(); product_b uuid:=gen_random_uuid(); price_a uuid:=gen_random_uuid(); price_b uuid:=gen_random_uuid();
  product_c uuid:=gen_random_uuid(); price_c uuid:=gen_random_uuid(); pending_authorization uuid;
  correctable_sale_id uuid:=gen_random_uuid(); correctable_line_id uuid:=gen_random_uuid();
  customer_id uuid:=gen_random_uuid(); sa_digits text:='800101123400'; sa_id text; digit_value integer; checksum integer:=0;
  digital_product uuid:=gen_random_uuid(); digital_sale_id uuid:=gen_random_uuid(); digital_line_id uuid:=gen_random_uuid();
  sale_id uuid:=gen_random_uuid(); operation_id uuid:=gen_random_uuid(); line_a uuid:=gen_random_uuid(); line_b uuid:=gen_random_uuid();
  credit_sale_id uuid:=gen_random_uuid(); credit_line_id uuid:=gen_random_uuid();
  refund_authorization uuid; refund_attempt uuid; refund_result jsonb; inventory_result jsonb;
  count_id uuid:=gen_random_uuid(); count_context jsonb; count_lines jsonb; count_result jsonb;
  period_shop uuid:=gen_random_uuid(); empty_session uuid:=gen_random_uuid(); sale_session uuid:=gen_random_uuid();
  period_device uuid:=gen_random_uuid(); period_product uuid:=gen_random_uuid(); period_price uuid:=gen_random_uuid();
  period_sale uuid:=gen_random_uuid(); period_line uuid:=gen_random_uuid(); period_report jsonb; empty_report jsonb;
  period_date date:=today-1; event_local_date date;
  supplier_id uuid:=gen_random_uuid(); purchase_id uuid:=gen_random_uuid(); purchase_line_id uuid:=gen_random_uuid();
  receipt_id uuid:=gen_random_uuid(); receipt_line_id uuid:=gen_random_uuid();
  prior_report jsonb; current_period_report jsonb; source_units numeric; source_cash numeric; source_card numeric;
  result jsonb; reservation jsonb; expected_first uuid; expected_second uuid; i integer;
begin
  if not exists(select 1 from vault.secrets where name='identity_enc_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_enc_v1','Sprint 5 rollback fixture key');
  end if;
  if not exists(select 1 from vault.secrets where name='identity_blind_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_blind_v1','Sprint 5 rollback fixture key');
  end if;
  insert into auth.users(id,aud,role,email,encrypted_password,created_at,updated_at)
    values(owner_id,'authenticated','authenticated',owner_id::text||'@sprint5.test','',now(),now()),
      (worker_id,'authenticated','authenticated',worker_id::text||'@sprint5.test','',now(),now()),
      (other_owner_id,'authenticated','authenticated',other_owner_id::text||'@sprint5.test','',now(),now()),
      (revoked_id,'authenticated','authenticated',revoked_id::text||'@sprint5.test','',now(),now());
  insert into public.shops(id,name) values(primary_shop,'Sprint 5 rollback shop'),(other_shop,'Sprint 5 rollback other shop');
  insert into public.shop_memberships(id,shop_id,user_id,role)
    values(gen_random_uuid(),primary_shop,owner_id,'owner'),
      (gen_random_uuid(),primary_shop,worker_id,'worker'),
      (gen_random_uuid(),other_shop,other_owner_id,'owner'),
      (revoked_membership,primary_shop,revoked_id,'owner');

  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  report:=public.owner_shop_analytics_v1(primary_shop,today-7,today,'DAY');
  if report->'sales'->>'status'<>'UNAVAILABLE'
     or report->'sales'->>'salesCents' is not null
     or report->'completeness'->>'classification'<>'UNAVAILABLE'
     or report->'inventory'->>'status'<>'UNAVAILABLE'
     or report->'payments'->>'status'<>'UNAVAILABLE'
     or report->'period'->>'timezone'<>'Africa/Johannesburg' then
    raise exception 'sprint5_no_session_report_must_remain_unavailable';
  end if;

  -- Canonical rollback-only writer fixture: one live session, two tied physical
  -- product lines, mixed original cash/card tender, accepted stock openings,
  -- one accepted sale, and a renamed/archived catalogue item.
  perform public.open_shop_session(session_id,primary_shop);
  perform public.activate_shop_session(session_id);
  perform public.create_product(product_a,primary_shop,'Sprint 5 soap','physical','each','fixed',price_a,3000);
  perform public.create_product(product_b,primary_shop,'Sprint 5 tea','physical','each','fixed',price_b,3000);
  perform public.register_device_actor(primary_shop,owner_device);
  perform public.register_device_actor(primary_shop,worker_device);
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  result:=public.inventory_opening_balance(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','inventory.opening_balance',
    'payloadVersion',1,'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',1,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('openingId',gen_random_uuid(),'lines',jsonb_build_array(
      jsonb_build_object('lineId',gen_random_uuid(),'productId',product_a,'quantityThousandths','10000'),
      jsonb_build_object('lineId',gen_random_uuid(),'productId',product_b,'quantityThousandths','10000')))));
  if result->>'code'<>'opening_recorded' then raise exception 'sprint5_canonical_stock_opening_failed'; end if;
  perform set_config('request.jwt.claim.sub',worker_id::text,true);
  result:=public.create_sale(jsonb_build_object(
    'envelopeVersion',1,'operationId',operation_id,'operationType','sale.create','payloadVersion',2,
    'shopId',primary_shop,'actorId',worker_id,'deviceId',worker_device,'localSequence',1,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('saleId',sale_id,'lines',jsonb_build_array(
      jsonb_build_object('lineId',line_a,'productId',product_a,'pricingMode','fixed','quantityThousandths','1000','priceId',price_a,'expectedLineTotalCents','3000'),
      jsonb_build_object('lineId',line_b,'productId',product_b,'pricingMode','fixed','quantityThousandths','1000','priceId',price_b,'expectedLineTotalCents','3000')),
      'payments',jsonb_build_array(jsonb_build_object('paymentId',gen_random_uuid(),'method','cash','amountCents','2000'),
        jsonb_build_object('paymentId',gen_random_uuid(),'method','card','amountCents','4000','terminalApproved',true)))));
  if result->>'state'<>'accepted' then raise exception 'sprint5_canonical_sale_fixture_failed: %',result; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.rename_product(product_b,'Sprint 5 tea renamed');
  perform public.set_product_active(product_b,false);
  report:=public.owner_shop_analytics_v1(primary_shop,today,today+1,'DAY');
  if report->'sales'->>'salesCents'<>'6000'
     or report->'sales'->>'transactionCount'<>'1'
     or report->'sales'->>'unitsSold'<>'2.000'
     or report->'sales'->>'averageTransactionCents'<>'6000'
     or report->'sales'->>'status'<>'INCOMPLETE'
     or report->'comparison'->>'status'<>'INCOMPLETE'
     or report->'comparison'->>'priorSalesCents' is not null
     or report->'comparison'->>'salesDeltaCents' is not null
     or report->'comparison'->>'salesChangeBasisPoints' is not null
     or jsonb_array_length(report->'products'->'items')<>2
     or not exists(select 1 from jsonb_array_elements(report->'payments'->'tenders') t
       where t->>'method'='cash' and t->>'amountCents'='2000')
     or not exists(select 1 from jsonb_array_elements(report->'payments'->'tenders') t
       where t->>'method'='card' and t->>'amountCents'='4000') then
    raise exception 'sprint5_sales_products_tenders_contract_failed: %',report;
  end if;
  select (report->'products'->'items'->0->>'productId')::uuid,
         (report->'products'->'items'->1->>'productId')::uuid
    into expected_first,expected_second;
  if expected_first>expected_second
     or not exists(select 1 from jsonb_array_elements(report->'products'->'items') p
       where p->>'productId'=product_b::text and p->>'name'='Sprint 5 tea renamed' and p->>'active'='false'
         and p->>'costCents' is null and p->>'costStatus'='UNAVAILABLE') then
    raise exception 'sprint5_product_tie_rename_archive_or_unknown_cost_failed';
  end if;
  if not exists(select 1 from jsonb_array_elements(report->'inventory'->'items') p
      where p->>'productId'=product_a::text and p->>'sold'='1.000' and p->>'remainingQuantity'='9.000')
     or report->'payments'->>'basis'<>'GROSS_ORIGINAL_SALE_TENDER'
     or report->'payments'->>'creditRepaymentsIncluded'<>'false' then
    raise exception 'sprint5_inventory_or_payment_basis_failed';
  end if;
  perform public.create_product(digital_product,primary_shop,'Sprint 5 digital service','digital_service','each','entered_at_sale',null,null);
  result:=public.set_digital_sale_policy(primary_shop,true,'100000',0);
  if result->>'code'<>'policy_recorded' then raise exception 'sprint5_digital_policy_fixture_failed: %',result; end if;
  perform set_config('request.jwt.claim.sub',worker_id::text,true);
  result:=public.record_digital_sale(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.create','payloadVersion',2,
    'shopId',primary_shop,'actorId',worker_id,'deviceId',worker_device,'localSequence',2,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('saleId',digital_sale_id,
      'lines',jsonb_build_array(jsonb_build_object('lineId',digital_line_id,'productId',digital_product,
        'pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','1000')),
      'payments',jsonb_build_array(jsonb_build_object('paymentId',gen_random_uuid(),'method','cash','amountCents','1000')))));
  if result->>'state'<>'accepted' then raise exception 'sprint5_digital_sale_fixture_failed: %',result; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  report:=public.owner_shop_analytics_v1(primary_shop,today,today+1,'DAY');
  if report->'sales'->>'salesCents'<>'6000'
     or report->'sales'->>'transactionCount'<>'1'
     or report->'sales'->'trend'->0->>'salesCents'<>'6000'
     or report->'sales'->>'status'<>'INCOMPLETE'
     or report->'period'->>'status'<>'INCOMPLETE'
     or report->'comparison'->>'salesChangeBasisPoints' is not null then
    raise exception 'sprint5_physical_sales_exclude_digital_and_revisable_period_failed: %',report;
  end if;
  for i in 1..12 loop
    digit_value:=substring(sa_digits,i,1)::integer;
    if i%2=0 then digit_value:=digit_value*2; if digit_value>9 then digit_value:=digit_value-9; end if; end if;
    checksum:=checksum+digit_value;
  end loop;
  sa_id:=sa_digits||((10-(checksum%10))%10)::text;
  result:=public.register_customer(primary_shop,customer_id,'Sprint','Analytics','0821234567',sa_id,true);
  if result->>'code'<>'registered' then raise exception 'sprint5_canonical_customer_fixture_failed'; end if;
  result:=public.set_customer_credit_access(primary_shop,customer_id,gen_random_uuid(),true,'10000',1);
  if result->>'code'<>'credit_access_recorded' then raise exception 'sprint5_canonical_credit_access_fixture_failed: %',result; end if;
  perform set_config('request.jwt.claim.sub',worker_id::text,true);
  reservation:=public.reserve_credit_sale_operation(primary_shop,gen_random_uuid(),'sale.create',3);
  if reservation->>'kind'<>'reserved' then raise exception 'sprint5_credit_sale_reservation_failed: %',reservation; end if;
  result:=public.create_sale(jsonb_build_object(
    'envelopeVersion',1,'operationId',(reservation->>'operationId')::uuid,'operationType','sale.create','payloadVersion',3,
    'shopId',primary_shop,'actorId',worker_id,'deviceId',worker_device,'localSequence',3,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('saleId',credit_sale_id,'customerId',customer_id,'lines',jsonb_build_array(
      jsonb_build_object('lineId',credit_line_id,'productId',product_a,'pricingMode','fixed','quantityThousandths','1000','priceId',price_a,'expectedLineTotalCents','3000')),
      'payments',jsonb_build_array(jsonb_build_object('paymentId',gen_random_uuid(),'method','credit','amountCents','3000')))));
  if result->>'state'<>'accepted' then raise exception 'sprint5_canonical_credit_sale_fixture_failed: %',result; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','aud','authenticated')::text,true);
  result:=public.record_credit_repayment(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','credit.repayment.record','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',16,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('repaymentId',gen_random_uuid(),
      'customerId',customer_id,'method','cash','amountCents','1000')));
  if result->>'code'<>'repayment_recorded' then raise exception 'sprint5_canonical_credit_repayment_failed: %',result; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  report:=public.owner_shop_analytics_v1(primary_shop,today,today+1,'DAY');
  if not exists(select 1 from jsonb_array_elements(report->'payments'->'tenders') t
      where t->>'method'='credit' and t->>'amountCents'='3000')
     or not exists(select 1 from jsonb_array_elements(report->'payments'->'tenders') t
       where t->>'method'='cash' and t->>'amountCents'='3000')
     or (select sum((t->>'amountCents')::numeric) from jsonb_array_elements(report->'payments'->'tenders') t)<>10000
     or (select sum(r.amount_cents) from public.credit_repayments r where r.shop_id=primary_shop)<>1000 then
    raise exception 'sprint5_credit_tender_counted_once_and_repayment_exclusion_failed: %',report->'payments';
  end if;

  -- Canonical completed refund lifecycle against one product line. The pending
  -- authorization is deliberately left unattempted and must not reduce sales.
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','aud','authenticated')::text,true);
  refund_result:=public.sale_refund_authorize(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.refund.authorize','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',5,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('saleId',sale_id,'expectedRevision',0,
      'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId',line_a,
        'reverseQuantityThousandths','500','returnDisposition','not_returned')),
      'tenderInstruction',jsonb_build_object('cashReversalCents','1500','cardReversalCents','0','creditReversalCents','0'),
      'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
      'stockEffectAck','none','reasonCode','partial_return')));
  if refund_result->>'code'<>'refund_authorized' then
    raise exception 'sprint5_refund_authorize_failed: %, auth.uid=%, membership=%, operation_role=%',refund_result,auth.uid(),
      (select m.role from public.shop_memberships m where m.shop_id=primary_shop and m.user_id=owner_id),
      (select o.actor_role from public.operations o where o.shop_id=primary_shop and o.operation_id=(refund_result->>'operationId')::uuid);
  end if;
  select (r->>'id')::uuid into refund_authorization from jsonb_array_elements(refund_result->'metadata'->'entity_refs') r
    where r->>'type'='refund_authorization';
  refund_result:=public.sale_refund_attempt_start(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.refund.attempt_start','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',6,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('authorizationId',refund_authorization,'method','cash','expectedAmountCents','1500')));
  if refund_result->>'code'<>'refund_attempt_started' then raise exception 'sprint5_refund_attempt_start_failed: %',refund_result; end if;
  select (r->>'id')::uuid into refund_attempt from jsonb_array_elements(refund_result->'metadata'->'entity_refs') r
    where r->>'type'='refund_attempt';
  refund_result:=public.sale_refund_attempt_report(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.refund.attempt_report','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',7,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('attemptId',refund_attempt,'outcome','executed')));
  if refund_result->>'code'<>'refund_attempt_reported' then raise exception 'sprint5_refund_attempt_report_failed: %',refund_result; end if;
  refund_result:=public.sale_refund_finalize(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.refund.finalize','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',8,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('authorizationId',refund_authorization)));
  if refund_result->>'code'<>'refund_completed' then raise exception 'sprint5_refund_finalize_failed: %',refund_result; end if;

  refund_result:=public.sale_refund_authorize(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.refund.authorize','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',9,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('saleId',sale_id,'expectedRevision',1,
      'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId',line_b,
        'reverseQuantityThousandths','500','returnDisposition','not_returned')),
      'tenderInstruction',jsonb_build_object('cashReversalCents','0','cardReversalCents','1500','creditReversalCents','0'),
      'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
      'stockEffectAck','none','reasonCode','partial_return')));
  if refund_result->>'code'<>'refund_authorized' then raise exception 'sprint5_pending_refund_authorize_failed: %',refund_result; end if;
  select (r->>'id')::uuid into pending_authorization from jsonb_array_elements(refund_result->'metadata'->'entity_refs') r
    where r->>'type'='refund_authorization';

  -- Read-only oracle comes directly from accepted sale/refund/payment ledgers,
  -- independent of the Sprint 5 aggregation.
  select coalesce(sum(p.amount_cents) filter(where p.method='cash'),0),
    coalesce(sum(p.amount_cents) filter(where p.method='card'),0)
    into source_cash,source_card from public.sale_payments p where p.shop_id=primary_shop;
  select coalesce(sum(c.original_cents),0) into source_units
    from private.checked_credit_obligation_ledger(primary_shop,null) c where c.source='sale';
  if source_cash<>3000 or source_card<>4000 or source_units<>3000
     or (select sum(a.refund_value_cents) from private.sale_refund_authorizations a
         where a.shop_id=primary_shop and a.current_state='completed')<>1500
     or (select sum(a.refund_value_cents) from private.sale_refund_authorizations a
         where a.shop_id=primary_shop and a.current_state='authorized')<>1500 then
    raise exception 'sprint5_independent_tender_refund_source_oracle_failed cash %, card %, credit %, completed %, pending %',
      source_cash,source_card,source_units,
      (select sum(a.refund_value_cents) from private.sale_refund_authorizations a where a.shop_id=primary_shop and a.current_state='completed'),
      (select sum(a.refund_value_cents) from private.sale_refund_authorizations a where a.shop_id=primary_shop and a.current_state='authorized');
  end if;
  report:=public.owner_shop_analytics_v1(primary_shop,today,today+1,'DAY');
  if report->'sales'->>'salesCents'<>'7500' or report->'sales'->>'transactionCount'<>'2'
     or report->'products'->'items'->0->>'productId'<>product_a::text
     or report->'products'->'items'->0->>'salesCents'<>'4500'
     or report->'products'->'items'->1->>'productId'<>product_b::text
     or report->'products'->'items'->1->>'salesCents'<>'3000'
     or report->'payments'->>'basis'<>'GROSS_ORIGINAL_SALE_TENDER'
     or (select sum((t->>'amountCents')::numeric) from jsonb_array_elements(report->'payments'->'tenders') t)<>10000
     or not exists(select 1 from jsonb_array_elements(report->'payments'->'tenders') t where t->>'method'='cash' and t->>'amountCents'='3000')
     or not exists(select 1 from jsonb_array_elements(report->'payments'->'tenders') t where t->>'method'='card' and t->>'amountCents'='4000') then
    raise exception 'sprint5_refund_product_tender_oracle_failed: %',report;
  end if;

  -- Canonical receipt and write-off movement writers. Quantity assertions below
  -- use inventory_movements as the independent oracle.
  perform public.create_supplier(supplier_id,primary_shop,'Sprint 5 supplier');
  inventory_result:=public.purchase_record(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','purchase.record','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',10,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('purchaseId',purchase_id,'supplierId',supplier_id,
      'purchaseDate',today::text,'lines',jsonb_build_array(jsonb_build_object('lineId',purchase_line_id,
        'productId',product_a,'quantityThousandths','2000','lineCostCents','4000')))));
  if inventory_result->>'code'<>'purchase_recorded' then raise exception 'sprint5_purchase_record_failed: %',inventory_result; end if;
  inventory_result:=public.purchase_receive(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','purchase.receive','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',11,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('receiptId',receipt_id,'purchaseId',purchase_id,
      'lines',jsonb_build_array(jsonb_build_object('receiptLineId',receipt_line_id,'purchaseLineId',purchase_line_id,'quantityThousandths','2000')))));
  if inventory_result->>'code'<>'receipt_recorded' then raise exception 'sprint5_purchase_receive_failed: %',inventory_result; end if;
  inventory_result:=public.inventory_write_off(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','inventory.write_off','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',12,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('writeOffId',gen_random_uuid(),
      'lines',jsonb_build_array(jsonb_build_object('lineId',gen_random_uuid(),'productId',product_a,
        'quantityThousandths','1000','reasonCode','damaged')))));
  if inventory_result->>'code'<>'write_off_recorded' then raise exception 'sprint5_write_off_failed: %',inventory_result; end if;
  report:=public.owner_shop_analytics_v1(primary_shop,today,today+1,'DAY');
  if not exists(select 1 from jsonb_array_elements(report->'inventory'->'items') p
      where p->>'productId'=product_a::text and p->>'received'='2.000' and p->>'sold'='2.000'
        and p->>'writtenOff'='1.000' and p->>'remainingQuantity'='9.000') then
    raise exception 'sprint5_inventory_receipt_sale_writeoff_source_oracle_failed: %',report->'inventory';
  end if;

  -- Cancel the unexecuted pending refund, then correct one sale line to a new
  -- catalogue identity through the accepted correction command.
  perform public.create_product(product_c,primary_shop,'Sprint 5 corrected soap','physical','each','fixed',price_c,3000);
  result:=public.inventory_opening_balance(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','inventory.opening_balance','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',13,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('openingId',gen_random_uuid(),'lines',jsonb_build_array(
      jsonb_build_object('lineId',gen_random_uuid(),'productId',product_c,'quantityThousandths','5000')))));
  if result->>'code'<>'opening_recorded' then raise exception 'sprint5_correction_product_stock_opening_failed: %',result; end if;
  result:=public.sale_refund_cancel(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.refund.cancel','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',14,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('authorizationId',pending_authorization,'reasonCode','test_fixture_cancel')));
  if result->>'code'<>'refund_cancelled' then raise exception 'sprint5_pending_refund_cancel_failed: %',result; end if;
  perform public.set_product_active(product_b,true);
  perform set_config('request.jwt.claim.sub',worker_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',worker_id,'role','authenticated','aud','authenticated')::text,true);
  result:=public.create_sale(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.create','payloadVersion',2,
    'shopId',primary_shop,'actorId',worker_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=worker_id and revoked_at is null),'deviceId',worker_device,'localSequence',4,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('saleId',correctable_sale_id,
      'lines',jsonb_build_array(jsonb_build_object('lineId',correctable_line_id,'productId',product_b,'pricingMode','fixed',
        'quantityThousandths','1000','priceId',price_b,'expectedLineTotalCents','3000')),
      'payments',jsonb_build_array(jsonb_build_object('paymentId',gen_random_uuid(),'method','cash','amountCents','3000')))));
  if result->>'state'<>'accepted' then raise exception 'sprint5_correctable_sale_fixture_failed: %',result; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','aud','authenticated')::text,true);
  result:=public.correct_sale(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.correct','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',15,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('saleId',correctable_sale_id,'expectedRevision',0,
      'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId',correctable_line_id,
        'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId',product_c,
          'quantityThousandths','1000','pricingMode','fixed','priceId',price_c))),
      'effectiveTenderCents',jsonb_build_object('cash','3000','card','0','credit','0'),'stockEffectAck','none')));
  if result->>'code'<>'sale_corrected' then raise exception 'sprint5_sale_correction_failed: %',result; end if;
  perform public.set_product_active(product_b,false);
  report:=public.owner_shop_analytics_v1(primary_shop,today,today+1,'DAY');
  if not exists(select 1 from jsonb_array_elements(report->'products'->'items') p
      where p->>'productId'=product_a::text and p->>'salesCents'='4500')
     or not exists(select 1 from jsonb_array_elements(report->'products'->'items') p
      where p->>'productId'=product_c::text and p->>'salesCents'='3000')
     or not exists(select 1 from jsonb_array_elements(report->'products'->'items') p
       where p->>'productId'=product_b::text and p->>'salesCents'='3000')
     or report->'sales'->>'salesCents'<>'10500' then
    raise exception 'sprint5_product_correction_attribution_failed: %',report->'products';
  end if;
  select (report->'products'->'items'->1->>'productId')::uuid,
         (report->'products'->'items'->2->>'productId')::uuid
    into expected_first,expected_second;
  if expected_first>expected_second
     or report->'products'->'items'->1->>'rank'<>'2'
     or report->'products'->'items'->2->>'rank'<>'3' then
    raise exception 'sprint5_refund_and_correction_tie_ranking_not_deterministic: %',report->'products'->'items';
  end if;
  report:=public.owner_shop_analytics_v1(primary_shop,today-7,today+1,'WEEK');
  if jsonb_array_length(report->'sales'->'trend')<>2
     or report->'sales'->'trend'->1->>'salesCents'<>'10500'
     or report->'sales'->'trend'->0->>'status'<>'UNAVAILABLE' then
    raise exception 'sprint5_week_bucket_boundary_failed: %',report->'sales'->'trend';
  end if;
  report:=public.owner_shop_analytics_v1(primary_shop,today-7,today+1,'MONTH');
  if jsonb_array_length(report->'sales'->'trend')<>2
     or report->'sales'->'trend'->1->>'salesCents'<>'10500'
     or report->'sales'->'trend'->0->>'status'<>'UNAVAILABLE' then
    raise exception 'sprint5_month_bucket_boundary_failed: %',report->'sales'->'trend';
  end if;

  -- Canonical blind count and Owner approval creates an actual count-adjustment
  -- movement; the expected difference comes from the stock-count source row.
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','aud','authenticated')::text,true);
  perform public.begin_shop_closing(session_id);
  perform set_config('request.jwt.claim.sub',worker_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',worker_id,'role','authenticated','aud','authenticated')::text,true);
  count_context:=public.list_count_scope(primary_shop,session_id);
  select coalesce(jsonb_agg(jsonb_build_object('productId',p->>'productId','unitCode',p->>'unitCode',
      'entryMarker',case when q.counted_thousandths=0 then 'zero_confirmed' else 'entered' end,
      'countedQuantityThousandths',q.counted_thousandths::text) order by p->>'productId'),'[]'::jsonb)
    into count_lines
    from jsonb_array_elements(count_context->'products') p
    cross join lateral (select greatest(0,
      round(coalesce((select sum(m.quantity_delta) from public.inventory_movements m
        where m.shop_id=primary_shop and m.product_id=(p->>'productId')::uuid),0)*1000)::bigint
      -case when (p->>'productId')::uuid=product_a then 1000 else 0 end) counted_thousandths) q;
  count_result:=public.stock_count_submit(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','stock.count_submit','payloadVersion',1,
    'shopId',primary_shop,'actorId',worker_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=worker_id and revoked_at is null),'deviceId',worker_device,'localSequence',5,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('countId',count_id,'localUnsyncedPhysicalCount',0,
      'closingAttemptSeq',(count_context->'blindContext'->>'closingAttemptSeq')::integer,
      'blindContext',count_context->'blindContext','lines',count_lines)));
  if count_result->>'code'<>'stock_count_recorded' then raise exception 'sprint5_canonical_stock_count_failed: result %, context %, lines %',count_result,count_context,count_lines; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','aud','authenticated')::text,true);
  count_result:=public.stock_reconciliation_decide(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','stock.reconciliation_decide','payloadVersion',1,
    'shopId',primary_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=primary_shop and user_id=owner_id and revoked_at is null),'deviceId',owner_device,'localSequence',17,
    'shopSessionId',session_id,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('decisionId',gen_random_uuid(),'countId',count_id,
      'lines',jsonb_build_array(jsonb_build_object('decisionLineId',gen_random_uuid(),
        'countLineProductId',product_a,'decision','approve','seenDifferenceThousandths','-1000','reasonCode','count_confirmed')))));
  if count_result->>'code'<>'reconciliation_decided' then raise exception 'sprint5_canonical_count_adjustment_failed: %',count_result; end if;
  report:=public.owner_shop_analytics_v1(primary_shop,today,today+1,'DAY');
  if not exists(select 1 from jsonb_array_elements(report->'inventory'->'items') p
      where p->>'productId'=product_a::text and p->>'countAdjustment'='-1.000'
        and p->>'remainingQuantity'='8.000') then
    raise exception 'sprint5_inventory_count_adjustment_remaining_quantity_failed: %',report->'inventory';
  end if;

  -- Rollback-only historical session fixture, following the accepted Sprint 4B
  -- contract: lifecycle guarded rows establish an earlier empty day and a
  -- session opened at 23:30 whose canonical sale occurs after local midnight.
  insert into public.shops(id,name) values(period_shop,'Sprint 5 period comparison fixture');
  insert into public.shop_memberships(id,shop_id,user_id,role)
    values(gen_random_uuid(),period_shop,owner_id,'owner');
  insert into public.devices(shop_id,id,first_seen_by) values(period_shop,period_device,owner_id);
  perform set_config('avyl.session_lifecycle','trusted',true);
  insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
    values(empty_session,period_shop,'open',((today-2)::timestamp+time '08:00') at time zone 'Africa/Johannesburg',owner_id,today-2);
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values(empty_session,period_shop,1,null,'open',owner_id,'owner',((today-2)::timestamp+time '08:00') at time zone 'Africa/Johannesburg');
  perform set_config('avyl.session_lifecycle','untrusted',true);
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','aud','authenticated')::text,true);
  perform public.activate_shop_session(empty_session);
  perform public.begin_shop_closing(empty_session);
  perform public.close_shop_session(empty_session);
  perform set_config('avyl.session_lifecycle','trusted',true);
  insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
    values(sale_session,period_shop,'open',((today-1)::timestamp+time '23:30') at time zone 'Africa/Johannesburg',owner_id,today-1);
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values(sale_session,period_shop,1,null,'open',owner_id,'owner',((today-1)::timestamp+time '23:30') at time zone 'Africa/Johannesburg');
  perform set_config('avyl.session_lifecycle','untrusted',true);
  perform public.activate_shop_session(sale_session);
  perform public.create_product(period_product,period_shop,'Cross-midnight analytics item','physical','each','fixed',period_price,1000);
  result:=public.inventory_opening_balance(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','inventory.opening_balance','payloadVersion',1,
    'shopId',period_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=period_shop and user_id=owner_id and revoked_at is null),'deviceId',period_device,'localSequence',1,
    'shopSessionId',sale_session,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('openingId',gen_random_uuid(),'lines',jsonb_build_array(
      jsonb_build_object('lineId',gen_random_uuid(),'productId',period_product,'quantityThousandths','1000')))));
  if result->>'code'<>'opening_recorded' then raise exception 'sprint5_historical_opening_failed: %',result; end if;
  result:=public.create_sale(jsonb_build_object(
    'envelopeVersion',1,'operationId',gen_random_uuid(),'operationType','sale.create','payloadVersion',2,
    'shopId',period_shop,'actorId',owner_id,'actorMembershipId',(select id from public.shop_memberships where shop_id=period_shop and user_id=owner_id and revoked_at is null),'deviceId',period_device,'localSequence',2,
    'shopSessionId',sale_session,'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('saleId',period_sale,'lines',jsonb_build_array(
      jsonb_build_object('lineId',period_line,'productId',period_product,'pricingMode','fixed','quantityThousandths','1000','priceId',period_price,'expectedLineTotalCents','1000')),
      'payments',jsonb_build_array(jsonb_build_object('paymentId',gen_random_uuid(),'method','cash','amountCents','1000')))));
  if result->>'state'<>'accepted' then raise exception 'sprint5_historical_sale_failed: %',result; end if;
  perform public.begin_shop_closing(sale_session);
  perform public.close_shop_session(sale_session);
  select (s.recorded_at at time zone 'Africa/Johannesburg')::date into event_local_date
    from public.sales s where s.shop_id=period_shop and s.id=period_sale;
  if event_local_date<=period_date then raise exception 'sprint5_cross_midnight_fixture_did_not_cross_dates'; end if;
  period_report:=public.owner_shop_analytics_v1(period_shop,period_date,period_date+1,'DAY');
  empty_report:=public.owner_shop_analytics_v1(period_shop,period_date-1,period_date,'DAY');
  if period_report->'sales'->>'salesCents'<>'1000'
     or period_report->'sales'->'trend'->0->>'salesCents'<>'1000'
     or period_report->'period'->>'status'<>'SETTLED_HISTORICAL'
     or period_report->'comparison'->>'priorSalesCents'<>'0'
     or period_report->'comparison'->>'salesDeltaCents'<>'1000'
     or period_report->'comparison'->>'salesChangeBasisPoints' is not null
     or empty_report->'sales'->>'status'<>'CONFIRMED'
     or empty_report->'sales'->>'salesCents'<>'0'
     or empty_report->'sales'->>'transactionCount'<>'0' then
    raise exception 'sprint5_zero_baseline_or_confirmed_empty_session_failed: current %, empty %',period_report,empty_report;
  end if;
  report:=public.owner_shop_analytics_v1(period_shop,today,today+1,'DAY');
  if report->'sales'->>'status'<>'UNAVAILABLE' or report->'sales'->>'salesCents' is not null then
    raise exception 'sprint5_cross_midnight_sale_misattributed_to_event_date: %',report->'sales';
  end if;
  begin
    perform public.owner_shop_analytics_v1(primary_shop,today,today,'DAY');
    raise exception 'sprint5_invalid_period_not_rejected';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.owner_shop_analytics_v1(primary_shop,today,today+1,null);
    raise exception 'sprint5_null_granularity_not_rejected';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.owner_shop_analytics_v1(primary_shop,today-367,today,'DAY');
    raise exception 'sprint5_overlong_period_not_rejected';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.owner_shop_analytics_v1(gen_random_uuid(),today-7,today,'DAY');
    raise exception 'sprint5_tampered_shop_id_not_rejected';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',worker_id::text,true);
  begin
    perform public.owner_shop_analytics_v1(primary_shop,today-7,today,'DAY');
    raise exception 'sprint5_worker_not_denied';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',other_owner_id::text,true);
  begin
    perform public.owner_shop_analytics_v1(primary_shop,today-7,today,'DAY');
    raise exception 'sprint5_cross_shop_owner_not_denied';
  exception when insufficient_privilege then null;
  end;
  update public.shop_memberships set revoked_at=clock_timestamp() where id=revoked_membership;
  perform set_config('request.jwt.claim.sub',revoked_id::text,true);
  begin
    perform public.owner_shop_analytics_v1(primary_shop,today-7,today,'DAY');
    raise exception 'sprint5_revoked_owner_not_denied';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims','',true);
  begin
    perform public.owner_shop_analytics_v1(primary_shop,today-7,today,'DAY');
    raise exception 'sprint5_anonymous_not_denied';
  exception when insufficient_privilege then null;
  end;
end
$sprint5_analytics_rollback_fixtures$;
`;
const identitySql = `do $sprint5_rollback_identity$ begin
  if (pg_control_system()).system_identifier::text is distinct from '${target.systemIdentifier}'
     or current_database() is distinct from '${target.database}'
     or (select oid from pg_database where datname=current_database()) is distinct from ${target.databaseOid}::oid
     or shobj_description((select oid from pg_database where datname=current_database()),'pg_database') is distinct from '${target.disposableMarker}'
     or (select count(*) from supabase_migrations.schema_migrations)<>187
     or (select max(version)::text from supabase_migrations.schema_migrations) is distinct from '20261107110000'
     or session_user is distinct from 'postgres' or current_user is distinct from 'postgres' then
    raise exception 'sprint5_local_disposable_identity_mismatch';
  end if;
end $sprint5_rollback_identity$;`;
const sql = `begin;\n${identitySql}\n${migration}\n${fixtureSql}\nselect 'SPRINT5_ROLLBACK_POSTGRES_READER_SECURITY_OK';\nrollback;\n`;
const output = run(
  'docker',
  [
    'exec',
    '--user',
    'postgres',
    '-i',
    target.containerId,
    'psql',
    '--no-psqlrc',
    '--quiet',
    '--tuples-only',
    '--no-align',
    '--set',
    'ON_ERROR_STOP=1',
    '--set',
    'VERBOSITY=verbose',
    '--username',
    'postgres',
    '--dbname',
    target.database,
  ],
  { input: sql, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 },
);
process.stdout.write(output);
