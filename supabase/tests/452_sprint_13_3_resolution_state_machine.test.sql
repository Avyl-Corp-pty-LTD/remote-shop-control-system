begin;
select no_plan();
\ir fixtures/sprint-13-3-conservation-manifest.inc

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('45200000-0000-4000-8000-000000000001','authenticated','authenticated','resolution-owner@example.test','',now(),'{}','{}'),
 ('45200000-0000-4000-8000-000000000002','authenticated','authenticated','resolution-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('45210000-0000-4000-8000-000000000001','13.3 resolution fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('45220000-0000-4000-8000-000000000001','45210000-0000-4000-8000-000000000001','45200000-0000-4000-8000-000000000001','owner'),
 ('45220000-0000-4000-8000-000000000002','45210000-0000-4000-8000-000000000001','45200000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('45210000-0000-4000-8000-000000000001','45230000-0000-4000-8000-000000000001','45200000-0000-4000-8000-000000000001'),
 ('45210000-0000-4000-8000-000000000001','45230000-0000-4000-8000-000000000002','45200000-0000-4000-8000-000000000002');
select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select public.create_product('45240000-0000-4000-8000-000000000001','45210000-0000-4000-8000-000000000001',
  'Resolution physical item','physical','each','fixed','45250000-0000-4000-8000-000000000001',100);
select lives_ok($$select public.open_shop_session('45260000-0000-4000-8000-000000000001','45210000-0000-4000-8000-000000000001')$$,
  'Owner opens session for the resolution fixture');
select throws_ok($$truncate rcss_resolution.local_recovery_claim_payloads$$,
  '23514','resolution_records_are_immutable','append-only recovery payload table rejects TRUNCATE before any deferred row events exist');

create function public.sprint_13_3_test_env(target_op uuid,target_type text,target_seq bigint,target_payload jsonb) returns jsonb language sql as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',target_op,'operationType',target_type,
  'payloadVersion',case when target_type='expense.record' then 2 else 1 end,
  'shopId','45210000-0000-4000-8000-000000000001','actorId','45200000-0000-4000-8000-000000000001',
  'actorMembershipId',(select id from public.shop_memberships where shop_id='45210000-0000-4000-8000-000000000001' and user_id='45200000-0000-4000-8000-000000000001'),
  'deviceId','45230000-0000-4000-8000-000000000001','localSequence',target_seq,
  'shopSessionId','45260000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-21T10:00:00+02:00',
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',target_payload)
$$;
revoke all on function public.sprint_13_3_test_env(uuid,text,bigint,jsonb) from public,anon,authenticated,service_role;

create function pg_temp.submit_and_check_claim_proof(p_claim_envelope jsonb,p_submit_seq bigint,
  p_expected_code text,p_expected_proof uuid) returns boolean language plpgsql as $$
declare submitted jsonb; claim_id uuid; resolved jsonb; observed jsonb;
begin
  submitted:=public.recovery_claim_submit(public.sprint_13_3_test_env(gen_random_uuid(),
    'recovery.claim_submit',p_submit_seq,jsonb_build_object('claimEnvelope',p_claim_envelope,
      'deviceRecoveryCode','TEST-'||lpad(p_submit_seq::text,4,'0'))) ||
      jsonb_build_object('deviceId',p_claim_envelope->>'deviceId'));
  if submitted->>'state'<>'accepted' then perform diag('claim proof submit rejected: '||submitted::text); return false; end if;
  select c.id into claim_id from rcss_resolution.local_recovery_claims c
    where c.shop_id='45210000-0000-4000-8000-000000000001'
      and c.device_id=(p_claim_envelope->>'deviceId')::uuid
      and c.original_operation_id=(p_claim_envelope->>'operationId')::uuid;
  resolved:=public.resolution_verify(public.sprint_13_3_test_env(gen_random_uuid(),
    'resolution.verify',p_submit_seq+100,jsonb_build_object('subjectKind','local_claim',
      'subjectId',claim_id,'expectedResolutionSeq',0,'reasonCode','initial_review')));
  if resolved->>'state'<>'accepted' then perform diag('claim proof resolution rejected: '||resolved::text); return false; end if;
  select jsonb_agg(jsonb_build_object('code',d.code,'proofOperationId',d.proof_operation_id)) into observed
    from rcss_resolution.resolution_records r
    join rcss_resolution.resolution_dispositions d on d.shop_id=r.shop_id and d.record_id=r.id
    where r.shop_id='45210000-0000-4000-8000-000000000001' and r.subject_kind='local_claim'
      and r.subject_id=claim_id and r.seq=1;
  return exists(
    select 1 from rcss_resolution.resolution_records r
    join rcss_resolution.resolution_dispositions d on d.shop_id=r.shop_id and d.record_id=r.id
    where r.shop_id='45210000-0000-4000-8000-000000000001' and r.subject_kind='local_claim'
      and r.subject_id=claim_id and r.seq=1 and d.code=p_expected_code
      and d.proof_operation_id=p_expected_proof);
end $$;
revoke all on function pg_temp.submit_and_check_claim_proof(jsonb,bigint,text,uuid) from public,anon,authenticated,service_role;

create function pg_temp.sprint133_facts_digest() returns text language plpgsql as $$
declare relation record; key record; order_sql text; one_digest text; full_digest text:=''; query text;
begin
  for relation in select n.nspname,c.relname,c.oid from sprint133_fixture_relations f
    join pg_namespace n on n.nspname=f.schema_name join pg_class c on c.relnamespace=n.oid and c.relname=f.name
    where f.class in ('F','C') and c.relkind in ('r','p')
    order by n.nspname collate "C",c.relname collate "C"
  loop
    order_sql:='';
    for key in select a.attname,a.attnotnull,a.attcollation from pg_constraint p
      cross join lateral unnest(p.conkey) with ordinality k(attnum,ord)
      join pg_attribute a on a.attrelid=p.conrelid and a.attnum=k.attnum
      where p.conrelid=relation.oid and p.contype='p' order by k.ord
    loop
      if not key.attnotnull then raise exception 'CM-D1 primary key nullability invalid'; end if;
      order_sql:=order_sql||case when order_sql='' then '' else ',' end||format('t.%I%s',key.attname,
        case when key.attcollation<>0 then ' COLLATE "C"' else '' end);
    end loop;
    if order_sql='' then raise exception 'CM-D1 missing primary key on %.%',relation.nspname,relation.relname; end if;
    query:=format('select count(*)::text||'':''||coalesce(encode(extensions.digest(convert_to(coalesce(string_agg(to_jsonb(t)::text,%L order by %s),%L),''UTF8''),''sha256''),''hex''),%L) from %I.%I t',
      E'\n',order_sql,'','',relation.nspname,relation.relname);
    execute query into one_digest;
    full_digest:=full_digest||relation.nspname||'.'||relation.relname||'='||one_digest||E'\n';
  end loop;
  for relation in select n.nspname,c.relname from sprint133_fixture_sequences f
    join pg_namespace n on n.nspname=f.schema_name join pg_class c on c.relnamespace=n.oid and c.relname=f.name
    where f.class in ('F','C') and c.relkind='S' order by n.nspname collate "C",c.relname collate "C"
  loop
    execute format('select last_value::text||'':''||is_called::text from %I.%I',relation.nspname,relation.relname) into one_digest;
    full_digest:=full_digest||relation.nspname||'.'||relation.relname||'='||one_digest||E'\n';
  end loop;
  return encode(extensions.digest(convert_to(full_digest,'UTF8'),'sha256'),'hex');
end $$;
revoke all on function pg_temp.sprint133_facts_digest() from public,anon,authenticated,service_role;

select is(public.create_sale(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000001','sale.create',1,
  '{"saleId":"45280000-0000-4000-8000-000000000001","lines":[{"lineId":"45290000-0000-4000-8000-000000000001","productId":"45240000-0000-4000-8000-000000000001","pricingMode":"fixed","quantityThousandths":"1000","priceId":"45250000-0000-4000-8000-000000000001","expectedLineTotalCents":"100"}]}'::jsonb))->>'state',
  'needs_attention','inactive-session sale is retained for Owner resolution without creating financial facts');
select lives_ok($$select public.activate_shop_session('45260000-0000-4000-8000-000000000001')$$,'Owner activates the current session before resolving');
select is(public.expense_record(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000020','expense.record',20,
  '{"expenseId":"45280000-0000-4000-8000-000000000020","categoryCode":"supplies","description":"fixture supplies","amountCents":"100","paymentSource":"non_till"}'::jsonb))->>'state',
  'accepted','active-session canonical expense provides a real accepted operation for exact claim reconciliation');
