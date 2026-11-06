begin;
select no_plan();

-- Historical reader-contract fixture. The session starts at 23:30 Johannesburg
-- time on its stored business date. Canonical sale, deposit, handover, count,
-- close and review writers run after midnight; this does not test live clock
-- control in the session-opening writer.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('4d100000-0000-4000-8000-000000000001','authenticated','authenticated','s4c-cash-owner@example.test','',now(),'{}','{}'),
 ('4d100000-0000-4000-8000-000000000002','authenticated','authenticated','s4c-cash-worker@example.test','',now(),'{}','{}'),
 ('4d100000-0000-4000-8000-000000000003','authenticated','authenticated','s4c-custodian@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('4d000000-0000-4000-8000-000000000001','Sprint 4C custody and midnight');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('4d200000-0000-4000-8000-000000000001','4d000000-0000-4000-8000-000000000001','4d100000-0000-4000-8000-000000000001','owner'),
 ('4d200000-0000-4000-8000-000000000002','4d000000-0000-4000-8000-000000000001','4d100000-0000-4000-8000-000000000002','worker'),
 ('4d200000-0000-4000-8000-000000000003','4d000000-0000-4000-8000-000000000001','4d100000-0000-4000-8000-000000000003','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('4d000000-0000-4000-8000-000000000001','4d300000-0000-4000-8000-000000000001','4d100000-0000-4000-8000-000000000001'),
 ('4d000000-0000-4000-8000-000000000001','4d300000-0000-4000-8000-000000000002','4d100000-0000-4000-8000-000000000002'),
 ('4d000000-0000-4000-8000-000000000001','4d300000-0000-4000-8000-000000000003','4d100000-0000-4000-8000-000000000003');
create function pg_temp.s4c_cash_actor(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true)
$$;
create function pg_temp.s4c_cash_env(actor uuid,n integer,op_type text,payload jsonb,payload_version integer default 1)
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',('4d800000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
   'operationType',op_type,'payloadVersion',case when op_type='sale.create' then 2 else payload_version end,
   'shopId','4d000000-0000-4000-8000-000000000001',
   'actorId',actor,'actorMembershipId',(select m.id from public.shop_memberships m
    where m.shop_id='4d000000-0000-4000-8000-000000000001' and m.user_id=actor),
   'deviceId',case actor when '4d100000-0000-4000-8000-000000000001'::uuid then '4d300000-0000-4000-8000-000000000001'::uuid
    when '4d100000-0000-4000-8000-000000000002'::uuid then '4d300000-0000-4000-8000-000000000002'::uuid
    else '4d300000-0000-4000-8000-000000000003'::uuid end,
   'localSequence',n,'shopSessionId','4d400000-0000-4000-8000-000000000001',
   'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;

select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
select '4d400000-0000-4000-8000-000000000001','4d000000-0000-4000-8000-000000000001','open',
  ((private.johannesburg_date(statement_timestamp())-1)::timestamp+interval '23 hours 30 minutes') at time zone 'Africa/Johannesburg',
  '4d100000-0000-4000-8000-000000000001',private.johannesburg_date(statement_timestamp())-1;
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
select '4d400000-0000-4000-8000-000000000001','4d000000-0000-4000-8000-000000000001',1,null,'open',
  '4d100000-0000-4000-8000-000000000001','owner',
  ((private.johannesburg_date(statement_timestamp())-1)::timestamp+interval '23 hours 30 minutes') at time zone 'Africa/Johannesburg';
select set_config('avyl.session_lifecycle','untrusted',true);
-- Rollback-only historical deployment fixture. The local baseline has no
-- global close-regime gate; populate the existing protected activation records
-- through their established trusted fixture guard so canonical v2 count/close
-- writers are available without adding an approval mechanism.
insert into public.closing_regime_activation_gate(id,enabled_by,capability_version)
values(true,'4d100000-0000-4000-8000-000000000001','sprint4c-rollback-historical-reader');
select set_config('avyl.closing_regime_activation','trusted',true);
insert into public.closing_regime_activations(shop_id,activated_by,capability_version,boundary_session_id,boundary_history_seq)
values('4d000000-0000-4000-8000-000000000001','4d100000-0000-4000-8000-000000000001',
  'sprint4c-rollback-historical-reader','4d400000-0000-4000-8000-000000000001',1);
select set_config('avyl.stock_count_write','trusted',true);
insert into public.stock_count_regime_activations(shop_id,boundary_session_id,boundary_history_seq,activated_by)
values('4d000000-0000-4000-8000-000000000001','4d400000-0000-4000-8000-000000000001',1,
  '4d100000-0000-4000-8000-000000000001');
select set_config('avyl.stock_count_write','untrusted',true);
select set_config('avyl.closing_regime_activation','untrusted',true);
create temporary table s4c_day on commit drop as
select business_date, business_date-1 prior_date, business_date+1 later_date
  from public.shop_sessions where id='4d400000-0000-4000-8000-000000000001';
grant select on s4c_day to authenticated;

set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000001');
select lives_ok($$select public.set_cash_policy('4d000000-0000-4000-8000-000000000001','4d500000-0000-4000-8000-000000000001','100000',array[1,2,3,4,5]::smallint[])$$,
  'Owner records the petty-cash target through the canonical policy writer');
select lives_ok($$select public.record_opening_cash_float('4d000000-0000-4000-8000-000000000001','4d600000-0000-4000-8000-000000000001','4d400000-0000-4000-8000-000000000001','100000')$$,
  'Owner records opening float through the accepted writer');
select lives_ok($$select public.activate_shop_session('4d400000-0000-4000-8000-000000000001')$$,
  'historical session activates through the canonical transition');
select lives_ok($$select public.create_product('4d700000-0000-4000-8000-000000000001','4d000000-0000-4000-8000-000000000001','Midnight cash sale','physical','each','fixed','4d710000-0000-4000-8000-000000000001',10000)$$,
  'cash test product uses the catalogue writer');
select is(public.inventory_opening_balance(pg_temp.s4c_cash_env('4d100000-0000-4000-8000-000000000001',1,
  'inventory.opening_balance',jsonb_build_object('openingId','4d720000-0000-4000-8000-000000000001',
    'lines',jsonb_build_array(jsonb_build_object('lineId','4d730000-0000-4000-8000-000000000001',
      'productId','4d700000-0000-4000-8000-000000000001','quantityThousandths','1000')))))->>'code',
  'opening_recorded','one unit enters through the accepted inventory writer');
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000002');
select is(public.create_sale(pg_temp.s4c_cash_env('4d100000-0000-4000-8000-000000000002',2,'sale.create',jsonb_build_object(
  'saleId','4d740000-0000-4000-8000-000000000001','payments',jsonb_build_array(jsonb_build_object(
    'paymentId','4d750000-0000-4000-8000-000000000001','method','cash','amountCents','10000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId','4d760000-0000-4000-8000-000000000001',
    'productId','4d700000-0000-4000-8000-000000000001','pricingMode','fixed','quantityThousandths','1000',
    'priceId','4d710000-0000-4000-8000-000000000001','expectedLineTotalCents','10000')))))->>'code',
  'sale_recorded','cash receipt posts through the canonical sale writer after midnight');
reset role;

select is((select business_date from public.shop_sessions where id='4d400000-0000-4000-8000-000000000001'),
  (select business_date from s4c_day),'historical session retains its pre-midnight business date');
select ok((select opened_at at time zone 'Africa/Johannesburg' < business_date::timestamp+interval '24 hours'
  from public.shop_sessions where id='4d400000-0000-4000-8000-000000000001'),
  'fixture session opens at 23:30 Johannesburg before midnight');
select ok((select (recorded_at at time zone 'Africa/Johannesburg')::date>business_date
  from public.cash_movements m join public.shop_sessions s on s.id=m.shop_session_id and s.shop_id=m.shop_id
  where m.sale_payment_id='4d750000-0000-4000-8000-000000000001'),
  'cash event timestamp is on the later calendar date while its session business date is earlier');

set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000001');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select prior_date from s4c_day))->'cash'->>'recordedReceiptsCents','0',
  'as-of cutoff before the opening business date excludes the later cash event');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select business_date from s4c_day))->'cash'->>'recordedReceiptsCents','10000',
  'cash movement after midnight is attributed once to the opening session business date');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select later_date from s4c_day))->'cash'->>'recordedReceiptsCents','10000',
  'later calendar-date report does not double count the same session cash receipt');
