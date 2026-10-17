begin;
select plan(185);

-- Sprint 10.1 permanent manifest: offline eligibility, actor-device enrollment,
-- zero-effect revoked-member preservation and strict late-session semantics.

create function pg_temp.uid(prefix text, n integer) returns uuid language sql immutable as
$$ select (prefix || '-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

-- Sprint 11.3: expense.record v2 requires membership provenance. The helper
-- carries the actor's CURRENT active membership for expense v2 only; actors
-- without one (revoked) keep the original envelope shape.
create function pg_temp.env(op uuid, op_type text, version integer, actor uuid, device uuid, seq bigint, session uuid, payload jsonb,
  deps jsonb default '[]'::jsonb, shop uuid default 'a0000000-0000-4000-8000-00000000000a')
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',op_type,'payloadVersion',version,
    'shopId',shop,'actorId',actor,'deviceId',device,'localSequence',seq,'shopSessionId',session,
    'clientCreatedAt','2026-10-09T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds',deps,'payload',payload)
  || coalesce((select jsonb_build_object('actorMembershipId',m.id) from public.shop_memberships m
        where op_type='expense.record' and version=2 and m.shop_id=shop and m.user_id=actor and m.revoked_at is null),'{}'::jsonb)
$$;

create function pg_temp.sale(n integer, method text default 'cash') returns jsonb language sql immutable as $$
  select jsonb_build_object('saleId',pg_temp.uid('a7000000',n),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('a8000000',n),'productId','a4000000-0000-4000-8000-000000000001',
      'pricingMode','fixed','quantityThousandths','1000','priceId','a5000000-0000-4000-8000-000000000001','expectedLineTotalCents','1200')),
    'payments',jsonb_build_array(case when method='card'
      then jsonb_build_object('paymentId',pg_temp.uid('a9000000',n),'method','card','amountCents','1200','terminalApproved',true)
      else jsonb_build_object('paymentId',pg_temp.uid('a9000000',n),'method','cash','amountCents','1200') end))
$$;

create function pg_temp.expense(n integer, category text default 'supplies', description text default 'Supplies',
  source text default 'till_cash') returns jsonb language sql immutable as $$
  select jsonb_build_object('expenseId',pg_temp.uid('aa000000',n),'categoryCode',category,'description',description,
    'amountCents','500','paymentSource',source)
$$;

-- Every domain fact table a typed writer can touch. Counted as the table owner.
create function pg_temp.effects() returns text language sql stable as $$
  select concat_ws(',',
    (select count(*) from public.sales), (select count(*) from public.sale_lines), (select count(*) from public.sale_payments),
    (select count(*) from public.inventory_movements), (select count(*) from public.inventory_conversions),
    (select count(*) from public.conversion_lines), (select count(*) from public.stock_write_offs),
    (select count(*) from public.stock_write_off_lines), (select count(*) from public.inventory_openings),
    (select count(*) from public.inventory_opening_lines), (select count(*) from public.expenses), (select count(*) from public.cash_movements),
    (select count(*) from public.bank_deposits), (select count(*) from public.cash_counts), (select count(*) from public.purchases),
    (select count(*) from public.receipts), (select count(*) from public.purchase_lines),
    (select count(*) from public.purchase_line_costs), (select count(*) from public.receipt_lines),
    (select count(*) from public.credit_obligations), (select count(*) from public.credit_repayments),
    (select count(*) from public.credit_repayment_allocations))
$$;
create function pg_temp.kernel_rows() returns text language sql stable as $$
  select concat_ws(',',
    (select count(*) from public.operations), (select count(*) from public.operation_payloads),
    (select count(*) from public.operation_dependencies), (select count(*) from public.operation_conflicts),
    (select coalesce(sum(attempt_count),0) from public.operation_conflicts),
    (select count(*) from public.devices), (select count(*) from public.device_actors))
$$;
create function pg_temp.op(n integer) returns public.operations language sql stable as $$
  select o.* from public.operations o where o.shop_id='a0000000-0000-4000-8000-00000000000a' and o.operation_id=pg_temp.uid('a6000000',n)
$$;
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
grant execute on all functions in schema pg_temp to authenticated;

-- ---------------------------------------------------------------------------
-- Schema, ACL and registry manifest
-- ---------------------------------------------------------------------------
select has_table('public','device_actors','device_actors relation exists');
select is((select array_agg(a.attname::text order by k.ord) from pg_constraint c cross join unnest(c.conkey) with ordinality k(attnum,ord)
  join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum where c.conrelid='public.device_actors'::regclass and c.contype='p'),
  array['shop_id','device_id','actor_user_id','membership_id'],'device enrollment is unique per shop device, actor and membership');
select ok(exists(select 1 from pg_constraint where conrelid='public.device_actors'::regclass and contype='f' and confrelid='public.devices'::regclass
  and pg_get_constraintdef(oid) like 'FOREIGN KEY (shop_id, device_id) REFERENCES devices(shop_id, id)%'),'enrollment requires a same-shop device');
select ok(exists(select 1 from pg_constraint where conrelid='public.device_actors'::regclass and contype='f' and confrelid='public.shop_memberships'::regclass
  and pg_get_constraintdef(oid) like 'FOREIGN KEY (membership_id, shop_id, actor_user_id) REFERENCES shop_memberships(id, shop_id, user_id)%'),'enrollment membership must belong to the same shop and actor');
select ok(exists(select 1 from pg_constraint where conrelid='public.device_actors'::regclass and contype='f' and confrelid='auth.users'::regclass),'enrollment actor references an auth user');
select ok((select relrowsecurity from pg_class where oid='public.device_actors'::regclass),'device_actors RLS is enabled');
select ok(not exists(select 1 from unnest(array['public','anon','authenticated','service_role']) r(role_name)
  cross join unnest(array['select','insert','update','delete','truncate','references','trigger']) p(privilege_name)
  where (r.role_name<>'public' and has_table_privilege(r.role_name,'public.device_actors',p.privilege_name))
     or (r.role_name='public' and exists(select 1 from aclexplode((select relacl from pg_class where oid='public.device_actors'::regclass)) a where a.grantee=0))),
  'raw device_actors grants nothing to PUBLIC, anon, authenticated or service_role');