select set_config('test.sprint133_expenses_before',(select count(*)::text from public.expenses where shop_id='45210000-0000-4000-8000-000000000001'),true);
select set_config('test.sprint133_cash_before',(select count(*)::text from public.cash_movements where shop_id='45210000-0000-4000-8000-000000000001'),true);
select set_config('test.sprint133_sales_before',(select count(*)::text from public.sales where shop_id='45210000-0000-4000-8000-000000000001'),true);
select set_config('test.sprint133_movements_before',(select count(*)::text from public.inventory_movements where shop_id='45210000-0000-4000-8000-000000000001'),true);
select set_config('test.sprint133_facts_before',pg_temp.sprint133_facts_digest(),true);
select is(public.resolution_verify(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000002','resolution.verify',2,
  '{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000001","expectedResolutionSeq":0,"reasonCode":"initial_review"}'::jsonb))->>'state',
  'accepted','Owner verify appends a first resolution through the public RPC');
select is((select d.tier||'/'||d.code from rcss_resolution.resolution_records r
  join rcss_resolution.resolution_dispositions d on d.shop_id=r.shop_id and d.record_id=r.id
  where r.shop_id='45210000-0000-4000-8000-000000000001'
    and r.subject_operation_id='45270000-0000-4000-8000-000000000001' and r.seq=1 and d.domain='goods'),
  'unresolved/no_later_count','verify preserves the server classification when no canonical acknowledgement is active');
select is((select r.ack_active::text from rcss_resolution.resolution_records r
  where r.shop_id='45210000-0000-4000-8000-000000000001'
    and r.subject_operation_id='45270000-0000-4000-8000-000000000001' and r.seq=1),
  'false','first verify cannot assert acknowledgement authority');
select is((select (d->>'tier')||'/'||(d->>'code') from jsonb_array_elements(
  public.owner_resolution_subject('45210000-0000-4000-8000-000000000001','operation',
    '45270000-0000-4000-8000-000000000001')->'dispositions') as disposition(d)
  where d->>'domain'='goods'),
  'unresolved/no_later_count','Owner reader exposes the unacknowledged D8 row without tier/code substitution');
select set_config('test.sprint133_rv01_record',(
  select id::text from rcss_resolution.resolution_records where shop_id='45210000-0000-4000-8000-000000000001'
    and subject_operation_id='45270000-0000-4000-8000-000000000001' and seq=1),true);
set local session_replication_role=replica;
update rcss_resolution.resolution_records set ack_active=true,ack_reason_code='awaiting_external_information',
  ack_set_by_record_id=id where id=current_setting('test.sprint133_rv01_record')::uuid;
update rcss_resolution.resolution_dispositions set tier='acknowledged',code='owner_acknowledged'
  where record_id=current_setting('test.sprint133_rv01_record')::uuid and domain='goods';
reset session_replication_role;
select ok(not rcss_resolution.assert_resolution_record('45210000-0000-4000-8000-000000000001',current_setting('test.sprint133_rv01_record')::uuid),
  'RV-01 append assertion rejects a verify row mapped to Owner acknowledgement without a canonical Owner acknowledgement row');
set local session_replication_role=replica;
update rcss_resolution.resolution_records set ack_active=false,ack_reason_code=null,ack_set_by_record_id=null
  where id=current_setting('test.sprint133_rv01_record')::uuid;
update rcss_resolution.resolution_dispositions set tier='unresolved',code=classification_code
  where record_id=current_setting('test.sprint133_rv01_record')::uuid and domain='goods';
reset session_replication_role;
select ok(rcss_resolution.assert_resolution_record('45210000-0000-4000-8000-000000000001',current_setting('test.sprint133_rv01_record')::uuid),
  'restoring the verified server-derived row restores append assertion validity');
