begin;

-- Reconcile the 105-entry local installation to the reviewed 13.3 source
-- bodies and activation boundary. This is a one-time, source-recorded change;
-- unexpected pre-correction privilege graphs fail below.
do $preflight$
begin
  if not rcss_resolution.resolution_boundary_intact()
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
     or to_regprocedure('rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)') is null
     or to_regprocedure('rcss_resolution.assert_resolution_record(uuid,uuid)') is null
     or to_regprocedure('rcss_resolution.resolution_snapshot(uuid,text,uuid)') is null
     or to_regprocedure('public.resolution_verify(jsonb)') is null then
    raise exception 'sprint_13_3h_legacy_boundary_precondition_failed' using errcode='P0001';
  end if;
end
$preflight$;

-- Sprint 11's stock_reconciliation_decide lock mode is outside Sprint 13.3.
-- Preserve its reviewed FOR UPDATE row lock. Its conflict with the product FK
-- KEY SHARE taken by a resolution disposition is exercised and documented
-- in the independent concurrency correction evidence; no writer rewrite is
-- authorised by this migration.

-- The D8 proof column is an operation reference, not the count-decision
-- header ID. Install the exact reviewed body so the old installation's
-- semantically equivalent but differently formatted function cannot produce
-- a divergent capability fingerprint.
CREATE OR REPLACE FUNCTION rcss_resolution.resolution_goods_count_disposition(p_shop uuid, p_operation uuid, p_product uuid)
 RETURNS TABLE(code text, detail text, proof_count_id uuid, proof_decision_line_id uuid, proof_decision_operation_id uuid, proof_movement_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with subject as (
    select o.shop_session_id,s.session_ordinal as operation_session_ordinal
      from public.operations o left join public.shop_sessions s
        on s.shop_id=o.shop_id and s.id=o.shop_session_id
     where o.shop_id=p_shop and o.operation_id=p_operation and o.operation_type='sale.create'
  ), candidates as (
    select c.id as count_id,c.shop_count_ordinal,cs.session_ordinal,
      l.difference,private.stock_count_line_decision_state(p_shop,c.id,p_product) as decision_state,
      dl.id as decision_line_id,decision_op.operation_id as decision_operation_id,dl.approved_delta,
      decision_op.state as decision_operation_state,
      m.id as movement_id,
      case
        when (s.operation_session_ordinal is null or cs.session_ordinal is null) then 'session_order_unknown'
        when l.difference=0 then 'zero_difference_no_inference'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='pending' then 'count_decision_pending'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='rejected' then 'no_valid_approved_count_decision'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='superseded_undecided' then 'no_valid_approved_count_decision'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='approved'
          and dl.decision='approve' and dl.approved_delta is not null and dl.approved_delta<>0
          and decision_op.state='accepted' and m.id is not null then 'represented_by_count_adjustment'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='approved' then 'count_evidence_incomplete'
        else 'count_decision_pending'
      end as outcome,
      case when private.stock_count_line_decision_state(p_shop,c.id,p_product)='no_valid_approved_count_decision'
        then private.stock_count_line_decision_state(p_shop,c.id,p_product)
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='rejected' then 'rejected'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='superseded_undecided' then 'superseded_undecided'
        else null end as detail_value
    from subject s
    join public.stock_counts c on c.shop_id=p_shop and c.validity='valid'
    join public.shop_sessions cs on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
    join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id and l.product_id=p_product
    left join public.stock_reconciliation_decision_lines dl
      on dl.shop_id=l.shop_id and dl.count_id=l.count_id and dl.product_id=l.product_id
    left join public.stock_reconciliation_decisions d
      on d.shop_id=dl.shop_id and d.id=dl.decision_id
    left join public.operations decision_op
      on decision_op.shop_id=d.shop_id and decision_op.operation_id=d.operation_id and decision_op.operation_type='stock.reconciliation_decide'
    left join public.inventory_movements m
      on m.shop_id=dl.shop_id and m.reconciliation_line_id=dl.id and m.product_id=dl.product_id
        and m.movement_type='count_adjustment'
    where s.operation_session_ordinal is null or cs.session_ordinal is null
       or s.operation_session_ordinal<=cs.session_ordinal
  ), ranked as (
    select c.*,case outcome
      when 'represented_by_count_adjustment' then 1
      when 'session_order_unknown' then 2
      when 'count_decision_pending' then 3
      when 'count_evidence_incomplete' then 4
      when 'no_valid_approved_count_decision' then 5
      when 'zero_difference_no_inference' then 6
      else 7 end as precedence
    from candidates c
  )
  select r.outcome,r.detail_value,
    case when r.outcome='represented_by_count_adjustment' then r.count_id end,
    case when r.outcome='represented_by_count_adjustment' then r.decision_line_id end,
    case when r.outcome='represented_by_count_adjustment' then r.decision_operation_id end,
    case when r.outcome='represented_by_count_adjustment' then r.movement_id end
  from (select * from ranked order by precedence,shop_count_ordinal limit 1) r
  union all
  select 'no_later_count',null,null,null,null,null
   where exists(select 1 from subject) and not exists(select 1 from candidates)
$function$;
revoke all on function rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid) to rcss_resolution_writer;

