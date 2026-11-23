-- Worker-led "Undo closing": a Worker (or Owner) who started closing by mistake can return the session to
-- trading, but only while nothing has been committed for that closing attempt.
--
-- Contract:
--  * It is the existing guarded closing -> active transition (private.transition_shop_session), not a status
--    update. That function already locks the shop and the session, requires the live closing attempt, appends the
--    immutable shop_session_state_history row (actor, role, time) and advances the visibility generation.
--    The only change to it is that the Owner-only restriction on closing -> active is lifted for the one caller
--    below, signalled by a transaction-local setting that only public.worker_undo_closing_v1 sets.
--  * Refusal is decided under the same shop/session locks, so it serialises with count, custody and close writers.
--    Undo is refused when, for the live attempt, any of these exist: a stock count, a cash count, a custody
--    request or bank deposit that is not rejected/cancelled, or an operation that is claimed, awaiting
--    dependencies or needing attention. A closed session is never reopened.
--  * Exact replay: if the live history already shows this actor's closing -> active transition for the attempt
--    that was requested, the call returns the same result instead of transitioning twice.
--  * public.worker_closing_status_v1 is a read-only reader of the same decision for the UI. It never mutates.

-- 1. Lift the Owner-only restriction for the checked undo path only.
do $patch$
declare def text; needle constant text :=
  E'  if expected_from=''closing'' and target_state=''active'' and actor_membership_role<>''owner'' then\n';
declare replacement constant text :=
  E'  if expected_from=''closing'' and target_state=''active'' and actor_membership_role<>''owner''\n'
  || E'     and current_setting(''avyl.worker_undo_closing'',true) is distinct from ''1'' then\n';
declare occurrences integer;
begin
  def := pg_catalog.pg_get_functiondef(
    'private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role)'::regprocedure);
  occurrences := (pg_catalog.length(def) - pg_catalog.length(pg_catalog.replace(def, needle, ''))) / pg_catalog.length(needle);
  if occurrences <> 1 then
    raise exception 'worker_undo_closing_patch_anchor: expected 1, found %', occurrences using errcode = 'P0001';
  end if;
  execute pg_catalog.replace(def, needle, replacement);
end
$patch$;

-- 2. The single source of truth for what blocks an undo (NULL means eligible).
create function private.closing_undo_refusal(p_shop uuid, p_session uuid, p_attempt integer)
returns text language sql stable security definer set search_path = '' as $function$
  select case
    when exists(select 1 from public.stock_counts c where c.shop_id=p_shop and c.shop_session_id=p_session
        and c.closing_attempt_seq=p_attempt) then 'closing_has_stock_count'
    when exists(select 1 from public.cash_counts c where c.shop_id=p_shop and c.shop_session_id=p_session
        and c.closing_attempt_seq=p_attempt) then 'closing_has_cash_count'
    when exists(select 1 from public.cash_deposit_requests r where r.shop_id=p_shop and r.shop_session_id=p_session
        and private.cash_deposit_current_state(r.shop_id,r.request_id) not in ('REJECTED','CANCELLED'))
      or exists(select 1 from public.bank_deposits d where d.shop_id=p_shop and d.shop_session_id=p_session)
      then 'closing_has_custody'
    when exists(select 1 from public.operations o where o.shop_id=p_shop and o.shop_session_id=p_session
        and o.state in ('claimed','awaiting_dependencies','needs_attention')) then 'closing_has_unresolved_operations'
    else null
  end
$function$;

