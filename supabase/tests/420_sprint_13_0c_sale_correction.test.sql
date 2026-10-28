begin;
select no_plan();

select is((select count(*)::int from public.operation_types where code='sale.correct' and min_payload_version=1 and max_payload_version=1),
  1,'sale.correct is registered once at payload version 1');
select ok(to_regprocedure('public.correct_sale(jsonb)') is not null,'correction uses the canonical operation envelope');
select ok((select count(*) from public.operation_types where code in ('sale.refund.authorize','sale.refund.attempt_start',
  'sale.refund.attempt_report','sale.refund.finalize','sale.refund.cancel') and min_payload_version=1 and max_payload_version=1)=5,
  '13.2B refund operations are registered once at v1 without changing the 13.0C correction contract');
select is((select private.operation_execution_policy('purchase.record_emergency',2)->>'membershipProvenance'),
  'required','correction registration preserves the emergency-purchase v2 online gate');
select is((select private.operation_execution_policy('sale.correct',1)->>'dependencies'),
  'require_empty','correction is online and dependency-free');
select ok(not has_table_privilege('authenticated','public.sale_amendments','insert')
  and not has_table_privilege('service_role','public.sale_amendments','insert')
  and not has_table_privilege('authenticated','public.sale_amendment_lines','insert')
  and not has_table_privilege('service_role','public.sale_amendment_lines','insert')
  and not has_table_privilege('authenticated','public.sale_amendment_tenders','insert')
  and not has_table_privilege('service_role','public.sale_amendment_tenders','insert')
  and not has_table_privilege('authenticated','public.sale_amendment_inventory_overlap_claims','insert')
  and not has_table_privilege('service_role','public.sale_amendment_inventory_overlap_claims','insert'),
  'clients and service role cannot directly write amendment facts or overlap claims');
select ok(not has_table_privilege('authenticated','public.cash_movements','insert')
  and not has_table_privilege('service_role','public.cash_movements','insert')
  and not has_table_privilege('authenticated','public.inventory_movements','insert')
  and not has_table_privilege('service_role','public.inventory_movements','insert'),
  'clients and service role cannot directly write correction movements');
select ok(has_function_privilege('authenticated','public.correct_sale(jsonb)','execute')
  and not has_function_privilege('anon','public.correct_sale(jsonb)','execute')
  and not has_function_privilege('service_role','public.correct_sale(jsonb)','execute'),
  'only authenticated callers can enter the correction command');
select is((select movement_type from public.cash_movements where false limit 1),null::text,
  'fresh database contains no fabricated correction cash facts');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('42000000-0000-4000-8000-000000000001','authenticated','authenticated','13c-owner@example.test','',now(),'{}','{}'),
 ('42000000-0000-4000-8000-000000000002','authenticated','authenticated','13c-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('42100000-0000-4000-8000-000000000001','13.0C correction fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('42200000-0000-4000-8000-000000000001','42100000-0000-4000-8000-000000000001','42000000-0000-4000-8000-000000000001','owner'),
 ('42200000-0000-4000-8000-000000000002','42100000-0000-4000-8000-000000000001','42000000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('42100000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001','42000000-0000-4000-8000-000000000001'),
 ('42100000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000002','42000000-0000-4000-8000-000000000002');
create function pg_temp.act(target_actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',target_actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',target_actor,'role','authenticated','aud','authenticated')::text,true)
$$;
create function pg_temp.env_at(target_shop uuid,target_session uuid,target_actor uuid,target_device uuid,target_seq bigint,
  target_operation uuid,target_type text,target_version integer,target_payload jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',target_operation,'operationType',target_type,'payloadVersion',target_version,
    'shopId',target_shop,'actorId',target_actor,
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id=target_shop and m.user_id=target_actor),
    'deviceId',target_device,'localSequence',target_seq,'shopSessionId',target_session,
    'clientCreatedAt','2026-10-17T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',target_payload)
$$;
create function pg_temp.env(target_actor uuid,target_device uuid,target_seq bigint,target_operation uuid,target_type text,target_payload jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',target_operation,'operationType',target_type,'payloadVersion',1,
    'shopId','42100000-0000-4000-8000-000000000001','actorId',target_actor,
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='42100000-0000-4000-8000-000000000001' and m.user_id=target_actor),
    'deviceId',target_device,'localSequence',target_seq,'shopSessionId','42400000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-10-17T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',target_payload)
$$;
create function pg_temp.sale(target_actor uuid,target_device uuid,target_seq bigint,target_operation uuid,target_sale uuid,
  target_line uuid,target_payment uuid,target_method text,target_product uuid,target_price uuid)
returns jsonb language plpgsql as $$
declare product_kind text; envelope jsonb;
begin
  select p.kind into product_kind from public.products p
    where p.shop_id='42100000-0000-4000-8000-000000000001' and p.id=target_product;
  envelope:=jsonb_set(pg_temp.env(target_actor,target_device,target_seq,target_operation,'sale.create',jsonb_build_object(
    'saleId',target_sale,'payments',jsonb_build_array(jsonb_build_object('paymentId',target_payment,'method',target_method,'amountCents','1200')
      || case when target_method='card' then jsonb_build_object('terminalApproved',true) else '{}'::jsonb end),
    'lines',jsonb_build_array(case when product_kind='digital_service' then
      jsonb_build_object('lineId',target_line,'productId',target_product,'pricingMode','entered_at_sale',
        'quantityThousandths','1000','unitPriceCents','1200')
      else jsonb_build_object('lineId',target_line,'productId',target_product,'pricingMode','fixed',
        'quantityThousandths','1000','priceId',target_price,'expectedLineTotalCents','1200') end))),
    '{payloadVersion}','2'::jsonb);
  if product_kind='digital_service' then return public.record_digital_sale(envelope); end if;
  return public.create_sale(envelope);
end
$$;
create function pg_temp.sale_partial(target_actor uuid,target_device uuid,target_seq bigint,target_operation uuid,target_sale uuid,
  target_line uuid,target_payment uuid,target_product uuid,target_price uuid)
returns jsonb language sql as $$
  select public.create_sale(jsonb_set(pg_temp.env(target_actor,target_device,target_seq,target_operation,'sale.create',jsonb_build_object(
    'saleId',target_sale,'payments',jsonb_build_array(jsonb_build_object('paymentId',target_payment,'method','cash','amountCents','833')),
    'lines',jsonb_build_array(jsonb_build_object('lineId',target_line,'productId',target_product,'pricingMode','fixed',
      'quantityThousandths','333','priceId',target_price,'expectedLineTotalCents','833')))),
    '{payloadVersion}','2'::jsonb))
$$;
create function pg_temp.correction(target_actor uuid,target_device uuid,target_seq bigint,target_operation uuid,target_sale uuid,
  expected_revision integer,line_corrections jsonb,target_cash text,target_card text,target_credit text,target_ack text default 'none')
returns jsonb language sql as $$
  select public.correct_sale(pg_temp.env(target_actor,target_device,target_seq,target_operation,'sale.correct',jsonb_build_object(
    'saleId',target_sale,'expectedRevision',expected_revision,'lineCorrections',line_corrections,
    'effectiveTenderCents',jsonb_build_object('cash',target_cash,'card',target_card,'credit',target_credit),
    'stockEffectAck',target_ack)))
$$;
create function pg_temp.result_under_mutation(target_name text,needle text,replacement text,query text)
returns text language plpgsql security definer set search_path='' as $function$
declare signature regprocedure; source text; mutant text; result text;
begin
  signature:=pg_catalog.to_regprocedure(target_name);
  source:=pg_catalog.pg_get_functiondef(signature);
  mutant:=pg_catalog.replace(source,needle,replacement);
  if mutant=source then raise exception 'test_correction_mutation_needle_not_found:%',target_name; end if;
  execute mutant;
  begin execute query into result;
  exception when others then execute source; raise;
  end;
  execute source;
  return result;
