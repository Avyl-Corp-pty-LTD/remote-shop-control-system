begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('42200000-0000-4000-8000-000000000001','authenticated','authenticated','13c-overlap-owner@example.test','',now(),'{}','{}'),
 ('42200000-0000-4000-8000-000000000002','authenticated','authenticated','13c-overlap-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('42210000-0000-4000-8000-000000000001','13.0C stock overlap fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('42220000-0000-4000-8000-000000000001','42210000-0000-4000-8000-000000000001','42200000-0000-4000-8000-000000000001','owner'),
 ('42220000-0000-4000-8000-000000000002','42210000-0000-4000-8000-000000000001','42200000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('42210000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001','42200000-0000-4000-8000-000000000001'),
 ('42210000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000002','42200000-0000-4000-8000-000000000002');

create function pg_temp.act(target_actor uuid) returns void language sql as $$
 select set_config('request.jwt.claim.sub',target_actor::text,true);
 select set_config('request.jwt.claims',jsonb_build_object('sub',target_actor,'role','authenticated','aud','authenticated')::text,true)
$$;
create function pg_temp.env(target_session uuid,target_actor uuid,target_device uuid,target_seq bigint,
  target_operation uuid,target_type text,target_payload jsonb,target_version integer default 1)
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',target_operation,'operationType',target_type,
   'payloadVersion',target_version,'shopId','42210000-0000-4000-8000-000000000001','actorId',target_actor,
   'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='42210000-0000-4000-8000-000000000001' and m.user_id=target_actor),
   'deviceId',target_device,'localSequence',target_seq,'shopSessionId',target_session,
   'clientCreatedAt','2026-10-17T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',target_payload)
$$;
create function pg_temp.sale(target_actor uuid,target_device uuid,target_seq bigint,target_operation uuid,target_sale uuid,
  target_line uuid,target_payment uuid,target_product uuid,target_price uuid)
returns jsonb language plpgsql as $$
declare envelope jsonb;
begin
 envelope:=pg_temp.env('42240000-0000-4000-8000-000000000001',target_actor,target_device,target_seq,
  target_operation,'sale.create',jsonb_build_object('saleId',target_sale,
   'payments',jsonb_build_array(jsonb_build_object('paymentId',target_payment,'method','card','amountCents','1200','terminalApproved',true)),
   'lines',jsonb_build_array(jsonb_build_object('lineId',target_line,'productId',target_product,'pricingMode','fixed',
     'quantityThousandths','1000','priceId',target_price,'expectedLineTotalCents','1200'))),2);
 if exists(select 1 from public.products p where p.shop_id='42210000-0000-4000-8000-000000000001'
      and p.id=target_product and p.kind='digital_service') then
   return public.record_digital_sale(envelope);
 end if;
 return public.create_sale(envelope);
end
$$;
create function pg_temp.result_under_mutations(target_name text,needles text[],replacements text[],query text)
returns text language plpgsql security definer set search_path='' as $function$
declare signature regprocedure; source text; mutant text; prior text; result text; idx integer;
begin
  if cardinality(needles) is distinct from cardinality(replacements) then raise exception 'test_mutation_spec_mismatch'; end if;
  signature:=pg_catalog.to_regprocedure(target_name);
  source:=pg_catalog.pg_get_functiondef(signature); mutant:=source;
  for idx in 1..cardinality(needles) loop
    prior:=mutant;
    mutant:=pg_catalog.replace(mutant,needles[idx],replacements[idx]);
    if mutant=prior then raise exception 'test_stock_mutation_needle_not_found:%',target_name; end if;
  end loop;
  execute mutant;
  begin execute query into result;
  exception when others then execute source; raise;
  end;
  execute source;
  return result;
end
$function$;
create function pg_temp.same_session_mutant_probe(query text,target_operation uuid)
returns text language plpgsql security definer set search_path='' as $function$
declare source text; mutant text; result text; restored integer;
begin
  source:=pg_catalog.pg_get_functiondef('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure);
  mutant:=pg_catalog.replace(source,'cs.session_ordinal>=source_session.session_ordinal',
    'cs.session_ordinal>source_session.session_ordinal');
  if mutant=source then raise exception 'test_same_session_selector_mutation_needle_not_found'; end if;
  execute mutant;
  begin
    execute query into result;
    select count(*)::integer into restored from public.inventory_movements
      where operation_id=target_operation and movement_type='correction_restore';
    if result is distinct from 'sale_corrected' or restored is distinct from 1 then
      raise exception 'same_session_mutant_not_discriminated:%:%',coalesce(result,'null'),restored;
    end if;
    raise exception using errcode='P0001',message='rollback_same_session_mutant_probe';
  exception when sqlstate 'P0001' then
    if sqlerrm='rollback_same_session_mutant_probe' then
      execute source;
      return result||':'||restored::text;
    end if;
    execute source;
    raise;
  end;
end
$function$;
create function pg_temp.multi_count_mutant_probe(query text,target_operation uuid)
returns text language plpgsql security definer set search_path='' as $function$
declare source text; mutant text; result text; restored integer;
begin
  source:=pg_catalog.pg_get_functiondef('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure);
  mutant:=pg_catalog.replace(source,
    E'order by c.shop_count_ordinal desc,c.recorded_at desc,c.id desc\n  loop',
    E'order by c.shop_count_ordinal desc,c.recorded_at desc,c.id desc\n    limit 1\n  loop');
  if mutant=source then raise exception 'test_multi_count_latest_only_mutation_needle_not_found'; end if;
  execute mutant;
  begin
    execute query into result;
    select count(*)::integer into restored from public.inventory_movements
      where operation_id=target_operation and movement_type='correction_restore';
    if result is distinct from 'sale_corrected' or restored is distinct from 1 then
      raise exception 'multi_count_mutant_not_discriminated:%:%',coalesce(result,'null'),restored;
    end if;
    raise exception using errcode='P0001',message='rollback_multi_count_mutant_probe';
  exception when sqlstate 'P0001' then
    if sqlerrm='rollback_multi_count_mutant_probe' then
      execute source;
      return result||':'||restored::text;
    end if;
    execute source;
    raise;
  end;
end
$function$;
create function pg_temp.capacity_mutant_result(query text)
returns text language plpgsql security definer set search_path='' as $function$
declare overlap_source text; overlap_mutant text; guard_source text; guard_mutant text; result text; claim_total numeric;
begin
  overlap_source:=pg_catalog.pg_get_functiondef('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure);
  overlap_mutant:=pg_catalog.replace(overlap_source,'available:=decision.approved_delta::numeric-claimed;',
    'available:=decision.approved_delta::numeric;');
  if overlap_mutant=overlap_source then raise exception 'test_capacity_selector_mutation_needle_not_found'; end if;
  guard_source:=pg_catalog.pg_get_functiondef('private.guard_sale_amendment_overlap_claim()'::regprocedure);
  guard_mutant:=pg_catalog.replace(guard_source,
    $needle$if claimed+new.quantity>decision_row.approved_delta then
    raise exception 'reconciliation_overlap_capacity_exceeded' using errcode='23514';
  end if;$needle$,
    $replacement$if false then
    raise exception 'reconciliation_overlap_capacity_exceeded' using errcode='23514';
  end if;$replacement$);
  if guard_mutant=guard_source then raise exception 'test_capacity_guard_mutation_needle_not_found'; end if;
  begin
    execute overlap_mutant; execute guard_mutant;
    execute query into result;
    select coalesce(sum(c.quantity),0) into claim_total from public.sale_amendment_inventory_overlap_claims c
      where c.shop_id='42210000-0000-4000-8000-000000000001' and c.count_id='422e0000-0000-4000-8000-000000000001'
        and c.product_id='42250000-0000-4000-8000-000000000001';
    if result is distinct from 'sale_corrected' or claim_total is distinct from 2.000 then
      raise exception 'capacity_mutant_not_discriminated:%:%',coalesce(result,'null'),claim_total;
    end if;
    raise exception using errcode='P0001',message='rollback_capacity_mutant_proof';
  exception when sqlstate 'P0001' then
    if sqlerrm='rollback_capacity_mutant_proof' then return result; end if;
    raise;
  end;
end
$function$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;

set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select is(public.set_digital_sale_policy('42210000-0000-4000-8000-000000000001',true,'1000000',0)->>'code',
  'policy_recorded','Owner explicitly enables the online digital-sale test policy');
select lives_ok($$select public.open_shop_session('42240000-0000-4000-8000-000000000001','42210000-0000-4000-8000-000000000001')$$,
 'Owner opens source event session S1');
select lives_ok($$select public.activate_shop_session('42240000-0000-4000-8000-000000000001')$$,'S1 activates');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000001','42210000-0000-4000-8000-000000000001',
 'Overlap source item','physical','each','fixed','42260000-0000-4000-8000-000000000001',1200)$$,'source physical product is created');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000002','42210000-0000-4000-8000-000000000001',
 'Overlap replacement item','digital_service','each','fixed','42260000-0000-4000-8000-000000000002',1200)$$,'replacement product is digital');
select lives_ok($$select public.inventory_opening_balance(pg_temp.env('42240000-0000-4000-8000-000000000001',
 '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',1,
 '42270000-0000-4000-8000-000000000001','inventory.opening_balance',jsonb_build_object('openingId','42280000-0000-4000-8000-000000000001',
 'lines',jsonb_build_array(jsonb_build_object('lineId','42290000-0000-4000-8000-000000000001',
 'productId','42250000-0000-4000-8000-000000000001','quantityThousandths','5000')))))$$,
 'S1 initializes exactly five physical units');
select is(pg_temp.sale('42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',2,
 '42270000-0000-4000-8000-000000000002','422a0000-0000-4000-8000-000000000001','422b0000-0000-4000-8000-000000000001',
 '422c0000-0000-4000-8000-000000000001','42250000-0000-4000-8000-000000000001','42260000-0000-4000-8000-000000000001')->>'code',
 'sale_recorded','Owner records the first exact 1200-cent sale movement');
select pg_temp.act('42200000-0000-4000-8000-000000000002');
select is(pg_temp.sale('42200000-0000-4000-8000-000000000002','42230000-0000-4000-8000-000000000002',1,
 '42270000-0000-4000-8000-000000000003','422a0000-0000-4000-8000-000000000002','422b0000-0000-4000-8000-000000000002',
 '422c0000-0000-4000-8000-000000000002','42250000-0000-4000-8000-000000000001','42260000-0000-4000-8000-000000000001')->>'code',
 'sale_recorded','Worker records a second exact 1200-cent sale movement');
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select is(pg_temp.sale('42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',50,
 '42270000-0000-4000-8000-000000000008','422a0000-0000-4000-8000-000000000003','422b0000-0000-4000-8000-000000000003',
 '422c0000-0000-4000-8000-000000000003','42250000-0000-4000-8000-000000000001','42260000-0000-4000-8000-000000000001')->>'code',
 'sale_recorded','Owner records a third sale for unknown-order count coverage');
select pg_temp.act('42200000-0000-4000-8000-000000000002');
select is(pg_temp.sale('42200000-0000-4000-8000-000000000002','42230000-0000-4000-8000-000000000002',2,
 '42270000-0000-4000-8000-000000000090','422a0000-0000-4000-8000-000000000004','422b0000-0000-4000-8000-000000000004',
 '422c0000-0000-4000-8000-000000000004','42250000-0000-4000-8000-000000000002','42260000-0000-4000-8000-000000000002')->>'code',
 'sale_recorded','Worker retains an uncorrected own digital sale for earlier-session authority coverage');
