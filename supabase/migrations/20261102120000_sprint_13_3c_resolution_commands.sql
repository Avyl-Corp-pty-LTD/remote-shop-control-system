begin;

do $preflight$
begin
  if to_regrole('rcss_resolution_writer') is null
     or to_regnamespace('rcss_resolution') is null
     or to_regprocedure('rcss_resolution.assert_writer_membership_shape()') is null
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_13_3c_precondition_failed';
  end if;
  if exists(select 1 from public.operation_types where code in
    ('resolution.verify','resolution.acknowledge','resolution.withdraw','recovery.claim_submit')) then
    raise exception 'sprint_13_3c_operation_type_preexists';
  end if;
end
$preflight$;

insert into public.operation_types(code,min_payload_version,max_payload_version) values
 ('resolution.verify',1,1),('resolution.acknowledge',1,1),('resolution.withdraw',1,1),('recovery.claim_submit',1,1);

create or replace function private.operation_execution_policy(p_operation_type text,p_payload_version integer)
returns jsonb language sql immutable set search_path=''
as $function$
  select case
    when p_operation_type in ('resolution.verify','resolution.acknowledge','resolution.withdraw','recovery.claim_submit') and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type in ('sale.refund.authorize','sale.refund.attempt_start','sale.refund.attempt_report',
      'sale.refund.finalize','sale.refund.cancel') and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='expense.record' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','checked_when_present','dependencies','allow_wait','missingSession','await','gate','expense_worker_v1')
    when p_operation_type='expense.record' and p_payload_version=2 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='purchase.record_emergency' and p_payload_version=2 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='purchase.receive' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='sale.correct' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    else jsonb_build_object('membershipProvenance','unchecked','dependencies','allow_wait','missingSession','await','gate',null)
  end
$function$;
revoke all on function private.operation_execution_policy(text,integer) from public,anon,authenticated,service_role;

-- Re-pin the existing cumulative capability assertion to the deliberate policy extension.
do $policy_repin$
declare source text; fingerprint text;
begin
  fingerprint:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),'sha256'),'hex');
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  source:=pg_catalog.replace(source,'69f1ed33a3e5e418601f51d1996a5582c1e4f213c73ea523bbb3a3277c8cd82c',fingerprint);
  if source not like '%'||fingerprint||'%' then raise exception 'sprint_13_3_operation_policy_repin_failed'; end if;
  execute source;
end
$policy_repin$;
revoke all on function private.assert_sprint13c_capabilities() from public,anon,authenticated,service_role;

create function rcss_resolution.no_external_effect_v1(p_type text,p_version integer)
returns boolean language sql immutable set search_path=''
as $function$
  select (p_type,p_version) in (
    ('cash.count',1),('cash.count',2),('stock.count_submit',1),('stock.reconciliation_decide',1),
    ('purchase.record',1),('inventory.opening_balance',1),
    ('sale.refund.authorize',1),('sale.refund.attempt_report',1),('sale.refund.finalize',1),('sale.refund.cancel',1),
    ('resolution.verify',1),('resolution.acknowledge',1),('resolution.withdraw',1),('recovery.claim_submit',1))
$function$;
revoke all on function rcss_resolution.no_external_effect_v1(text,integer) from public,anon,authenticated,service_role;

create function rcss_resolution.resolution_exposure_v1(p_shop uuid,p_type text,p_version integer,p_payload jsonb)
returns table(line_no smallint,domain text,product_id uuid,claimed_amount_cents bigint,claimed_quantity numeric,derivation_status text)
language plpgsql stable security definer set search_path=''
as $function$
declare parsed jsonb; line jsonb; tender jsonb; product uuid; product_kind text; n smallint:=0; qty numeric; amount numeric;
begin
  if p_type='sale.create' then
    if p_payload is null then line_no:=1; domain:='unknown'; derivation_status:='payload_missing'; return next; return; end if;
    if p_version not in (1,2,3) then line_no:=1; domain:='unknown'; derivation_status:='version_unsupported'; return next; return; end if;
    parsed:=case p_version when 1 then private.parse_sale_payload_v1(p_payload)
      when 2 then private.parse_sale_payload_v2(p_payload) else private.parse_sale_payload_v3(p_payload) end;
    if parsed is null then line_no:=1; domain:='unknown'; derivation_status:='payload_invalid'; return next; return; end if;
    for line in select distinct on ((x.value->>'productId') collate "C") x.value
      from jsonb_array_elements(parsed->'lines') x(value)
      order by (x.value->>'productId') collate "C",(x.value->>'lineId') collate "C" loop
      product:=(line->>'productId')::uuid;
      select p.kind::text into product_kind from public.products p where p.shop_id=p_shop and p.id=product;
      n:=n+1;
      if product_kind is null then
        line_no:=n; domain:='unknown'; product_id:=null; derivation_status:='product_unresolved';
      elsif product_kind='physical' then
        select sum((x.value->>'quantityThousandths')::numeric)/1000 into qty
          from jsonb_array_elements(parsed->'lines') x(value) where (x.value->>'productId')::uuid=product;
        line_no:=n; domain:='goods'; product_id:=product; claimed_quantity:=qty; derivation_status:='derived';
      elsif product_kind='digital_service' then
        select sum((x.value->>'quantityThousandths')::numeric)/1000 into qty
          from jsonb_array_elements(parsed->'lines') x(value) where (x.value->>'productId')::uuid=product;
        line_no:=n; domain:='service'; product_id:=product; claimed_quantity:=qty; derivation_status:='derived';
      else
        line_no:=n; domain:='unknown'; product_id:=null; derivation_status:='kind_unrecognised';
      end if;
      return next;
    end loop;
    if p_version=1 then
      n:=n+1; line_no:=n; domain:='unknown'; product_id:=null; claimed_amount_cents:=null; claimed_quantity:=null; derivation_status:='tender_unspecified'; return next;
    else
      for tender in select value from jsonb_array_elements(parsed->'payments') order by value->>'method' collate "C" loop
        n:=n+1; line_no:=n; product_id:=null; claimed_quantity:=null;
        claimed_amount_cents:=(tender->>'amountCents')::bigint;
        domain:=case tender->>'method' when 'cash' then 'cash' when 'card' then 'external_payment' when 'credit' then 'credit_receivable' else 'unknown' end;
        derivation_status:='derived'; return next;
      end loop;
    end if;
    return;
  elsif rcss_resolution.no_external_effect_v1(p_type,p_version) then
    line_no:=1; domain:='none'; product_id:=null; claimed_amount_cents:=null; claimed_quantity:=null; derivation_status:='no_external_effect_by_type'; return next; return;
  elsif p_type='expense.record' and p_version=2 then
    if not private.expense_payload_v2_valid(p_payload) then line_no:=1; domain:='unknown'; derivation_status:='payload_invalid'; return next; return; end if;
    line_no:=1; domain:=case p_payload->>'paymentSource' when 'till_cash' then 'cash' when 'non_till' then 'external_payment' else 'unknown' end;
    derivation_status:='derived'; return next; return;
  elsif p_type='expense.record' and p_version=1 then
    line_no:=1; domain:='unknown'; derivation_status:='derivation_unsupported'; return next; return;
  elsif p_type='credit.repayment.record' and p_version=1 then
    line_no:=1; domain:=case p_payload->>'method' when 'cash' then 'cash' when 'card' then 'external_payment' else 'unknown' end;
    derivation_status:='derived'; return next; return;
  elsif p_type='bank_deposit.record' and p_version=1 then
    line_no:=1; domain:='cash'; derivation_status:='derived'; return next; return;
  elsif p_type='sale.refund.attempt_start' and p_version=1 then
    line_no:=1; domain:=case p_payload->>'method' when 'cash' then 'cash' when 'card' then 'external_payment' else 'unknown' end;
    derivation_status:='derived'; return next; return;
  elsif (p_type='purchase.record_emergency' and p_version in (1,2))
     or (p_type in ('purchase.receive','inventory.convert','inventory.write_off','sale.correct') and p_version=1) then
    line_no:=1; domain:='unknown'; derivation_status:='derivation_unsupported'; return next; return;
  else
    line_no:=1; domain:='unknown'; derivation_status:='type_unsupported'; return next; return;
  end if;