select ok(exists(select 1 from jsonb_array_elements(public.owner_attention_page('45210000-0000-4000-8000-000000000001',100,null)->'items') item
  where item->>'attentionId'='operation:45270000-0000-4000-8000-000000000001' and item->>'type'='C1'
    and item->>'severity'='CRITICAL'),
  'resolved-but-unclosed operation retains its frozen C1 parent and severity in Owner attention');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_facts_before'),
  'DIF-CM: accepted resolution leaves every F/C table and sequence byte-identical across the whole database');
select set_config('test.sprint133_replay_before',pg_temp.sprint133_facts_digest(),true);
select is((public.resolution_verify(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000002','resolution.verify',2,
  '{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000001","expectedResolutionSeq":0,"reasonCode":"initial_review"}'::jsonb))->>'replayed')::boolean,
  true,'same operation ID and semantic payload replay the accepted result idempotently');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_replay_before'),
  'DIF-CM replay: exact accepted replay preserves every fixture F/C table and sequence');
select set_config('test.sprint133_conflict_before',pg_temp.sprint133_facts_digest(),true);
select is((public.resolution_verify(jsonb_set(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000002','resolution.verify',2,
  '{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000001","expectedResolutionSeq":0,"reasonCode":"recheck_other"}'::jsonb),
  '{actorId}','"45200000-0000-4000-8000-000000000001"'::jsonb))->>'code'),
  'operation_id_conflict','same command identity with a different semantic payload is rejected as a conflict');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_conflict_before'),
  'DIF-CM conflict: idempotency conflict cannot mutate any fixture F/C table or sequence');
select set_config('test.sprint133_exception_before',pg_temp.sprint133_facts_digest(),true);
select throws_ok($$select public.resolution_verify(null)$$,'22023','invalid_envelope',
  'malformed public command raises before leaving a partial canonical write');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_exception_before'),
  'DIF-CM exception: command rollback preserves every fixture F/C table and sequence');
select throws_ok($$update rcss_resolution.resolution_records set reason_code='recheck_other'
  where shop_id='45210000-0000-4000-8000-000000000001' and subject_operation_id='45270000-0000-4000-8000-000000000001'$$,
  '23514','resolution_records_are_immutable','resolution rows reject UPDATE through the immutable trigger');
select throws_ok($$delete from rcss_resolution.resolution_records
  where shop_id='45210000-0000-4000-8000-000000000001' and subject_operation_id='45270000-0000-4000-8000-000000000001'$$,
  '23514','resolution_records_are_immutable','resolution rows reject DELETE through the immutable trigger');
select is((public.owner_resolution_subject('45210000-0000-4000-8000-000000000001','operation','45270000-0000-4000-8000-000000000001')->>'resolutionSeq')::integer,
  1,'Owner reader exposes sequence one');
select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select set_config('test.sprint133_worker_reject_before',pg_temp.sprint133_facts_digest(),true);
select is((public.resolution_verify(jsonb_set(jsonb_set(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000009','resolution.verify',9,
  '{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000001","expectedResolutionSeq":1,"reasonCode":"recheck_other"}'::jsonb),
  '{actorId}','"45200000-0000-4000-8000-000000000002"'::jsonb),'{actorMembershipId}','"45220000-0000-4000-8000-000000000002"'::jsonb))->>'code'),
  'not_authorized','Worker cannot execute an Owner resolution command');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_worker_reject_before'),
  'DIF-CM rejected Worker command preserves every fixture F/C relation and sequence');
select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select set_config('test.sprint133_ack_before',pg_temp.sprint133_facts_digest(),true);
select is(public.resolution_acknowledge(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000005','resolution.acknowledge',5,
  '{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000001","expectedResolutionSeq":1,"reasonCode":"awaiting_external_information","note":null,"linkedOperationIds":[]}'::jsonb))->>'state',
  'accepted','Owner acknowledgement appends an administrative record');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_ack_before'),
  'DIF-CM acknowledgement preserves every fixture F/C relation and sequence');
select ok((public.owner_resolution_subject('45210000-0000-4000-8000-000000000001','operation','45270000-0000-4000-8000-000000000001')->>'ackActive')::boolean,
  'acknowledgement state is visible and remains non-closing');
select ok(exists(select 1 from jsonb_array_elements(public.owner_attention_page('45210000-0000-4000-8000-000000000001',100,null)->'items') item
  cross join lateral jsonb_array_elements(item->'childReasons') child
  where item->>'attentionId'='operation:45270000-0000-4000-8000-000000000001'
    and child->>'reasonCode'='owner_acknowledged'
    and child->'canonicalRef'->>'kind'='operation_resolution'),
  'active Owner acknowledgement appears as a linked child while the parent severity remains unchanged');
select set_config('test.sprint133_withdraw_before',pg_temp.sprint133_facts_digest(),true);
select is(public.resolution_withdraw(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000006','resolution.withdraw',6,
  '{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000001","expectedResolutionSeq":2,"reasonCode":"new_information","note":null}'::jsonb))->>'state',
  'accepted','Owner may withdraw an active acknowledgement');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_withdraw_before'),
  'DIF-CM withdrawal preserves every fixture F/C relation and sequence');
select ok(not (public.owner_resolution_subject('45210000-0000-4000-8000-000000000001','operation','45270000-0000-4000-8000-000000000001')->>'ackActive')::boolean,
  'withdrawal clears the acknowledgement layer');
select is((public.resolution_verify(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000011','resolution.verify',11,
  '{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000001","expectedResolutionSeq":3,"reasonCode":"recheck_other"}'::jsonb))->>'code'),
  'resolution_unchanged','unchanged re-verification is rejected without appending a redundant record');
select is((public.resolution_verify(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000003','resolution.verify',3,
  '{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000001","expectedResolutionSeq":0,"reasonCode":"recheck_other"}'::jsonb))->>'code'),
  'resolution_seq_stale','a distinct command with stale expected sequence is rejected');
select is((select count(*) from rcss_resolution.resolution_records where shop_id='45210000-0000-4000-8000-000000000001'),
  3::bigint,'stale sequence rejection leaves the append-only chain unchanged');

