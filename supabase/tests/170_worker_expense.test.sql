begin;
-- Fixture: these suites model purchase orders created BEFORE the procurement cutover (rolled back with the transaction).
update private.procurement_policy set new_orders_allowed=true;

select no_plan();

-- Sprint 11.3 permanent manifest: Worker Expense authority, kernel policy modes,
-- origin/current membership, lane safety, read privacy and the Owner attention
-- reader. Every case runs the real SQL helpers or the real expense_record RPC.

create function pg_temp.uid(prefix text, n integer) returns uuid language sql immutable as
$$ select (prefix || '-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

create function pg_temp.mem(actor uuid, shop uuid default 'b0000000-0000-4000-8000-00000000000a') returns uuid language sql stable as
$$ select m.id from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null $$;

-- membership: NULL omits actorMembershipId (legacy / proof-less envelope).
create function pg_temp.env(op uuid, version integer, actor uuid, seq bigint, payload jsonb,
  membership uuid default null, deps jsonb default '[]'::jsonb,
  session uuid default 'b2000000-0000-4000-8000-000000000001',
  shop uuid default 'b0000000-0000-4000-8000-00000000000a',
  op_type text default 'expense.record', device uuid default 'b3000000-0000-4000-8000-000000000001')
returns jsonb language sql immutable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',op_type,'payloadVersion',version,
    'shopId',shop,'actorId',actor,'deviceId',device,'localSequence',seq,'shopSessionId',session,
    'clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds',deps,'payload',payload)
  || case when membership is null then '{}'::jsonb else jsonb_build_object('actorMembershipId',membership) end
$$;

create function pg_temp.exp(n integer, category text default 'supplies', description text default null,
  source text default 'till_cash', amount text default '500') returns jsonb language sql immutable as $$
  select jsonb_build_object('expenseId',pg_temp.uid('bb000000',n),'categoryCode',category,
    'description',coalesce(description, case category when 'purchase_transport' then 'Transport' when 'supplies' then 'Supplies'
      when 'repairs_maintenance' then 'Repairs and maintenance' when 'utilities' then 'Utilities' when 'other' then 'Other: Bread' else 'Bank charges' end),
    'amountCents',amount,'paymentSource',source)
$$;

create function pg_temp.op(n integer) returns public.operations language sql stable as $$
  select o.* from public.operations o where o.shop_id='b0000000-0000-4000-8000-00000000000a' and o.operation_id=pg_temp.uid('b6000000',n)
$$;
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claim.role','authenticated',true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.effects() returns text language sql stable as $$
  select concat_ws(',',(select count(*) from public.expenses),(select count(*) from public.cash_movements),
    (select count(*) from public.sales),(select count(*) from public.inventory_movements),(select count(*) from public.purchases))
$$;
create function pg_temp.result(env jsonb) returns text language sql as $$
  select (r->>'state')||'/'||(r->>'code') from (select public.expense_record(env) r) x
$$;
create function pg_temp.state(n integer) returns text language sql stable as $$
  select state||'/'||result_code from pg_temp.op(n)
$$;
-- Insert a pre-migration style waiting operation exactly as the old kernel left it.
create function pg_temp.legacy_awaiting(op uuid, version integer, actor uuid, role_snapshot public.shop_role, seq bigint,
  session uuid, payload jsonb, deps jsonb, code text default 'dependencies_pending') returns void language plpgsql as $$
