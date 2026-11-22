begin;
select no_plan();

-- One rollback-only Sprint 4F lifecycle. Every financial fact below is written by
-- its accepted canonical writer; expected values are independently summed from
-- source rows before either reporting reader is invoked.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values
 ('4f100000-0000-4000-8000-000000000001','authenticated','authenticated','s4f-owner@example.test','',now(),'{}','{}'),
 ('4f100000-0000-4000-8000-000000000002','authenticated','authenticated','s4f-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('4f000000-0000-4000-8000-000000000001','Sprint 4F integrated financial oracle');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('4f200000-0000-4000-8000-000000000001','4f000000-0000-4000-8000-000000000001','4f100000-0000-4000-8000-000000000001','owner'),
 ('4f200000-0000-4000-8000-000000000002','4f000000-0000-4000-8000-000000000001','4f100000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('4f000000-0000-4000-8000-000000000001','4f300000-0000-4000-8000-000000000001','4f100000-0000-4000-8000-000000000001'),
 ('4f000000-0000-4000-8000-000000000001','4f300000-0000-4000-8000-000000000002','4f100000-0000-4000-8000-000000000002');

create function pg_temp.s4f_uid(prefix text,n integer) returns uuid language sql immutable as $$
 select (prefix||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.s4f_act(actor uuid) returns void language sql as $$
 select set_config('request.jwt.claim.sub',actor::text,true);
 select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true)
$$;
create function pg_temp.s4f_env(actor uuid,op uuid,seq integer,kind text,version integer,payload jsonb,session_id uuid default '4f400000-0000-4000-8000-000000000002')
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',kind,'payloadVersion',version,
   'shopId','4f000000-0000-4000-8000-000000000001','actorId',actor,
   'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='4f000000-0000-4000-8000-000000000001' and m.user_id=actor),
   'deviceId',case actor when '4f100000-0000-4000-8000-000000000001'::uuid then '4f300000-0000-4000-8000-000000000001'::uuid else '4f300000-0000-4000-8000-000000000002'::uuid end,
   'localSequence',seq,'shopSessionId',session_id,'clientCreatedAt',clock_timestamp(),
   'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
create function pg_temp.s4f_correction_env(op uuid,seq integer,expense_id uuid,corrected text)
returns jsonb language sql stable as $$
 select pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',op,seq,
   'owner.expense.correct',1,jsonb_build_object('originalExpenseId',expense_id,
   'correctionType','amount_correction','reason','Corrected invoice source amount','correctedAmountCents',corrected),null)
$$;
grant execute on all functions in schema pg_temp to authenticated;

set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('4f400000-0000-4000-8000-000000000001','4f000000-0000-4000-8000-000000000001')$$,
  'canonical opening session begins before inventory activation');
select lives_ok($$select public.activate_shop_session('4f400000-0000-4000-8000-000000000001')$$,
  'opening session enters trading through canonical lifecycle');
select lives_ok($$select public.create_product('4f500000-0000-4000-8000-000000000001','4f000000-0000-4000-8000-000000000001',
  'Sprint 4F known-cost item','physical','each','fixed','4f510000-0000-4000-8000-000000000001',1000)$$,
  'physical product and exact 1000-cent price use canonical catalogue writer');
select is(public.inventory_opening_balance(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f800000',1),1,
  'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.s4f_uid('4f600000',1),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.s4f_uid('4f610000',1),'productId','4f500000-0000-4000-8000-000000000001','quantityThousandths','10000'))),
  '4f400000-0000-4000-8000-000000000001'))->>'code','opening_recorded','ten units enter through canonical opening-balance writer');
select lives_ok($$select public.begin_shop_closing('4f400000-0000-4000-8000-000000000001')$$,'opening session closes before costing baseline');
select lives_ok($$select public.close_shop_session('4f400000-0000-4000-8000-000000000001')$$,'opening session closes through canonical lifecycle');
select lives_ok($$select public.open_shop_session('4f400000-0000-4000-8000-000000000002','4f000000-0000-4000-8000-000000000001')$$,
  'financial lifecycle session opens after baseline session');
select lives_ok($$select public.record_opening_cash_float('4f000000-0000-4000-8000-000000000001','4f520000-0000-4000-8000-000000000001','4f400000-0000-4000-8000-000000000002','5000')$$,
  '5000-cent opening cash float is recorded while the canonical session is open');
