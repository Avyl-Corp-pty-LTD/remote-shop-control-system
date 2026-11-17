begin;

-- Costing activation no longer waits for a manual, per-shop AVYL authorization.
--
-- Before: every shop needed a row issued by a privileged maintenance session
-- (private.issue_inventory_costing_shop_authorization) before its Owner could activate costing.
-- That made every new customer shop an AVYL operations ticket.
--
-- Now: the single AVYL gate is the GLOBAL contract approval (private.inventory_costing_release_approvals),
-- which is still issued only by a privileged maintenance session, once per calculation contract version.
-- Once that approval exists, an Owner's own activation request mints the per-shop authorization itself,
-- inside the same transaction that consumes it. Everything else is unchanged:
--   * the Owner-only operation kernel, fresh active session, and 30-minute device checkpoint attestation
--   * OPEN_SESSION, PENDING_OPERATION and PENDING_RECONCILIATION refusals
--   * every declaration and stock preflight check
--   * the per-shop advisory lock and the single-use, immutable consumption record
--   * activation irreversibility (one activation row per shop)
-- A manually issued authorization is still honoured first, so existing issuance, tests and provenance
-- keep working. The automatic row is recorded like any other (reference 'automatic:global-release:<contract>'),
-- so provenance always shows which path authorised an activation.

do $automatic_shop_release$
declare
  activation_source text;
  activation_rewritten text;
  status_source text;
  status_rewritten text;
  missing_refusal text;
  automatic_release text;
  status_block text;
  status_replacement text;
begin
  -- 1. Activation: mint the shop authorization from the global approval instead of refusing.
  activation_source:=pg_catalog.pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure);
  missing_refusal:=$missing$
  if not found then raise exception 'COSTING_ACTIVATION_REFUSED: SHOP_AUTHORIZATION_MISSING_EXPIRED_OR_CONSUMED' using errcode='CA001'; end if;
$missing$;
  automatic_release:=$automatic$
  if not found and exists(select 1 from private.inventory_costing_activations a where a.shop_id=p_shop_id) then
    -- The shop's single-use authority has already been spent by its activation.
    raise exception 'COSTING_ACTIVATION_REFUSED: SHOP_AUTHORIZATION_MISSING_EXPIRED_OR_CONSUMED' using errcode='CA001';
  elsif not found then
    -- Automatic release. The global approval was verified above while holding the per-shop costing
    -- lock, no activation exists yet (the activation insert below is unique per shop), and the row is
    -- consumed by this same transaction. It cannot outlive the activation it authorises.
    insert into private.inventory_costing_shop_release_authorizations
      (shop_id,contract_version,approval_reference,authorized_by,authorized_at,expires_at)
    values (p_shop_id,p_contract,'automatic:global-release:'||p_contract,
      'LUNA automatic release (global contract approval)',clock_timestamp(),clock_timestamp()+interval '1 hour')
    returning * into release_auth;
  end if;
$automatic$;
  if pg_catalog.strpos(activation_source,missing_refusal)=0 then
    raise exception 'costing activation authorization anchor missing' using errcode='P0001';
  end if;
  activation_rewritten:=pg_catalog.replace(activation_source,missing_refusal,automatic_release);
  if activation_rewritten=activation_source or pg_catalog.strpos(activation_rewritten,'automatic:global-release:')=0 then
    raise exception 'costing activation automatic release rewrite failed' using errcode='P0001';
  end if;
  execute activation_rewritten;

  -- 2. Status: once the global approval exists, shop authorization is available without an AVYL step.
  status_source:=pg_catalog.pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure);
  status_block:=$status$
  select exists(select 1 from private.inventory_costing_shop_release_authorizations a where a.shop_id=p_shop_id
    and a.contract_version=private.cost_contract_version() and a.expires_at>clock_timestamp()
    and not exists(select 1 from private.inventory_costing_shop_release_consumptions c where c.authorization_id=a.authorization_id)) into shop_release;
$status$;
  status_replacement:=$replacement$
  -- Automatic release: the global approval is the only AVYL gate. A manually issued authorization
  -- still counts, but is no longer required.
  shop_release:=global_release;
$replacement$;
  if pg_catalog.strpos(status_source,status_block)=0 then
    raise exception 'costing status authorization anchor missing' using errcode='P0001';
  end if;
  status_rewritten:=pg_catalog.replace(status_source,status_block,status_replacement);
  if status_rewritten=status_source then
    raise exception 'costing status automatic release rewrite failed' using errcode='P0001';
  end if;
  execute status_rewritten;
end;
$automatic_shop_release$;

commit;