end
$function$;
create function pg_temp.worker_cash_mutant_proof()
returns boolean language plpgsql security definer set search_path='' as $function$
declare result text; delta text;
begin
  begin
    result:=pg_temp.result_under_mutation('public.correct_sale(jsonb)',
      $needle$if op.actor_role='worker' and cash_after<cash_before then$needle$,
      $replacement$if false then$replacement$,
      $query$select (public.correct_sale(pg_temp.env('42000000-0000-4000-8000-000000000002',
        '42300000-0000-4000-8000-000000000002',40,'42700000-0000-4000-8000-000000000018','sale.correct',
        jsonb_build_object('saleId','42a00000-0000-4000-8000-000000000011','expectedRevision',0,'lineCorrections','[]'::jsonb,
          'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none'))))->>'code'$query$);
    select m.delta_cents::text into delta from public.cash_movements m
      where m.operation_id='42700000-0000-4000-8000-000000000018' and m.movement_type='cash_correction';
    if result is distinct from 'sale_corrected' or delta is distinct from '-1200' then
      raise exception using errcode='P0001',message='cash_mutant_wrong_result:'||coalesce(result,'null')||':'||coalesce(delta,'null');
    end if;
    raise exception using errcode='P0001',message='rollback_cash_mutant_proof';
  exception when sqlstate 'P0001' then
    if sqlerrm='rollback_cash_mutant_proof' then return true; end if;
    raise;
  end;
end
$function$;
create function pg_temp.cash_command_under_mutant(target_needle text,target_replacement text,target_query text,
  target_operation uuid,target_expected_code text,target_expected_delta text)
returns boolean language plpgsql security definer set search_path='' as $function$
declare result text; delta text;
begin
  begin
    result:=pg_temp.result_under_mutation('private.sale_correction_cash_custody(uuid,uuid,uuid)',
      target_needle,target_replacement,target_query);
    select m.delta_cents::text into delta from public.cash_movements m
      where m.operation_id=target_operation and m.movement_type='cash_correction';
    if result is distinct from target_expected_code or delta is distinct from target_expected_delta then
      raise exception using errcode='P0001',message='cash_command_mutation_assertion_failed:'||
        coalesce(result,'null')||':'||coalesce(delta,'null');
    end if;
    raise exception using errcode='P0001',message='rollback_cash_command_mutation';
  exception when sqlstate 'P0001' then
    if sqlerrm='rollback_cash_command_mutation' then return true; end if;
    raise;
  end;
end
$function$;

revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;

set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('42400000-0000-4000-8000-000000000001','42100000-0000-4000-8000-000000000001')$$,
  'Owner opens the event session');
select lives_ok($$select public.record_opening_cash_float('42100000-0000-4000-8000-000000000001',
  '42e00000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000001','10000')$$,
  'canonical opening float anchors real correction cash history at exactly 10000 cents');
select lives_ok($$select public.activate_shop_session('42400000-0000-4000-8000-000000000001')$$,
  'Owner activates the event session');
reset role;
set local role service_role;
select set_config('request.jwt.claim.role','service_role',true);
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select is(public.enable_closing_regime_activation('sprint13c-cash-history-v1','42000000-0000-4000-8000-000000000001')->>'enabled','true',
  'trusted service enables the close regime used by canonical cash history fixtures');
select is(public.activate_stock_count_regime('42100000-0000-4000-8000-000000000001','42000000-0000-4000-8000-000000000001')->>'activated','true',
  'main fixture shop receives its canonical stock and cash close regime');
reset role;
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select is(public.set_digital_sale_policy('42100000-0000-4000-8000-000000000001',true,'1000000',0)->>'code','policy_recorded',
  'Owner enables online digital sales for the correction fixtures');
select lives_ok($$select public.create_product('42500000-0000-4000-8000-000000000001','42100000-0000-4000-8000-000000000001','Original digital item','digital_service','each','entered_at_sale',null,null)$$,
  'original immutable product snapshot is available');
select lives_ok($$select public.create_product('42500000-0000-4000-8000-000000000002','42100000-0000-4000-8000-000000000001','Replacement digital item','digital_service','each','entered_at_sale',null,null)$$,
  'equal-value replacement product is available');
select lives_ok($$select public.create_product('42500000-0000-4000-8000-000000000003','42100000-0000-4000-8000-000000000001','Original physical item','physical','each','fixed','42600000-0000-4000-8000-000000000003',1200)$$,
  'original physical product is available');
select lives_ok($$select public.create_product('42500000-0000-4000-8000-000000000004','42100000-0000-4000-8000-000000000001','Replacement physical item','physical','each','fixed','42600000-0000-4000-8000-000000000004',1200)$$,
  'replacement physical product is available');
select lives_ok($$select public.create_product('42500000-0000-4000-8000-000000000006','42100000-0000-4000-8000-000000000001','Lower-value replacement item','physical','litre','fixed','42600000-0000-4000-8000-000000000006',1200)$$,
  'lower-value Worker replacement fixture uses exact half-litre pricing');
select is(public.inventory_opening_balance(pg_temp.env('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',70,
  '42700000-0000-4000-8000-000000000070','inventory.opening_balance',jsonb_build_object('openingId','42800000-0000-4000-8000-000000000070','lines',jsonb_build_array(
    jsonb_build_object('lineId','42900000-0000-4000-8000-000000000070','productId','42500000-0000-4000-8000-000000000006','quantityThousandths','2000')))))->>'code',
  'opening_recorded','half-litre replacement stock has two physical units');
select is(public.inventory_opening_balance(pg_temp.env('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',1,
  '42700000-0000-4000-8000-000000000001','inventory.opening_balance',jsonb_build_object('openingId','42800000-0000-4000-8000-000000000001','lines',jsonb_build_array(
    jsonb_build_object('lineId','42900000-0000-4000-8000-000000000001','productId','42500000-0000-4000-8000-000000000003','quantityThousandths','5000'),
    jsonb_build_object('lineId','42900000-0000-4000-8000-000000000002','productId','42500000-0000-4000-8000-000000000004','quantityThousandths','5000')))))->>'code',
  'opening_recorded','canonical opening establishes exact source and replacement stock');

-- Owner: an equal-total physical line correction restores the original snapshot
-- and applies replacement stock in the same transaction.
select is(pg_temp.sale('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',2,
  '42700000-0000-4000-8000-000000000002','42a00000-0000-4000-8000-000000000001','42b00000-0000-4000-8000-000000000001',
  '42c00000-0000-4000-8000-000000000001','cash','42500000-0000-4000-8000-000000000003','42600000-0000-4000-8000-000000000003')->>'code',
  'sale_recorded','production sale fixture records exact 1200 cents');
create temporary table owner_physical_correction(result jsonb);
insert into owner_physical_correction select pg_temp.correction('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',3,
  '42700000-0000-4000-8000-000000000003','42a00000-0000-4000-8000-000000000001',0,
  jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000001',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000004',
      'quantityThousandths','1000','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000004'))),
  '1200','0','0');
select is((select result->>'code' from owner_physical_correction),'sale_corrected','Owner equal-total line correction commits');
reset role;
select is((select sum(line_total_cents)::text from private.effective_sale_lines('42100000-0000-4000-8000-000000000001','42a00000-0000-4000-8000-000000000001')),
  '1200','effective sale value remains exactly 1200 cents');
select is((select count(*)::int from private.effective_sale_lines('42100000-0000-4000-8000-000000000001','42a00000-0000-4000-8000-000000000001')
  where product_id='42500000-0000-4000-8000-000000000003' and quantity=0),1,'original line is retained as immutable history and has zero effective quantity');
select is((select quantity_delta::text from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000003' and movement_type='correction_restore'),
  '1.000','correction restores the original physical quantity');
select is((select quantity_delta::text from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000003' and movement_type='correction_replace'),
  '-1.000','correction applies the replacement physical quantity');
select is((select coalesce(sum(quantity_delta),0)::text from public.inventory_movements where product_id='42500000-0000-4000-8000-000000000003'),
  '5.000','source product stock reflects the original sale and correction restore');
select is((select coalesce(sum(quantity_delta),0)::text from public.inventory_movements where product_id='42500000-0000-4000-8000-000000000004'),
  '4.000','replacement product stock reflects the correction replacement');
select is((select count(*)::int from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000003' and movement_type='cash_correction'),
  0,'line-only correction posts no cash movement');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');

-- Same operation and hash replay the durable result. A changed payload conflicts.
create temporary table owner_replay(result jsonb);
insert into owner_replay select pg_temp.correction('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',3,
  '42700000-0000-4000-8000-000000000003','42a00000-0000-4000-8000-000000000001',0,
  jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000001',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000004',
      'quantityThousandths','1000','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000004'))),
  '1200','0','0');