select lives_ok($$select public.activate_shop_session('4f400000-0000-4000-8000-000000000002')$$,'financial lifecycle session activates');
select lives_ok($$select public.set_credit_policy('4f000000-0000-4000-8000-000000000001','4f530000-0000-4000-8000-000000000001','10000')$$,
  'Owner configures supported credit limit');
select lives_ok($$select public.register_customer('4f000000-0000-4000-8000-000000000001','4f540000-0000-4000-8000-000000000001',
  'Scenario','Customer','0821234567','8001015009087',true)$$,'credit customer is registered through canonical Owner RPC');
select is(public.set_customer_credit_access('4f000000-0000-4000-8000-000000000001','4f540000-0000-4000-8000-000000000001',
  '4f550000-0000-4000-8000-000000000001',true,'10000',1)->>'code','credit_access_recorded','customer receives supported credit access');
reset role;

-- Cost activation is the accepted test-only rollback fixture strategy.
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
values('luna.wac.bounded.v1','TEST-ONLY Sprint 4F rollback fixture','pgTAP Sprint 4F');
select private.issue_inventory_costing_shop_authorization('4f000000-0000-4000-8000-000000000001','luna.wac.bounded.v1',
  'TEST-ONLY Sprint 4F rollback fixture','pgTAP Sprint 4F');
set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
select is(public.inventory_costing_declaration_save_v1(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f800000',2),2,
  'inventory.costing.declaration_save',1,jsonb_build_object('productId','4f500000-0000-4000-8000-000000000001',
  'expectedQuantityThousandths','10000','basis','known','valueMinor','6000','evidence','Rollback-only source oracle','expectedRevisionId',null)))->>'code',
  'declaration_saved','6000-cent opening inventory cost is accepted');
select is(public.inventory_costing_checkpoint_attest(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f800000',3),3,
  'inventory.costing.checkpoint_attest',1,jsonb_build_object('knownDeviceCount',1,'evidence','Rollback-only integrated scenario')))->>'code',
  'checkpoint_attested','costing checkpoint uses accepted attestation writer');
select is(public.inventory_costing_activate(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f800000',4),4,
  'inventory.costing.activate',1,jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
  jsonb_build_object('productId','4f500000-0000-4000-8000-000000000001','expectedQuantityThousandths','10000','basis','known',
  'valueMinor','6000','evidence','Rollback-only source oracle')))))->>'code','costing_activated','known inventory cost activates through canonical writer');
reset role;

create temporary table s4f_business_day on commit drop as
select business_date,business_date+1 tomorrow from public.shop_sessions where id='4f400000-0000-4000-8000-000000000002';
grant select on s4f_business_day to authenticated;
create temporary table s4f_credit_reservation(result jsonb) on commit drop;
create temporary table s4f_sale_receipts(sale_id uuid,line_id uuid,tender text,amount_cents bigint) on commit drop;
grant select,insert on s4f_sale_receipts to authenticated;
grant select,insert on s4f_credit_reservation to authenticated;

set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
insert into s4f_sale_receipts values('4f700000-0000-4000-8000-000000000001','4f710000-0000-4000-8000-000000000001','cash',1000);
select is(public.create_sale(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f800000',5),5,
  'sale.create',2,jsonb_build_object('saleId','4f700000-0000-4000-8000-000000000001','payments',jsonb_build_array(
  jsonb_build_object('paymentId','4f720000-0000-4000-8000-000000000001','method','cash','amountCents','1000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId','4f710000-0000-4000-8000-000000000001','productId','4f500000-0000-4000-8000-000000000001',
  'pricingMode','fixed','quantityThousandths','1000','priceId','4f510000-0000-4000-8000-000000000001','expectedLineTotalCents','1000')))))->>'code',
  'sale_recorded','cash sale of 1000 cents posts through canonical sale writer');
reset role;