select is(public.recovery_claim_submit(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000007','recovery.claim_submit',7,
  jsonb_build_object('claimEnvelope',jsonb_build_object('envelopeVersion',1,'operationId','45270000-0000-4000-8000-000000000001',
    'operationType','unknown.operation','payloadVersion',1,'shopId','45210000-0000-4000-8000-000000000001',
    'actorId','45200000-0000-4000-8000-000000000001','actorMembershipId','45220000-0000-4000-8000-000000000001',
    'deviceId','45230000-0000-4000-8000-000000000001','localSequence',10,'shopSessionId','45260000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-10-21T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),
    'deviceRecoveryCode','ABCD-EFGH')))->>'state','accepted','Owner stores an unsupported local operation as an unparseable non-posting claim');
select ok(exists(select 1 from jsonb_array_elements(public.owner_attention_page('45210000-0000-4000-8000-000000000001',100,null)->'items') item
  where item->>'attentionId' like 'local_claim:%' and item->>'type'='C1' and item->>'severity'='CRITICAL'),
  'unparseable local claim appears as an independent critical Owner attention item');
select ok(exists(select 1 from jsonb_array_elements(public.owner_attention_page('45210000-0000-4000-8000-000000000001',100,null)->'items') item
  cross join lateral jsonb_array_elements(item->'childReasons') child
  where item->>'attentionId'='operation:45270000-0000-4000-8000-000000000001'
    and child->>'reasonCode'='device_claim_registered'
    and child->'canonicalRef'->>'kind'='local_recovery_claim'),
  'operation attention links an open local device claim without treating it as proof');
select is((select count(*) from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'),
  1::bigint,'one recovery claim is stored');
select is((select count(*) from rcss_resolution.local_recovery_claim_payloads where shop_id='45210000-0000-4000-8000-000000000001'),
  0::bigint,'unparseable claims store no executable payload');
select is(public.resolution_verify(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000013','resolution.verify',13,
  jsonb_build_object('subjectKind','local_claim','subjectId',(select id from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'),
    'expectedResolutionSeq',0,'reasonCode','initial_review')))->>'state',
  'accepted','Owner may classify a stored local claim through the public resolution RPC');
select ok(not (public.owner_resolution_subject('45210000-0000-4000-8000-000000000001','local_claim',
  (select id from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'))->>'closesSubject')::boolean,
  'unparseable claim acknowledgement cannot become verified or close the subject');
select set_config('test.sprint133_claim_reject_before',pg_temp.sprint133_facts_digest(),true);
select is(public.recovery_claim_submit(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000008','recovery.claim_submit',8,
  jsonb_build_object('claimEnvelope',jsonb_build_object('envelopeVersion',1,'operationId','45270000-0000-4000-8000-000000000001',
    'operationType','unknown.operation','payloadVersion',1,'shopId','45210000-0000-4000-8000-000000000001',
    'actorId','45200000-0000-4000-8000-000000000001','actorMembershipId','45220000-0000-4000-8000-000000000001',
    'deviceId','45230000-0000-4000-8000-000000000001','localSequence',10,'shopSessionId','45260000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-10-21T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),
    'deviceRecoveryCode','ABCD-EFGH')))->>'code','claim_already_registered','same device claim is deduplicated');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_claim_reject_before'),
  'DIF-CM rejected-after-claim: duplicate claim rejection preserves every F/C relation and sequence');
select is((select count(*) from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'),
  1::bigint,'duplicate claim does not create a second row');
select is(public.recovery_claim_submit(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000012','recovery.claim_submit',12,
  jsonb_build_object('claimEnvelope',jsonb_build_object('envelopeVersion',1,'operationId','45280000-0000-4000-8000-000000000010',
    'operationType','unknown.operation','payloadVersion',1,'shopId','45210000-0000-4000-8000-000000000001',
    'actorId','45200000-0000-4000-8000-000000000001','actorMembershipId','45220000-0000-4000-8000-000000000001',
    'deviceId','45230000-0000-4000-8000-000000000001','localSequence',10,'shopSessionId','45260000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-10-21T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{"different":true}'::jsonb),
    'deviceRecoveryCode','ABCD-EFGH')))->>'code','claim_key_conflict','a repeated device key with different canonical envelope hash is rejected as a conflict');
select is((select count(*) from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'),
  1::bigint,'conflicting claim does not create a second row');

select set_config('test.sprint133_claim_submit_before',pg_temp.sprint133_facts_digest(),true);
select is(public.recovery_claim_submit(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000021','recovery.claim_submit',21,
  jsonb_build_object('claimEnvelope',public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000020','expense.record',20,
    '{"expenseId":"45280000-0000-4000-8000-000000000020","categoryCode":"supplies","description":"fixture supplies","amountCents":"100","paymentSource":"non_till"}'::jsonb),
    'deviceRecoveryCode','EFGH-IJKL')))->>'state','accepted','parsed LOCAL_RECOVERY claim registers without executing the original operation');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_claim_submit_before'),
  'DIF-CM accepted claim submission: the full F/C relation and sequence manifest remains byte-identical');
select is((select count(*) from public.sales where shop_id='45210000-0000-4000-8000-000000000001'),current_setting('test.sprint133_sales_before')::bigint,
  'claim submission does not create or duplicate a canonical sale');
select is((select count(*) from public.inventory_movements where shop_id='45210000-0000-4000-8000-000000000001'),current_setting('test.sprint133_movements_before')::bigint,
  'claim submission does not post inventory facts');
select is((select count(*) from public.expenses where shop_id='45210000-0000-4000-8000-000000000001'),current_setting('test.sprint133_expenses_before')::bigint,
  'claim submission does not duplicate the canonical expense');
select is((select count(*) from public.cash_movements where shop_id='45210000-0000-4000-8000-000000000001'),current_setting('test.sprint133_cash_before')::bigint,
  'claim submission does not create a cash movement');
select is((public.owner_resolution_subject('45210000-0000-4000-8000-000000000001','local_claim',
  (select id from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'
    and original_operation_id='45270000-0000-4000-8000-000000000020'))->>'resolutionSeq')::integer,0,
  'an exact accepted operation match remains unresolved until Owner verification');
select set_config('test.sprint133_claim_reconcile_before',pg_temp.sprint133_facts_digest(),true);
select is(public.resolution_verify(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000022','resolution.verify',22,
  jsonb_build_object('subjectKind','local_claim','subjectId',(select id from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'
    and original_operation_id='45270000-0000-4000-8000-000000000020'),'expectedResolutionSeq',0,'reasonCode','initial_review')))->>'state',
  'accepted','Owner reconciliation appends a resolution record for the exact accepted canonical operation');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_claim_reconcile_before'),
  'DIF-CM accepted claim reconciliation preserves every fixture F/C relation and sequence');
