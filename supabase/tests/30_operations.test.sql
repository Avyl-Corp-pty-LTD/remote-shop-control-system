begin;
select no_plan();

create function pg_temp.test_semantic_hash(
  target_sequence bigint,
  target_dependencies jsonb,
  target_payload jsonb,
  target_actor uuid,
  target_client_time text,
  target_operation uuid,
  target_timezone text default 'Africa/Johannesburg',
  target_app_version text default 'test-app'
)
returns bytea language sql immutable set search_path = ''
as $function$
  select private.operation_semantic_hash(jsonb_set(private.parse_operation_envelope(jsonb_build_object(
    'envelopeVersion',1,'operationId',target_operation,'operationType','system.probe','payloadVersion',1,
    'shopId','00000000-0000-4000-8000-000000000001','actorId',target_actor,
    'deviceId','54000000-0000-4000-8000-000000000009','localSequence',target_sequence,
    'shopSessionId','52000000-0000-4000-8000-000000000009','clientCreatedAt',target_client_time,
    'timezone','Africa/Johannesburg','clientAppVersion',target_app_version,
    'dependencyIds',target_dependencies,'payload',target_payload
  )), '{timezone}', to_jsonb(target_timezone), true))
$function$;

create function pg_temp.golden_semantic_canonical(changed boolean default false)
returns text language sql immutable set search_path = ''
as $function$
  with parsed as (
    select private.parse_operation_envelope(jsonb_build_object(
      'envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000070','operationType','system.probe','payloadVersion',1,
      'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001',
      'deviceId','54000000-0000-4000-8000-000000000001','localSequence',7,
      'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00',
      'timezone','Africa/Johannesburg',
      'dependencyIds',jsonb_build_array('56000000-0000-4000-8000-00000000000B','56000000-0000-4000-8000-00000000000a'),
      'payload',jsonb_build_object('z','quote" slash'||chr(92)||' newline'||chr(10)||' control'||chr(1)||' DEL'||chr(127)||' separator'||chr(8232)||' astral 😀 Café',
        'A',null,'numbers',jsonb_build_array(0,-17,jsonb_build_array(jsonb_build_object('b',true,'a',case when changed then 'changed' else 'nested' end))))
    )) as p
  )
  select private.canonical_json_text(jsonb_build_object(
    'hashVersion',1,'operationType',p->>'operation_type','payloadVersion',(p->>'payload_version')::integer,
    'shopId',p->>'shop_id','sessionId',p->>'session_id','deviceId',p->>'device_id',
    'localSequence',(p->>'local_sequence')::bigint,'dependencyIds',p->'dependencies','payload',p->'payload'
  )) from parsed
$function$;

create function pg_temp.test_hash_golden_payload(changed boolean default false)
returns bytea language sql immutable set search_path = ''
as $function$
  select private.operation_semantic_hash(private.parse_operation_envelope(jsonb_build_object(
    'envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000070','operationType','system.probe','payloadVersion',1,
    'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001',
    'deviceId','54000000-0000-4000-8000-000000000001','localSequence',7,
    'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00',
    'timezone','Africa/Johannesburg',
    'dependencyIds',jsonb_build_array('56000000-0000-4000-8000-00000000000B','56000000-0000-4000-8000-00000000000a'),
    'payload',jsonb_build_object('z','quote" slash'||chr(92)||' newline'||chr(10)||' control'||chr(1)||' DEL'||chr(127)||' separator'||chr(8232)||' astral 😀 Café',
      'A',null,'numbers',jsonb_build_array(0,-17,jsonb_build_array(jsonb_build_object('b',true,'a',case when changed then 'changed' else 'nested' end))))
  )))
$function$;