set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000002');
insert into s4f_sale_receipts values('4f700000-0000-4000-8000-000000000002','4f710000-0000-4000-8000-000000000002','card',1000);
select is(public.create_sale(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000002',pg_temp.s4f_uid('4f810000',1),1,
  'sale.create',2,jsonb_build_object('saleId','4f700000-0000-4000-8000-000000000002','payments',jsonb_build_array(
  jsonb_build_object('paymentId','4f720000-0000-4000-8000-000000000002','method','card','amountCents','1000','terminalApproved',true)),
  'lines',jsonb_build_array(jsonb_build_object('lineId','4f710000-0000-4000-8000-000000000002','productId','4f500000-0000-4000-8000-000000000001',
  'pricingMode','fixed','quantityThousandths','1000','priceId','4f510000-0000-4000-8000-000000000001','expectedLineTotalCents','1000')))))->>'code',
  'sale_recorded','card sale of 1000 cents posts with terminal approval');
insert into s4f_credit_reservation select public.reserve_credit_sale_operation(
  '4f000000-0000-4000-8000-000000000001','4f820000-0000-4000-8000-000000000001','sale.create',3);
insert into s4f_sale_receipts values('4f700000-0000-4000-8000-000000000003','4f710000-0000-4000-8000-000000000003','credit',1000);
select is(public.create_sale(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000002',
  ((select result->>'operationId' from s4f_credit_reservation))::uuid,2,'sale.create',3,
  jsonb_build_object('saleId','4f700000-0000-4000-8000-000000000003','customerId','4f540000-0000-4000-8000-000000000001',
  'payments',jsonb_build_array(jsonb_build_object('paymentId','4f720000-0000-4000-8000-000000000003','method','credit','amountCents','1000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId','4f710000-0000-4000-8000-000000000003','productId','4f500000-0000-4000-8000-000000000001',
  'pricingMode','fixed','quantityThousandths','1000','priceId','4f510000-0000-4000-8000-000000000001','expectedLineTotalCents','1000')))))->>'code',
  'sale_recorded','credit sale creates exactly 1000 cents of original physical sales');
select is(public.record_credit_repayment(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000002',pg_temp.s4f_uid('4f810000',2),3,
  'credit.repayment.record',1,jsonb_build_object('repaymentId','4f830000-0000-4000-8000-000000000001',
  'customerId','4f540000-0000-4000-8000-000000000001','method','cash','amountCents','400')))->>'code',
  'repayment_recorded','400-cent canonical cash repayment reduces credit without creating sales');
reset role;

-- One completed partial cash refund and one still-pending card refund.
create temporary table s4f_completed_refund(result jsonb) on commit drop;
grant select,insert on s4f_completed_refund to authenticated;
set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
insert into s4f_completed_refund select public.sale_refund_authorize(pg_temp.s4f_env(
  '4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f840000',1),20,'sale.refund.authorize',1,
  jsonb_build_object('saleId','4f700000-0000-4000-8000-000000000001','expectedRevision',0,
  'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','4f710000-0000-4000-8000-000000000001',
    'reverseQuantityThousandths','250','returnDisposition','not_returned')),
  'tenderInstruction',jsonb_build_object('cashReversalCents','250','cardReversalCents','0','creditReversalCents','0'),
  'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
  'stockEffectAck','none','reasonCode','partial_return')));
select is((select result->>'code' from s4f_completed_refund),'refund_authorized','canonical refund authorization records the proposed completed-refund source');
select set_config('test.s4f_refund_auth_id',
  (select result->'metadata'->'entity_refs'->0->>'id' from s4f_completed_refund),true);
create temporary table s4f_refund_attempt(result jsonb) on commit drop;
grant select,insert on s4f_refund_attempt to authenticated;
insert into s4f_refund_attempt select public.sale_refund_attempt_start(pg_temp.s4f_env(
  '4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f840000',2),21,'sale.refund.attempt_start',1,
  jsonb_build_object('authorizationId',current_setting('test.s4f_refund_auth_id'),'method','cash','expectedAmountCents','250')));
select is((select result->>'code' from s4f_refund_attempt),'refund_attempt_started','cash reversal starts through canonical refund attempt writer');
select set_config('test.s4f_refund_attempt_id',
  (select result->'metadata'->'entity_refs'->1->>'id' from s4f_refund_attempt),true);
select is(public.sale_refund_attempt_report(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f840000',3),22,
  'sale.refund.attempt_report',1,jsonb_build_object('attemptId',current_setting('test.s4f_refund_attempt_id'),'outcome','executed')))->>'code',
  'refund_attempt_reported','executed cash reimbursement is recorded');