declare shop uuid := 'b0000000-0000-4000-8000-00000000000a'; e jsonb; h bytea;
begin
  e := pg_temp.env(op, version, actor, seq, payload, null, deps, session);
  h := private.operation_semantic_hash(private.parse_operation_envelope(e));
  perform set_config('avyl.operation_claim', shop::text || ':' || op::text, true);
  insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,
    device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
  values (shop,op,'expense.record',version,1,h,1,actor,role_snapshot,'b3000000-0000-4000-8000-000000000001',seq,session,'2026-10-12T10:00:00+02:00','Africa/Johannesburg','claimed');
  insert into public.operation_payloads(shop_id,operation_id,payload) values (shop,op,payload);
  insert into public.operation_dependencies(shop_id,operation_id,depends_on_operation_id)
    select shop,op,(value#>>'{}')::uuid from jsonb_array_elements(deps) d(value);
  update public.operations set state='awaiting_dependencies',result_code=code,processed_at=clock_timestamp() where shop_id=shop and operation_id=op;
  perform set_config('avyl.operation_claim','',true);
end $$;
grant execute on all functions in schema pg_temp to authenticated;

-- ---------------------------------------------------------------------------
-- 1. Registry and policy helpers
-- ---------------------------------------------------------------------------
select is(private.operation_execution_policy('sale.create',2),
  '{"membershipProvenance":"unchecked","dependencies":"allow_wait","missingSession":"await","gate":null}'::jsonb,'sale.create v2 keeps the default kernel policy');
select is(private.operation_execution_policy('sale.create',3),private.operation_execution_policy('sale.create',2),'sale.create v3 (credit) keeps the default kernel policy');
select is(private.operation_execution_policy('inventory.write_off',1),private.operation_execution_policy('sale.create',2),'unlisted operation types keep the default policy');
select is(private.operation_execution_policy('expense.record',1),
  '{"membershipProvenance":"checked_when_present","dependencies":"allow_wait","missingSession":"await","gate":"expense_worker_v1"}'::jsonb,'expense v1 uses the Worker v1 gate');
select is(private.operation_execution_policy('expense.record',2),
  '{"membershipProvenance":"required","dependencies":"require_empty","missingSession":"terminal_needs_attention","gate":null}'::jsonb,'expense v2 uses the strict policy');
select is(private.run_operation_gate('expense_worker_v1','worker'),'not_authorized','the Worker v1 gate denies a Worker');
select is(private.run_operation_gate('expense_worker_v1','owner'),null,'the Worker v1 gate passes an Owner');
select is(private.run_operation_gate(null,'worker'),null,'no gate never denies');

select is((select array_agg(code order by code) from public.expense_categories),
  array['bank_charges','communications','other','purchase_payment','purchase_transport','rent','repairs_maintenance','security','supplies','utilities','wages'],
  'the canonical category universe contains the seven original plus four approved Owner codes');
select is((select array_agg(code order by code) from public.expense_categories where private.worker_expense_category_allowed(code)),
  array['other','purchase_transport','repairs_maintenance','supplies','utilities'],'exactly five categories are Worker-allowed');
select ok(not private.worker_expense_category_allowed('bank_charges') and not private.worker_expense_category_allowed('purchase_payment')
  and not private.worker_expense_category_allowed('unknown') and not private.worker_expense_category_allowed(null),'bank_charges, purchase_payment, unknown and null are not Worker-allowed');
select is(private.worker_expense_canonical_description('purchase_transport'),'Transport','Transport label is frozen');
select is(private.worker_expense_canonical_description('repairs_maintenance'),'Repairs and maintenance','Repairs label is frozen');
select is(private.worker_expense_canonical_description('other','  Bread   and  milk '),'Other: Bread and milk','Other note is normalized into the canonical description');
select is(private.worker_expense_canonical_description('other',null),null,'Other without a note has no canonical description');
select is(private.worker_expense_canonical_description('bank_charges'),null,'a non-Worker category has no canonical description');

select ok(private.worker_expense_note_valid('Bread'),'a plain note is valid');
select ok(not private.worker_expense_note_valid(''),'an empty note is invalid');
select ok(not private.worker_expense_note_valid('   '||chr(160)||chr(8195)),'a whitespace-only note (incl. NBSP and em space) is invalid');
select ok(private.worker_expense_note_valid(repeat('a',60)),'a 60 character note is valid');
select ok(not private.worker_expense_note_valid(repeat('a',61)),'a 61 character note is invalid');
select ok(not private.worker_expense_note_valid('Bread'||chr(7)),'a control character is rejected');
select ok(not private.worker_expense_note_valid('Bread'||chr(127)),'DEL is rejected');
select ok(not private.worker_expense_note_valid('Bread'||chr(8203)),'a zero-width space is rejected');
select ok(not private.worker_expense_note_valid('80'||chr(8205)||'01015009087'),'a zero-width joiner hidden inside digits is rejected');
select ok(not private.worker_expense_note_valid('Bread'||chr(65279)),'a byte-order mark is rejected');
select ok(not private.worker_expense_note_valid('8001015009087'),'13 contiguous digits are rejected');
select ok(private.worker_expense_note_valid('123456789012'),'12 contiguous digits are accepted (documented limit)');
select ok(private.worker_expense_note_valid('Phone 07212345678'),'an 11-digit phone number is accepted (documented limit)');
select ok(not private.worker_expense_note_valid('800101 5009 087'),'space separated ID-like digits are rejected');
select ok(not private.worker_expense_note_valid('800101'||chr(160)||'5009'||chr(160)||'087'),'NBSP separated ID-like digits are rejected');
select ok(not private.worker_expense_note_valid('800101-5009-087'),'hyphen separated ID-like digits are rejected');
select ok(not private.worker_expense_note_valid('800101'||chr(8208)||'5009'||chr(8208)||'087') and not private.worker_expense_note_valid('800101'||chr(8211)||'5009'||chr(8211)||'087'),'U+2010 and U+2013 separated digits are rejected');
select ok(not private.worker_expense_note_valid('80.01.01/5009_087'),'mixed period, slash and underscore separators are rejected');
select ok(not private.worker_expense_note_valid('8-0-0-1-0-1-5-0-0-9-0-8-7'),'finely grouped digits are rejected');
select ok(not private.worker_expense_note_valid('800101--5009--087'),'doubled separators cannot hide a digit run');

select is(private.expense_worker_violation(pg_temp.exp(1)),null,'canonical Worker expense passes');
select is(private.expense_worker_violation(pg_temp.exp(1,'other')),null,'canonical Other expense passes');
select is(private.expense_worker_violation(pg_temp.exp(1,'supplies',null,'non_till')),'rejected:not_authorized','Worker non_till is rejected not_authorized');
select is(private.expense_worker_violation(pg_temp.exp(1,'bank_charges',null,'non_till')),'rejected:not_authorized','Worker bank_charges non_till is rejected not_authorized');
select is(private.expense_worker_violation(pg_temp.exp(1,'bank_charges')),'needs_attention:not_authorized','Worker bank_charges till_cash needs attention not_authorized');
select is(private.expense_worker_violation(pg_temp.exp(1,'supplies','Cleaning')),'rejected:invalid_payload','non-canonical fixed-category description is invalid_payload');
select is(private.expense_worker_violation(pg_temp.exp(1,'supplies','Supplies: extra')),'rejected:invalid_payload','extra text on a fixed category is invalid_payload');
select is(private.expense_worker_violation(pg_temp.exp(1,'other','Bread')),'rejected:invalid_payload','Other without the canonical prefix is invalid_payload');
select is(private.expense_worker_violation(pg_temp.exp(1,'other','Other: ')),'rejected:invalid_payload','Other with an empty note is invalid_payload');
select is(private.expense_worker_violation(pg_temp.exp(1,'other','Other: Bread  and')),'rejected:invalid_payload','Other with a non-normalized note is invalid_payload');
select is(private.expense_worker_violation(pg_temp.exp(1,'other','Other: 8001015009087')),'rejected:invalid_payload','Other with an ID-like note is invalid_payload');

-- ---------------------------------------------------------------------------
-- 2. Fixtures
-- ---------------------------------------------------------------------------
insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
select pg_temp.uid('b1000000',n),'authenticated','authenticated','w113-'||n||'@example.test','',now(),'{}','{}' from generate_series(1,9) n;
insert into public.shops(id,name) values ('b0000000-0000-4000-8000-00000000000a','Expense shop A'),('b0000000-0000-4000-8000-00000000000b','Expense shop B');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',1),'owner'),
 ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',2),'worker'),
 ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',3),'worker'),
 ('b0000000-0000-4000-8000-00000000000b',pg_temp.uid('b1000000',4),'owner'),
 ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',5),'owner'),
 ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',6),'worker'),
 ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',7),'owner'),
 ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',8),'worker');
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',1));
select lives_ok($$select public.create_product('b4000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-00000000000a','Expense paraffin','physical','litre','fixed','b5000000-0000-4000-8000-000000000001',1200)$$,'owner creates a product');
select lives_ok($$select public.open_shop_session(pg_temp.uid('b2000000',1),'b0000000-0000-4000-8000-00000000000a')$$,'owner opens the shop A session');
select lives_ok($$select public.activate_shop_session(pg_temp.uid('b2000000',1))$$,'the shop A session is ACTIVE');
-- Canonical stock opening precedes physical Sales (Sprint 11.4). A dedicated device keeps the
-- expense device fixtures unchanged, because operation claims auto-enroll the acting member.
reset role;
insert into public.devices(shop_id,id,first_seen_by) values('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b3000000',9),pg_temp.uid('b1000000',1));
set local role authenticated;
select lives_ok($$select public.inventory_opening_balance(pg_temp.env(pg_temp.uid('bf000000',1),1,pg_temp.uid('b1000000',1),1,jsonb_build_object('openingId',pg_temp.uid('bf000000',2),'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('bf000000',3),'productId','b4000000-0000-4000-8000-000000000001','quantityThousandths','5000'))),null,'[]'::jsonb,'b2000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-00000000000a','inventory.opening_balance',pg_temp.uid('b3000000',9)))$$,'owner opens expense-fixture paraffin stock before Sales');
select pg_temp.act(pg_temp.uid('b1000000',4));
select lives_ok($$select public.open_shop_session(pg_temp.uid('b2000000',9),'b0000000-0000-4000-8000-00000000000b')$$,'shop B owner opens a session');
reset role;
update public.shop_memberships set revoked_at=clock_timestamp() where user_id=pg_temp.uid('b1000000',5);

-- ---------------------------------------------------------------------------
-- 3. Worker v1 is denied; Owner v1 is unchanged; the purchase slot stays free
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',1));
select lives_ok($$select public.create_supplier(pg_temp.uid('b7000000',1),'b0000000-0000-4000-8000-00000000000a','Supplier P')$$,'owner creates a supplier');
select is(public.purchase_record(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('b6000000',900),'operationType','purchase.record','payloadVersion',1,
  'shopId','b0000000-0000-4000-8000-00000000000a','actorId',pg_temp.uid('b1000000',1),'deviceId','b3000000-0000-4000-8000-000000000001','localSequence',900,
  'shopSessionId',pg_temp.uid('b2000000',1),'clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('purchaseId',pg_temp.uid('b8000000',1),'supplierId',pg_temp.uid('b7000000',1),'purchaseDate','2026-10-12',
   'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('b8100000',1),'productId','b4000000-0000-4000-8000-000000000001','quantityThousandths','1000','lineCostCents','5000')))))->>'code','purchase_recorded','a purchase exists for the payment-slot test');
select pg_temp.act(pg_temp.uid('b1000000',2));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',1),1,pg_temp.uid('b1000000',2),1,pg_temp.exp(1,'purchase_payment','Pay supplier')||jsonb_build_object('purchaseId',pg_temp.uid('b8000000',1)),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/not_authorized','Worker v1 purchase_payment is denied not_authorized');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',2),1,pg_temp.uid('b1000000',2),2,pg_temp.exp(2,'supplies',null,'non_till'))),'rejected/not_authorized','Worker v1 non_till without provenance is denied not_authorized');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',3),1,pg_temp.uid('b1000000',2),3,pg_temp.exp(3,'supplies','Plain valid v1 text'))),'rejected/not_authorized','Worker v1 with an otherwise valid payload is denied');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',4),1,pg_temp.uid('b1000000',2),4,pg_temp.exp(4,'utilities','Utilities'),null,'[]'::jsonb,pg_temp.uid('b2000000',999))),'rejected/not_authorized','Worker v1 against a fabricated session is denied before any session probe');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',5),1,pg_temp.uid('b1000000',2),5,pg_temp.exp(5,'supplies'),null,jsonb_build_array(pg_temp.uid('b6000000',777)))),'rejected/not_authorized','Worker v1 with a dependency is denied before any dependency is stored');
reset role;
select is((select count(*)::integer from public.operation_dependencies where operation_id in (pg_temp.uid('b6000000',1),pg_temp.uid('b6000000',5))),0,'denied Worker v1 operations wrote no dependency rows');
select is((select count(*)::integer from public.expenses where shop_id='b0000000-0000-4000-8000-00000000000a'),0,'Worker v1 created zero expenses');
select is((select count(*)::integer from public.cash_movements where shop_id='b0000000-0000-4000-8000-00000000000a'),0,'Worker v1 created zero cash movements');
select is((select jsonb_build_array(state,result_code) from pg_temp.op(1)),'["rejected","not_authorized"]'::jsonb,'denied Worker v1 is a durable terminal result');
select ok((select actor_role='worker' from pg_temp.op(1)),'the audit role snapshot is retained');
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',1));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',6),1,pg_temp.uid('b1000000',1),6,pg_temp.exp(6,'purchase_payment','Pay supplier')||jsonb_build_object('purchaseId',pg_temp.uid('b8000000',1)),pg_temp.mem(pg_temp.uid('b1000000',1)))),'accepted/expense_recorded','Owner v1 purchase_payment on the same purchase is accepted: the slot was never consumed');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',7),1,pg_temp.uid('b1000000',1),7,pg_temp.exp(7,'utilities','Generator fuel','non_till'))),'accepted/expense_recorded','Owner v1 non_till is accepted (compatibility)');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',8),1,pg_temp.uid('b1000000',1),8,pg_temp.exp(8,'supplies','Free text goes here'))),'accepted/expense_recorded','Owner v1 free-text description is accepted (compatibility)');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',9),1,pg_temp.uid('b1000000',1),9,pg_temp.exp(9,'supplies','Another'),pg_temp.uid('b9000000',1))),'rejected/not_authorized','Owner v1 carrying a foreign membership id is rejected');
reset role;
select is((select count(*)::integer from public.cash_movements where operation_id=pg_temp.uid('b6000000',6)),1,'the accepted till-cash Owner v1 purchase payment moves till cash exactly once');