reset role;

-- Request and approve a 10,000-cent handover, then execute the accepted
-- physical custody transition. It creates an outflow movement but does not
-- create a second receipt.
set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000002');
select is(public.cash_deposit_command(pg_temp.s4c_cash_env('4d100000-0000-4000-8000-000000000002',3,
  'cash_deposit.request',jsonb_build_object('requestId','4d770000-0000-4000-8000-000000000001','amountCents','10000')))->>'code',
  'deposit_requested','worker creates canonical deposit request');
reset role;
set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000001');
select is(public.cash_deposit_command(pg_temp.s4c_cash_env('4d100000-0000-4000-8000-000000000001',4,
  'cash_deposit.decision',jsonb_build_object('requestId','4d770000-0000-4000-8000-000000000001',
    'decision','approve','amountCents','10000','custodianUserId','4d100000-0000-4000-8000-000000000003')))->>'code',
  'deposit_decision_recorded','Owner approves named custodian through canonical lifecycle');
reset role;
set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000002');
select is(public.bank_deposit_record(pg_temp.s4c_cash_env('4d100000-0000-4000-8000-000000000002',5,
  'bank_deposit.record',jsonb_build_object('depositId','4d780000-0000-4000-8000-000000000001',
    'requestId','4d770000-0000-4000-8000-000000000001','custodianUserId','4d100000-0000-4000-8000-000000000003',
    'amountCents','10000'),2))->>'code','cash_handed_over',
  'Worker completes exact approved custody handover through canonical writer');