select is(public.sale_refund_finalize(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f840000',4),23,
  'sale.refund.finalize',1,jsonb_build_object('authorizationId',current_setting('test.s4f_refund_auth_id'))))->>'code',
  'refund_completed','completed refund is finalized once');
-- Refunds are paid from shop cash, and a refund of a card sale is refused unless the shop's refund
-- policy allows card-funded cash with the Owner's explicit confirmation of the applicable card rules
-- (migration 20261107145000). The Owner sets that policy through the canonical RPC.
select is(public.owner_set_refund_policy_v2('4f000000-0000-4000-8000-000000000001',10,'10000','20000','50000',
  array['partial_return'],array['not_returned'],false,true,array['outside_policy'],array['fraud'],2,true)->>'code',
  'refund_policy_saved','Owner allows card-funded cash refunds after explicit card-rule confirmation');
select is(public.sale_refund_authorize(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f840000',5),24,
  'sale.refund.authorize',1,jsonb_build_object('saleId','4f700000-0000-4000-8000-000000000002','expectedRevision',0,
  'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','4f710000-0000-4000-8000-000000000002',
    'reverseQuantityThousandths','250','returnDisposition','not_returned')),
  'tenderInstruction',jsonb_build_object('cashReversalCents','0','cardReversalCents','250','creditReversalCents','0'),
  'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
  'stockEffectAck','none','reasonCode','partial_return')))->>'code','refund_authorized','pending card refund is authorized but intentionally not attempted');
reset role;

set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
select lives_ok($$select public.set_digital_sale_policy('4f000000-0000-4000-8000-000000000001',true,'1000000',0)$$,
  'Owner enables the existing digital sale path for separation coverage');
select lives_ok($$select public.create_product('4f500000-0000-4000-8000-000000000002',
  '4f000000-0000-4000-8000-000000000001','Sprint 4F digital service','digital_service','each',
  'entered_at_sale',null,null)$$,'digital source uses canonical catalogue writer');
select is(public.record_digital_sale(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',
  pg_temp.s4f_uid('4f800000',9),9,'sale.create',2,jsonb_build_object(
    'saleId','4f700000-0000-4000-8000-000000000004','payments',jsonb_build_array(
      jsonb_build_object('paymentId','4f720000-0000-4000-8000-000000000004','method','card',
        'amountCents','700','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','4f710000-0000-4000-8000-000000000004',
      'productId','4f500000-0000-4000-8000-000000000002','pricingMode','entered_at_sale',
      'quantityThousandths','1000','unitPriceCents','700')))))->>'code','sale_recorded',
  '700-cent digital transaction is written separately from physical inventory sales');
reset role;

set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
select is(public.owner_record_operating_expense_v1(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f800000',8),8,
  'expense.record',1,jsonb_build_object('expenseId','4f850000-0000-4000-8000-000000000001','categoryCode','utilities',
  'description','Integrated scenario expense','amountCents','300','paymentSource','non_till')))->>'code',
  'expense_recorded','300-cent operating expense posts through canonical expense writer');
reset role;
set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
select is(public.owner_correct_expense_v1(pg_temp.s4f_correction_env(pg_temp.s4f_uid('4f860000',1),30,
  '4f850000-0000-4000-8000-000000000001','100'))->>'code','expense_corrected',
  'Owner correction reduces the accepted 300-cent expense to 100 cents with source attribution');
select is(public.inventory_write_off(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f800000',6),6,
  'inventory.write_off',1,jsonb_build_object('writeOffId','4f870000-0000-4000-8000-000000000001',
  'lines',jsonb_build_array(jsonb_build_object('lineId','4f871000-0000-4000-8000-000000000001',
  'productId','4f500000-0000-4000-8000-000000000001','quantityThousandths','1000','reasonCode','damaged')))))->>'code',
  'write_off_recorded','one known-cost unit is consumed through canonical inventory loss writer');
reset role;