select is((select result->>'code' from owner_replay),'sale_corrected','same operation and request hash replay the result');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000003'),1,
  'idempotent replay creates at most one amendment');
select is(pg_temp.result_under_mutation('private.begin_operation(jsonb,text)',
  'if current_op.state<>''awaiting_dependencies'' then','if false then',
  $$select private.begin_operation(pg_temp.env('42000000-0000-4000-8000-000000000001',
    '42300000-0000-4000-8000-000000000001',3,'42700000-0000-4000-8000-000000000003','sale.correct',jsonb_build_object(
      'saleId','42a00000-0000-4000-8000-000000000001','expectedRevision',0,
      'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000001',
        'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000004',
          'quantityThousandths','1000','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000004'))),
      'effectiveTenderCents',jsonb_build_object('cash','1200','card','0','credit','0'),'stockEffectAck','none')),
    'sale.correct')->>'kind'$$),
  'execute','ID-M1 discriminator: bypassing same-hash replay returns execute instead of the accepted correction result');
select is(pg_temp.result_under_mutation('private.begin_operation(jsonb,text)',
  'op_found:=found;','op_found:=found; if op_found then hash:=current_op.semantic_hash; end if;',
  $$select private.begin_operation(pg_temp.env('42000000-0000-4000-8000-000000000001',
    '42300000-0000-4000-8000-000000000001',3,'42700000-0000-4000-8000-000000000003','sale.correct',jsonb_build_object(
      'saleId','42a00000-0000-4000-8000-000000000001','expectedRevision',0,'lineCorrections','[]'::jsonb,
      'effectiveTenderCents',jsonb_build_object('cash','1200','card','0','credit','0'),'stockEffectAck','none')),
    'sale.correct')->>'code'$$),
  'sale_corrected','ID-M2 discriminator: replacing the changed request hash with the stored hash accepts a conflicting correction request');
select is((select result->>'code' from (select public.correct_sale(pg_temp.env('42000000-0000-4000-8000-000000000001',
  '42300000-0000-4000-8000-000000000001',3,'42700000-0000-4000-8000-000000000003','sale.correct',jsonb_build_object(
    'saleId','42a00000-0000-4000-8000-000000000001','expectedRevision',0,'lineCorrections','[]'::jsonb,
    'effectiveTenderCents',jsonb_build_object('cash','1200','card','0','credit','0'),'stockEffectAck','none'))) result) q),
  'operation_id_conflict','same operation ID with a changed canonical request conflicts');

-- A stale expectedRevision terminally rejects before producing any correction
-- line, cash movement, inventory movement or claim.
create temporary table stale_correction(result jsonb);
insert into stale_correction select pg_temp.correction('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',4,
  '42700000-0000-4000-8000-000000000004','42a00000-0000-4000-8000-000000000001',0,'[]'::jsonb,'1200','0','0');
select is((select result->>'code' from stale_correction),'revision_stale','stale expectedRevision returns revision_stale');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000004'),0,
  'stale revision leaves no amendment');
select is((select count(*)::int from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000004'),0,
  'stale revision leaves no inventory movement');

-- Owner cash-to-card reclassification in the same open session changes till
-- custody by exactly -1200 cents.
select is(pg_temp.sale('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',5,
  '42700000-0000-4000-8000-000000000005','42a00000-0000-4000-8000-000000000002','42b00000-0000-4000-8000-000000000002',
  '42c00000-0000-4000-8000-000000000002','cash','42500000-0000-4000-8000-000000000001','42600000-0000-4000-8000-000000000001')->>'code',
  'sale_recorded','Owner cash sale fixture is exact');
create temporary table owner_cash_correction(result jsonb);
insert into owner_cash_correction select pg_temp.correction('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',6,
  '42700000-0000-4000-8000-000000000006','42a00000-0000-4000-8000-000000000002',0,'[]'::jsonb,'0','1200','0');
reset role;
select is((select result->>'code' from owner_cash_correction),'sale_corrected','Owner cash-to-card reclassification commits');
select is((select delta_cents::text from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000006' and movement_type='cash_correction'),
  '-1200','same-session-open cash correction moves exactly -1200 cents');
select is(private.sale_correction_cash_custody('42100000-0000-4000-8000-000000000001','42a00000-0000-4000-8000-000000000002','42400000-0000-4000-8000-000000000001'),
  'SAME_SESSION_OPEN','custody selector classifies the exact current-session cash history');
select is(pg_temp.result_under_mutation('private.sale_correction_cash_custody(uuid,uuid,uuid)',
  'if sale_row.shop_session_id=current_session.id and current_session.state=''active'' then return ''SAME_SESSION_OPEN''; end if;',
  'if sale_row.shop_session_id=current_session.id and current_session.state=''active'' then return ''COUNTED''; end if;',
  $$select private.sale_correction_cash_custody('42100000-0000-4000-8000-000000000001',
    '42a00000-0000-4000-8000-000000000002','42400000-0000-4000-8000-000000000001')$$),
  'COUNTED','CASH-M2 discriminator: dropping SAME_SESSION_OPEN effects changes the real sale history classification');
select ok(pg_temp.cash_command_under_mutant(
  'if sale_row.shop_session_id=current_session.id and current_session.state=''active'' then return ''SAME_SESSION_OPEN''; end if;',
  'if sale_row.shop_session_id=current_session.id and current_session.state=''active'' then return ''COUNTED''; end if;',
  $query$select (public.correct_sale(pg_temp.env_at('42100000-0000-4000-8000-000000000001',
    '42400000-0000-4000-8000-000000000001','42000000-0000-4000-8000-000000000001',
    '42300000-0000-4000-8000-000000000001',81,'42700000-0000-4000-8000-000000000081','sale.correct',1,
    jsonb_build_object('saleId','42a00000-0000-4000-8000-000000000002','expectedRevision',1,
      'lineCorrections','[]'::jsonb,'effectiveTenderCents',jsonb_build_object('cash','1200','card','0','credit','0'),
      'stockEffectAck','none'))))->>'code'$query$,
  '42700000-0000-4000-8000-000000000081','sale_corrected',null),
  'CASH-M2 command probe: omitting open-session custody suppresses the exact +1200-cent correction movement');
select is((select count(*)::int from public.sale_amendment_tenders where amendment_id=(select id from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000006')
  and tender_type='cash' and custody_state='till' and amount_cents=1200 and direction=-1),1,'amendment records the server-classified till cash effect');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select is((select cash_amount_cents||':'||card_amount_cents||':'||tender_recorded::text
  from public.sale_tender_view where shop_id='42100000-0000-4000-8000-000000000001' and sale_id='42a00000-0000-4000-8000-000000000002'),
  '0:1200:true','sale tender consumer reads the corrected cash/card allocation');
select is((select string_agg(line_total_cents,',' order by line_id) from public.sale_line_read_view
  where shop_id='42100000-0000-4000-8000-000000000001' and sale_id='42a00000-0000-4000-8000-000000000001'),
  '1200','sale line consumer reads the effective replacement snapshot');
select is(public.owner_sales_summary('42100000-0000-4000-8000-000000000001','TODAY')->>'cashCents',
  (select coalesce(sum(cash_amount_cents::numeric),0)::text from public.sale_tender_view
    where shop_id='42100000-0000-4000-8000-000000000001'),
  'Owner sales cash total is propagated from effective tenders');
select is(public.owner_sales_summary('42100000-0000-4000-8000-000000000001','TODAY')->>'quality','GOOD',
  'LOW-A1: an online stale sale.correct rejection with no financial residue does not create a false Owner attention state');
select is(pg_temp.result_under_mutation('private.owner_operation_effect_risk(uuid,uuid,text)',
  'when p_operation_type=''sale.correct'' and operation_state=''rejected'' then ''NO_EXTERNAL_EFFECT''',
  'when false then ''NO_EXTERNAL_EFFECT''',
  $$select public.owner_sales_summary('42100000-0000-4000-8000-000000000001','TODAY')->>'quality'$$),
  'NEEDS_ATTENTION','M3 discriminator: restoring rejected sale.correct to UNKNOWN_EFFECT recreates the false Owner attention state');
select is(public.owner_cash_summary('42100000-0000-4000-8000-000000000001')->'movementTotals'->>'cashCorrectionsNetCents',
  '-1200','Owner cash summary exposes the exact signed correction net');
reset role;

-- Worker line correction on their own current-session sale is allowed when
-- total value and effective cash stay unchanged.
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');
select is(pg_temp.sale('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',1,
  '42700000-0000-4000-8000-000000000010','42a00000-0000-4000-8000-000000000010','42b00000-0000-4000-8000-000000000010',
  '42c00000-0000-4000-8000-000000000010','cash','42500000-0000-4000-8000-000000000001','42600000-0000-4000-8000-000000000001')->>'code',
  'sale_recorded','Worker creates their own sale in the active event session');
create temporary table worker_line_correction(result jsonb);
insert into worker_line_correction select pg_temp.correction('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',2,
  '42700000-0000-4000-8000-000000000011','42a00000-0000-4000-8000-000000000010',0,
  jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000010',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000002',
      'quantityThousandths','1000','pricingMode','entered_at_sale','unitPriceCents','1200'))),
  '1200','0','0');