create or replace function rcss_resolution.resolution_exposure_v1(p_shop uuid,p_type text,p_version integer,p_payload jsonb)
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
        and g.code='represented_by_count_adjustment'
        and not rcss_resolution.resolution_residue_present(p_shop,p_id) then 'verified'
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


grant create on schema public to rcss_resolution_writer;
-- `SET ROLE` must survive the migration runner's statement boundaries.  The
-- function is already owned by this role on both clean replay and the 105-row
-- installation being reconciled.  The role is reset immediately after the
-- definition and the temporary CREATE grant is revoked before commit.
set role rcss_resolution_writer;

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
reset role;
-- Revoke under both possible ACL grantors: postgres on local replay and
-- pg_database_owner on hosted Supabase. Restore postgres for boundary updates.
revoke create on schema public from rcss_resolution_writer;
set role pg_database_owner;
revoke create on schema public from rcss_resolution_writer;
reset role;
set role postgres;

-- The one-row pin is produced by review from the exact W/K/R/C/T function
-- definitions in this migration. Updating any member requires re-pinning here.
create or replace function rcss_resolution.resolution_boundary_manifest()
returns text language sql immutable security definer set search_path=''
as $function$
  select 'a10e1593d4ac0bbc22514751307f188559c0df2193546428d35143bee7111060'
$function$;
revoke all on function rcss_resolution.resolution_boundary_manifest() from public,anon,authenticated,service_role;

-- R7 recomputes the writer's effective catalog boundary. Hosted Supabase
-- pg_net 0.20.4 can expose exactly http_get/http_post through owner-granted
-- PUBLIC EXECUTE. Admit only that pinned extension pair; all other capability
-- additions remain fail-closed and the application writer has no dynamic SQL
-- or call path to those outbound-request functions.
create or replace function rcss_resolution.resolution_boundary_intact()
returns boolean language plpgsql stable security definer set search_path=''
as $function$
declare w oid:='rcss_resolution_writer'::regrole::oid; expected_functions oid[]; expected_count integer;
  actual_count integer; actual_functions oid[]; expected_callable_functions oid[]; hosted_pg_net_functions oid[]; hosted_callable_functions oid[];
  actual_fingerprint text; expected_fingerprint text; saved_search_path text;