-- Test-only gate/activation records stay within this transaction and enable the
-- accepted v2 physical count/close lifecycle for this synthetic session.
insert into public.closing_regime_activation_gate(id,enabled_by,capability_version)
values(true,'4f100000-0000-4000-8000-000000000001','sprint4f-rollback-integrated-oracle');
select set_config('avyl.closing_regime_activation','trusted',true);
insert into public.closing_regime_activations(shop_id,activated_by,capability_version,boundary_session_id,boundary_history_seq)
select '4f000000-0000-4000-8000-000000000001','4f100000-0000-4000-8000-000000000001',
  'sprint4f-rollback-integrated-oracle','4f400000-0000-4000-8000-000000000002',max(seq)
from public.shop_session_state_history where session_id='4f400000-0000-4000-8000-000000000002';
select set_config('avyl.stock_count_write','trusted',true);
insert into public.stock_count_regime_activations(shop_id,boundary_session_id,boundary_history_seq,activated_by)
select '4f000000-0000-4000-8000-000000000001','4f400000-0000-4000-8000-000000000002',max(seq),
  '4f100000-0000-4000-8000-000000000001'
from public.shop_session_state_history where session_id='4f400000-0000-4000-8000-000000000002';
select set_config('avyl.stock_count_write','untrusted',true);
select set_config('avyl.closing_regime_activation','untrusted',true);

-- Request -> Owner approval -> physical handover is the canonical custody lifecycle.
set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000002');
select is(public.cash_deposit_command(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000002',pg_temp.s4f_uid('4f810000',4),4,
  'cash_deposit.request',1,jsonb_build_object('requestId','4f880000-0000-4000-8000-000000000001','amountCents','500')))->>'code',
  'deposit_requested','Worker requests 500-cent physical handover');
reset role;
set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
select lives_ok($$select public.set_cash_policy('4f000000-0000-4000-8000-000000000001',
  '4f893000-0000-4000-8000-000000000001','10000',array[1,2,3,4,5]::smallint[])$$,
  'Owner configures an explicit cash custody policy');
select is(public.cash_deposit_command(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000001',pg_temp.s4f_uid('4f800000',7),7,
  'cash_deposit.decision',1,jsonb_build_object('requestId','4f880000-0000-4000-8000-000000000001',
  'decision','approve','amountCents','500','custodianUserId','4f100000-0000-4000-8000-000000000002')))->>'code',
  'deposit_decision_recorded','Owner approves exact named custodian and amount');
reset role;
set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000002');
select is(public.bank_deposit_record(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000002',pg_temp.s4f_uid('4f810000',5),5,
  'bank_deposit.record',2,jsonb_build_object('depositId','4f881000-0000-4000-8000-000000000001',
  'requestId','4f880000-0000-4000-8000-000000000001','custodianUserId','4f100000-0000-4000-8000-000000000002',
  'amountCents','500')))->>'code','cash_handed_over','custodian completes the exact approved cash handover');
reset role;

set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing_v2('4f400000-0000-4000-8000-000000000002',3)$$,
  'integrated session enters canonical closing before physical counts');
reset role;
set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000002');
create temporary table s4f_stock_context on commit drop as
select public.list_count_scope('4f000000-0000-4000-8000-000000000001','4f400000-0000-4000-8000-000000000002') result;
select is(public.stock_count_submit(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000002',pg_temp.s4f_uid('4f810000',8),8,
  'stock.count_submit',1,jsonb_build_object('countId','4f890000-0000-4000-8000-000000000001',
  'closingAttemptSeq',((select result->'blindContext' from s4f_stock_context)->>'closingAttemptSeq')::integer,
  'blindContext',(select result->'blindContext' from s4f_stock_context),'localUnsyncedPhysicalCount',0,
  'lines',jsonb_build_array(jsonb_build_object('productId','4f500000-0000-4000-8000-000000000001',
  'unitCode','each','entryMarker','entered','countedQuantityThousandths','6000')))))->>'code',
  'stock_count_recorded','physical stock count records six units after three sales and one-unit loss');
create temporary table s4f_cash_context on commit drop as
select public.get_cash_count_context('4f000000-0000-4000-8000-000000000001','4f400000-0000-4000-8000-000000000002') result;
select is(public.cash_count(pg_temp.s4f_env('4f100000-0000-4000-8000-000000000002',pg_temp.s4f_uid('4f810000',7),7,
  'cash.count',2,jsonb_build_object('countId','4f891000-0000-4000-8000-000000000001','countedCents','5650',
  'blindContext',(select result from s4f_cash_context),'localPhysicalOperationAttestation',
  jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))))->>'code',
  'cash_counted','physical cash count is 5650 cents after opening float, receipts, refund and handover');