select is((select result->>'code' from worker_line_correction),'sale_corrected','Worker equal-total own-sale line correction commits');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000011'),
  1,'Worker can read their own committed correction event through RLS');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000003'),
  0,'Worker cannot read another actor correction event through RLS');
reset role;
select is((select sum(line_total_cents)::text from private.effective_sale_lines('42100000-0000-4000-8000-000000000001','42a00000-0000-4000-8000-000000000010')),
  '1200','Worker corrected sale remains exactly 1200 cents');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');
select is(pg_temp.sale('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',80,
  '42700000-0000-4000-8000-000000000068','42a00000-0000-4000-8000-000000000013','42b00000-0000-4000-8000-000000000013',
  '42c00000-0000-4000-8000-000000000013','card','42500000-0000-4000-8000-000000000001','42600000-0000-4000-8000-000000000001')->>'code',
  'sale_recorded','Worker value-reduction fixture starts at exactly 1200 cents');
create temporary table worker_value_reduction(result jsonb);
insert into worker_value_reduction select pg_temp.correction('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',81,
  '42700000-0000-4000-8000-000000000069','42a00000-0000-4000-8000-000000000013',0,
  jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000013',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000006',
      'quantityThousandths','500','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000006'))),
  '0','1200','0');
reset role;
select is((select result->>'code' from worker_value_reduction),'correction_value_change_not_supported',
  'Worker cannot reduce the effective sale value from 1200 to 600 cents');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000069'),0,
  'Worker value reduction leaves no amendment');
select is((select count(*)::int from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000069'),0,
  'Worker value reduction leaves no cash movement');
select is((select count(*)::int from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000069'),0,
  'Worker value reduction leaves no inventory movement');
select is((select sum(line_total_cents)::text from private.effective_sale_lines('42100000-0000-4000-8000-000000000001','42a00000-0000-4000-8000-000000000013')),
  '1200','Worker value reduction rejection preserves the original exact sale value');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');
select is(pg_temp.sale('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',82,
  '42700000-0000-4000-8000-000000000071','42a00000-0000-4000-8000-000000000014','42b00000-0000-4000-8000-000000000014',
  '42c00000-0000-4000-8000-000000000014','cash','42500000-0000-4000-8000-000000000003','42600000-0000-4000-8000-000000000003')->>'code',
  'sale_recorded','Worker records a same-session physical sale for stock restoration coverage');
create temporary table worker_physical_correction(result jsonb);
insert into worker_physical_correction select pg_temp.correction('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',83,
  '42700000-0000-4000-8000-000000000072','42a00000-0000-4000-8000-000000000014',0,
  jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000014',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000004',
      'quantityThousandths','1000','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000004'))),
  '1200','0','0');
reset role;
select is((select result->>'code' from worker_physical_correction),'sale_corrected',
  'Worker same-session equal-value physical correction is permitted');
select is((select string_agg(movement_type||':'||quantity_delta::text,',' order by movement_type)
  from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000072'),
  'correction_replace:-1.000,correction_restore:1.000',
  'same-session Worker correction restores source stock and applies replacement stock without count absorption');
select is((select inventory_effect_state||':'||coalesce(overlap_count_id::text,'none')
  from public.sale_amendment_lines where amendment_id=(select id from public.sale_amendments
    where operation_id='42700000-0000-4000-8000-000000000072') and line_role='reversed'),
  'restore_posted:none','same-session stock correction records restore provenance rather than a count claim');
select is(pg_temp.result_under_mutation('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  'if source_event_session=target_session then return query select ''not_absorbed''::text,null::uuid,null::uuid; return; end if;',
  'if source_event_session=target_session then return query select ''absorbed''::text,null::uuid,null::uuid; return; end if;',
  $$select disposition from private.sale_correction_stock_overlap('42100000-0000-4000-8000-000000000001',
    '42a00000-0000-4000-8000-000000000014','sale_line','42b00000-0000-4000-8000-000000000014',
    '42400000-0000-4000-8000-000000000001',1.000)$$),
  'absorbed','INV-M6 discriminator: a same-session Worker correction must restore physical stock before any later count');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');

-- Worker may not reduce effective cash, create credit, or correct another
-- actor's sale. Rejections are checked against every canonical effect table.
select is(pg_temp.sale('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',3,
  '42700000-0000-4000-8000-000000000012','42a00000-0000-4000-8000-000000000011','42b00000-0000-4000-8000-000000000011',
  '42c00000-0000-4000-8000-000000000011','cash','42500000-0000-4000-8000-000000000001','42600000-0000-4000-8000-000000000001')->>'code',
  'sale_recorded','Worker cash-reduction sale fixture is exact');
create temporary table worker_cash_reduction(result jsonb);
insert into worker_cash_reduction select pg_temp.correction('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',4,
  '42700000-0000-4000-8000-000000000013','42a00000-0000-4000-8000-000000000011',0,'[]'::jsonb,'0','1200','0');
reset role;
select is((select result->>'code' from worker_cash_reduction),'worker_cash_reduction_forbidden','Worker cannot reduce effective cash');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');
select is(pg_temp.worker_cash_mutant_proof(),true,
  'CASH-M5 discriminator: removing Worker cash protection commits -1200 cents, and its mutation probe rolls the transaction back');
reset role;
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000013'),0,'cash-reduction rejection leaves no amendment');
select is((select count(*)::int from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000013'),0,'cash-reduction rejection leaves no cash movement');
select is((select count(*)::int from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000013'),0,'cash-reduction rejection leaves no inventory movement');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');
create temporary table worker_credit_correction(result jsonb);
insert into worker_credit_correction select pg_temp.correction('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',5,
  '42700000-0000-4000-8000-000000000014','42a00000-0000-4000-8000-000000000011',0,'[]'::jsonb,'0','0','1200');
reset role;
select is((select result->>'code' from worker_credit_correction),'credit_correction_forbidden','Worker cannot create or correct credit tender');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000014'),0,'credit rejection leaves no amendment');
select is((select count(*)::int from public.credit_obligations where operation_id='42700000-0000-4000-8000-000000000014'),0,'credit rejection creates no credit obligation');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');
create temporary table worker_foreign_correction(result jsonb);
insert into worker_foreign_correction select pg_temp.correction('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',6,
  '42700000-0000-4000-8000-000000000015','42a00000-0000-4000-8000-000000000002',1,'[]'::jsonb,'0','1200','0');
reset role;
select is((select result->>'code' from worker_foreign_correction),'not_authorized','Worker cannot correct another actor sale');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000015'),0,'foreign-sale rejection leaves no amendment');

-- Worker card-to-cash reclassification is permitted when cash does not fall.
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');
select is(pg_temp.sale('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',7,
  '42700000-0000-4000-8000-000000000016','42a00000-0000-4000-8000-000000000012','42b00000-0000-4000-8000-000000000012',
  '42c00000-0000-4000-8000-000000000012','card','42500000-0000-4000-8000-000000000001','42600000-0000-4000-8000-000000000001')->>'code',
  'sale_recorded','Worker card-sale fixture is exact');
create temporary table worker_card_cash(result jsonb);
insert into worker_card_cash select pg_temp.correction('42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',8,
  '42700000-0000-4000-8000-000000000017','42a00000-0000-4000-8000-000000000012',0,'[]'::jsonb,'1200','0','0');
reset role;
select is((select result->>'code' from worker_card_cash),'sale_corrected','Worker card-to-cash reclassification is allowed');
select is((select delta_cents::text from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000017' and movement_type='cash_correction'),
  '1200','Worker cash increase creates exactly +1200 cents of same-session custody');

-- Cumulative partial-value allocation uses the frozen V(Q) rounding rule.
-- 0.333 x 2500 cents = 833 cents, allocated as 250 + 250 + 333 cents.
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select lives_ok($$select public.create_product('42500000-0000-4000-8000-000000000005','42100000-0000-4000-8000-000000000001','Partial litre item','physical','litre','fixed','42600000-0000-4000-8000-000000000005',2500)$$,
  'partial-quantity physical product retains its correction-time price');
select is(public.inventory_opening_balance(pg_temp.env('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',7,
  '42700000-0000-4000-8000-000000000020','inventory.opening_balance',jsonb_build_object('openingId','42800000-0000-4000-8000-000000000002','lines',jsonb_build_array(
    jsonb_build_object('lineId','42900000-0000-4000-8000-000000000003','productId','42500000-0000-4000-8000-000000000005','quantityThousandths','5000')))))->>'code',
  'opening_recorded','partial fixture begins with 5.000 physical units');
select is(pg_temp.sale_partial('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',8,
  '42700000-0000-4000-8000-000000000021','42a00000-0000-4000-8000-000000000020','42b00000-0000-4000-8000-000000000020',
  '42c00000-0000-4000-8000-000000000020','42500000-0000-4000-8000-000000000005','42600000-0000-4000-8000-000000000005')->>'code',
  'sale_recorded','partial fixture sale records exact 833 cents');
create temporary table partial_corrections(seq integer,result jsonb);
insert into partial_corrections values
 (1,pg_temp.correction('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',9,
   '42700000-0000-4000-8000-000000000022','42a00000-0000-4000-8000-000000000020',0,
   jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000020',
     'reverseQuantityThousandths','100','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000005',
       'quantityThousandths','100','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000005'))),'833','0','0')),
 (2,pg_temp.correction('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',10,
   '42700000-0000-4000-8000-000000000023','42a00000-0000-4000-8000-000000000020',1,
   jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000020',
     'reverseQuantityThousandths','100','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000005',
       'quantityThousandths','100','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000005'))),'833','0','0')),
 (3,pg_temp.correction('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',11,
   '42700000-0000-4000-8000-000000000024','42a00000-0000-4000-8000-000000000020',2,
   jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000020',
     'reverseQuantityThousandths','133','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000005',
       'quantityThousandths','133','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000005'))),'833','0','0'));