reset role;

set local role service_role;
select set_config('request.jwt.claim.role','service_role',true);
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select is(public.enable_closing_regime_activation('13c-stock-overlap-v1','42200000-0000-4000-8000-000000000001')->>'enabled','true',
 'trusted deployment enables canonical count and close evidence');
select is(public.activate_stock_count_regime('42210000-0000-4000-8000-000000000001','42200000-0000-4000-8000-000000000001')->>'activated','true',
 'shop activates the stock count regime');
reset role;

set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing_v2('42240000-0000-4000-8000-000000000001',3)$$,'S1 enters CLOSING');
select lives_ok($$select public.close_shop_session_with_exception('42240000-0000-4000-8000-000000000001',3,
 '422d0000-0000-4000-8000-000000000001','device_or_system_failure',null,array['cash_count_missing','stock_count_missing'])$$,
 'S1 closes with exact missing cash and stock evidence');
select lives_ok($$select public.open_shop_session('42240000-0000-4000-8000-000000000002','42210000-0000-4000-8000-000000000001')$$,'Owner opens count session S2');
select lives_ok($$select public.activate_shop_session('42240000-0000-4000-8000-000000000002')$$,'S2 activates');
select lives_ok($$select public.begin_shop_closing_v2('42240000-0000-4000-8000-000000000002',3)$$,'S2 enters blind stock count');
reset role;

set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000002');
create temporary table count_scope(result jsonb);
insert into count_scope select public.list_count_scope('42210000-0000-4000-8000-000000000001','42240000-0000-4000-8000-000000000002');
create temporary table count_result(result jsonb);
insert into count_result select public.stock_count_submit(pg_temp.env('42240000-0000-4000-8000-000000000002',
 '42200000-0000-4000-8000-000000000002','42230000-0000-4000-8000-000000000002',3,
 '42270000-0000-4000-8000-000000000004','stock.count_submit',jsonb_build_object(
   'countId','422e0000-0000-4000-8000-000000000001',
   'closingAttemptSeq',((select result->'blindContext' from count_scope)->>'closingAttemptSeq')::integer,
   'blindContext',(select result->'blindContext' from count_scope),'localUnsyncedPhysicalCount',0,
   'lines',(select jsonb_agg(jsonb_build_object('productId',p.value->>'productId','unitCode',p.value->>'unitCode',
      'entryMarker','entered','countedQuantityThousandths','3000') order by p.value->>'productId')
     from jsonb_array_elements((select result->'products' from count_scope)) p(value)
   ))));
select is((select result->>'code' from count_result),'stock_count_recorded','S2 records the canonical count with one positive source discrepancy');
reset role;
select is((select difference::text from public.stock_count_lines where shop_id='42210000-0000-4000-8000-000000000001'
  and count_id='422e0000-0000-4000-8000-000000000001' and product_id='42250000-0000-4000-8000-000000000001'),
  '1.000','count line proves exactly one physical unit above ledger expectation');
select is((select inventory_watermark_basis||':'||inventory_ledger_watermark::text from public.stock_counts
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000001'),
  'recorded:'||(select max(ledger_seq)::text from public.inventory_movements where shop_id='42210000-0000-4000-8000-000000000001' and ledger_seq_basis='recorded'),
  'count watermark captures recorded movements at the count boundary');

set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table reconciliation(result jsonb);
insert into reconciliation select public.stock_reconciliation_decide(pg_temp.env('42240000-0000-4000-8000-000000000002',
 '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',3,
 '42270000-0000-4000-8000-000000000005','stock.reconciliation_decide',jsonb_build_object(
  'decisionId','422f0000-0000-4000-8000-000000000001','countId','422e0000-0000-4000-8000-000000000001',
  'lines',jsonb_build_array(jsonb_build_object('decisionLineId','422f0000-0000-4000-8000-000000000002',
   'countLineProductId','42250000-0000-4000-8000-000000000001','decision','approve',
   'seenDifferenceThousandths','1000','reasonCode','count_confirmed')))));
select is((select result->>'code' from reconciliation),'reconciliation_decided','Owner reconciles the count in its own S2 event session');
reset role;
select is((select quantity_delta::text from public.inventory_movements where shop_id='42210000-0000-4000-8000-000000000001'
  and movement_type='count_adjustment' and reconciliation_line_id='422f0000-0000-4000-8000-000000000002'),
  '1.000','count reconciliation posts exactly one positive unit of canonical adjustment');

set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session_with_exception('42240000-0000-4000-8000-000000000002',3,
 '422d0000-0000-4000-8000-000000000002','device_or_system_failure',null,array['cash_count_missing'])$$,
 'S2 closes with its valid stock count and exact missing cash evidence');
select lives_ok($$select public.open_shop_session('42240000-0000-4000-8000-000000000003','42210000-0000-4000-8000-000000000001')$$,'Owner opens correction session S3');
select lives_ok($$select public.activate_shop_session('42240000-0000-4000-8000-000000000003')$$,'S3 activates');
reset role;
set constraints stock_count_scope_total_header_check,stock_count_scope_total_line_check,stock_count_scope_total_exclusion_check immediate;
set constraints stock_count_scope_total_header_check,stock_count_scope_total_line_check,stock_count_scope_total_exclusion_check deferred;

-- A legacy count without chronology cannot absorb a recorded movement, even
-- when the source product line and positive reconciliation still exist.
create temporary table saved_count_watermark as
  select inventory_ledger_watermark from public.stock_counts
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000001';
set local session_replication_role=replica;
update public.stock_counts set inventory_watermark_basis='legacy_unrecorded',inventory_ledger_watermark=null
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000001';
set local session_replication_role=origin;
select is((select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000001','sale_line','422b0000-0000-4000-8000-000000000001',
  '42240000-0000-4000-8000-000000000003',1.000)),'unknown',
  'legacy count without a watermark is not proof of absorption');
set local session_replication_role=replica;
update public.stock_counts set inventory_watermark_basis='recorded',inventory_ledger_watermark=(select inventory_ledger_watermark from saved_count_watermark)
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000001';
set local session_replication_role=origin;

-- A valid watermark is still insufficient when its count-line evidence does
-- not cover the source product. Restore the fixture immediately afterwards.
set local session_replication_role=replica;
update public.stock_count_lines set product_id='42250000-0000-4000-8000-000000000002'
  where shop_id='42210000-0000-4000-8000-000000000001' and count_id='422e0000-0000-4000-8000-000000000001'
    and product_id='42250000-0000-4000-8000-000000000001';
set local session_replication_role=origin;
select is((select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000001','sale_line','422b0000-0000-4000-8000-000000000001',
  '42240000-0000-4000-8000-000000000003',1.000)),'unknown',
  'count watermark without the original product count-line proof is unknown');
select is(pg_temp.result_under_mutations('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  array[$needle$and (exists(select 1 from public.stock_count_lines l where l.shop_id=c.shop_id and l.count_id=c.id and l.product_id=source_product)
        or exists(select 1 from public.stock_count_scope_exclusions x where x.shop_id=c.shop_id and x.count_id=c.id and x.product_id=source_product))$needle$,
    $needle$if count_line.product_id is null then
      if exclusion.exclusion_reason='inactive_zero_expected' then
        saw_not_absorbed:=true;
        not_absorbed_count_id:=candidate.id;
      else
        saw_unknown:=true;
      end if;
      continue;
    end if;$needle$],
  array[$replacement$and true$replacement$,
    $replacement$if count_line.product_id is null then
      return query select 'absorbed'::text,candidate.id,null::uuid;
      return;
    end if;$replacement$],
  $$select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
    '422a0000-0000-4000-8000-000000000001','sale_line','422b0000-0000-4000-8000-000000000001',
    '42240000-0000-4000-8000-000000000003',1.000)$$),
  'absorbed','INV-M1 discriminator: a watermark without the original product line would be falsely accepted by the mutant');
set local session_replication_role=replica;
update public.stock_count_lines set product_id='42250000-0000-4000-8000-000000000001'
  where shop_id='42210000-0000-4000-8000-000000000001' and count_id='422e0000-0000-4000-8000-000000000001'
    and product_id='42250000-0000-4000-8000-000000000002';
set local session_replication_role=origin;

-- A later-looking but unlinked count row is not canonical product evidence
-- and cannot erase an earlier eligible proof.
set local session_replication_role=replica;
insert into public.stock_counts(id,shop_id,shop_session_id,closing_attempt_seq,closing_history_id,closing_to_state,
  operation_id,shop_count_ordinal,visibility_generation,blind_context_id,actor_user_id,actor_membership_id,device_id,
  recorded_at,validity,local_unsynced_physical_count,inventory_ledger_watermark,inventory_watermark_basis)
select '422e0000-0000-4000-8000-000000000002',c.shop_id,'42240000-0000-4000-8000-000000000003',
  c.closing_attempt_seq,c.closing_history_id,c.closing_to_state,'42270000-0000-4000-8000-000000000011',
  c.shop_count_ordinal+1,c.visibility_generation,gen_random_uuid(),c.actor_user_id,c.actor_membership_id,c.device_id,
  clock_timestamp(),'valid',c.local_unsynced_physical_count,c.inventory_ledger_watermark,c.inventory_watermark_basis
from public.stock_counts c where c.shop_id='42210000-0000-4000-8000-000000000001'
  and c.id='422e0000-0000-4000-8000-000000000001';
insert into public.stock_count_lines(shop_id,count_id,product_id,unit_code,expected_quantity,counted_quantity,entry_marker)
select l.shop_id,'422e0000-0000-4000-8000-000000000002',l.product_id,l.unit_code,l.expected_quantity,l.counted_quantity,
  l.entry_marker from public.stock_count_lines l
where l.shop_id='42210000-0000-4000-8000-000000000001' and l.count_id='422e0000-0000-4000-8000-000000000001'
  and l.product_id='42250000-0000-4000-8000-000000000001';
set local session_replication_role=origin;
select is((select disposition||':'||coalesce(count_id::text,'none') from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000001','sale_line','422b0000-0000-4000-8000-000000000001',
  '42240000-0000-4000-8000-000000000003',1.000)),'absorbed:422e0000-0000-4000-8000-000000000001',
  'a later-looking count without canonical close linkage does not erase the eligible count proof');
set local session_replication_role=replica;
delete from public.stock_count_lines where shop_id='42210000-0000-4000-8000-000000000001'
  and count_id='422e0000-0000-4000-8000-000000000002';
delete from public.stock_counts where shop_id='42210000-0000-4000-8000-000000000001'
  and id='422e0000-0000-4000-8000-000000000002';
set local session_replication_role=origin;

-- A canonical closed count in an unknown-order session might fall between the
-- source sale and current correction. It must not be treated as absent.
create temporary table saved_unknown_count_order as
  select session_ordinal,session_order_basis from public.shop_sessions
  where shop_id='42210000-0000-4000-8000-000000000001' and id='42240000-0000-4000-8000-000000000002';