-- ---------------------------------------------------------------------------
-- 4. Worker v2 policy through the real RPC
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',2));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',20),2,pg_temp.uid('b1000000',2),20,pg_temp.exp(20,'purchase_transport'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'accepted/expense_recorded','Worker v2 Transport is accepted');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',21),2,pg_temp.uid('b1000000',2),21,pg_temp.exp(21,'supplies'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'accepted/expense_recorded','Worker v2 Supplies is accepted');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',22),2,pg_temp.uid('b1000000',2),22,pg_temp.exp(22,'repairs_maintenance'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'accepted/expense_recorded','Worker v2 Repairs and maintenance is accepted');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',23),2,pg_temp.uid('b1000000',2),23,pg_temp.exp(23,'utilities'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'accepted/expense_recorded','Worker v2 Utilities is accepted');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',24),2,pg_temp.uid('b1000000',2),24,pg_temp.exp(24,'other'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'accepted/expense_recorded','Worker v2 Other with a canonical note is accepted');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',25),2,pg_temp.uid('b1000000',2),25,pg_temp.exp(25,'bank_charges'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'needs_attention/not_authorized','Worker v2 bank_charges till_cash needs attention not_authorized');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',26),2,pg_temp.uid('b1000000',2),26,pg_temp.exp(26,'bank_charges',null,'non_till'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/not_authorized','Worker v2 bank_charges non_till is rejected not_authorized');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',27),2,pg_temp.uid('b1000000',2),27,pg_temp.exp(27,'supplies',null,'non_till'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/not_authorized','Worker v2 non_till is rejected not_authorized');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',28),2,pg_temp.uid('b1000000',2),28,pg_temp.exp(28,'purchase_transport')||jsonb_build_object('purchaseId',pg_temp.uid('b8000000',1)),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/invalid_payload','Worker v2 purchaseId is rejected invalid_payload');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',29),2,pg_temp.uid('b1000000',2),29,pg_temp.exp(29,'purchase_payment','Pay supplier'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/invalid_payload','Worker v2 purchase_payment is rejected invalid_payload');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',30),2,pg_temp.uid('b1000000',2),30,pg_temp.exp(30,'mystery','Mystery'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/invalid_payload','Worker v2 unknown category is rejected invalid_payload');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',31),2,pg_temp.uid('b1000000',2),31,pg_temp.exp(31,'supplies','Cleaning supplies'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/invalid_payload','Worker v2 non-canonical description is rejected invalid_payload');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',32),2,pg_temp.uid('b1000000',2),32,pg_temp.exp(32,'other','Other: Bread  rolls'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/invalid_payload','Worker v2 non-normalized Other note is rejected invalid_payload');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',33),2,pg_temp.uid('b1000000',2),33,pg_temp.exp(33,'supplies')||'{"extra":1}',pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/invalid_payload','Worker v2 unknown payload field is rejected invalid_payload');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',34),2,pg_temp.uid('b1000000',2),34,pg_temp.exp(34,'supplies',null,'till_cash','0'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/invalid_payload','Worker v2 zero amount is rejected invalid_payload');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',35),2,pg_temp.uid('b1000000',2),35,pg_temp.exp(35,'supplies'),null)),'rejected/not_authorized','Worker v2 without membership provenance is rejected not_authorized');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',20),2,pg_temp.uid('b1000000',2),20,pg_temp.exp(20,'purchase_transport'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'accepted/expense_recorded','same operation, same hash replays the canonical result');
select is(public.expense_record(pg_temp.env(pg_temp.uid('b6000000',20),2,pg_temp.uid('b1000000',2),20,pg_temp.exp(20,'purchase_transport'),pg_temp.mem(pg_temp.uid('b1000000',2))))->>'replayed','true','the replay is flagged as a replay');
select is(public.expense_record(pg_temp.env(pg_temp.uid('b6000000',20),2,pg_temp.uid('b1000000',2),20,pg_temp.exp(20,'purchase_transport',null,'till_cash','501'),pg_temp.mem(pg_temp.uid('b1000000',2))))->>'code','operation_id_conflict','a changed amount under the same operation ID is a conflict');
reset role;
select is((select count(*)::integer from public.expenses where operation_id between pg_temp.uid('b6000000',20) and pg_temp.uid('b6000000',24)),5,'exactly one expense per accepted Worker v2 operation');
select is((select count(*)::integer from public.cash_movements where operation_id between pg_temp.uid('b6000000',20) and pg_temp.uid('b6000000',24) and movement_type='cash_expense' and direction='out'),5,'exactly one negative till movement per accepted Worker v2 operation');
select is((select sum(delta_cents)::text from public.cash_movements where operation_id between pg_temp.uid('b6000000',20) and pg_temp.uid('b6000000',24)),'-2500','the movements are exact negative cents');
select is((select count(*)::integer from public.expenses where operation_id between pg_temp.uid('b6000000',25) and pg_temp.uid('b6000000',35)),0,'no refused Worker v2 operation created an expense');
select is((select count(*)::integer from public.cash_movements where operation_id between pg_temp.uid('b6000000',25) and pg_temp.uid('b6000000',35)),0,'no refused Worker v2 operation created a cash movement');
select is((select count(*)::integer from public.inventory_movements where operation_id between pg_temp.uid('b6000000',20) and pg_temp.uid('b6000000',35)),0,'Worker expenses have no inventory effect');
select is((select count(*)::integer from public.expenses where operation_id between pg_temp.uid('b6000000',20) and pg_temp.uid('b6000000',24) and purchase_id is not null),0,'Worker expenses have no purchase link');
select is((select description from public.expenses where operation_id=pg_temp.uid('b6000000',24)),'Other: Bread','the frozen canonical description is stored');