select ok(exists(select 1 from pg_trigger where tgrelid='public.device_actors'::regclass and tgname='device_actors_guard')
  and exists(select 1 from pg_trigger where tgrelid='public.device_actors'::regclass and tgname='device_actors_no_truncate'),'device_actors has row and truncate guards');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.register_device_actor(uuid,uuid)'::regprocedure),
  'register_device_actor is SECURITY DEFINER with an empty search path');
select ok(has_function_privilege('authenticated','public.register_device_actor(uuid,uuid)','execute')
  and not has_function_privilege('anon','public.register_device_actor(uuid,uuid)','execute')
  and not has_function_privilege('service_role','public.register_device_actor(uuid,uuid)','execute')
  and not exists(select 1 from aclexplode((select proacl from pg_proc where oid='public.register_device_actor(uuid,uuid)'::regprocedure)) a where a.grantee=0),
  'register_device_actor is executable by authenticated only');
select ok(not exists(select 1 from unnest(array[
  'private.begin_operation(jsonb,text)','private.preserve_revoked_operation(jsonb,text)','private.enroll_device_actor(uuid,uuid,uuid)',
  'private.guard_device_actor()','private.offline_operation_eligible(text,integer,jsonb)','private.expense_payload_v2_valid(jsonb)',
  'private.contains_id_like_digits(text)','private.revoked_preservation_limit()']::regprocedure[]) f(oid)
  join pg_proc p on p.oid=f.oid
  where not (p.proconfig @> array['search_path=""'])
     or has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute')
     or has_function_privilege('service_role',p.oid,'execute')
     or exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')),
  'kernel, preservation and eligibility helpers are search-path pinned and unavailable to every API role');
select ok(not exists(select 1 from pg_proc where oid in ('private.preserve_revoked_operation(jsonb,text)'::regprocedure,
  'private.enroll_device_actor(uuid,uuid,uuid)'::regprocedure,'private.guard_device_actor()'::regprocedure) and prosecdef),
  'internal Sprint 10.1 helpers add no SECURITY DEFINER surface');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
  and p.proname ~ '(preserve|ingest|offline)'),'no separate public offline ingestion endpoint exists');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='expense.record'),'1:2','expense.record registers the offline-eligible v2 contract');
select ok(exists(select 1 from pg_indexes where schemaname='public' and tablename='operations' and indexname='operations_active_device_sequence_uidx' and indexdef like '%UNIQUE INDEX%')
  and pg_get_expr((select indpred from pg_index where indexrelid='public.operations_active_device_sequence_uidx'::regclass),'public.operations'::regclass) like '%actor_membership_revoked%',
  'device sequence uniqueness excludes exactly revoked preservation rows');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='credit.repayment.record'),'1:1','credit.repayment.record remains a known server operation');
select is((select min_payload_version||':'||max_payload_version from public.operation_types where code='sale.create'),'1:3','sale.create registry range is unchanged');
select is(private.revoked_preservation_limit(),1000,'revoked preservation is bounded per shop actor');

-- ---------------------------------------------------------------------------
-- Offline eligibility policy and ID-like text guard
-- ---------------------------------------------------------------------------
select ok(private.offline_operation_eligible('sale.create',2,pg_temp.sale(1)),'cash sale v2 is offline-eligible');
select ok(private.offline_operation_eligible('sale.create',2,pg_temp.sale(1,'card')),'terminal-approved card sale v2 is offline-eligible');
select ok(not private.offline_operation_eligible('sale.create',2,jsonb_set(pg_temp.sale(1,'card'),'{payments,0,terminalApproved}','false')),'card sale without terminal approval is not eligible');
select ok(not private.offline_operation_eligible('sale.create',3,pg_temp.sale(1)),'credit-capable sale v3 is not offline-eligible');
select ok(not private.offline_operation_eligible('sale.create',1,pg_temp.sale(1)-'payments'),'legacy untendered sale v1 is not offline-eligible');
select ok(private.offline_operation_eligible('expense.record',2,pg_temp.expense(1)),'till-cash expense v2 is offline-eligible');
select ok(private.offline_operation_eligible('expense.record',2,pg_temp.expense(1,'utilities','Electricity','non_till')),'non-till expense v2 is offline-eligible');
select ok(not private.offline_operation_eligible('expense.record',1,pg_temp.expense(1)),'online expense v1 is not offline-eligible');
select ok(not private.offline_operation_eligible('expense.record',2,pg_temp.expense(1,'purchase_payment')||jsonb_build_object('purchaseId',pg_temp.uid('ab000000',1))),'purchase-payment expense is not offline-eligible');
select ok(not private.offline_operation_eligible('expense.record',2,pg_temp.expense(1,'purchase_transport')||jsonb_build_object('purchaseId',pg_temp.uid('ab000000',1))),'purchase-linked expense is not offline-eligible');
select ok(not private.offline_operation_eligible('expense.record',2,pg_temp.expense(1,'other','x')||'{"unexpected":true}'),'unknown expense fields are not offline-eligible');
select ok(not private.offline_operation_eligible('expense.record',2,pg_temp.expense(1,'other','Paid 800101 5009 087')),'spaced ID-like expense description is not offline-eligible');
select ok(not exists(select 1 from (values ('credit.repayment.record'),('purchase.record'),('purchase.receive'),('purchase.record_emergency'),
  ('inventory.convert'),('inventory.write_off'),('inventory.opening_balance'),('bank_deposit.record'),('cash.count'),('system.probe')) t(code)
  cross join generate_series(1,3) v(version) where private.offline_operation_eligible(t.code,v.version,'{}'::jsonb)),
  'every other known operation type and version is offline-disabled');