reset role;
set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing_v2('4d400000-0000-4000-8000-000000000001',3)$$,
  'session enters canonical closing');
reset role;
set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000002');
create temporary table s4c_stock_context on commit drop as
select public.list_count_scope('4d000000-0000-4000-8000-000000000001','4d400000-0000-4000-8000-000000000001') result;
select is(public.stock_count_submit(pg_temp.s4c_cash_env('4d100000-0000-4000-8000-000000000002',6,
  'stock.count_submit',jsonb_build_object('countId','4d7b0000-0000-4000-8000-000000000001',
    'closingAttemptSeq',((select result->'blindContext' from s4c_stock_context)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from s4c_stock_context),'localUnsyncedPhysicalCount',0,
    'lines',jsonb_build_array(jsonb_build_object('productId','4d700000-0000-4000-8000-000000000001',
      'unitCode','each','entryMarker','zero_confirmed','countedQuantityThousandths','0')))))->>'code',
  'stock_count_recorded','Worker records the canonical physical stock count');
create temporary table s4c_cash_context on commit drop as
select public.get_cash_count_context('4d000000-0000-4000-8000-000000000001','4d400000-0000-4000-8000-000000000001') result;
select is(public.cash_count(pg_temp.s4c_cash_env('4d100000-0000-4000-8000-000000000002',7,'cash.count',jsonb_build_object(
  'countId','4d790000-0000-4000-8000-000000000001','countedCents','99800',
  'blindContext',(select result from s4c_cash_context),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,
    'needsAttention',0,'rejected',0,'localRecovery',0)),2))->>'code','cash_counted',
  'Worker records the physical count of 99,800 cents after midnight');
reset role;
set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session_v2('4d400000-0000-4000-8000-000000000001',3,
  '4d7c0000-0000-4000-8000-000000000001','{"countId":"4d790000-0000-4000-8000-000000000001"}'::jsonb)$$,
  'Owner closes the count-bearing session through the canonical v2 lifecycle');
