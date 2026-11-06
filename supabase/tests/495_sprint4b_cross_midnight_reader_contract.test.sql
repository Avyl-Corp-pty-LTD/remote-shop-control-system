begin;
select no_plan();

-- Historical reader-contract fixture, not a canonical session-creation E2E:
-- open_shop_session() intentionally uses clock_timestamp() and has no accepted
-- clock-injection contract. This rollback-only fixture seeds one historical
-- OPEN session under the same lifecycle guard, then uses canonical session
-- activation, catalogue, inventory, sale, and close writers at real wall time.
-- The historical timestamp exists only inside this test transaction.

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,
  raw_app_meta_data,raw_user_meta_data)
values ('49510000-0000-4000-8000-000000000001','authenticated','authenticated',
  's4b-cross-midnight@example.test','',statement_timestamp(),'{}','{}');
insert into public.shops(id,name)
values ('49500000-0000-4000-8000-000000000001','Sprint 4B cross-midnight reader contract');
insert into public.shop_memberships(shop_id,user_id,role)
values ('49500000-0000-4000-8000-000000000001','49510000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by)
values ('49500000-0000-4000-8000-000000000001','49530000-0000-4000-8000-000000000001',
  '49510000-0000-4000-8000-000000000001');

create temporary table s4b_cross_midnight_dates on commit drop as
select local_today,
  local_today - 1 as session_business_date,
  (((local_today - 1)::timestamp + time '23:30') at time zone 'Africa/Johannesburg') as opened_at
from (select (clock_timestamp() at time zone 'Africa/Johannesburg')::date local_today) d;
select ok((select opened_at < (local_today::timestamp at time zone 'Africa/Johannesburg')
    and session_business_date + 1 = local_today from s4b_cross_midnight_dates),
  'historical fixture opens at 23:30 Johannesburg time and crosses into the current local date');

select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
select '49520000-0000-4000-8000-000000000001','49500000-0000-4000-8000-000000000001',
  'open',opened_at,'49510000-0000-4000-8000-000000000001',session_business_date
from s4b_cross_midnight_dates;
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
select '49520000-0000-4000-8000-000000000001','49500000-0000-4000-8000-000000000001',1,
  null,'open','49510000-0000-4000-8000-000000000001','owner',opened_at
from s4b_cross_midnight_dates;
select set_config('avyl.session_lifecycle','untrusted',true);

create function pg_temp.s4b_cross_env(n integer,operation_type text,payload jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,
    'operationId',('49580000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
    'operationType',operation_type,'payloadVersion',case when operation_type='sale.create' then 2 else 1 end,
    'shopId','49500000-0000-4000-8000-000000000001',
    'actorId','49510000-0000-4000-8000-000000000001',
    'actorMembershipId',(select id from public.shop_memberships where shop_id='49500000-0000-4000-8000-000000000001'
      and user_id='49510000-0000-4000-8000-000000000001'),
    'deviceId','49530000-0000-4000-8000-000000000001','localSequence',n,
    'shopSessionId','49520000-0000-4000-8000-000000000001',
    'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',payload)
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','49510000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims',
  '{"sub":"49510000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.activate_shop_session('49520000-0000-4000-8000-000000000001')$$,
  'canonical activation transitions the historical fixture session');
select lives_ok($$select public.create_product('49540000-0000-4000-8000-000000000001',
  '49500000-0000-4000-8000-000000000001','Cross-midnight physical item','physical','each','fixed',
  '49550000-0000-4000-8000-000000000001',1000)$$,
  'canonical catalogue writer creates the sale product');
select is(public.inventory_opening_balance(pg_temp.s4b_cross_env(1,'inventory.opening_balance',jsonb_build_object(
  'openingId','49570000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','49590000-0000-4000-8000-000000000001','productId','49540000-0000-4000-8000-000000000001',
    'quantityThousandths','1000')))))->>'code','opening_recorded',
  'canonical inventory writer creates available stock');