reset role;
set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session_v2('4f400000-0000-4000-8000-000000000002',3,
  '4f892000-0000-4000-8000-000000000001','{"countId":"4f891000-0000-4000-8000-000000000001"}'::jsonb)$$,
  'Owner closes the source scenario through canonical v2 close');
reset role;

-- Independent oracle from canonical source records. No reader algorithm is used
-- to calculate expected amounts; both readers consume the same scenario/date.
create temporary table s4f_source_oracle on commit drop as
select
  (select sum(l.line_total_cents)::bigint from public.sales s join public.sale_lines l
    on l.shop_id=s.shop_id and l.sale_id=s.id where s.shop_id='4f000000-0000-4000-8000-000000000001'
      and s.shop_session_id='4f400000-0000-4000-8000-000000000002' and l.product_kind='physical') physical_gross_cents,
  (select sum(a.refund_value_cents)::bigint from private.sale_refund_authorizations a
    where a.shop_id='4f000000-0000-4000-8000-000000000001' and a.current_state='completed') completed_refunds_cents,
  (select count(*)::integer from private.sale_refund_authorizations a
    where a.shop_id='4f000000-0000-4000-8000-000000000001' and a.current_state='authorized') pending_refund_count,
  (select sum(l.line_total_cents)::bigint from public.sales s join public.sale_lines l
    on l.shop_id=s.shop_id and l.sale_id=s.id where s.shop_id='4f000000-0000-4000-8000-000000000001'
      and l.product_kind='digital_service') digital_gross_cents,
  (select -sum(e.value_minor_numerator/e.value_minor_denominator)::bigint
    from public.inventory_movements m join private.inventory_cost_entries e
      on e.shop_id=m.shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement'
    where m.shop_id='4f000000-0000-4000-8000-000000000001' and m.movement_type='sale'
      and m.product_kind='physical') physical_cogs_cents,
  (select sum(e.amount_cents)::bigint from public.expenses e
    where e.shop_id='4f000000-0000-4000-8000-000000000001') expense_original_cents,
  (select sum(c.amount_delta_cents)::bigint from public.owner_expense_corrections c
    where c.shop_id='4f000000-0000-4000-8000-000000000001') expense_correction_delta_cents,
  (select sum(o.original_cents)::bigint from public.credit_obligations o
    where o.shop_id='4f000000-0000-4000-8000-000000000001' and o.sale_id='4f700000-0000-4000-8000-000000000003') receivable_created_cents,
  (select sum(r.amount_cents)::bigint from public.credit_repayments r
    where r.shop_id='4f000000-0000-4000-8000-000000000001') repayments_cents,
  (select sum(m.amount_cents)::bigint from public.cash_movements m
    where m.shop_id='4f000000-0000-4000-8000-000000000001' and m.direction='in') cash_receipts_cents,
  (select sum(m.amount_cents)::bigint from public.cash_movements m
    where m.shop_id='4f000000-0000-4000-8000-000000000001' and m.direction='out') cash_outflows_cents,
  (select sum(m.quantity_delta)::numeric from public.inventory_movements m
    where m.shop_id='4f000000-0000-4000-8000-000000000001' and m.product_kind='physical') inventory_quantity_thousandths,
  private.cost_round_half_even(
    coalesce((select sum(d.value_subminor) from private.inventory_costing_opening_declarations d
      where d.shop_id='4f000000-0000-4000-8000-000000000001'),0)
    +coalesce((select sum(e.value_minor_numerator*1000000/e.value_minor_denominator)
      from private.inventory_cost_entries e where e.shop_id='4f000000-0000-4000-8000-000000000001'
        and e.entry_purpose in ('inventory_movement','cost_adjustment')),0),1000000) known_inventory_cents,
  (select c.counted_cents::bigint from public.cash_counts c
    where c.shop_id='4f000000-0000-4000-8000-000000000001'
      and c.shop_session_id='4f400000-0000-4000-8000-000000000002'
    order by c.recorded_at desc limit 1) cash_counted_cents;

select is((select physical_gross_cents from s4f_source_oracle),3000::bigint,
  'independent source facts identify three physical sales totaling exactly 3000 cents');
