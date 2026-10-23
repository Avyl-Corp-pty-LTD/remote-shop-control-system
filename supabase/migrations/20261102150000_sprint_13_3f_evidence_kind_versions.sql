begin;

do $preflight$
begin
  if not exists(select 1 from private.evidence_kind_registry where kind_code='operation_resolution_support' and kind_version=1 and not enabled_for_intent)
    or to_regclass('rcss_resolution.local_recovery_claims') is null then
    raise exception 'sprint_13_3f_precondition_failed';
  end if;
  if exists(select 1 from private.evidence_kind_registry where (kind_code,kind_version) in
    (('operation_resolution_support',2),('local_recovery_claim_support',1))) then
    raise exception 'sprint_13_3f_kind_preexists';
  end if;
end
$preflight$;

insert into private.evidence_kind_registry(kind_code,kind_version,canonical_subject_type,allowed_operation_types,
  review_policy,evidence_set_semantics,content_policy_ref,requires_supplier_identity,enabled_for_intent)
values
 ('operation_resolution_support',2,'operation',array[
   'bank_deposit.record','cash.count','credit.repayment.record','expense.record','inventory.convert',
   'inventory.opening_balance','inventory.write_off','purchase.receive','purchase.record','purchase.record_emergency',
   'sale.correct','sale.create','sale.refund.attempt_report','sale.refund.attempt_start','sale.refund.authorize',
   'sale.refund.cancel','sale.refund.finalize','stock.count_submit','stock.reconciliation_decide'
 ]::text[],'acceptance_not_required_rejection_excludes','all_eligible_items','jpeg_png_pdf_basic_v1',false,true),
 ('local_recovery_claim_support',1,'operation',array['recovery.claim_submit']::text[],
  'acceptance_not_required_rejection_excludes','all_eligible_items','jpeg_png_pdf_basic_v1',false,true);

create or replace function private.evidence_binding_valid(target_evidence_id uuid)
returns boolean language sql stable security definer set search_path=''
as $function$
  select exists(select 1 from private.evidence_records e
    join private.evidence_kind_registry k using(kind_code,kind_version)
    join public.operations o on o.shop_id=e.shop_id and o.operation_id=e.operation_id
    where e.evidence_id=target_evidence_id and o.operation_type=any(k.allowed_operation_types)
      and case e.kind_code
        when 'correction_support' then o.state='accepted' and o.operation_type='sale.correct'
          and exists(select 1 from public.sale_amendments a where a.shop_id=e.shop_id and a.id=e.sale_amendment_subject_id
            and a.operation_id=e.operation_id and a.event_session_id=e.event_session_id and a.actor_user_id=e.source_actor_user_id and a.actor_role=e.source_actor_role and a.amendment_kind='correction')
        when 'deposit_slip' then o.state='accepted' and o.operation_type='bank_deposit.record'
          and exists(select 1 from public.bank_deposits d where d.shop_id=e.shop_id and d.id=e.bank_deposit_subject_id and d.operation_id=e.operation_id and d.shop_session_id=e.shop_session_id and d.actor_user_id=e.source_actor_user_id)
        when 'supplier_invoice' then o.state='accepted' and o.operation_type='purchase.record'
          and exists(select 1 from public.purchases p where p.shop_id=e.shop_id and p.id=e.purchase_subject_id and p.operation_id=e.operation_id and p.shop_session_id=e.shop_session_id and p.actor_user_id=e.source_actor_user_id and p.origin='owner_procurement' and p.supplier_id is not null)
        when 'supplier_receipt' then o.state='accepted' and o.operation_type='purchase.receive'
          and exists(select 1 from public.receipts r join public.purchases p on p.shop_id=r.shop_id and p.id=r.purchase_id
            where r.shop_id=e.shop_id and r.id=e.receipt_subject_id and r.operation_id=e.operation_id and r.shop_session_id=e.shop_session_id and r.actor_user_id=e.source_actor_user_id and p.origin='owner_procurement' and p.supplier_id is not null)
        when 'operation_resolution_support' then e.canonical_subject_type='operation' and e.operation_subject_id=e.operation_id
          and rcss_resolution.resolution_subject_eligible(e.shop_id,'operation',e.operation_subject_id)
        when 'local_recovery_claim_support' then o.state='accepted' and o.operation_type='recovery.claim_submit'
          and e.canonical_subject_type='operation' and e.operation_subject_id=e.operation_id
          and exists(select 1 from rcss_resolution.local_recovery_claims c where c.shop_id=e.shop_id and c.submit_operation_id=e.operation_id)
        else false end)