set local session_replication_role=replica;
update public.shop_sessions set session_ordinal=null,session_order_basis='unknown'
  where shop_id='42210000-0000-4000-8000-000000000001' and id='42240000-0000-4000-8000-000000000002';
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table unknown_order_count_correction(result jsonb);
insert into unknown_order_count_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000003',
 '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',40,
 '42270000-0000-4000-8000-000000000012','sale.correct',jsonb_build_object(
  'saleId','422a0000-0000-4000-8000-000000000003','expectedRevision',0,
  'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000003',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002',
      'quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
  'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from unknown_order_count_correction),'reconciliation_overlap_unknown',
 'a potentially intervening canonical count with unknown session order fails closed');
select is((select count(*)::int from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000012'),0,
 'unknown count order leaves no amendment');
select is((select count(*)::int from public.inventory_movements where operation_id='42270000-0000-4000-8000-000000000012'),0,
 'unknown count order posts no speculative restoration');
set local session_replication_role=replica;
update public.shop_sessions set session_ordinal=(select session_ordinal from saved_unknown_count_order),
  session_order_basis=(select session_order_basis from saved_unknown_count_order)
  where shop_id='42210000-0000-4000-8000-000000000001' and id='42240000-0000-4000-8000-000000000002';
set local session_replication_role=origin;

set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table absorbed_correction(result jsonb);
insert into absorbed_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000003',
 '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',4,
 '42270000-0000-4000-8000-000000000006','sale.correct',jsonb_build_object(
  'saleId','422a0000-0000-4000-8000-000000000001','expectedRevision',0,
  'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000001',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002',
      'quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
  'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from absorbed_correction),'sale_corrected','recorded count and positive reconciliation absorb the original physical fact');
select is((select inventory_effect_state from public.sale_amendment_lines where shop_id='42210000-0000-4000-8000-000000000001'
  and amendment_id=(select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000006') and line_role='reversed'),
  'absorbed_by_count','correction stores explicit count absorption provenance');
select is((select quantity::text||':'||count_id::text||':'||decision_line_id::text from public.sale_amendment_inventory_overlap_claims
  where shop_id='42210000-0000-4000-8000-000000000001' and amendment_id=(select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000006')),
  '1.000:422e0000-0000-4000-8000-000000000001:422f0000-0000-4000-8000-000000000002',
  'immutable claim binds the exact count, source product discrepancy, decision and quantity');
select is((select count(*)::integer from public.inventory_movements where shop_id='42210000-0000-4000-8000-000000000001'
  and operation_id='42270000-0000-4000-8000-000000000006' and movement_type='correction_restore'),0,
  'proven absorption suppresses duplicate correction_restore');
select is((select count(*)::integer from public.inventory_movements where shop_id='42210000-0000-4000-8000-000000000001'
  and operation_id='42270000-0000-4000-8000-000000000006' and movement_type='correction_replace'),0,
  'digital replacement creates no physical movement');

create temporary table overclaim_correction(result jsonb);
insert into overclaim_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000003',
 '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',5,
 '42270000-0000-4000-8000-000000000007','sale.correct',jsonb_build_object(
  'saleId','422a0000-0000-4000-8000-000000000002','expectedRevision',0,
  'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000002',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002',
      'quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
  'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
select is((select result->>'code' from overclaim_correction),'reconciliation_overlap_capacity_exceeded',
 'second correction cannot claim more than the count discrepancy capacity');
select is((select count(*)::integer from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000007'),0,
 'overclaim rejection leaves no amendment');
select is((select count(*)::integer from public.inventory_movements where operation_id='42270000-0000-4000-8000-000000000007'),0,
 'overclaim rejection leaves no speculative stock effect');
select is(pg_temp.capacity_mutant_result(
  $query$select (public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000003',
    '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',99,
    '42270000-0000-4000-8000-000000000099','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000002',
      'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line',
        'sourceLineId','422b0000-0000-4000-8000-000000000002','reverseQuantityThousandths','1000',
        'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000',
          'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
      'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none'))))->>'code'$query$),
  'sale_corrected','INV-M4 discriminator: removing both capacity checks lets a second correction claim the same count discrepancy');
reset role;
select is((select coalesce(sum(quantity),0)::text from public.sale_amendment_inventory_overlap_claims
  where shop_id='42210000-0000-4000-8000-000000000001' and count_id='422e0000-0000-4000-8000-000000000001'
    and product_id='42250000-0000-4000-8000-000000000001'),
  '1.000','INV-M4 mutation probe rolls its demonstrated second claim back before remaining fixtures');

-- The second sale movement is deliberately modeled as a legacy unsequenced
-- fact. The same otherwise-valid count cannot prove that recording error was
-- absorbed; default Owner correction fails closed, while explicit defer commits
-- the money fact without speculative stock movement.
set local session_replication_role=replica;
update public.inventory_movements set ledger_seq=null,ledger_seq_basis='legacy_unsequenced'
 where shop_id='42210000-0000-4000-8000-000000000001' and sale_line_id='422b0000-0000-4000-8000-000000000002';
set local session_replication_role=origin;
select is(pg_temp.result_under_mutations('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  array['source_movement.ledger_seq_basis<>''recorded'' or source_movement.ledger_seq is null'],
  array['false'],
  $$select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
    '422a0000-0000-4000-8000-000000000002','sale_line','422b0000-0000-4000-8000-000000000002',
    '42240000-0000-4000-8000-000000000003',1.000)$$),
  'capacity_exceeded','INV-M2 discriminator: treating an unsequenced sale movement as ordered reaches false count capacity');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table unknown_correction(result jsonb);
insert into unknown_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000003',
 '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',6,
 '42270000-0000-4000-8000-000000000009','sale.correct',jsonb_build_object(
  'saleId','422a0000-0000-4000-8000-000000000002','expectedRevision',0,
  'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000002',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002',
      'quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
  'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
select is((select result->>'code' from unknown_correction),'reconciliation_overlap_unknown','unsequenced source movement is not ordered by the canonical count watermark');
select is((select count(*)::integer from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000009'),0,
 'unknown overlap rejects without amendment');
select is((select count(*)::integer from public.inventory_movements where operation_id='42270000-0000-4000-8000-000000000009'),0,
 'unknown overlap rejects without speculative inventory movement');
create temporary table deferred_correction(result jsonb);
insert into deferred_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000003',
 '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',7,
 '42270000-0000-4000-8000-000000000010','sale.correct',jsonb_build_object(
  'saleId','422a0000-0000-4000-8000-000000000002','expectedRevision',0,
  'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000002',
    'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002',
      'quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
  'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','defer_to_count')));
reset role;
select is((select result->>'code' from deferred_correction),'sale_corrected','Owner explicit defer_to_count commits the equal-value correction');
select is((select stock_effect_ack from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000010'),
  'defer_to_count','amendment immutably records the Owner stock deferral acknowledgment');
select is((select inventory_effect_state from public.sale_amendment_lines where shop_id='42210000-0000-4000-8000-000000000001'
  and amendment_id=(select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000010') and line_role='reversed'),
  'deferred_to_count','reversed line retains the unproven stock state');
select is((select count(*)::integer from public.inventory_movements where operation_id='42270000-0000-4000-8000-000000000010'),0,
  'deferred correction posts no speculative restore or replacement stock movement');
select is((select count(*)::integer from public.sale_amendment_inventory_overlap_claims c
  where c.amendment_id=(select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000010')),0,
  'unproven stock deferral creates no absorption claim');

-- A broken selector that converts ambiguous history into not_absorbed would
-- post speculative stock. Prove the legacy-unsequenced history reaches that
-- wrong branch and that the normal command fixture would catch it.
set local session_replication_role=replica;
update public.inventory_movements set ledger_seq=null,ledger_seq_basis='legacy_unsequenced'
 where shop_id='42210000-0000-4000-8000-000000000001' and sale_line_id='422b0000-0000-4000-8000-000000000003';
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select is(pg_temp.result_under_mutations('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  array['''unknown''::text'],array['''not_absorbed''::text'],
  $$select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
    '422a0000-0000-4000-8000-000000000003','sale_line','422b0000-0000-4000-8000-000000000003',
    '42240000-0000-4000-8000-000000000003',1.000)$$),
  'not_absorbed','INV-M5 selector mutant exposes the legacy movement as a speculative restoration');
select is(pg_temp.result_under_mutations('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  array['''unknown''::text'],array['''not_absorbed''::text'],
  $$select (public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000003',
    '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',9,
    '42270000-0000-4000-8000-000000000011','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000003',
      'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line',
        'sourceLineId','422b0000-0000-4000-8000-000000000003','reverseQuantityThousandths','1000',
        'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000',
          'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
      'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none'))))->>'code'$$),
  'sale_corrected','INV-M5 discriminator: converting unknown overlap to not_absorbed commits an unsafe restoration');
reset role;
select is((select movement_type||':'||quantity_delta::text from public.inventory_movements
  where operation_id='42270000-0000-4000-8000-000000000011' and movement_type='correction_restore'),
  'correction_restore:1.000','INV-M5 mutant posts the exact speculative +1.000 stock restoration');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');

-- Boundary matrix: sales in S3 are followed by a real canonical closing count
-- in S3, then corrected in the active S4. The count captures a product-line
-- discrepancy for the sequenced sale, and an explicit inactive-zero exclusion
-- for the product sold to zero before it was deactivated.
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000003','42210000-0000-4000-8000-000000000001',
  'Inactive zero stock source','physical','each','fixed','42260000-0000-4000-8000-000000000003',1200)$$,
  'explicit-exclusion source product is initialized, sold out, then deactivated');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000004','42210000-0000-4000-8000-000000000001',
  'One-cent physical source','physical','litre','fixed','42260000-0000-4000-8000-000000000004',1)$$,
  'zero-cent final-remainder source has a one-cent immutable unit price');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000005','42210000-0000-4000-8000-000000000001',
  'One-cent digital replacement','digital_service','each','fixed','42260000-0000-4000-8000-000000000005',1)$$,
  'one-cent replacement preserves the valid final remainder value');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000006','42210000-0000-4000-8000-000000000001',
  '1199-cent digital replacement','digital_service','each','fixed','42260000-0000-4000-8000-000000000006',1199)$$,
  'paired digital line balances the one-cent final remainder');
select is(public.inventory_opening_balance(pg_temp.env('42240000-0000-4000-8000-000000000003',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',20,
  '42270000-0000-4000-8000-000000000020','inventory.opening_balance',jsonb_build_object(
    'openingId','42280000-0000-4000-8000-000000000020','lines',jsonb_build_array(
      jsonb_build_object('lineId','42290000-0000-4000-8000-000000000020','productId','42250000-0000-4000-8000-000000000003','quantityThousandths','1000'),
      jsonb_build_object('lineId','42290000-0000-4000-8000-000000000021','productId','42250000-0000-4000-8000-000000000004','quantityThousandths','1000')))))->>'code',
  'opening_recorded','S3 initializes one unit for the exclusion and low-price histories');
select is(public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000003','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',21,'42270000-0000-4000-8000-000000000021','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000020',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000020','method','card','amountCents','1200','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000020','productId','42250000-0000-4000-8000-000000000001',
      'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000001','expectedLineTotalCents','1200'))),2))->>'code',
  'sale_recorded','S3 sale movement is sequenced and will be included in its own closing count');