begin
  expected_functions:=array[
    to_regprocedure('public.resolution_verify(jsonb)'),
    to_regprocedure('public.resolution_acknowledge(jsonb)'),
    to_regprocedure('public.resolution_withdraw(jsonb)'),
    to_regprocedure('public.recovery_claim_submit(jsonb)'),
    to_regprocedure('rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'),
    to_regprocedure('rcss_resolution.resolution_begin(jsonb,text)'),
    to_regprocedure('rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb)'),
    to_regprocedure('rcss_resolution.resolution_lock_context(uuid,uuid)'),
    to_regprocedure('rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[])'),
    to_regprocedure('rcss_resolution.resolution_snapshot(uuid,text,uuid)'),
    to_regprocedure('rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)'),
    to_regprocedure('rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'),
    to_regprocedure('rcss_resolution.resolution_residue_present(uuid,uuid)'),
    to_regprocedure('rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb)'),
    to_regprocedure('rcss_resolution.assert_resolution_record(uuid,uuid)'),
    to_regprocedure('rcss_resolution.resolution_boundary_intact()'),
    to_regprocedure('rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8)'),
    to_regprocedure('rcss_resolution.resolution_subject_eligible(uuid,text,uuid)'),
    to_regprocedure('net.check_worker_is_up()'),
    to_regprocedure('net._await_response(bigint)'),
    to_regprocedure('net._urlencode_string(character varying)'),
    to_regprocedure('net._encode_url_with_params_array(text,text[])'),
    to_regprocedure('net.worker_restart()'),
    to_regprocedure('net.wait_until_running()'),
    to_regprocedure('net.wake()'),
    to_regprocedure('net.http_delete(text,jsonb,jsonb,integer,jsonb)'),
    to_regprocedure('net._http_collect_response(bigint,boolean)'),
    to_regprocedure('net.http_collect_response(bigint,boolean)')
  ];
  expected_count:=cardinality(expected_functions);
  expected_fingerprint:=rcss_resolution.resolution_boundary_manifest();
  hosted_pg_net_functions:=array[
    to_regprocedure('net.http_get(text,jsonb,jsonb,integer)'),
    to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)')
  ];
  if expected_count<>28 or array_position(expected_functions,null) is not null
     or array_position(hosted_pg_net_functions,null) is not null then return false; end if;
  expected_callable_functions:=coalesce((select array_agg(distinct u.function_oid order by u.function_oid)
    from unnest(expected_functions) u(function_oid)),'{}'::oid[]);
  actual_functions:=coalesce((select array_agg(p.oid order by p.oid) from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid=p.pronamespace
       where p.oid>=16384 and has_function_privilege(w,p.oid,'EXECUTE')
         and has_schema_privilege(w,n.oid,'USAGE')),'{}'::oid[]);
  if actual_functions is distinct from expected_callable_functions then
    hosted_callable_functions:=coalesce((select array_agg(distinct u.function_oid order by u.function_oid)
      from unnest(expected_functions||hosted_pg_net_functions) u(function_oid)),'{}'::oid[]);
    if actual_functions is distinct from hosted_callable_functions
       or not exists(select 1 from pg_catalog.pg_extension e
          join pg_catalog.pg_namespace en on en.oid=e.extnamespace
         where e.extname='pg_net' and e.extversion='0.20.4' and en.nspname in ('extensions','net'))
       or exists(select 1 from unnest(hosted_pg_net_functions) h(function_oid)
          join pg_catalog.pg_proc p on p.oid=h.function_oid
         where p.proowner<>'supabase_admin'::regrole
           or not exists(select 1 from pg_catalog.pg_depend d
                join pg_catalog.pg_extension e on e.oid=d.refobjid
               where d.classid='pg_catalog.pg_proc'::regclass and d.objid=p.oid
                 and d.deptype='e' and e.extname='pg_net')
           or exists(select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
               where a.grantee=0 and a.privilege_type='EXECUTE'
                 and (a.grantor<>'supabase_admin'::regrole or a.is_grantable))
           or (p.oid=hosted_pg_net_functions[1] and
               encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') not in (
                 'a314aa28b0562dc66cc6816ef80ac8572f0f8dad52a2384436aead7f5773e391',
                 '7012c5582cd0ab8d38f546af6633ea3c531950fb009f07127b99f8a1640eac1a'))
           or (p.oid=hosted_pg_net_functions[2] and
               encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') not in (
                 '0f55d7f307a02151f2ced9329d5b5ac8274a7099254fed625aaaa2722764a39b',
                 'ee3ec5bc54158b60b6c4e3a966a07a33dc009788fad8f6b7480ad1c45acdfe78'))) then return false; end if;
  end if;
  expected_fingerprint:=rcss_resolution.resolution_boundary_manifest();

  -- pg_temp is a per-backend namespace created by TEMP-capable sessions (the
  -- reviewed PUBLIC TEMP baseline); it is not persistent schema USAGE/CREATE.
  -- C-1 still enumerates every callable function in it, so an unreviewed temp
  -- function fails closed. Permanent schemas remain exact under C-3.
  if exists(select 1 from pg_catalog.pg_namespace n where n.nspname not like 'pg_temp_%'
      and n.nspname not like 'pg_toast_temp_%'
      and has_schema_privilege(w,n.oid,'USAGE') is distinct from
        (n.nspname in ('public','pg_catalog','information_schema','net','rcss_resolution')))
     or exists(select 1 from pg_catalog.pg_namespace n where n.nspname not like 'pg_temp_%'
      and n.nspname not like 'pg_toast_temp_%' and has_schema_privilege(w,n.oid,'CREATE'))
     or has_database_privilege(w,current_database(),'CREATE') then return false; end if;


  -- PostgreSQL 17 adds MAINTAIN as a separate relation capability. The
  -- managed pg_net queue/response tables are the only reviewed ambient target.
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid>=16384 and c.relkind in ('r','p') and has_schema_privilege(w,n.oid,'USAGE')
        and has_table_privilege(w,c.oid,'MAINTAIN')
        and not (n.nspname='net' and c.relname in ('http_request_queue','_http_response')))
    then return false; end if;

  if not rcss_resolution.writer_membership_shape(w) then return false; end if;
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
       where c.oid>=16384 and n.nspname not like 'pg_temp_%' and n.nspname not like 'pg_toast_temp_%'
         and has_schema_privilege(w,n.oid,'USAGE') and c.relkind in ('r','p','v','m','f')
       and (case when n.nspname='net' and c.relname in ('http_request_queue','_http_response') then
           not (
             (has_table_privilege(w,c.oid,'SELECT') and has_table_privilege(w,c.oid,'INSERT')
               and has_table_privilege(w,c.oid,'UPDATE') and has_table_privilege(w,c.oid,'DELETE')
               and not has_table_privilege(w,c.oid,'TRUNCATE') and not has_table_privilege(w,c.oid,'REFERENCES')
               and not has_table_privilege(w,c.oid,'TRIGGER'))
             or (has_table_privilege(w,c.oid,'SELECT') and has_table_privilege(w,c.oid,'INSERT')
               and has_table_privilege(w,c.oid,'UPDATE') and has_table_privilege(w,c.oid,'DELETE')
               and has_table_privilege(w,c.oid,'TRUNCATE') and has_table_privilege(w,c.oid,'REFERENCES')
               and has_table_privilege(w,c.oid,'TRIGGER'))
           )
         when n.nspname='rcss_resolution' and c.relname in ('local_recovery_claims','local_recovery_claim_payloads',
             'resolution_records','resolution_dispositions','resolution_links') then
           not (has_table_privilege(w,c.oid,'INSERT') and not has_table_privilege(w,c.oid,'SELECT')
             and not has_table_privilege(w,c.oid,'UPDATE') and not has_table_privilege(w,c.oid,'DELETE')
             and not has_table_privilege(w,c.oid,'TRUNCATE') and not has_table_privilege(w,c.oid,'REFERENCES')
             and not has_table_privilege(w,c.oid,'TRIGGER'))
         else has_table_privilege(w,c.oid,'SELECT') or has_table_privilege(w,c.oid,'INSERT')
           or has_table_privilege(w,c.oid,'UPDATE') or has_table_privilege(w,c.oid,'DELETE')
           or has_table_privilege(w,c.oid,'TRUNCATE') or has_table_privilege(w,c.oid,'REFERENCES')
           or has_table_privilege(w,c.oid,'TRIGGER') end)) then return false; end if;
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid>=16384 and n.nspname='net' and c.relname='http_request_queue_id_seq'
        and not (has_sequence_privilege(w,c.oid,'USAGE') and has_sequence_privilege(w,c.oid,'SELECT')
          and has_sequence_privilege(w,c.oid,'UPDATE')))
     or exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid>=16384 and c.relkind='S' and n.nspname not like 'pg_temp_%'
        and n.nspname not like 'pg_toast_temp_%' and has_schema_privilege(w,n.oid,'USAGE')
        and not (n.nspname='net' and c.relname='http_request_queue_id_seq')
        and (has_sequence_privilege(w,c.oid,'USAGE') or has_sequence_privilege(w,c.oid,'SELECT')
          or has_sequence_privilege(w,c.oid,'UPDATE'))) then return false; end if;
  if (select count(*) from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='rcss_resolution' and c.relkind in ('r','p'))<>5
     or (select count(*) from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='net' and c.relname in ('http_request_queue','_http_response') and c.relkind in ('r','p'))<>2
     or not exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='net' and c.relname='http_request_queue_id_seq' and c.relkind='S') then return false; end if;
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      where c.oid>=16384 and n.nspname not like 'pg_temp_%' and n.nspname not like 'pg_toast_temp_%'
        and has_schema_privilege(w,n.oid,'USAGE')
        and not ((n.nspname='net' and c.relname in ('http_request_queue','_http_response','http_request_queue_id_seq'))
          or (n.nspname='rcss_resolution' and c.relname in ('local_recovery_claims','local_recovery_claim_payloads',
            'resolution_records','resolution_dispositions','resolution_links')))
        and (has_column_privilege(w,c.oid,a.attnum,'SELECT') or has_column_privilege(w,c.oid,a.attnum,'INSERT')
          or has_column_privilege(w,c.oid,a.attnum,'UPDATE') or has_column_privilege(w,c.oid,a.attnum,'REFERENCES'))) then return false; end if;

  -- Column ACLs are explicit per-column grants in pg_attribute.attacl. Check
  -- the five resolution tables directly: table-level INSERT grants do not
  -- populate attacl and remain valid, while any explicit column grant fails.
  if exists(select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      where n.nspname='rcss_resolution'
        and c.relname in ('local_recovery_claims','local_recovery_claim_payloads',
          'resolution_records','resolution_dispositions','resolution_links')
        and a.attacl is not null) then return false; end if;

  if (select count(*) from pg_catalog.pg_proc p where p.proowner=w)<>5
     or exists(select 1 from pg_catalog.pg_class c where c.relowner=w)
     or exists(select 1 from pg_catalog.pg_type t where t.typowner=w and t.typrelid=0)
     or exists(select 1 from pg_catalog.pg_namespace n where n.nspowner=w)
     or exists(select 1 from pg_catalog.pg_class c where c.relowner=w and c.relkind='S')
     or exists(select 1 from pg_catalog.pg_largeobject_metadata l where l.lomowner=w) then return false; end if;

  if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where (n.nspname='rcss_resolution' or (n.nspname='public' and p.proname in
          ('resolution_verify','resolution_acknowledge','resolution_withdraw','recovery_claim_submit',
           'owner_resolution_subject','owner_local_recovery_claims_page','worker_resolution_observations')))
        and (p.proacl is null or p.proconfig is distinct from array['search_path=""']::text[]
          or (p.oid=any(expected_functions[1:18]) and not p.prosecdef)
          or (p.proname='guard_resolution_insert' and p.prosecdef)
          or (p.proowner not in ('postgres'::regrole,'rcss_resolution_writer'::regrole)))) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname='rcss_resolution' and p.oid>=16384 and
       ((p.proowner='rcss_resolution_writer'::regrole and p.proacl::text not in
          ('{rcss_resolution_writer=X/rcss_resolution_writer}','{rcss_resolution_writer=X/rcss_resolution_writer,authenticated=X/rcss_resolution_writer}'))
        or (p.proowner='postgres'::regrole and p.proacl::text not in
          ('{postgres=X/postgres}','{postgres=X/postgres,rcss_resolution_writer=X/postgres}')))) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname='rcss_resolution' and p.proowner=w
        and ((p.proname='resolution_append' and p.proacl::text<>'{rcss_resolution_writer=X/rcss_resolution_writer}')
          or (p.proname<>'resolution_append' and p.proacl::text<>'{rcss_resolution_writer=X/rcss_resolution_writer,authenticated=X/rcss_resolution_writer}'))) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p where p.oid in
      ('public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,
       'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure)
      and (p.proowner<>'rcss_resolution_writer'::regrole
        or p.proacl::text<>'{rcss_resolution_writer=X/rcss_resolution_writer,authenticated=X/rcss_resolution_writer}')) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p where p.oid in
      ('public.owner_resolution_subject(uuid,text,uuid)'::regprocedure,
       'public.owner_local_recovery_claims_page(uuid,integer,jsonb)'::regprocedure,
       'public.worker_resolution_observations(uuid,uuid,uuid[])'::regprocedure)
      and (p.proowner<>'postgres'::regrole or p.proacl::text<>'{postgres=X/postgres,authenticated=X/postgres}')) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p where p.oid=any(expected_functions[1:18])
      and p.proowner not in ('postgres'::regrole,'rcss_resolution_writer'::regrole)) then return false; end if;

  -- pg_get_functiondef and identity-argument rendering depend on the caller's
  -- search_path. Use pg_catalog only while producing the catalog fingerprint,
  -- then restore this function's pinned empty path before returning.
  saved_search_path:=current_setting('search_path');
  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with pinned_functions as (
    select unnest(expected_functions[1:18]) oid
    union
    select p.oid from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
     where (n.nspname='private' and p.proname=any(array[
       'begin_operation','finish_operation','enroll_device_actor','preserve_revoked_operation','operation_result_json',
       'evaluate_operation_dependencies','operation_dependency_cycle','operation_origin_membership','operation_execution_policy',
       'operation_minimum_gate','run_operation_gate','offline_operation_eligible','parse_operation_envelope','operation_semantic_hash',
       'canonical_json_text','validate_canonical_keys','validate_operation_result_metadata','revoked_preservation_limit',
       'cash_payload_valid','expense_payload_v2_valid','parse_sale_payload_v1','parse_sale_payload_v2','parse_sale_payload_v3',
       'owner_operation_effect_risk','stock_count_line_decision_state','stock_operation_quantity_provenance',
       'contains_control_or_format','contains_id_like_digits','guard_operation_write','guard_operation_payload',
       'guard_operation_conflict','guard_operation_dependency','guard_device_identity','guard_device_actor',
       'reject_operation_truncate','check_operation_commit','assert_operation_commit','check_operation_sale_commit',
       'assert_operation_sale_commit','check_inventory_source','assert_inventory_source','check_cash_operation_commit',
       'assert_cash_operation','check_repayment_operation_commit','assert_repayment_operation','check_sale_correction_integrity',
       'assert_sale_correction_integrity']))
       or (n.nspname='rcss_resolution' and p.proname in
          ('guard_resolution_insert','reject_resolution_mutation','check_claim_payload_pair','check_resolution_record_commit'))
  ), graph_rows as (
    select n.nspname||'.'||p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')' signature,
      encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
    from pinned_functions f join pg_catalog.pg_proc p on p.oid=f.oid
      join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  )
  select count(*),encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex')
    into actual_count,actual_fingerprint from graph_rows;
  perform pg_catalog.set_config('search_path',saved_search_path,true);
  if actual_count<>69 or actual_fingerprint is distinct from expected_fingerprint then return false; end if;

  return true;