end
$function$;
revoke all on function rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb) from public,anon,authenticated,service_role;

create function rcss_resolution.resolution_residue_present(p_shop uuid,p_operation uuid)
returns boolean language sql stable security definer set search_path=''
as $function$
  select exists(select 1 from public.sales x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.sale_payments x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.credit_obligations x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.sale_amendments x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.expenses x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.bank_deposits x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.cash_counts x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.cash_movements x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.credit_repayments x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.purchases x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.receipts x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.inventory_openings x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.inventory_conversions x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.stock_write_offs x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.inventory_movements x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.stock_counts x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from public.stock_reconciliation_decisions x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from private.sale_refund_authorizations x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from private.sale_refund_authorization_transitions x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from private.sale_refund_attempts x where x.shop_id=p_shop and x.start_operation_id=p_operation)
    or exists(select 1 from private.sale_refund_attempt_reports x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from private.sale_refund_finalization_phases x where x.shop_id=p_shop and x.operation_id=p_operation)
    or exists(select 1 from private.sale_refund_completions x where x.shop_id=p_shop and x.completion_operation_id=p_operation)
    or exists(select 1 from private.sale_refund_payouts x where x.shop_id=p_shop and x.completion_operation_id=p_operation)
$function$;
revoke all on function rcss_resolution.resolution_residue_present(uuid,uuid) from public,anon,authenticated,service_role;

-- Kernel bridges are the only path from the restricted writer to the
-- canonical operation kernel. They bind the normal idempotency fence and
-- preserve the repository's membership -> operation -> shop -> subject order.
create or replace function rcss_resolution.resolution_begin(p_envelope jsonb,p_type text)
returns jsonb language plpgsql volatile security definer set search_path=''
as $function$
declare begun jsonb; parsed jsonb; op public.operations;
begin
  if p_type not in ('resolution.verify','resolution.acknowledge','resolution.withdraw','recovery.claim_submit')
    or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'resolution_boundary_changed' using errcode='P0001';
  end if;
  begun:=private.begin_operation(p_envelope,p_type);
  if begun->>'kind'<>'execute' then return begun; end if;
  parsed:=private.parse_operation_envelope(p_envelope);
  select o.* into op from public.operations o where o.shop_id=(parsed->>'shop_id')::uuid
    and o.operation_id=(parsed->>'operation_id')::uuid;
  return begun||jsonb_build_object('shopId',op.shop_id,'sessionId',op.shop_session_id,
    'actorId',op.actor_user_id,'actorRole',op.actor_role,'deviceId',op.device_id,'operationType',op.operation_type,
    'payload',parsed->'payload');
end
$function$;
revoke all on function rcss_resolution.resolution_begin(jsonb,text) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_begin(jsonb,text) to rcss_resolution_writer;

create or replace function rcss_resolution.resolution_finish(p_shop uuid,p_operation uuid,p_state text,p_code text,p_metadata jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $function$
begin
  if p_state='accepted' and (current_setting('avyl.resolution_write',true) is null
      or not exists(select 1 from public.operations o where o.shop_id=p_shop and o.operation_id=p_operation
        and ((o.operation_type='recovery.claim_submit' and exists(select 1 from rcss_resolution.local_recovery_claims c
          where c.shop_id=p_shop and c.submit_operation_id=p_operation and c.creation_xid=pg_current_xact_id()))
          or (o.operation_type in ('resolution.verify','resolution.acknowledge','resolution.withdraw') and exists(
            select 1 from rcss_resolution.resolution_records r where r.shop_id=p_shop and r.operation_id=p_operation
              and r.creation_xid=pg_current_xact_id()))))) then
    raise exception 'resolution_record_link_missing' using errcode='23514';
  end if;
  if not exists(select 1 from public.operations o where o.shop_id=p_shop and o.operation_id=p_operation
      and o.state='claimed' and o.operation_type in ('resolution.verify','resolution.acknowledge','resolution.withdraw','recovery.claim_submit')
      and current_setting('avyl.operation_claim',true)=p_shop::text||':'||p_operation::text) then
    raise exception 'resolution_operation_claim_invalid' using errcode='42501';
  end if;
  return private.finish_operation(p_shop,p_operation,p_state,p_code,p_metadata);
end
$function$;
revoke all on function rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb) to rcss_resolution_writer;