-- One expense ID can never become two expenses, even under a different operation.
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',2));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',36),2,pg_temp.uid('b1000000',2),36,pg_temp.exp(20,'purchase_transport'),pg_temp.mem(pg_temp.uid('b1000000',2)))),'rejected/entity_id_conflict','the same expenseId under a different operation is entity_id_conflict');
reset role;
select is((select count(*)::integer from public.expenses where id=pg_temp.uid('bb000000',20)),1,'the shared expenseId owns exactly one expense');
select is((select count(*)::integer from public.cash_movements where expense_id=pg_temp.uid('bb000000',20)),1,'the shared expenseId owns exactly one cash movement');

-- ---------------------------------------------------------------------------
-- 5. Dependencies are validated before any dependency row
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',2));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',40),2,pg_temp.uid('b1000000',2),40,pg_temp.exp(40),pg_temp.mem(pg_temp.uid('b1000000',2)),jsonb_build_array(pg_temp.uid('b6000000',20)))),'rejected/invalid_payload','Worker v2 with an accepted dependency is rejected invalid_payload');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',41),2,pg_temp.uid('b1000000',2),41,pg_temp.exp(41),pg_temp.mem(pg_temp.uid('b1000000',2)),jsonb_build_array(pg_temp.uid('b6000000',888)))),'rejected/invalid_payload','Worker v2 with an unknown dependency never waits: rejected invalid_payload');
select pg_temp.act(pg_temp.uid('b1000000',1));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',42),2,pg_temp.uid('b1000000',1),42,pg_temp.exp(42,'supplies','Owner text'),pg_temp.mem(pg_temp.uid('b1000000',1)),jsonb_build_array(pg_temp.uid('b6000000',888)))),'rejected/invalid_payload','Owner v2 with dependencies is narrowed to rejected invalid_payload (lane safety)');
reset role;
select is((select count(*)::integer from public.operation_dependencies where operation_id in (pg_temp.uid('b6000000',40),pg_temp.uid('b6000000',41),pg_temp.uid('b6000000',42))),0,'zero dependency rows exist for the rejected expense v2 operations');
select is((select count(*)::integer from public.operations where operation_type='expense.record' and payload_version=2 and state='awaiting_dependencies'),0,'no expense v2 operation is awaiting dependencies');

-- ---------------------------------------------------------------------------
-- 6. Missing, other-shop and non-ACTIVE sessions
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',2));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',50),2,pg_temp.uid('b1000000',2),50,pg_temp.exp(50),pg_temp.mem(pg_temp.uid('b1000000',2)),'[]'::jsonb,pg_temp.uid('b2000000',404))),'needs_attention/session_unresolved','a missing session is Needs Attention session_unresolved, never awaiting');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',51),2,pg_temp.uid('b1000000',2),51,pg_temp.exp(51),pg_temp.mem(pg_temp.uid('b1000000',2)),'[]'::jsonb,pg_temp.uid('b2000000',9))),'needs_attention/session_unresolved','another shop''s session is the same session_unresolved result');
select is((public.expense_record(pg_temp.env(pg_temp.uid('b6000000',52),2,pg_temp.uid('b1000000',2),52,pg_temp.exp(52),pg_temp.mem(pg_temp.uid('b1000000',2)),'[]'::jsonb,pg_temp.uid('b2000000',404))) - 'operationId' - 'payloadHash' - 'receivedAt' - 'processedAt'),
  (public.expense_record(pg_temp.env(pg_temp.uid('b6000000',53),2,pg_temp.uid('b1000000',2),53,pg_temp.exp(53),pg_temp.mem(pg_temp.uid('b1000000',2)),'[]'::jsonb,pg_temp.uid('b2000000',9))) - 'operationId' - 'payloadHash' - 'receivedAt' - 'processedAt'),
  'missing and other-shop session bodies are identical (no existence oracle)');
