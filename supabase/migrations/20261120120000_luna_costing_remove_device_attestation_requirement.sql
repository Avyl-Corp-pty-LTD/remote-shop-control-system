begin;

-- CEO decision 2026-11-20: costing activation no longer requires an Owner device attestation.
--
-- The attestation was an Owner-supplied statement (a device count and a free-text explanation). The
-- server never compared it with a device registry or any local operation queue, and it feeds no costing
-- calculation, so it did not establish that offline work had been synchronised. The Owner's deliberate
-- Activate action is the explicit decision.
--
-- This migration removes ONLY that requirement, by patching the live definitions (each anchor must occur
-- exactly once; a function that is already patched is skipped, so a re-run is a no-op):
--
--   1. private.cost_activate_shop: drops the "recent attestation by this Owner in this session, no older
--      than 30 minutes" refusal (COSTING_ACTIVATION_REFUSED: OFFLINE_CHECKPOINT_ATTESTATION_MISSING_OR_STALE).
--   2. public.inventory_costing_status_v1: drops the checkpoint lookup, its effect on the BLOCKED state, and
--      the checkpointReady / offlineCompleteness fields, so readiness reports only real prerequisites.
--
-- Everything that is a genuine control is carried over byte for byte: Owner-only operation claim, payload
-- binding, an open/active session, unreconciled stock counts, another active/closing session, pending
-- operations, product locks and the per-shop cost gate lock, global release, per-shop hold, shop
-- authorisation (single use), exact declaration-versus-ledger preflight, current-revision check, and the
-- activation / provenance / release-consumption / opening-declaration inserts.
--
-- Deliberately NOT changed:
--   * private.inventory_costing_checkpoint_attestations and its immutability triggers: historical rows are
--     kept and stay protected.
--   * public.inventory_costing_checkpoint_attest(jsonb): left callable and unchanged as a DEPRECATED
--     compatibility endpoint for clients that still send it. Nothing reads what it records any more.
--     Its removal (revoking execute) is a separate follow-up once no client calls it.
--   * public.inventory_costing_activate(jsonb): its refusal mapping for the old code is now unreachable.
do $remove_attestation$
declare
  core_sig constant text := 'private.cost_activate_shop(uuid,uuid,text,jsonb)';
  status_sig constant text := 'public.inventory_costing_status_v1(uuid)';
  src text; patched text; rule record; n integer;
  core_block constant text := $anchor$
  if not exists(select 1 from private.inventory_costing_checkpoint_attestations a
      where a.shop_id=p_shop_id and a.shop_session_id=op.shop_session_id and a.actor_user_id=op.actor_user_id
        and a.attested_at>=clock_timestamp()-interval '30 minutes' and a.attested_at<=clock_timestamp()) then
    raise exception 'COSTING_ACTIVATION_REFUSED: OFFLINE_CHECKPOINT_ATTESTATION_MISSING_OR_STALE' using errcode='CA001';
  end if;
$anchor$;
begin
  -- 0. Preconditions: this migration assumes the earlier session and hold rewrites are already in place
  -- (20261120110000: open or active session; 20261119100000: per-shop hold). Refuse to run, changing
  -- nothing, if they are not, so a database applied out of order cannot end up half-converted.
  src := pg_catalog.pg_get_functiondef(core_sig::regprocedure);
  if position('s.state in (''open'',''active'') for update;' in src) = 0 then
    raise exception 'attestation_removal_requires_20261120110000: activation core does not accept an open session'
      using errcode='P0001';
  end if;
  if position('SHOP_ACTIVATION_HELD' in src) = 0 then
    raise exception 'attestation_removal_requires_20261119100000: activation core has no per-shop hold check'
      using errcode='P0001';
  end if;
  if position('s.state in (''open'',''active'')' in pg_catalog.pg_get_functiondef(status_sig::regprocedure)) = 0 then
    raise exception 'attestation_removal_requires_20261120110000: status reader does not treat an open session as current'
      using errcode='P0001';
  end if;

  -- 1. Activation core.
  if position('OFFLINE_CHECKPOINT_ATTESTATION_MISSING_OR_STALE' in src) > 0 then
    n := (length(src) - length(replace(src, core_block, ''))) / length(core_block);
    if n <> 1 then
      raise exception 'attestation_anchor_missing_or_ambiguous: activation core (found %)', n using errcode='P0001';
    end if;
    patched := replace(src, core_block, E'\n');
    if position('checkpoint_attestations' in patched) > 0 or position('PENDING_OPERATION' in patched) = 0
       or position('RELEASE_NOT_APPROVED' in patched) = 0 or position('SHOP_ACTIVATION_HELD' in patched) = 0
       or position('PENDING_RECONCILIATION' in patched) = 0 or position('OPEN_SESSION' in patched) = 0
       or position('DECLARATION_NOT_CURRENT_REVISION' in patched) = 0 then
      raise exception 'attestation_patch_incomplete: activation core' using errcode='P0001';
    end if;
    execute patched;
  end if;

  -- 2. Status reader.
  src := pg_catalog.pg_get_functiondef(status_sig::regprocedure);
  if position('checkpoint_ready' in src) > 0 then
    patched := src;
    for rule in select * from (values
      ($a$  select exists(select 1 from private.inventory_costing_checkpoint_attestations a where a.shop_id=p_shop_id
    and a.shop_session_id=current_session and a.actor_user_id=auth.uid()
    and a.attested_at>=clock_timestamp()-interval '30 minutes' and a.attested_at<=clock_timestamp()) into checkpoint_ready;
$a$, ''),
      ('unresolved>0 or reconciliation_pending or not checkpoint_ready or session_conflict then',
       'unresolved>0 or reconciliation_pending or session_conflict then'),
      ('''unresolvedOperations'',unresolved,''checkpointReady'',checkpoint_ready,', '''unresolvedOperations'',unresolved,'),
      (E'''lastRefusalCode'',last_refusal,\n    ''offlineCompleteness'',''OWNER_ATTESTATION_REQUIRED'');', '''lastRefusalCode'',last_refusal);'),
      ('unresolved integer; checkpoint_ready boolean; reconciliation_pending boolean;',
       'unresolved integer; reconciliation_pending boolean;')
    ) as v(old_text, new_text) loop
      n := (length(patched) - length(replace(patched, rule.old_text, ''))) / length(rule.old_text);
      if n <> 1 then
        raise exception 'attestation_anchor_missing_or_ambiguous: status reader "%" (found %)', left(rule.old_text, 40), n
          using errcode='P0001';
      end if;
      patched := replace(patched, rule.old_text, rule.new_text);
    end loop;
    if position('checkpoint' in patched) > 0 or position('offlineCompleteness' in patched) > 0
       or position('reconciliation_pending' in patched) = 0 or position('session_conflict' in patched) = 0 then
      raise exception 'attestation_patch_incomplete: status reader' using errcode='P0001';
    end if;
    execute patched;
  end if;
end
$remove_attestation$;

comment on function public.inventory_costing_checkpoint_attest(jsonb) is
  'DEPRECATED 2026-11-20: costing activation no longer requires or reads a device attestation. Kept callable for compatibility; its table is historical audit evidence.';

commit;
