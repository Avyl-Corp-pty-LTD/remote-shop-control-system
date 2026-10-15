begin;
select plan(22);

select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='sale.create'),'1:3','sale.create registry keeps historical versions and exposes v3');
select ok(exists(select 1 from pg_constraint where conrelid='public.sale_payments'::regclass and conname='sale_payments_method_check' and pg_get_constraintdef(oid) like '%credit%'),'payment method accepts credit tender');
select ok(exists(select 1 from pg_constraint where conrelid='public.credit_obligations'::regclass and conname='credit_obligations_sale_provenance_fkey'),'sale obligation references a sale and operation structurally');
select ok(exists(select 1 from pg_constraint where conrelid='public.credit_obligations'::regclass and conname='credit_obligations_customer_sale_fkey'),'sale obligation customer matches sale customer structurally');
select ok(exists(select 1 from pg_constraint where conrelid='public.credit_obligations'::regclass and conname='credit_obligations_sale_unique'),'at most one sale obligation per sale');
select ok(exists(select 1 from pg_trigger where tgname='cash_operation_guard_from_credit_obligation' and tgdeferrable and tginitdeferred),'credit payment and obligation invariant is deferred to transaction commit');
select ok(exists(select 1 from pg_trigger where tgname='credit_obligations_no_truncate'),'obligations reject truncate');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='public.create_sale(jsonb)'::regprocedure),'v3 writer retains pinned security-definer search path');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.sale_tender_view'::regclass),'tender reader remains security invoker');
select is((select data_type from information_schema.columns where table_schema='public' and table_name='credit_obligations' and column_name='effective_limit_cents_applied'),'bigint','acceptance limit snapshot uses exact bigint cents');
select ok(exists(select 1 from pg_constraint where conrelid='public.credit_obligations'::regclass and conname='credit_obligations_sale_snapshot_check'),'sale issue date and immutable limit snapshots have structural range checks');
select is(private.johannesburg_date('2026-10-08 21:59:59+00'::timestamptz),'2026-10-08'::date,'Johannesburg date stays October 8 immediately before UTC boundary');
select is(private.johannesburg_date('2026-10-08 22:00:00+00'::timestamptz),'2026-10-09'::date,'Johannesburg date advances at UTC 22:00');
select is(private.johannesburg_date('2026-10-08 23:30:00+00'::timestamptz),'2026-10-09'::date,'late UTC instant maps to next Johannesburg calendar date');
select is(private.johannesburg_date('2026-10-09 00:30:00+00'::timestamptz),'2026-10-09'::date,'early UTC instant maps to Johannesburg calendar date');
select is(private.johannesburg_date('2026-10-08 22:00:00+00'::timestamptz)+90,'2027-01-07'::date,'fixed Johannesburg issue date remains due exactly 90 calendar days later');
select ok(position('private.credit_delinquency_state(shop,customer_id,private.johannesburg_date(operation_instant))' in pg_get_functiondef('public.create_sale(jsonb)'::regprocedure))>0 and position('issue_date:=private.johannesburg_date(operation_instant)' in pg_get_functiondef('public.create_sale(jsonb)'::regprocedure))>0,'eligibility and sale issue date share the single authoritative instant through the private timezone helper');

create function pg_temp.v3_credit_parser(payments jsonb) returns jsonb language sql immutable as $$
  select private.parse_sale_payload_v3(jsonb_build_object(
    'saleId','68000000-0000-4000-8000-000000000101',
    'customerId','61000000-0000-4000-8000-000000000001',
    'lines',jsonb_build_array(jsonb_build_object(
      'lineId','6a000000-0000-4000-8000-000000000101',
      'productId','66000000-0000-4000-8000-000000000001',
      'pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','2000')),
    'payments',payments))
$$;
select ok(pg_temp.v3_credit_parser(jsonb_build_array(jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000101','method','credit','amountCents','2000'))) is not null,'v3 permits a full-credit sale');
select ok(pg_temp.v3_credit_parser(jsonb_build_array(jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000102','method','cash','amountCents','500'),jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000103','method','credit','amountCents','1500'))) is not null,'v3 permits cash plus credit');
select is(pg_temp.v3_credit_parser(jsonb_build_array(jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000104','method','card','amountCents','500','terminalApproved',true),jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000105','method','credit','amountCents','1500'))),null,'v3 rejects card plus credit');
select is(pg_temp.v3_credit_parser(jsonb_build_array(jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000106','method','cash','amountCents','500'),jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000107','method','card','amountCents','500','terminalApproved',true),jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000108','method','credit','amountCents','1000'))),null,'v3 rejects cash plus card plus credit');
select is(pg_temp.v3_credit_parser(jsonb_build_array(jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000109','method','credit','amountCents','1000'),jsonb_build_object('paymentId','6b000000-0000-4000-8000-000000000110','method','credit','amountCents','1000'))),null,'v3 rejects duplicate payment methods');

select * from finish();
rollback;