select is((public.owner_resolution_subject('45210000-0000-4000-8000-000000000001','local_claim',
  (select id from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'
    and original_operation_id='45270000-0000-4000-8000-000000000020'))->>'closesSubject')::boolean,false,
  'canonical residue keeps an accepted-operation claim unresolved even when operation linkage is proven');
select ok(exists(select 1 from jsonb_array_elements(public.owner_attention_page('45210000-0000-4000-8000-000000000001',100,null)->'items') item
  where item->>'attentionId'='local_claim:'||(select id::text from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'
    and original_operation_id='45270000-0000-4000-8000-000000000020')),
  'a residue-bearing exact-match claim remains in Owner attention after the unresolved Owner record');
select ok(exists(select 1 from jsonb_array_elements(public.owner_activity_page('45210000-0000-4000-8000-000000000001',100,null)->'items') item
  where item->>'eventType'='operation_resolution.verify' and item->'canonicalRef'->>'kind'='operation_resolution')
  and exists(select 1 from jsonb_array_elements(public.owner_activity_page('45210000-0000-4000-8000-000000000001',100,null)->'items') item
  where item->>'eventType'='local_recovery.claim_registered' and item->'canonicalRef'->>'kind'='local_recovery_claim'),
  'Owner activity includes versioned resolution and recovery-claim provenance events');
select is((select count(*) from public.sales where shop_id='45210000-0000-4000-8000-000000000001'),current_setting('test.sprint133_sales_before')::bigint,
  'claim reconciliation and resolution remain zero-effect after submission');
select is((select count(*) from public.expenses where shop_id='45210000-0000-4000-8000-000000000001'),current_setting('test.sprint133_expenses_before')::bigint,
  'claim resolution does not modify canonical expense facts');

-- Claim proof provenance is stored on the appended resolution row, not merely
-- inferred by a test-only reader. Exercise each nonterminal/held code through
-- the public submit and verify RPCs.
select is(private.parse_sale_payload_v1((select payload from public.operation_payloads where shop_id='45210000-0000-4000-8000-000000000001'
  and operation_id='45270000-0000-4000-8000-000000000001')),
  (select payload from public.operation_payloads where shop_id='45210000-0000-4000-8000-000000000001'
    and operation_id='45270000-0000-4000-8000-000000000001'),
  'M-04 fixture: canonical sale payload is valid for claim parsing');
select lives_ok($$select private.parse_operation_envelope(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000001','sale.create',1,
  (select payload from public.operation_payloads where shop_id='45210000-0000-4000-8000-000000000001'
    and operation_id='45270000-0000-4000-8000-000000000001')))$$,
  'M-04 fixture: canonical envelope parses before claim classification');
select lives_ok($$select private.operation_semantic_hash(private.parse_operation_envelope(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000001','sale.create',1,
  (select payload from public.operation_payloads where shop_id='45210000-0000-4000-8000-000000000001'
    and operation_id='45270000-0000-4000-8000-000000000001'))))$$,
  'M-04 fixture: parsed canonical envelope has a deterministic semantic hash');
select is((rcss_resolution.recovery_claim_snapshot('45210000-0000-4000-8000-000000000001',
  '45230000-0000-4000-8000-000000000001',public.sprint_13_3_test_env(
    '45270000-0000-4000-8000-000000000001','sale.create',1,
    (select payload from public.operation_payloads where shop_id='45210000-0000-4000-8000-000000000001'
      and operation_id='45270000-0000-4000-8000-000000000001'))))->>'parseStatus','parsed',
  'M-04 fixture: production claim classifier recognizes the exact operation envelope');
select is(public.create_sale(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000034',
  'sale.create',34,'{"saleId":"45280000-0000-4000-8000-000000000034","lines":[{"lineId":"45290000-0000-4000-8000-000000000034","productId":"45240000-0000-4000-8000-000000000001","pricingMode":"fixed","quantityThousandths":"1000","priceId":"45250000-0000-4000-8000-000000000001","expectedLineTotalCents":"100"}]}'::jsonb))->>'state',
  'needs_attention','the tracked proof fixture contains a nonterminal canonical operation');
select is(public.create_sale(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000035',
  'sale.create',35,'{"saleId":"45280000-0000-4000-8000-000000000035","lines":[{"lineId":"45290000-0000-4000-8000-000000000035","productId":"45240000-0000-4000-8000-000000000001","pricingMode":"fixed","quantityThousandths":"1000","priceId":"45250000-0000-4000-8000-000000000001","expectedLineTotalCents":"100"}]}'::jsonb))->>'state',
  'needs_attention','the operation-id collision proof fixture contains its canonical operation');
select ok(pg_temp.submit_and_check_claim_proof(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000034','sale.create',34,
  (select payload from public.operation_payloads where shop_id='45210000-0000-4000-8000-000000000001'
    and operation_id='45270000-0000-4000-8000-000000000034')),
  90,'claim_tracked_by_operation','45270000-0000-4000-8000-000000000034'),
  'M-04: held needs-attention claim records proof_operation_id to its exact canonical operation');
select is((select d.code from rcss_resolution.resolution_dispositions d join rcss_resolution.resolution_records r
  on r.shop_id=d.shop_id and r.id=d.record_id where r.subject_id=(select id from rcss_resolution.local_recovery_claims
    where shop_id='45210000-0000-4000-8000-000000000001' and original_operation_id='45270000-0000-4000-8000-000000000034'
      and device_id='45230000-0000-4000-8000-000000000001') and r.subject_kind='local_claim' and r.seq=1 limit 1),
  'claim_tracked_by_operation','M-04 diagnostic: tracked claim code');