end
$function$;
revoke all on function rcss_resolution.resolution_boundary_intact() from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_boundary_intact() to rcss_resolution_writer;
grant execute on function rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb) to rcss_resolution_writer;
grant execute on function rcss_resolution.resolution_residue_present(uuid,uuid) to rcss_resolution_writer;
grant execute on function rcss_resolution.resolution_subject_eligible(uuid,text,uuid) to rcss_resolution_writer;

do $activation_reconciliation$
declare
  current_definition text;
  current_body text;
  prior_oid regprocedure := to_regprocedure('private.assert_closing_regime_capabilities_pre_sprint133()');
begin
  if to_regprocedure('private.assert_sprint13_3_capabilities()') is null
     or to_regprocedure('private.assert_refund_consumer_registry()') is null then
    raise exception 'sprint_13_3h_missing_assertion' using errcode='P0001';
  end if;
  if not rcss_resolution.resolution_boundary_intact() then
    raise exception 'sprint_13_3h_boundary_changed_during_reconciliation' using errcode='P0001';
  end if;
  if not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_13_3h_membership_changed_during_reconciliation' using errcode='P0001';
  end if;

  -- The first local 105-entry installation was created from an earlier 13.3g
  -- body and still has the pre-13.3 activation wrapper. Reconcile only that
  -- exact known wrapper. Any other body fails closed for review.
  current_definition := pg_catalog.pg_get_functiondef('private.assert_closing_regime_capabilities()'::regprocedure);
  current_body := (select p.prosrc from pg_catalog.pg_proc p
    where p.oid='private.assert_closing_regime_capabilities()'::regprocedure);
  if pg_catalog.strpos(current_definition,'private.assert_sprint13_3_capabilities')=0 then
    if prior_oid is not null then
      raise exception 'sprint_13_3h_activation_state_inconsistent' using errcode='P0001';
    end if;
    if pg_catalog.btrim(pg_catalog.regexp_replace(current_body,'[[:space:]]+',' ','g')) is distinct from
       'begin perform private.assert_closing_regime_capabilities_sprint132a_pre(); perform private.assert_sprint13_2a_capabilities(); end' then
      raise exception 'sprint_13_3h_unreviewed_activation_body' using errcode='P0001';
    end if;
    execute 'alter function private.assert_closing_regime_capabilities() rename to assert_closing_regime_capabilities_pre_sprint133';
    execute $create_wrapper$
      create function private.assert_closing_regime_capabilities()
      returns void language plpgsql security definer set search_path=''
      as $function$
      begin
        perform private.assert_closing_regime_capabilities_pre_sprint133();
        perform private.assert_sprint13_3_capabilities();
      end
      $function$
    $create_wrapper$;
    alter function private.assert_closing_regime_capabilities() owner to postgres;
    revoke all on function private.assert_closing_regime_capabilities() from public,anon,authenticated;
    grant execute on function private.assert_closing_regime_capabilities() to service_role;
  end if;

  if pg_catalog.strpos(pg_catalog.pg_get_functiondef('private.assert_closing_regime_capabilities()'::regprocedure),
      'private.assert_sprint13_3_capabilities')=0 then
    raise exception 'sprint_13_3h_activation_chain_missing' using errcode='P0001';
  end if;
end
$activation_reconciliation$;

insert into private.refund_consumer_registry(consumer_signature,classification) values
  ('private.assert_closing_regime_capabilities_pre_sprint133()','canonical_writer'),
  ('private.assert_sprint13_3_capabilities()','canonical_writer')
on conflict(consumer_signature) do nothing;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_3_capabilities();
select private.assert_closing_regime_capabilities();
commit;
