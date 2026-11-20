begin;
select no_plan();

-- Costing activation eligibility by shop-session state (CEO requirement 2026-11-20: a new Owner completes
-- product, opening-stock and costing setup before any trading session begins). Rolled back; synthetic data
-- only, run on a disposable database. Uses the migrations as shipped on the feature branch.
--   shop 1: never traded, NO session at all
--   shop 2: an OPEN (not trading) setup session
--   shop 3: an ACTIVE (trading) session: mid-session activation
--   shop 4: a CLOSING session
--   shop 5: a CLOSED session only, then a NEW open session (a shop with history)
-- No cash count, stock count, sale or other financial operation is created to make any of them eligible.

create function pg_temp.u(k integer, kind integer, n integer) returns uuid language sql immutable as $$
  select format('557%s%s000-0000-4000-8000-%s',k,kind,lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.fixture(k integer) returns void language sql security definer as $$
  insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
   (pg_temp.u(k,1,1),'authenticated','authenticated','no-attest-'||k||'-o@example.test','',now(),'{}','{}'),
   (pg_temp.u(k,1,2),'authenticated','authenticated','no-attest-'||k||'-w@example.test','',now(),'{}','{}');
  insert into public.shops(id,name) values (pg_temp.u(k,0,1),'No attestation shop '||k);
  insert into public.shop_memberships(shop_id,user_id,role) values
   (pg_temp.u(k,0,1),pg_temp.u(k,1,1),'owner'),(pg_temp.u(k,0,1),pg_temp.u(k,1,2),'worker');
  insert into public.devices(shop_id,id,first_seen_by) values
   (pg_temp.u(k,0,1),pg_temp.u(k,2,1),pg_temp.u(k,1,1)),(pg_temp.u(k,0,1),pg_temp.u(k,2,2),pg_temp.u(k,1,2));
$$;
-- who: 1 = Owner, 2 = Worker
create function pg_temp.env(k integer, n integer, who integer, op_type text, version integer, payload jsonb, session_n integer default 1)
returns jsonb language sql stable security definer as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',format('557c%s000-0000-4000-8000-%s',k,lpad(n::text,12,'0'))::uuid,
    'operationType',op_type,'payloadVersion',version,'shopId',pg_temp.u(k,0,1),'actorId',pg_temp.u(k,1,who),
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id=pg_temp.u(k,0,1) and m.user_id=pg_temp.u(k,1,who)),
    'deviceId',pg_temp.u(k,2,who),'localSequence',n,'shopSessionId',pg_temp.u(k,3,session_n),
    'clientCreatedAt','2026-11-20T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
-- Owner setup in an open (not trading) session: two products, opening stock, and costs (p1 known, p2 unknown).
create function pg_temp.prep(k integer, with_costs boolean default true) returns void language plpgsql as $$
begin
  perform public.open_shop_session(pg_temp.u(k,3,1),pg_temp.u(k,0,1));
  perform public.create_product(pg_temp.u(k,4,1),pg_temp.u(k,0,1),'Paraffin '||k,'physical','each','fixed',pg_temp.u(k,5,1),1500);
  perform public.create_product(pg_temp.u(k,4,2),pg_temp.u(k,0,1),'Bread '||k,'physical','each','fixed',pg_temp.u(k,5,2),1500);
  perform public.inventory_opening_balance(pg_temp.env(k,1,1,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u(k,6,1),'lines',jsonb_build_array(
    jsonb_build_object('lineId',pg_temp.u(k,6,2),'productId',pg_temp.u(k,4,1),'quantityThousandths','5000'),
    jsonb_build_object('lineId',pg_temp.u(k,6,3),'productId',pg_temp.u(k,4,2),'quantityThousandths','3000')))));
  if with_costs then perform pg_temp.costs(k); end if;
end $$;
create function pg_temp.costs(k integer) returns void language plpgsql as $$
begin
    perform public.inventory_costing_declaration_save_v1(pg_temp.env(k,2,1,'inventory.costing.declaration_save',1,
      jsonb_build_object('productId',pg_temp.u(k,4,1),'expectedQuantityThousandths','5000','basis','known','valueMinor','5000','evidence','Supplier invoice','expectedRevisionId',null)));
    perform public.inventory_costing_declaration_save_v1(pg_temp.env(k,3,1,'inventory.costing.declaration_save',1,
      jsonb_build_object('productId',pg_temp.u(k,4,2),'expectedQuantityThousandths','3000','basis','unknown','evidence','Old stock, no receipt','expectedRevisionId',null)));
end $$;
create function pg_temp.pay(k integer, qty1 text default '5000') returns jsonb language sql stable as $$
  select jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    jsonb_build_object('productId',pg_temp.u(k,4,1),'expectedQuantityThousandths',qty1,'basis','known','valueMinor','5000','evidence','Supplier invoice'),
    jsonb_build_object('productId',pg_temp.u(k,4,2),'expectedQuantityThousandths','3000','basis','unknown','evidence','Old stock, no receipt')))
$$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values('luna.wac.bounded.v1','TEST ONLY suite 557','pgTAP suite 557') on conflict do nothing;

select pg_temp.fixture(1); select pg_temp.fixture(2); select pg_temp.fixture(3); select pg_temp.fixture(4); select pg_temp.fixture(5);

-- ====================== shop 1: never traded, no session at all ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is((select (r->>'state')||'|'||(r->>'sessionConflict') from (select public.inventory_costing_status_v1(pg_temp.u(1,0,1)) r) x),
  'READY|false','1: the server status reader says READY for a shop that has never had a session');