select is((select d.proof_operation_id from rcss_resolution.resolution_dispositions d join rcss_resolution.resolution_records r
  on r.shop_id=d.shop_id and r.id=d.record_id where r.subject_id=(select id from rcss_resolution.local_recovery_claims
    where shop_id='45210000-0000-4000-8000-000000000001' and original_operation_id='45270000-0000-4000-8000-000000000034'
      and device_id='45230000-0000-4000-8000-000000000001') and r.subject_kind='local_claim' and r.seq=1 limit 1),
  '45270000-0000-4000-8000-000000000034'::uuid,'M-04 diagnostic: tracked proof operation');
select ok(pg_temp.submit_and_check_claim_proof(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000035','sale.create',35,
  '{"saleId":"45280000-0000-4000-8000-000000000036","lines":[{"lineId":"45290000-0000-4000-8000-000000000035","productId":"45240000-0000-4000-8000-000000000001","pricingMode":"fixed","quantityThousandths":"1000","priceId":"45250000-0000-4000-8000-000000000001","expectedLineTotalCents":"100"}]}'::jsonb),
  91,'operation_id_held_by_different_operation','45270000-0000-4000-8000-000000000035'),
  'M-04: an operation-id collision records proof_operation_id for the occupying canonical operation');
select ok(pg_temp.submit_and_check_claim_proof(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000036','sale.create',2,
  '{"saleId":"45280000-0000-4000-8000-000000000036","lines":[{"lineId":"45290000-0000-4000-8000-000000000036","productId":"45240000-0000-4000-8000-000000000001","pricingMode":"fixed","quantityThousandths":"1000","priceId":"45250000-0000-4000-8000-000000000001","expectedLineTotalCents":"100"}]}'::jsonb),
  92,'device_sequence_held_by_different_operation','45270000-0000-4000-8000-000000000002'),
  'M-04: a device-sequence collision records proof_operation_id for the operation holding that sequence');
select is((select d.code from rcss_resolution.resolution_dispositions d join rcss_resolution.resolution_records r
  on r.shop_id=d.shop_id and r.id=d.record_id where r.subject_id=(select id from rcss_resolution.local_recovery_claims
    where shop_id='45210000-0000-4000-8000-000000000001' and original_operation_id='45270000-0000-4000-8000-000000000036')
    and r.subject_kind='local_claim' and r.seq=1 limit 1),'device_sequence_held_by_different_operation','M-04 diagnostic: sequence-held code');
select is((select d.proof_operation_id from rcss_resolution.resolution_dispositions d join rcss_resolution.resolution_records r
  on r.shop_id=d.shop_id and r.id=d.record_id where r.subject_id=(select id from rcss_resolution.local_recovery_claims
    where shop_id='45210000-0000-4000-8000-000000000001' and original_operation_id='45270000-0000-4000-8000-000000000036')
    and r.subject_kind='local_claim' and r.seq=1 limit 1),'45270000-0000-4000-8000-000000000002'::uuid,
  'M-04 diagnostic: sequence-held proof_operation_id');
select is(private.begin_operation(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000037',
  'sale.create',37,'{"saleId":"45280000-0000-4000-8000-000000000037","lines":[{"lineId":"45290000-0000-4000-8000-000000000037","productId":"45240000-0000-4000-8000-000000000001","pricingMode":"fixed","quantityThousandths":"1000","priceId":"45250000-0000-4000-8000-000000000001","expectedLineTotalCents":"100"}]}'::jsonb),
  'sale.create')->>'kind','execute','the nonterminal claim proof fixture is left in the canonical claimed state');
select ok(pg_temp.submit_and_check_claim_proof(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000037','sale.create',37,
  (select payload from public.operation_payloads where shop_id='45210000-0000-4000-8000-000000000001'
    and operation_id='45270000-0000-4000-8000-000000000037')),
  93,'canonical_operation_not_terminal','45270000-0000-4000-8000-000000000037'),
  'M-04: nonterminal claim records proof_operation_id for the canonical claimed operation');
select ok(exists(select 1 from rcss_resolution.resolution_records r
  join rcss_resolution.resolution_dispositions d on d.shop_id=r.shop_id and d.record_id=r.id
  where r.shop_id='45210000-0000-4000-8000-000000000001' and r.subject_kind='local_claim'
    and r.subject_id=(select id from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'
      and original_operation_id='45270000-0000-4000-8000-000000000020')
    and d.code='canonical_residue_present' and d.tier='unresolved'
    and d.proof_operation_id='45270000-0000-4000-8000-000000000020'),
  'M-04/L-04: an accepted operation with canonical residue retains exact proof_operation_id but cannot verify its claim');
select ok(exists(select 1 from rcss_resolution.resolution_records r
  join rcss_resolution.resolution_dispositions d on d.shop_id=r.shop_id and d.record_id=r.id
  where r.shop_id='45210000-0000-4000-8000-000000000001' and r.subject_kind='local_claim'
    and r.subject_id=(select id from rcss_resolution.local_recovery_claims
      where shop_id='45210000-0000-4000-8000-000000000001' and original_operation_id='45270000-0000-4000-8000-000000000020'
        and device_id='45230000-0000-4000-8000-000000000001')
    and d.domain='integrity' and d.tier='unresolved' and d.code='canonical_residue_present'),
  'L-04: an accepted-operation claim with integrity residue remains unresolved');
select ok(not exists(select 1 from rcss_resolution.resolution_records r
  where r.shop_id='45210000-0000-4000-8000-000000000001' and r.subject_kind='local_claim'
    and r.subject_id=(select id from rcss_resolution.local_recovery_claims
      where shop_id='45210000-0000-4000-8000-000000000001' and original_operation_id='45270000-0000-4000-8000-000000000020'
        and device_id='45230000-0000-4000-8000-000000000001') and r.closes_subject),
  'L-04: claim matching plus an integrity row cannot close the claim subject');

-- A valid accepted operation can still have an unknown derived claim exposure
-- if the stored claim payload is corrupt. Keep its canonical semantic proof
-- reference, but require the unknown row to remain unresolved.
select is(public.expense_record(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000040',
  'expense.record',40,'{"expenseId":"45280000-0000-4000-8000-000000000040","categoryCode":"supplies","description":"unknown exposure guard","amountCents":"100","paymentSource":"non_till"}'::jsonb))->>'state',
  'accepted','L-04 fixture creates a canonical accepted operation before claim exposure corruption');
