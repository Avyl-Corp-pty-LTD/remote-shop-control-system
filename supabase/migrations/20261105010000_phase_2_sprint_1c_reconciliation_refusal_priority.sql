begin;

-- A valid operational attestation cannot be recorded while stock reconciliation is pending.
-- Return that actionable blocker before the activation wrapper checks for a fresh attestation.
do $checkpoint_refusal_priority$
declare
  source text;
  checkpoint_block text;
  reconciliation_block text;
  rewritten text;
begin
  source:=pg_catalog.pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure);
  checkpoint_block:=$checkpoint$
  if not exists(select 1 from private.inventory_costing_checkpoint_attestations a
      where a.shop_id=p_shop_id and a.shop_session_id=op.shop_session_id and a.actor_user_id=op.actor_user_id
        and a.attested_at>=clock_timestamp()-interval '30 minutes' and a.attested_at<=clock_timestamp()) then
    raise exception 'COSTING_ACTIVATION_REFUSED: OFFLINE_CHECKPOINT_ATTESTATION_MISSING_OR_STALE' using errcode='CA001';
  end if;
$checkpoint$;
  reconciliation_block:=$reconciliation$
  if exists(select 1 from public.stock_counts c join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id
       where c.shop_id=p_shop_id and c.validity='valid' and l.difference<>0 and not exists(
         select 1 from public.stock_reconciliation_decision_lines d where d.shop_id=c.shop_id and d.count_id=c.id and d.product_id=l.product_id)) then
    raise exception 'COSTING_ACTIVATION_REFUSED: PENDING_RECONCILIATION' using errcode='CA001';
  end if;
$reconciliation$;
  if pg_catalog.strpos(source,checkpoint_block)=0 or pg_catalog.strpos(source,reconciliation_block)=0 then
    raise exception 'Sprint 1C activation checkpoint anchors missing' using errcode='P0001';
  end if;
  rewritten:=pg_catalog.replace(source,reconciliation_block,'');
  rewritten:=pg_catalog.replace(rewritten,checkpoint_block,reconciliation_block||checkpoint_block);
  if rewritten=source or pg_catalog.strpos(rewritten,reconciliation_block)>=pg_catalog.strpos(rewritten,checkpoint_block) then
    raise exception 'Sprint 1C activation checkpoint priority rewrite failed' using errcode='P0001';
  end if;
  execute rewritten;
end;
$checkpoint_refusal_priority$;

commit;