select ok(private.contains_id_like_digits('8001015009087'),'plain 13-digit ID-like sequence is detected');
select ok(private.contains_id_like_digits('ID 800101 5009 087'),'spaced ID-like sequence is detected');
select ok(private.contains_id_like_digits('ID 800101-5009-087'),'hyphenated ID-like sequence is detected');
select ok(private.contains_id_like_digits('80 01 01 5009 08 7'),'finely grouped ID-like sequence is detected');
select ok(private.contains_id_like_digits('800101.5009.087') and private.contains_id_like_digits('800101/5009/087') and private.contains_id_like_digits('800101_5009_087'),'period, slash and underscore separators are detected');
select ok(private.contains_id_like_digits('800101'||chr(160)||'5009'||chr(160)||'087') and private.contains_id_like_digits('800101'||chr(8211)||'5009'||chr(8211)||'087'),'no-break space and en dash separators are detected');
select ok(not private.contains_id_like_digits('Invoice INV-2026-00123 paid'),'invoice references are allowed');
select ok(not private.contains_id_like_digits('Paid R1 234.56 on 2026-10-09'),'amounts and ISO dates are allowed');
select ok(not private.contains_id_like_digits('Receipt 12345 dated 2026/10/09'),'receipt numbers with dates are allowed');
select ok(not private.contains_id_like_digits('Supplier phone 072 123 4567'),'ten-digit phone numbers are allowed');
select ok(not private.contains_id_like_digits('Period 2026-10-01 - 2026-10-31'),'date ranges with spaced separators are allowed');
select ok(not private.contains_id_like_digits('123456789012') and not private.contains_id_like_digits(null),'twelve digits and null are allowed');

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------
insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
select pg_temp.uid('a1000000',n),'authenticated','authenticated','offline-'||n||'@example.test','',now(),'{}','{}' from generate_series(1,7) n;
insert into public.shops(id,name) values ('a0000000-0000-4000-8000-00000000000a','Offline shop A'),('a0000000-0000-4000-8000-00000000000b','Offline shop B');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a1000000',1),'owner'),
 ('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a1000000',2),'worker'),
 ('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a1000000',3),'worker'),
 ('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a1000000',5),'worker'),
 ('a0000000-0000-4000-8000-00000000000b',pg_temp.uid('a1000000',6),'owner'),
 ('a0000000-0000-4000-8000-00000000000b',pg_temp.uid('a1000000',2),'worker'),
 ('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a1000000',7),'worker');

set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',1));
select lives_ok($$select public.create_product('a4000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-00000000000a','Offline paraffin','physical','litre','fixed','a5000000-0000-4000-8000-000000000001',1200)$$,'owner creates a fixed-price product');
select lives_ok($$select public.open_shop_session(pg_temp.uid('a2000000',1),'a0000000-0000-4000-8000-00000000000a')$$,'owner opens shop A session');
select lives_ok($$select public.activate_shop_session(pg_temp.uid('a2000000',1))$$,'shop A session is active');
-- Canonical stock opening precedes physical sales (Sprint 11.4 initialization guard).
-- A dedicated device keeps the shared device enrollment fixture unchanged (claims auto-enroll the actor).
reset role;
insert into public.devices(shop_id,id,first_seen_by) values('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',9),pg_temp.uid('a1000000',1));
set local role authenticated;
select lives_ok($$select public.inventory_opening_balance(pg_temp.env(pg_temp.uid('ab000000',1),'inventory.opening_balance',1,pg_temp.uid('a1000000',1),pg_temp.uid('a3000000',9),900,pg_temp.uid('a2000000',1),jsonb_build_object('openingId',pg_temp.uid('ab000000',2),'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ab000000',3),'productId','a4000000-0000-4000-8000-000000000001','quantityThousandths','5000')))))$$,'owner opens shop A paraffin stock before sales');

-- Sprint 11.4 I11: the server decides an offline physical Sale from canonical initialization. The offline
-- envelope carries no initialization input, so no device-side claim can override server truth.
create function pg_temp.sale2(n integer) returns jsonb language sql immutable as $$
  select jsonb_set(jsonb_set(pg_temp.sale(n),'{lines,0,productId}',to_jsonb(pg_temp.uid('a4000000',2))),'{lines,0,priceId}',to_jsonb(pg_temp.uid('a5000000',2)))
$$;
select pg_temp.act(pg_temp.uid('a1000000',1));
select lives_ok($$select public.create_product('a4000000-0000-4000-8000-000000000002','a0000000-0000-4000-8000-00000000000a','Offline uninitialized','physical','each','fixed','a5000000-0000-4000-8000-000000000002',1200)$$,'owner creates an uninitialized physical product for offline ingestion');
reset role;
insert into public.devices(shop_id,id,first_seen_by) values('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',10),pg_temp.uid('a1000000',1));
select set_config('avyl.test.i11_effects', pg_temp.effects(), true);
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',9040),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',10),1,pg_temp.uid('a2000000',1),pg_temp.sale2(40)))->>'code','inventory_not_initialized','offline physical sale for an uninitialized product is refused by the server');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',9040),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',10),1,pg_temp.uid('a2000000',1),pg_temp.sale2(40)))->>'state','rejected','the refused offline sale is terminal rejected, not awaiting');
reset role;
select is(pg_temp.effects(), current_setting('avyl.test.i11_effects'), 'refused offline sale has zero sale, tender, movement, cash and expense effects');
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',9041),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',10),2,pg_temp.uid('a2000000',1),jsonb_set(pg_temp.sale2(41),'{lines,0,inventoryInitialized}','true'::jsonb)))->>'code','invalid_payload','a client-supplied initialization claim is not an authority input and is rejected');
reset role;
select is(pg_temp.effects(), current_setting('avyl.test.i11_effects'), 'the forged-claim offline sale also has zero effects');
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',1));
select is(public.inventory_opening_balance(pg_temp.env(pg_temp.uid('ab000000',7),'inventory.opening_balance',1,pg_temp.uid('a1000000',1),pg_temp.uid('a3000000',9),902,pg_temp.uid('a2000000',1),jsonb_build_object('openingId',pg_temp.uid('ab000000',8),'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ab000000',9),'productId','a4000000-0000-4000-8000-000000000002','quantityThousandths','0')))))->>'code','opening_recorded','canonical zero opening initializes the uninitialized product');
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',9042),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',10),3,pg_temp.uid('a2000000',1),pg_temp.sale2(42)))->>'code','sale_recorded','the same offline sale is accepted only after canonical initialization');
reset role;
select is((select coalesce(sum(quantity_delta),0)::text from public.inventory_movements where product_id='a4000000-0000-4000-8000-000000000002'),'-1.000','initialized zero stock sold once is exact negative expected stock, not clamped');
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',6));
select lives_ok($$select public.open_shop_session(pg_temp.uid('a2000000',2),'a0000000-0000-4000-8000-00000000000b')$$,'shop B owner opens a session');