select is(public.inventory_costing_activate(pg_temp.env(1,10,1,'inventory.costing.activate',1,pg_temp.pay(1)))->>'code','session_unresolved',
  '1: an activation that names a session that does not exist is parked as session_unresolved, never accepted');
reset role;
select is((select o.state||'|'||coalesce(o.result_code,'-') from public.operations o where o.shop_id=pg_temp.u(1,0,1) and o.operation_type='inventory.costing.activate'),
  'awaiting_dependencies|session_unresolved','1: the parked operation records no outcome');
select is((select count(*)::integer from private.inventory_costing_activations where shop_id=pg_temp.u(1,0,1)),0,
  '1: nothing is activated without a session (activation and its provenance require a session id)');
select is((select count(*)::integer from public.shop_sessions where shop_id=pg_temp.u(1,0,1)),0,'1: the server did not invent a session');

-- ====================== shop 2: an OPEN (not trading) setup session ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(2,1,1));
select pg_temp.prep(2);
select is((select (r->>'state')||'|'||(r->>'sessionConflict') from (select public.inventory_costing_status_v1(pg_temp.u(2,0,1)) r) x),'READY|false',
  '2: status is READY in an open, not-trading session');
select is(public.inventory_costing_activate(pg_temp.env(2,10,1,'inventory.costing.activate',1,pg_temp.pay(2)))->>'code','costing_activated',
  '2: an open session activates costing');
reset role;
select is((select state::text from public.shop_sessions where id=pg_temp.u(2,3,1)),'open','2: trading was never started');
select is((select count(*)::integer from public.shop_sessions where shop_id=pg_temp.u(2,0,1)),1,'2: still exactly one session');

-- ====================== shop 3: an ACTIVE (trading) session ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(3,1,1));
select pg_temp.prep(3);
select lives_ok($$select public.activate_shop_session('55733000-0000-4000-8000-000000000001')$$,'3: the shop is trading');
select is((select (r->>'state')||'|'||(r->>'sessionConflict') from (select public.inventory_costing_status_v1(pg_temp.u(3,0,1)) r) x),'READY|false',
  '3: status is READY in an active session');
select is(public.inventory_costing_activate(pg_temp.env(3,10,1,'inventory.costing.activate',1,pg_temp.pay(3)))->>'code','costing_activated',
  '3: mid-session activation still works');
reset role;
select is((select state::text from public.shop_sessions where id=pg_temp.u(3,3,1)),'active','3: the trading session is left active');

-- ====================== shop 4: a CLOSING session ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select pg_temp.prep(4);
reset role;
set local session_replication_role=replica;
update public.shop_sessions set state='closing' where id=pg_temp.u(4,3,1);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select is((select (r->>'state')||'|'||(r->>'sessionConflict') from (select public.inventory_costing_status_v1(pg_temp.u(4,0,1)) r) x),'BLOCKED|true',
  '4: status is BLOCKED by the closing session');
select is(public.inventory_costing_activate(pg_temp.env(4,10,1,'inventory.costing.activate',1,pg_temp.pay(4)))->>'code','session_not_active',
  '4: a closing session refuses activation');
reset role;

-- ====================== shop 5: a shop with history: CLOSED session, then a new open one ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(5,1,1));
select pg_temp.prep(5);
reset role;
set local session_replication_role=replica;
update public.shop_sessions set state='closed', closed_at=clock_timestamp(), closed_by=pg_temp.u(5,1,1) where id=pg_temp.u(5,3,1);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(5,1,1));
select is(public.inventory_costing_activate(pg_temp.env(5,10,1,'inventory.costing.activate',1,pg_temp.pay(5)))->>'code','session_not_active',
  '5: an operation bound to a CLOSED session is refused');
select is((select (r->>'state')||'|'||(r->>'sessionConflict') from (select public.inventory_costing_status_v1(pg_temp.u(5,0,1)) r) x),'READY|false',
  '5: with only a closed session on record, status is READY (a fresh session can be used)');
select lives_ok($$select public.open_shop_session('55753000-0000-4000-8000-000000000002','55750000-0000-4000-8000-000000000001')$$,
  '5: the Owner opens a new setup session');
select is(public.inventory_costing_activate(pg_temp.env(5,11,1,'inventory.costing.activate',1,pg_temp.pay(5),2))->>'code','costing_activated',
  '5: a shop with a closed session on record activates in its new open session');
reset role;
select is((select a.shop_session_id from private.inventory_costing_activations a where a.shop_id=pg_temp.u(5,0,1)),pg_temp.u(5,3,2),
  '5: the activation is bound to the new session, not the closed one');

-- ====================== nothing fabricated anywhere ======================
select is((select count(*)::integer from public.cash_counts where shop_id in (select pg_temp.u(k,0,1) from generate_series(1,5) k)),0,'no cash count was created');
select is((select count(*)::integer from public.stock_counts where shop_id in (select pg_temp.u(k,0,1) from generate_series(1,5) k)),0,'no stock count was created');
select is((select count(*)::integer from public.sales where shop_id in (select pg_temp.u(k,0,1) from generate_series(1,5) k)),0,'no sale was created');
select is((select count(*)::integer from private.inventory_costing_activations where shop_id in (select pg_temp.u(k,0,1) from generate_series(1,5) k)),3,
  'exactly the three eligible shops (open, active, new open session) activated');

select * from finish();
rollback;