select pg_temp.act(pg_temp.uid('b1000000',1));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',54),2,pg_temp.uid('b1000000',1),54,pg_temp.exp(54,'supplies','Owner text'),pg_temp.mem(pg_temp.uid('b1000000',1)),'[]'::jsonb,pg_temp.uid('b2000000',404))),'needs_attention/session_unresolved','Owner v2 with a missing session is Needs Attention (lane safety)');
reset role;
select is((select state||'/'||result_code from pg_temp.op(50)),'needs_attention/session_unresolved','the missing-session result is durable');
select is((select shop_session_id from pg_temp.op(50)),pg_temp.uid('b2000000',404),'the original session identifier is retained');
select is((select count(*)::integer from public.expenses where operation_id between pg_temp.uid('b6000000',50) and pg_temp.uid('b6000000',54)),0,'session failures created zero expenses');
select is((select count(*)::integer from public.cash_movements where operation_id between pg_temp.uid('b6000000',50) and pg_temp.uid('b6000000',54)),0,'session failures created zero cash movements');

-- Malformed or non-till submissions that still end Needs Attention (the kernel resolves
-- the session before shape validation) must never become amount-bearing attention rows.
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',2));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',55),2,pg_temp.uid('b1000000',2),55,pg_temp.exp(55,'supplies',null,'till_cash','12.5'),pg_temp.mem(pg_temp.uid('b1000000',2)),'[]'::jsonb,pg_temp.uid('b2000000',404))),'needs_attention/session_unresolved','malformed amount with a missing session ends Needs Attention');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',56),2,pg_temp.uid('b1000000',2),56,pg_temp.exp(56,'mystery','Mystery'),pg_temp.mem(pg_temp.uid('b1000000',2)),'[]'::jsonb,pg_temp.uid('b2000000',404))),'needs_attention/session_unresolved','unknown category with a missing session ends Needs Attention');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',57),2,pg_temp.uid('b1000000',2),57,pg_temp.exp(57,'supplies')||jsonb_build_object('purchaseId',pg_temp.uid('b8000000',1)),pg_temp.mem(pg_temp.uid('b1000000',2)),'[]'::jsonb,pg_temp.uid('b2000000',404))),'needs_attention/session_unresolved','purchaseId payload with a missing session ends Needs Attention');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',58),2,pg_temp.uid('b1000000',2),58,pg_temp.exp(58,'supplies')||'{"note":"secret raw note"}',pg_temp.mem(pg_temp.uid('b1000000',2)),'[]'::jsonb,pg_temp.uid('b2000000',404))),'needs_attention/session_unresolved','extra-field payload with a missing session ends Needs Attention');
select pg_temp.act(pg_temp.uid('b1000000',1));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',59),2,pg_temp.uid('b1000000',1),59,pg_temp.exp(59,'supplies','Owner non till','non_till'),pg_temp.mem(pg_temp.uid('b1000000',1)),'[]'::jsonb,pg_temp.uid('b2000000',404))),'needs_attention/session_unresolved','Owner non_till with a missing session ends Needs Attention');
reset role;

-- ---------------------------------------------------------------------------
-- 7. Owner v2 compatibility
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',1));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',60),2,pg_temp.uid('b1000000',1),60,pg_temp.exp(60,'bank_charges','Monthly bank fee','non_till'),pg_temp.mem(pg_temp.uid('b1000000',1)))),'accepted/expense_recorded','Owner v2 bank_charges non_till is accepted');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',61),2,pg_temp.uid('b1000000',1),61,pg_temp.exp(61,'bank_charges','Card machine fee'),pg_temp.mem(pg_temp.uid('b1000000',1)))),'accepted/expense_recorded','Owner v2 bank_charges till_cash is accepted');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',62),2,pg_temp.uid('b1000000',1),62,pg_temp.exp(62,'other','Anything the Owner writes'),pg_temp.mem(pg_temp.uid('b1000000',1)))),'accepted/expense_recorded','Owner v2 free-text description is accepted');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',63),2,pg_temp.uid('b1000000',1),63,pg_temp.exp(63,'supplies','Owner text'))),'rejected/not_authorized','Owner v2 without provenance is rejected (strict origin/current policy)');
reset role;
select is((select count(*)::integer from public.cash_movements where operation_id=pg_temp.uid('b6000000',60)),0,'Owner v2 non_till moves no till cash');
select is((select count(*)::integer from public.cash_movements where operation_id=pg_temp.uid('b6000000',61)),1,'Owner v2 till_cash moves till cash once');

-- ---------------------------------------------------------------------------
-- 8. Legacy waiting Expense operations terminalize on replay
-- ---------------------------------------------------------------------------
select pg_temp.legacy_awaiting(pg_temp.uid('b6000000',70),2,pg_temp.uid('b1000000',2),'worker',70,pg_temp.uid('b2000000',1),pg_temp.exp(70),jsonb_build_array(pg_temp.uid('b6000000',999)));
select pg_temp.legacy_awaiting(pg_temp.uid('b6000000',71),2,pg_temp.uid('b1000000',2),'worker',71,pg_temp.uid('b2000000',404),pg_temp.exp(71),'[]'::jsonb,'session_unresolved');
select pg_temp.legacy_awaiting(pg_temp.uid('b6000000',72),2,pg_temp.uid('b1000000',1),'owner',72,pg_temp.uid('b2000000',404),pg_temp.exp(72,'supplies','Owner'),'[]'::jsonb,'session_unresolved');
select pg_temp.legacy_awaiting(pg_temp.uid('b6000000',73),1,pg_temp.uid('b1000000',2),'worker',73,pg_temp.uid('b2000000',1),
  pg_temp.exp(73,'purchase_payment','Pay supplier')||jsonb_build_object('purchaseId',pg_temp.uid('b8000000',1)),jsonb_build_array(pg_temp.uid('b6000000',999)));
select pg_temp.legacy_awaiting(pg_temp.uid('b6000000',74),1,pg_temp.uid('b1000000',1),'owner',74,pg_temp.uid('b2000000',1),
  pg_temp.exp(74,'utilities','Generator fuel','non_till'),jsonb_build_array(pg_temp.uid('b6000000',6)));
