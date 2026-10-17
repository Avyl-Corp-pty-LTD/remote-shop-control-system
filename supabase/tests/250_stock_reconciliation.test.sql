begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('25000000-0000-4000-8000-000000000001','authenticated','authenticated','recon-owner@test.invalid','',now(),'{}','{}'),
 ('25000000-0000-4000-8000-000000000002','authenticated','authenticated','recon-worker@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('25100000-0000-4000-8000-000000000001','Reconciliation fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('25200000-0000-4000-8000-000000000001','25100000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000001','owner'),
 ('25200000-0000-4000-8000-000000000002','25100000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('25100000-0000-4000-8000-000000000001','25300000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000001'),
 ('25100000-0000-4000-8000-000000000001','25300000-0000-4000-8000-000000000002','25000000-0000-4000-8000-000000000002');
create function pg_temp.act(actor uuid) returns void language sql as $$
 select set_config('request.jwt.claim.sub',actor::text,true);
 select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true)
$$;
create function pg_temp.env(actor uuid,device uuid,seq bigint,op uuid,kind text,session uuid,payload jsonb) returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',kind,'payloadVersion',1,
  'shopId','25100000-0000-4000-8000-000000000001','actorId',actor,'actorMembershipId',
  (select m.id from public.shop_memberships m where m.shop_id='25100000-0000-4000-8000-000000000001' and m.user_id=actor),
  'deviceId',device,'localSequence',seq,'shopSessionId',session,'clientCreatedAt','2026-10-13T10:00:00+02:00',
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
create function pg_temp.uid(prefix text,n integer) returns uuid language sql immutable as $$
 select (prefix||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;

set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('25400000-0000-4000-8000-000000000001','25100000-0000-4000-8000-000000000001')$$,'Owner opens shop session');
select lives_ok($$select public.activate_shop_session('25400000-0000-4000-8000-000000000001')$$,'Owner activates shop session');
select lives_ok($$select public.create_product('25500000-0000-4000-8000-000000000001','25100000-0000-4000-8000-000000000001','Tea tins','physical','each','fixed','25600000-0000-4000-8000-000000000001',1000)$$,'variance product created');
select lives_ok($$select public.create_product('25500000-0000-4000-8000-000000000002','25100000-0000-4000-8000-000000000001','Zero tins','physical','each','fixed','25600000-0000-4000-8000-000000000002',1000)$$,'zero product created');
select lives_ok($$select public.create_product('25500000-0000-4000-8000-000000000003','25100000-0000-4000-8000-000000000001','New tins','physical','each','fixed','25600000-0000-4000-8000-000000000003',1000)$$,'uninitialized product created');
select lives_ok($$select public.create_product('25500000-0000-4000-8000-000000000004','25100000-0000-4000-8000-000000000001','Reject tins','physical','each','fixed','25600000-0000-4000-8000-000000000004',1000)$$,'rejection product created');
select lives_ok($$select public.create_product('25500000-0000-4000-8000-000000000005','25100000-0000-4000-8000-000000000001','Unresolved tins','physical','each','fixed','25600000-0000-4000-8000-000000000005',1000)$$,'unresolved-operation product created');
select lives_ok($$select public.create_product('25500000-0000-4000-8000-000000000006','25100000-0000-4000-8000-000000000001','Digital service','digital_service','each','fixed','25600000-0000-4000-8000-000000000006',1000)$$,'digital product is prepared outside the physical evaluation universe');
select is(public.inventory_opening_balance(pg_temp.env('25000000-0000-4000-8000-000000000001','25300000-0000-4000-8000-000000000001',1,'25700000-0000-4000-8000-000000000001','inventory.opening_balance','25400000-0000-4000-8000-000000000001',
 jsonb_build_object('openingId','25800000-0000-4000-8000-000000000001','lines',jsonb_build_array(
  jsonb_build_object('lineId','25900000-0000-4000-8000-000000000001','productId','25500000-0000-4000-8000-000000000001','quantityThousandths','3000'),
  jsonb_build_object('lineId','25900000-0000-4000-8000-000000000002','productId','25500000-0000-4000-8000-000000000002','quantityThousandths','0'),
  jsonb_build_object('lineId','25900000-0000-4000-8000-000000000003','productId','25500000-0000-4000-8000-000000000004','quantityThousandths','1000'),
  jsonb_build_object('lineId','25900000-0000-4000-8000-000000000004','productId','25500000-0000-4000-8000-000000000005','quantityThousandths','1000')))))->>'code','opening_recorded','canonical opening establishes positive, zero, rejection and unresolved-operation test stock');
reset role;
select set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000009',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000009','sale.create',1,1,sha256(convert_to('unresolved-count-test','UTF8')),1,'25000000-0000-4000-8000-000000000002','worker','25300000-0000-4000-8000-000000000002',2,'25400000-0000-4000-8000-000000000001','2026-10-13T10:00:00+02:00','Africa/Johannesburg','claimed');
insert into public.operation_payloads(shop_id,operation_id,payload)
values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000009',jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('productId','25500000-0000-4000-8000-000000000005','productKind','physical','quantityThousandths','1000'))));
update public.operations set state='needs_attention',result_code='dependencies_pending',processed_at=clock_timestamp()
where shop_id='25100000-0000-4000-8000-000000000001' and operation_id='25a00000-0000-4000-8000-000000000009';
select set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000030',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state,result_code,processed_at)
values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000030','sale.create',1,1,sha256(convert_to('unresolved-zero-quantity','UTF8')),1,'25000000-0000-4000-8000-000000000002','worker','25300000-0000-4000-8000-000000000002',20,'25400000-0000-4000-8000-000000000001','2026-10-13T10:00:00+02:00','Africa/Johannesburg','claimed',null,null);
insert into public.operation_payloads(shop_id,operation_id,payload) values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000030',jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('productId','25500000-0000-4000-8000-000000000005','productKind','physical','quantityThousandths','0'))));
update public.operations set state='rejected',result_code='invalid_payload',processed_at=clock_timestamp() where shop_id='25100000-0000-4000-8000-000000000001' and operation_id='25a00000-0000-4000-8000-000000000030';
select set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000031',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state,result_code,processed_at)
values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000031','sale.create',1,1,sha256(convert_to('unresolved-missing-quantity','UTF8')),1,'25000000-0000-4000-8000-000000000002','worker','25300000-0000-4000-8000-000000000002',21,'25400000-0000-4000-8000-000000000001','2026-10-13T10:00:00+02:00','Africa/Johannesburg','claimed',null,null);
insert into public.operation_payloads(shop_id,operation_id,payload) values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000031',jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('productId','25500000-0000-4000-8000-000000000005','productKind','physical'))));
update public.operations set state='rejected',result_code='invalid_payload',processed_at=clock_timestamp() where shop_id='25100000-0000-4000-8000-000000000001' and operation_id='25a00000-0000-4000-8000-000000000031';
select set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000032',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state,result_code,processed_at)
values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000032','sale.create',1,1,sha256(convert_to('unresolved-nonnumeric-quantity','UTF8')),1,'25000000-0000-4000-8000-000000000002','worker','25300000-0000-4000-8000-000000000002',22,'25400000-0000-4000-8000-000000000001','2026-10-13T10:00:00+02:00','Africa/Johannesburg','claimed',null,null);
insert into public.operation_payloads(shop_id,operation_id,payload) values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000032',jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('productId','25500000-0000-4000-8000-000000000005','productKind','physical','quantityThousandths','many'))));
update public.operations set state='rejected',result_code='invalid_payload',processed_at=clock_timestamp() where shop_id='25100000-0000-4000-8000-000000000001' and operation_id='25a00000-0000-4000-8000-000000000032';
select set_config('avyl.operation_claim','',true);
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing_v2('25400000-0000-4000-8000-000000000001',3)$$,'Owner starts blind count attempt');
reset role;