select is(public.recovery_claim_submit(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000041',
  'recovery.claim_submit',51,jsonb_build_object('claimEnvelope',public.sprint_13_3_test_env(
    '45270000-0000-4000-8000-000000000040','expense.record',40,
    (select payload from public.operation_payloads where shop_id='45210000-0000-4000-8000-000000000001'
      and operation_id='45270000-0000-4000-8000-000000000040')),
    'deviceRecoveryCode','L04U-UNKNOWN')))->>'state','accepted',
  'L-04 fixture registers a claim that matches the accepted canonical operation');
select set_config('test.sprint133_l04_unknown_claim',(
  select id::text from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'
    and original_operation_id='45270000-0000-4000-8000-000000000040' and device_id='45230000-0000-4000-8000-000000000001'),true);
set local session_replication_role=replica;
update rcss_resolution.local_recovery_claim_payloads set payload=jsonb_set(payload,'{paymentSource}','"unknown"'::jsonb)
  where shop_id='45210000-0000-4000-8000-000000000001'
    and claim_id=current_setting('test.sprint133_l04_unknown_claim')::uuid;
reset session_replication_role;
select is(public.resolution_verify(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000042',
  'resolution.verify',52,jsonb_build_object('subjectKind','local_claim',
    'subjectId',current_setting('test.sprint133_l04_unknown_claim')::uuid,
    'expectedResolutionSeq',0,'reasonCode','initial_review')))->>'state','accepted',
  'Owner may record the unknown claim outcome without asserting verification');
select ok(exists(select 1 from rcss_resolution.resolution_records r
  join rcss_resolution.resolution_dispositions d on d.shop_id=r.shop_id and d.record_id=r.id
  where r.shop_id='45210000-0000-4000-8000-000000000001' and r.subject_kind='local_claim'
    and r.subject_id=current_setting('test.sprint133_l04_unknown_claim')::uuid
    and d.domain='unknown' and d.tier='unresolved' and d.code='exposure_unknown'
    and d.proof_operation_id='45270000-0000-4000-8000-000000000040'),
  'L-04: claim match alone cannot verify an unknown exposure and retains proof provenance');
select ok(not exists(select 1 from rcss_resolution.resolution_records r
  where r.shop_id='45210000-0000-4000-8000-000000000001' and r.subject_kind='local_claim'
    and r.subject_id=current_setting('test.sprint133_l04_unknown_claim')::uuid and r.closes_subject),
  'L-04: an unknown matched claim cannot close its subject');

select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((public.register_device_actor('45210000-0000-4000-8000-000000000001','45230000-0000-4000-8000-000000000002')->>'actorId'),
  '45200000-0000-4000-8000-000000000002','Worker enrollment binds the second device to its active membership');
select is(public.recovery_claim_submit(jsonb_set(jsonb_set(jsonb_set(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000023','recovery.claim_submit',23,
  jsonb_build_object('claimEnvelope',jsonb_build_object('envelopeVersion',1,'operationId','45270000-0000-4000-8000-000000000024',
    'operationType','unknown.operation','payloadVersion',1,'shopId','45210000-0000-4000-8000-000000000001',
    'actorId','45200000-0000-4000-8000-000000000002','actorMembershipId','45220000-0000-4000-8000-000000000002',
    'deviceId','45230000-0000-4000-8000-000000000002','localSequence',24,'shopSessionId','45260000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-10-21T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),
    'deviceRecoveryCode','IJKL-MNOP')),'{actorId}','"45200000-0000-4000-8000-000000000002"'::jsonb),
    '{actorMembershipId}','"45220000-0000-4000-8000-000000000002"'::jsonb),
    '{deviceId}','"45230000-0000-4000-8000-000000000002"'::jsonb))->>'state','accepted',
  'an enrolled Worker can register their own LOCAL_RECOVERY claim from the holding device');
select is((select submitted_role from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'
    and original_operation_id='45270000-0000-4000-8000-000000000024'),'worker',
  'Worker claim provenance is recorded distinctly from Owner submission');
select is((select actor_provenance_status from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'
    and original_operation_id='45270000-0000-4000-8000-000000000024'),'enrollment_verified',
  'the enrolled device actor provenance is retained for Worker claims');
select is(public.recovery_claim_submit(jsonb_set(jsonb_set(jsonb_set(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000025','recovery.claim_submit',25,
  jsonb_build_object('claimEnvelope',jsonb_build_object('envelopeVersion',1,'operationId','45270000-0000-4000-8000-000000000026',
    'operationType','unknown.operation','payloadVersion',1,'shopId','45210000-0000-4000-8000-000000000001',
    'actorId','45200000-0000-4000-8000-000000000002','actorMembershipId','45220000-0000-4000-8000-000000000002',
    'deviceId','45230000-0000-4000-8000-000000000001','localSequence',26,'shopSessionId','45260000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-10-21T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),
    'deviceRecoveryCode','MNOP-QRST')),'{actorId}','"45200000-0000-4000-8000-000000000002"'::jsonb),
    '{actorMembershipId}','"45220000-0000-4000-8000-000000000002"'::jsonb),
    '{deviceId}','"45230000-0000-4000-8000-000000000002"'::jsonb))->>'code','claim_device_mismatch',
  'a Worker cannot submit a claim envelope from a different device');
select is(public.recovery_claim_submit(jsonb_set(jsonb_set(jsonb_set(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000027','recovery.claim_submit',27,
  jsonb_build_object('claimEnvelope',jsonb_build_object('envelopeVersion',1,'operationId','45270000-0000-4000-8000-000000000028',
    'operationType','unknown.operation','payloadVersion',1,'shopId','45280000-0000-4000-8000-000000000001',
    'actorId','45200000-0000-4000-8000-000000000002','actorMembershipId','45220000-0000-4000-8000-000000000002',
    'deviceId','45230000-0000-4000-8000-000000000002','localSequence',28,'shopSessionId','45260000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-10-21T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','{}'::jsonb),
    'deviceRecoveryCode','QRST-UVWX')),'{actorId}','"45200000-0000-4000-8000-000000000002"'::jsonb),
    '{actorMembershipId}','"45220000-0000-4000-8000-000000000002"'::jsonb),
    '{deviceId}','"45230000-0000-4000-8000-000000000002"'::jsonb))->>'code','claim_shop_mismatch',
  'a Worker cannot submit a claim from another shop tenancy');