-- ---------------------------------------------------------------------------
-- Device enrollment
-- ---------------------------------------------------------------------------
select pg_temp.act(pg_temp.uid('a1000000',2));
select is((public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1)))->>'replayed','false','live member enrolls a shop device');
select is((public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1)))->>'replayed','true','repeated enrollment is idempotent');
select pg_temp.act(pg_temp.uid('a1000000',3));
select is((public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1)))->>'actorId',pg_temp.uid('a1000000',3)::text,'a different active actor enrolls on the same shared device');
select pg_temp.act(pg_temp.uid('a1000000',7));
select lives_ok($$select public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',7))$$,'backdated-revocation fixture actor enrolls');
select pg_temp.act(pg_temp.uid('a1000000',4));
select throws_ok($$select public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1))$$,'42501','not_authorized','never-member cannot enroll on an existing device');
select throws_ok($$select public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',99))$$,'42501','not_authorized','never-member receives the same denial for an unknown device');
select pg_temp.act(pg_temp.uid('a1000000',6));
select throws_ok($$select public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1))$$,'42501','not_authorized','member of shop B cannot enroll into shop A');
select pg_temp.act(pg_temp.uid('a1000000',2));
select throws_ok($$select public.register_device_actor('a0000000-0000-4000-8000-00000000000a','00000000-0000-0000-0000-000000000000')$$,'22023','invalid_device','nil device identities are rejected');
select throws_ok($$insert into public.device_actors(shop_id,device_id,actor_user_id,membership_id) values('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1),pg_temp.uid('a1000000',4),gen_random_uuid())$$,'42501',null,'authenticated cannot insert raw enrollments');
select throws_ok($$select * from public.device_actors$$,'42501',null,'authenticated cannot read raw enrollments');
reset role;
select is((select count(*)::integer from public.device_actors where device_id=pg_temp.uid('a3000000',1)),2,'shared device holds one enrollment per actor');
select is((select count(*)::integer from public.devices where id=pg_temp.uid('a3000000',99)),0,'denied enrollment creates no device row');
select is((select m.user_id from public.device_actors d join public.shop_memberships m on m.id=d.membership_id
  where d.device_id=pg_temp.uid('a3000000',1) and d.actor_user_id=pg_temp.uid('a1000000',2)),pg_temp.uid('a1000000',2),'enrollment is bound to the caller''s own membership');
select throws_ok($$insert into public.device_actors(shop_id,device_id,actor_user_id,membership_id) select 'a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1),pg_temp.uid('a1000000',1),id from public.shop_memberships where user_id=pg_temp.uid('a1000000',1)$$,'42501','device actor enrollment requires trusted enrollment','owner-level raw insert without the trusted enrollment token is refused');
select throws_ok($$update public.device_actors set first_seen_at=first_seen_at-interval '1 day'$$,'23514','device actor enrollment is append-only','enrollment cannot be backdated by update');
select throws_ok($$delete from public.device_actors$$,'23514','device actor enrollment is append-only','enrollment cannot be deleted');
select throws_ok($$truncate public.device_actors$$,'23514',null,'enrollment cannot be truncated');
select pg_temp.act(pg_temp.uid('a1000000',1));
select set_config('avyl.device_actor_write','a0000000-0000-4000-8000-00000000000a:'||pg_temp.uid('a3000000',2)||':'||pg_temp.uid('a1000000',1),true);
insert into public.devices(shop_id,id,first_seen_by) values('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',2),pg_temp.uid('a1000000',1));
select throws_ok($$insert into public.device_actors(shop_id,device_id,actor_user_id,membership_id) select 'a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',2),pg_temp.uid('a1000000',1),id from public.shop_memberships where user_id=pg_temp.uid('a1000000',6)$$,'23514','device actor enrollment requires an active membership','another shop''s membership cannot back an enrollment');
insert into public.device_actors(shop_id,device_id,actor_user_id,membership_id,first_seen_at)
select 'a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',2),pg_temp.uid('a1000000',1),id,'2000-01-01T00:00:00Z' from public.shop_memberships where shop_id='a0000000-0000-4000-8000-00000000000a' and user_id=pg_temp.uid('a1000000',1);
select ok((select first_seen_at > '2026-01-01'::timestamptz from public.device_actors where device_id=pg_temp.uid('a3000000',2)),'a supplied first_seen_at is replaced by server time');
select set_config('avyl.device_actor_write','',true);

