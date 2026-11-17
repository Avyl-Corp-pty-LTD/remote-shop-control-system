begin;

-- Refuse to enter CLOSING in a shop that cannot complete the closing workflow (CEO decisions D3 and D6).
--
-- Rule: when the deployment gate (public.closing_regime_activation_gate) is enabled and the shop has no
-- closing_regime_activations row, entering CLOSING is refused with the stable code closing_not_activated
-- (SQLSTATE P0001) BEFORE any session state changes. Before the gate is enabled, behaviour is unchanged, which
-- keeps the dormant-regime and legacy deployments, grandfathered boundary attempts and every existing fixture
-- working. resume_shop_trading, the exception close and the close paths are not touched.
--
-- Two public RPCs can move a session from ACTIVE to CLOSING and both are granted to the authenticated role, so a
-- normal Worker can call either directly through the Data API:
--   * public.begin_shop_closing_v2(uuid, integer)  (the shipped app)
--   * public.begin_shop_closing(uuid)              (legacy v1; callable directly, so it must be closed too)
-- Both get the same condition. Authorization is evaluated first in each, so a caller who is not a member of the
-- shop learns nothing about its activation state.

do $closing_gate$
declare
  s text; marker text; added text; n integer;
begin
  -- v2 (membership is already checked before the marker).
  s := pg_catalog.pg_get_functiondef('public.begin_shop_closing_v2(uuid,integer)'::regprocedure);
  if pg_catalog.strpos(s, 'closing_not_activated') = 0 then
    marker := E'  perform set_config(''avyl.blind_contract'',''3'',true);\n';
    added := E'  if exists(select 1 from public.closing_regime_activation_gate g where g.id)\n'
      || E'     and not exists(select 1 from public.closing_regime_activations a where a.shop_id=shop_key) then\n'
      || E'    raise exception ''closing_not_activated'' using errcode=''P0001'';\n  end if;\n';
    n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, marker, ''))) / pg_catalog.length(marker);
    if n <> 1 then raise exception 'begin_shop_closing_v2 anchor: expected 1, found %', n using errcode = 'P0001'; end if;
    execute pg_catalog.replace(s, marker, added || marker);
  end if;

  -- v1: authorise the caller by membership inside the condition, because v1 itself has no earlier membership check.
  s := pg_catalog.pg_get_functiondef('public.begin_shop_closing(uuid)'::regprocedure);
  if pg_catalog.strpos(s, 'closing_not_activated') = 0 then
    marker := E'  return private.transition_session_for_actor(p_session_id,''active'',''closing'');\n';
    added := E'  if exists(select 1 from public.closing_regime_activation_gate g where g.id)\n'
      || E'     and exists(select 1 from public.shop_sessions s2\n'
      || E'       join public.shop_memberships m on m.shop_id=s2.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null\n'
      || E'       where s2.id=p_session_id\n'
      || E'         and not exists(select 1 from public.closing_regime_activations a where a.shop_id=s2.shop_id)) then\n'
      || E'    raise exception ''closing_not_activated'' using errcode=''P0001'';\n  end if;\n';
    n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, marker, ''))) / pg_catalog.length(marker);
    if n <> 1 then raise exception 'begin_shop_closing anchor: expected 1, found %', n using errcode = 'P0001'; end if;
    execute pg_catalog.replace(s, marker, added || marker);
  end if;
end $closing_gate$;

commit;
