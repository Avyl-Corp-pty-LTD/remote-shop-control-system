begin;
select no_plan();

-- Opening cash (public.record_opening_cash_float) as the Shop Cash → Movements tab will use it.
-- This suite changes no backend behaviour: it pins what the EXISTING writer allows and refuses, so the UI
-- can be built on facts. Rolled back; synthetic data only; run on a disposable database.
--   shop 1: R0.00 opening cash (an empty till is a legitimate start), replay, change refused
--   shop 2: R500.00 opening cash; the cash summary reports the basis
--   shop 3: ACTIVE (trading) session refused
--   shop 4: CLOSING session and an unknown session refused
--   shop 5: Worker and anonymous refused
--   shop 6: once cash movements exist, a late float is refused

create function pg_temp.u(k integer, kind integer, n integer) returns uuid language sql immutable as $$
  select format('558%s%s000-0000-4000-8000-%s',k,kind,lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.fixture(k integer) returns void language sql security definer as $$
  insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
   (pg_temp.u(k,1,1),'authenticated','authenticated','float-'||k||'-o@example.test','',now(),'{}','{}'),
   (pg_temp.u(k,1,2),'authenticated','authenticated','float-'||k||'-w@example.test','',now(),'{}','{}');
  insert into public.shops(id,name) values (pg_temp.u(k,0,1),'Opening cash shop '||k);
  insert into public.shop_memberships(shop_id,user_id,role) values
   (pg_temp.u(k,0,1),pg_temp.u(k,1,1),'owner'),(pg_temp.u(k,0,1),pg_temp.u(k,1,2),'worker');
  insert into public.devices(shop_id,id,first_seen_by) values
   (pg_temp.u(k,0,1),pg_temp.u(k,2,1),pg_temp.u(k,1,1)),(pg_temp.u(k,0,1),pg_temp.u(k,2,2),pg_temp.u(k,1,2));
$$;
create function pg_temp.env(k integer, n integer, who integer, op_type text, version integer, payload jsonb, session_n integer default 1)
returns jsonb language sql stable security definer as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',format('558c%s000-0000-4000-8000-%s',k,lpad(n::text,12,'0'))::uuid,
    'operationType',op_type,'payloadVersion',version,'shopId',pg_temp.u(k,0,1),'actorId',pg_temp.u(k,1,who),
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id=pg_temp.u(k,0,1) and m.user_id=pg_temp.u(k,1,who)),
    'deviceId',pg_temp.u(k,2,who),'localSequence',n,'shopSessionId',pg_temp.u(k,3,session_n),
    'clientCreatedAt','2026-11-20T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;
select pg_temp.fixture(1); select pg_temp.fixture(2); select pg_temp.fixture(3); select pg_temp.fixture(4); select pg_temp.fixture(5); select pg_temp.fixture(6);

-- ---------- grants ----------
select ok(has_function_privilege('authenticated','public.record_opening_cash_float(uuid,uuid,uuid,text)','EXECUTE')
  and not has_function_privilege('anon','public.record_opening_cash_float(uuid,uuid,uuid,text)','EXECUTE'),
  'only authenticated callers can execute record_opening_cash_float (anon cannot)');

-- ====================== shop 1: R0.00 opening cash ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select lives_ok($$select public.open_shop_session('55813000-0000-4000-8000-000000000001','55810000-0000-4000-8000-000000000001')$$,'1: the Owner opens a setup session (not trading)');
select is(public.record_opening_cash_float(pg_temp.u(1,0,1),pg_temp.u(1,6,1),pg_temp.u(1,3,1),'0')->>'amount_cents','0',
  '1: an opening amount of R0.00 (empty till) is accepted');
select is(public.record_opening_cash_float(pg_temp.u(1,0,1),pg_temp.u(1,6,1),pg_temp.u(1,3,1),'0')->>'id',pg_temp.u(1,6,1)::text,
  '1: an exact replay (same id, session and amount) returns the original record');
select throws_ok($$select public.record_opening_cash_float('55810000-0000-4000-8000-000000000001','55816000-0000-4000-8000-000000000002','55813000-0000-4000-8000-000000000001','5000')$$,
  '23505','opening_float_already_initialized','1: a second opening amount with a new id is refused');
select throws_ok($$select public.record_opening_cash_float('55810000-0000-4000-8000-000000000001','55816000-0000-4000-8000-000000000001','55813000-0000-4000-8000-000000000001','5000')$$,
  '23505','opening_float_already_initialized','1: the same id with a different amount is refused (the opening amount cannot be changed)');