set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000002');
create temporary table count_scope(result jsonb);
insert into count_scope select public.list_count_scope('25100000-0000-4000-8000-000000000001','25400000-0000-4000-8000-000000000001');
select is(jsonb_array_length((select result->'products' from count_scope)),4,'scope includes active initialized products and omits uninitialized');
create function pg_temp.zero_count_lines() returns jsonb language sql stable as $$
 select coalesce(jsonb_agg(jsonb_build_object('productId',p.value->>'productId','unitCode',p.value->>'unitCode',
   'entryMarker','zero_confirmed','countedQuantityThousandths','0') order by p.value->>'productId'),'[]'::jsonb)
 from jsonb_array_elements((select result->'products' from count_scope)) p(value)
$$;
create function pg_temp.count_payload(count_id uuid, count_lines jsonb) returns jsonb language sql stable as $$
 select jsonb_build_object('countId',count_id,'closingAttemptSeq',((select result->'blindContext' from count_scope)->>'closingAttemptSeq')::integer,
   'blindContext',(select result->'blindContext' from count_scope),'localUnsyncedPhysicalCount',2,'lines',count_lines)
$$;
create function pg_temp.submit_test_count(operation_id uuid, op_seq integer, count_id uuid, count_lines jsonb)
returns jsonb language sql stable as $$
 select public.stock_count_submit(pg_temp.env('25000000-0000-4000-8000-000000000002',
   '25300000-0000-4000-8000-000000000002',op_seq,operation_id,'stock.count_submit',
   '25400000-0000-4000-8000-000000000001',pg_temp.count_payload(count_id,count_lines)))
$$;
create temporary table invalid_count_results(label text,result jsonb);
insert into invalid_count_results values
 ('missing',pg_temp.submit_test_count('25a00000-0000-4000-8000-000000000010',10,'25b00000-0000-4000-8000-000000000010',
   (select jsonb_agg(x.value order by x.ordinality) from jsonb_array_elements(pg_temp.zero_count_lines()) with ordinality x(value,ordinality) where x.ordinality<4))),
 ('duplicate',pg_temp.submit_test_count('25a00000-0000-4000-8000-000000000011',11,'25b00000-0000-4000-8000-000000000011',
   pg_temp.zero_count_lines()||jsonb_build_array(pg_temp.zero_count_lines()->0))),
 ('extra',pg_temp.submit_test_count('25a00000-0000-4000-8000-000000000012',12,'25b00000-0000-4000-8000-000000000012',
   pg_temp.zero_count_lines()||jsonb_build_array(jsonb_build_object('productId','25500000-0000-4000-8000-000000000006','unitCode','each','entryMarker','entered','countedQuantityThousandths','1000')))),
 ('wrong_unit',pg_temp.submit_test_count('25a00000-0000-4000-8000-000000000013',13,'25b00000-0000-4000-8000-000000000013',
   (select jsonb_agg(case when x.value->>'productId'='25500000-0000-4000-8000-000000000001'
      then jsonb_set(x.value,'{unitCode}','"pack"'::jsonb) else x.value end order by x.ordinality)
    from jsonb_array_elements(pg_temp.zero_count_lines()) with ordinality x(value,ordinality)))),
 ('blank_is_not_zero',pg_temp.submit_test_count('25a00000-0000-4000-8000-000000000014',14,'25b00000-0000-4000-8000-000000000014',
   jsonb_set(pg_temp.zero_count_lines(),'{0,entryMarker}','"entered"'::jsonb))),
 ('over_precision',pg_temp.submit_test_count('25a00000-0000-4000-8000-000000000015',15,'25b00000-0000-4000-8000-000000000015',
   jsonb_set(jsonb_set(pg_temp.zero_count_lines(),'{0,entryMarker}','"entered"'::jsonb),'{0,countedQuantityThousandths}','"1"'::jsonb))),
 ('negative',pg_temp.submit_test_count('25a00000-0000-4000-8000-000000000016',16,'25b00000-0000-4000-8000-000000000016',
   jsonb_set(pg_temp.zero_count_lines(),'{0,countedQuantityThousandths}','"-1"'::jsonb))),
 ('negative_local_pending',public.stock_count_submit(pg_temp.env('25000000-0000-4000-8000-000000000002','25300000-0000-4000-8000-000000000002',17,
   '25a00000-0000-4000-8000-000000000017','stock.count_submit','25400000-0000-4000-8000-000000000001',
   jsonb_set(pg_temp.count_payload('25b00000-0000-4000-8000-000000000017',pg_temp.zero_count_lines()),'{localUnsyncedPhysicalCount}','-1'::jsonb)))),
 ('missing_local_pending',public.stock_count_submit(pg_temp.env('25000000-0000-4000-8000-000000000002','25300000-0000-4000-8000-000000000002',18,
   '25a00000-0000-4000-8000-000000000018','stock.count_submit','25400000-0000-4000-8000-000000000001',
   pg_temp.count_payload('25b00000-0000-4000-8000-000000000018',pg_temp.zero_count_lines())-'localUnsyncedPhysicalCount'))),
 ('fractional_local_pending',public.stock_count_submit(pg_temp.env('25000000-0000-4000-8000-000000000002','25300000-0000-4000-8000-000000000002',19,
   '25a00000-0000-4000-8000-000000000019','stock.count_submit','25400000-0000-4000-8000-000000000001',
   jsonb_set(pg_temp.count_payload('25b00000-0000-4000-8000-000000000019',pg_temp.zero_count_lines()),'{localUnsyncedPhysicalCount}','"0.5"'::jsonb))));
