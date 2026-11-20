begin;

-- Owner product costs before trading starts (decision 2026-11-20).
--
-- An Owner setting up a shop records opening stock in a session that is open but not yet trading
-- (inventory.opening_balance already accepts that). Opening cost declarations were refused until the
-- shop was actively trading, so the Owner had to start a business day just to enter what stock cost.
--
-- This changes exactly one rule in public.inventory_costing_declaration_save_v1: the operation's
-- session may now be 'open' or 'active' (not only 'active'). Everything else is untouched and is
-- carried over from the live definition byte for byte: Owner-only, payload validation, the product
-- lock, the costing-already-active refusal, the expected-revision check, the stale flag computed from
-- the quantity on hand, the revision insert and the result codes. A closing or closed session is still
-- refused with session_not_active. Activation (inventory_costing_activate) and the checkpoint
-- attestation still require an active session; they are not changed here.
do $declaration_before_trading$
declare source text; patched text;
  old_rule text:='s.id=op.shop_session_id and s.state=''active'') then';
  new_rule text:='s.id=op.shop_session_id and s.state in (''open'',''active'')) then';
begin
  source:=pg_catalog.pg_get_functiondef('public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure);
  -- Already patched (a manual re-run): nothing to do.
  if position(new_rule in source)>0 and position(old_rule in source)=0 then
    return;
  end if;
  if (length(source)-length(replace(source,old_rule,'')))/length(old_rule)<>1 then
    raise exception 'declaration_session_rule_anchor_missing_or_ambiguous' using errcode='P0001';
  end if;
  patched:=replace(source,old_rule,new_rule);
  if position(new_rule in patched)=0 or position('session_not_active' in patched)=0 then
    raise exception 'declaration_session_rule_patch_incomplete' using errcode='P0001';
  end if;
  execute patched;
end
$declaration_before_trading$;

-- CREATE OR REPLACE keeps the owner and grants; restate them so the boundary is explicit.
alter function public.inventory_costing_declaration_save_v1(jsonb) owner to postgres;
revoke all on function public.inventory_costing_declaration_save_v1(jsonb) from public,anon;
grant execute on function public.inventory_costing_declaration_save_v1(jsonb) to authenticated;

commit;
