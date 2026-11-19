begin;
select no_plan();

-- LUNA Worker Past Sales (migration 20261119120000). Every sale below is created through the
-- canonical writers (create_sale v2/v3, record_digital_sale) in this rollback-only transaction.
-- Two Workers sell in shop A; shop B has its own Worker and sale. The reader must show every shop-A
-- sale to an active shop-A Worker, nothing else to anyone else, and only the approved fields.

do $identity_test_keys$
begin
  if not exists(select 1 from vault.secrets where name='identity_enc_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_enc_v1','553 rollback-only test key');
  end if;
  if not exists(select 1 from vault.secrets where name='identity_blind_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_blind_v1','553 rollback-only test key');
  end if;
end
$identity_test_keys$;

-- Contract and privilege boundary.
select ok(to_regprocedure('public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)') is not null,
  'Worker sales history has the approved v1 signature');
select ok((select p.prosecdef and p.provolatile='s' and p.proowner='postgres'::regrole
    and p.proconfig @> array['search_path=""'] and p.proconfig @> array['statement_timeout=5s']
    from pg_proc p where p.oid='public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)'::regprocedure),
  'reader is STABLE (read-only), SECURITY DEFINER, postgres-owned, pinned search_path and bounded statement time');
select ok((select p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
    from pg_proc p where p.oid='public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)'::regprocedure)
  and not has_function_privilege('anon','public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)','EXECUTE')
  and not has_function_privilege('service_role','public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)','EXECUTE'),
  'only authenticated may execute; no PUBLIC, anon or service_role grant');
select ok(position('owner_sale_detail' in pg_get_functiondef('public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)'::regprocedure))=0
  and position('require_owner_dashboard' in pg_get_functiondef('public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)'::regprocedure))=0,
  'reader does not reuse Owner sale-detail or Owner dashboard functions');