reset role;
select is((select count(*)::integer from public.cash_opening_floats where shop_id=pg_temp.u(1,0,1)),1,'1: exactly one opening record exists');
select is((select amount_cents from public.cash_opening_floats where shop_id=pg_temp.u(1,0,1)),0::bigint,'1: it records zero');
select is((select state::text from public.shop_sessions where id=pg_temp.u(1,3,1)),'open','1: recording opening cash did not start trading');
select is((select count(*)::integer from public.cash_movements where shop_id=pg_temp.u(1,0,1)),0,
  '1: opening cash is not a cash movement: no sale, expense or deposit is created');
select throws_ok($$update public.cash_opening_floats set amount_cents=999 where shop_id='55810000-0000-4000-8000-000000000001'$$,null,null,'1: the opening record cannot be edited');
select throws_ok($$delete from public.cash_opening_floats where shop_id='55810000-0000-4000-8000-000000000001'$$,null,null,'1: the opening record cannot be deleted');
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is((select r->>'basisState'||'|'||(r->>'basisSource')||'|'||(r->>'expectedCents') from (select public.owner_cash_summary_v2(pg_temp.u(1,0,1)) r) x),
  'ESTABLISHED|opening_float|0','1: the cash summary reports the basis as established from the opening float, expected cash R0.00');
reset role;

-- ====================== shop 2: R500.00 ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(2,1,1));
select lives_ok($$select public.open_shop_session('55823000-0000-4000-8000-000000000001','55820000-0000-4000-8000-000000000001')$$,'2: setup session opens');
select is((select r->>'basisState'||'|'||coalesce(r->>'basisSource','null')||'|'||coalesce(r->>'expectedCents','null') from (select public.owner_cash_summary_v2(pg_temp.u(2,0,1)) r) x),
  'EXPECTED_UNKNOWN|no_basis|null','2: before the float, the summary reports no basis and unknown expected cash');
select is(public.record_opening_cash_float(pg_temp.u(2,0,1),pg_temp.u(2,6,1),pg_temp.u(2,3,1),'50000')->>'amount_cents','50000','2: R500.00 is recorded');
select is((select r->>'basisState'||'|'||(r->>'basisSource')||'|'||(r->>'expectedCents') from (select public.owner_cash_summary_v2(pg_temp.u(2,0,1)) r) x),
  'ESTABLISHED|opening_float|50000','2: expected cash is the opening amount');
reset role;

-- ====================== shop 3: an ACTIVE (trading) session ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(3,1,1));
select lives_ok($$select public.open_shop_session('55833000-0000-4000-8000-000000000001','55830000-0000-4000-8000-000000000001')$$,'3: session opens');
select lives_ok($$select public.activate_shop_session('55833000-0000-4000-8000-000000000001')$$,'3: trading starts');
select throws_ok($$select public.record_opening_cash_float('55830000-0000-4000-8000-000000000001','55836000-0000-4000-8000-000000000001','55833000-0000-4000-8000-000000000001','1000')$$,
  'P0001','session_not_current','3: opening cash cannot be recorded once trading has started');
reset role;
select is((select count(*)::integer from public.cash_opening_floats where shop_id=pg_temp.u(3,0,1)),0,'3: nothing was recorded');

-- ====================== shop 4: CLOSING session, unknown session ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select lives_ok($$select public.open_shop_session('55843000-0000-4000-8000-000000000001','55840000-0000-4000-8000-000000000001')$$,'4: session opens');
select throws_ok($$select public.record_opening_cash_float('55840000-0000-4000-8000-000000000001','55846000-0000-4000-8000-000000000001','55843000-0000-4000-8000-0000000000ff','1000')$$,
  'P0001','session_not_current','4: an unknown session is refused');
reset role;
set local session_replication_role=replica;
update public.shop_sessions set state='closing' where id=pg_temp.u(4,3,1);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select throws_ok($$select public.record_opening_cash_float('55840000-0000-4000-8000-000000000001','55846000-0000-4000-8000-000000000001','55843000-0000-4000-8000-000000000001','1000')$$,
  'P0001','session_not_current','4: a closing session is refused');
reset role;

-- ====================== shop 5: Worker and anonymous ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(5,1,1));
select lives_ok($$select public.open_shop_session('55853000-0000-4000-8000-000000000001','55850000-0000-4000-8000-000000000001')$$,'5: session opens');
select pg_temp.act(pg_temp.u(5,1,2));
select throws_ok($$select public.record_opening_cash_float('55850000-0000-4000-8000-000000000001','55856000-0000-4000-8000-000000000001','55853000-0000-4000-8000-000000000001','1000')$$,
  '42501','not_authorized','5: a Worker cannot record opening cash');
select pg_temp.act(pg_temp.u(1,1,1));
select throws_ok($$select public.record_opening_cash_float('55850000-0000-4000-8000-000000000001','55856000-0000-4000-8000-000000000002','55853000-0000-4000-8000-000000000001','1000')$$,
  '42501','not_authorized','5: an Owner of a different shop cannot record opening cash here');
