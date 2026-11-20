begin;

-- Owner can activate costing before trading starts (decision 2026-11-20), following
-- 20261120100000 (opening cost declarations before trading).
--
-- Activation and its device checkpoint required the Owner's session to be actively trading. A session
-- that is open but not yet trading is at least as safe for activation: Workers cannot record sales in
-- it, so no sale can race the checkpoint. This migration changes exactly three predicates, each patched
-- from the live definition and refused unless it occurs exactly once:
--
--   1. private.cost_activate_shop: the activation operation's session may be 'open' or 'active'.
--   2. public.inventory_costing_checkpoint_attest: the attestation's session may be 'open' or 'active'.
--   3. public.inventory_costing_status_v1: the "current session" used to report a fresh checkpoint and
--      session conflicts may be 'open' or 'active', so the status agrees with 1 and 2.
--
-- Unchanged: a closing or closed session is still refused; another active or closing session still
-- blocks (OPEN_SESSION / operational_checkpoint_incomplete); claimed or awaiting operations, unreviewed
-- stock counts, the impossible session ordering, the 30-minute fresh-checkpoint window, the shop hold,
-- the release and shop authorization, declarations and every activation write are carried over byte
-- for byte. A re-run is a no-op.
do $activation_before_trading$
declare
  target record; source text; patched text;
begin
  for target in select * from (values
    ('private.cost_activate_shop(uuid,uuid,text,jsonb)',
     's.id=op.shop_session_id and s.shop_id=p_shop_id and s.state=''active'' for update;',
     's.id=op.shop_session_id and s.shop_id=p_shop_id and s.state in (''open'',''active'') for update;'),
    ('public.inventory_costing_checkpoint_attest(jsonb)',
     'if not found or current_session.state<>''active'' then',
     'if not found or current_session.state not in (''open'',''active'') then'),
    ('public.inventory_costing_status_v1(uuid)',
     'where s.shop_id=p_shop_id and s.state=''active''',
     'where s.shop_id=p_shop_id and s.state in (''open'',''active'')')
  ) as v(signature, old_rule, new_rule)
  loop
    source:=pg_catalog.pg_get_functiondef(target.signature::regprocedure);
    if position(target.new_rule in source)>0 and position(target.old_rule in source)=0 then
      continue; -- already patched
    end if;
    if (length(source)-length(replace(source,target.old_rule,'')))/length(target.old_rule)<>1 then
      raise exception 'activation_session_rule_anchor_missing_or_ambiguous: %', target.signature
        using errcode='P0001';
    end if;
    patched:=replace(source,target.old_rule,target.new_rule);
    if position(target.new_rule in patched)=0 then
      raise exception 'activation_session_rule_patch_incomplete: %', target.signature using errcode='P0001';
    end if;
    execute patched;
  end loop;
end
$activation_before_trading$;

commit;
