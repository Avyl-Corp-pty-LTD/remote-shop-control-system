begin;

-- Costing activation during an ordinary open trading session (CEO requirement).
--
-- inventory_costing_checkpoint_attest no longer demands that a PREVIOUS session was closed. That predicate
-- ("closed_at is null or ...") is the ONLY thing that made the device check fail in a shop that had never
-- closed a session. Everything it was meant to protect is enforced separately and atomically by
-- private.cost_activate_shop, under the per-shop costing lock and a FOR UPDATE lock on every product:
--   * exactly one open session (the Owner's own), no claimed/awaiting operation, no unreconciled stock count
--   * a device attestation from this Owner and session no older than 30 minutes (an Owner-attested device count; the server records it, it cannot verify it)
--   * the declared quantity of every stocked product equals the authoritative ledger quantity exactly
--   * a global release approval, and a single-use shop authorization
-- The attest function keeps its own copies of the open-session, pending-operation and reconciliation refusals,
-- and keeps refusing an active session that opened at or before the latest close (an impossible ordering).
--
-- The costing boundary is unchanged and is already deterministic without any timestamp reasoning: every
-- registered inventory writer locks the products it moves FOR UPDATE before inserting a movement, and
-- activation takes the same locks on ALL of the shop's products before it reads stock. A movement therefore
-- either committed before activation (it is inside the declared opening quantity and is never costed) or waits
-- behind activation and is costed in its own statement (recorded_at is assigned after the activation commit).
-- Nothing already accepted is rewritten.

do $mid_session$
declare
  s text; old_pred text; new_pred text; n integer;
begin
  s := pg_catalog.pg_get_functiondef('public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure);
  if pg_catalog.strpos(s, 'closed_at is not null and current_session.opened_at<=closed_at') = 0 then
    old_pred := 'if closed_at is null or current_session.opened_at<=closed_at';
    new_pred := 'if (closed_at is not null and current_session.opened_at<=closed_at)';
    n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, old_pred, ''))) / pg_catalog.length(old_pred);
    if n <> 1 then
      raise exception 'inventory_costing_checkpoint_attest anchor: expected 1, found %', n using errcode = 'P0001';
    end if;
    execute pg_catalog.replace(s, old_pred, new_pred);
  end if;
end;
$mid_session$;

revoke all on function public.inventory_costing_checkpoint_attest(jsonb) from public, anon;
grant execute on function public.inventory_costing_checkpoint_attest(jsonb) to authenticated;

commit;