select pg_temp.legacy_awaiting(pg_temp.uid('b6000000',75),1,pg_temp.uid('b1000000',1),'owner',75,pg_temp.uid('b2000000',1),
  pg_temp.exp(75,'utilities','Waiting forever','non_till'),jsonb_build_array(pg_temp.uid('b6000000',998)));
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',2));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',70),2,pg_temp.uid('b1000000',2),70,pg_temp.exp(70),null,jsonb_build_array(pg_temp.uid('b6000000',999)))),'rejected/invalid_payload','a legacy waiting v2 expense with dependencies terminalizes invalid_payload on replay');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',71),2,pg_temp.uid('b1000000',2),71,pg_temp.exp(71),null,'[]'::jsonb,pg_temp.uid('b2000000',404))),'needs_attention/session_unresolved','a legacy waiting v2 expense with a missing session terminalizes session_unresolved on replay');
select pg_temp.act(pg_temp.uid('b1000000',1));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',72),2,pg_temp.uid('b1000000',1),72,pg_temp.exp(72,'supplies','Owner'),null,'[]'::jsonb,pg_temp.uid('b2000000',404))),'needs_attention/session_unresolved','a legacy waiting Owner v2 expense terminalizes the same way');
select pg_temp.act(pg_temp.uid('b1000000',2));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',73),1,pg_temp.uid('b1000000',2),73,pg_temp.exp(73,'purchase_payment','Pay supplier')||jsonb_build_object('purchaseId',pg_temp.uid('b8000000',1)),null,jsonb_build_array(pg_temp.uid('b6000000',999)))),'rejected/not_authorized','a legacy waiting Worker v1 expense terminalizes not_authorized on replay');
select pg_temp.act(pg_temp.uid('b1000000',1));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',74),1,pg_temp.uid('b1000000',1),74,pg_temp.exp(74,'utilities','Generator fuel','non_till'),null,jsonb_build_array(pg_temp.uid('b6000000',6)))),'accepted/expense_recorded','a legacy waiting Owner v1 expense whose dependency is accepted still executes (compatibility)');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',75),1,pg_temp.uid('b1000000',1),75,pg_temp.exp(75,'utilities','Waiting forever','non_till'),null,jsonb_build_array(pg_temp.uid('b6000000',998)))),'awaiting_dependencies/dependencies_pending','a legacy Owner v1 expense with an unresolved dependency keeps its existing waiting behaviour');
reset role;
select is((select count(*)::integer from public.operations where operation_type='expense.record' and payload_version=2 and state='awaiting_dependencies'),0,'no v2 expense remains waiting after replay');
select is((select count(*)::integer from public.expenses where operation_id in (pg_temp.uid('b6000000',70),pg_temp.uid('b6000000',71),pg_temp.uid('b6000000',72),pg_temp.uid('b6000000',73))),0,'terminalized legacy rows created zero expenses');

-- ---------------------------------------------------------------------------
-- 9. B1: a Worker-origin waiting v1 never gains Owner authority through promotion
-- ---------------------------------------------------------------------------
select pg_temp.legacy_awaiting(pg_temp.uid('b6000000',80),1,pg_temp.uid('b1000000',6),'worker',80,pg_temp.uid('b2000000',1),
  pg_temp.exp(80,'purchase_payment','Pay supplier')||jsonb_build_object('purchaseId',pg_temp.uid('b8000000',1)),jsonb_build_array(pg_temp.uid('b6000000',6)));
select pg_temp.legacy_awaiting(pg_temp.uid('b6000000',81),1,pg_temp.uid('b1000000',7),'owner',81,pg_temp.uid('b2000000',1),
  pg_temp.exp(81,'utilities','Generator fuel','non_till'),jsonb_build_array(pg_temp.uid('b6000000',6)));
-- Promote user 6 (Worker -> Owner) and demote user 7 (Owner -> Worker) through revoke + recreate.
update public.shop_memberships set revoked_at=clock_timestamp() where user_id in (pg_temp.uid('b1000000',6),pg_temp.uid('b1000000',7)) and revoked_at is null;
insert into public.shop_memberships(shop_id,user_id,role,created_at) values
 ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',6),'owner',clock_timestamp()),
 ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',7),'worker',clock_timestamp());
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',6));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',80),1,pg_temp.uid('b1000000',6),80,pg_temp.exp(80,'purchase_payment','Pay supplier')||jsonb_build_object('purchaseId',pg_temp.uid('b8000000',1)),pg_temp.mem(pg_temp.uid('b1000000',6)),jsonb_build_array(pg_temp.uid('b6000000',6)))),'rejected/not_authorized','B1: Worker-origin waiting v1 replayed after promotion is rejected not_authorized (kernel, terminal)');
select pg_temp.act(pg_temp.uid('b1000000',7));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',81),1,pg_temp.uid('b1000000',7),81,pg_temp.exp(81,'utilities','Generator fuel','non_till'),pg_temp.mem(pg_temp.uid('b1000000',7)),jsonb_build_array(pg_temp.uid('b6000000',6)))),'rejected/not_authorized','Owner-origin waiting v1 replayed after demotion is rejected (origin differs from current)');
reset role;
select is((select count(*)::integer from public.expenses where operation_id in (pg_temp.uid('b6000000',80),pg_temp.uid('b6000000',81))),0,'promotion and demotion replays created zero expenses');
select is((select count(*)::integer from public.expenses where purchase_id=pg_temp.uid('b8000000',1) and category_code='purchase_payment' and operation_id<>pg_temp.uid('b6000000',6)),0,'no second purchase payment exists: the slot is held only by the legitimate Owner v1 payment');
select is(pg_temp.state(80),'rejected/not_authorized','the promoted Worker row is durable terminal');

-- ---------------------------------------------------------------------------
-- 10. Membership rotation: preservation only, never execution
-- ---------------------------------------------------------------------------
-- User 8: Worker membership M1 enrolls the device, is revoked, and a new Owner membership M2 is created.
create temp table rotation as select pg_temp.mem(pg_temp.uid('b1000000',8)) as old_membership;
grant select on rotation to authenticated;
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',8));
select lives_ok($$select public.register_device_actor('b0000000-0000-4000-8000-00000000000a','b3000000-0000-4000-8000-000000000001')$$,'the Worker enrolls the shared device under M1');
reset role;
update public.shop_memberships set revoked_at=clock_timestamp() where id=(select old_membership from rotation);
insert into public.shop_memberships(shop_id,user_id,role,created_at) values ('b0000000-0000-4000-8000-00000000000a',pg_temp.uid('b1000000',8),'owner',clock_timestamp());
create temp table before_rotation as select pg_temp.effects() as value;
grant select on before_rotation to authenticated;
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',8));
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',90),2,pg_temp.uid('b1000000',8),90,pg_temp.exp(90,'supplies'),(select old_membership from rotation))),'needs_attention/actor_membership_revoked','a queued old-membership v2 expense is preserved as actor_membership_revoked, never executed under the new Owner membership');
select is(public.expense_record(pg_temp.env(pg_temp.uid('b6000000',90),2,pg_temp.uid('b1000000',8),90,pg_temp.exp(90,'supplies'),(select old_membership from rotation)))->>'replayed','true','the preserved result replays');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',91),2,pg_temp.uid('b1000000',8),91,pg_temp.exp(91,'bank_charges','Bank fee','non_till'),(select old_membership from rotation))),'needs_attention/actor_membership_revoked','Owner privileges of the new membership cannot execute the old Worker intent');
select throws_ok($$select public.expense_record(pg_temp.env(pg_temp.uid('b6000000',92),2,pg_temp.uid('b1000000',8),92,pg_temp.exp(92,'supplies'),pg_temp.uid('b9000000',77)))$$,'42501','not_authorized','a membership id that was never this actor''s is a generic denial');
select is(pg_temp.result(pg_temp.env(pg_temp.uid('b6000000',93),2,pg_temp.uid('b1000000',8),93,pg_temp.exp(93,'supplies','Owner now'),pg_temp.mem(pg_temp.uid('b1000000',8)))),'accepted/expense_recorded','the new membership can create its own new expense under its own authority');
reset role;
select is((select before_rotation.value from before_rotation),(select concat_ws(',',(select count(*) from public.expenses where operation_id not in (pg_temp.uid('b6000000',93))),(select count(*) from public.cash_movements where operation_id not in (pg_temp.uid('b6000000',93))),(select count(*) from public.sales),(select count(*) from public.inventory_movements),(select count(*) from public.purchases))),'preservation created zero expenses and cash movements');
select is((select actor_user_id||'/'||shop_session_id||'/'||actor_role::text from pg_temp.op(90)),pg_temp.uid('b1000000',8)||'/'||pg_temp.uid('b2000000',1)||'/worker','original actor, session and role snapshot are retained on the preserved row');
select is((select payload from public.operation_payloads where operation_id=pg_temp.uid('b6000000',90)),pg_temp.exp(90,'supplies'),'the submitted payload is retained for Owner attention');