-- ---------------------------------------------------------------------------
-- Active member paths (unchanged writers) and auto-enrollment
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',1),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),1,pg_temp.uid('a2000000',1),pg_temp.sale(1)))->>'code','sale_recorded','active member cash sale v2 is accepted');
select is(public.expense_record(pg_temp.env(pg_temp.uid('a6000000',2),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',3),1,pg_temp.uid('a2000000',1),pg_temp.expense(2)))->>'code','expense_recorded','active member expense v2 is accepted on an ACTIVE session');
select is(public.expense_record(pg_temp.env(pg_temp.uid('a6000000',3),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',3),2,pg_temp.uid('a2000000',1),pg_temp.expense(3,'other','Paid 800101-5009-087')))->>'code','invalid_payload','expense v2 rejects hyphenated ID-like descriptions');
select pg_temp.act(pg_temp.uid('a1000000',3));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',4),'sale.create',2,pg_temp.uid('a1000000',3),pg_temp.uid('a3000000',1),2,pg_temp.uid('a2000000',1),pg_temp.sale(4,'card')))->>'code','sale_recorded','second actor on the shared device records a card sale');
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',14),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),14,pg_temp.uid('a2000000',1),pg_temp.sale(14),jsonb_build_array(pg_temp.uid('a6000000',99))))->>'state','awaiting_dependencies','eligible operation with a missing prerequisite is durably waiting before revocation');
create temp table waiting_identity as
select row(o.operation_id,o.operation_type,o.payload_version,o.semantic_hash,o.actor_user_id,o.device_id,o.local_sequence,o.shop_session_id,o.client_created_at,o.timezone)::text as value
  from public.operations o where o.shop_id='a0000000-0000-4000-8000-00000000000a' and o.operation_id=pg_temp.uid('a6000000',14);
grant select on waiting_identity to authenticated;
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',15),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),15,pg_temp.uid('a2000000',1),jsonb_set(pg_temp.sale(15),'{lines,0,productId}',to_jsonb(pg_temp.uid('a4000000',99)))))->>'state','rejected','eligible sale with unknown product is durably rejected before revocation');
reset role;
select ok(exists(select 1 from public.device_actors where shop_id='a0000000-0000-4000-8000-00000000000a' and device_id=pg_temp.uid('a3000000',3) and actor_user_id=pg_temp.uid('a1000000',2)),'begin_operation enrolls an active member on first device use');
select is((select count(*)::integer from public.expenses where id=pg_temp.uid('aa000000',2)),1,'accepted v2 expense owns one expense');
select is((select count(*)::integer from public.cash_movements m join public.expenses e on e.id=m.expense_id where e.id=pg_temp.uid('aa000000',2)),1,'till-cash v2 expense owns one cash movement');
select is((select count(*)::integer from public.expenses where id=pg_temp.uid('aa000000',3)),0,'rejected ID-like expense persisted no description');

-- ---------------------------------------------------------------------------
-- Late-session semantics: sale and expense v2 require ACTIVE; v1 online CLOSING kept
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',1));
select lives_ok($$select public.begin_shop_closing(pg_temp.uid('a2000000',1))$$,'session enters CLOSING');
reset role;
create temp table effects_before_closing as select pg_temp.effects() as value;
grant select on effects_before_closing to authenticated;
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',5),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),3,pg_temp.uid('a2000000',1),pg_temp.sale(5)))->>'code','session_not_active','late sale on a CLOSING session needs attention');
select is(public.expense_record(pg_temp.env(pg_temp.uid('a6000000',6),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),4,pg_temp.uid('a2000000',1),pg_temp.expense(6)))->>'code','session_not_active','offline-eligible expense v2 on a CLOSING session needs attention');
select is(public.expense_record(pg_temp.env(pg_temp.uid('a6000000',6),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),4,pg_temp.uid('a2000000',1),pg_temp.expense(6)))->>'replayed','true','late expense Needs Attention replays durably');
reset role;
select is((select state||'/'||result_code from pg_temp.op(5)),'needs_attention/session_not_active','late sale is durable Needs Attention');
select is((select state||'/'||result_code from pg_temp.op(6)),'needs_attention/session_not_active','late expense is durable Needs Attention');
select is(pg_temp.effects(),(select value from effects_before_closing),'late sale and expense created zero domain effects');
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',1));
select is(public.expense_record(pg_temp.env(pg_temp.uid('a6000000',7),'expense.record',1,pg_temp.uid('a1000000',1),pg_temp.uid('a3000000',1),5,pg_temp.uid('a2000000',1),pg_temp.expense(7,'utilities','Generator fuel','non_till')))->>'code','expense_recorded','Owner online expense v1 keeps its CLOSING acceptance');
select pg_temp.act(pg_temp.uid('a1000000',1));
select lives_ok($$select public.resume_shop_trading(pg_temp.uid('a2000000',1),(select max(seq) from public.shop_session_state_history where session_id=pg_temp.uid('a2000000',1) and to_state='closing'))$$,'session resumes ACTIVE');
reset role;

-- ---------------------------------------------------------------------------
-- Revocation and zero-effect preservation
-- ---------------------------------------------------------------------------
update public.shop_memberships set revoked_at=clock_timestamp() where user_id in (pg_temp.uid('a1000000',2),pg_temp.uid('a1000000',5)) and revoked_at is null;
update public.shop_memberships m set revoked_at=d.first_seen_at-interval '1 microsecond'
  from public.device_actors d where m.user_id=pg_temp.uid('a1000000',7) and d.actor_user_id=m.user_id and m.revoked_at is null;
create temp table baseline as select pg_temp.effects() as effects, pg_temp.kernel_rows() as kernel;
grant select on baseline to authenticated;
create temp table terminal_replay_baseline as
select jsonb_agg(jsonb_build_object('id',operation_id,'state',state,'code',result_code,'processed_at',processed_at,'metadata',result_metadata)
  order by operation_id) as records from public.operations
 where shop_id='a0000000-0000-4000-8000-00000000000a' and operation_id in
   (pg_temp.uid('a6000000',1),pg_temp.uid('a6000000',5),pg_temp.uid('a6000000',15));

set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',10),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),10,pg_temp.uid('a2000000',1),pg_temp.sale(10)))->>'code','actor_membership_revoked','revoked member cash sale is preserved as Needs Attention');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',14),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),14,pg_temp.uid('a2000000',1),pg_temp.sale(14),jsonb_build_array(pg_temp.uid('a6000000',99))))->>'code','actor_membership_revoked','same revoked actor converts its existing waiting operation to Needs Attention');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',14),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),14,pg_temp.uid('a2000000',1),pg_temp.sale(14),jsonb_build_array(pg_temp.uid('a6000000',99))))->>'replayed','true','exact retry after waiting conversion replays the terminal result');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',14),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),14,pg_temp.uid('a2000000',1),pg_temp.sale(15),jsonb_build_array(pg_temp.uid('a6000000',99))))->>'kind','conflict','changed payload after waiting conversion remains an operation conflict');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',1),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),1,pg_temp.uid('a2000000',1),pg_temp.sale(1)))->>'state','accepted','revoked original actor can replay own accepted result');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',1),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),1,pg_temp.uid('a2000000',1),pg_temp.sale(1)))->>'code','sale_recorded','accepted replay keeps its canonical result code');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',1),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),1,pg_temp.uid('a2000000',1),pg_temp.sale(1)))->>'replayed','true','accepted terminal retry is a replay');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',5),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),3,pg_temp.uid('a2000000',1),pg_temp.sale(5)))->>'code','session_not_active','revoked original actor replays the original Needs Attention reason');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',5),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),3,pg_temp.uid('a2000000',1),pg_temp.sale(5)))->>'replayed','true','Needs Attention terminal retry is a replay');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',15),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),15,pg_temp.uid('a2000000',1),jsonb_set(pg_temp.sale(15),'{lines,0,productId}',to_jsonb(pg_temp.uid('a4000000',99)))))->>'code','product_not_found','revoked original actor replays the original rejection reason');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',15),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),15,pg_temp.uid('a2000000',1),jsonb_set(pg_temp.sale(15),'{lines,0,productId}',to_jsonb(pg_temp.uid('a4000000',99)))))->>'replayed','true','rejected terminal retry is a replay');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',1),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),1,pg_temp.uid('a2000000',1),pg_temp.sale(2)))->>'kind','conflict','revoked original actor changed payload gets operation conflict');
select is(current_setting('avyl.operation_execute',true),'','revoked preservation leaves no execute authority');
select is(current_setting('avyl.operation_claim',true),'','revoked preservation leaves no claim context');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',10),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),10,pg_temp.uid('a2000000',1),pg_temp.sale(10)))->>'replayed','true','exact revoked retry replays the stored result');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',10),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),10,pg_temp.uid('a2000000',1),pg_temp.sale(10)))->>'state','needs_attention','replayed revoked result stays Needs Attention');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',10),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),10,pg_temp.uid('a2000000',1),pg_temp.sale(11)))->>'code','operation_id_conflict','changed semantic payload under the same ID conflicts');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',12),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),12,pg_temp.uid('a2000000',1),pg_temp.sale(12,'card'),
  jsonb_build_array(pg_temp.uid('a6000000',1),pg_temp.uid('a6000000',99))))->>'code','actor_membership_revoked','revoked card sale with dependencies is preserved');