select is(public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000003','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',22,'42270000-0000-4000-8000-000000000022','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000021',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000021','method','card','amountCents','1200','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000021','productId','42250000-0000-4000-8000-000000000003',
      'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000003','expectedLineTotalCents','1200'))),2))->>'code',
  'sale_recorded','S3 sells the last unit whose inactive-zero exclusion is later corrected');
select is(public.record_digital_sale(pg_temp.env('42240000-0000-4000-8000-000000000003','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',23,'42270000-0000-4000-8000-000000000023','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000022',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000022','method','card','amountCents','1201','terminalApproved',true)),
    'lines',jsonb_build_array(
      jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000022','productId','42250000-0000-4000-8000-000000000004',
        'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000004','expectedLineTotalCents','1'),
      jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000023','productId','42250000-0000-4000-8000-000000000002',
        'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000002','expectedLineTotalCents','1200'))),2))->>'code',
  'sale_recorded','S3 records an exact 1201-cent mixed physical and digital sale');
reset role;
set local session_replication_role=replica;
update public.inventory_movements set ledger_seq=null,ledger_seq_basis='legacy_unsequenced'
  where shop_id='42210000-0000-4000-8000-000000000001' and sale_line_id='422b0000-0000-4000-8000-000000000022';
set local session_replication_role=origin;
set local role authenticated;
select lives_ok($$select public.set_product_active('42250000-0000-4000-8000-000000000003',false)$$,
  'the fully sold source product is made inactive before S3 count scope is frozen');
select lives_ok($$select public.begin_shop_closing_v2('42240000-0000-4000-8000-000000000003',3)$$,
  'S3 enters canonical closing after its sale movements');
select pg_temp.act('42200000-0000-4000-8000-000000000002');
create temporary table s3_count_scope(result jsonb);
insert into s3_count_scope select public.list_count_scope('42210000-0000-4000-8000-000000000001','42240000-0000-4000-8000-000000000003');
create temporary table s3_count_result(result jsonb);
insert into s3_count_result select public.stock_count_submit(pg_temp.env('42240000-0000-4000-8000-000000000003',
  '42200000-0000-4000-8000-000000000002','42230000-0000-4000-8000-000000000002',24,
  '42270000-0000-4000-8000-000000000024','stock.count_submit',jsonb_build_object(
    'countId','422e0000-0000-4000-8000-000000000003',
    'closingAttemptSeq',((select result->'blindContext' from s3_count_scope)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from s3_count_scope),'localUnsyncedPhysicalCount',0,
    'lines',(select jsonb_agg(jsonb_build_object('productId',p.value->>'productId','unitCode',p.value->>'unitCode',
      'entryMarker',case when (p.value->>'productId')::uuid='42250000-0000-4000-8000-000000000001' then 'entered' else 'zero_confirmed' end,
      'countedQuantityThousandths',case when (p.value->>'productId')::uuid='42250000-0000-4000-8000-000000000001' then '4000' else '0' end)
      order by p.value->>'productId') from jsonb_array_elements((select result->'products' from s3_count_scope)) p(value)))));
select is((select result->>'code' from s3_count_result),'stock_count_recorded','S3 closes with a canonical count and a one-unit approved discrepancy');
reset role;
select is((select exclusion_reason||':'||evaluated_expected_quantity::text from public.stock_count_scope_exclusions
  where shop_id='42210000-0000-4000-8000-000000000001' and count_id='422e0000-0000-4000-8000-000000000003'
    and product_id='42250000-0000-4000-8000-000000000003'),
  'inactive_zero_expected:0.000','inactive_zero_expected is explicit, product-specific count evidence');
select is((select inventory_watermark_basis||':'||(inventory_ledger_watermark >= (select ledger_seq from public.inventory_movements
  where sale_line_id='422b0000-0000-4000-8000-000000000020'))::text from public.stock_counts
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000003'),
  'recorded:true','S3 watermark proves inclusion of its same-session sequenced sale movement');
select is((select difference::text from public.stock_count_lines where shop_id='42210000-0000-4000-8000-000000000001'
  and count_id='422e0000-0000-4000-8000-000000000003' and product_id='42250000-0000-4000-8000-000000000001'),
  '1.000','same-session count product evidence contains the exact positive discrepancy');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table s3_reconciliation(result jsonb);
insert into s3_reconciliation select public.stock_reconciliation_decide(pg_temp.env('42240000-0000-4000-8000-000000000003',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',25,
  '42270000-0000-4000-8000-000000000025','stock.reconciliation_decide',jsonb_build_object(
    'decisionId','422f0000-0000-4000-8000-000000000003','countId','422e0000-0000-4000-8000-000000000003',
    'lines',jsonb_build_array(jsonb_build_object('decisionLineId','422f0000-0000-4000-8000-000000000004',
      'countLineProductId','42250000-0000-4000-8000-000000000001','decision','approve',
      'seenDifferenceThousandths','1000','reasonCode','count_confirmed')))));
select is((select result->>'code' from s3_reconciliation),'reconciliation_decided','S3 reconciliation approves exactly the measured same-session discrepancy');
select lives_ok($$select public.close_shop_session_with_exception('42240000-0000-4000-8000-000000000003',3,
  '422d0000-0000-4000-8000-000000000003','device_or_system_failure',null,array['cash_count_missing'])$$,
  'S3 count closes canonically after its sale lifecycle');
select lives_ok($$select public.open_shop_session('42240000-0000-4000-8000-000000000004','42210000-0000-4000-8000-000000000001')$$,
  'Owner opens S4 for corrections to the S3 sale facts');
select lives_ok($$select public.activate_shop_session('42240000-0000-4000-8000-000000000004')$$,'S4 becomes the current active correction session');
reset role;

-- A positive, undecided count line is still capable of receiving an approval.
-- Prove that the shared overlap resolver reports ambiguity until that decision
-- is terminal, rather than permitting a speculative correction restore.
create temporary table saved_pending_decision_line as
  select * from public.stock_reconciliation_decision_lines
  where shop_id='42210000-0000-4000-8000-000000000001'
    and id='422f0000-0000-4000-8000-000000000004';
create temporary table saved_pending_adjustment as
  select * from public.inventory_movements
  where shop_id='42210000-0000-4000-8000-000000000001'
    and reconciliation_line_id='422f0000-0000-4000-8000-000000000004';
set local session_replication_role=replica;
delete from public.inventory_movements where shop_id='42210000-0000-4000-8000-000000000001'
  and reconciliation_line_id='422f0000-0000-4000-8000-000000000004';
delete from public.stock_reconciliation_decision_lines where shop_id='42210000-0000-4000-8000-000000000001'
  and id='422f0000-0000-4000-8000-000000000004';
set local session_replication_role=origin;
select is(private.stock_count_line_decision_state('42210000-0000-4000-8000-000000000001',
  '422e0000-0000-4000-8000-000000000003','42250000-0000-4000-8000-000000000001'),
  'pending','an unsuperseded positive count line without a terminal decision is pending');
select is((select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000020','sale_line','422b0000-0000-4000-8000-000000000020',
  '42240000-0000-4000-8000-000000000004',1.000)),
  'unknown','a pending positive discrepancy cannot authorize a stock restore');
select is(pg_temp.result_under_mutations('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  array['private.stock_count_line_decision_state(target_shop,candidate.id,source_product)=''pending'''],
  array['private.stock_count_line_decision_state(target_shop,candidate.id,source_product)=''superseded_undecided'''],
  $$select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
    '422a0000-0000-4000-8000-000000000020','sale_line','422b0000-0000-4000-8000-000000000020',
    '42240000-0000-4000-8000-000000000004',1.000)$$),
  'not_absorbed','OVL mutation: misclassifying pending evidence as terminal enables the unsafe restore path');
set local session_replication_role=replica;
insert into public.stock_reconciliation_decision_lines select * from saved_pending_decision_line;
insert into public.inventory_movements select * from saved_pending_adjustment;
set local session_replication_role=origin;

-- Product-relevant count selection must skip a later legacy/incomplete count
-- that has no evidence for this product and retain the latest earlier count
-- that does. Model the legacy omission by bypassing immutable evidence guards.
create temporary table saved_selector_close as
  select * from public.shop_session_closes
  where shop_id='42210000-0000-4000-8000-000000000001' and session_id='42240000-0000-4000-8000-000000000001';
create temporary table selector_operation as
  select o.operation_id,o.actor_user_id,m.id actor_membership_id
  from public.operations o join public.shop_memberships m
    on m.shop_id=o.shop_id and m.user_id=o.actor_user_id
  where o.shop_id='42210000-0000-4000-8000-000000000001'
    and o.operation_id='42270000-0000-4000-8000-000000000002';
set local session_replication_role=replica;
insert into public.shop_session_state_history(id,session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
select '422d0000-0000-4000-8000-000000000091','42240000-0000-4000-8000-000000000001',
  '42210000-0000-4000-8000-000000000001',99,'active','closing',actor_user_id,'owner'::public.shop_role
from selector_operation;
insert into public.shop_session_state_history(id,session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
select '422d0000-0000-4000-8000-000000000092','42240000-0000-4000-8000-000000000001',
  '42210000-0000-4000-8000-000000000001',100,'closing','closed',actor_user_id,'owner'::public.shop_role
from selector_operation;
insert into public.stock_counts(id,shop_id,shop_session_id,closing_attempt_seq,closing_history_id,closing_to_state,
  operation_id,shop_count_ordinal,visibility_generation,blind_context_id,actor_user_id,actor_membership_id,device_id,
  validity,local_unsynced_physical_count,inventory_ledger_watermark,inventory_watermark_basis)
select '422e0000-0000-4000-8000-000000000004',c.shop_id,'42240000-0000-4000-8000-000000000001',99,
  '422d0000-0000-4000-8000-000000000091','closing',op.operation_id,
  (select max(existing.shop_count_ordinal)+1 from public.stock_counts existing where existing.shop_id=c.shop_id),
  c.visibility_generation,gen_random_uuid(),op.actor_user_id,op.actor_membership_id,c.device_id,
  'valid',0,c.inventory_ledger_watermark,c.inventory_watermark_basis
from public.stock_counts c cross join selector_operation op
where c.shop_id='42210000-0000-4000-8000-000000000001' and c.id='422e0000-0000-4000-8000-000000000001';
update public.shop_session_closes cl set closing_attempt_seq=99,closed_history_seq=100,
  stock_count_id='422e0000-0000-4000-8000-000000000004',stock_status='satisfied'
where cl.shop_id='42210000-0000-4000-8000-000000000001' and cl.session_id='42240000-0000-4000-8000-000000000001';
set local session_replication_role=origin;
select is((select disposition||':'||coalesce(count_id::text,'none') from private.sale_correction_stock_overlap(
  '42210000-0000-4000-8000-000000000001','422a0000-0000-4000-8000-000000000001','sale_line',
  '422b0000-0000-4000-8000-000000000001','42240000-0000-4000-8000-000000000004',1.000)),
  'absorbed:422e0000-0000-4000-8000-000000000003',
  'product selector skips a later incomplete count and retains the latest earlier product-specific proof');
select is(pg_temp.result_under_mutations('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  array[$needle$saw_unknown:=saw_unknown or has_possible_count;$needle$],
  array[$replacement$saw_unknown:=saw_unknown or has_possible_count;
  if saw_unknown then return query select 'unknown'::text,null::uuid,null::uuid; return; end if;$replacement$],
  $$select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
    '422a0000-0000-4000-8000-000000000001','sale_line','422b0000-0000-4000-8000-000000000001',
    '42240000-0000-4000-8000-000000000004',1.000)$$),
  'unknown','M1-C discriminator: allowing unrelated missing-product evidence to outrank proof hides valid product absorption');
set local session_replication_role=replica;
update public.shop_session_closes cl set closing_attempt_seq=original.closing_attempt_seq,
  closed_history_seq=original.closed_history_seq,stock_count_id=original.stock_count_id,stock_status=original.stock_status
from saved_selector_close original
where cl.shop_id=original.shop_id and cl.close_id=original.close_id;
delete from public.stock_counts where shop_id='42210000-0000-4000-8000-000000000001'
  and id='422e0000-0000-4000-8000-000000000004';
delete from public.shop_session_state_history where shop_id='42210000-0000-4000-8000-000000000001'
  and id in ('422d0000-0000-4000-8000-000000000091','422d0000-0000-4000-8000-000000000092');
set local session_replication_role=origin;

select is((select disposition||':'||coalesce(count_id::text,'none') from private.sale_correction_stock_overlap(
  '42210000-0000-4000-8000-000000000001','422a0000-0000-4000-8000-000000000021','sale_line',
  '422b0000-0000-4000-8000-000000000021','42240000-0000-4000-8000-000000000004',1.000)),
  'not_absorbed:422e0000-0000-4000-8000-000000000003','M1: explicit inactive-zero exclusion proves this sale movement was not absorbed');
select is(pg_temp.result_under_mutations('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  array[$needle$if exclusion.exclusion_reason='inactive_zero_expected' then
        saw_not_absorbed:=true;
        not_absorbed_count_id:=candidate.id;
      else
        saw_unknown:=true;
      end if;$needle$],
  array[$replacement$if exclusion.exclusion_reason='inactive_zero_expected' then
        saw_unknown:=true;
      else
        saw_unknown:=true;
      end if;$replacement$],
  $$select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
    '422a0000-0000-4000-8000-000000000021','sale_line','422b0000-0000-4000-8000-000000000021',
    '42240000-0000-4000-8000-000000000004',1.000)$$),
  'unknown','M1-A discriminator: treating canonical exclusion as unknown loses its positive not-absorbed proof');