reset role;
select s.state,cl.mode,cl.cash_status,cl.cash_count_id,c.recorded_at,c.expected_cents,c.counted_cents
from public.shop_sessions s left join public.shop_session_closes cl on cl.shop_id=s.shop_id and cl.session_id=s.id
left join public.cash_counts c on c.shop_id=cl.shop_id and c.id=cl.cash_count_id
where s.id='4d400000-0000-4000-8000-000000000001';

create temporary table s4c_cash_oracle on commit drop as
select (select sum(m.amount_cents)::text from public.cash_movements m join public.shop_sessions s
  on s.shop_id=m.shop_id and s.id=m.shop_session_id where m.shop_id='4d000000-0000-4000-8000-000000000001'
  and s.business_date<=(select business_date from s4c_day) and m.direction='in') receipts,
 (select sum(m.amount_cents)::text from public.cash_movements m join public.shop_sessions s
  on s.shop_id=m.shop_id and s.id=m.shop_session_id where m.shop_id='4d000000-0000-4000-8000-000000000001'
  and s.business_date<=(select business_date from s4c_day) and m.direction='out') outflows,
 (select c.counted_cents::text from public.cash_counts c where c.shop_id='4d000000-0000-4000-8000-000000000001') counted,
 (select c.expected_cents::text from public.cash_counts c where c.shop_id='4d000000-0000-4000-8000-000000000001') expected,
 (select c.variance_cents::text from public.cash_counts c where c.shop_id='4d000000-0000-4000-8000-000000000001') variance;
grant select on s4c_cash_oracle to authenticated;
set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000001');
select is((select receipts from s4c_cash_oracle),'10000','independent movement oracle counts one receipt');
select is((select outflows from s4c_cash_oracle),'10000','independent movement oracle counts handover outflow once');
select is((select expected from s4c_cash_oracle),'100000','independent count basis is opening float plus net movement');
select is((select variance from s4c_cash_oracle),'-200','independent count oracle records the 200-cent difference');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select business_date from s4c_day))->'cash'->>'recordedReceiptsCents',(select receipts from s4c_cash_oracle),
  'reader movement receipts agree with independent source oracle');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select business_date from s4c_day))->'cash'->>'recordedOutflowsCents',(select outflows from s4c_cash_oracle),
  'reader cash outflows agree with independent source oracle');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select business_date from s4c_day))->'cash'->>'physicalCashOnHandCents',null,
  'a physical count recorded after the historical cutoff is not presented as as-of cash');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select later_date from s4c_day))->'cash'->>'physicalCashOnHandCents',(select counted from s4c_cash_oracle),
  'later as-of date includes the actual physical count');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select later_date from s4c_day))->'cash'->>'verifiedCountVarianceCents',(select variance from s4c_cash_oracle),
  'later as-of date reports the exact physical difference');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select later_date from s4c_day))->'cash'->>'classification','INCOMPLETE',
  'unreviewed nonzero physical variance remains incomplete');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select later_date from s4c_day))->'cash'->>'handedOverToCustodyCents','10000',
  'later as-of date separately reports the custody handover');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select later_date from s4c_day))->'cash'->>'recordedReceiptsCents','10000',
  'handover does not erase or duplicate the original cash receipt');
reset role;

set local role authenticated;
select pg_temp.s4c_cash_actor('4d100000-0000-4000-8000-000000000001');
select is(public.review_cash_variance('4d000000-0000-4000-8000-000000000001','4d400000-0000-4000-8000-000000000001',
  (select max(seq) from public.shop_session_state_history where session_id='4d400000-0000-4000-8000-000000000001' and to_state='closing'),
  '4d790000-0000-4000-8000-000000000001','REVIEWED','Sprint 4C variance review',0,'4d7a0000-0000-4000-8000-000000000001')->>'code',
  'accepted','Owner reviews the count difference through canonical variance review');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select later_date from s4c_day))->'cash'->>'verifiedCountReviewStatus','CLOSED',
  'reviewed count is classified closed for a date after the review event');
select is(public.owner_financial_position_v1('4d000000-0000-4000-8000-000000000001',
  (select later_date from s4c_day))->'cash'->>'classification','CONFIRMED',
  'cash position confirms after the nonzero variance is reviewed');

select * from finish();
rollback;