select is(public.expense_record(pg_temp.env(pg_temp.uid('a6000000',13),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),13,pg_temp.uid('a2000000',1),pg_temp.expense(13)))->>'code','actor_membership_revoked','revoked till-cash expense v2 is preserved');
select throws_ok($$select private.finish_operation('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a6000000',10),'accepted','sale_recorded','{}'::jsonb)$$,'42501',null,'authenticated cannot reach finish_operation for a preserved operation');
reset role;

select is(pg_temp.effects(),(select effects from baseline),'revoked preservation created zero sales, lines, payments, inventory, expense, cash, deposit, count, purchase, receipt or credit facts');
select is((select state||'/'||result_code from pg_temp.op(1)),'accepted/sale_recorded','prior accepted terminal row remains unchanged');
select is((select state||'/'||result_code from pg_temp.op(5)),'needs_attention/session_not_active','prior different Needs Attention terminal row remains unchanged');
select is((select state||'/'||result_code from pg_temp.op(15)),'rejected/product_not_found','prior rejected terminal row remains unchanged');
select is((select jsonb_agg(jsonb_build_object('id',operation_id,'state',state,'code',result_code,'processed_at',processed_at,'metadata',result_metadata)
  order by operation_id) from public.operations where shop_id='a0000000-0000-4000-8000-00000000000a' and operation_id in
    (pg_temp.uid('a6000000',1),pg_temp.uid('a6000000',5),pg_temp.uid('a6000000',15))),
  (select records from terminal_replay_baseline),'terminal replay does not rewrite canonical outcome metadata or timestamps');
select is((select count(*)::integer from public.operations where actor_user_id=pg_temp.uid('a1000000',2) and result_code='actor_membership_revoked'),4,'the queued, waiting-converted and dependent revoked operations are preserved');
select is((select (state,result_code,actor_role::text,device_id,local_sequence,shop_session_id,client_created_at)::text from pg_temp.op(10)),
  (select ('needs_attention','actor_membership_revoked','worker',pg_temp.uid('a3000000',1),10::bigint,pg_temp.uid('a2000000',1),'2026-10-09T10:00:00+02:00'::timestamptz)::text),
  'preserved operation keeps original actor role, device, sequence, session and client time');
select is((select payload from public.operation_payloads where operation_id=pg_temp.uid('a6000000',10)),pg_temp.sale(10),'conflicting retry left the original payload intact');
select is((select semantic_hash from pg_temp.op(10)),(select private.operation_semantic_hash(private.parse_operation_envelope(pg_temp.env(pg_temp.uid('a6000000',10),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),10,pg_temp.uid('a2000000',1),pg_temp.sale(10))))),'original semantic hash is unchanged');
select is((select attempt_count from public.operation_conflicts where operation_id=pg_temp.uid('a6000000',10)),1,'changed retry is recorded once as a conflict attempt');
select is((select count(*)::integer from public.operation_dependencies where operation_id=pg_temp.uid('a6000000',12)),2,'structurally valid dependency edges are preserved for audit');
select is((select state from pg_temp.op(1)),'accepted','dependency target of a preserved operation is not re-executed or changed');
select is((select (operation_id,operation_type,payload_version,semantic_hash,actor_user_id,device_id,local_sequence,shop_session_id,client_created_at,timezone)::text from pg_temp.op(14)),(select value from waiting_identity),'waiting conversion preserves canonical operation identity and semantic hash');
select is((select payload from public.operation_payloads where operation_id=pg_temp.uid('a6000000',14)),pg_temp.sale(14),'waiting conversion preserves the original payload');
select is((select count(*)::integer from public.operation_dependencies where operation_id=pg_temp.uid('a6000000',14)),1,'waiting conversion preserves dependency edges');
select is((select state||'/'||result_code from pg_temp.op(14)),'needs_attention/actor_membership_revoked','waiting operation is durably terminal after revocation');
select ok((select processed_at is not null from pg_temp.op(14)),'waiting conversion records server processing time');
create temp table preserved as select pg_temp.kernel_rows() as kernel, pg_temp.effects() as effects,
  (select processed_at from pg_temp.op(10)) as processed_at;
grant select on preserved to authenticated;

-- Immutability of the preserved operation, payload, dependencies and conflicts.
select set_config('avyl.operation_claim','a0000000-0000-4000-8000-00000000000a:'||pg_temp.uid('a6000000',10),true);
select set_config('avyl.operation_execute','a0000000-0000-4000-8000-00000000000a:'||pg_temp.uid('a6000000',10),true);
select throws_ok($$update public.operations set state='accepted',result_code='sale_recorded' where operation_id=pg_temp.uid('a6000000',10)$$,'23514','operation mutation is not an allowed trusted transition','preserved Needs Attention cannot become accepted even with forged context');
select throws_ok($$update public.operations set actor_user_id=pg_temp.uid('a1000000',3) where operation_id=pg_temp.uid('a6000000',10)$$,'23514','operation mutation is not an allowed trusted transition','preserved actor attribution is immutable');
select throws_ok($$select private.finish_operation('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a6000000',10),'accepted','sale_recorded','{}'::jsonb)$$,'23514','operation_not_finishable','a terminal preserved operation cannot be finished');
select throws_ok($$update public.operation_payloads set payload='{}'::jsonb where operation_id=pg_temp.uid('a6000000',10)$$,'42501',null,'preserved payload is immutable');
select throws_ok($$delete from public.operation_dependencies where operation_id=pg_temp.uid('a6000000',12)$$,'42501',null,'preserved dependency edges cannot be removed');
select throws_ok($$delete from public.operation_conflicts where operation_id=pg_temp.uid('a6000000',10)$$,'23514',null,'conflict history cannot be removed');
select set_config('avyl.operation_claim','',true);
select set_config('avyl.operation_execute','',true);