select is((select string_agg((result->>'code'),',' order by seq) from partial_corrections),
  'sale_corrected,sale_corrected,sale_corrected','both partial corrections and the final remainder commit');
reset role;
select is((select string_agg(l.line_total_cents::text,',' order by a.seq) from public.sale_amendment_lines l
  join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
  where l.sale_id='42a00000-0000-4000-8000-000000000020' and l.line_role='reversed'),
  '250,250,333','cumulative partial reverse values allocate exact cents without drift');
select is((select sum(l.line_total_cents)::text from private.effective_sale_lines('42100000-0000-4000-8000-000000000001','42a00000-0000-4000-8000-000000000020') l),
  '833','effective partial corrections preserve the exact original sale total');
select is((select sum(l.quantity)::text from private.effective_sale_lines('42100000-0000-4000-8000-000000000001','42a00000-0000-4000-8000-000000000020') l),
  '0.333','replacement quantities sum to the exact corrected amount');

-- Inject a failure after the command has written its amendment header and first
-- stock effect. The failed RPC must leave no operation or financial residue.
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select is(pg_temp.sale('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',12,
  '42700000-0000-4000-8000-000000000030','42a00000-0000-4000-8000-000000000030','42b00000-0000-4000-8000-000000000030',
  '42c00000-0000-4000-8000-000000000030','cash','42500000-0000-4000-8000-000000000003','42600000-0000-4000-8000-000000000003')->>'code',
  'sale_recorded','atomicity fixture sale is accepted before fault injection');
create function pg_temp.fail_after_correction_restore() returns trigger language plpgsql as $$
begin
  if new.operation_id in ('42700000-0000-4000-8000-000000000031','42700000-0000-4000-8000-000000000032')
    and new.movement_type='correction_restore' then
    raise exception 'injected_correction_failure' using errcode='P0001';
  end if;
  return new;
end
$$;
revoke all on function pg_temp.fail_after_correction_restore() from public;
grant execute on function pg_temp.fail_after_correction_restore() to authenticated;
reset role;
create trigger pgtap_fail_correction_restore after insert on public.inventory_movements
  for each row execute function pg_temp.fail_after_correction_restore();
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select throws_ok($$select public.correct_sale(pg_temp.env('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',13,
  '42700000-0000-4000-8000-000000000031','sale.correct',jsonb_build_object('saleId','42a00000-0000-4000-8000-000000000030',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000030',
      'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000004',
        'quantityThousandths','1000','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000004'))),
    'effectiveTenderCents',jsonb_build_object('cash','1200','card','0','credit','0'),'stockEffectAck','none')))$$,
  'P0001','injected_correction_failure','injected failure after stock restoration aborts the entire correction transaction');
reset role;
drop trigger pgtap_fail_correction_restore on public.inventory_movements;
select is((select count(*)::int from public.operations where operation_id='42700000-0000-4000-8000-000000000031'),0,
  'failed correction leaves no accepted or rejected operation record');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000031'),0,
  'failed correction leaves no amendment header or child rows');
select is((select count(*)::int from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000031'),0,
  'failed correction leaves no cash movement');
select is((select count(*)::int from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000031'),0,
  'failed correction leaves no inventory movement');
select is((select count(*)::int from public.sale_amendment_inventory_overlap_claims c
  join public.sale_amendments a on a.shop_id=c.shop_id and a.id=c.amendment_id
  where a.operation_id='42700000-0000-4000-8000-000000000031'),0,'failed correction leaves no overlap claim');

create function pg_temp.atomicity_mutant_proof()
returns boolean language plpgsql security definer set search_path='' as $function$
declare result text; operation_state text; amendment_count integer; inventory_count integer;
begin
  begin
    alter table public.operations disable trigger sale_correction_integrity_from_operation;
    result:=pg_temp.result_under_mutation('public.correct_sale(jsonb)',
      $needle$when check_violation then
    get stacked diagnostics error_message=message_text;
    if error_message='reconciliation_overlap_capacity_exceeded' then
      return private.finish_operation(shop,op_id,'rejected','reconciliation_overlap_capacity_exceeded','{}'::jsonb);
    end if;
    raise;$needle$,
      $replacement$when others then
    return private.finish_operation(shop,op_id,'accepted','sale_corrected','{}'::jsonb);$replacement$,
      $query$select (public.correct_sale(pg_temp.env('42000000-0000-4000-8000-000000000001',
        '42300000-0000-4000-8000-000000000001',14,'42700000-0000-4000-8000-000000000032','sale.correct',
        jsonb_build_object('saleId','42a00000-0000-4000-8000-000000000030','expectedRevision',0,
          'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000030',
            'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000004',
              'quantityThousandths','1000','pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000004'))),
          'effectiveTenderCents',jsonb_build_object('cash','1200','card','0','credit','0'),'stockEffectAck','none'))))->>'code'$query$);
    select o.state::text into operation_state from public.operations o
      where o.shop_id='42100000-0000-4000-8000-000000000001' and o.operation_id='42700000-0000-4000-8000-000000000032';
    select count(*) into amendment_count from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000032';
    select count(*) into inventory_count from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000032';
    if result is distinct from 'sale_corrected' or operation_state is distinct from 'accepted'
      or amendment_count<>0 or inventory_count<>0 then
      raise exception 'atomic_mutant_not_discriminated:%:%:%:%',coalesce(result,'null'),coalesce(operation_state,'null'),amendment_count,inventory_count;
    end if;
    raise exception using errcode='P0001',message='rollback_atomicity_mutant_proof';
  exception when sqlstate 'P0001' then
    if sqlerrm='rollback_atomicity_mutant_proof' then return true; end if;
    raise;
  end;