create function rcss_resolution.resolution_lock_context(p_shop uuid,p_session uuid)
returns boolean language plpgsql volatile security definer set search_path=''
as $function$
declare latest_session uuid;
begin
  perform 1 from public.shops s where s.id=p_shop for share;
  if not found then return false; end if;
  select s.id into latest_session from public.shop_sessions s
   where s.shop_id=p_shop order by s.session_ordinal desc nulls last,s.opened_at desc,s.id desc limit 1;
  return exists(select 1 from public.shop_sessions s where s.shop_id=p_shop and s.id=p_session
    and s.state='active' and s.id=latest_session);
end
$function$;
revoke all on function rcss_resolution.resolution_lock_context(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_lock_context(uuid,uuid) to rcss_resolution_writer;

-- R1 returns one statement snapshot of eligibility, predecessor and derived
-- exposures. It deliberately leaves all money, credit and service rows open.
create or replace function rcss_resolution.resolution_snapshot(p_shop uuid,p_kind text,p_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare op public.operations; claim_row rcss_resolution.local_recovery_claims;
  latest rcss_resolution.resolution_records; rows_value jsonb; fp bytea; claim_payload jsonb;
  canonical public.operations; sequence_op public.operations; claim_code text; proof_op uuid;
begin
  if p_kind='local_claim' then
    select c.* into claim_row from rcss_resolution.local_recovery_claims c where c.shop_id=p_shop and c.id=p_id;
    if not found then return jsonb_build_object('found',false); end if;
    select r.* into latest from rcss_resolution.resolution_records r where r.shop_id=p_shop
      and r.subject_kind='local_claim' and r.subject_claim_id=p_id order by r.seq desc limit 1;
    if claim_row.parse_status='unparseable' then
      rows_value:=jsonb_build_array(jsonb_build_object('lineNo',1,'domain','unknown','productId',null,
        'derivationStatus','claim_unparseable','tier','unresolved','code','claim_unparseable',
        'classificationCode','claim_unparseable','detail',null,'proofCountId',null,'proofDecisionLineId',null,
        'proofDecisionOperationId',null,'proofMovementId',null,'proofOperationId',null));
    else
      select p.payload into claim_payload from rcss_resolution.local_recovery_claim_payloads p
        where p.shop_id=p_shop and p.claim_id=p_id;
      select o.* into canonical from public.operations o where o.shop_id=p_shop and o.operation_id=claim_row.original_operation_id;
      select o.* into sequence_op from public.operations o where o.shop_id=p_shop and o.device_id=claim_row.device_id
        and o.local_sequence=claim_row.original_local_sequence and o.operation_id<>claim_row.original_operation_id;
      if found then claim_code:='device_sequence_held_by_different_operation'; proof_op:=sequence_op.operation_id;
      elsif canonical.operation_id is not null and (canonical.semantic_hash<>claim_row.semantic_hash
          or canonical.actor_user_id<>claim_row.claimed_actor_user_id or canonical.operation_type<>claim_row.operation_type
          or canonical.payload_version<>claim_row.payload_version) then
        claim_code:='operation_id_held_by_different_operation'; proof_op:=canonical.operation_id;
      elsif canonical.operation_id is not null and canonical.state='accepted' then
        claim_code:='claim_matches_accepted_operation'; proof_op:=canonical.operation_id;
      elsif canonical.operation_id is not null and canonical.state in ('needs_attention','rejected') then
        claim_code:='claim_tracked_by_operation'; proof_op:=canonical.operation_id;
      elsif canonical.operation_id is not null then claim_code:='canonical_operation_not_terminal'; proof_op:=canonical.operation_id;
      else claim_code:='no_canonical_operation'; end if;
      select coalesce(jsonb_agg(jsonb_build_object('lineNo',e.line_no,'domain',e.domain,'productId',e.product_id,
        'claimedAmountCents',e.claimed_amount_cents,'claimedQuantity',e.claimed_quantity,
        'derivationStatus',e.derivation_status,'tier',case when claim_code='claim_matches_accepted_operation' then 'verified' else 'unresolved' end,
        'code',claim_code,'classificationCode',claim_code,'proofCountId',null,'proofDecisionLineId',null,
        'proofDecisionOperationId',null,'proofMovementId',null,'proofOperationId',proof_op,'detail',null)
        order by e.line_no),'[]'::jsonb) into rows_value
        from rcss_resolution.resolution_exposure_v1(p_shop,claim_row.operation_type,claim_row.payload_version,claim_payload) e;
    end if;
    fp:=sha256(convert_to(private.canonical_json_text(rows_value),'UTF8'));
    return jsonb_build_object('found',true,'eligible',true,'state','local_claim',
      'latestSeq',coalesce(latest.seq,0),'latestRecordId',latest.id,'latestKind',latest.record_kind,
      'latestAckActive',coalesce(latest.ack_active,false),'latestCloses',coalesce(latest.closes_subject,false),
      'latestFingerprint',case when latest.id is null then null else encode(latest.exposure_fingerprint,'hex') end,
      'fingerprint',encode(fp,'hex'),'rows',rows_value,'latestAckReason',latest.ack_reason_code,
      'latestAckSetBy',latest.ack_set_by_record_id,
      'latestLinks',coalesce((select jsonb_agg(l.linked_operation_id order by l.linked_operation_id)
        from rcss_resolution.resolution_links l where l.shop_id=p_shop and l.record_id=latest.id),'[]'::jsonb));
  end if;
  if p_kind<>'operation' then return jsonb_build_object('found',false); end if;
  select o.* into op from public.operations o where o.shop_id=p_shop and o.operation_id=p_id;
  if not found then return jsonb_build_object('found',false); end if;
  select r.* into latest from rcss_resolution.resolution_records r
    where r.shop_id=p_shop and r.subject_kind='operation' and r.subject_operation_id=p_id
    order by r.seq desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object(
      'lineNo',e.line_no,'domain',e.domain,'productId',e.product_id,
      'claimedAmountCents',e.claimed_amount_cents,'claimedQuantity',e.claimed_quantity,
      'derivationStatus',e.derivation_status,'tier',x.tier,'code',x.code,
      'classificationCode',x.code,'proofCountId',x.proof_count_id,
      'proofDecisionLineId',x.proof_decision_line_id,
      'proofDecisionOperationId',x.proof_decision_operation_id,
      'proofMovementId',x.proof_movement_id,'proofOperationId',null,'detail',x.detail)
      order by e.line_no),'[]'::jsonb) into rows_value
  from rcss_resolution.resolution_exposure_v1(p_shop,op.operation_type,op.payload_version,
       (select p.payload from public.operation_payloads p where p.shop_id=p_shop and p.operation_id=p_id)) e
  cross join lateral (
    select case
      when e.domain='none' and op.state in ('needs_attention','rejected')
        and not rcss_resolution.resolution_residue_present(p_shop,p_id) then 'verified'
      when e.domain='goods' and op.operation_type='sale.create'
        and g.code='represented_by_count_adjustment' then 'verified'
      else 'unresolved' end as tier,
      case
        when e.domain='none' and op.state in ('needs_attention','rejected')
          and not rcss_resolution.resolution_residue_present(p_shop,p_id) then 'no_external_effect_by_type'
        when e.domain='none' or rcss_resolution.resolution_residue_present(p_shop,p_id) then 'canonical_residue_present'
        when e.domain='goods' and op.operation_type='sale.create' then coalesce(g.code,'no_later_count')
        else 'no_canonical_proof_available' end as code,
      g.proof_count_id,g.proof_decision_line_id,g.proof_decision_operation_id,g.proof_movement_id,
      g.detail
    from (select 1) q
    left join lateral rcss_resolution.resolution_goods_count_disposition(p_shop,p_id,e.product_id) g
      on e.domain='goods' and op.operation_type='sale.create'
  ) x;
  if rcss_resolution.resolution_residue_present(p_shop,p_id) then
    rows_value:=rows_value||jsonb_build_array(jsonb_build_object('lineNo',jsonb_array_length(rows_value)+1,
      'domain','integrity','productId',null,'derivationStatus','canonical_residue_present',
      'tier','unresolved','code','canonical_residue_present','classificationCode','canonical_residue_present',
      'detail',null,'proofCountId',null,'proofDecisionLineId',null,'proofDecisionOperationId',null,
      'proofMovementId',null,'proofOperationId',null));
  end if;
  fp:=sha256(convert_to(private.canonical_json_text(rows_value),'UTF8'));
  return jsonb_build_object('found',true,'eligible',rcss_resolution.resolution_subject_eligible(p_shop,p_kind,p_id),
    'state',op.state,'operationType',op.operation_type,'payloadVersion',op.payload_version,
    'latestSeq',coalesce(latest.seq,0),'latestRecordId',latest.id,'latestKind',latest.record_kind,
    'latestAckActive',coalesce(latest.ack_active,false),'latestCloses',coalesce(latest.closes_subject,false),
    'latestFingerprint',case when latest.id is null then null else encode(latest.exposure_fingerprint,'hex') end,
    'fingerprint',encode(fp,'hex'),'rows',rows_value,
    'latestAckReason',latest.ack_reason_code,'latestAckSetBy',latest.ack_set_by_record_id,
    'latestLinks',coalesce((select jsonb_agg(l.linked_operation_id order by l.linked_operation_id)
      from rcss_resolution.resolution_links l where l.shop_id=p_shop and l.record_id=latest.id),'[]'::jsonb));