-- ---------------------------------------------------------------------------
-- Denials: every failure is the same generic authorization outcome with no rows
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',2));
select throws_ok($$select public.expense_record(pg_temp.env(pg_temp.uid('a6000000',20),'expense.record',1,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),20,pg_temp.uid('a2000000',1),pg_temp.expense(20)))$$,'42501','not_authorized','revoked online expense v1 is not preserved');
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',21),'sale.create',3,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),21,pg_temp.uid('a2000000',1),pg_temp.sale(21)))$$,'42501','not_authorized','revoked sale v3 is not preserved');
select throws_ok($$select public.expense_record(pg_temp.env(pg_temp.uid('a6000000',22),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),22,pg_temp.uid('a2000000',1),pg_temp.expense(22,'purchase_payment')||jsonb_build_object('purchaseId',pg_temp.uid('ab000000',1))))$$,'42501','not_authorized','revoked purchase-payment expense is not preserved');
select throws_ok($$select public.expense_record(pg_temp.env(pg_temp.uid('a6000000',23),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),23,pg_temp.uid('a2000000',1),pg_temp.expense(23,'other','Paid 800101 5009 087')))$$,'42501','not_authorized','revoked ID-like expense description is not preserved');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',1),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),1,pg_temp.uid('a2000000',1),pg_temp.sale(1)))->>'state','accepted','revoked actor may replay their own previously accepted terminal result');
select pg_temp.act(pg_temp.uid('a1000000',3));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',1),'sale.create',2,pg_temp.uid('a1000000',3),pg_temp.uid('a3000000',1),1,pg_temp.uid('a2000000',1),pg_temp.sale(1)))->>'code','operation_id_conflict','different active actor receives only a stable operation-ID collision disposition');
select pg_temp.act(pg_temp.uid('a1000000',2));
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',1),'sale.create',2,pg_temp.uid('a1000000',3),pg_temp.uid('a3000000',1),1,pg_temp.uid('a2000000',1),pg_temp.sale(1)))$$,'42501','not_authorized','another active actor receives generic denial for a real terminal operation');
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',25),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',4),25,pg_temp.uid('a2000000',1),pg_temp.sale(25)))$$,'42501','not_authorized','revoked actor on a never-enrolled device is denied');
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',26),'sale.create',2,pg_temp.uid('a1000000',3),pg_temp.uid('a3000000',1),26,pg_temp.uid('a2000000',1),pg_temp.sale(26)))$$,'42501','not_authorized','revoked caller cannot claim another actor identity');
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',27),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),27,pg_temp.uid('a2000000',2),pg_temp.sale(27)))$$,'42501','not_authorized','revoked actor cannot use another shop''s session');
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',28),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),28,pg_temp.uid('a2000000',99),pg_temp.sale(28)))$$,'42501','not_authorized','revoked actor cannot reference an unknown session');
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',29),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),29,pg_temp.uid('a2000000',2),pg_temp.sale(29),'[]'::jsonb,'a0000000-0000-4000-8000-00000000000b'))$$,'42501','not_authorized','shop A enrollment cannot preserve into shop B where the actor was also a member');
select throws_ok($$select public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',5))$$,'42501','not_authorized','revoked actor cannot enroll a new device after revocation');
select throws_ok($$select public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1))$$,'42501','not_authorized','revoked actor cannot refresh an existing enrollment');
select throws_ok($$select public.expense_record(pg_temp.env(pg_temp.uid('a6000000',30),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),30,pg_temp.uid('a2000000',1),pg_temp.sale(30)))$$,'22023','operation_type_mismatch','typed RPC binding still applies to preserved operations');
select pg_temp.act(pg_temp.uid('a1000000',5));
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',32),'sale.create',2,pg_temp.uid('a1000000',5),pg_temp.uid('a3000000',1),32,pg_temp.uid('a2000000',1),pg_temp.sale(32)))$$,'42501','not_authorized','revoked member without any enrollment is denied');
select pg_temp.act(pg_temp.uid('a1000000',7));
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',33),'sale.create',2,pg_temp.uid('a1000000',7),pg_temp.uid('a3000000',7),33,pg_temp.uid('a2000000',1),pg_temp.sale(33)))$$,'42501','not_authorized','enrollment later than the recorded revocation is denied');
select pg_temp.act(pg_temp.uid('a1000000',4));
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',10),'sale.create',2,pg_temp.uid('a1000000',4),pg_temp.uid('a3000000',1),10,pg_temp.uid('a2000000',1),pg_temp.sale(10)))$$,'42501','not_authorized','never-member probing an existing operation ID is denied');
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',10),'sale.create',2,pg_temp.uid('a1000000',4),pg_temp.uid('a3000000',1),10,pg_temp.uid('a2000000',1),pg_temp.sale(34)))$$,'42501','not_authorized','never-member changed payload on an existing ID gets the identical denial');
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',34),'sale.create',2,pg_temp.uid('a1000000',4),pg_temp.uid('a3000000',1),34,pg_temp.uid('a2000000',1),pg_temp.sale(34)))$$,'42501','not_authorized','never-member with a fresh operation ID gets the identical denial');
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',35),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),35,pg_temp.uid('a2000000',1),pg_temp.sale(35)))$$,'42501','not_authorized','never-member claiming a revoked actor identity is denied');
select throws_ok($$select public.expense_record(pg_temp.env(pg_temp.uid('a6000000',36),'expense.record',2,pg_temp.uid('a1000000',4),pg_temp.uid('a3000000',1),36,pg_temp.uid('a2000000',1),pg_temp.expense(36)))$$,'42501','not_authorized','never-member eligible expense is denied');
select pg_temp.act(pg_temp.uid('a1000000',6));
select throws_ok($$select public.create_sale(pg_temp.env(pg_temp.uid('a6000000',37),'sale.create',2,pg_temp.uid('a1000000',6),pg_temp.uid('a3000000',1),37,pg_temp.uid('a2000000',1),pg_temp.sale(37)))$$,'42501','not_authorized','active member of shop B is a never-member of shop A');
reset role;
select is(pg_temp.kernel_rows(),(select kernel from preserved),'denied attempts created no operation, payload, dependency, conflict, device or enrollment rows');
select is(pg_temp.effects(),(select effects from baseline),'denied attempts created zero domain effects');
select is((select processed_at from pg_temp.op(10)),(select processed_at from preserved),'preserved result is unchanged by denied replays');

