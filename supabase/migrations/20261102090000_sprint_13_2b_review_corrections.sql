-- Forward-only corrections for the independent Sprint 13.2B review.
-- Source anchors are checked before replacement so a changed inherited body
-- fails closed instead of silently receiving a partial patch.
do $refund_review_corrections$
declare
  source text;
  needle text;
  replacement text;
  cap_source text;
  marker text;
  tail text;
  old_fp text;
  new_fp text;
  spec record;
begin
  -- F1: expiration only releases an untouched AUTHORIZED plan.
  source:=pg_catalog.pg_get_functiondef('private.guard_refund_attempt_write()'::regprocedure);
  needle:=$n$or parent.expires_at<=clock_timestamp() or op.operation_type<>'sale.refund.attempt_start'$n$;
  replacement:=$r$or (parent.current_state='authorized' and parent.expires_at<=clock_timestamp())
      or op.operation_type<>'sale.refund.attempt_start'$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_attempt_expiry_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);

  source:=pg_catalog.pg_get_functiondef('private.assert_refund_plan(uuid,uuid)'::regprocedure);
  needle:=$n$and a.current_state in ('authorized','executing','executed') and a.expires_at>clock_timestamp();$n$;
  replacement:=$r$and a.current_state in ('authorized','executing','executed')
        and (a.current_state<>'authorized' or a.expires_at>clock_timestamp());$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_plan_expiry_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);

  -- F2: the authorizing operation may canonically retire only an expired,
  -- untouched authorization after the sale-subject lock has been acquired.
  source:=pg_catalog.pg_get_functiondef('private.guard_refund_transition_insert()'::regprocedure);
  needle:=$n$(new.to_state='cancelled' and (op.operation_type<>'sale.refund.cancel' or op.actor_role<>'owner'))$n$;
  replacement:=$r$(new.to_state='cancelled' and not (
      (op.operation_type='sale.refund.cancel' and op.actor_role='owner')
      or (op.operation_type='sale.refund.authorize' and op.actor_role='owner'
        and new.from_state='authorized' and parent.current_state='authorized'
        and parent.expires_at<=clock_timestamp()
        and not exists(select 1 from private.sale_refund_attempts x where x.shop_id=new.shop_id
          and x.authorization_id=new.authorization_id and x.outcome in ('unresolved','executed')))))$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_transition_expiry_cancel_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);

  source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  needle:=$n$  session_row public.shop_sessions; created_at timestamptz:=clock_timestamp();$n$;
  replacement:=$r$  session_row public.shop_sessions; created_at timestamptz:=clock_timestamp(); expired_auth record;$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_authorize_declaration_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  needle:=$n$  perform private.lock_sale_amendment_subject(shop,saleid);
  select s.* into sale_row from public.sales s where s.shop_id=shop and s.id=saleid for update;$n$;
  replacement:=$r$  perform private.lock_sale_amendment_subject(shop,saleid);
  select s.* into sale_row from public.sales s where s.shop_id=shop and s.id=saleid for update;
  for expired_auth in select a.id from private.sale_refund_authorizations a
      where a.shop_id=shop and a.sale_id=saleid and a.current_state='authorized'
        and a.expires_at<=clock_timestamp()
        and not exists(select 1 from private.sale_refund_attempts x where x.shop_id=a.shop_id
          and x.authorization_id=a.id and x.outcome in ('unresolved','executed'))
      order by a.id for update
  loop
    perform private.sale_refund_transition(shop,expired_auth.id,opid,'cancelled','expired_replaced');
  end loop;$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_authorize_expiry_materialize_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  needle:=$n$and a.current_state in ('authorized','executing','executed') and a.expires_at>clock_timestamp()) then$n$;
  replacement:=$r$and a.current_state in ('authorized','executing','executed')
        and (a.current_state<>'authorized' or a.expires_at>clock_timestamp())) then$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_authorize_exclusivity_expiry_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  -- An unknown overlap must become the canonical persisted rejected operation;
  -- roll back only the attempted immediate completion work.
  needle:=$n$    perform private.sale_refund_complete(shop,authid,opid,'immediate');$n$;
  replacement:=$r$    begin
      perform private.sale_refund_complete(shop,authid,opid,'immediate');
    exception when check_violation then
      if sqlerrm='reconciliation_overlap_unknown' then
        return private.finish_operation(shop,opid,'rejected','reconciliation_overlap_unknown','{}');
      end if;
      raise;
    end;$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_authorize_immediate_completion_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;

  -- F1: correction RPC and direct correction-amendment insertion both observe
  -- an executing/executed refund after its nominal authorization expiry.
  source:=pg_catalog.pg_get_functiondef('public.correct_sale(jsonb)'::regprocedure);
  needle:=$n$r.current_state in ('authorized','executing','executed') and r.expires_at>clock_timestamp()$n$;
  replacement:=$r$r.current_state in ('authorized','executing','executed')
        and (r.current_state<>'authorized' or r.expires_at>clock_timestamp())$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'correct_sale_refund_expiry_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);


  source:=pg_catalog.pg_get_functiondef('private.guard_sale_amendment_write()'::regprocedure);
  needle:=$n$  if new.amendment_kind='refund' then$n$;
  replacement:=$r$  if new.amendment_kind<>'refund' and exists(
      select 1 from private.sale_refund_authorizations r where r.shop_id=new.shop_id and r.sale_id=new.sale_id
        and r.current_state in ('authorized','executing','executed')
        and (r.current_state<>'authorized' or r.expires_at>clock_timestamp())) then
    raise exception 'sale_refund_pending' using errcode='23514';
  end if;
  if new.amendment_kind='refund' then$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'sale_amendment_refund_pending_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);

  -- F4: completed amendment tender reversals must match each immutable tender
  -- plan component. Reversal rows store positive cents with direction = -1.
  source:=pg_catalog.pg_get_functiondef('private.assert_sale_refund_integrity(uuid,uuid,text)'::regprocedure);
  needle:=$n$    if exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=target_shop and l.authorization_id=target_authorization$n$;
  replacement:=$r$    if (select coalesce(sum(t.amount_cents::numeric*t.direction::numeric),0)
          from public.sale_amendment_tenders t where t.shop_id=target_shop
            and t.amendment_id=completion.amendment_id and t.tender_type='cash' and t.effect_type='reversal')
          <>-a.cash_reversal_cents::numeric
      or (select coalesce(sum(t.amount_cents::numeric*t.direction::numeric),0)
          from public.sale_amendment_tenders t where t.shop_id=target_shop
            and t.amendment_id=completion.amendment_id and t.tender_type='card' and t.effect_type='reversal')
          <>-a.card_reversal_cents::numeric
      or (select coalesce(sum(t.amount_cents::numeric*t.direction::numeric),0)
          from public.sale_amendment_tenders t where t.shop_id=target_shop
            and t.amendment_id=completion.amendment_id and t.tender_type='credit' and t.effect_type='reversal')
          <>-a.credit_reversal_cents::numeric then
      raise exception 'refund_tender_plan_conservation_failed' using errcode='23514';
    end if;
    if exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=target_shop and l.authorization_id=target_authorization$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_tender_plan_assertion_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);

  -- F6: statement-level trigger enforcement applies even to privileged local
  -- writers which bypass API-role grants.
  foreach marker in array array[
    'sale_refund_authorizations','sale_refund_authorization_credit','sale_refund_authorization_legs',
    'sale_refund_authorization_lines','sale_refund_authorization_transitions','sale_refund_attempts',
    'sale_refund_attempt_reports','sale_refund_finalization_phases','sale_refund_completions',
    'sale_refund_payouts','sale_refund_payout_reimbursements'
  ] loop
    execute pg_catalog.format('drop trigger if exists %I on private.%I',marker||'_no_truncate',marker);
    execute pg_catalog.format('create trigger %I before truncate on private.%I for each statement execute function private.reject_refund_phase_truncate()',marker||'_no_truncate',marker);
  end loop;

  -- Repin all changed refund functions only after confirming the complete
  -- replacement bodies now present, and assert the full truncation trigger set.
  cap_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  needle:=$n$    ('private.sale_refund_complete(uuid,uuid,uuid,text)'$n$;
  replacement:=$r$    ('private.guard_refund_transition_insert()','0000000000000000000000000000000000000000000000000000000000000000'),
    ('private.sale_refund_complete(uuid,uuid,uuid,text)'$r$;
  if pg_catalog.strpos(cap_source,needle)=0 then raise exception 'refund_transition_capability_insert_anchor_missing' using errcode='P0001'; end if;
  cap_source:=pg_catalog.replace(cap_source,needle,replacement);
  needle:=$n$  for spec in select * from (values$n$;
  replacement:=$r$  if (select count(*) from pg_catalog.pg_trigger t
      join pg_catalog.pg_class c on c.oid=t.tgrelid join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='private' and c.relname in ('sale_refund_authorizations','sale_refund_authorization_credit',
        'sale_refund_authorization_legs','sale_refund_authorization_lines','sale_refund_authorization_transitions',
        'sale_refund_attempts','sale_refund_attempt_reports','sale_refund_finalization_phases','sale_refund_completions',
        'sale_refund_payouts','sale_refund_payout_reimbursements') and t.tgname=c.relname||'_no_truncate'
        and not t.tgisinternal and t.tgtype=34)<>11 then
    raise exception 'refund_truncate_guards_incomplete' using errcode='P0001';
  end if;
  for spec in select * from (values$r$;
  if pg_catalog.strpos(cap_source,needle)=0 then raise exception 'refund_capability_truncate_anchor_missing' using errcode='P0001'; end if;
  cap_source:=pg_catalog.replace(cap_source,needle,replacement);
  foreach marker in array array[
    'private.guard_refund_attempt_write()','private.assert_refund_plan(uuid,uuid)',
    'private.guard_refund_transition_insert()','public.sale_refund_authorize(jsonb)',
    'private.assert_sale_refund_integrity(uuid,uuid,text)'
  ] loop
    needle:=pg_catalog.quote_literal(marker)||',';
    if pg_catalog.strpos(cap_source,needle)=0 then raise exception 'refund_capability_fingerprint_anchor_missing:%',marker using errcode='P0001'; end if;
    tail:=pg_catalog.substr(cap_source,pg_catalog.length(cap_source)
      -pg_catalog.strpos(pg_catalog.reverse(cap_source),pg_catalog.reverse(needle))+2);
    if pg_catalog.substr(tail,1,1)<>'''' then raise exception 'refund_capability_fingerprint_missing:%',marker using errcode='P0001'; end if;
    old_fp:=pg_catalog.substr(tail,2,64);
    new_fp:=pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef(marker::regprocedure),'sha256'),'hex');
    cap_source:=pg_catalog.replace(cap_source,needle||pg_catalog.quote_literal(old_fp),needle||pg_catalog.quote_literal(new_fp));
  end loop;
  execute cap_source;

  -- The existing 13.0C manifest also pins the correction RPC. Refresh that
  -- fingerprint after the predicate correction and add a pin for its shared
  -- amendment write guard.
  cap_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  needle:=$n$    ('private.guard_sale_amendment_effect_movement()'::regprocedure$n$;
  replacement:=$r$    ('private.guard_sale_amendment_write()'::regprocedure,'CORRECTION_REFUND_PENDING_GUARD','0000000000000000000000000000000000000000000000000000000000000000'),
    ('private.guard_sale_amendment_effect_movement()'::regprocedure$r$;
  if pg_catalog.strpos(cap_source,needle)=0 then raise exception 'correction_guard_capability_insert_anchor_missing' using errcode='P0001'; end if;
  cap_source:=pg_catalog.replace(cap_source,needle,replacement);
  foreach marker in array array[
    'public.correct_sale(jsonb)','private.guard_sale_amendment_write()'
  ] loop
    if marker='public.correct_sale(jsonb)' then
      needle:=$n$'public.correct_sale(jsonb)'::regprocedure,'CORRECTION_COMMAND',$n$;
    else
      needle:=$n$'private.guard_sale_amendment_write()'::regprocedure,'CORRECTION_REFUND_PENDING_GUARD',$n$;
    end if;
    if pg_catalog.strpos(cap_source,needle)=0 then raise exception 'correction_capability_fingerprint_anchor_missing:%',marker using errcode='P0001'; end if;
    tail:=pg_catalog.substr(cap_source,pg_catalog.length(cap_source)
      -pg_catalog.strpos(pg_catalog.reverse(cap_source),pg_catalog.reverse(needle))+2);
    old_fp:=pg_catalog.substr(tail,2,64);
    new_fp:=pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef(marker::regprocedure),'sha256'),'hex');
    cap_source:=pg_catalog.replace(cap_source,needle||pg_catalog.quote_literal(old_fp),
      needle||pg_catalog.quote_literal(new_fp));
  end loop;
  execute cap_source;
end
$refund_review_corrections$;

revoke all on function private.guard_refund_attempt_write(),private.assert_refund_plan(uuid,uuid),
  private.guard_refund_transition_insert(),private.guard_sale_amendment_write(),
  private.assert_sale_refund_integrity(uuid,uuid,text),private.assert_sprint13_2b_capabilities()
  from public,anon,authenticated,service_role;
select private.assert_sprint13_2b_capabilities();
select private.assert_sprint13c_capabilities();
