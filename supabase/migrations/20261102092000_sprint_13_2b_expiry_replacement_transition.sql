-- An authorization operation may first canonically cancel a prior expired,
-- untouched plan, then create its replacement under the same sale lock.
do $refund_expired_replacement_transition$
declare source text; needle text; replacement text; cap_source text; tail text;
  old_fp text; new_fp text; marker text;
begin
  source:=pg_catalog.pg_get_functiondef('private.guard_refund_transition_insert()'::regprocedure);
  needle:=$n$  if exists(select 1 from private.sale_refund_authorization_transitions t
      where t.shop_id=new.shop_id and t.operation_id=new.operation_id) then
    if not (new.seq=2 and new.from_state='authorized' and new.to_state='completed'
      and op.operation_type='sale.refund.authorize' and op.actor_role='owner'
      and parent.current_state='authorized' and parent.state_seq=1
      and parent.operation_id=new.operation_id and parent.creation_xid=pg_catalog.pg_current_xact_id()
      and exists(select 1 from private.sale_refund_authorization_transitions first_event
        where first_event.shop_id=new.shop_id and first_event.authorization_id=new.authorization_id
          and first_event.operation_id=new.operation_id and first_event.seq=1
          and first_event.from_state='none' and first_event.to_state='authorized')
      and exists(select 1 from private.sale_refund_finalization_phases p
        where p.shop_id=new.shop_id and p.authorization_id=new.authorization_id
          and p.operation_id=new.operation_id and p.path='immediate' and p.phase='open'
          and p.creation_xid=pg_catalog.pg_current_xact_id())
      and not exists(select 1 from private.sale_refund_authorization_legs l
        where l.shop_id=new.shop_id and l.authorization_id=new.authorization_id)) then
      raise exception 'refund_operation_transition_reuse_forbidden' using errcode='23514';
    end if;
  end if;$n$;
  replacement:=$r$  if exists(select 1 from private.sale_refund_authorization_transitions t
      where t.shop_id=new.shop_id and t.operation_id=new.operation_id) then
    if not (
      (new.seq=2 and new.from_state='authorized' and new.to_state='completed'
        and op.operation_type='sale.refund.authorize' and op.actor_role='owner'
        and parent.current_state='authorized' and parent.state_seq=1
        and parent.operation_id=new.operation_id and parent.creation_xid=pg_catalog.pg_current_xact_id()
        and exists(select 1 from private.sale_refund_authorization_transitions first_event
          where first_event.shop_id=new.shop_id and first_event.authorization_id=new.authorization_id
            and first_event.operation_id=new.operation_id and first_event.seq=1
            and first_event.from_state='none' and first_event.to_state='authorized')
        and exists(select 1 from private.sale_refund_finalization_phases p
          where p.shop_id=new.shop_id and p.authorization_id=new.authorization_id
            and p.operation_id=new.operation_id and p.path='immediate' and p.phase='open'
            and p.creation_xid=pg_catalog.pg_current_xact_id())
        and not exists(select 1 from private.sale_refund_authorization_legs l
          where l.shop_id=new.shop_id and l.authorization_id=new.authorization_id))
      or (new.seq=1 and new.from_state='none' and new.to_state='authorized'
        and op.operation_type='sale.refund.authorize' and op.actor_role='owner'
        and parent.current_state='authorized' and parent.state_seq=0
        and parent.operation_id=new.operation_id and parent.creation_xid=pg_catalog.pg_current_xact_id()
        and exists(select 1 from private.sale_refund_authorization_transitions prior
          join private.sale_refund_authorizations expired on expired.shop_id=prior.shop_id
            and expired.id=prior.authorization_id
          where prior.shop_id=new.shop_id and prior.operation_id=new.operation_id
            and prior.sale_id=new.sale_id and prior.from_state='authorized'
            and prior.to_state='cancelled' and prior.reason_code='expired_replaced'
            and expired.current_state='cancelled' and expired.expires_at<=clock_timestamp()
            and not exists(select 1 from private.sale_refund_attempts x where x.shop_id=expired.shop_id
              and x.authorization_id=expired.id and x.outcome in ('unresolved','executed'))))) then
      raise exception 'refund_operation_transition_reuse_forbidden' using errcode='23514';
    end if;
  end if;$r$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_replacement_transition_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);

  cap_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  marker:='private.guard_refund_transition_insert()';
  needle:=pg_catalog.quote_literal(marker)||',';
  if pg_catalog.strpos(cap_source,needle)=0 then raise exception 'refund_transition_capability_anchor_missing' using errcode='P0001'; end if;
  tail:=pg_catalog.substr(cap_source,pg_catalog.length(cap_source)
    -pg_catalog.strpos(pg_catalog.reverse(cap_source),pg_catalog.reverse(needle))+2);
  if pg_catalog.substr(tail,1,1)<>'''' then raise exception 'refund_transition_capability_fingerprint_missing' using errcode='P0001'; end if;
  old_fp:=pg_catalog.substr(tail,2,64);
  new_fp:=pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef(marker::regprocedure),'sha256'),'hex');
  cap_source:=pg_catalog.replace(cap_source,needle||pg_catalog.quote_literal(old_fp),needle||pg_catalog.quote_literal(new_fp));
  execute cap_source;
end
$refund_expired_replacement_transition$;
revoke all on function private.guard_refund_transition_insert(),private.assert_sprint13_2b_capabilities()
  from public,anon,authenticated,service_role;
select private.assert_sprint13_2b_capabilities();