-- Raw absence remains ambiguous even though the same count has canonical
-- evidence for other products. It is not equivalent to inactive-zero.
set local session_replication_role=replica;
delete from public.stock_count_scope_exclusions where shop_id='42210000-0000-4000-8000-000000000001'
  and count_id='422e0000-0000-4000-8000-000000000003' and product_id='42250000-0000-4000-8000-000000000003';
set local session_replication_role=origin;
select is((select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000021','sale_line','422b0000-0000-4000-8000-000000000021',
  '42240000-0000-4000-8000-000000000004',1.000)),'unknown','M1: no line and no explicit exclusion remains unknown');
select is(pg_temp.result_under_mutations('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  array[$needle$saw_unknown:=saw_unknown or has_possible_count;$needle$],
  array[$replacement$saw_unknown:=false;$replacement$],
  $$select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
    '422a0000-0000-4000-8000-000000000021','sale_line','422b0000-0000-4000-8000-000000000021',
    '42240000-0000-4000-8000-000000000004',1.000)$$),
  'not_absorbed','M1-B discriminator: turning product evidence absence into not-absorbed would permit speculative restore');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table exclusion_absence_rejected(result jsonb);
insert into exclusion_absence_rejected select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',30,
  '42270000-0000-4000-8000-000000000030','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000021',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line',
      'sourceLineId','422b0000-0000-4000-8000-000000000021','reverseQuantityThousandths','1000',
      'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000',
        'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from exclusion_absence_rejected),'reconciliation_overlap_unknown',
  'raw product evidence absence rejects instead of speculatively restoring stock');
select is((select state||':'||result_code from public.operations where operation_id='42270000-0000-4000-8000-000000000030'),
  'rejected:reconciliation_overlap_unknown','absence rejection is recorded as the canonical online result');
select is((select count(*)::int from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000030'),0,
  'absence rejection leaves no amendment');
select is((select count(*)::int from public.cash_movements where operation_id='42270000-0000-4000-8000-000000000030'),0,
  'absence rejection leaves no cash');
select is((select count(*)::int from public.inventory_movements where operation_id='42270000-0000-4000-8000-000000000030'),0,
  'absence rejection leaves no inventory');
select is((select count(*)::int from public.sale_amendment_inventory_overlap_claims where amendment_id in
  (select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000030')),0,
  'absence rejection leaves no overlap claim');
set local session_replication_role=replica;
insert into public.stock_count_scope_exclusions(shop_id,count_id,product_id,exclusion_reason,evaluated_expected_quantity)
values('42210000-0000-4000-8000-000000000001','422e0000-0000-4000-8000-000000000003',
  '42250000-0000-4000-8000-000000000003','inactive_zero_expected',0);
set local session_replication_role=origin;

-- Same-session Worker authority is independent of count overlap: their own S1
-- sale is still ineligible for Worker correction after S4 becomes current.
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000002');
create temporary table worker_earlier_session(result jsonb);
insert into worker_earlier_session select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000002','42230000-0000-4000-8000-000000000002',26,
  '42270000-0000-4000-8000-000000000031','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000004',
    'expectedRevision',0,'lineCorrections','[]'::jsonb,
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from worker_earlier_session),'not_authorized','Worker own sale from earlier S1 is rejected in current S4');
select is((select count(*)::int from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000031'),0,
  'earlier-session Worker rejection leaves no amendment');
select is((select count(*)::int from public.cash_movements where operation_id='42270000-0000-4000-8000-000000000031'),0,
  'earlier-session Worker rejection leaves no cash');
select is((select count(*)::int from public.inventory_movements where operation_id='42270000-0000-4000-8000-000000000031'),0,
  'earlier-session Worker rejection leaves no inventory');
select is((select count(*)::int from public.sale_amendment_inventory_overlap_claims where amendment_id in
  (select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000031')),0,
  'earlier-session Worker rejection leaves no claim');

-- Same-session closing count absorption uses all proof inputs and claim
-- capacity. Independently weaken each input to ensure session equality alone
-- never suppresses a restoration.
select is((select disposition||':'||coalesce(count_id::text,'none')||':'||coalesce(decision_line_id::text,'none')
  from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
    '422a0000-0000-4000-8000-000000000020','sale_line','422b0000-0000-4000-8000-000000000020',
    '42240000-0000-4000-8000-000000000004',1.000)),
  'absorbed:422e0000-0000-4000-8000-000000000003:422f0000-0000-4000-8000-000000000004',
  'M2: same-session closing count proves the source movement was included and reconciled');
create temporary table saved_s3_watermark as select inventory_ledger_watermark from public.stock_counts
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000003';
set local session_replication_role=replica;
update public.stock_counts set inventory_ledger_watermark=(select ledger_seq-1 from public.inventory_movements
  where shop_id='42210000-0000-4000-8000-000000000001' and sale_line_id='422b0000-0000-4000-8000-000000000020')
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000003';
set local session_replication_role=origin;
select is((select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000020','sale_line','422b0000-0000-4000-8000-000000000020',
  '42240000-0000-4000-8000-000000000004',1.000)),'not_absorbed','same-session count without watermark inclusion cannot absorb');
set local session_replication_role=replica;
update public.stock_counts set inventory_ledger_watermark=(select inventory_ledger_watermark from saved_s3_watermark)
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000003';
update public.stock_count_lines set product_id='42250000-0000-4000-8000-000000000003'
  where shop_id='42210000-0000-4000-8000-000000000001' and count_id='422e0000-0000-4000-8000-000000000003'
    and product_id='42250000-0000-4000-8000-000000000001';
set local session_replication_role=origin;
select is((select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000020','sale_line','422b0000-0000-4000-8000-000000000020',
  '42240000-0000-4000-8000-000000000004',1.000)),'unknown','same-session watermark without product-line or exclusion evidence is unknown');
set local session_replication_role=replica;
update public.stock_count_lines set product_id='42250000-0000-4000-8000-000000000001'
  where shop_id='42210000-0000-4000-8000-000000000001' and count_id='422e0000-0000-4000-8000-000000000003'
    and product_id='42250000-0000-4000-8000-000000000003';
update public.operations set state='rejected',result_code='injected_missing_approval'
  where shop_id='42210000-0000-4000-8000-000000000001' and operation_id='42270000-0000-4000-8000-000000000025';
set local session_replication_role=origin;
select is((select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000020','sale_line','422b0000-0000-4000-8000-000000000020',
  '42240000-0000-4000-8000-000000000004',1.000)),'not_absorbed','same-session positive line without approved reconciliation cannot absorb');
set local session_replication_role=replica;
update public.operations set state='accepted',result_code='reconciliation_decided'
  where shop_id='42210000-0000-4000-8000-000000000001' and operation_id='42270000-0000-4000-8000-000000000025';
update public.stock_counts set validity='invalidated'
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000003';
set local session_replication_role=origin;
select is((select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000020','sale_line','422b0000-0000-4000-8000-000000000020',
  '42240000-0000-4000-8000-000000000004',1.000)),'not_absorbed','same-session noncanonical count cannot prove absorption');
set local session_replication_role=replica;
update public.stock_counts set validity='valid'
  where shop_id='42210000-0000-4000-8000-000000000001' and id='422e0000-0000-4000-8000-000000000003';
set local session_replication_role=origin;
select is(pg_temp.result_under_mutations('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)',
  array['cs.session_ordinal>=source_session.session_ordinal'],array['cs.session_ordinal>source_session.session_ordinal'],
  $$select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
    '422a0000-0000-4000-8000-000000000020','sale_line','422b0000-0000-4000-8000-000000000020',
    '42240000-0000-4000-8000-000000000004',1.000)$$),
  'not_absorbed','M2 mutation discriminator: strict later-session selection drops the same-session proof');
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select is(pg_temp.same_session_mutant_probe(
  $query$select (public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000004',
    '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',33,
    '42270000-0000-4000-8000-000000000033','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000020',
      'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line',
        'sourceLineId','422b0000-0000-4000-8000-000000000020','reverseQuantityThousandths','1000',
        'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000',
          'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
      'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none'))))->>'code'$query$,
  '42270000-0000-4000-8000-000000000033'),
  'sale_corrected:1','M2 command mutant attempts the duplicate +1.000 restoration when it skips the same-session count');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table same_session_absorbed_correction(result jsonb);
insert into same_session_absorbed_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',33,
  '42270000-0000-4000-8000-000000000033','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000020',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line',
      'sourceLineId','422b0000-0000-4000-8000-000000000020','reverseQuantityThousandths','1000',
      'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000',
        'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from same_session_absorbed_correction),'sale_corrected','same-session proof permits the correction');
