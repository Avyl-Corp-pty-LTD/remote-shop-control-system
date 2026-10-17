begin;

-- Require the client to bind Resume to the closing attempt it reviewed.  The
-- comparison is made after the existing shop/session/membership locks have
-- been acquired and before the session or its history can change.
create or replace function private.transition_shop_session(
  target_session_id uuid,target_shop_id uuid,expected_from public.shop_session_state,
  target_state public.shop_session_state,actor_id uuid,actor_membership_role public.shop_role
)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
declare session_row public.shop_sessions; next_seq integer; transition_time timestamptz;
  expected_attempt integer; live_attempt integer;
begin
  perform set_config('avyl.session_lifecycle','trusted',true);
  perform 1 from public.shops s where s.id=target_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select s.* into session_row from public.shop_sessions s where s.id=target_session_id and s.shop_id=target_shop_id for update;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  perform 1 from public.shop_memberships m where m.shop_id=target_shop_id and m.user_id=actor_id and m.role=actor_membership_role and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  if expected_from='closing' and target_state='active' and actor_membership_role<>'owner' then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if session_row.state<>expected_from then raise exception 'illegal_transition' using errcode='P0001'; end if;
  if expected_from='closing' and target_state='active' then
    begin expected_attempt:=nullif(current_setting('avyl.resume_expected_attempt',true),'')::integer;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'closing_attempt_required' using errcode='P0001';
    end;
    if expected_attempt is null or expected_attempt<1 then
      raise exception 'closing_attempt_required' using errcode='P0001';
    end if;
    select max(h.seq) into live_attempt from public.shop_session_state_history h
      where h.session_id=target_session_id and h.shop_id=target_shop_id and h.to_state='closing';
    if live_attempt is distinct from expected_attempt then
      raise exception 'attempt_stale' using errcode='P0001';
    end if;
  end if;
  if target_state='closing'
    and (exists(select 1 from public.closing_regime_activations a where a.shop_id=target_shop_id)
      or exists(select 1 from public.stock_count_regime_activations a where a.shop_id=target_shop_id))
    and current_setting('avyl.blind_contract',true) is distinct from '3' then
    raise exception 'stock_count_client_required' using errcode='P0001';
  end if;
  transition_time:=clock_timestamp();
  if target_state='closed' then
    if exists(select 1 from private.shop_session_close_blockers(target_session_id)) then raise exception 'close_blocked' using errcode='P0001'; end if;
    update public.shop_sessions set state='closed',closed_at=transition_time,closed_by=actor_id where id=target_session_id returning * into session_row;
  else
    update public.shop_sessions set state=target_state,closed_at=null,closed_by=null where id=target_session_id returning * into session_row;
  end if;
  select coalesce(max(h.seq),0)+1 into next_seq from public.shop_session_state_history h where h.session_id=target_session_id and h.shop_id=target_shop_id;
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values(target_session_id,target_shop_id,next_seq,expected_from,target_state,actor_id,actor_membership_role,transition_time);
  perform set_config('avyl.session_lifecycle','untrusted',true);
  return session_row;
end;
$function$;

revoke all on function public.resume_shop_trading(uuid) from public,anon,authenticated,service_role;
drop function public.resume_shop_trading(uuid);
create function public.resume_shop_trading(p_session_id uuid,p_expected_closing_attempt_seq integer)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
declare result public.shop_sessions;
begin
  if (select auth.uid()) is null then raise exception 'not_authorized' using errcode='42501'; end if;
  if p_session_id is null or p_expected_closing_attempt_seq is null or p_expected_closing_attempt_seq<1 then
    raise exception 'invalid_resume_command' using errcode='22023';
  end if;
  perform set_config('avyl.resume_expected_attempt',p_expected_closing_attempt_seq::text,true);
  result:=private.transition_session_for_actor(p_session_id,'closing','active');
  perform set_config('avyl.resume_expected_attempt','',true);
  return result;
end;
$function$;
revoke all on function public.resume_shop_trading(uuid,integer) from public,anon,service_role;
grant execute on function public.resume_shop_trading(uuid,integer) to authenticated;

create function public.owner_closing_context(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare session_row public.shop_sessions; closing_row public.shop_session_state_history;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select s.* into session_row from public.shop_sessions s where s.id=p_session_id and s.shop_id=p_shop_id;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  if session_row.state='closing' then
    select h.* into closing_row from public.shop_session_state_history h
      where h.session_id=p_session_id and h.shop_id=p_shop_id and h.to_state='closing'
      order by h.seq desc limit 1;
  end if;
  return jsonb_build_object('asOf',clock_timestamp(),'sessionId',session_row.id,'state',session_row.state,
    'closingAttemptSeq',case when session_row.state='closing' then closing_row.seq else null end,
    'closingStartedAt',case when session_row.state='closing' then closing_row.changed_at else null end);
end;
$function$;
revoke all on function public.owner_closing_context(uuid,uuid) from public,anon,service_role;
grant execute on function public.owner_closing_context(uuid,uuid) to authenticated;

create function public.owner_cash_variance_subject(p_shop_id uuid,p_cash_count_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare c public.cash_counts; s public.shop_sessions; effective_value boolean; eligible boolean; reason text;
  latest_attempt integer;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select x.* into c from public.cash_counts x where x.shop_id=p_shop_id and x.id=p_cash_count_id;
  if not found then raise exception 'subject_not_found' using errcode='P0002'; end if;
  select x.* into s from public.shop_sessions x where x.id=c.shop_session_id and x.shop_id=p_shop_id;
  select not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id)
    into effective_value;
  select max(h.seq) into latest_attempt from public.shop_session_state_history h
    where h.shop_id=p_shop_id and h.session_id=c.shop_session_id and h.to_state='closing';
  reason:=case when not effective_value then 'SUPERSEDED'
    when c.expected_cents is null or c.variance_cents is null then 'NO_EXPECTED_BASIS'
    when c.variance_cents=0 then 'ZERO_VARIANCE' else null end;
  eligible:=reason is null;
  return jsonb_build_object('asOf',clock_timestamp(),'countId',c.id,'sessionId',c.shop_session_id,
    'closingAttemptSeq',c.closing_attempt_seq,'businessDate',s.business_date,'sessionOrdinal',s.session_ordinal,
    'recordedAt',c.recorded_at,'countedCents',c.counted_cents::text,
    'expectedCents',case when c.expected_cents is null then null else c.expected_cents::text end,
    'varianceCents',case when c.variance_cents is null then null else c.variance_cents::text end,
    'effective',effective_value,'reviewable',eligible,'ineligibleReason',reason,
    'attemptStatus',case when s.state='closed' then 'CLOSED_SESSION'
      when s.state='closing' and c.closing_attempt_seq=latest_attempt then 'CURRENT_ATTEMPT'
      else 'ABORTED_ATTEMPT' end);
end;
$function$;
revoke all on function public.owner_cash_variance_subject(uuid,uuid) from public,anon,service_role;
grant execute on function public.owner_cash_variance_subject(uuid,uuid) to authenticated;

-- Home composes the canonical Stock and Attention modules. Their shared
-- set-oriented reconciliation projection can exceed the default PostgREST
-- statement timeout on the frozen large-history regression fixture. Keep this
-- read Owner-only and bounded while allowing the composed canonical read to
-- finish; this does not change its data contract or write behavior.
alter function public.owner_home_summary(uuid) set statement_timeout='10s';

commit;