-- Revoked sequence claims are non-authoritative in either arrival order.
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',38),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),52,pg_temp.uid('a2000000',1),pg_temp.sale(38)))->>'code','actor_membership_revoked','revoked claim at sequence 52 is preserved');
select pg_temp.act(pg_temp.uid('a1000000',3));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',39),'sale.create',2,pg_temp.uid('a1000000',3),pg_temp.uid('a3000000',1),52,pg_temp.uid('a2000000',1),pg_temp.sale(39)))->>'code','sale_recorded','active operation can use sequence 52 after revoked preservation');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',70),'sale.create',2,pg_temp.uid('a1000000',3),pg_temp.uid('a3000000',1),53,pg_temp.uid('a2000000',1),pg_temp.sale(70)))->>'code','sale_recorded','active operation owns sequence 53 before revoked preservation');
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',71),'sale.create',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),53,pg_temp.uid('a2000000',1),pg_temp.sale(71)))->>'code','actor_membership_revoked','revoked preservation at an occupied sequence has the same result');

-- ---------------------------------------------------------------------------
-- Dependency coherence and unchanged active-member behavior
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',3));
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',40),'sale.create',2,pg_temp.uid('a1000000',3),pg_temp.uid('a3000000',1),40,pg_temp.uid('a2000000',1),pg_temp.sale(40),
  jsonb_build_array(pg_temp.uid('a6000000',10))))->>'code','dependency_failed','an active operation depending on a preserved one needs attention');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',4),'sale.create',2,pg_temp.uid('a1000000',3),pg_temp.uid('a3000000',1),2,pg_temp.uid('a2000000',1),pg_temp.sale(4,'card')))->>'replayed','true','active member replay is unchanged');
select is(public.create_sale(pg_temp.env(pg_temp.uid('a6000000',41),'sale.create',2,pg_temp.uid('a1000000',3),pg_temp.uid('a3000000',1),41,pg_temp.uid('a2000000',1),pg_temp.sale(41)))->>'code','sale_recorded','active member on the shared device still executes normally');
reset role;
select is((select count(*)::integer from public.sales where operation_id=pg_temp.uid('a6000000',40)),0,'dependency_failed sale has zero effects');
select is((select count(*)::integer from public.sales where operation_id=pg_temp.uid('a6000000',41)),1,'active sale owns exactly one sale');
create temp table before_quota as select pg_temp.effects() as effects;

-- ---------------------------------------------------------------------------
-- Preservation is bounded per shop actor
-- ---------------------------------------------------------------------------
create temp table quota as select private.revoked_preservation_limit() - 1 - count(*)::integer as remaining
  from public.operations where actor_user_id=pg_temp.uid('a1000000',2) and result_code='actor_membership_revoked';
grant select on quota to authenticated;
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',2));
select lives_ok($$do $body$
declare i integer;
begin
  for i in 1..(select remaining from quota) loop
    perform public.expense_record(pg_temp.env(pg_temp.uid('a6100000',i),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),1000+i,pg_temp.uid('a2000000',1),pg_temp.expense(1000+i)));
  end loop;
end $body$ $$,'revoked actor fills the preservation bound');
reset role;
select is((select count(*)::integer from public.operations where actor_user_id=pg_temp.uid('a1000000',2) and result_code='actor_membership_revoked'),999,'bulk preservation reaches exactly 999 rows');
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',2));
select is(public.expense_record(pg_temp.env(pg_temp.uid('a6300000',1),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),6001,pg_temp.uid('a2000000',1),pg_temp.expense(6001)))->>'code','actor_membership_revoked','the 1000th new preservation is accepted from the 999-row boundary');
select is(public.expense_record(pg_temp.env(pg_temp.uid('a6100000',1),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),1001,pg_temp.uid('a2000000',1),pg_temp.expense(1001)))->>'replayed','true','exact operation replay succeeds at the 1000-row cap');
select is(public.expense_record(pg_temp.env(pg_temp.uid('a6100000',1),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),1001,pg_temp.uid('a2000000',1),pg_temp.expense(1001,'supplies','changed payload')))->>'code','operation_id_conflict','changed-payload conflict succeeds at the cap without another claim');
select throws_ok($$select public.expense_record(pg_temp.env(pg_temp.uid('a6200000',1),'expense.record',2,pg_temp.uid('a1000000',2),pg_temp.uid('a3000000',1),5000,pg_temp.uid('a2000000',1),pg_temp.expense(5000)))$$,'42501','not_authorized','preservation beyond the bound is denied');
reset role;
select is((select count(*)::integer from public.operations where actor_user_id=pg_temp.uid('a1000000',2) and result_code='actor_membership_revoked'),1000,'exactly the bounded number of operations is preserved');
select is(pg_temp.effects(),(select effects from before_quota),'bulk preservation still created zero domain effects');

-- ---------------------------------------------------------------------------
-- Membership re-add uses new device-enrollment provenance
-- ---------------------------------------------------------------------------
create temp table readded_membership(id uuid);
with inserted as (
  insert into public.shop_memberships(shop_id,user_id,role)
  values ('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a1000000',2),'worker')
  returning id
)
insert into readded_membership select id from inserted;
grant select on readded_membership to authenticated;
set local role authenticated;
select pg_temp.act(pg_temp.uid('a1000000',2));
select is((public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1)))->>'membershipId',
  (select id::text from readded_membership),'re-added membership receives its own enrollment evidence');
select is((public.register_device_actor('a0000000-0000-4000-8000-00000000000a',pg_temp.uid('a3000000',1)))->>'replayed','true',
  're-enrollment is idempotent for the new membership');
reset role;
select is((select count(*)::integer from public.device_actors where shop_id='a0000000-0000-4000-8000-00000000000a'
  and device_id=pg_temp.uid('a3000000',1) and actor_user_id=pg_temp.uid('a1000000',2)),2,
  'old and re-added membership enrollment provenance are both retained');
select is((select count(*)::integer from public.device_actors d join readded_membership m on m.id=d.membership_id
  where d.shop_id='a0000000-0000-4000-8000-00000000000a' and d.device_id=pg_temp.uid('a3000000',1)
    and d.actor_user_id=pg_temp.uid('a1000000',2)),1,'new membership enrollment is stored exactly once');
select * from finish();
rollback;