end
$function$;
revoke all on function rcss_resolution.resolution_snapshot(uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_snapshot(uuid,text,uuid) to rcss_resolution_writer;

-- W5 is the sole writer-owned primitive. Its argument is data, not SQL, and
-- the role has INSERT only on these five append-only tables.
create or replace function rcss_resolution.resolution_append(p_record jsonb,p_rows jsonb,p_links uuid[])
returns uuid language plpgsql volatile security definer set search_path=''
as $function$
declare rid uuid:=(p_record->>'id')::uuid; shop uuid:=(p_record->>'shopId')::uuid;
  opid uuid:=(p_record->>'operationId')::uuid; xid_value xid8:=pg_current_xact_id();
begin
  if current_user<>'rcss_resolution_writer' or jsonb_typeof(p_rows)<>'array'
     or jsonb_array_length(p_rows) not between 1 and 400
     or current_setting('avyl.operation_claim',true) is distinct from shop::text||':'||opid::text then
    raise exception 'resolution_append_context_invalid' using errcode='42501';
  end if;
  perform set_config('avyl.resolution_write',shop::text||':'||opid::text||':'||xid_value::text,true);
  insert into rcss_resolution.resolution_records(shop_id,id,subject_kind,subject_operation_id,subject_claim_id,seq,
    record_kind,reason_code,classifier_version,operation_id,session_id,actor_user_id,actor_role,
    exposure_fingerprint,closes_subject,ack_active,supersedes_record_id,supersedes_seq,
    ack_reason_code,ack_set_by_record_id,note)
  values(shop,rid,p_record->>'subjectKind',
    case when p_record->>'subjectKind'='operation' then nullif(p_record->>'subjectId','')::uuid else null end,
    case when p_record->>'subjectKind'='local_claim' then nullif(p_record->>'subjectId','')::uuid else null end,
    (p_record->>'seq')::integer,p_record->>'recordKind',p_record->>'reasonCode',
    'rcss.resolution.exposure.v1',opid,(p_record->>'sessionId')::uuid,(p_record->>'actorId')::uuid,
    'owner',(decode(p_record->>'fingerprint','hex')),(p_record->>'closesSubject')::boolean,
    (p_record->>'ackActive')::boolean,nullif(p_record->>'supersedesRecordId','')::uuid,
    nullif(p_record->>'supersedesSeq','')::integer,nullif(p_record->>'ackReasonCode',''),
    nullif(p_record->>'ackSetByRecordId','')::uuid,nullif(p_record->>'note',''));
  insert into rcss_resolution.resolution_dispositions(shop_id,record_id,line_no,domain,product_id,tier,code,
    classification_code,derivation_status,proof_count_id,proof_decision_line_id,proof_decision_operation_id,
    proof_movement_id,proof_operation_id,claimed_amount_cents,claimed_quantity,detail)
  select shop,rid,(x->>'lineNo')::smallint,x->>'domain',nullif(x->>'productId','')::uuid,x->>'tier',
    x->>'code',x->>'classificationCode',x->>'derivationStatus',nullif(x->>'proofCountId','')::uuid,
    nullif(x->>'proofDecisionLineId','')::uuid,nullif(x->>'proofDecisionOperationId','')::uuid,
    nullif(x->>'proofMovementId','')::uuid,nullif(x->>'proofOperationId','')::uuid,
    nullif(x->>'claimedAmountCents','')::bigint,nullif(x->>'claimedQuantity','')::numeric,
    nullif(x->>'detail','') from jsonb_array_elements(p_rows) x;
  if coalesce(cardinality(p_links),0)>0 then
    insert into rcss_resolution.resolution_links(shop_id,record_id,linked_operation_id)
      select shop,rid,x from unnest(p_links) x;
  end if;
  return rid;
end
$function$;
revoke all on function rcss_resolution.resolution_append(jsonb,jsonb,uuid[]) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_append(jsonb,jsonb,uuid[]) to rcss_resolution_writer;
grant create on schema rcss_resolution to rcss_resolution_writer;
alter function rcss_resolution.resolution_append(jsonb,jsonb,uuid[]) owner to rcss_resolution_writer;
revoke create on schema rcss_resolution from rcss_resolution_writer;

-- R6 validates the complete row set against a fresh canonical derivation.  It
-- is called once before finishing and again by a deferred commit trigger.
create or replace function rcss_resolution.assert_resolution_record(p_shop uuid,p_record uuid)
returns boolean language plpgsql stable security definer set search_path=''
as $function$
declare r rcss_resolution.resolution_records; snap jsonb; actual_count integer; expected_count integer;
begin
  select x.* into r from rcss_resolution.resolution_records x where x.shop_id=p_shop and x.id=p_record;
  if not found then return false; end if;
  snap:=rcss_resolution.resolution_snapshot(p_shop,r.subject_kind,r.subject_id);
  if coalesce((snap->>'found')::boolean,false) is not true
     or decode(snap->>'fingerprint','hex') is distinct from r.exposure_fingerprint
     or r.classifier_version<>'rcss.resolution.exposure.v1'
     or (snap->>'latestRecordId')::uuid is distinct from r.id
     or (snap->>'latestSeq')::integer is distinct from r.seq then return false; end if;
  select count(*) into actual_count from rcss_resolution.resolution_dispositions d
    where d.shop_id=p_shop and d.record_id=p_record;
  expected_count:=jsonb_array_length(snap->'rows');
  if actual_count<>expected_count or actual_count not between 1 and 400 then return false; end if;

  if exists(
    select 1 from rcss_resolution.resolution_dispositions d
    left join lateral (select x from jsonb_array_elements(snap->'rows') x
      where (x->>'lineNo')::integer=d.line_no limit 1) e on true
    where d.shop_id=p_shop and d.record_id=p_record and (
      e.x is null or d.domain is distinct from e.x->>'domain'
      or d.product_id is distinct from nullif(e.x->>'productId','')::uuid
      or d.classification_code is distinct from e.x->>'code'
      or d.derivation_status is distinct from e.x->>'derivationStatus'
      or d.proof_count_id is distinct from nullif(e.x->>'proofCountId','')::uuid
      or d.proof_decision_line_id is distinct from nullif(e.x->>'proofDecisionLineId','')::uuid
      or d.proof_decision_operation_id is distinct from nullif(e.x->>'proofDecisionOperationId','')::uuid
      or d.proof_movement_id is distinct from nullif(e.x->>'proofMovementId','')::uuid
      or d.proof_operation_id is distinct from nullif(e.x->>'proofOperationId','')::uuid
      or (d.tier='verified' and (e.x->>'tier'<>'verified' or d.code is distinct from e.x->>'code'))
      or (d.tier='unresolved' and (e.x->>'tier'='verified' or d.code is distinct from e.x->>'code'))
      or (d.tier='acknowledged' and (e.x->>'tier'='verified' or d.code<>'owner_acknowledged'))
      or d.claimed_amount_cents is distinct from nullif(e.x->>'claimedAmountCents','')::bigint
      or d.claimed_quantity is distinct from nullif(e.x->>'claimedQuantity','')::numeric
      or d.detail is distinct from nullif(e.x->>'detail','')
    )
  ) then return false; end if;

  if r.closes_subject is distinct from not exists(select 1 from rcss_resolution.resolution_dispositions d
      where d.shop_id=p_shop and d.record_id=p_record and d.tier<>'verified') then return false; end if;
  if r.ack_active and exists(select 1 from rcss_resolution.resolution_dispositions d
      where d.shop_id=p_shop and d.record_id=p_record and d.tier='unresolved') then return false; end if;
  -- An acknowledged disposition is valid only when this record carries an
  -- active acknowledgement written by an Owner in this same subject chain.
  -- The CHECK constraint pairs tier/code; this assertion binds that pair to
  -- canonical authority and prevents a verifier from manufacturing consent.
  if exists(select 1 from rcss_resolution.resolution_dispositions d
      where d.shop_id=p_shop and d.record_id=p_record and d.tier='acknowledged')
     and (not r.ack_active or not exists(
       select 1 from rcss_resolution.resolution_records acknowledgement
        where acknowledgement.shop_id=r.shop_id
          and acknowledgement.id=r.ack_set_by_record_id
          and acknowledgement.subject_kind=r.subject_kind
          and acknowledgement.subject_id=r.subject_id
          and acknowledgement.record_kind='acknowledge'
          and acknowledgement.actor_role='owner'
          and acknowledgement.ack_active
          and acknowledgement.ack_set_by_record_id=acknowledgement.id
          and acknowledgement.seq<=r.seq)) then return false; end if;
  if r.reason_code='corrected_by_separate_command' and
     (select count(*) from rcss_resolution.resolution_links l where l.shop_id=p_shop and l.record_id=p_record) not between 1 and 10 then
    return false;
  end if;
  if not r.ack_active and exists(select 1 from rcss_resolution.resolution_links l where l.shop_id=p_shop and l.record_id=p_record) then
    return false;
  end if;

  if r.seq=1 then
    if r.supersedes_record_id is not null then return false; end if;
  else
    if (select count(*) from rcss_resolution.resolution_records x where x.shop_id=p_shop
        and x.subject_kind=r.subject_kind and x.subject_id=r.subject_id)<>r.seq
       or not exists(select 1 from rcss_resolution.resolution_records p where p.shop_id=p_shop
          and p.id=r.supersedes_record_id and p.subject_kind=r.subject_kind and p.subject_id=r.subject_id
          and p.seq=r.seq-1) then return false; end if;
    if exists(select 1 from rcss_resolution.resolution_dispositions prior
      where prior.shop_id=p_shop and prior.record_id=r.supersedes_record_id and prior.tier='verified'
      and not exists(select 1 from rcss_resolution.resolution_dispositions next_row
        where next_row.shop_id=p_shop and next_row.record_id=p_record
          and next_row.line_no=prior.line_no and next_row.tier='verified'
          and next_row.domain=prior.domain and next_row.product_id is not distinct from prior.product_id
          and next_row.code=prior.code and next_row.classification_code=prior.classification_code
          and next_row.proof_count_id is not distinct from prior.proof_count_id
          and next_row.proof_decision_line_id is not distinct from prior.proof_decision_line_id
          and next_row.proof_decision_operation_id is not distinct from prior.proof_decision_operation_id
          and next_row.proof_movement_id is not distinct from prior.proof_movement_id
          and next_row.proof_operation_id is not distinct from prior.proof_operation_id)) then return false; end if;
  end if;
  return true;
end
$function$;
revoke all on function rcss_resolution.assert_resolution_record(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.assert_resolution_record(uuid,uuid) to rcss_resolution_writer;

create or replace function rcss_resolution.check_resolution_record_commit()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
  if not rcss_resolution.assert_resolution_record(new.shop_id,new.id) then
    raise exception 'resolution_record_commit_invalid' using errcode='23514';
  end if;
  return null;
end
$function$;
revoke all on function rcss_resolution.check_resolution_record_commit() from public,anon,authenticated,service_role;
drop trigger if exists resolution_record_complete_at_commit on rcss_resolution.resolution_records;
create constraint trigger resolution_record_complete_at_commit
  after insert on rcss_resolution.resolution_records deferrable initially deferred
  for each row execute function rcss_resolution.check_resolution_record_commit();

create or replace function public.resolution_verify(p_envelope jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $function$
declare started jsonb; payload jsonb; snap jsonb; rows_value jsonb; item jsonb; links uuid[];
  shop uuid; sid uuid; actor uuid; opid uuid; subject uuid; subject_kind text; expected_seq integer; seq_value integer;
  rid uuid:=gen_random_uuid(); closes boolean; ack boolean; ack_reason text; ack_by uuid;
  previous uuid; reason text; unchanged boolean;
begin
  started:=rcss_resolution.resolution_begin(p_envelope,'resolution.verify');
  if started->>'kind'<>'execute' then return started; end if;
  shop:=(started->>'shopId')::uuid; sid:=(started->>'sessionId')::uuid;
  actor:=(started->>'actorId')::uuid; opid:=(started->>'operationId')::uuid; payload:=started->'payload';
  if started->>'actorRole'<>'owner' then return rcss_resolution.resolution_finish(shop,opid,'rejected','not_authorized','{}'); end if;
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>4
     or not(payload?'subjectKind' and payload?'subjectId' and payload?'expectedResolutionSeq' and payload?'reasonCode')
     or payload->>'subjectKind' not in ('operation','local_claim') or payload->>'subjectId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or jsonb_typeof(payload->'expectedResolutionSeq')<>'number'
     or (payload->>'expectedResolutionSeq') !~ '^(0|[1-9][0-9]*)$'
     or (case when (payload->>'expectedResolutionSeq') ~ '^[0-9]{1,10}$'
       then (payload->>'expectedResolutionSeq')::numeric>2147483646 else true end)
     or payload->>'reasonCode' not in ('initial_review','recheck_after_count_decision','recheck_after_new_operation','recheck_other') then
    return rcss_resolution.resolution_finish(shop,opid,'rejected','invalid_payload','{}');
  end if;
  subject:=(payload->>'subjectId')::uuid; subject_kind:=payload->>'subjectKind'; expected_seq:=(payload->>'expectedResolutionSeq')::integer;
  reason:=payload->>'reasonCode';
  if not rcss_resolution.resolution_lock_context(shop,sid) then
    return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_session_stale','{}');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('resolution-subject:'||shop::text||':'||subject_kind||':'||subject::text,0));
  snap:=rcss_resolution.resolution_snapshot(shop,subject_kind,subject);
  if not coalesce((snap->>'found')::boolean,false) then
    return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_subject_not_found','{}');
  end if;
  if not coalesce((snap->>'eligible')::boolean,false) then
    return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_subject_ineligible','{}');
  end if;
  seq_value:=(snap->>'latestSeq')::integer;
  if expected_seq<>seq_value then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_seq_stale','{}'); end if;
  if coalesce((snap->>'latestCloses')::boolean,false) then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_closed','{}'); end if;
  if seq_value>0 and snap->>'latestFingerprint'=snap->>'fingerprint' then
    return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_unchanged','{}');
  end if;
  rows_value:=snap->'rows'; ack:=coalesce((snap->>'latestAckActive')::boolean,false);
  ack_reason:=nullif(snap->>'latestAckReason',''); ack_by:=nullif(snap->>'latestAckSetBy','')::uuid;
  previous:=nullif(snap->>'latestRecordId','')::uuid;
  select coalesce(array_agg(value::text::uuid order by value::text collate "C"),'{}'::uuid[])
    into links from jsonb_array_elements_text(coalesce(snap->'latestLinks','[]'::jsonb)) value;
  select coalesce(jsonb_agg(case when x->>'tier'='verified' or not ack then x else
      jsonb_set(jsonb_set(x,'{tier}','"acknowledged"'::jsonb),'{code}','"owner_acknowledged"'::jsonb)
      end order by (x->>'lineNo')::integer),'[]'::jsonb),
    coalesce(bool_and(x->>'tier'='verified'),false)
    into rows_value,closes from jsonb_array_elements(rows_value) x;
  -- Resolve close state from the final row projection, including a zero-row guard.
  closes:=jsonb_array_length(rows_value)>0 and not exists(
    select 1 from jsonb_array_elements(rows_value) x where x->>'tier'<>'verified');
  if ack then rows_value:= (select jsonb_agg(case when x->>'tier'='verified' then x else
      jsonb_set(jsonb_set(x,'{tier}','"acknowledged"'::jsonb),'{code}','"owner_acknowledged"'::jsonb)
      end order by (x->>'lineNo')::integer) from jsonb_array_elements(snap->'rows') x); end if;
  perform rcss_resolution.resolution_append(jsonb_build_object('id',rid,'shopId',shop,'operationId',opid,
    'subjectKind',subject_kind,'subjectId',subject,'seq',seq_value+1,'recordKind','verify','reasonCode',reason,
    'sessionId',sid,'actorId',actor,'fingerprint',snap->>'fingerprint','closesSubject',closes,
    'ackActive',ack,'supersedesRecordId',previous,'supersedesSeq',case when previous is null then null else seq_value end,
    'ackReasonCode',case when ack then ack_reason else null end,'ackSetByRecordId',case when ack then ack_by else null end,'note',null),
    rows_value,case when ack then links else '{}'::uuid[] end);
  if not rcss_resolution.assert_resolution_record(shop,rid) then
    raise exception 'resolution_record_pre_finish_invalid' using errcode='23514';
  end if;
  return rcss_resolution.resolution_finish(shop,opid,'accepted','resolution_recorded',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','operation_resolution','id',rid::text))));
end
$function$;
revoke all on function public.resolution_verify(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.resolution_verify(jsonb) to authenticated;
grant create on schema public to rcss_resolution_writer;
alter function public.resolution_verify(jsonb) owner to rcss_resolution_writer;
revoke create on schema public from rcss_resolution_writer;

create or replace function public.resolution_acknowledge(p_envelope jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $function$
declare started jsonb; payload jsonb; snap jsonb; rows_value jsonb; links uuid[]; item jsonb;
 shop uuid; sid uuid; actor uuid; opid uuid; subject uuid; expected_seq integer; seq_value integer;
 subject_kind text; rid uuid:=gen_random_uuid(); closes boolean; previous uuid; reason text; note_value text;
begin
  started:=rcss_resolution.resolution_begin(p_envelope,'resolution.acknowledge');
  if started->>'kind'<>'execute' then return started; end if;
  shop:=(started->>'shopId')::uuid; sid:=(started->>'sessionId')::uuid; actor:=(started->>'actorId')::uuid;
  opid:=(started->>'operationId')::uuid; payload:=started->'payload';
  if started->>'actorRole'<>'owner' then return rcss_resolution.resolution_finish(shop,opid,'rejected','not_authorized','{}'); end if;
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>6
    or not(payload?'subjectKind' and payload?'subjectId' and payload?'expectedResolutionSeq'
      and payload?'reasonCode' and payload?'note' and payload?'linkedOperationIds')
    or payload->>'subjectKind' not in ('operation','local_claim') or payload->>'subjectId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or jsonb_typeof(payload->'expectedResolutionSeq')<>'number'
    or (payload->>'expectedResolutionSeq') !~ '^(0|[1-9][0-9]*)$'
    or (case when (payload->>'expectedResolutionSeq') ~ '^[0-9]{1,10}$'
      then (payload->>'expectedResolutionSeq')::numeric>2147483646 else true end)
    or payload->>'reasonCode' not in ('investigated_cause_unknown','owner_believes_effect_occurred','owner_believes_effect_did_not_occur','corrected_by_separate_command','awaiting_external_information','other_reviewed')
    or jsonb_typeof(payload->'linkedOperationIds')<>'array' or jsonb_array_length(payload->'linkedOperationIds')>10
    or (payload->'note'<>'null'::jsonb and (jsonb_typeof(payload->'note')<>'string'
      or char_length(payload->>'note')>200 or payload->>'note' ~ '[[:cntrl:]]' or payload->>'note' ~ '[0-9]{8,}'))
    or exists(select 1 from jsonb_array_elements(payload->'linkedOperationIds') x
      where jsonb_typeof(x)<>'string' or x#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
    or (select count(*) from jsonb_array_elements_text(payload->'linkedOperationIds'))<>
       (select count(distinct value) from jsonb_array_elements_text(payload->'linkedOperationIds')) then
    return rcss_resolution.resolution_finish(shop,opid,'rejected','invalid_payload','{}');
  end if;
  subject:=(payload->>'subjectId')::uuid; subject_kind:=payload->>'subjectKind'; expected_seq:=(payload->>'expectedResolutionSeq')::integer;
  reason:=payload->>'reasonCode'; note_value:=nullif(payload->>'note','null');
  if reason='corrected_by_separate_command' and jsonb_array_length(payload->'linkedOperationIds')=0 then
    return rcss_resolution.resolution_finish(shop,opid,'rejected','invalid_payload','{}');
  end if;
  if not rcss_resolution.resolution_lock_context(shop,sid) then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_session_stale','{}'); end if;
  perform pg_advisory_xact_lock(hashtextextended('resolution-subject:'||shop::text||':'||subject_kind||':'||subject::text,0));
  snap:=rcss_resolution.resolution_snapshot(shop,subject_kind,subject);
  if not coalesce((snap->>'found')::boolean,false) then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_subject_not_found','{}'); end if;
  if not coalesce((snap->>'eligible')::boolean,false) then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_subject_ineligible','{}'); end if;
  seq_value:=(snap->>'latestSeq')::integer;
  if expected_seq<>seq_value then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_seq_stale','{}'); end if;
  if coalesce((snap->>'latestCloses')::boolean,false) then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_closed','{}'); end if;
  if exists(select 1 from jsonb_array_elements_text(payload->'linkedOperationIds') id
    where coalesce((rcss_resolution.resolution_snapshot(shop,'operation',id.value::uuid)->>'state'),'')<>'accepted') then
    return rcss_resolution.resolution_finish(shop,opid,'rejected','linked_operation_invalid','{}');
  end if;
  select coalesce(array_agg(value::uuid order by value collate "C"),'{}'::uuid[]) into links
    from jsonb_array_elements_text(payload->'linkedOperationIds') value;
  select coalesce(jsonb_agg(case when x->>'tier'='verified' then x else
      jsonb_set(jsonb_set(x,'{tier}','"acknowledged"'::jsonb),'{code}','"owner_acknowledged"'::jsonb)
      end order by (x->>'lineNo')::integer),'[]'::jsonb)
    into rows_value from jsonb_array_elements(snap->'rows') x;
  closes:=jsonb_array_length(rows_value)>0 and not exists(select 1 from jsonb_array_elements(rows_value) x where x->>'tier'<>'verified');
  previous:=nullif(snap->>'latestRecordId','')::uuid;
  perform rcss_resolution.resolution_append(jsonb_build_object('id',rid,'shopId',shop,'operationId',opid,'subjectKind',subject_kind,
    'subjectId',subject,'seq',seq_value+1,'recordKind','acknowledge','reasonCode',reason,'sessionId',sid,'actorId',actor,
    'fingerprint',snap->>'fingerprint','closesSubject',closes,'ackActive',true,'supersedesRecordId',previous,
    'supersedesSeq',case when previous is null then null else seq_value end,'ackReasonCode',reason,
    'ackSetByRecordId',rid,'note',note_value),rows_value,links);
  if not rcss_resolution.assert_resolution_record(shop,rid) then
    raise exception 'resolution_record_pre_finish_invalid' using errcode='23514';
  end if;
  return rcss_resolution.resolution_finish(shop,opid,'accepted','resolution_recorded',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','operation_resolution','id',rid::text))));
end
$function$;
revoke all on function public.resolution_acknowledge(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.resolution_acknowledge(jsonb) to authenticated;
grant create on schema public to rcss_resolution_writer;
alter function public.resolution_acknowledge(jsonb) owner to rcss_resolution_writer;
revoke create on schema public from rcss_resolution_writer;

create or replace function public.resolution_withdraw(p_envelope jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $function$
declare started jsonb; payload jsonb; snap jsonb; rows_value jsonb; shop uuid; sid uuid; actor uuid;
 opid uuid; subject uuid; subject_kind text; expected_seq integer; seq_value integer; rid uuid:=gen_random_uuid();
 closes boolean; previous uuid; reason text; note_value text;
begin
  started:=rcss_resolution.resolution_begin(p_envelope,'resolution.withdraw');
  if started->>'kind'<>'execute' then return started; end if;
  shop:=(started->>'shopId')::uuid; sid:=(started->>'sessionId')::uuid; actor:=(started->>'actorId')::uuid;
  opid:=(started->>'operationId')::uuid; payload:=started->'payload';
  if started->>'actorRole'<>'owner' then return rcss_resolution.resolution_finish(shop,opid,'rejected','not_authorized','{}'); end if;
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>5
    or not(payload?'subjectKind' and payload?'subjectId' and payload?'expectedResolutionSeq' and payload?'reasonCode' and payload?'note')
    or payload->>'subjectKind' not in ('operation','local_claim') or payload->>'subjectId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or jsonb_typeof(payload->'expectedResolutionSeq')<>'number' or (payload->>'expectedResolutionSeq') !~ '^(0|[1-9][0-9]*)$'
    or (case when (payload->>'expectedResolutionSeq') ~ '^[0-9]{1,10}$'
      then (payload->>'expectedResolutionSeq')::numeric>2147483646 else true end)
    or payload->>'reasonCode' not in ('acknowledgement_entered_in_error','new_information')
    or (payload->'note'<>'null'::jsonb and (jsonb_typeof(payload->'note')<>'string' or char_length(payload->>'note')>200
      or payload->>'note' ~ '[[:cntrl:]]' or payload->>'note' ~ '[0-9]{8,}')) then
    return rcss_resolution.resolution_finish(shop,opid,'rejected','invalid_payload','{}');
  end if;
  subject:=(payload->>'subjectId')::uuid; subject_kind:=payload->>'subjectKind'; expected_seq:=(payload->>'expectedResolutionSeq')::integer;
  reason:=payload->>'reasonCode'; note_value:=nullif(payload->>'note','null');
  if not rcss_resolution.resolution_lock_context(shop,sid) then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_session_stale','{}'); end if;
  perform pg_advisory_xact_lock(hashtextextended('resolution-subject:'||shop::text||':'||subject_kind||':'||subject::text,0));
  snap:=rcss_resolution.resolution_snapshot(shop,subject_kind,subject);
  if not coalesce((snap->>'found')::boolean,false) then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_subject_not_found','{}'); end if;
  if not coalesce((snap->>'eligible')::boolean,false) then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_subject_ineligible','{}'); end if;
  seq_value:=(snap->>'latestSeq')::integer;
  if expected_seq<>seq_value then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_seq_stale','{}'); end if;
  if coalesce((snap->>'latestCloses')::boolean,false) then return rcss_resolution.resolution_finish(shop,opid,'rejected','resolution_closed','{}'); end if;
  if not coalesce((snap->>'latestAckActive')::boolean,false) then return rcss_resolution.resolution_finish(shop,opid,'rejected','acknowledgement_not_active','{}'); end if;
  rows_value:=snap->'rows'; closes:=jsonb_array_length(rows_value)>0 and not exists(
    select 1 from jsonb_array_elements(rows_value) x where x->>'tier'<>'verified');
  previous:=nullif(snap->>'latestRecordId','')::uuid;
  perform rcss_resolution.resolution_append(jsonb_build_object('id',rid,'shopId',shop,'operationId',opid,'subjectKind',subject_kind,
    'subjectId',subject,'seq',seq_value+1,'recordKind','withdraw','reasonCode',reason,'sessionId',sid,'actorId',actor,
    'fingerprint',snap->>'fingerprint','closesSubject',closes,'ackActive',false,'supersedesRecordId',previous,
    'supersedesSeq',seq_value,'ackReasonCode',null,'ackSetByRecordId',null,'note',note_value),rows_value,'{}'::uuid[]);
  if not rcss_resolution.assert_resolution_record(shop,rid) then
    raise exception 'resolution_record_pre_finish_invalid' using errcode='23514';
  end if;
  return rcss_resolution.resolution_finish(shop,opid,'accepted','resolution_recorded',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','operation_resolution','id',rid::text))));
end
$function$;
revoke all on function public.resolution_withdraw(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.resolution_withdraw(jsonb) to authenticated;
grant create on schema public to rcss_resolution_writer;
alter function public.resolution_withdraw(jsonb) owner to rcss_resolution_writer;
revoke create on schema public from rcss_resolution_writer;

select private.assert_sprint13c_capabilities();
commit;