select is((select quantity::text||':'||count_id::text from public.sale_amendment_inventory_overlap_claims
  where amendment_id=(select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000033')),
  '1.000:422e0000-0000-4000-8000-000000000003','same-session absorption reserves exact count claim capacity once');
select is((select count(*)::int from public.inventory_movements where operation_id='42270000-0000-4000-8000-000000000033'
  and movement_type='correction_restore'),0,'same-session absorbed correction posts no duplicate restore');

-- M1 exclusion correction commits its normal restoration exactly once.
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table exclusion_correction(result jsonb);
insert into exclusion_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',34,
  '42270000-0000-4000-8000-000000000034','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000021',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line',
      'sourceLineId','422b0000-0000-4000-8000-000000000021','reverseQuantityThousandths','1000',
      'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000',
        'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from exclusion_correction),'sale_corrected','explicit inactive-zero exclusion permits the normal correction');
select is((select movement_type||':'||quantity_delta::text from public.inventory_movements
  where operation_id='42270000-0000-4000-8000-000000000034' and movement_type='correction_restore'),
  'correction_restore:1.000','M1 correction restores the original physical quantity exactly once');

-- A missing sequence on the cheap sale remains unknown. The first half-unit
-- allocates one cent; the final half-unit allocates zero cents. Owner defer is
-- allowed to reach the overlap disposition and commit without stock effects.
select is((select disposition from private.sale_correction_stock_overlap('42210000-0000-4000-8000-000000000001',
  '422a0000-0000-4000-8000-000000000022','sale_line','422b0000-0000-4000-8000-000000000022',
  '42240000-0000-4000-8000-000000000004',0.500)),'unknown','legacy unsequenced one-cent physical movement stays unknown');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table zero_remainder_no_ack(result jsonb);
insert into zero_remainder_no_ack select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',35,
  '42270000-0000-4000-8000-000000000035','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000022',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line',
      'sourceLineId','422b0000-0000-4000-8000-000000000022','reverseQuantityThousandths','500',
      'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000005','quantityThousandths','1000',
        'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000005'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1201','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from zero_remainder_no_ack),'reconciliation_overlap_unknown',
  'unknown stock disposition wins over a line amount error when Owner does not defer');
select is((select count(*)::int from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000035'),0,
  'unknown final remainder without acknowledgment leaves no amendment');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table zero_remainder_first(result jsonb);
insert into zero_remainder_first select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',36,
  '42270000-0000-4000-8000-000000000036','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000022',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line',
      'sourceLineId','422b0000-0000-4000-8000-000000000022','reverseQuantityThousandths','500',
      'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000005','quantityThousandths','1000',
        'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000005'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1201','credit','0'),'stockEffectAck','defer_to_count')));
reset role;
select is((select result->>'code' from zero_remainder_first),'sale_corrected','Owner defers unknown physical overlap for the first one-cent allocation');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table zero_remainder_final(result jsonb);
insert into zero_remainder_final select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',37,
  '42270000-0000-4000-8000-000000000037','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000022',
    'expectedRevision',1,'lineCorrections',jsonb_build_array(
      jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000022','reverseQuantityThousandths','500',
        'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000005','quantityThousandths','1000',
          'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000005')),
      jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000023','reverseQuantityThousandths','1000',
        'replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000006','quantityThousandths','1000',
          'pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000006'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1201','credit','0'),'stockEffectAck','defer_to_count')));
reset role;
select is((select result->>'code' from zero_remainder_final),'sale_corrected',
  'LOW-B3: valid zero-cent final physical remainder reaches the unknown-overlap defer path');
select is((select line_total_cents::text||':'||inventory_effect_state from public.sale_amendment_lines
  where amendment_id=(select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000037')
    and line_role='reversed' and original_sale_line_id='422b0000-0000-4000-8000-000000000022'),
  '0:deferred_to_count','zero-cent final remainder is accepted with immutable deferred stock state');
select is((select count(*)::int from public.inventory_movements where operation_id='42270000-0000-4000-8000-000000000037'),0,
  'zero-cent deferred correction posts no speculative inventory movement');

-- Event-session read attribution: original sale facts stay in S3 while the S4
-- product deltas appear in S4's correction activity window.
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table s4_sales_summary as select public.owner_sales_summary('42210000-0000-4000-8000-000000000001','TODAY') result;
select is((select coalesce(sum(l.quantity*1000),0)::bigint from public.sale_amendment_lines l
  join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
  where a.shop_id='42210000-0000-4000-8000-000000000001' and a.event_session_id='42240000-0000-4000-8000-000000000004'
    and l.line_role='replacement' and l.product_id='42250000-0000-4000-8000-000000000002'),2000::bigint,
  'two correction replacement lines are recorded in their S4 event session');
select is((select coalesce(sum(l.quantity*1000*case when l.line_role='reversed' then -1 else 1 end),0)::bigint
  from public.sale_amendment_lines l join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
  where a.shop_id='42210000-0000-4000-8000-000000000001' and a.event_session_id='42240000-0000-4000-8000-000000000004'
    and l.product_id='42250000-0000-4000-8000-000000000002'),1000::bigint,
  'net event-session product-2 quantity subtracts its S4 reversal from both replacements');
select is((select result->>'grossSalesCents' from s4_sales_summary),'0','correction session has no fabricated sale gross');
select is((select result->>'transactionCount' from s4_sales_summary),'0','correction session does not inherit original transaction count');
select is((select p.value->>'quantityThousandths' from s4_sales_summary s
  cross join lateral jsonb_array_elements(s.result->'topProductsByQuantity') p(value)
  where p.value->>'productId'='42250000-0000-4000-8000-000000000003'),'-1000',
  'LOW-B2: original physical product correction delta is attributed to S4');
select is((select p.value->>'quantityThousandths' from s4_sales_summary s
  cross join lateral jsonb_array_elements(s.result->'topProductsByQuantity') p(value)
  where p.value->>'productId'='42250000-0000-4000-8000-000000000002'),'1000',
  'LOW-B2: net replacement and reversal quantities are attributed to S4');
select is((select x.value->>'grossSalesCents' from jsonb_array_elements(
  public.owner_sales_summary('42210000-0000-4000-8000-000000000001','30_TRADING_SESSIONS')->'sessions') x(value)
  where x.value->>'sessionId'='42240000-0000-4000-8000-000000000003'),'3601',
  'original S3 gross remains bound to the original sale session after S4 corrections');

create temporary table rejected_s4_correction(result jsonb);
insert into rejected_s4_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',38,
  '42270000-0000-4000-8000-000000000038','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000020',
    'expectedRevision',0,'lineCorrections','[]'::jsonb,
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
select is((select result->>'code' from rejected_s4_correction),'revision_stale','S4 rejected correction remains online and leaves no effects');
select is(public.owner_sales_summary('42210000-0000-4000-8000-000000000001','TODAY')->>'quality','GOOD',
  'LOW-A1: rejected S4 revision_stale does not create a false Owner NEEDS_ATTENTION');
reset role;
select is((select count(*)::int from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000038'),0,
  'rejected S4 revision leaves no amendment');
select is((select count(*)::int from public.cash_movements where operation_id='42270000-0000-4000-8000-000000000038'),0,
  'rejected S4 revision leaves no cash');
select is((select count(*)::int from public.inventory_movements where operation_id='42270000-0000-4000-8000-000000000038'),0,
  'rejected S4 revision leaves no inventory');

-- MEDIUM-R1: real S4/S5 count lifecycle. C1 independently records positive
-- approved absorption; C2 later records zero, an explicit inactive-zero
-- exclusion, or a second approved absorption for the same product.
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000007','42210000-0000-4000-8000-000000000001',
  'Two-count zero-difference source','physical','each','fixed','42260000-0000-4000-8000-000000000007',1200)$$,
  'C1/C2 zero-difference source product is created');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000008','42210000-0000-4000-8000-000000000001',
  'Two-count exclusion source','physical','each','fixed','42260000-0000-4000-8000-000000000008',1200)$$,
  'C1/C2 exclusion source product is created');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000009','42210000-0000-4000-8000-000000000001',
  'Two-count multi-proof source','physical','each','fixed','42260000-0000-4000-8000-000000000009',1200)$$,
  'multiple-proof source product is created');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000010','42210000-0000-4000-8000-000000000001',
  'Two-count exhausted-capacity source','physical','each','fixed','42260000-0000-4000-8000-000000000010',1200)$$,
  'capacity-fallback source product is created');
select lives_ok($$select public.create_product('42250000-0000-4000-8000-000000000011','42210000-0000-4000-8000-000000000001',
  'Two-count unknown-source control','physical','each','fixed','42260000-0000-4000-8000-000000000011',1200)$$,
  'unknown-evidence control product is created');
select is(public.inventory_opening_balance(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',60,
  '42270000-0000-4000-8000-000000000109','inventory.opening_balance',jsonb_build_object('openingId','42280000-0000-4000-8000-000000000109',
    'lines',jsonb_build_array(
      jsonb_build_object('lineId','42290000-0000-4000-8000-000000000107','productId','42250000-0000-4000-8000-000000000007','quantityThousandths','2000'),
      jsonb_build_object('lineId','42290000-0000-4000-8000-000000000108','productId','42250000-0000-4000-8000-000000000008','quantityThousandths','2000'),
      jsonb_build_object('lineId','42290000-0000-4000-8000-000000000109','productId','42250000-0000-4000-8000-000000000009','quantityThousandths','3000'),
      jsonb_build_object('lineId','42290000-0000-4000-8000-000000000110','productId','42250000-0000-4000-8000-000000000010','quantityThousandths','3000'),
      jsonb_build_object('lineId','42290000-0000-4000-8000-000000000111','productId','42250000-0000-4000-8000-000000000011','quantityThousandths','1000')))))->>'code',
  'opening_recorded','S4 initializes exact quantities for the multi-count evidence cases');
select lives_ok($$select public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000004','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',61,'42270000-0000-4000-8000-000000000110','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000030',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000030','method','card','amountCents','1200','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000030','productId','42250000-0000-4000-8000-000000000007',
      'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000007','expectedLineTotalCents','1200'))),2))$$,
  'S4 records the source sale for the later zero-difference count');
select lives_ok($$select public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000004','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',62,'42270000-0000-4000-8000-000000000111','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000031',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000031','method','card','amountCents','1200','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000031','productId','42250000-0000-4000-8000-000000000008',
      'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000008','expectedLineTotalCents','1200'))),2))$$,
  'S4 records the source sale for the later exclusion count');
select lives_ok($$select public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000004','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',63,'42270000-0000-4000-8000-000000000112','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000032',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000032','method','card','amountCents','1200','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000032','productId','42250000-0000-4000-8000-000000000009',
      'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000009','expectedLineTotalCents','1200'))),2))$$,
  'S4 records first source movement for the multiple-proof case');
select lives_ok($$select public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000004','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',64,'42270000-0000-4000-8000-000000000113','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000033',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000033','method','card','amountCents','1200','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000033','productId','42250000-0000-4000-8000-000000000009',
      'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000009','expectedLineTotalCents','1200'))),2))$$,
  'S4 records second source movement for the multiple-proof case');
select lives_ok($$select public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000004','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',65,'42270000-0000-4000-8000-000000000114','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000034',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000034','method','card','amountCents','1200','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000034','productId','42250000-0000-4000-8000-000000000010',
      'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000010','expectedLineTotalCents','1200'))),2))$$,
  'S4 records first source movement for the exhausted-capacity fallback');
select lives_ok($$select public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000004','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',66,'42270000-0000-4000-8000-000000000115','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000035',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000035','method','card','amountCents','1200','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000035','productId','42250000-0000-4000-8000-000000000010',
      'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000010','expectedLineTotalCents','1200'))),2))$$,
  'S4 records second source movement for the exhausted-capacity fallback');