-- 3. Read-only status for the Worker closing screens.
create function public.worker_closing_status_v1(p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); shop uuid; sess public.shop_sessions; attempt integer; refusal text;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  if p_session_id is null then raise exception 'invalid_undo_command' using errcode='22023'; end if;
  select s.* into sess from public.shop_sessions s where s.id=p_session_id;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  if not exists(select 1 from public.shop_memberships m where m.shop_id=sess.shop_id and m.user_id=actor
      and m.revoked_at is null and m.role in ('owner','worker')) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if sess.state<>'closing' then
    return jsonb_build_object('contractVersion',1,'sessionId',sess.id,'state',sess.state,
      'closingAttemptSeq',null,'canUndo',false,
      'refusalCode',case when sess.state='closed' then 'closing_completed' else 'not_closing' end);
  end if;
  select max(h.seq) into attempt from public.shop_session_state_history h
    where h.shop_id=sess.shop_id and h.session_id=sess.id and h.to_state='closing';
  refusal:=private.closing_undo_refusal(sess.shop_id,sess.id,attempt);
  return jsonb_build_object('contractVersion',1,'sessionId',sess.id,'state',sess.state,
    'closingAttemptSeq',attempt,'canUndo',refusal is null,'refusalCode',refusal);
end;
$function$;

-- 4. The undo itself.
create function public.worker_undo_closing_v1(p_session_id uuid, p_expected_closing_attempt_seq integer)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); shop uuid; actor_kind public.shop_role; sess public.shop_sessions;
  live_attempt integer; refusal text; last_hist public.shop_session_state_history; result public.shop_sessions;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  if p_session_id is null or p_expected_closing_attempt_seq is null or p_expected_closing_attempt_seq<1 then
    raise exception 'invalid_undo_command' using errcode='22023';
  end if;
  select s.shop_id into shop from public.shop_sessions s where s.id=p_session_id;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into actor_kind from public.shop_memberships m where m.shop_id=shop and m.user_id=actor
    and m.revoked_at is null and m.role in ('owner','worker');
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  -- Same lock order as private.transition_shop_session, so every writer serialises against this decision.
  perform 1 from public.shops s where s.id=shop for no key update;
  select s.* into sess from public.shop_sessions s where s.id=p_session_id and s.shop_id=shop for update;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  select h.* into last_hist from public.shop_session_state_history h where h.shop_id=shop and h.session_id=p_session_id
    order by h.seq desc limit 1;
  -- Exact replay: this actor already undid exactly this attempt and nothing has happened since.
  if sess.state='active' and last_hist.from_state='closing' and last_hist.to_state='active'
     and last_hist.seq=p_expected_closing_attempt_seq+1 and last_hist.changed_by=actor then
    return jsonb_build_object('contractVersion',1,'result','replayed','sessionId',sess.id,'state',sess.state,
      'closingAttemptSeq',p_expected_closing_attempt_seq);
  end if;
  if sess.state='closed' then raise exception 'closing_completed' using errcode='P0001'; end if;
  if sess.state<>'closing' then raise exception 'illegal_transition' using errcode='P0001'; end if;
  select max(h.seq) into live_attempt from public.shop_session_state_history h
    where h.shop_id=shop and h.session_id=p_session_id and h.to_state='closing';
  if live_attempt is distinct from p_expected_closing_attempt_seq then raise exception 'attempt_stale' using errcode='P0001'; end if;
  refusal:=private.closing_undo_refusal(shop,p_session_id,live_attempt);
  if refusal is not null then raise exception '%', refusal using errcode='P0001'; end if;
  perform set_config('avyl.resume_expected_attempt',live_attempt::text,true);
  perform set_config('avyl.worker_undo_closing','1',true);
  result:=private.transition_shop_session(p_session_id,shop,'closing','active',actor,actor_kind);
  perform set_config('avyl.worker_undo_closing','',true);
  perform set_config('avyl.resume_expected_attempt','',true);
  return jsonb_build_object('contractVersion',1,'result','undone','sessionId',result.id,'state',result.state,
    'closingAttemptSeq',live_attempt);
end;
$function$;

revoke all on function private.closing_undo_refusal(uuid,uuid,integer) from public,anon,authenticated,service_role;
revoke all on function public.worker_closing_status_v1(uuid) from public,anon,service_role;
revoke all on function public.worker_undo_closing_v1(uuid,integer) from public,anon,service_role;
grant execute on function public.worker_closing_status_v1(uuid) to authenticated;
grant execute on function public.worker_undo_closing_v1(uuid,integer) to authenticated;