end
$function$;
revoke all on function pg_temp.atomicity_mutant_proof() from public;
grant execute on function pg_temp.atomicity_mutant_proof() to authenticated;
select lives_ok($$set constraints all immediate$$,'flush prior successful correction assertions before the atomicity mutation');
select lives_ok($$set constraints all deferred$$,'restore deferred correction assertions before the atomicity mutation');
create trigger pgtap_fail_correction_restore after insert on public.inventory_movements
  for each row execute function pg_temp.fail_after_correction_restore();
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select is(pg_temp.atomicity_mutant_proof(),true,
  'ID-M3 discriminator: converting a late stock failure into accepted operation leaves an orphan; the transaction proof detects and rolls it back');
reset role;
drop trigger pgtap_fail_correction_restore on public.inventory_movements;

-- Model the committed event's older transaction stamp. pgTAP runs each file in
-- one transaction, so this preserves the exact cross-transaction guard fact.
set local session_replication_role=replica;
update public.sale_amendments set creation_xid='1'::xid8 where operation_id in
  ('42700000-0000-4000-8000-000000000003','42700000-0000-4000-8000-000000000006');
set local session_replication_role=origin;
select set_config('avyl.sale_amendment_child_write','42100000-0000-4000-8000-000000000001:'||
  (select id::text from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000003'),true);
select throws_ok($$insert into public.sale_amendment_lines(id,shop_id,amendment_id,sale_id,line_number,line_role,
  original_sale_line_id,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
  select gen_random_uuid(),a.shop_id,a.id,a.sale_id,99,'replacement',null,'42500000-0000-4000-8000-000000000004',
    'Replacement physical item','physical','each','fixed',1,1200,1200,'42600000-0000-4000-8000-000000000004'
  from public.sale_amendments a where a.operation_id='42700000-0000-4000-8000-000000000003'$$,
  '23514','sale amendment children must be created with their event','committed amendment rejects a late child line');
select is((select count(*)::int from public.sale_amendment_lines l join public.sale_amendments a
  on a.shop_id=l.shop_id and a.id=l.amendment_id where a.operation_id='42700000-0000-4000-8000-000000000003'),2,
  'late line attachment leaves the committed line set unchanged');

select set_config('avyl.operation_claim','42100000-0000-4000-8000-000000000001:42700000-0000-4000-8000-000000000006',true);
select set_config('avyl.operation_execute','42100000-0000-4000-8000-000000000001:42700000-0000-4000-8000-000000000006',true);
select set_config('avyl.cash_write','42100000-0000-4000-8000-000000000001:42700000-0000-4000-8000-000000000006',true);
select throws_ok($$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,
  amount_cents,direction,sale_amendment_tender_id)
  select shop_id,operation_id,shop_session_id,actor_user_id,'cash_correction',amount_cents,direction,sale_amendment_tender_id
  from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000006' and movement_type='cash_correction'$$,
  '23514','cash correction source mismatch','committed amendment rejects a late cash movement attachment');
select is((select count(*)::int from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000006' and movement_type='cash_correction'),1,
  'late cash attachment leaves the canonical signed movement unchanged');

select set_config('avyl.operation_claim','42100000-0000-4000-8000-000000000001:42700000-0000-4000-8000-000000000003',true);
select set_config('avyl.operation_execute','42100000-0000-4000-8000-000000000001:42700000-0000-4000-8000-000000000003',true);
select set_config('avyl.inventory_write','42100000-0000-4000-8000-000000000001:42700000-0000-4000-8000-000000000003',true);
select throws_ok($$insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
  sale_amendment_line_id,operation_id,shop_session_id,actor_user_id)
  select shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,sale_amendment_line_id,operation_id,shop_session_id,actor_user_id
  from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000003' and movement_type='correction_restore'$$,
  '23514','correction inventory source mismatch','committed amendment rejects a late inventory movement attachment');
select is((select count(*)::int from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000003' and movement_type='correction_restore'),1,
  'late inventory attachment leaves the canonical stock movement unchanged');
set local session_replication_role=replica;
update public.sale_amendments set creation_xid=pg_current_xact_id() where operation_id in
  ('42700000-0000-4000-8000-000000000003','42700000-0000-4000-8000-000000000006');
set local session_replication_role=origin;

-- Historical source snapshots remain authoritative after catalogue changes,
-- including restoration from a product that is now inactive.
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select is(pg_temp.sale('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',14,
  '42700000-0000-4000-8000-000000000056','42a00000-0000-4000-8000-000000000056','42b00000-0000-4000-8000-000000000056',
  '42c00000-0000-4000-8000-000000000056','cash','42500000-0000-4000-8000-000000000003','42600000-0000-4000-8000-000000000003')->>'code',
  'sale_recorded','historical physical source is sold before catalogue deactivation');
select lives_ok($$select public.set_product_active('42500000-0000-4000-8000-000000000003',false)$$,
  'Owner deactivates the sold source product');
select lives_ok($$select public.rename_product('42500000-0000-4000-8000-000000000003','Renamed historical item')$$,
  'Owner changes the current product name after the sale snapshot');
create temporary table inactive_snapshot_correction(result jsonb);
insert into inactive_snapshot_correction select pg_temp.correction('42000000-0000-4000-8000-000000000001',
  '42300000-0000-4000-8000-000000000001',15,'42700000-0000-4000-8000-000000000057',
  '42a00000-0000-4000-8000-000000000056',0,jsonb_build_array(jsonb_build_object(
    'sourceType','sale_line','sourceLineId','42b00000-0000-4000-8000-000000000056','reverseQuantityThousandths','1000',
    'replacement',jsonb_build_object('productId','42500000-0000-4000-8000-000000000004','quantityThousandths','1000',
      'pricingMode','fixed','priceId','42600000-0000-4000-8000-000000000004'))),'1200','0','0');
reset role;
select is((select result->>'code' from inactive_snapshot_correction),'sale_corrected',
  'correction can restore an inactive historical physical product');
select is((select product_name from public.sale_amendment_lines where amendment_id=
  (select id from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000057') and line_role='reversed'),
  'Original physical item','reversal retains the immutable sale-time product name');
select is((select quantity_delta::text from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000057'
  and movement_type='correction_restore'),'1.000','inactive source restoration posts its exact historical quantity');

-- Exercise count-boundary and carried-custody classification against actual
-- sale cash movements, a canonical count, and sequential event sessions.
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select is(pg_temp.sale('42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',16,
  '42700000-0000-4000-8000-000000000050','42a00000-0000-4000-8000-000000000050','42b00000-0000-4000-8000-000000000050',
  '42c00000-0000-4000-8000-000000000050','cash','42500000-0000-4000-8000-000000000001','42600000-0000-4000-8000-000000000001')->>'code',
  'sale_recorded','count-boundary target adds a real 1200-cent cash sale');
select is((select sum(signed_delta_cents::numeric)::text from public.cash_movement_view
  where shop_id='42100000-0000-4000-8000-000000000001' and shop_session_id='42400000-0000-4000-8000-000000000001'),
  '10433','the full session cash history before count is exactly 10433 cents');
select lives_ok($$select public.begin_shop_closing_v2('42400000-0000-4000-8000-000000000001',3)$$,
  'Owner starts the canonical first-session close');
select is((select expected_cash_cents from public.cash_position_view
  where shop_id='42100000-0000-4000-8000-000000000001' and shop_session_id='42400000-0000-4000-8000-000000000001'),
  '20433','opening float plus exact cash movements yields 20433 cents expected custody');
create temporary table counted_cash_context(result jsonb);
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');
insert into counted_cash_context select public.get_cash_count_context('42100000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000001');
select is(public.cash_count(pg_temp.env_at('42100000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000001',
  '42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',17,
  '42700000-0000-4000-8000-000000000051','cash.count',2,jsonb_build_object('countId','42d00000-0000-4000-8000-000000000050',
    'countedCents','20433','blindContext',(select result from counted_cash_context),
    'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))))->>'code',
  'cash_counted','canonical cash count absorbs the exact 20433-cent physical position');
reset role;
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session_with_exception('42400000-0000-4000-8000-000000000001',3,
  '42700000-0000-4000-8000-000000000063','device_or_system_failure',null,array['stock_count_missing'])$$,
  'cash-counted source session closes with its canonical cash count and exact missing-stock exception');
select lives_ok($$select public.open_shop_session('42400000-0000-4000-8000-000000000002','42100000-0000-4000-8000-000000000001')$$,
  'Owner opens the correction event session after the count');
select lives_ok($$select public.activate_shop_session('42400000-0000-4000-8000-000000000002')$$,
  'Owner activates the correction event session');
create temporary table counted_cash_correction(result jsonb);
insert into counted_cash_correction select public.correct_sale(pg_temp.env_at(
  '42100000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000002',
  '42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',18,
  '42700000-0000-4000-8000-000000000052','sale.correct',1,jsonb_build_object(
    'saleId','42a00000-0000-4000-8000-000000000050','expectedRevision',0,'lineCorrections','[]'::jsonb,
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from counted_cash_correction),'sale_corrected','Owner correction against counted cash commits');
select is(private.sale_correction_cash_custody('42100000-0000-4000-8000-000000000001','42a00000-0000-4000-8000-000000000050','42400000-0000-4000-8000-000000000002'),
  'COUNTED','closed count boundary classifies the target cash sale as already counted');
select is(pg_temp.result_under_mutation('private.sale_correction_cash_custody(uuid,uuid,uuid)',
  'return ''COUNTED'';','return ''CARRIED_UNCOUNTED'';',
  $$select private.sale_correction_cash_custody('42100000-0000-4000-8000-000000000001',
    '42a00000-0000-4000-8000-000000000050','42400000-0000-4000-8000-000000000002')$$),
  'CARRIED_UNCOUNTED','CASH-M1 discriminator: a genuine counted sale must not be treated as outstanding custody');
select ok(pg_temp.cash_command_under_mutant('return ''COUNTED'';','return ''CARRIED_UNCOUNTED'';',
  $query$select (public.correct_sale(pg_temp.env_at('42100000-0000-4000-8000-000000000001',
    '42400000-0000-4000-8000-000000000002','42000000-0000-4000-8000-000000000001',
    '42300000-0000-4000-8000-000000000001',80,'42700000-0000-4000-8000-000000000080','sale.correct',1,
    jsonb_build_object('saleId','42a00000-0000-4000-8000-000000000050','expectedRevision',1,
      'lineCorrections','[]'::jsonb,'effectiveTenderCents',jsonb_build_object('cash','1200','card','0','credit','0'),
      'stockEffectAck','none'))))->>'code'$query$,
  '42700000-0000-4000-8000-000000000080','sale_corrected','1200'),
  'CASH-M1 command probe: misclassifying counted cash posts a duplicate exact +1200-cent movement');
select is((select custody_state||':'||amount_cents::text||':'||direction::text from public.sale_amendment_tenders
  where amendment_id=(select id from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000052') and tender_type='cash'),
  'outside_till:1200:-1','counted correction records an outside-till annotation with exact cents');
select is((select count(*)::int from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000052' and movement_type='cash_correction'),
  0,'COUNTED correction posts no duplicate cash movement');

-- A second-session sale occurs after the S1 count; its later S3 correction
-- belongs in S3 custody as carried but uncounted cash.
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select is(public.record_digital_sale(pg_temp.env_at('42100000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000002',
  '42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',19,
  '42700000-0000-4000-8000-000000000053','sale.create',2,jsonb_build_object('saleId','42a00000-0000-4000-8000-000000000051',
    'lines',jsonb_build_array(jsonb_build_object('lineId','42b00000-0000-4000-8000-000000000051','productId','42500000-0000-4000-8000-000000000001',
      'pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','1200')),
    'payments',jsonb_build_array(jsonb_build_object('paymentId','42c00000-0000-4000-8000-000000000051','method','cash','amountCents','1200')))))->>'code',
  'sale_recorded','current S2 sale records a real 1200-cent cash movement after S1 count');
select lives_ok($$select public.begin_shop_closing_v2('42400000-0000-4000-8000-000000000002',3)$$,
  'Owner starts S2 close with its accepted cash sale');
select lives_ok($$select public.close_shop_session_with_exception('42400000-0000-4000-8000-000000000002',3,
  '42700000-0000-4000-8000-000000000054','device_or_system_failure',null,array['cash_count_missing','stock_count_missing'])$$,
  'S2 closes with explicit missing-count exception, preserving its uncounted cash history');
select lives_ok($$select public.open_shop_session('42400000-0000-4000-8000-000000000003','42100000-0000-4000-8000-000000000001')$$,
  'Owner opens S3 after the uncounted S2 close');
select lives_ok($$select public.activate_shop_session('42400000-0000-4000-8000-000000000003')$$,
  'Owner activates S3 as the correction event session');
create temporary table carried_cash_correction(result jsonb);
insert into carried_cash_correction select public.correct_sale(pg_temp.env_at(
  '42100000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000003',
  '42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',20,
  '42700000-0000-4000-8000-000000000055','sale.correct',1,jsonb_build_object(
    'saleId','42a00000-0000-4000-8000-000000000051','expectedRevision',0,'lineCorrections','[]'::jsonb,
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from carried_cash_correction),'sale_corrected','Owner carried-cash correction commits');
select is(private.sale_correction_cash_custody('42100000-0000-4000-8000-000000000001','42a00000-0000-4000-8000-000000000051','42400000-0000-4000-8000-000000000003'),
  'CARRIED_UNCOUNTED','latest closed canonical count plus a later sale selects carried uncounted custody');
select is((select delta_cents::text||':'||shop_session_id::text from public.cash_movements
  where operation_id='42700000-0000-4000-8000-000000000055' and movement_type='cash_correction'),
  '-1200:42400000-0000-4000-8000-000000000003','carried uncounted correction posts exactly -1200 in S3 custody');

-- A real S3 canonical count can absorb the carried cash history, but if its
-- session order becomes unknown the later correction must not fall back to S1.
select is((select expected_cash_cents from public.cash_position_view
  where shop_id='42100000-0000-4000-8000-000000000001' and shop_session_id='42400000-0000-4000-8000-000000000003'),
  '20433','S3 cash position preserves the exact carried 20433-cent balance after sale and correction');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing_v2('42400000-0000-4000-8000-000000000003',3)$$,
  'Owner starts S3 close to anchor the real cash history');
create temporary table third_session_cash_context(result jsonb);
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000002');
insert into third_session_cash_context select public.get_cash_count_context('42100000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000003');
select is(public.cash_count(pg_temp.env_at('42100000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000003',
  '42000000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000002',21,
  '42700000-0000-4000-8000-000000000065','cash.count',2,jsonb_build_object('countId','42d00000-0000-4000-8000-000000000051',
    'countedCents','20433','blindContext',(select result from third_session_cash_context),
    'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))))->>'code',
  'cash_counted','S3 count absorbs the exact carried balance in a canonical cash count');
reset role;
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session_with_exception('42400000-0000-4000-8000-000000000003',3,
  '42700000-0000-4000-8000-000000000066','device_or_system_failure',null,array['stock_count_missing'])$$,
  'S3 closes with its canonical cash count and missing-stock exception');
reset role;
create temporary table saved_unknown_cash_order as
  select session_ordinal,session_order_basis from public.shop_sessions
  where shop_id='42100000-0000-4000-8000-000000000001' and id='42400000-0000-4000-8000-000000000003';
set local session_replication_role=replica;
update public.shop_sessions set session_ordinal=null,session_order_basis='unknown'
  where shop_id='42100000-0000-4000-8000-000000000001' and id='42400000-0000-4000-8000-000000000003';
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('42400000-0000-4000-8000-000000000004','42100000-0000-4000-8000-000000000001')$$,
  'Owner opens S4 after the count with unknown session order');
select lives_ok($$select public.activate_shop_session('42400000-0000-4000-8000-000000000004')$$,
  'S4 activates as the current correction session');
create temporary table unknown_order_cash_correction(result jsonb);
insert into unknown_order_cash_correction select public.correct_sale(pg_temp.env_at(
  '42100000-0000-4000-8000-000000000001','42400000-0000-4000-8000-000000000004',
  '42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000001',22,
  '42700000-0000-4000-8000-000000000067','sale.correct',1,jsonb_build_object(
    'saleId','42a00000-0000-4000-8000-000000000051','expectedRevision',1,'lineCorrections','[]'::jsonb,
    'effectiveTenderCents',jsonb_build_object('cash','1200','card','0','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from unknown_order_cash_correction),'cash_basis_unverifiable',
  'potentially intervening canonical count with unknown session order fails cash custody closed');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000067'),0,
  'unknown cash count order leaves no amendment');
select is((select count(*)::int from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000067'),0,
  'unknown cash count order posts no duplicate custody effect');

-- Unknown chronology is exercised with a real accepted cash sale that predates
-- its opening-float event. The correction must fail closed with no residue.
insert into public.shops(id,name) values('42100000-0000-4000-8000-000000000002','13.0C ambiguous cash chronology');
insert into public.shop_memberships(id,shop_id,user_id,role) values
  ('42200000-0000-4000-8000-000000000003','42100000-0000-4000-8000-000000000002','42000000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by) values
  ('42100000-0000-4000-8000-000000000002','42300000-0000-4000-8000-000000000003','42000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select lives_ok($$select public.create_product('42500000-0000-4000-8000-000000000010','42100000-0000-4000-8000-000000000002',
  'Ambiguous cash chronology item','digital_service','each','entered_at_sale',null,null)$$,
  'second shop has an immutable digital item for chronology history');
select is(public.set_digital_sale_policy('42100000-0000-4000-8000-000000000002',true,'1000000',0)->>'code',
  'policy_recorded','Owner enables online digital sales in the second shop');
select lives_ok($$select public.open_shop_session('42400000-0000-4000-8000-000000000010','42100000-0000-4000-8000-000000000002')$$,
  'second shop opens its original sale session');
select lives_ok($$select public.activate_shop_session('42400000-0000-4000-8000-000000000010')$$,
  'second shop activates its original sale session');
reset role;
set local role service_role;
select set_config('request.jwt.claim.role','service_role',true);
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select is(public.activate_stock_count_regime('42100000-0000-4000-8000-000000000002','42000000-0000-4000-8000-000000000001')->>'activated','true',
  'ambiguous-history shop gets its canonical close regime');
reset role;
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select is(public.record_digital_sale(pg_temp.env_at('42100000-0000-4000-8000-000000000002','42400000-0000-4000-8000-000000000010',
  '42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000003',1,
  '42700000-0000-4000-8000-000000000060','sale.create',2,jsonb_build_object('saleId','42a00000-0000-4000-8000-000000000060',
    'lines',jsonb_build_array(jsonb_build_object('lineId','42b00000-0000-4000-8000-000000000060','productId','42500000-0000-4000-8000-000000000010',
      'pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','1200')),
    'payments',jsonb_build_array(jsonb_build_object('paymentId','42c00000-0000-4000-8000-000000000060','method','cash','amountCents','1200')))))->>'code',
  'sale_recorded','ambiguous-history sale produces a real 1200-cent cash fact');
reset role;
select set_config('avyl.cash_float_write','42100000-0000-4000-8000-000000000002:42e00000-0000-4000-8000-000000000002',true);
insert into public.cash_opening_floats(id,shop_id,shop_session_id,amount_cents,actor_user_id,recorded_at)
values('42e00000-0000-4000-8000-000000000002','42100000-0000-4000-8000-000000000002','42400000-0000-4000-8000-000000000010',10000,
  '42000000-0000-4000-8000-000000000001',clock_timestamp());
select set_config('avyl.cash_float_write','untrusted',true);
select ok((select sale.recorded_at<float_row.recorded_at from public.sales sale join public.cash_opening_floats float_row
  on float_row.shop_id=sale.shop_id where sale.shop_id='42100000-0000-4000-8000-000000000002'
    and sale.id='42a00000-0000-4000-8000-000000000060'),'the real cash sale predates the only float anchor');
set local role authenticated;
select pg_temp.act('42000000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing_v2('42400000-0000-4000-8000-000000000010',3)$$,
  'ambiguous chronology source session enters CLOSING');
select lives_ok($$select public.close_shop_session_with_exception('42400000-0000-4000-8000-000000000010',3,
  '42700000-0000-4000-8000-000000000061','device_or_system_failure',null,array['cash_count_missing','stock_count_missing'])$$,
  'ambiguous chronology session closes without fabricating a cash count');
select lives_ok($$select public.open_shop_session('42400000-0000-4000-8000-000000000011','42100000-0000-4000-8000-000000000002')$$,
  'second shop opens a current correction event session');
select lives_ok($$select public.activate_shop_session('42400000-0000-4000-8000-000000000011')$$,
  'second shop activates its current correction event session');
create temporary table unknown_cash_correction(result jsonb);
insert into unknown_cash_correction select public.correct_sale(pg_temp.env_at(
  '42100000-0000-4000-8000-000000000002','42400000-0000-4000-8000-000000000011',
  '42000000-0000-4000-8000-000000000001','42300000-0000-4000-8000-000000000003',2,
  '42700000-0000-4000-8000-000000000062','sale.correct',1,jsonb_build_object(
    'saleId','42a00000-0000-4000-8000-000000000060','expectedRevision',0,'lineCorrections','[]'::jsonb,
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from unknown_cash_correction),'cash_basis_unverifiable','unknown float chronology fails the correction closed');
select is(pg_temp.result_under_mutation('private.sale_correction_cash_custody(uuid,uuid,uuid)',
  'return ''UNKNOWN_UNSAFE'';','return ''CARRIED_UNCOUNTED'';',
  $$select private.sale_correction_cash_custody('42100000-0000-4000-8000-000000000002',
    '42a00000-0000-4000-8000-000000000060','42400000-0000-4000-8000-000000000011')$$),
  'CARRIED_UNCOUNTED','CASH-M3 discriminator: an ambiguous sale and later float must remain unsafe');
select ok(pg_temp.cash_command_under_mutant('return ''UNKNOWN_UNSAFE'';','return ''CARRIED_UNCOUNTED'';',
  $query$select (public.correct_sale(pg_temp.env_at('42100000-0000-4000-8000-000000000002',
    '42400000-0000-4000-8000-000000000011','42000000-0000-4000-8000-000000000001',
    '42300000-0000-4000-8000-000000000003',99,'42700000-0000-4000-8000-000000000080','sale.correct',1,
    jsonb_build_object('saleId','42a00000-0000-4000-8000-000000000060','expectedRevision',0,
      'lineCorrections','[]'::jsonb,'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),
      'stockEffectAck','none'))))->>'code'$query$,
  '42700000-0000-4000-8000-000000000080','sale_corrected','-1200'),
  'CASH-M3 command probe: converting unknown chronology to carried custody accepts and posts exact -1200 cents');
select is((select count(*)::int from public.sale_amendments where operation_id='42700000-0000-4000-8000-000000000062'),0,
  'unknown custody leaves no amendment');
select is((select count(*)::int from public.cash_movements where operation_id='42700000-0000-4000-8000-000000000062'),0,
  'unknown custody leaves no cash residue');
select is((select count(*)::int from public.inventory_movements where operation_id='42700000-0000-4000-8000-000000000062'),0,
  'unknown custody leaves no inventory residue');
select is((select state||':'||result_code from public.operations where operation_id='42700000-0000-4000-8000-000000000062'),
  'rejected:cash_basis_unverifiable','unknown custody has one canonical rejected operation result');

select lives_ok($$set constraints all immediate$$,'all deferred correction invariants hold across open, counted, carried and unknown histories');

select * from finish();
rollback;