select ok(position('credit_customer_id is not null' in pg_get_functiondef('public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)'::regprocedure))>0
  and position('''customer' in lower(pg_get_functiondef('public.worker_sales_history_v1(uuid,jsonb,integer,jsonb)'::regprocedure)))=0,
  'credit presence is derived from the canonical sale column and no customer field is emitted');
select ok(not has_table_privilege('anon','public.sales','select') and not has_table_privilege('anon','public.sale_lines','select')
  and not has_table_privilege('anon','public.sale_payments','select'),
  'anon still has no table read on sales, lines or payments');
select is((select count(*)::int from pg_policies where schemaname='public' and tablename in ('sales','sale_lines','sale_payments')
    and policyname ilike '%history%'),0,
  'no new sales, line or payment policy was added for the history reader');
select lives_ok($$select private.assert_refund_consumer_registry()$$,'refund consumer registry still complete');
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,'credit consumer manifest still exact');

-- Fixture identities.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('55300000-0000-4000-8000-000000000001','authenticated','authenticated','history-owner@example.test','',now(),'{}','{}'),
 ('55300000-0000-4000-8000-000000000002','authenticated','authenticated','history-worker-one@example.test','',now(),'{}','{}'),
 ('55300000-0000-4000-8000-000000000003','authenticated','authenticated','history-worker-two@example.test','',now(),'{}','{}'),
 ('55300000-0000-4000-8000-000000000004','authenticated','authenticated','history-revoked@example.test','',now(),'{}','{}'),
 ('55300000-0000-4000-8000-000000000005','authenticated','authenticated','history-other-owner@example.test','',now(),'{}','{}'),
 ('55300000-0000-4000-8000-000000000006','authenticated','authenticated','history-other-worker@example.test','',now(),'{}','{}'),
 ('55300000-0000-4000-8000-000000000007','authenticated','authenticated','history-stranger@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('55310000-0000-4000-8000-000000000001','History shop A'),
 ('55310000-0000-4000-8000-000000000002','History shop B');
insert into public.shop_memberships(id,shop_id,user_id,role,revoked_at) values
 ('55320000-0000-4000-8000-000000000001','55310000-0000-4000-8000-000000000001','55300000-0000-4000-8000-000000000001','owner',null),
 ('55320000-0000-4000-8000-000000000002','55310000-0000-4000-8000-000000000001','55300000-0000-4000-8000-000000000002','worker',null),
 ('55320000-0000-4000-8000-000000000003','55310000-0000-4000-8000-000000000001','55300000-0000-4000-8000-000000000003','worker',null),
 ('55320000-0000-4000-8000-000000000004','55310000-0000-4000-8000-000000000001','55300000-0000-4000-8000-000000000004','worker',null),
 ('55320000-0000-4000-8000-000000000005','55310000-0000-4000-8000-000000000002','55300000-0000-4000-8000-000000000005','owner',null),
 ('55320000-0000-4000-8000-000000000006','55310000-0000-4000-8000-000000000002','55300000-0000-4000-8000-000000000006','worker',null);
insert into public.devices(shop_id,id,first_seen_by) values
 ('55310000-0000-4000-8000-000000000001','55330000-0000-4000-8000-000000000001','55300000-0000-4000-8000-000000000001'),
 ('55310000-0000-4000-8000-000000000001','55330000-0000-4000-8000-000000000002','55300000-0000-4000-8000-000000000002'),
 ('55310000-0000-4000-8000-000000000001','55330000-0000-4000-8000-000000000003','55300000-0000-4000-8000-000000000003'),
 ('55310000-0000-4000-8000-000000000002','55330000-0000-4000-8000-000000000005','55300000-0000-4000-8000-000000000005'),
 ('55310000-0000-4000-8000-000000000002','55330000-0000-4000-8000-000000000006','55300000-0000-4000-8000-000000000006');

create function pg_temp.act(target_actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',target_actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',target_actor,'role','authenticated','aud','authenticated')::text,true)
$$;
-- Canonical operation envelope: device and membership follow the actor; sequence is per call.
create function pg_temp.env(target_shop uuid,target_session uuid,target_actor uuid,target_seq bigint,target_operation uuid,
  target_type text,target_version integer,target_payload jsonb)
returns jsonb language sql stable security definer as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',target_operation,'operationType',target_type,'payloadVersion',target_version,
    'shopId',target_shop,'actorId',target_actor,
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id=target_shop and m.user_id=target_actor),
    'deviceId',(select d.id from public.devices d where d.shop_id=target_shop and d.first_seen_by=target_actor),
    'localSequence',target_seq,'shopSessionId',target_session,
    'clientCreatedAt','2026-11-19T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',target_payload)
$$;
create function pg_temp.line(line_id uuid,product_id uuid,price_id uuid,qty text,total text) returns jsonb language sql immutable as $$
  select jsonb_build_object('lineId',line_id,'productId',product_id,'pricingMode','fixed','quantityThousandths',qty,
    'priceId',price_id,'expectedLineTotalCents',total)
$$;
create function pg_temp.history(target_shop uuid,target_filters jsonb default '{}'::jsonb,target_limit integer default 25,
  target_cursor jsonb default null) returns jsonb language sql stable as $$
  select public.worker_sales_history_v1(target_shop,target_filters,target_limit,target_cursor)
$$;
create function pg_temp.ids(result jsonb) returns uuid[] language sql immutable as $$
  select coalesce(array_agg((r->>'saleId')::uuid order by o),'{}'::uuid[]) from jsonb_array_elements(result->'rows') with ordinality x(r,o)
$$;
-- Walks every page with a fixed filter set and page size; returns the ordered sale ids and page count.
create function pg_temp.walk(target_shop uuid,target_filters jsonb,target_limit integer,out sale_ids uuid[],out pages integer)
language plpgsql as $$
declare page jsonb; cursor_value jsonb:=null;
begin
  sale_ids:='{}'; pages:=0;
  loop
    page:=public.worker_sales_history_v1(target_shop,target_filters,target_limit,cursor_value);
    pages:=pages+1;
    sale_ids:=sale_ids||pg_temp.ids(page);
    exit when not (page->>'hasMore')::boolean or pages>50;
    cursor_value:=page->'nextCursor';
  end loop;
end
$$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;
create temp table history_capture(label text primary key,result jsonb);
grant select,insert,update on history_capture to authenticated;

-- Shop A: credit customer, policies, session, products and opening stock (Owner).
set local role authenticated;
select pg_temp.act('55300000-0000-4000-8000-000000000001');
select public.register_customer('55310000-0000-4000-8000-000000000001','55340000-0000-4000-8000-000000000001',
  'Privatename','Privatesurname','0829990000','8001015009087',true);
select is(public.set_credit_policy('55310000-0000-4000-8000-000000000001','55350000-0000-4000-8000-000000000001','20000')->>'code',
  'credit_policy_set','Owner sets a bounded credit policy');
select public.set_customer_credit_access('55310000-0000-4000-8000-000000000001','55340000-0000-4000-8000-000000000001',
  '55350000-0000-4000-8000-000000000002',true,'10000',1);
select is(public.set_digital_sale_policy('55310000-0000-4000-8000-000000000001',true,'1000000',0)->>'code','policy_recorded',
  'Owner enables digital sales');
select lives_ok($$select public.open_shop_session('55360000-0000-4000-8000-000000000001','55310000-0000-4000-8000-000000000001')$$,
  'Owner opens shop A');
select lives_ok($$select public.record_opening_cash_float('55310000-0000-4000-8000-000000000001','55350000-0000-4000-8000-000000000003',
  '55360000-0000-4000-8000-000000000001','10000')$$,'Owner records the opening float');
select lives_ok($$select public.activate_shop_session('55360000-0000-4000-8000-000000000001')$$,'Owner starts trading');
select lives_ok($$select public.create_product('55370000-0000-4000-8000-000000000001','55310000-0000-4000-8000-000000000001',
  'Paraffin 1L','physical','each','fixed','55380000-0000-4000-8000-000000000001',2500)$$,'physical product Paraffin');
select lives_ok($$select public.create_product('55370000-0000-4000-8000-000000000002','55310000-0000-4000-8000-000000000001',
  'White Bread Loaf','physical','each','fixed','55380000-0000-4000-8000-000000000002',1500)$$,'physical product Bread');
select lives_ok($$select public.create_product('55370000-0000-4000-8000-000000000003','55310000-0000-4000-8000-000000000001',
  'Prepaid airtime','digital_service','each','entered_at_sale',null,null)$$,'digital product airtime');
select is(public.inventory_opening_balance(pg_temp.env('55310000-0000-4000-8000-000000000001','55360000-0000-4000-8000-000000000001',
  '55300000-0000-4000-8000-000000000001',1,'55390000-0000-4000-8000-000000000001','inventory.opening_balance',1,
  jsonb_build_object('openingId','553a0000-0000-4000-8000-000000000001','lines',jsonb_build_array(
    jsonb_build_object('lineId','553b0000-0000-4000-8000-000000000001','productId','55370000-0000-4000-8000-000000000001','quantityThousandths','20000'),
    jsonb_build_object('lineId','553b0000-0000-4000-8000-000000000002','productId','55370000-0000-4000-8000-000000000002','quantityThousandths','20000')))))->>'code',
  'opening_recorded','opening stock lets the physical sales record');

-- Six shop-A sales. Sale ids have distinct first eight characters for reference search.
-- S1 Worker 1 cash · S2 Worker 2 card · S3 Worker 1 credit · S4 Worker 2 cash+credit · S5 Worker 1 digital · S6 Worker 1 cash+card.
select pg_temp.act('55300000-0000-4000-8000-000000000002');
select is(public.create_sale(pg_temp.env('55310000-0000-4000-8000-000000000001','55360000-0000-4000-8000-000000000001',
  '55300000-0000-4000-8000-000000000002',1,'553c0000-0000-4000-8000-000000000001','sale.create',2,
  jsonb_build_object('saleId','a1110000-0000-4000-8000-000000000001',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','553d0000-0000-4000-8000-000000000001','method','cash','amountCents','2500')),
    'lines',jsonb_build_array(pg_temp.line('553e0000-0000-4000-8000-000000000001','55370000-0000-4000-8000-000000000001',
      '55380000-0000-4000-8000-000000000001','1000','2500')))))->>'code','sale_recorded','S1 Worker 1 cash sale');
select pg_temp.act('55300000-0000-4000-8000-000000000003');
select is(public.create_sale(pg_temp.env('55310000-0000-4000-8000-000000000001','55360000-0000-4000-8000-000000000001',
  '55300000-0000-4000-8000-000000000003',1,'553c0000-0000-4000-8000-000000000002','sale.create',2,
  jsonb_build_object('saleId','b2220000-0000-4000-8000-000000000002',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','553d0000-0000-4000-8000-000000000002','method','card','amountCents','3000','terminalApproved',true)),
    'lines',jsonb_build_array(pg_temp.line('553e0000-0000-4000-8000-000000000002','55370000-0000-4000-8000-000000000002',
      '55380000-0000-4000-8000-000000000002','2000','3000')))))->>'code','sale_recorded','S2 Worker 2 card sale');
select pg_temp.act('55300000-0000-4000-8000-000000000002');
insert into history_capture select 'reserve-s3',public.reserve_credit_sale_operation('55310000-0000-4000-8000-000000000001',
  '553f0000-0000-4000-8000-000000000003','sale.create',3);
select is(public.create_sale(pg_temp.env('55310000-0000-4000-8000-000000000001','55360000-0000-4000-8000-000000000001',
  '55300000-0000-4000-8000-000000000002',2,(select (result->>'operationId')::uuid from history_capture where label='reserve-s3'),'sale.create',3,
  jsonb_build_object('saleId','c3330000-0000-4000-8000-000000000003','customerId','55340000-0000-4000-8000-000000000001',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','553d0000-0000-4000-8000-000000000003','method','credit','amountCents','2500')),
    'lines',jsonb_build_array(pg_temp.line('553e0000-0000-4000-8000-000000000003','55370000-0000-4000-8000-000000000001',
      '55380000-0000-4000-8000-000000000001','1000','2500')))))->>'code','sale_recorded','S3 Worker 1 credit sale');
select pg_temp.act('55300000-0000-4000-8000-000000000003');
insert into history_capture select 'reserve-s4',public.reserve_credit_sale_operation('55310000-0000-4000-8000-000000000001',
  '553f0000-0000-4000-8000-000000000004','sale.create',3);
select is(public.create_sale(pg_temp.env('55310000-0000-4000-8000-000000000001','55360000-0000-4000-8000-000000000001',
  '55300000-0000-4000-8000-000000000003',2,(select (result->>'operationId')::uuid from history_capture where label='reserve-s4'),'sale.create',3,
  jsonb_build_object('saleId','d4440000-0000-4000-8000-000000000004','customerId','55340000-0000-4000-8000-000000000001',
    'payments',jsonb_build_array(
      jsonb_build_object('paymentId','553d0000-0000-4000-8000-000000000004','method','cash','amountCents','1000'),
      jsonb_build_object('paymentId','553d0000-0000-4000-8000-000000000005','method','credit','amountCents','3000')),
    'lines',jsonb_build_array(
      pg_temp.line('553e0000-0000-4000-8000-000000000004','55370000-0000-4000-8000-000000000001','55380000-0000-4000-8000-000000000001','1000','2500'),
      pg_temp.line('553e0000-0000-4000-8000-000000000005','55370000-0000-4000-8000-000000000002','55380000-0000-4000-8000-000000000002','1000','1500')))))->>'code',
  'sale_recorded','S4 Worker 2 mixed cash and credit sale');
select pg_temp.act('55300000-0000-4000-8000-000000000002');
select is(public.record_digital_sale(pg_temp.env('55310000-0000-4000-8000-000000000001','55360000-0000-4000-8000-000000000001',
  '55300000-0000-4000-8000-000000000002',3,'553c0000-0000-4000-8000-000000000005','sale.create',2,
  jsonb_build_object('saleId','e5550000-0000-4000-8000-000000000005',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','553d0000-0000-4000-8000-000000000006','method','cash','amountCents','1200')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','553e0000-0000-4000-8000-000000000006','productId','55370000-0000-4000-8000-000000000003',
      'pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','1200')))))->>'code','sale_recorded','S5 Worker 1 digital sale');
select is(public.create_sale(pg_temp.env('55310000-0000-4000-8000-000000000001','55360000-0000-4000-8000-000000000001',
  '55300000-0000-4000-8000-000000000002',4,'553c0000-0000-4000-8000-000000000006','sale.create',2,
  jsonb_build_object('saleId','f6660000-0000-4000-8000-000000000006',
    'payments',jsonb_build_array(
      jsonb_build_object('paymentId','553d0000-0000-4000-8000-000000000007','method','cash','amountCents','500'),
      jsonb_build_object('paymentId','553d0000-0000-4000-8000-000000000008','method','card','amountCents','1000','terminalApproved',true)),
    'lines',jsonb_build_array(pg_temp.line('553e0000-0000-4000-8000-000000000007','55370000-0000-4000-8000-000000000002',
      '55380000-0000-4000-8000-000000000002','1000','1500')))))->>'code','sale_recorded','S6 Worker 1 mixed cash and card sale');

-- Shop B: one Worker sale.
select pg_temp.act('55300000-0000-4000-8000-000000000005');
select lives_ok($$select public.open_shop_session('55360000-0000-4000-8000-000000000002','55310000-0000-4000-8000-000000000002')$$,'shop B opens');
select lives_ok($$select public.activate_shop_session('55360000-0000-4000-8000-000000000002')$$,'shop B trades');
select lives_ok($$select public.create_product('55370000-0000-4000-8000-000000000009','55310000-0000-4000-8000-000000000002',
  'Shop B candles','physical','each','fixed','55380000-0000-4000-8000-000000000009',900)$$,'shop B product');
select is(public.inventory_opening_balance(pg_temp.env('55310000-0000-4000-8000-000000000002','55360000-0000-4000-8000-000000000002',
  '55300000-0000-4000-8000-000000000005',1,'55390000-0000-4000-8000-000000000009','inventory.opening_balance',1,
  jsonb_build_object('openingId','553a0000-0000-4000-8000-000000000009','lines',jsonb_build_array(
    jsonb_build_object('lineId','553b0000-0000-4000-8000-000000000009','productId','55370000-0000-4000-8000-000000000009','quantityThousandths','5000')))))->>'code',
  'opening_recorded','shop B opening stock');
select pg_temp.act('55300000-0000-4000-8000-000000000006');
select is(public.create_sale(pg_temp.env('55310000-0000-4000-8000-000000000002','55360000-0000-4000-8000-000000000002',
  '55300000-0000-4000-8000-000000000006',1,'553c0000-0000-4000-8000-000000000009','sale.create',2,
  jsonb_build_object('saleId','99990000-0000-4000-8000-000000000009',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','553d0000-0000-4000-8000-000000000009','method','cash','amountCents','900')),
    'lines',jsonb_build_array(pg_temp.line('553e0000-0000-4000-8000-000000000009','55370000-0000-4000-8000-000000000009',
      '55380000-0000-4000-8000-000000000009','1000','900')))))->>'code','sale_recorded','shop B Worker sale');

-- Visibility: an active Worker sees every sale of their shop, including another Worker's.
select pg_temp.act('55300000-0000-4000-8000-000000000002');
insert into history_capture select 'w1-all',pg_temp.history('55310000-0000-4000-8000-000000000001');
select is((select jsonb_array_length(result->'rows') from history_capture where label='w1-all'),6,
  'Worker 1 sees all six shop-A sales, not only their own four');
select ok((select pg_temp.ids(result) @> array['b2220000-0000-4000-8000-000000000002','d4440000-0000-4000-8000-000000000004']::uuid[]
    from history_capture where label='w1-all'),'Worker 1 sees the two sales entered by Worker 2');
select ok((select not ('99990000-0000-4000-8000-000000000009'::uuid=any(pg_temp.ids(result))) from history_capture where label='w1-all'),
  'shop B sale never appears in shop A history');
select is((select count(*)::int from public.sales where shop_id='55310000-0000-4000-8000-000000000001'),4,
  'existing RLS is unchanged: direct table reads still show Worker 1 only their own four sales');
select set_eq($$select distinct sale_id from public.sale_payment_view where shop_id='55310000-0000-4000-8000-000000000001'$$,
  $$select * from (values('a1110000-0000-4000-8000-000000000001'::uuid),('c3330000-0000-4000-8000-000000000003'::uuid),
    ('e5550000-0000-4000-8000-000000000005'::uuid),('f6660000-0000-4000-8000-000000000006'::uuid)) v$$,
  'existing payment view is unchanged: still only Worker 1''s own sales');
select pg_temp.act('55300000-0000-4000-8000-000000000003');
select is(jsonb_array_length(pg_temp.history('55310000-0000-4000-8000-000000000001')->'rows'),6,
  'Worker 2 sees the same six shop-A sales');
select pg_temp.act('55300000-0000-4000-8000-000000000006');
select is(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000002')),array['99990000-0000-4000-8000-000000000009']::uuid[],
  'shop B Worker sees only the shop B sale');
reset role;

-- Response allowlist and authoritative values.
select is((select array_agg(k order by k) from history_capture, jsonb_object_keys(result) k where label='w1-all'),
  array['asOf','contractVersion','filters','hasMore','nextCursor','rows'],'top-level response keys are exactly the contract');
select ok((select bool_and((select array_agg(k order by k) from jsonb_object_keys(r) k)
    =array['changedAfterSale','kind','lines','recordedAt','reference','saleId','tenders','totalCents'])
    from history_capture, jsonb_array_elements(result->'rows') r where label='w1-all'),
  'every row has exactly the approved fields');
select ok((select bool_and((select array_agg(k order by k) from jsonb_object_keys(l) k)=array['name','quantity','unitCode'])
    from history_capture, jsonb_array_elements(result->'rows') r, jsonb_array_elements(r->'lines') l where label='w1-all'),
  'every line has exactly name, quantity and unit code');
select ok((select bool_and(position(x in result::text)=0) from history_capture, unnest(array[
    '55300000-0000-4000-8000-000000000002','55300000-0000-4000-8000-000000000003','55340000-0000-4000-8000-000000000001',
    '553c0000-0000-4000-8000-000000000001','55330000-0000-4000-8000-000000000002','55360000-0000-4000-8000-000000000001',
    'Privatename','Privatesurname','0829990000','history-worker','unit_price','cost']) x where label='w1-all'),
  'no actor, customer, operation, device or session identifier, customer name, contact or cost appears');
select ok((select bool_and(r->>'totalCents'=s.total_cents::text and r->>'reference'=s.id::text
      and (r->>'recordedAt')::timestamptz=s.recorded_at)
    from history_capture, jsonb_array_elements(result->'rows') r
    join public.sales s on s.shop_id='55310000-0000-4000-8000-000000000001' and s.id=(r->>'saleId')::uuid where label='w1-all'),
  'totals, references and recorded times are the canonical stored values');
select is((select jsonb_object_agg(r->>'saleId',r->'tenders') from history_capture, jsonb_array_elements(result->'rows') r where label='w1-all'),
  '{"a1110000-0000-4000-8000-000000000001":["cash"],"b2220000-0000-4000-8000-000000000002":["card"],
    "c3330000-0000-4000-8000-000000000003":["credit"],"d4440000-0000-4000-8000-000000000004":["cash","credit"],
    "e5550000-0000-4000-8000-000000000005":["cash"],"f6660000-0000-4000-8000-000000000006":["cash","card"]}'::jsonb,
  'tender labels are exact for cash, card, credit and both mixed tenders');
select is((select jsonb_object_agg(r->>'saleId',r->'totalCents') from history_capture, jsonb_array_elements(result->'rows') r where label='w1-all'),
  '{"a1110000-0000-4000-8000-000000000001":"2500","b2220000-0000-4000-8000-000000000002":"3000",
    "c3330000-0000-4000-8000-000000000003":"2500","d4440000-0000-4000-8000-000000000004":"4000",
    "e5550000-0000-4000-8000-000000000005":"1200","f6660000-0000-4000-8000-000000000006":"1500"}'::jsonb,
  'authoritative totals for every tender shape');
select is((select jsonb_object_agg(r->>'saleId',r->>'kind') from history_capture, jsonb_array_elements(result->'rows') r where label='w1-all'),
  '{"a1110000-0000-4000-8000-000000000001":"physical","b2220000-0000-4000-8000-000000000002":"physical",
    "c3330000-0000-4000-8000-000000000003":"physical","d4440000-0000-4000-8000-000000000004":"physical",
    "e5550000-0000-4000-8000-000000000005":"digital","f6660000-0000-4000-8000-000000000006":"physical"}'::jsonb,
  'physical and digital sales are classified from canonical line kinds');
select is((select r->'lines' from history_capture, jsonb_array_elements(result->'rows') r
    where label='w1-all' and r->>'saleId'='d4440000-0000-4000-8000-000000000004'),
  '[{"name":"Paraffin 1L","quantity":"1.000","unitCode":"each"},{"name":"White Bread Loaf","quantity":"1.000","unitCode":"each"}]'::jsonb,
  'lines keep the product name snapshot, exact quantity text and line order');
select ok((select bool_and(not (r->>'changedAfterSale')::boolean) from history_capture, jsonb_array_elements(result->'rows') r where label='w1-all'),
  'no sale reports a later change when none exists');
select ok((select (array_agg((r->>'recordedAt')::timestamptz order by o) = array_agg((r->>'recordedAt')::timestamptz order by (r->>'recordedAt')::timestamptz desc, (r->>'saleId')::uuid desc))
    from history_capture, jsonb_array_elements(result->'rows') with ordinality x(r,o) where label='w1-all'),
  'rows are ordered by recorded time then sale id, newest first');

-- Server-side filters.
set local role authenticated;
select pg_temp.act('55300000-0000-4000-8000-000000000002');
select set_eq($$select unnest(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"method":"credit"}')))$$,
  $$select * from (values('c3330000-0000-4000-8000-000000000003'::uuid),('d4440000-0000-4000-8000-000000000004'::uuid)) v$$,'credit filter matches full and mixed credit');
select set_eq($$select unnest(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"method":"card"}')))$$,
  $$select * from (values('b2220000-0000-4000-8000-000000000002'::uuid),('f6660000-0000-4000-8000-000000000006'::uuid)) v$$,'card filter matches card and mixed card');
select set_eq($$select unnest(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"method":"cash"}')))$$,
  $$select * from (values('a1110000-0000-4000-8000-000000000001'::uuid),('d4440000-0000-4000-8000-000000000004'::uuid),
    ('e5550000-0000-4000-8000-000000000005'::uuid),('f6660000-0000-4000-8000-000000000006'::uuid)) v$$,'cash filter matches every sale with a cash tender');
select set_eq($$select unnest(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"item":"  BREAD "}')))$$,
  $$select * from (values('b2220000-0000-4000-8000-000000000002'::uuid),('d4440000-0000-4000-8000-000000000004'::uuid),('f6660000-0000-4000-8000-000000000006'::uuid)) v$$,
  'item search is trimmed, case-insensitive and matches any line');
select is(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"item":"100%"}')),'{}'::uuid[],
  'item search treats pattern characters literally');
select is(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"reference":"B2220000"}')),
  array['b2220000-0000-4000-8000-000000000002']::uuid[],'reference prefix search finds one sale, case-insensitively');
select is(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"reference":"9999"}')),'{}'::uuid[],
  'reference search cannot reach another shop''s sale');
select is(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"kind":"digital"}')),
  array['e5550000-0000-4000-8000-000000000005']::uuid[],'digital kind filter');
select is(cardinality(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"kind":"physical"}'))),5,'physical kind filter');
select is(cardinality(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001',jsonb_build_object(
    'fromDate',(now() at time zone 'Africa/Johannesburg')::date::text,'toDate',(now() at time zone 'Africa/Johannesburg')::date::text)))),6,
  'today (shop calendar day, inclusive) contains all six sales');
select is(cardinality(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001',jsonb_build_object(
    'fromDate',((now() at time zone 'Africa/Johannesburg')::date+1)::text)))),0,'a range starting tomorrow is empty');
select is(cardinality(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001',jsonb_build_object(
    'toDate',((now() at time zone 'Africa/Johannesburg')::date-1)::text)))),0,'a range ending yesterday is empty');
select is(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"method":"credit","item":"bread"}')),
  array['d4440000-0000-4000-8000-000000000004']::uuid[],'filters combine');
select is(pg_temp.history('55310000-0000-4000-8000-000000000001','{"method":"credit","item":"Bread"}')->'filters',
  '{"fromDate":null,"toDate":null,"method":"credit","item":"bread","reference":null,"kind":null}'::jsonb,
  'the response echoes the normalised filters it applied');

-- Input validation.
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"customer":"x"}')$$,'22023','invalid_filter','unknown filter key rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','["cash"]')$$,'22023','invalid_filter','non-object filters rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"method":"voucher"}')$$,'22023','invalid_filter','unknown method rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"method":1}')$$,'22023','invalid_filter','non-string filter value rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"fromDate":"2026-02-30"}')$$,'22023','invalid_filter','impossible date rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"fromDate":"2026-11-19T00:00"}')$$,'22023','invalid_filter','timestamp text is not a date filter');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"toDate":"9999-12-31"}')$$,'22023','invalid_filter','a date that would overflow is rejected, not raised as a date error');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"fromDate":"1999-12-31"}')$$,'22023','invalid_filter','dates before 2000 are rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"fromDate":"2026-11-20","toDate":"2026-11-19"}')$$,'22023','invalid_filter','reversed range rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"reference":"a1%"}')$$,'22023','invalid_filter','reference pattern characters rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"reference":"a1"}')$$,'22023','invalid_filter','reference shorter than four characters rejected');
select throws_ok(format($$select pg_temp.history('55310000-0000-4000-8000-000000000001',%L)$$,jsonb_build_object('item',repeat('x',61))),
  '22023','invalid_filter','item search longer than 60 characters rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',0)$$,'22023','invalid_limit','page size below one rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',51)$$,'22023','invalid_limit','page size above fifty rejected');
select is(jsonb_array_length(public.worker_sales_history_v1('55310000-0000-4000-8000-000000000001',null,null,null)->'rows'),6,
  'null filters and limit fall back to no filters and the default page size');

-- Keyset pagination.
select is((select pages from pg_temp.walk('55310000-0000-4000-8000-000000000001','{}',2)),3,'six sales at page size two take three pages');
select is((select sale_ids from pg_temp.walk('55310000-0000-4000-8000-000000000001','{}',2)),
  (select pg_temp.ids(result) from history_capture where label='w1-all'),'paged walk equals the single-page order: no duplicate, no gap');
select is((select sale_ids from pg_temp.walk('55310000-0000-4000-8000-000000000001','{"method":"cash"}',1)),
  pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{"method":"cash"}')),'filters carry across every page');
select ok((pg_temp.history('55310000-0000-4000-8000-000000000001','{}',6)->>'hasMore')='false'
  and pg_temp.history('55310000-0000-4000-8000-000000000001','{}',6)->'nextCursor'='null'::jsonb,
  'an exactly full last page reports no more rows and no cursor');
insert into history_capture select 'page1',pg_temp.history('55310000-0000-4000-8000-000000000001','{}',2);
select ok((select result->'nextCursor' ?& array['v','asOf','recordedAt','saleId','fingerprint'] from history_capture where label='page1'),
  'next cursor carries only position, watermark and filter fingerprint');

-- Cursor manipulation never widens access.
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{"method":"card"}',2,
  (select result->'nextCursor' from history_capture where label='page1'))$$,'22023','cursor_filter_mismatch','cursor cannot be replayed with other filters');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',2,
  (select jsonb_set(result->'nextCursor','{fingerprint}','"0"') from history_capture where label='page1'))$$,'22023','cursor_filter_mismatch','forged fingerprint rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',2,
  (select (result->'nextCursor')||'{"shopId":"55310000-0000-4000-8000-000000000002"}' from history_capture where label='page1'))$$,'22023','invalid_cursor','extra cursor keys rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',2,
  (select jsonb_set(result->'nextCursor','{v}','2') from history_capture where label='page1'))$$,'22023','invalid_cursor','unknown cursor version rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',2,
  (select jsonb_set(result->'nextCursor','{saleId}','"not-a-uuid"') from history_capture where label='page1'))$$,'22023','invalid_cursor','malformed cursor id rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',2,
  (select jsonb_set(result->'nextCursor','{asOf}',to_jsonb(now()+interval '1 day')) from history_capture where label='page1'))$$,'22023','invalid_cursor','future watermark rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',2,
  (select jsonb_set(result->'nextCursor','{recordedAt}',to_jsonb((result->>'asOf')::timestamptz+interval '1 second')) from history_capture where label='page1'))$$,'22023','invalid_cursor','position after the watermark rejected');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',2,'[1]')$$,'22023','invalid_cursor','non-object cursor rejected');
select ok((select not (pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{}',50,
    jsonb_set(jsonb_set(result->'nextCursor','{recordedAt}',to_jsonb((result->>'asOf')::timestamptz)),'{saleId}','"ffffffff-ffff-4fff-bfff-ffffffffffff"')))
    && array['99990000-0000-4000-8000-000000000009']::uuid[]) from history_capture where label='page1'),
  'a cursor moved to the very top still only returns shop-A rows');

-- Watermark: a sale recorded after page one does not shift later pages, and appears on a fresh read.
select is(public.create_sale(pg_temp.env('55310000-0000-4000-8000-000000000001','55360000-0000-4000-8000-000000000001',
  '55300000-0000-4000-8000-000000000002',5,'553c0000-0000-4000-8000-000000000007','sale.create',2,
  jsonb_build_object('saleId','07770000-0000-4000-8000-000000000007',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','553d0000-0000-4000-8000-00000000000a','method','cash','amountCents','2500')),
    'lines',jsonb_build_array(pg_temp.line('553e0000-0000-4000-8000-00000000000a','55370000-0000-4000-8000-000000000001',
      '55380000-0000-4000-8000-000000000001','1000','2500')))))->>'code','sale_recorded','S7 recorded after page one was read');
select ok((select not ('07770000-0000-4000-8000-000000000007'::uuid=any(
    pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001','{}',50,result->'nextCursor')))) from history_capture where label='page1'),
  'continuing page one''s cursor never shows the later sale');
select ok('07770000-0000-4000-8000-000000000007'::uuid=(pg_temp.ids(pg_temp.history('55310000-0000-4000-8000-000000000001')))[1],
  'a fresh read shows the later sale first');
reset role;

-- Equal timestamps: ties are broken by sale id, and paging across a tie neither repeats nor skips.
set local session_replication_role=replica;
update public.sales set recorded_at=(select min(recorded_at) from public.sales where shop_id='55310000-0000-4000-8000-000000000001')
  where shop_id='55310000-0000-4000-8000-000000000001' and id in ('a1110000-0000-4000-8000-000000000001',
    'b2220000-0000-4000-8000-000000000002','c3330000-0000-4000-8000-000000000003','d4440000-0000-4000-8000-000000000004');
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('55300000-0000-4000-8000-000000000002');
select is((select sale_ids from pg_temp.walk('55310000-0000-4000-8000-000000000001','{}',1))[4:7],
  array['d4440000-0000-4000-8000-000000000004','c3330000-0000-4000-8000-000000000003',
    'b2220000-0000-4000-8000-000000000002','a1110000-0000-4000-8000-000000000001']::uuid[],
  'four sales at one instant come out in descending id order, one per page');
select is((select cardinality(sale_ids) from pg_temp.walk('55310000-0000-4000-8000-000000000001','{}',1)),7,
  'paging one row at a time across the tie returns every sale exactly once');
select is((select count(distinct x)::int from pg_temp.walk('55310000-0000-4000-8000-000000000001','{}',3) w, unnest(w.sale_ids) x),7,
  'no duplicates at page size three across the tie');
reset role;

-- changedAfterSale: a later amendment event is reported as a flag only (synthetic amendment row,
-- inserted with triggers off inside this rollback-only transaction).
set local session_replication_role=replica;
insert into public.sale_amendments(id,shop_id,sale_id,original_sale_operation_id,original_sale_session_id,original_sale_actor_user_id,
  operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,seq)
select '553f0000-0000-4000-8000-0000000000a6',s.shop_id,s.id,s.operation_id,s.shop_session_id,s.actor_user_id,
  '553f0000-0000-4000-8000-0000000000b6',s.shop_session_id,'55300000-0000-4000-8000-000000000001','owner','refund',1
from public.sales s where s.shop_id='55310000-0000-4000-8000-000000000001' and s.id='f6660000-0000-4000-8000-000000000006';
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('55300000-0000-4000-8000-000000000002');
insert into history_capture select 'w1-changed',pg_temp.history('55310000-0000-4000-8000-000000000001');
reset role;
select is((select jsonb_object_agg(r->>'saleId',r->'changedAfterSale') filter(where (r->>'changedAfterSale')::boolean)
    from history_capture, jsonb_array_elements(result->'rows') r where label='w1-changed'),
  '{"f6660000-0000-4000-8000-000000000006":true}'::jsonb,'only the amended sale reports a later change');
select ok((select position('refund' in r::text)=0 and position('553f0000-0000-4000-8000-0000000000b6' in r::text)=0 and r->>'totalCents'='1500'
    from history_capture, jsonb_array_elements(result->'rows') r where label='w1-changed' and r->>'saleId'='f6660000-0000-4000-8000-000000000006'),
  'the flag carries no amendment kind, operation or amount, and the recorded total is unchanged');

-- Denials: cross-shop, revoked, Owner, non-member, unauthenticated and anon.
set local role authenticated;
select pg_temp.act('55300000-0000-4000-8000-000000000002');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000002')$$,'42501','not_authorized','shop A Worker cannot read shop B');
select pg_temp.act('55300000-0000-4000-8000-000000000006');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001')$$,'42501','not_authorized','shop B Worker cannot read shop A');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001','{}',2,
  (select result->'nextCursor' from history_capture where label='page1'))$$,'42501','not_authorized','a shop A cursor does not authorize a shop B Worker');
select pg_temp.act('55300000-0000-4000-8000-000000000004');
select lives_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001')$$,'the soon-revoked Worker can read while active');
reset role;
update public.shop_memberships set revoked_at=now() where id='55320000-0000-4000-8000-000000000004';
set local role authenticated;
select pg_temp.act('55300000-0000-4000-8000-000000000004');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001')$$,'42501','not_authorized','revoked Worker is denied on the next request');
select pg_temp.act('55300000-0000-4000-8000-000000000001');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001')$$,'42501','not_authorized','Owner is not a Worker-history caller');
select pg_temp.act('55300000-0000-4000-8000-000000000007');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001')$$,'42501','not_authorized','non-member is denied');
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{"role":"authenticated"}',true);
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000001')$$,'42501','not_authorized','no authenticated identity is denied');
reset role;
set local role anon;
select throws_ok($$select public.worker_sales_history_v1('55310000-0000-4000-8000-000000000001')$$,'42501',null,'anon cannot execute the reader');
reset role;

-- A Worker here who is Owner of another shop gets no Owner reach through this reader.
reset role;
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('55320000-0000-4000-8000-000000000007','55310000-0000-4000-8000-000000000002','55300000-0000-4000-8000-000000000002','owner');
set local role authenticated;
select pg_temp.act('55300000-0000-4000-8000-000000000002');
select throws_ok($$select pg_temp.history('55310000-0000-4000-8000-000000000002')$$,'42501','not_authorized',
  'a Worker of shop A who is Owner of shop B cannot read shop B through the Worker reader');
select is(jsonb_array_length(pg_temp.history('55310000-0000-4000-8000-000000000001')->'rows'),7,
  'the same identity still reads shop A as a Worker');
reset role;

-- Owner sale detail is unchanged and still Owner-only.
set local role authenticated;
select pg_temp.act('55300000-0000-4000-8000-000000000001');
select is(public.owner_sale_detail_v2('55310000-0000-4000-8000-000000000001','b2220000-0000-4000-8000-000000000002')->>'saleId',
  'b2220000-0000-4000-8000-000000000002','Owner sale detail still serves the Owner');
select pg_temp.act('55300000-0000-4000-8000-000000000002');
select throws_ok($$select public.owner_sale_detail_v2('55310000-0000-4000-8000-000000000001','b2220000-0000-4000-8000-000000000002')$$,
  null,null,'a Worker still cannot call Owner sale detail');
reset role;

select * from finish();
rollback;