$function$;
revoke all on function private.evidence_binding_valid(uuid) from public,anon,authenticated,service_role;

do $intent_version$
declare source text; old_hash text; new_hash text; old_evidence_hash text; assertion text;
begin
  old_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.create_evidence_upload_intent(uuid,text,uuid)'::regprocedure),'sha256'),'hex');
  -- Capture the pre-migration manifest pin before replacing the binding function.
  old_evidence_hash:='3840fe5e983205427c4fa02788b00885483f3fd3f817667806384fa7c34e8cc6';
  source:=pg_catalog.pg_get_functiondef('public.create_evidence_upload_intent(uuid,text,uuid)'::regprocedure);
  if pg_catalog.strpos(source,'where k.kind_code=p_kind_code and k.kind_version=1 and k.enabled_for_intent;')=0 then
    raise exception 'evidence_intent_version_anchor_missing';
  end if;
  source:=pg_catalog.replace(source,'where k.kind_code=p_kind_code and k.kind_version=1 and k.enabled_for_intent;',
    'where k.kind_code=p_kind_code and k.kind_version=(select max(k2.kind_version) from private.evidence_kind_registry k2 where k2.kind_code=p_kind_code and k2.enabled_for_intent) and k.enabled_for_intent;');
  execute source;
  new_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.create_evidence_upload_intent(uuid,text,uuid)'::regprocedure),'sha256'),'hex');
  assertion:=pg_catalog.pg_get_functiondef('private.assert_evidence_capabilities()'::regprocedure);
  assertion:=pg_catalog.replace(assertion,old_hash,new_hash);
  if pg_catalog.strpos(assertion,new_hash)=0 then raise exception 'evidence_intent_fingerprint_repin_failed'; end if;
  execute assertion;
  new_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.evidence_binding_valid(uuid)'::regprocedure),'sha256'),'hex');
  assertion:=pg_catalog.pg_get_functiondef('private.assert_evidence_capabilities()'::regprocedure);
  assertion:=pg_catalog.replace(assertion,old_evidence_hash,new_hash);
  if pg_catalog.strpos(assertion,new_hash)=0 then raise exception 'evidence_binding_fingerprint_repin_failed'; end if;
  execute assertion;
end
$intent_version$;

do $evidence_subject$
declare source text; old_hash text; new_hash text; assertion text;
begin
  old_hash:='212746f59a0dbeb92ab6bc726f9ae125dd95f517fa798e911516982ff5e21817';
  source:=pg_catalog.pg_get_functiondef('private.resolve_evidence_subject(text,uuid)'::regprocedure);
  if pg_catalog.strpos(source,'    else'||E'\n      raise exception \'evidence_kind_unsupported\'')=0 then raise exception 'evidence_subject_anchor_missing'; end if;
  source:=pg_catalog.replace(source,'    else'||E'\n      raise exception \'evidence_kind_unsupported\' using errcode=\'22023\';',
    $case$    when 'local_recovery_claim_support' then
      select count(*) into matches from rcss_resolution.local_recovery_claims c
        where c.shop_id is not null and c.id=target_subject_id and exists(select 1 from public.shop_memberships m where m.shop_id=c.shop_id and m.user_id=actor and m.revoked_at is null);
      if matches<>1 then raise exception 'evidence_subject_missing_or_ambiguous' using errcode='22023'; end if;
      return query select c.shop_id,o.operation_id,null::uuid,o.shop_session_id,o.actor_user_id,o.actor_role,
        'operation'::text,false from rcss_resolution.local_recovery_claims c join public.operations o
          on o.shop_id=c.shop_id and o.operation_id=c.submit_operation_id where c.id=target_subject_id
          and exists(select 1 from public.shop_memberships m where m.shop_id=c.shop_id and m.user_id=actor and m.revoked_at is null);
    else
      raise exception 'evidence_kind_unsupported' using errcode='22023';$case$);
  execute source;
  new_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.resolve_evidence_subject(text,uuid)'::regprocedure),'sha256'),'hex');
  assertion:=pg_catalog.pg_get_functiondef('private.assert_evidence_capabilities()'::regprocedure);
  assertion:=pg_catalog.replace(assertion,old_hash,new_hash);
  if pg_catalog.strpos(assertion,new_hash)=0 then raise exception 'evidence_subject_fingerprint_repin_failed'; end if;
  execute assertion;