reset role;
select is((select result->>'code' from invalid_count_results where label='missing'),'stock_count_incomplete','missing required product is rejected without turning omission into zero');
select is((select result->>'code' from invalid_count_results where label='duplicate'),'stock_count_incomplete','duplicate product is rejected');
select is((select result->>'code' from invalid_count_results where label='extra'),'stock_count_incomplete','extra digital product is rejected from the physical count scope');
select is((select result->>'code' from invalid_count_results where label='wrong_unit'),'count_scope_changed','wrong product unit is rejected');
select is((select result->>'code' from invalid_count_results where label='blank_is_not_zero'),'stock_count_incomplete','entered zero is rejected unless explicit zero confirmation is used');
select is((select result->>'code' from invalid_count_results where label='over_precision'),'quantity_invalid_for_unit','whole-unit precision is enforced exactly');
select is((select result->>'code' from invalid_count_results where label='negative'),'stock_count_incomplete','negative physical quantities are rejected');
select is((select result->>'code' from invalid_count_results where label='negative_local_pending'),'invalid_count_payload','negative local pending provenance is rejected');
select is((select result->>'code' from invalid_count_results where label='missing_local_pending'),'invalid_count_payload','missing local pending provenance is rejected');
select is((select result->>'code' from invalid_count_results where label='fractional_local_pending'),'invalid_count_payload','fractional local pending provenance is rejected');
select is((select count(*)::integer from public.stock_counts where shop_id='25100000-0000-4000-8000-000000000001'),0,'invalid all-or-nothing submissions persist no count evidence');
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000002');
create temporary table count_out(result jsonb);
insert into count_out select public.stock_count_submit(pg_temp.env('25000000-0000-4000-8000-000000000002','25300000-0000-4000-8000-000000000002',1,
 '25a00000-0000-4000-8000-000000000001','stock.count_submit','25400000-0000-4000-8000-000000000001',
 jsonb_build_object('countId','25b00000-0000-4000-8000-000000000001','closingAttemptSeq',((select result->'blindContext' from count_scope)->>'closingAttemptSeq')::integer,
  'blindContext',(select result->'blindContext' from count_scope),'localUnsyncedPhysicalCount',2,'lines',jsonb_build_array(
   jsonb_build_object('productId','25500000-0000-4000-8000-000000000001','unitCode','each','entryMarker','entered','countedQuantityThousandths','5000'),
   jsonb_build_object('productId','25500000-0000-4000-8000-000000000002','unitCode','each','entryMarker','zero_confirmed','countedQuantityThousandths','0'),
   jsonb_build_object('productId','25500000-0000-4000-8000-000000000004','unitCode','each','entryMarker','zero_confirmed','countedQuantityThousandths','0'),
   jsonb_build_object('productId','25500000-0000-4000-8000-000000000005','unitCode','each','entryMarker','entered','countedQuantityThousandths','2000')))));
select is((select result->>'code' from count_out),'stock_count_recorded','complete count commits');
reset role;
select is((select local_unsynced_physical_count from public.stock_counts where shop_id='25100000-0000-4000-8000-000000000001' and id='25b00000-0000-4000-8000-000000000001'),2,'server stores local pending count as provenance without treating it as global absence proof');
select is((select count(*)::integer from public.stock_count_lines where shop_id='25100000-0000-4000-8000-000000000001'),4,'counted, explicit-zero and unresolved-operation evidence lines persist');
select is((select count(*)::integer from public.stock_count_line_unresolved_ops where shop_id='25100000-0000-4000-8000-000000000001' and count_id='25b00000-0000-4000-8000-000000000001' and quantity_provenance_status='unparseable' and derived_physical_quantity is null),3,'zero, missing and non-numeric unresolved Sale quantities are captured as unknown without aborting the count');
select is((select count(*)::integer from public.stock_count_lines where shop_id='25100000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000006'),0,'digital product is not evaluated as physical count evidence');
create function pg_temp.add_out_of_universe_line() returns void language plpgsql as $$
begin
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_count_lines(shop_id,count_id,product_id,unit_code,expected_quantity,counted_quantity,entry_marker)
  values('25100000-0000-4000-8000-000000000001','25b00000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000006','each',0,1,'entered');
  set constraints all immediate;
end
$$;
select throws_ok('select pg_temp.add_out_of_universe_line()','23514','stock_count_scope_not_total','deferred totality assertion rejects an extra digital scope evaluation at commit boundary');
select is((select count(*)::integer from public.stock_count_lines where shop_id='25100000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000006'),0,'failed totality proof leaves no extra line persisted');
select is((select difference from public.stock_count_lines where shop_id='25100000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000001'),2.000::numeric,'database derives exact count difference');
select is((select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and movement_type='count_adjustment'),0,'count submission itself creates no inventory movement');
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000002');
select is(public.get_stock_count_submit_status('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000001')->>'state','accepted','canonical status recovery sees the committed operation');
select is(public.get_stock_count_result('25100000-0000-4000-8000-000000000001','25b00000-0000-4000-8000-000000000001')->>'visibility','revealed_post_window','post-count result reader authorizes after commit without ACTIVE grant');
create temporary table owner_reconciliation(result jsonb);
reset role;
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
insert into owner_reconciliation select public.list_stock_reconciliation('25100000-0000-4000-8000-000000000001');
select is((select l.value->>'state' from owner_reconciliation r cross join lateral jsonb_array_elements(r.result->0->'lines') l(value) where l.value->>'productId'='25500000-0000-4000-8000-000000000001'),'pending','Owner read model marks a nonzero unblocked line decidable');
select is((select l.value->>'state' from owner_reconciliation r cross join lateral jsonb_array_elements(r.result->0->'lines') l(value) where l.value->>'productId'='25500000-0000-4000-8000-000000000005'),'pending_investigation','known unresolved physical operation marks its count line as pending investigation');
select ok(not ((select l.value from owner_reconciliation r cross join lateral jsonb_array_elements(r.result->0->'lines') l(value) where l.value->>'productId'='25500000-0000-4000-8000-000000000001') ? 'actor_user_id'),'Owner read model omits actor identity');
select ok(not ((select l.value from owner_reconciliation r cross join lateral jsonb_array_elements(r.result->0->'lines') l(value) where l.value->>'productId'='25500000-0000-4000-8000-000000000005') ? 'payload'),'Owner read model omits raw unresolved operation payload');
select is((select count(*)::integer from jsonb_array_elements((select l.value->'unresolvedOperations' from owner_reconciliation r cross join lateral jsonb_array_elements(r.result->0->'lines') l(value) where l.value->>'productId'='25500000-0000-4000-8000-000000000005')) x(value) where x.value->>'quantityProvenanceStatus'='unparseable' and x.value->>'derivedPhysicalQuantityThousandths' is null),3,'Owner gets normalized unknown quantity for all three malformed provenance variants');
select ok(not ((select l.value->'unresolvedOperations'->0 from owner_reconciliation r cross join lateral jsonb_array_elements(r.result->0->'lines') l(value) where l.value->>'productId'='25500000-0000-4000-8000-000000000005') ?| array['payload','actorUserId','payment','tender','rawJson']),'Owner unresolved context excludes payload, actor and payment details');
reset role;
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000002');
select throws_ok($$select public.list_stock_reconciliation('25100000-0000-4000-8000-000000000001')$$,'42501','not_authorized','Worker cannot read Owner reconciliation surface');
reset role;