-- Reader scope: Owner sees whole-shop history, while Worker sees only their
-- own operation observations for the enrolled device.
select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((public.owner_local_recovery_claims_page('45210000-0000-4000-8000-000000000001',100,null)->>'hasMore')::boolean,
  false,'Owner claims reader covers the shop and returns a complete bounded page');
select ok(exists(select 1 from jsonb_array_elements(public.owner_local_recovery_claims_page(
  '45210000-0000-4000-8000-000000000001',100,null)->'claims') c
  where c->>'originalOperationId'='45270000-0000-4000-8000-000000000024' and c->>'submittedRole'='worker'),
  'Owner whole-shop reader includes a claim submitted by another enrolled Worker');
select is(public.resolution_verify(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000033',
  'resolution.verify',33,jsonb_build_object('subjectKind','local_claim',
    'subjectId',(select id from rcss_resolution.local_recovery_claims where shop_id='45210000-0000-4000-8000-000000000001'
      and original_operation_id='45270000-0000-4000-8000-000000000024'),
    'expectedResolutionSeq',0,'reasonCode','initial_review')))->>'state','accepted',
  'Owner can append a whole-shop resolution for a Worker local claim');
select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_local_recovery_claims_page('45210000-0000-4000-8000-000000000001',100,null)$$,
  '42501','not_authorized','Worker cannot enumerate the whole-shop Owner claim reader');
select throws_ok($$select public.owner_resolution_subject('45210000-0000-4000-8000-000000000001','operation','45270000-0000-4000-8000-000000000001')$$,
  '42501','not_authorized','Worker cannot read Owner resolution history');
select is((select count(*) from jsonb_array_elements(public.worker_resolution_observations(
  '45210000-0000-4000-8000-000000000001','45230000-0000-4000-8000-000000000002',
  array['45270000-0000-4000-8000-000000000001']::uuid[]))),0::bigint,
  'Worker cannot observe another actor operation on the same shop');
select throws_ok($$select public.worker_resolution_observations('45280000-0000-4000-8000-000000000001',
  '45230000-0000-4000-8000-000000000002',array['45270000-0000-4000-8000-000000000001']::uuid[])$$,
  '42501','not_authorized','Worker observations cannot cross a shop tenancy');
select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is(public.create_sale(jsonb_set(jsonb_set(jsonb_set(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000031',
  'sale.create',31,'{"saleId":"45280000-0000-4000-8000-000000000031","lines":[{"lineId":"45290000-0000-4000-8000-000000000031","productId":"45240000-0000-4000-8000-000000000001","pricingMode":"fixed","quantityThousandths":"1000","priceId":"45250000-0000-4000-8000-000000000001","expectedLineTotalCents":"100"}]}'::jsonb),
  '{actorId}','"45200000-0000-4000-8000-000000000002"'::jsonb),'{actorMembershipId}','"45220000-0000-4000-8000-000000000002"'::jsonb),
  '{deviceId}','"45230000-0000-4000-8000-000000000002"'::jsonb))->>'state',
  'needs_attention','Worker-created operation remains canonical and unresolved before Owner review');
select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.resolution_verify(jsonb_set(jsonb_set(public.sprint_13_3_test_env('45270000-0000-4000-8000-000000000032',
  'resolution.verify',32,'{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000031","expectedResolutionSeq":0,"reasonCode":"initial_review"}'::jsonb),
  '{actorId}','"45200000-0000-4000-8000-000000000001"'::jsonb),'{actorMembershipId}','"45220000-0000-4000-8000-000000000001"'::jsonb))->>'state',
  'accepted','Owner can record an observation about the Worker operation without manufacturing proof');
select is((public.worker_resolution_observations('45210000-0000-4000-8000-000000000001',
  '45230000-0000-4000-8000-000000000001',array['45270000-0000-4000-8000-000000000031']::uuid[])->0->>'operationId'),
  '45270000-0000-4000-8000-000000000031',
  'Owner observations cover a Worker operation without being limited to the supplied device');
select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((public.worker_resolution_observations('45210000-0000-4000-8000-000000000001',
  '45230000-0000-4000-8000-000000000002',array['45270000-0000-4000-8000-000000000031']::uuid[])->0->>'operationId'),
  '45270000-0000-4000-8000-000000000031','Worker receives their own canonical resolution observation for device projection');
select is((public.worker_resolution_observations('45210000-0000-4000-8000-000000000001',
  '45230000-0000-4000-8000-000000000002',array['45270000-0000-4000-8000-000000000031']::uuid[])->0->>'verifiedDomains'),
  '[]','unverified goods remain absent from the Worker clearing observation');
select is((public.worker_resolution_observations('45210000-0000-4000-8000-000000000001',
  '45230000-0000-4000-8000-000000000002',array['45270000-0000-4000-8000-000000000024']::uuid[])->0->>'operationId'),
  '45270000-0000-4000-8000-000000000024','Worker receives their own LOCAL_RECOVERY claim resolution for device clearing');

-- Revocation changes the authority fixture first. The rejected command itself
-- must not then mutate any F/C relation or sequence.
select set_config('request.jwt.claim.sub','45200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"45200000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
update public.shop_memberships set revoked_at=clock_timestamp()
 where shop_id='45210000-0000-4000-8000-000000000001' and id='45220000-0000-4000-8000-000000000001';
select set_config('test.sprint133_revoked_before',pg_temp.sprint133_facts_digest(),true);
select throws_ok($$select public.resolution_verify(public.sprint_13_3_test_env(
  '45270000-0000-4000-8000-000000000030','resolution.verify',30,
  '{"subjectKind":"operation","subjectId":"45270000-0000-4000-8000-000000000001","expectedResolutionSeq":3,"reasonCode":"recheck_other"}'::jsonb))$$,
  '42501','not_authorized','revoked Owner authority cannot enter a resolution command');
select is(pg_temp.sprint133_facts_digest(),current_setting('test.sprint133_revoked_before'),
  'DIF-CM revoked authority: the rejected command preserves every fixture F/C table and sequence');

select * from finish();
rollback;