select has_table('public','operation_types','operation registry exists');
select has_table('public','devices','devices table exists');
select has_table('public','operations','operations table exists');
select has_table('public','operation_payloads','restricted payload table exists');
select has_table('public','operation_dependencies','dependency relation exists');
select has_table('public','operation_conflicts','bounded conflict table exists');
select ok((select relrowsecurity from pg_class where oid='public.operations'::regclass),'operations RLS is enabled');
select ok((select relrowsecurity from pg_class where oid='public.operation_payloads'::regclass),'payload RLS is enabled');
select ok(not has_table_privilege('authenticated','public.operations','insert'),'authenticated cannot write operations directly');
select ok(not has_table_privilege('authenticated','public.operation_payloads','select'),'authenticated cannot read payloads');
select ok(not has_table_privilege('authenticated','public.operation_conflicts','select'),'authenticated cannot read conflict internals');
select ok(not has_table_privilege('authenticated','public.devices','select'),'authenticated cannot read device registry');
select ok(has_table_privilege('service_role','public.operations','select'),'service role has read-only operation access');
select ok(not has_table_privilege('service_role','public.operations','insert'),'service role cannot directly insert operations');
select ok(not has_function_privilege('authenticated','private.begin_operation(jsonb,text)','execute'),'authenticated cannot execute the private kernel');
select ok(not has_function_privilege('anon','private.finish_operation(uuid,uuid,text,text,jsonb)','execute'),'anonymous cannot finish operations');
select ok((select prosecdef from pg_proc where oid='private.begin_operation(jsonb,text)'::regprocedure),'claim helper is SECURITY DEFINER');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='private.finish_operation(uuid,uuid,text,text,jsonb)'::regprocedure),'finish helper pins empty search path');
select ok(exists(select 1 from pg_trigger where tgname='operations_commit_guard' and tgdeferrable and tginitdeferred),'operation terminal guard is initially deferred');
select ok((select prosrc like '%from public.operations o where o.shop_id=target_shop_id%' from pg_proc where oid='private.assert_operation_commit(uuid,uuid)'::regprocedure),'deferred guard re-queries the authoritative operation row');
select is((select count(*)::integer from public.operation_types where code='system.probe'),1,'local seed installs test-only operation type');
select ok((select prosecdef and prosrc like '%private.begin_operation%' and prosrc like '%private.finish_operation%' from pg_proc where oid='public.submit_system_probe(jsonb)'::regprocedure),'local public probe is typed and calls the real private kernel');
select is(private.canonical_json_text($${"z":"a\n\"","A":null,"n":10,"a":[true,"x"]}$$::jsonb), $${"A":null,"a":[true,"x"],"n":10,"z":"a\n\""}$$, 'SQL canonical JSON golden vector matches TypeScript contract vector');
select is(pg_temp.golden_semantic_canonical(), $${"dependencyIds":["56000000-0000-4000-8000-00000000000a","56000000-0000-4000-8000-00000000000b"],"deviceId":"54000000-0000-4000-8000-000000000001","hashVersion":1,"localSequence":7,"operationType":"system.probe","payload":{"A":null,"numbers":[0,-17,[{"a":"nested","b":true}]],"z":"quote\" slash\\ newline\n control\u0001 DEL separator  astral 😀 Café"},"payloadVersion":1,"sessionId":"52000000-0000-4000-8000-000000000001","shopId":"00000000-0000-4000-8000-000000000001"}$$,'SQL canonical semantic representation matches the TypeScript golden vector');
select is(encode(pg_temp.test_hash_golden_payload(),'hex'),'b128d40b3aee6dd70e56f75ff7adb815bb264c595b096e12283b18d983fa6b48','SQL semantic SHA-256 matches the shared TypeScript golden vector');
select is(encode(pg_temp.test_hash_golden_payload(true),'hex'),'e35cd43a8abc4b6f3696290a30637a4a18e0bc4543a50e93bf4ef60e3b983013','SQL semantic payload difference matches the second pinned golden vector');
select is(pg_temp.test_semantic_hash(7,'["56000000-0000-4000-8000-00000000000a","56000000-0000-4000-8000-00000000000b"]'::jsonb,'{"a":1,"b":{"x":true,"y":null}}'::jsonb,'51000000-0000-4000-8000-000000000001','2026-10-06T12:00:00+02:00','53000000-0000-4000-8000-000000000071'),pg_temp.test_semantic_hash(7,'["56000000-0000-4000-8000-00000000000a","56000000-0000-4000-8000-00000000000b"]'::jsonb,'{"b":{"y":null,"x":true},"a":1}'::jsonb,'51000000-0000-4000-8000-000000000001','2026-10-06T12:00:00+02:00','53000000-0000-4000-8000-000000000071'),'SQL semantic hash ignores payload object key order');
select is(encode(sha256(convert_to('abc','UTF8')),'hex'),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad','core PostgreSQL SHA-256 is deterministic');
select throws_ok($$select private.canonical_json_text('{"x":1.5}'::jsonb)$$,'22023',null,'canonical JSON rejects floats');
select throws_ok($$select private.validate_canonical_keys('{"bad key":1}'::jsonb)$$,'22023',null,'canonical JSON rejects invalid keys');
select throws_ok($$select private.parse_operation_envelope('{"envelopeVersion":"1"}'::jsonb)$$,'22023',null,'envelope version must be a JSON number and required fields are strict');
select is(private.canonical_json_text('1.0'::jsonb),'1','integer-valued JSON numerics normalize without floating point');
select ok(private.validate_operation_result_metadata('{}'::jsonb),'empty result metadata is valid');
select ok(private.validate_operation_result_metadata('{"entity_refs":[{"type":"sale","id":"55000000-0000-4000-8000-000000000001"}]}'::jsonb),'small entity references are valid result metadata');
select ok(not private.validate_operation_result_metadata('{"private_note":"sensitive"}'::jsonb),'arbitrary result metadata keys are rejected');
select ok((select count(*)=1 from pg_index where indrelid='public.operations'::regclass and indisprimary and pg_get_indexdef(indexrelid) like '%shop_id, operation_id%'),'operation primary key is shop scoped');
select ok(exists(select 1 from pg_constraint where conrelid='public.devices'::regclass and contype='p' and pg_get_constraintdef(oid) like '%shop_id, id%'),'device primary key is shop scoped');
select ok(exists(select 1 from pg_constraint where conrelid='public.operation_dependencies'::regclass and contype='f' and confrelid='public.operations'::regclass),'dependent operation references its operation row');
select ok(not exists(select 1 from pg_constraint where conrelid='public.operation_dependencies'::regclass and pg_get_constraintdef(oid) like '%depends_on_operation_id%REFERENCES%'),'prerequisite may be absent');
select is(current_setting('transaction_isolation'),'read committed','local PostgreSQL default isolation matches the concurrency assumption');
select ok(
  pg_temp.test_semantic_hash(9,'["56000000-0000-4000-8000-000000000002","56000000-0000-4000-8000-000000000001"]'::jsonb,'{"value":7}'::jsonb,'51000000-0000-4000-8000-000000000001','2026-10-06T12:00:00+02:00','53000000-0000-4000-8000-000000000009')
  = pg_temp.test_semantic_hash(9,'["56000000-0000-4000-8000-000000000001","56000000-0000-4000-8000-000000000002"]'::jsonb,'{"value":7}'::jsonb,'51000000-0000-4000-8000-000000000002','2026-10-06T10:00:00Z','53000000-0000-4000-8000-000000000010'),
  'dependency order and excluded actor/time/operation ID diagnostics preserve semantic identity'
);
select is(
  pg_temp.test_semantic_hash(9,'[]'::jsonb,'{"value":7}'::jsonb,'51000000-0000-4000-8000-000000000001','2026-10-06T12:00:00+02:00','53000000-0000-4000-8000-000000000009','Africa/Johannesburg','client-a'),
  pg_temp.test_semantic_hash(9,'[]'::jsonb,'{"value":7}'::jsonb,'51000000-0000-4000-8000-000000000002','2026-10-06T10:00:00Z','53000000-0000-4000-8000-000000000010','UTC','client-b'),
  'client time, timezone and app version are excluded from semantic identity'
);
select ok(
  pg_temp.test_semantic_hash(9,'[]'::jsonb,'{"value":7}'::jsonb,'51000000-0000-4000-8000-000000000001','2026-10-06T12:00:00+02:00','53000000-0000-4000-8000-000000000009')
  <> pg_temp.test_semantic_hash(10,'[]'::jsonb,'{"value":7}'::jsonb,'51000000-0000-4000-8000-000000000001','2026-10-06T12:00:00+02:00','53000000-0000-4000-8000-000000000009'),
  'a semantic sequence difference changes the hash'
);
select ok(
  pg_temp.test_semantic_hash(9,'[]'::jsonb,'{"value":7}'::jsonb,'51000000-0000-4000-8000-000000000001','2026-10-06T12:00:00+02:00','53000000-0000-4000-8000-000000000009')
  <> pg_temp.test_semantic_hash(9,'[]'::jsonb,'{"value":8}'::jsonb,'51000000-0000-4000-8000-000000000001','2026-10-06T12:00:00+02:00','53000000-0000-4000-8000-000000000009'),
  'a payload difference changes the hash'
);

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('51000000-0000-4000-8000-000000000001','authenticated','authenticated','operation-owner@example.test','',now(),'{"provider":"email","providers":["email"]}','{}'),
('51000000-0000-4000-8000-000000000002','authenticated','authenticated','operation-worker@example.test','',now(),'{"provider":"email","providers":["email"]}','{}');
insert into public.shop_memberships(shop_id,user_id,role) values
('00000000-0000-4000-8000-000000000001','51000000-0000-4000-8000-000000000001','owner'),
('00000000-0000-4000-8000-000000000001','51000000-0000-4000-8000-000000000002','worker');
insert into public.shops(id,name) values ('00000000-0000-4000-8000-000000000002','Operation Device Scope Shop');
insert into public.devices(shop_id,id,first_seen_by) values
('00000000-0000-4000-8000-000000000001','54000000-0000-4000-8000-000000000005','51000000-0000-4000-8000-000000000001'),
('00000000-0000-4000-8000-000000000002','54000000-0000-4000-8000-000000000005','51000000-0000-4000-8000-000000000002');
select is((select count(*)::integer from public.devices where id='54000000-0000-4000-8000-000000000005'),2,'same raw device UUID can exist in separate shops');
select throws_ok($$update public.devices set first_seen_at=first_seen_at+interval '1 second' where shop_id='00000000-0000-4000-8000-000000000001' and id='54000000-0000-4000-8000-000000000005'$$,'23514',null,'device attribution rows are immutable');
set local role authenticated;
select set_config('request.jwt.claim.sub','51000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"51000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('52000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001')$$,'test owner opens same-shop session');
select lives_ok($$select public.activate_shop_session('52000000-0000-4000-8000-000000000001')$$,'test session is active');
select is(public.submit_system_probe(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000001','operationType','system.probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{"marker":"fixture"}'::jsonb))->>'state','accepted','typed probe accepts through private kernel');
select is(public.submit_system_probe(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000001','operationType','system.probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T10:00:00Z','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{"marker":"fixture"}'::jsonb))->>'replayed','true','same semantic request replays despite excluded diagnostic timestamp');
select is(public.submit_system_probe(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000001','operationType','system.probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{"marker":"changed"}'::jsonb))->>'code','operation_id_conflict','changed semantic payload conflicts generically');
select is((select count(*)::integer from public.operations where operation_id='53000000-0000-4000-8000-000000000001'),1,'same operation ID creates one shop operation row');
select throws_ok($$update public.operations set state='rejected',result_code='changed' where operation_id='53000000-0000-4000-8000-000000000001'$$,'42501',null,'authenticated cannot directly mutate a terminal operation');
select set_config('avyl.operation_claim','00000000-0000-4000-8000-000000000001:53000000-0000-4000-8000-000000000001',true);
select set_config('avyl.operation_execute','00000000-0000-4000-8000-000000000001:53000000-0000-4000-8000-000000000001',true);
select throws_ok($$select private.finish_operation('00000000-0000-4000-8000-000000000001','53000000-0000-4000-8000-000000000001','accepted','accepted','{}'::jsonb)$$,'42501','permission denied for function finish_operation','authenticated cannot forge a finish token into private-function authority');
reset role;
select is((select count(*)::integer from public.operation_conflicts where operation_id='53000000-0000-4000-8000-000000000001'),1,'conflict diagnostics are bounded to one row');
select is((select count(*)::integer from public.operation_payloads where operation_id='53000000-0000-4000-8000-000000000001'),1,'payload is stored once in restricted relation');
select is((select count(*)::integer from public.operations where state='claimed'),0,'no claimed row can commit');
select throws_ok($$select private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000002','operationType','unsupported.future','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000002','localSequence',2,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),'unsupported.future')$$,'22023','unsupported_operation_type','unknown operation types are rejected without recording');
insert into public.operation_types(code,min_payload_version,max_payload_version) values ('test.versioned_probe',2,2);
select throws_ok($$select private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000004','operationType','test.versioned_probe','payloadVersion',2,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000004','localSequence',4,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),'system.probe')$$,'22023','operation_type_mismatch','registered wrong type is rejected by expected-type binding');
select is((select count(*)::integer from public.operations where operation_id='53000000-0000-4000-8000-000000000004'),0,'registered type mismatch creates no operation row');
select is((select count(*)::integer from public.devices where id='54000000-0000-4000-8000-000000000004'),0,'registered type mismatch creates no device row');
select is(private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000003','operationType','test.versioned_probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000003','localSequence',1,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),'test.versioned_probe')->>'state','needs_attention','below-minimum payload version is durably retained');
select is((select result_code from public.operations where operation_id='53000000-0000-4000-8000-000000000003'),'unsupported_payload_version','old payload receives stable needs-attention code');
select throws_ok($$select private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000001','operationType','unsupported.future','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{"changed":true}'::jsonb),'system.probe')$$,'22023','operation_type_mismatch','expected type is checked at the kernel boundary before operation lookup');
select set_config('avyl.operation_claim','00000000-0000-4000-8000-000000000001:53000000-0000-4000-8000-000000000001',true);
select set_config('avyl.operation_execute','00000000-0000-4000-8000-000000000001:53000000-0000-4000-8000-000000000001',true);
select throws_ok($$select private.finish_operation('00000000-0000-4000-8000-000000000001','53000000-0000-4000-8000-000000000001','rejected','Bad Code','{}'::jsonb)$$,'22023','invalid_result','result codes use stable machine-readable tokens');

-- Exercise write guards with the trusted transaction context, bypassing only
-- PostgREST table privileges so these assertions reach the trigger itself.
select set_config('avyl.operation_claim','00000000-0000-4000-8000-000000000001:53000000-0000-4000-8000-000000000001',true);
select set_config('avyl.operation_execute','00000000-0000-4000-8000-000000000001:53000000-0000-4000-8000-000000000001',true);
select throws_ok($$update public.operations set state='rejected' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','accepted to rejected transition is blocked by write guard');
select throws_ok($$update public.operations set state='needs_attention' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','accepted to needs_attention transition is blocked by write guard');
select throws_ok($$update public.operations set state='awaiting_dependencies' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','accepted to awaiting transition is blocked by write guard');
select throws_ok($$update public.operations set state='accepted' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000003'$$,'23514','operation mutation is not an allowed trusted transition','needs_attention to accepted transition is blocked by write guard');
select throws_ok($$update public.operations set result_code='changed' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','terminal result code is immutable');
select throws_ok($$update public.operations set result_metadata='{"changed":true}' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','terminal result metadata is immutable');
select throws_ok($$update public.operations set processed_at=processed_at+interval '1 second' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','terminal processed_at is immutable');
select throws_ok($$update public.operations set actor_role='worker' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','actor role snapshot is immutable');
select throws_ok($$update public.operations set shop_id='00000000-0000-4000-8000-000000000002' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','operation shop identity is immutable');
select throws_ok($$update public.operations set operation_id='53000000-0000-4000-8000-000000000010' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','operation identity is immutable');
select throws_ok($$update public.operations set operation_type='system.other' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','operation type is immutable');
select throws_ok($$update public.operations set payload_version=2 where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','payload version is immutable');
select throws_ok($$update public.operations set envelope_version=2 where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','envelope version is immutable');
select throws_ok($$update public.operations set semantic_hash=decode(repeat('00',32),'hex') where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','semantic hash is immutable');
select throws_ok($$update public.operations set hash_version=2 where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','hash version is immutable');
select throws_ok($$update public.operations set actor_user_id='51000000-0000-4000-8000-000000000002' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','server actor identity is immutable');
select throws_ok($$update public.operations set device_id='54000000-0000-4000-8000-000000000005' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','device identity is immutable');
select throws_ok($$update public.operations set local_sequence=99 where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','local sequence is immutable');
select throws_ok($$update public.operations set shop_session_id='52000000-0000-4000-8000-000000000009' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','session identity is immutable');
select throws_ok($$update public.operations set client_created_at=client_created_at+interval '1 second' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','client timestamp is immutable');
select throws_ok($$update public.operations set timezone='UTC' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','timezone is immutable');
select throws_ok($$update public.operations set client_app_version='changed' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','client app version is immutable');
select throws_ok($$update public.operations set received_at=received_at+interval '1 second' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation mutation is not an allowed trusted transition','server receive time is immutable');
select throws_ok($$delete from public.operations where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'23514','operation history cannot be deleted','DELETE reaches the operation mutation guard');
select throws_ok($$update public.operation_payloads set payload='{"changed":true}' where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000001'$$,'42501','operation payload is immutable and claim controlled','payload update remains blocked under trusted operation identity context');
select private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000001','operationType','system.probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{"marker":"fixture"}'::jsonb),'system.probe');
select throws_ok($$select private.finish_operation('00000000-0000-4000-8000-000000000001','53000000-0000-4000-8000-000000000001','accepted','accepted','{}'::jsonb)$$,'42501','execute_claim_required','replay disposition cannot finish');
select private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000001','operationType','system.probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{"marker":"different"}'::jsonb),'system.probe');
select throws_ok($$select private.finish_operation('00000000-0000-4000-8000-000000000001','53000000-0000-4000-8000-000000000001','accepted','accepted','{}'::jsonb)$$,'42501','execute_claim_required','conflict disposition cannot finish');

-- The deferred invariant must be forced; an open claimed row is not proof.
select throws_ok($q$do $body$ begin
  perform private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000050','operationType','system.probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000050','localSequence',50,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),'system.probe');
  set constraints operations_commit_guard immediate;
end $body$ $q$,'23514','claimed operation cannot commit','forcing the deferred commit guard rejects a surviving claimed row');

-- Turn a real kernel-created unresolved operation into accepted under its claim,
-- then force the deferred same-shop session invariant itself.
select throws_ok($q$do $body$ begin
  perform private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000051','operationType','system.probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000051','localSequence',51,'shopSessionId','52000000-0000-4000-8000-000000000009','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),'system.probe');
  update public.operations set state='accepted',result_code='accepted',processed_at=clock_timestamp() where shop_id='00000000-0000-4000-8000-000000000001' and operation_id='53000000-0000-4000-8000-000000000051';
  set constraints operations_commit_guard immediate;
end $body$ $q$,'23514','accepted operation requires same-shop session','deferred invariant rejects an otherwise valid accepted row with unknown session');
select private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000052','operationType','system.probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000052','localSequence',52,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','["56000000-0000-4000-8000-000000000052"]'::jsonb,'payload','{}'::jsonb),'system.probe');
select throws_ok($$select private.finish_operation('00000000-0000-4000-8000-000000000001','53000000-0000-4000-8000-000000000052','accepted','accepted','{}'::jsonb)$$,'42501','execute_claim_required','awaiting-dependency return disposition cannot finish');

select throws_ok($$select private.finish_operation('00000000-0000-4000-8000-000000000001','53000000-0000-4000-8000-000000000052','accepted','accepted','{}'::jsonb)$$,'42501','execute_claim_required','finish refuses generic awaiting claim context without execute authority');
select private.begin_operation(jsonb_build_object('envelopeVersion',1,'operationId','53000000-0000-4000-8000-000000000053','operationType','system.probe','payloadVersion',1,'shopId','00000000-0000-4000-8000-000000000001','actorId','51000000-0000-4000-8000-000000000001','deviceId','54000000-0000-4000-8000-000000000053','localSequence',53,'shopSessionId','52000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-06T12:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),'system.probe');
select throws_ok($$select private.finish_operation('00000000-0000-4000-8000-000000000001','53000000-0000-4000-8000-000000000054','accepted','accepted','{}'::jsonb)$$,'42501','execute_claim_required','execute token for operation A cannot finish operation B');
select lives_ok($$select private.finish_operation('00000000-0000-4000-8000-000000000001','53000000-0000-4000-8000-000000000053','accepted','accepted','{}'::jsonb)$$,'an execute disposition can finish its exact operation');

select * from finish();
rollback;