-- ---------------------------------------------------------------------------
-- 11. Sale isolation (D-1 stays deferred)
-- ---------------------------------------------------------------------------
create function pg_temp.sale(n integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('saleId',pg_temp.uid('bc000000',n),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('bd000000',n),'productId','b4000000-0000-4000-8000-000000000001',
      'pricingMode','fixed','quantityThousandths','1000','priceId','b5000000-0000-4000-8000-000000000001','expectedLineTotalCents','1200')),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('be000000',n),'method','cash','amountCents','1200')))
$$;
grant execute on function pg_temp.sale(integer) to authenticated;
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',3));
select is(public.create_sale(pg_temp.env(pg_temp.uid('b6000000',100),2,pg_temp.uid('b1000000',3),100,pg_temp.sale(100),pg_temp.mem(pg_temp.uid('b1000000',3)),'[]'::jsonb,'b2000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-00000000000a','sale.create'))->>'code','sale_recorded','a Sale with its current membership is accepted');
select is(public.create_sale(pg_temp.env(pg_temp.uid('b6000000',101),2,pg_temp.uid('b1000000',3),101,pg_temp.sale(101),pg_temp.uid('b9000000',55),'[]'::jsonb,'b2000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-00000000000a','sale.create'))->>'code','sale_recorded','D-1 unchanged: a Sale with a mismatched envelope membership under an active replacement still executes as before');
select is(public.create_sale(pg_temp.env(pg_temp.uid('b6000000',102),2,pg_temp.uid('b1000000',3),102,pg_temp.sale(102),null,'[]'::jsonb,'b2000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-00000000000a','sale.create'))->>'code','sale_recorded','a Sale without membership provenance still executes as before');
select is(public.create_sale(pg_temp.env(pg_temp.uid('b6000000',103),2,pg_temp.uid('b1000000',3),103,pg_temp.sale(103),null,jsonb_build_array(pg_temp.uid('b6000000',9999)),'b2000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-00000000000a','sale.create'))->>'state','awaiting_dependencies','Sale dependency waiting is unchanged');
select is(public.create_sale(pg_temp.env(pg_temp.uid('b6000000',104),2,pg_temp.uid('b1000000',3),104,pg_temp.sale(104),null,'[]'::jsonb,pg_temp.uid('b2000000',404),'b0000000-0000-4000-8000-00000000000a','sale.create'))->>'state','awaiting_dependencies','Sale missing-session waiting is unchanged');
select is(public.create_sale(pg_temp.env(pg_temp.uid('b6000000',104),2,pg_temp.uid('b1000000',3),104,pg_temp.sale(104),null,'[]'::jsonb,pg_temp.uid('b2000000',404),'b0000000-0000-4000-8000-00000000000a','sale.create'))->>'code','session_unresolved','Sale missing-session replay keeps waiting');
reset role;
select is((select state||'/'||result_code from pg_temp.op(104)),'awaiting_dependencies/session_unresolved','the waiting Sale remains nonterminal');
select is((select count(*)::integer from public.operation_dependencies where operation_id=pg_temp.uid('b6000000',103)),1,'a Sale still stores its dependency edge');

-- ---------------------------------------------------------------------------
-- 12. Read privacy
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',1));
select ok((select count(*) from public.expense_view where shop_id='b0000000-0000-4000-8000-00000000000a')>=5,'same-shop Owner reads expense detail');
select ok((select count(*) from public.expense_view where description is not null and actor_user_id is not null)>=5,'Owner detail includes description and actor');
select ok((select count(*) from public.cash_movement_view where shop_id='b0000000-0000-4000-8000-00000000000a')>=5,'Owner reads all same-shop cash movements');
select pg_temp.act(pg_temp.uid('b1000000',2));
select is((select count(*)::integer from public.expense_view),0,'a Worker reads zero expense detail rows, including their own');
select is((select count(*)::integer from public.cash_movement_view where actor_user_id<>pg_temp.uid('b1000000',2)),0,'a Worker sees no other actor''s cash movement');
select ok((select count(*) from public.cash_movement_view where actor_user_id=pg_temp.uid('b1000000',2))>=5,'a Worker keeps their own cash movements');
select pg_temp.act(pg_temp.uid('b1000000',3));
select is((select count(*)::integer from public.cash_movement_view where actor_user_id=pg_temp.uid('b1000000',2)),0,'another Worker cannot read the first Worker''s movements');
select is((select count(*)::integer from public.cash_count_view),0,'a Worker sees no foreign cash counts');
select is((select count(*)::integer from public.bank_deposit_view where actor_user_id<>pg_temp.uid('b1000000',3)),0,'a Worker sees no foreign bank deposits');
select pg_temp.act(pg_temp.uid('b1000000',4));
select is((select count(*)::integer from public.expense_view),0,'an other-shop Owner reads zero expense rows');
select is((select count(*)::integer from public.cash_movement_view),0,'an other-shop Owner reads zero cash movements');
select pg_temp.act(pg_temp.uid('b1000000',5));
select is((select count(*)::integer from public.expense_view),0,'a revoked Owner reads zero expense rows');
select is((select count(*)::integer from public.cash_movement_view),0,'a revoked Owner reads zero cash movements');
select throws_ok($$select * from public.expenses$$,'42501',null,'raw expenses stay revoked from authenticated');
reset role;
select set_config('request.jwt.claim.role','service_role',true);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select ok((select count(*) from public.expense_view)>=5,'service_role keeps internal expense reads');
select ok((select count(*) from public.cash_movement_view)>=5,'service_role keeps internal cash movement reads');
reset role;
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',3));
select ok((select jsonb_array_length(public.worker_sync_snapshot('b0000000-0000-4000-8000-00000000000a','{}',array[pg_temp.uid('b6000000',20)],'{}')->'cash'->'movements'))=1,'a different Worker''s snapshot still proves the accepted movement of Worker A (shop-level sanitized)');
select ok(public.worker_sync_snapshot('b0000000-0000-4000-8000-00000000000a','{}',array[pg_temp.uid('b6000000',20)],'{}')::text !~ 'actor|description|category','the snapshot carries no actor, description or category');
reset role;