select lives_ok($$select public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000004','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',67,'42270000-0000-4000-8000-000000000116','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000036',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000036','method','card','amountCents','1200','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000036','productId','42250000-0000-4000-8000-000000000011',
      'pricingMode','fixed','quantityThousandths','1000','priceId','42260000-0000-4000-8000-000000000011','expectedLineTotalCents','1200'))),2))$$,
  'S4 records the unknown-evidence control sale');
select lives_ok($$select public.begin_shop_closing_v2('42240000-0000-4000-8000-000000000004',3)$$,
  'S4 begins canonical count C1 after all source sales');
reset role;
create temporary table multi_c1_expected as
  select product_id,coalesce(sum(quantity_delta),0) expected from public.inventory_movements
  where shop_id='42210000-0000-4000-8000-000000000001' group by product_id;
grant select on multi_c1_expected to authenticated;
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000002');
create temporary table multi_c1_scope(result jsonb);
insert into multi_c1_scope select public.list_count_scope('42210000-0000-4000-8000-000000000001','42240000-0000-4000-8000-000000000004');
create temporary table multi_c1_result(result jsonb);
insert into multi_c1_result select public.stock_count_submit(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000002','42230000-0000-4000-8000-000000000002',68,
  '42270000-0000-4000-8000-000000000120','stock.count_submit',jsonb_build_object(
    'countId','422e0000-0000-4000-8000-000000000010',
    'closingAttemptSeq',((select result->'blindContext' from multi_c1_scope)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from multi_c1_scope),'localUnsyncedPhysicalCount',0,
    'lines',(select jsonb_agg(jsonb_build_object('productId',s.product_id::text,'unitCode',s.unit_code,
      'entryMarker',case when s.counted>0 then 'entered' else 'zero_confirmed' end,
      'countedQuantityThousandths',(s.counted*1000)::bigint::text) order by s.product_id)
      from (select (p.value->>'productId')::uuid product_id,p.value->>'unitCode' unit_code,
        coalesce((select e.expected from multi_c1_expected e where e.product_id=(p.value->>'productId')::uuid),0)
        +case (p.value->>'productId')::uuid
          when '42250000-0000-4000-8000-000000000007' then 1
          when '42250000-0000-4000-8000-000000000008' then 1
          when '42250000-0000-4000-8000-000000000009' then 2
          when '42250000-0000-4000-8000-000000000010' then 1 else 0 end counted
        from jsonb_array_elements((select result->'products' from multi_c1_scope)) p(value)) s))));
select is((select result->>'code' from multi_c1_result),'stock_count_recorded','C1 records canonical per-product count evidence');
reset role;
select lives_ok($$select private.assert_stock_count_scope_total('42210000-0000-4000-8000-000000000001','422e0000-0000-4000-8000-000000000010')$$,
  'C1 satisfies total product-scope integrity before S5 begins');
select is((select difference::text from public.stock_count_lines where count_id='422e0000-0000-4000-8000-000000000010'
  and product_id='42250000-0000-4000-8000-000000000007'),'1.000','C1 has exact +1 proof for the later zero-difference source');
select is((select difference::text from public.stock_count_lines where count_id='422e0000-0000-4000-8000-000000000010'
  and product_id='42250000-0000-4000-8000-000000000009'),'2.000','C1 provides capacity for partial-claim and later-proof selection');
select is((select difference::text from public.stock_count_lines where count_id='422e0000-0000-4000-8000-000000000010'
  and product_id='42250000-0000-4000-8000-000000000011'),'0.000','unknown control has a canonical non-proving C1 line');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table multi_c1_reconciliation(result jsonb);
insert into multi_c1_reconciliation select public.stock_reconciliation_decide(pg_temp.env('42240000-0000-4000-8000-000000000004',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',69,
  '42270000-0000-4000-8000-000000000121','stock.reconciliation_decide',jsonb_build_object(
    'decisionId','422f0000-0000-4000-8000-000000000010','countId','422e0000-0000-4000-8000-000000000010',
    'lines',jsonb_build_array(
      jsonb_build_object('decisionLineId','422f0000-0000-4000-8000-000000000011','countLineProductId','42250000-0000-4000-8000-000000000007','decision','approve','seenDifferenceThousandths','1000','reasonCode','count_confirmed'),
      jsonb_build_object('decisionLineId','422f0000-0000-4000-8000-000000000012','countLineProductId','42250000-0000-4000-8000-000000000008','decision','approve','seenDifferenceThousandths','1000','reasonCode','count_confirmed'),
      jsonb_build_object('decisionLineId','422f0000-0000-4000-8000-000000000013','countLineProductId','42250000-0000-4000-8000-000000000009','decision','approve','seenDifferenceThousandths','2000','reasonCode','count_confirmed'),
      jsonb_build_object('decisionLineId','422f0000-0000-4000-8000-000000000014','countLineProductId','42250000-0000-4000-8000-000000000010','decision','approve','seenDifferenceThousandths','1000','reasonCode','count_confirmed')))));
select is((select result->>'code' from multi_c1_reconciliation),'reconciliation_decided','C1 adjustments are canonically approved with exact capacities');
select lives_ok($$select public.close_shop_session_with_exception('42240000-0000-4000-8000-000000000004',3,
  '422d0000-0000-4000-8000-000000000010','device_or_system_failure',null,array['cash_count_missing'])$$,
  'S4 closes with eligible C1 count evidence');
select lives_ok($$select public.open_shop_session('42240000-0000-4000-8000-000000000005','42210000-0000-4000-8000-000000000001')$$,
  'Owner opens S5 after C1');
select lives_ok($$select public.activate_shop_session('42240000-0000-4000-8000-000000000005')$$,'S5 activates after C1');

-- Consume one C1 claim before C2 exists for Q3/Q4. Q3 keeps one unit of C1
-- claim capacity, while Q4 exhausts C1 and must later fall through to C2.
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table multi_q3_first(result jsonb);
insert into multi_q3_first select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000005',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',70,
  '42270000-0000-4000-8000-000000000124','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000032',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000032',
      'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
create temporary table multi_q4_first(result jsonb);
insert into multi_q4_first select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000005',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',71,
  '42270000-0000-4000-8000-000000000125','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000034',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000034',
      'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