reset role;
set local role anon;
select throws_ok($$select public.record_opening_cash_float('55850000-0000-4000-8000-000000000001','55856000-0000-4000-8000-000000000003','55853000-0000-4000-8000-000000000001','1000')$$,
  '42501',null,'5: an anonymous caller is refused');
reset role;
select is((select count(*)::integer from public.cash_opening_floats where shop_id=pg_temp.u(5,0,1)),0,'5: nothing was recorded');

-- ====================== shop 6: a cash movement already exists ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(6,1,1));
select lives_ok($$select public.open_shop_session('55863000-0000-4000-8000-000000000001','55860000-0000-4000-8000-000000000001')$$,'6: session opens');
select lives_ok($$select public.activate_shop_session('55863000-0000-4000-8000-000000000001')$$,'6: trading starts');
select is(public.expense_record(pg_temp.env(6,1,1,'expense.record',1,jsonb_build_object('expenseId',pg_temp.u(6,7,1),'categoryCode','supplies',
  'description','Cleaning supplies','amountCents','500','paymentSource','till_cash')))->>'code','expense_recorded',
  '6: a till expense is accepted even though no opening cash was set (it creates a cash movement)');
reset role;
select is((select count(*)::integer from public.cash_movements where shop_id=pg_temp.u(6,0,1)),1,'6: one cash movement now exists');
set local session_replication_role=replica;
update public.shop_sessions set state='closed', closed_at=clock_timestamp(), closed_by=pg_temp.u(6,1,1) where id=pg_temp.u(6,3,1);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(6,1,1));
select lives_ok($$select public.open_shop_session('55863000-0000-4000-8000-000000000002','55860000-0000-4000-8000-000000000001')$$,'6: a new setup session opens');
select throws_ok($$select public.record_opening_cash_float('55860000-0000-4000-8000-000000000001','55866000-0000-4000-8000-000000000001','55863000-0000-4000-8000-000000000002','1000')$$,
  'P0001','cash_control_already_initialized','6: once any cash movement exists, an opening amount can no longer be recorded');
reset role;
select is((select count(*)::integer from public.cash_opening_floats where shop_id=pg_temp.u(6,0,1)),0,'6: no opening record was created');

-- ====================== invalid amounts ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(5,1,1));
select throws_ok($$select public.record_opening_cash_float('55850000-0000-4000-8000-000000000001','55856000-0000-4000-8000-000000000004','55853000-0000-4000-8000-000000000001','-100')$$,'22003','amount_out_of_range','a negative amount is refused');
select throws_ok($$select public.record_opening_cash_float('55850000-0000-4000-8000-000000000001','55856000-0000-4000-8000-000000000004','55853000-0000-4000-8000-000000000001','12.50')$$,'22003','amount_out_of_range','a decimal (non-integer cents) amount is refused');
select throws_ok($$select public.record_opening_cash_float('55850000-0000-4000-8000-000000000001','55856000-0000-4000-8000-000000000004','55853000-0000-4000-8000-000000000001','')$$,'22003','amount_out_of_range','an empty amount is refused');
select throws_ok($$select public.record_opening_cash_float('55850000-0000-4000-8000-000000000001','55856000-0000-4000-8000-000000000004','55853000-0000-4000-8000-000000000001','007')$$,'22003','amount_out_of_range','a leading-zero amount is refused');
select throws_ok($$select public.record_opening_cash_float('55850000-0000-4000-8000-000000000001','55856000-0000-4000-8000-000000000004','55853000-0000-4000-8000-000000000001','9223372036854775808')$$,'22003','amount_out_of_range','an amount beyond bigint is refused');
reset role;
select is((select count(*)::integer from public.cash_opening_floats where shop_id=pg_temp.u(5,0,1)),0,'no invalid amount recorded anything');

-- ====================== the ledger has no Owner cash-in or withdrawal type today ======================
select ok(not exists(select 1 from pg_constraint c where c.conrelid='public.cash_movements'::regclass and c.conname='cash_movements_movement_type_check'
    and pg_get_constraintdef(c.oid) ~* 'owner|contribution|withdraw|drawing|top_up'),
  'the cash ledger has no Owner contribution or withdrawal movement type (documented gap; see the proposal)');
select is((select array_agg(x order by x) from unnest(array['cash_sale','cash_expense','bank_deposit','cash_repayment','cash_correction','cash_refund']) x
    where (select pg_get_constraintdef(c.oid) from pg_constraint c where c.conrelid='public.cash_movements'::regclass and c.conname='cash_movements_movement_type_check') like '%'||x||'%'),
  array['bank_deposit','cash_correction','cash_expense','cash_refund','cash_repayment','cash_sale'],
  'the supported cash movement types are exactly sale, expense, bank deposit, repayment, correction and refund');

select * from finish();
rollback;