set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
create temporary table unresolved_decision(result jsonb);
insert into unresolved_decision select public.stock_reconciliation_decide(pg_temp.env('25000000-0000-4000-8000-000000000001','25300000-0000-4000-8000-000000000001',6,
 '25a00000-0000-4000-8000-000000000033','stock.reconciliation_decide','25400000-0000-4000-8000-000000000001',
 jsonb_build_object('decisionId','25b00000-0000-4000-8000-000000000010','countId','25b00000-0000-4000-8000-000000000001','lines',jsonb_build_array(
  jsonb_build_object('decisionLineId','25c00000-0000-4000-8000-000000000010','countLineProductId','25500000-0000-4000-8000-000000000005','decision','approve','seenDifferenceThousandths','1000','reasonCode','count_confirmed')))));
select is((select result->>'state' from unresolved_decision),'needs_attention','malformed unresolved physical provenance refuses Owner decision');
select is((select result->>'code' from unresolved_decision),'line_needs_attention','malformed provenance maps to the canonical Needs Attention result');
reset role;
select is((select count(*)::integer from public.stock_reconciliation_decision_lines where shop_id='25100000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000005'),0,'unknown quantity line receives no approval or rejection');
select is((select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000005' and movement_type='count_adjustment'),0,'unknown quantity line creates no adjustment');

set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
create temporary table decide_out(result jsonb);
insert into decide_out select public.stock_reconciliation_decide(pg_temp.env('25000000-0000-4000-8000-000000000001','25300000-0000-4000-8000-000000000001',2,
 '25a00000-0000-4000-8000-000000000002','stock.reconciliation_decide','25400000-0000-4000-8000-000000000001',
 jsonb_build_object('decisionId','25b00000-0000-4000-8000-000000000002','countId','25b00000-0000-4000-8000-000000000001','lines',jsonb_build_array(
  jsonb_build_object('decisionLineId','25c00000-0000-4000-8000-000000000001','countLineProductId','25500000-0000-4000-8000-000000000001','decision','approve','seenDifferenceThousandths','2000','reasonCode','count_confirmed')))));
select is((select result->>'code' from decide_out),'reconciliation_decided','Owner approves server-derived nonzero difference');
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
select is(public.get_stock_reconciliation_status('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000002')->>'state','accepted','Owner status recovery reads committed decision result');
reset role;
select is((select quantity_delta from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and movement_type='count_adjustment'),2.000::numeric,'approval creates exactly the approved adjustment');
create function pg_temp.duplicate_count_line_decision() returns void language plpgsql as $$
begin
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
  values('25100000-0000-4000-8000-000000000001','25b00000-0000-4000-8000-000000000005','25b00000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000009','25000000-0000-4000-8000-000000000001','25200000-0000-4000-8000-000000000001');
  insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
  values('25100000-0000-4000-8000-000000000001','25c00000-0000-4000-8000-000000000004','25b00000-0000-4000-8000-000000000005','25b00000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000001','each',2,true,'reject',null,'not_adjusted');
end
$$;
select throws_ok('select pg_temp.duplicate_count_line_decision()','23505',null,'database uniqueness prevents a second terminal decision for one count line');
select is((select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000002'),0,'zero-difference line remains non-decidable without adjustment');

-- Force the deferred assertion while still inside the test transaction. This
-- proves the approved-line/movement pair is checked at the commit boundary,
-- rather than relying on the RPC to always create both rows.
create function pg_temp.approved_line_without_adjustment() returns void language plpgsql as $$
begin
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
  values('25100000-0000-4000-8000-000000000001','25b00000-0000-4000-8000-000000000006','25b00000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000009','25000000-0000-4000-8000-000000000001','25200000-0000-4000-8000-000000000001');
  insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
  values('25100000-0000-4000-8000-000000000001','25c00000-0000-4000-8000-000000000006','25b00000-0000-4000-8000-000000000006','25b00000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000005','each',1,true,'approve',1,'count_confirmed');
  set constraints stock_decision_adjustment_commit_check immediate;
end
$$;
select throws_ok('select pg_temp.approved_line_without_adjustment()','23514','approved_count_adjustment_missing','forced deferred check rejects an approved nonzero line without its matching movement');

-- A zero-difference line cannot be promoted into the approved source row a
-- count_adjustment requires. The composite FK binds decision truth back to the
-- generated count-line decidability and rejects that malformed linkage.
create function pg_temp.approve_zero_difference_line() returns void language plpgsql as $$
begin
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
  values('25100000-0000-4000-8000-000000000001','25b00000-0000-4000-8000-000000000006','25b00000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000009','25000000-0000-4000-8000-000000000001','25200000-0000-4000-8000-000000000001');
  insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
  values('25100000-0000-4000-8000-000000000001','25c00000-0000-4000-8000-000000000007','25b00000-0000-4000-8000-000000000006','25b00000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000002','each',0,true,'approve',0,'count_confirmed');
end
$$;
select throws_ok('select pg_temp.approve_zero_difference_line()','23514',null,'database rejects a would-be adjustment source linked to a zero-difference count line');
select is((select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000002'),0,'zero-difference adjustment attempt persists no movement');

set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
create temporary table reject_out(result jsonb);
insert into reject_out select public.stock_reconciliation_decide(pg_temp.env('25000000-0000-4000-8000-000000000001','25300000-0000-4000-8000-000000000001',3,
 '25a00000-0000-4000-8000-000000000003','stock.reconciliation_decide','25400000-0000-4000-8000-000000000001',
 jsonb_build_object('decisionId','25b00000-0000-4000-8000-000000000003','countId','25b00000-0000-4000-8000-000000000001','lines',jsonb_build_array(
  jsonb_build_object('decisionLineId','25c00000-0000-4000-8000-000000000002','countLineProductId','25500000-0000-4000-8000-000000000004','decision','reject','seenDifferenceThousandths','-1000','reasonCode','not_adjusted')))));
select is((select result->>'code' from reject_out),'reconciliation_decided','Owner may terminally reject a nonzero eligible line');
reset role;
select is((select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000004'),1,'rejection creates no count adjustment movement');
create function pg_temp.try_count_adjustment(movement_id uuid, product_id uuid, quantity numeric, source_line uuid, source_operation uuid)
returns void language plpgsql as $$
begin
  perform set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:'||source_operation::text,true);
  perform set_config('avyl.operation_execute','25100000-0000-4000-8000-000000000001:'||source_operation::text,true);
  perform set_config('avyl.inventory_write','25100000-0000-4000-8000-000000000001:'||source_operation::text,true);
  insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
    reconciliation_line_id,operation_id,shop_session_id,actor_user_id)
  values(movement_id,'25100000-0000-4000-8000-000000000001',product_id,'physical','each',quantity,'count_adjustment',
    source_line,source_operation,'25400000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000001');
end
$$;
select throws_ok(
  $$select pg_temp.try_count_adjustment(
    '25d00000-0000-4000-8000-000000000008',
    '25500000-0000-4000-8000-000000000002',
    1,
    '25c00000-0000-4000-8000-000000000007',
    '25a00000-0000-4000-8000-000000000002'
  )$$,
  '23503', null,
  'database rejects a malformed count_adjustment directly linked to a zero-difference count line'
);
select is(
  (select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and id='25d00000-0000-4000-8000-000000000008'),
  0,
  'zero-difference malformed adjustment is not persisted'
);
create function pg_temp.try_bad_adjustment_source(movement_id uuid, movement_product uuid, quantity numeric)
returns void language plpgsql as $$
begin
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
  values('25100000-0000-4000-8000-000000000001','25b00000-0000-4000-8000-000000000006','25b00000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000009','25000000-0000-4000-8000-000000000001','25200000-0000-4000-8000-000000000001');
  insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
  values('25100000-0000-4000-8000-000000000001','25c00000-0000-4000-8000-000000000006','25b00000-0000-4000-8000-000000000006','25b00000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000005','each',1,true,'approve',1,'count_confirmed');
  perform set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000002',true);
  perform set_config('avyl.operation_execute','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000002',true);
  perform set_config('avyl.inventory_write','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000002',true);
  insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
    reconciliation_line_id,operation_id,shop_session_id,actor_user_id)
  values(movement_id,'25100000-0000-4000-8000-000000000001',movement_product,'physical','each',quantity,'count_adjustment',
    '25c00000-0000-4000-8000-000000000006','25a00000-0000-4000-8000-000000000002',
    '25400000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000001');
end
$$;
select throws_ok($$select pg_temp.try_count_adjustment('25d00000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000001',2,'25c00000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000002')$$,
  '23505',null,'database unique source index rejects a duplicate count adjustment');
select throws_ok($$select pg_temp.try_bad_adjustment_source('25d00000-0000-4000-8000-000000000002','25500000-0000-4000-8000-000000000005',3)$$,
  '23503',null,'composite adjustment source FK rejects a wrong quantity');
select throws_ok($$select pg_temp.try_bad_adjustment_source('25d00000-0000-4000-8000-000000000005','25500000-0000-4000-8000-000000000005',-1)$$,
  '23503',null,'composite adjustment source FK rejects the wrong sign');
select throws_ok($$select pg_temp.try_bad_adjustment_source('25d00000-0000-4000-8000-000000000003','25500000-0000-4000-8000-000000000004',1)$$,
  '23503',null,'composite adjustment source FK rejects a wrong product');
select throws_ok($$select pg_temp.try_count_adjustment('25d00000-0000-4000-8000-000000000004','25500000-0000-4000-8000-000000000004',-1,'25c00000-0000-4000-8000-000000000002','25a00000-0000-4000-8000-000000000003')$$,
  '23503',null,'composite adjustment source FK rejects an adjustment for a rejected line');
select is((select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and movement_type='count_adjustment'),1,'failed adjustment mutations persist no extra movement');
create function pg_temp.mismatched_adjustment_operation_source() returns void language plpgsql as $$
begin
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
  values('25100000-0000-4000-8000-000000000001','25b00000-0000-4000-8000-000000000008','25b00000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000009','25000000-0000-4000-8000-000000000001','25200000-0000-4000-8000-000000000001');
  insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
  values('25100000-0000-4000-8000-000000000001','25c00000-0000-4000-8000-000000000008','25b00000-0000-4000-8000-000000000008','25b00000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000005','each',1,true,'approve',1,'count_confirmed');
  perform set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000002',true);
  perform set_config('avyl.operation_execute','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000002',true);
  perform set_config('avyl.inventory_write','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000002',true);
  insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
    reconciliation_line_id,operation_id,shop_session_id,actor_user_id)
  values('25d00000-0000-4000-8000-000000000009','25100000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000005','physical','each',1,'count_adjustment',
    '25c00000-0000-4000-8000-000000000008','25a00000-0000-4000-8000-000000000002','25400000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000001');
  set constraints stock_decision_adjustment_commit_check immediate;
end
$$;
select throws_ok('select pg_temp.mismatched_adjustment_operation_source()','23514','count_adjustment_source_mismatch','deferred integrity rejects a movement operation that differs from its decision source');
select is((select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and id='25d00000-0000-4000-8000-000000000009'),0,'mismatched decision-operation adjustment is not persisted');
set local session_replication_role = replica;
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,closed_at,closed_by,business_date)
values('25400000-0000-4000-8000-000000000002','25100000-0000-4000-8000-000000000001','closed',
  '2026-10-12T06:00:00Z','25000000-0000-4000-8000-000000000001','2026-10-12T18:00:00Z',
  '25000000-0000-4000-8000-000000000001','2026-10-12');
set local session_replication_role = origin;
select set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-00000000000a',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-00000000000a','stock.reconciliation_decide',1,1,sha256(convert_to('wrong-session-adjustment-source','UTF8')),1,'25000000-0000-4000-8000-000000000001','owner','25300000-0000-4000-8000-000000000001',5,'25400000-0000-4000-8000-000000000002','2026-10-13T10:00:00+02:00','Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','',true);
create function pg_temp.mismatched_adjustment_session_source() returns void language plpgsql as $$
begin
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
  values('25100000-0000-4000-8000-000000000001','25b00000-0000-4000-8000-000000000009','25b00000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-00000000000a','25000000-0000-4000-8000-000000000001','25200000-0000-4000-8000-000000000001');
  insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
  values('25100000-0000-4000-8000-000000000001','25c00000-0000-4000-8000-000000000009','25b00000-0000-4000-8000-000000000009','25b00000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000005','each',1,true,'approve',1,'count_confirmed');
  perform set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-00000000000a',true);
  perform set_config('avyl.operation_execute','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-00000000000a',true);
  perform set_config('avyl.inventory_write','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-00000000000a',true);
  insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
    reconciliation_line_id,operation_id,shop_session_id,actor_user_id)
  values('25100000-0000-4000-8000-000000000001','25500000-0000-4000-8000-000000000005','physical','each',1,'count_adjustment',
    '25c00000-0000-4000-8000-000000000009','25a00000-0000-4000-8000-00000000000a',
    '25400000-0000-4000-8000-000000000002','25000000-0000-4000-8000-000000000001');
  set constraints stock_decision_adjustment_commit_check immediate;
end
$$;
select throws_ok('select pg_temp.mismatched_adjustment_session_source()','23514','count_adjustment_source_mismatch','deferred integrity rejects a movement session that differs from its count source');
select is((select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and reconciliation_line_id='25c00000-0000-4000-8000-000000000009'),0,'mismatched count-session adjustment is not persisted');
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
create temporary table unresolved_out(result jsonb);
insert into unresolved_out select public.stock_reconciliation_decide(pg_temp.env('25000000-0000-4000-8000-000000000001','25300000-0000-4000-8000-000000000001',4,
 '25a00000-0000-4000-8000-000000000004','stock.reconciliation_decide','25400000-0000-4000-8000-000000000001',
 jsonb_build_object('decisionId','25b00000-0000-4000-8000-000000000004','countId','25b00000-0000-4000-8000-000000000001','lines',jsonb_build_array(
  jsonb_build_object('decisionLineId','25c00000-0000-4000-8000-000000000003','countLineProductId','25500000-0000-4000-8000-000000000005','decision','approve','seenDifferenceThousandths','1000','reasonCode','count_confirmed')))));
select is((select result->>'state' from unresolved_out),'needs_attention','Owner cannot approve a discrepancy associated with an unresolved physical operation');
select is((select result->>'code' from unresolved_out),'line_needs_attention','unresolved physical operation has the canonical attention result');
reset role;
select is((select count(*)::integer from public.inventory_movements where shop_id='25100000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000005'),1,'unresolved physical operation blocks adjustment with zero inventory effect');

-- Activation stays dormant by default and is available only to the trusted service role.
select is((select count(*)::integer from public.stock_count_regime_activations where shop_id='25100000-0000-4000-8000-000000000001'),0,'count regime is dormant until explicit trusted activation');
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
select throws_ok($$select public.activate_stock_count_regime('25100000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000001')$$,'42501','permission denied for function activate_stock_count_regime','authenticated Owner cannot execute activation');
reset role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select throws_ok($$select public.activate_stock_count_regime('25100000-0000-4000-8000-000000000001','25000000-0000-4000-8000-000000000001')$$,'P0001','closing_regime_activation_not_enabled','old activation endpoint is neutralized before the new deployment gate');
reset role;

-- Simulate a pre-M-A 11.4b activation row for legacy behavior coverage. The
-- production endpoint is intentionally stopped above; this fixture preserves
-- the historical stock-regime truth that already existed before M-A.
select set_config('avyl.stock_count_write','trusted',true);
alter table public.stock_count_regime_activations disable trigger stock_activation_choke;
insert into public.stock_count_regime_activations(shop_id,boundary_session_id,boundary_history_seq,activated_by)
select '25100000-0000-4000-8000-000000000001',s.id,h.seq,'25000000-0000-4000-8000-000000000001'
from public.shop_sessions s join lateral (select seq from public.shop_session_state_history where shop_id=s.shop_id and session_id=s.id order by seq desc limit 1) h on true
where s.shop_id='25100000-0000-4000-8000-000000000001' and s.state<>'closed';
alter table public.stock_count_regime_activations enable trigger stock_activation_choke;

-- The activation boundary grandfathers the already-running count attempt. The next attempt requires its own count.
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000002');
select throws_ok($$select public.resume_shop_trading('25400000-0000-4000-8000-000000000001',(select max(seq) from public.shop_session_state_history where session_id='25400000-0000-4000-8000-000000000001' and to_state='closing'))$$,'42501','not_authorized','Worker cannot resume an activated closing attempt');
reset role;
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
select lives_ok($$select public.resume_shop_trading('25400000-0000-4000-8000-000000000001',(select max(seq) from public.shop_session_state_history where session_id='25400000-0000-4000-8000-000000000001' and to_state='closing'))$$,'Owner can resume and invalidate the current attempt');
select lives_ok($$select public.begin_shop_closing_v2('25400000-0000-4000-8000-000000000001',3)$$,'Owner can create the next count attempt with the blind contract');
reset role;

select is((select count(*)::integer from private.shop_session_close_blockers('25400000-0000-4000-8000-000000000001') where blocker_code='stock_count_required'),1,'latest activated closing attempt requires its own primary count');
select throws_ok($$select public.close_shop_session('25400000-0000-4000-8000-000000000001')$$,'P0001','close_blocked','stock count blocker prevents close without a valid latest count');

-- A fabricated later header with no line or exclusion cannot become valid
-- evidence. This is the database counterpart to the arbitrary-absence rule:
-- only a persisted newer line or inactive_zero_expected evaluation supersedes.
create function pg_temp.insert_incomplete_scope_header() returns void language plpgsql as $$
declare op uuid:='25a00000-0000-4000-8000-000000000020'; cid uuid:='25b00000-0000-4000-8000-000000000020';
  history_id uuid; attempt integer; context_id uuid; generation bigint; ordinal bigint;
begin
  select h.id,h.seq into history_id,attempt from public.shop_session_state_history h
    where h.shop_id='25100000-0000-4000-8000-000000000001' and h.session_id='25400000-0000-4000-8000-000000000001' and h.to_state='closing' order by h.seq desc limit 1;
  select c.context_id,c.visibility_generation into context_id,generation from public.closing_attempt_contexts c
    where c.shop_id='25100000-0000-4000-8000-000000000001' and c.session_id='25400000-0000-4000-8000-000000000001' and c.closing_attempt_seq=attempt;
  update public.shop_session_counters set last_count_ordinal=last_count_ordinal+1
    where shop_id='25100000-0000-4000-8000-000000000001' returning last_count_ordinal into ordinal;
  perform set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:'||op,true);
  insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
  values('25100000-0000-4000-8000-000000000001',op,'stock.count_submit',1,1,sha256(convert_to('incomplete-totality','UTF8')),1,'25000000-0000-4000-8000-000000000002','worker','25300000-0000-4000-8000-000000000002',999999991,'25400000-0000-4000-8000-000000000001','2026-10-13T10:00:00+02:00','Africa/Johannesburg','claimed');
  insert into public.operation_payloads(shop_id,operation_id,payload) values('25100000-0000-4000-8000-000000000001',op,'{}');
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_counts(id,shop_id,shop_session_id,closing_attempt_seq,closing_history_id,operation_id,shop_count_ordinal,visibility_generation,blind_context_id,actor_user_id,actor_membership_id,device_id)
  values(cid,'25100000-0000-4000-8000-000000000001','25400000-0000-4000-8000-000000000001',attempt,history_id,op,ordinal,generation,context_id,'25000000-0000-4000-8000-000000000002','25200000-0000-4000-8000-000000000002','25300000-0000-4000-8000-000000000002');
  set constraints stock_count_scope_total_header_check immediate;
end
$$;
select throws_ok('select pg_temp.insert_incomplete_scope_header()','23514','stock_count_scope_not_total','deferred totality assertion rejects a later count with arbitrary absence');
select is((select count(*)::integer from public.stock_counts where shop_id='25100000-0000-4000-8000-000000000001' and id='25b00000-0000-4000-8000-000000000020'),0,'failed scope evaluation leaves no newer count capable of superseding an older line');
select is((select count(*)::integer from public.stock_reconciliation_decision_lines where shop_id='25100000-0000-4000-8000-000000000001' and count_id='25b00000-0000-4000-8000-000000000001' and product_id='25500000-0000-4000-8000-000000000005'),0,'the older unresolved-operation line remains undecided when no qualifying newer evaluation exists');
select is((select c.last_count_ordinal from public.shop_session_counters c where c.shop_id='25100000-0000-4000-8000-000000000001'),(select max(sc.shop_count_ordinal) from public.stock_counts sc where sc.shop_id='25100000-0000-4000-8000-000000000001'),'rolled-back incomplete count leaves no committed ordinal gap or phantom');

-- A fresh canonical count provides Count B. The test then proves the valid
-- same-count Owner path still works and that a trusted writer cannot attach a
-- Count B line to a decision header for Count A.
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000002');
create temporary table cross_count_scope(result jsonb);
insert into cross_count_scope
  select public.list_count_scope('25100000-0000-4000-8000-000000000001','25400000-0000-4000-8000-000000000001');
create temporary table count_b_result(result jsonb);
insert into count_b_result
  select public.stock_count_submit(pg_temp.env(
    '25000000-0000-4000-8000-000000000002',
    '25300000-0000-4000-8000-000000000002',100,
    '25a00000-0000-4000-8000-000000000021','stock.count_submit',
    '25400000-0000-4000-8000-000000000001',
    jsonb_build_object(
      'countId','25b00000-0000-4000-8000-000000000021',
      'closingAttemptSeq',((select result->'blindContext' from cross_count_scope)->>'closingAttemptSeq')::integer,
      'blindContext',(select result->'blindContext' from cross_count_scope),
      'localUnsyncedPhysicalCount',0,
      'lines',jsonb_build_array(
        jsonb_build_object('productId','25500000-0000-4000-8000-000000000001','unitCode','each','entryMarker','entered','countedQuantityThousandths','6000'),
        jsonb_build_object('productId','25500000-0000-4000-8000-000000000002','unitCode','each','entryMarker','zero_confirmed','countedQuantityThousandths','0'),
        jsonb_build_object('productId','25500000-0000-4000-8000-000000000004','unitCode','each','entryMarker','zero_confirmed','countedQuantityThousandths','0'),
        jsonb_build_object('productId','25500000-0000-4000-8000-000000000005','unitCode','each','entryMarker','entered','countedQuantityThousandths','2000'))
    )
  ));
reset role;
select is((select result->>'code' from count_b_result),'stock_count_recorded','Count B is a valid canonical count for the new closing attempt');
select is((select difference from public.stock_count_lines where shop_id='25100000-0000-4000-8000-000000000001' and count_id='25b00000-0000-4000-8000-000000000021' and product_id='25500000-0000-4000-8000-000000000001'),1.000::numeric,'Count B contains a canonical nonzero line for the mismatch proof');

set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000001');
create temporary table count_b_decision(result jsonb);
insert into count_b_decision
  select public.stock_reconciliation_decide(pg_temp.env(
    '25000000-0000-4000-8000-000000000001',
    '25300000-0000-4000-8000-000000000001',101,
    '25a00000-0000-4000-8000-000000000022','stock.reconciliation_decide',
    '25400000-0000-4000-8000-000000000001',
    jsonb_build_object('decisionId','25b00000-0000-4000-8000-000000000022','countId','25b00000-0000-4000-8000-000000000021','lines',jsonb_build_array(
      jsonb_build_object('decisionLineId','25c00000-0000-4000-8000-000000000022','countLineProductId','25500000-0000-4000-8000-000000000004','decision','approve','seenDifferenceThousandths','-1000','reasonCode','count_confirmed')))
  ));
reset role;
select is((select result->>'code' from count_b_decision),'reconciliation_decided','valid same-count reconciliation remains accepted after the new constraint');
select is((select m.quantity_delta from public.inventory_movements m where m.shop_id='25100000-0000-4000-8000-000000000001' and m.reconciliation_line_id='25c00000-0000-4000-8000-000000000022'),-1.000::numeric,'valid Count B decision still creates its exact count adjustment');

select set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000001:25a00000-0000-4000-8000-000000000023',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('25100000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000023','stock.reconciliation_decide',1,1,sha256(convert_to('cross-count-decision-identity','UTF8')),1,'25000000-0000-4000-8000-000000000001','owner','25300000-0000-4000-8000-000000000001',102,'25400000-0000-4000-8000-000000000001','2026-10-13T10:00:00+02:00','Africa/Johannesburg','claimed');
select set_config('avyl.operation_claim','',true);
create function pg_temp.cross_count_decision_line() returns void language plpgsql as $$
begin
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
  values('25100000-0000-4000-8000-000000000001','25b00000-0000-4000-8000-000000000023','25b00000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000023','25000000-0000-4000-8000-000000000001','25200000-0000-4000-8000-000000000001');
  insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
  select l.shop_id,'25c00000-0000-4000-8000-000000000023','25b00000-0000-4000-8000-000000000023',l.count_id,l.product_id,l.unit_code,l.difference,l.is_decidable,'approve',l.difference,'count_confirmed'
    from public.stock_count_lines l
   where l.shop_id='25100000-0000-4000-8000-000000000001'
     and l.count_id='25b00000-0000-4000-8000-000000000021'
     and l.product_id='25500000-0000-4000-8000-000000000005';
end
$$;
select throws_ok('select pg_temp.cross_count_decision_line()','23503',null,'database FK rejects a trusted decision line whose count differs from its parent header');
select is((select count(*)::integer from public.stock_reconciliation_decisions where shop_id='25100000-0000-4000-8000-000000000001' and id='25b00000-0000-4000-8000-000000000023'),0,'cross-count rejection rolls back the malformed decision header');
select is((select count(*)::integer from public.stock_reconciliation_decision_lines where shop_id='25100000-0000-4000-8000-000000000001' and id='25c00000-0000-4000-8000-000000000023'),0,'cross-count rejection leaves no malformed decision line');

-- Activation is a monotonic boundary: a CLOSING attempt already in flight is
-- grandfathered, while the first later CLOSING attempt requires its own count.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('25000000-0000-4000-8000-000000000003','authenticated','authenticated','grandfather-owner@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('25100000-0000-4000-8000-000000000002','Activation boundary fixture');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('25200000-0000-4000-8000-000000000003','25100000-0000-4000-8000-000000000002','25000000-0000-4000-8000-000000000003','owner');
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('25400000-0000-4000-8000-000000000003','25100000-0000-4000-8000-000000000002')$$,'Owner opens the activation-boundary fixture session');
select lives_ok($$select public.activate_shop_session('25400000-0000-4000-8000-000000000003')$$,'Owner activates the activation-boundary fixture session');
select lives_ok($$select public.begin_shop_closing_v2('25400000-0000-4000-8000-000000000003',3)$$,'fixture enters CLOSING before regime activation');
reset role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select throws_ok($$select public.activate_stock_count_regime('25100000-0000-4000-8000-000000000002','25000000-0000-4000-8000-000000000003')$$,'P0001','closing_regime_activation_not_enabled','old activation endpoint stays stopped for an in-progress shop');
reset role;
select set_config('avyl.stock_count_write','trusted',true);
alter table public.stock_count_regime_activations disable trigger stock_activation_choke;
insert into public.stock_count_regime_activations(shop_id,boundary_session_id,boundary_history_seq,activated_by)
select '25100000-0000-4000-8000-000000000002',s.id,h.seq,'25000000-0000-4000-8000-000000000003'
from public.shop_sessions s join lateral (select seq from public.shop_session_state_history where shop_id=s.shop_id and session_id=s.id order by seq desc limit 1) h on true
where s.shop_id='25100000-0000-4000-8000-000000000002' and s.state<>'closed';
alter table public.stock_count_regime_activations enable trigger stock_activation_choke;
select is((select count(*)::integer from private.shop_session_close_blockers('25400000-0000-4000-8000-000000000003') where blocker_code='stock_count_required'),0,'activation does not retroactively block an already-running closing attempt');
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000003');
select lives_ok($$select public.resume_shop_trading('25400000-0000-4000-8000-000000000003',(select max(seq) from public.shop_session_state_history where session_id='25400000-0000-4000-8000-000000000003' and to_state='closing'))$$,'Owner resumes the grandfathered fixture attempt');
select lives_ok($$select public.begin_shop_closing_v2('25400000-0000-4000-8000-000000000003',3)$$,'Owner starts a new activated closing attempt');
reset role;
select is((select count(*)::integer from private.shop_session_close_blockers('25400000-0000-4000-8000-000000000003') where blocker_code='stock_count_required'),1,'new post-activation closing attempt requires a count');
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000003');
select lives_ok($$select public.resume_shop_trading('25400000-0000-4000-8000-000000000003',(select max(seq) from public.shop_session_state_history where session_id='25400000-0000-4000-8000-000000000003' and to_state='closing'))$$,'Owner resumes to prepare a second-shop adjustment source probe');
select lives_ok($$select public.create_product('25500000-0000-4000-8000-000000000099','25100000-0000-4000-8000-000000000002','Foreign source probe','physical','each','fixed','25600000-0000-4000-8000-000000000099',1000)$$,'second shop has its own product for the malformed source attempt');
reset role;
insert into public.devices(shop_id,id,first_seen_by)
values('25100000-0000-4000-8000-000000000002','25300000-0000-4000-8000-000000000099','25000000-0000-4000-8000-000000000003');
set local role authenticated;
select pg_temp.act('25000000-0000-4000-8000-000000000003');
create temporary table foreign_source_operation(result jsonb);
insert into foreign_source_operation select public.stock_reconciliation_decide(jsonb_build_object(
  'envelopeVersion',1,'operationId','25a00000-0000-4000-8000-000000000099','operationType','stock.reconciliation_decide','payloadVersion',1,
  'shopId','25100000-0000-4000-8000-000000000002','actorId','25000000-0000-4000-8000-000000000003',
  'actorMembershipId','25200000-0000-4000-8000-000000000003','deviceId','25300000-0000-4000-8000-000000000099','localSequence',1,
  'shopSessionId','25400000-0000-4000-8000-000000000003','clientCreatedAt','2026-10-13T10:00:00+02:00','timezone','Africa/Johannesburg',
  'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('decisionId','25b00000-0000-4000-8000-000000000099',
    'countId','25b00000-0000-4000-8000-000000000001','lines',jsonb_build_array(
      jsonb_build_object('decisionLineId','25c00000-0000-4000-8000-000000000099','countLineProductId','25500000-0000-4000-8000-000000000001',
        'decision','approve','seenDifferenceThousandths','2000','reasonCode','count_confirmed')))));
select is((select result->>'code' from foreign_source_operation),'count_invalidated','foreign-shop operation fixture is terminal before malformed movement insertion');
select lives_ok($$select public.begin_shop_closing_v2('25400000-0000-4000-8000-000000000003',3)$$,'second shop enters CLOSING after recording the malformed source operation');
reset role;
create function pg_temp.cross_shop_adjustment_source() returns void language plpgsql as $$
begin
  perform set_config('avyl.operation_claim','25100000-0000-4000-8000-000000000002:25a00000-0000-4000-8000-000000000099',true);
  perform set_config('avyl.operation_execute','25100000-0000-4000-8000-000000000002:25a00000-0000-4000-8000-000000000099',true);
  perform set_config('avyl.inventory_write','25100000-0000-4000-8000-000000000002:25a00000-0000-4000-8000-000000000099',true);
  insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
    reconciliation_line_id,operation_id,shop_session_id,actor_user_id)
  values('25d00000-0000-4000-8000-000000000099','25100000-0000-4000-8000-000000000002','25500000-0000-4000-8000-000000000099',
    'physical','each',2,'count_adjustment','25c00000-0000-4000-8000-000000000001','25a00000-0000-4000-8000-000000000099',
    '25400000-0000-4000-8000-000000000003','25000000-0000-4000-8000-000000000003');
end
$$;
select throws_ok('select pg_temp.cross_shop_adjustment_source()','23503',null,'database rejects a Shop B adjustment movement linked to the Shop A approved decision line');
select ok(exists(select 1 from pg_constraint c where c.conrelid='public.inventory_movements'::regclass
  and c.conname='inventory_movements_adjustment_source_fkey'
  and pg_get_constraintdef(c.oid) like 'FOREIGN KEY (shop_id, reconciliation_line_id, product_id, unit_code, quantity_delta)%'),
  'adjustment source FK structurally includes shop identity');
select is((select count(*)::integer from public.inventory_movements where id='25d00000-0000-4000-8000-000000000099'),0,'cross-shop malformed adjustment leaves no movement');

reset role;
select * from finish();
rollback;