-- ---------------------------------------------------------------------------
-- 13. Owner attention reader
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',1));
select ok((public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a')->>'totalCount')::integer>=5,'the Owner reader returns qualifying rows');
select is((select count(*)::integer from jsonb_array_elements(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',100)->'rows') r where r->>'operationId'=pg_temp.uid('b6000000',50)::text),1,'a valid-shaped missing-session attempt is listed');
select is((select count(*)::integer from jsonb_array_elements(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',100)->'rows') r where r->>'operationId'=pg_temp.uid('b6000000',25)::text),1,'a valid-shaped policy mismatch (Worker bank_charges till_cash) is listed');
select is((select count(*)::integer from jsonb_array_elements(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',100)->'rows') r where r->>'operationId'=pg_temp.uid('b6000000',90)::text),1,'a rotation-preserved attempt is listed');
select is((select r->>'amountCents' from jsonb_array_elements(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',100)->'rows') r where r->>'operationId'=pg_temp.uid('b6000000',50)::text),'500','the claimed amount is exact text');
select is((select r->>'categoryLabel' from jsonb_array_elements(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',100)->'rows') r where r->>'operationId'=pg_temp.uid('b6000000',25)::text),'Bank charges','the category label is derived from the canonical table');
select is((select count(*)::integer from jsonb_array_elements(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',100)->'rows') r where r->>'operationId' in (
  pg_temp.uid('b6000000',1)::text,pg_temp.uid('b6000000',26)::text,pg_temp.uid('b6000000',28)::text,pg_temp.uid('b6000000',29)::text,pg_temp.uid('b6000000',31)::text,pg_temp.uid('b6000000',40)::text,pg_temp.uid('b6000000',35)::text,pg_temp.uid('b6000000',20)::text)),0,'REJECTED, malformed, non_till and accepted rows are excluded from amount-bearing attention');
select is((select count(*)::integer from jsonb_array_elements(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',100)->'rows') r where r->>'operationId' in (
  pg_temp.uid('b6000000',55)::text,pg_temp.uid('b6000000',56)::text,pg_temp.uid('b6000000',57)::text,pg_temp.uid('b6000000',58)::text,pg_temp.uid('b6000000',59)::text)),0,'malformed, purchaseId, extra-field and non_till Needs Attention rows are not amount-bearing attention');
select is(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',100)::text !~ 'secret raw note|mystery|Mystery|12\.5','t'::boolean,'no raw malformed value, unknown category or note appears in the attention payload');
select is((select jsonb_object_keys from (select jsonb_object_keys(r) from jsonb_array_elements(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',1)->'rows') r limit 1) k where jsonb_object_keys='description'),null,'the list never carries the Other note or description');
select is((select count(*)::integer from (select jsonb_object_keys(r) k from jsonb_array_elements(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',1)->'rows') r) x where k in ('actorId','actor_user_id','deviceId','payloadHash','payload','description','purchaseId')),0,'the list exposes no actor, device, hash, payload or description fields');
select pg_temp.act(pg_temp.uid('b1000000',2));
select is(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a'),'{"rows":[],"hasMore":false,"totalCount":"0","nextCursor":null}'::jsonb,'a Worker receives zero rows');
select pg_temp.act(pg_temp.uid('b1000000',4));
select is(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a')->>'totalCount','0','an other-shop Owner receives zero rows');
select pg_temp.act(pg_temp.uid('b1000000',5));
select is(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a')->>'totalCount','0','a revoked Owner receives zero rows');
select pg_temp.act(pg_temp.uid('b1000000',1));
select throws_ok($$select public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',50,now(),null)$$,'22023','invalid_cursor','a half cursor is refused');
reset role;
select set_config('request.jwt.claim.role','service_role',true);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select ok((public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a')->>'totalCount')::integer>=5,'service_role keeps the internal reader');
reset role;

-- Pagination beyond 200 rows: every qualifying row stays discoverable.
create temp table walk(op uuid not null, page integer not null, has_more boolean not null);
grant all on walk to authenticated;
create temp table walk_total as select (public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',1)->>'totalCount')::integer as before_bulk
 from (select 1) x;
select set_config('request.jwt.claim.role','service_role',true);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
create temp table walk_before as select (public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a')->>'totalCount')::integer as total;
reset role;
grant select on walk_before to authenticated;
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',2));
do $$ declare i integer; begin
  for i in 1000..1259 loop
    perform public.expense_record(pg_temp.env(pg_temp.uid('b6000000',i),2,pg_temp.uid('b1000000',2),i,pg_temp.exp(i),pg_temp.mem(pg_temp.uid('b1000000',2)),'[]'::jsonb,pg_temp.uid('b2000000',404)));
  end loop;
end $$;
select pg_temp.act(pg_temp.uid('b1000000',1));
do $$ declare c jsonb := null; r jsonb; p integer := 0; item jsonb;
begin
  loop
    p := p + 1;
    r := public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',50,(c->>'receivedAt')::timestamptz,(c->>'operationId')::uuid);
    for item in select value from jsonb_array_elements(r->'rows') loop
      insert into walk values ((item->>'operationId')::uuid,p,(r->>'hasMore')::boolean);
    end loop;
    exit when not (r->>'hasMore')::boolean or p > 20;
    c := r->'nextCursor';
  end loop;
end $$;
reset role;
select is((select count(*)::integer from walk),(select total+260 from walk_before),'keyset pagination returns every qualifying row, beyond 200');
select is((select count(distinct op)::integer from walk),(select count(*)::integer from walk),'pagination never repeats a row');
select ok((select max(page) from walk)>=6,'the full set spans at least six pages of 50');
select is((select count(*)::integer from walk where page=1),50,'the first page holds 50 rows');
select is((select bool_and(has_more) filter (where page<(select max(page) from walk)) from walk),true,'every page but the last reports hasMore');
select is((select has_more from walk where page=(select max(page) from walk) limit 1),false,'the last page reports no more rows');
set local role authenticated;
select pg_temp.act(pg_temp.uid('b1000000',1));
select is((public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',50)->>'totalCount')::integer,(select total+260 from walk_before),'totalCount equals the number of qualifying rows');
select is(jsonb_array_length(public.list_owner_expense_attention('b0000000-0000-4000-8000-00000000000a',1000)->'rows'),100,'the page size is capped at 100');
reset role;

select * from finish();
rollback;