select is(public.create_sale(pg_temp.s4b_cross_env(2,'sale.create',jsonb_build_object(
  'saleId','495a0000-0000-4000-8000-000000000001',
  'payments',jsonb_build_array(jsonb_build_object('paymentId','495b0000-0000-4000-8000-000000000001',
    'method','card','amountCents','1000','terminalApproved',true)),
  'lines',jsonb_build_array(jsonb_build_object('lineId','495c0000-0000-4000-8000-000000000001',
    'productId','49540000-0000-4000-8000-000000000001','pricingMode','fixed','quantityThousandths','1000',
    'priceId','49550000-0000-4000-8000-000000000001','expectedLineTotalCents','1000')))))->>'code',
  'sale_recorded','canonical sale writer records the event after the session opening date');
select lives_ok($$select public.begin_shop_closing('49520000-0000-4000-8000-000000000001')$$,
  'canonical close lifecycle begins');
select lives_ok($$select public.close_shop_session('49520000-0000-4000-8000-000000000001')$$,
  'canonical close lifecycle closes after the opening-date midnight');

reset role;
create temporary table s4b_cross_midnight_source on commit drop as
select s.business_date session_date,
  (x.recorded_at at time zone 'Africa/Johannesburg')::date event_local_date,
  sum(l.line_total_cents)::text sale_cents,
  min(x.recorded_at) recorded_at,
  (array_agg(x.shop_session_id))[1] session_id
from public.sales x
join public.sale_lines l on l.shop_id=x.shop_id and l.sale_id=x.id
join public.shop_sessions s on s.id=x.shop_session_id and s.shop_id=x.shop_id
where x.shop_id='49500000-0000-4000-8000-000000000001'
group by s.business_date,(x.recorded_at at time zone 'Africa/Johannesburg')::date;
select jsonb_build_object('kind','SPRINT4B_CROSS_MIDNIGHT_SOURCE_FACTS',
  'sessionOpenedAt',(select opened_at from s4b_cross_midnight_dates),
  'sessionBusinessDate',(select session_business_date from s4b_cross_midnight_dates),
  'eventLocalDate',(select event_local_date from s4b_cross_midnight_source),
  'eventRecordedAt',(select recorded_at from s4b_cross_midnight_source),
  'saleCents',(select sale_cents from s4b_cross_midnight_source));
select is((select sale_cents from s4b_cross_midnight_source),'1000',
  'independent source-table oracle derives the canonical sale principal');
select ok((select session_date < event_local_date and session_id='49520000-0000-4000-8000-000000000001'
  from s4b_cross_midnight_source),'source facts prove an after-midnight canonical sale belongs to the prior opening-date session');

grant select on s4b_cross_midnight_source,s4b_cross_midnight_dates to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub','49510000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims',
  '{"sub":"49510000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
create temporary table s4b_cross_midnight_reader on commit drop as
select 'opening_date'::text report_kind,
  public.owner_financial_performance_v1('49500000-0000-4000-8000-000000000001',
    d.session_business_date,d.session_business_date+1) report
from s4b_cross_midnight_dates d
union all
select 'event_date',public.owner_financial_performance_v1('49500000-0000-4000-8000-000000000001',
    d.local_today,d.local_today+1)
from s4b_cross_midnight_dates d;
select is((select report->'revenue'->>'physicalNetRecognizedSalesCents'
    from s4b_cross_midnight_reader where report_kind='opening_date'),'1000',
  'financial reader attributes the sale to the session opening business date');
select is((select report->'revenue'->>'physicalNetRecognizedSalesCents'
    from s4b_cross_midnight_reader where report_kind='event_date'),'0',
  'financial reader excludes the event from the following date without a session there');
select is((select report->'period'->>'from' from s4b_cross_midnight_reader where report_kind='opening_date'),
  (select session_business_date::text from s4b_cross_midnight_dates),
  'opening-date report retains its inclusive business-date boundary');

select * from finish();
rollback;