select is((select completed_refunds_cents from s4f_source_oracle),250::bigint,
  'independent refund ledger identifies one completed 250-cent refund');
select is((select pending_refund_count from s4f_source_oracle),1,
  'authorized pending refund remains distinct from completed refunds');
select is((select physical_cogs_cents from s4f_source_oracle),1800::bigint,
  'physical movement cost facts identify 1800 cents of accepted sale COGS');
select is((select expense_original_cents+expense_correction_delta_cents from s4f_source_oracle),100::bigint,
  'expense source plus append-only correction nets to 100 cents once');
select is((select receivable_created_cents-repayments_cents from s4f_source_oracle),600::bigint,
  'credit obligation less repayment source facts leaves 600 cents outstanding');
select is((select cash_receipts_cents from s4f_source_oracle),1400::bigint,
  'cash movement facts include the physical cash sale and repayment exactly once');
select is((select cash_outflows_cents from s4f_source_oracle),750::bigint,
  'cash movement facts include the completed refund and custody handover exactly once');
select is((select inventory_quantity_thousandths from s4f_source_oracle),6::numeric,
  'inventory movement facts leave six units after three sales and one loss');
select is((select known_inventory_cents from s4f_source_oracle),3600::numeric,
  'known opening cost less accepted sale and loss movements leaves 3600 cents');
select is((select cash_counted_cents from s4f_source_oracle),5650::bigint,
  'canonical closing count records 5650 physical cash cents');

grant select on s4f_source_oracle to authenticated;
set local role authenticated;
select pg_temp.s4f_act('4f100000-0000-4000-8000-000000000001');
create temporary table s4f_integrated_readers on commit drop as
select public.owner_financial_performance_v1('4f000000-0000-4000-8000-000000000001',
    (select business_date from s4f_business_day),(select tomorrow from s4f_business_day)) performance,
  public.owner_financial_position_v1('4f000000-0000-4000-8000-000000000001',
    (select business_date from s4f_business_day)) position;
select is((select performance->'revenue'->>'physicalNetRecognizedSalesCents' from s4f_integrated_readers),
  '2750','4B reader reconciles physical sale principal less completed refund principal');
select is((select performance->'physicalCogs'->>'amountCents' from s4f_integrated_readers),
  (select physical_cogs_cents::text from s4f_source_oracle),'4B COGS agrees with independent movement-cost oracle');
select is((select performance->'physicalCogs'->>'grossProfitCents' from s4f_integrated_readers),
  '950','4B gross profit is recognized physical sales less known movement COGS');
select is((select performance->'operatingExpenses'->>'totalCents' from s4f_integrated_readers),
  '100','4B applies the expense correction exactly once');
select is((select performance->'revenue'->>'digitalTransactionValueCents' from s4f_integrated_readers),
  '700','4B reports digital transaction value separately');
select is((select position->'cash'->>'recordedReceiptsCents' from s4f_integrated_readers),
  (select cash_receipts_cents::text from s4f_source_oracle),'4C receipts agree with independent cash movement rows');
select is((select position->'cash'->>'recordedOutflowsCents' from s4f_integrated_readers),
  (select cash_outflows_cents::text from s4f_source_oracle),'4C outflows include refund and custody handover without erasing receipts');
select is((select position->'cash'->>'physicalCashOnHandCents' from s4f_integrated_readers),
  (select cash_counted_cents::text from s4f_source_oracle),'4C displays the verified physical count separately from sales');
select is((select position->'customerReceivables'->>'outstandingCents' from s4f_integrated_readers),
  (select (receivable_created_cents-repayments_cents)::text from s4f_source_oracle),'4C receivable agrees with credit sale less repayment');
select is((select position->'inventory'->>'carryingValueCents' from s4f_integrated_readers),
  (select known_inventory_cents::text from s4f_source_oracle),'4C inventory carrying value agrees with source cost movements');
select is((select position->'recordedObligations'->>'classification' from s4f_integrated_readers),
  'UNAVAILABLE','unsupported obligations remain unavailable');
select is((select performance->'collections'->>'creditRepaymentsCollectedCents' from s4f_integrated_readers),
  '400','repayment is reported as a collection rather than new sales');
reset role;
select * from finish();
rollback;