end
$evidence_subject$;

do $evidence_manifest$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_evidence_capabilities()'::regprocedure);
  source:=pg_catalog.replace(source,'(select count(*) from private.evidence_kind_registry)<>5','(select count(*) from private.evidence_kind_registry)<>7');
  anchor:=$anchor$    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_kind_registry_semantics_invalid';
  end if;$anchor$;
  replacement:=$replacement$    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_kind_registry_semantics_invalid';
  end if;
  if not exists(select 1 from private.evidence_kind_registry where kind_code='operation_resolution_support' and kind_version=2
      and canonical_subject_type='operation' and allowed_operation_types=array['bank_deposit.record','cash.count','credit.repayment.record','expense.record','inventory.convert','inventory.opening_balance','inventory.write_off','purchase.receive','purchase.record','purchase.record_emergency','sale.correct','sale.create','sale.refund.attempt_report','sale.refund.attempt_start','sale.refund.authorize','sale.refund.cancel','sale.refund.finalize','stock.count_submit','stock.reconciliation_decide']::text[]
      and enabled_for_intent and not requires_supplier_identity and review_policy='acceptance_not_required_rejection_excludes'
      and evidence_set_semantics='all_eligible_items' and content_policy_ref='jpeg_png_pdf_basic_v1')
    or not exists(select 1 from private.evidence_kind_registry where kind_code='local_recovery_claim_support' and kind_version=1
      and canonical_subject_type='operation' and allowed_operation_types=array['recovery.claim_submit']::text[]
      and enabled_for_intent and not requires_supplier_identity and review_policy='acceptance_not_required_rejection_excludes'
      and evidence_set_semantics='all_eligible_items' and content_policy_ref='jpeg_png_pdf_basic_v1') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='sprint13_3_evidence_kind_semantics_invalid';
  end if;$replacement$;
  if pg_catalog.strpos(source,anchor)=0 then raise exception 'evidence_registry_assertion_anchor_missing'; end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  source:=pg_catalog.replace(source,'212746f59a0dbeb92ab6bc726f9ae125dd95f517fa798e911516982ff5e21817',
    encode(extensions.digest(pg_catalog.pg_get_functiondef('private.resolve_evidence_subject(text,uuid)'::regprocedure),'sha256'),'hex'));
  source:=pg_catalog.replace(source,'51a1c5075cc85beaf659698e1ce3695ac3efe68e28c36e4e00644a806a117ae2',
    encode(extensions.digest(pg_catalog.pg_get_functiondef('public.create_evidence_upload_intent(uuid,text,uuid)'::regprocedure),'sha256'),'hex'));
  source:=pg_catalog.replace(source,'3840fe5e983205427c4fa02788b00885483f3fd3f817667806384fa7c34e8cc6',
    encode(extensions.digest(pg_catalog.pg_get_functiondef('private.evidence_binding_valid(uuid)'::regprocedure),'sha256'),'hex'));
  execute source;
end
$evidence_manifest$;

commit;