select is((select result->>'code' from multi_q3_first),'sale_corrected','Q3 partial correction claims C1 before the later count exists');
select is((select result->>'code' from multi_q4_first),'sale_corrected','Q4 correction consumes its sole C1 capacity before the later count');
reset role;
select is((select quantity::text from public.sale_amendment_inventory_overlap_claims where amendment_id=
  (select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000124')),'1.000','Q3 reserves one of C1’s two units');
select is((select quantity::text from public.sale_amendment_inventory_overlap_claims where amendment_id=
  (select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000125')),'1.000','Q4 exhausts C1 capacity exactly once');

-- Sell Q2's post-C1 physical remainder and deactivate it. S5 count C2 then
-- records Q1 zero difference, Q2 explicit exclusion, and positive approved
-- proof for Q3/Q4. Q5's later missing line is injected only for the unknown
-- control below, then restored before deferred constraints are checked.
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select lives_ok($$select public.create_sale(pg_temp.env('42240000-0000-4000-8000-000000000005','42200000-0000-4000-8000-000000000001',
  '42230000-0000-4000-8000-000000000001',72,'42270000-0000-4000-8000-000000000126','sale.create',jsonb_build_object(
    'saleId','422a0000-0000-4000-8000-000000000037',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','422c0000-0000-4000-8000-000000000037','method','card','amountCents','2400','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','422b0000-0000-4000-8000-000000000037','productId','42250000-0000-4000-8000-000000000008',
      'pricingMode','fixed','quantityThousandths','2000','priceId','42260000-0000-4000-8000-000000000008','expectedLineTotalCents','2400'))),2))$$,
  'S5 sells Q2 down to the canonical inactive-zero exclusion');
select lives_ok($$select public.set_product_active('42250000-0000-4000-8000-000000000008',false)$$,
  'Q2 becomes inactive at zero expected stock before C2');
select lives_ok($$select public.begin_shop_closing_v2('42240000-0000-4000-8000-000000000005',3)$$,'S5 begins count C2');
reset role;
create temporary table multi_c2_expected as
  select product_id,coalesce(sum(quantity_delta),0) expected from public.inventory_movements
  where shop_id='42210000-0000-4000-8000-000000000001' group by product_id;
grant select on multi_c2_expected to authenticated;
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000002');
create temporary table multi_c2_scope(result jsonb);
insert into multi_c2_scope select public.list_count_scope('42210000-0000-4000-8000-000000000001','42240000-0000-4000-8000-000000000005');
create temporary table multi_c2_result(result jsonb);
insert into multi_c2_result select public.stock_count_submit(pg_temp.env('42240000-0000-4000-8000-000000000005',
  '42200000-0000-4000-8000-000000000002','42230000-0000-4000-8000-000000000002',73,
  '42270000-0000-4000-8000-000000000127','stock.count_submit',jsonb_build_object(
    'countId','422e0000-0000-4000-8000-000000000011',
    'closingAttemptSeq',((select result->'blindContext' from multi_c2_scope)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from multi_c2_scope),'localUnsyncedPhysicalCount',0,
    'lines',(select jsonb_agg(jsonb_build_object('productId',s.product_id::text,'unitCode',s.unit_code,
      'entryMarker',case when s.counted>0 then 'entered' else 'zero_confirmed' end,
      'countedQuantityThousandths',(s.counted*1000)::bigint::text) order by s.product_id)
      from (select (p.value->>'productId')::uuid product_id,p.value->>'unitCode' unit_code,
        coalesce((select e.expected from multi_c2_expected e where e.product_id=(p.value->>'productId')::uuid),0)
        +case (p.value->>'productId')::uuid
          when '42250000-0000-4000-8000-000000000009' then 1
          when '42250000-0000-4000-8000-000000000010' then 1 else 0 end counted
        from jsonb_array_elements((select result->'products' from multi_c2_scope)) p(value)) s))));
select is((select result->>'code' from multi_c2_result),'stock_count_recorded','C2 records later zero and positive product evidence');
reset role;
select is((select exclusion_reason||':'||evaluated_expected_quantity::text from public.stock_count_scope_exclusions
  where count_id='422e0000-0000-4000-8000-000000000011' and product_id='42250000-0000-4000-8000-000000000008'),
  'inactive_zero_expected:0.000','C2 contains canonical product-specific exclusion evidence');
select is((select difference::text from public.stock_count_lines where count_id='422e0000-0000-4000-8000-000000000011'
  and product_id='42250000-0000-4000-8000-000000000007'),'0.000','C2 independently records exact zero difference for Q1');
select is((select difference::text from public.stock_count_lines where count_id='422e0000-0000-4000-8000-000000000011'
  and product_id='42250000-0000-4000-8000-000000000009'),'1.000','C2 is a second positive proof for Q3');
set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table multi_c2_reconciliation(result jsonb);
insert into multi_c2_reconciliation select public.stock_reconciliation_decide(pg_temp.env('42240000-0000-4000-8000-000000000005',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',74,
  '42270000-0000-4000-8000-000000000128','stock.reconciliation_decide',jsonb_build_object(
    'decisionId','422f0000-0000-4000-8000-000000000015','countId','422e0000-0000-4000-8000-000000000011',
    'lines',jsonb_build_array(
      jsonb_build_object('decisionLineId','422f0000-0000-4000-8000-000000000015','countLineProductId','42250000-0000-4000-8000-000000000009','decision','approve','seenDifferenceThousandths','1000','reasonCode','count_confirmed'),
      jsonb_build_object('decisionLineId','422f0000-0000-4000-8000-000000000016','countLineProductId','42250000-0000-4000-8000-000000000010','decision','approve','seenDifferenceThousandths','1000','reasonCode','count_confirmed')))));
select is((select result->>'code' from multi_c2_reconciliation),'reconciliation_decided','C2 approvals are accepted with exact later count capacity');
select lives_ok($$select public.close_shop_session_with_exception('42240000-0000-4000-8000-000000000005',3,
  '422d0000-0000-4000-8000-000000000011','device_or_system_failure',null,array['cash_count_missing'])$$,
  'S5 closes with eligible C2 count evidence');
select lives_ok($$select public.open_shop_session('42240000-0000-4000-8000-000000000006','42210000-0000-4000-8000-000000000001')$$,
  'Owner opens S6 for the multiple-count corrections');
select lives_ok($$select public.activate_shop_session('42240000-0000-4000-8000-000000000006')$$,'S6 activates after C2');
reset role;

create temporary table multi_q5_c2_line as
  select * from public.stock_count_lines where count_id='422e0000-0000-4000-8000-000000000011'
    and product_id='42250000-0000-4000-8000-000000000011';
select is((select count(*)::int from multi_q5_c2_line),1,'C2 initially records the active zero-expected Q5 line');
set local session_replication_role=replica;
delete from public.stock_count_lines where count_id='422e0000-0000-4000-8000-000000000011'
  and product_id='42250000-0000-4000-8000-000000000011';
set local session_replication_role=origin;

select is((select disposition||':'||count_id::text||':'||decision_line_id::text from private.sale_correction_stock_overlap(
  '42210000-0000-4000-8000-000000000001','422a0000-0000-4000-8000-000000000030','sale_line',
  '422b0000-0000-4000-8000-000000000030','42240000-0000-4000-8000-000000000006',1.000)),
  'absorbed:422e0000-0000-4000-8000-000000000010:422f0000-0000-4000-8000-000000000011',
  'C1 full proof wins over later C2 zero difference for Q1');
select is((select disposition||':'||count_id::text||':'||decision_line_id::text from private.sale_correction_stock_overlap(
  '42210000-0000-4000-8000-000000000001','422a0000-0000-4000-8000-000000000031','sale_line',
  '422b0000-0000-4000-8000-000000000031','42240000-0000-4000-8000-000000000006',1.000)),
  'absorbed:422e0000-0000-4000-8000-000000000010:422f0000-0000-4000-8000-000000000012',
  'C1 full proof remains valid despite later C2 explicit exclusion for Q2');
select is((select disposition||':'||count_id::text||':'||decision_line_id::text from private.sale_correction_stock_overlap(
  '42210000-0000-4000-8000-000000000001','422a0000-0000-4000-8000-000000000033','sale_line',
  '422b0000-0000-4000-8000-000000000033','42240000-0000-4000-8000-000000000006',1.000)),
  'absorbed:422e0000-0000-4000-8000-000000000011:422f0000-0000-4000-8000-000000000015',
  'when C1 and C2 both have unconsumed proof, newest true proof C2 wins');
select is((select disposition||':'||count_id::text||':'||decision_line_id::text from private.sale_correction_stock_overlap(
  '42210000-0000-4000-8000-000000000001','422a0000-0000-4000-8000-000000000035','sale_line',
  '422b0000-0000-4000-8000-000000000035','42240000-0000-4000-8000-000000000006',1.000)),
  'absorbed:422e0000-0000-4000-8000-000000000011:422f0000-0000-4000-8000-000000000016',
  'exhausted C1 capacity does not hide the later valid C2 proof for Q4');
select is((select disposition from private.sale_correction_stock_overlap(
  '42210000-0000-4000-8000-000000000001','422a0000-0000-4000-8000-000000000036','sale_line',
  '422b0000-0000-4000-8000-000000000036','42240000-0000-4000-8000-000000000006',1.000)),
  'unknown','zero-difference C1 plus missing product evidence in C2 folds to UNKNOWN');
set local session_replication_role=replica;
insert into public.stock_count_lines(shop_id,count_id,product_id,unit_code,expected_quantity,counted_quantity,entry_marker)
  select shop_id,count_id,product_id,unit_code,expected_quantity,counted_quantity,entry_marker from multi_q5_c2_line;
set local session_replication_role=origin;
select is((select count(*)::int from public.stock_count_lines where count_id='422e0000-0000-4000-8000-000000000011'
  and product_id='42250000-0000-4000-8000-000000000011'),1,'Q5 raw absence control restores its canonical line before integrity checks');
select lives_ok($$select private.assert_stock_count_scope_total('42210000-0000-4000-8000-000000000001','422e0000-0000-4000-8000-000000000011')$$,
  'C2 satisfies total product-scope integrity before S6 begins');

set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
select is(pg_temp.multi_count_mutant_probe(
  $query$select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000006',
    '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',75,
    '42270000-0000-4000-8000-000000000130','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000030',
      'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000030',
        'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
      'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')))->>'code'$query$,
  '42270000-0000-4000-8000-000000000130'),'sale_corrected:1',
  'M1-D latest-only mutation is caught by its duplicate +1.000 correction_restore behavior and rolls back');
reset role;
select is((select count(*)::int from public.operations where operation_id='42270000-0000-4000-8000-000000000130'),0,
  'M1-D mutation probe leaves no operation residue');

set local role authenticated;
select pg_temp.act('42200000-0000-4000-8000-000000000001');
create temporary table multi_q1_correction(result jsonb);
insert into multi_q1_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000006',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',76,
  '42270000-0000-4000-8000-000000000131','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000030',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000030',
      'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
create temporary table multi_q2_correction(result jsonb);
insert into multi_q2_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000006',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',77,
  '42270000-0000-4000-8000-000000000132','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000031',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000031',
      'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
create temporary table multi_q3_second_correction(result jsonb);
insert into multi_q3_second_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000006',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',78,
  '42270000-0000-4000-8000-000000000133','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000033',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000033',
      'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
create temporary table multi_q4_second_correction(result jsonb);
insert into multi_q4_second_correction select public.correct_sale(pg_temp.env('42240000-0000-4000-8000-000000000006',
  '42200000-0000-4000-8000-000000000001','42230000-0000-4000-8000-000000000001',79,
  '42270000-0000-4000-8000-000000000134','sale.correct',jsonb_build_object('saleId','422a0000-0000-4000-8000-000000000035',
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','422b0000-0000-4000-8000-000000000035',
      'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','42250000-0000-4000-8000-000000000002','quantityThousandths','1000','pricingMode','fixed','priceId','42260000-0000-4000-8000-000000000002'))),
    'effectiveTenderCents',jsonb_build_object('cash','0','card','1200','credit','0'),'stockEffectAck','none')));
reset role;
select is((select result->>'code' from multi_q1_correction),'sale_corrected','two-count zero-difference correction commits through C1');
select is((select result->>'code' from multi_q2_correction),'sale_corrected','two-count exclusion correction commits through C1');
select is((select result->>'code' from multi_q3_second_correction),'sale_corrected','Q3 correction chooses the newest of two independently valid proofs');
select is((select result->>'code' from multi_q4_second_correction),'sale_corrected','Q4 correction uses C2 after C1 claim capacity is exhausted');
select is((select quantity::text||':'||count_id::text||':'||decision_line_id::text from public.sale_amendment_inventory_overlap_claims
  where amendment_id=(select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000131')),
  '1.000:422e0000-0000-4000-8000-000000000010:422f0000-0000-4000-8000-000000000011','Q1 claim attaches only to C1 and its approved decision');
select is((select count(*)::int from public.sale_amendment_inventory_overlap_claims c join public.sale_amendments a
  on a.shop_id=c.shop_id and a.id=c.amendment_id where a.operation_id='42270000-0000-4000-8000-000000000131'
    and c.count_id='422e0000-0000-4000-8000-000000000011'),0,'later zero-difference C2 receives no Q1 claim');
select is((select count(*)::int from public.sale_amendment_inventory_overlap_claims c join public.sale_amendments a
  on a.shop_id=c.shop_id and a.id=c.amendment_id where a.operation_id='42270000-0000-4000-8000-000000000132'
    and c.count_id='422e0000-0000-4000-8000-000000000011'),0,'later explicit-exclusion C2 receives no Q2 claim');
select is((select count(*)::int from public.sale_amendment_inventory_overlap_claims where amendment_id in
  (select id from public.sale_amendments where operation_id in ('42270000-0000-4000-8000-000000000133','42270000-0000-4000-8000-000000000134'))
    and count_id='422e0000-0000-4000-8000-000000000010'),0,'newer valid Q3/Q4 proofs receive no duplicate C1 claims');
select is((select count(*)::int from public.sale_amendment_inventory_overlap_claims where amendment_id in
  (select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000133')
    and count_id='422e0000-0000-4000-8000-000000000011' and decision_line_id='422f0000-0000-4000-8000-000000000015'),1,
  'Q3 uses exactly one newest proof claim from C2');
select is((select count(*)::int from public.sale_amendment_inventory_overlap_claims where amendment_id in
  (select id from public.sale_amendments where operation_id='42270000-0000-4000-8000-000000000134')
    and count_id='422e0000-0000-4000-8000-000000000011' and decision_line_id='422f0000-0000-4000-8000-000000000016'),1,
  'Q4 continues past exhausted C1 and claims remaining C2 capacity');
select is((select count(*)::int from public.inventory_movements where operation_id in
  ('42270000-0000-4000-8000-000000000131','42270000-0000-4000-8000-000000000132','42270000-0000-4000-8000-000000000133','42270000-0000-4000-8000-000000000134')
    and movement_type='correction_restore'),0,'all proven absorptions suppress duplicate correction_restore movements');
select is((select coalesce(sum(quantity_delta),0)::text from public.inventory_movements where product_id='42250000-0000-4000-8000-000000000007'),
  '2.000','Q1 stock stays at its measured physical quantity after C1 absorption');
select is((select coalesce(sum(quantity_delta),0)::text from public.inventory_movements where product_id='42250000-0000-4000-8000-000000000008'),
  '0.000','Q2 stock stays at zero after C1 absorption and the S5 sellout');
select is((select disposition from private.sale_correction_stock_overlap(
  '42210000-0000-4000-8000-000000000001','422a0000-0000-4000-8000-000000000030','sale_line',
  '422b0000-0000-4000-8000-000000000030','42240000-0000-4000-8000-000000000006',1.000)),
  'capacity_exceeded','a fully consumed C1 claim plus later zero C2 never reuses exhausted absorption capacity');

select lives_ok($$select private.assert_stock_count_scope_total('42210000-0000-4000-8000-000000000001','422e0000-0000-4000-8000-000000000010')$$,
  'C1 remains total after later product-specific claim fixtures');
select lives_ok($$select private.assert_stock_count_scope_total('42210000-0000-4000-8000-000000000001','422e0000-0000-4000-8000-000000000011')$$,
  'C2 remains total after raw-absence control is restored');
select * from finish();
rollback;
