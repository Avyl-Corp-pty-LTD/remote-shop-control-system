-- Once F3 opens a finalisation phase, freeze execution evidence for F2's
-- verification.  State checks already rejected late inserts in practice,
-- but did not enforce the explicit phase boundary required by IMM-11.
do $refund_freeze_execution_children$
declare source text; needle text; replacement text; expected record;
  capability_source text; marker text; tail text; old_fingerprint text; new_fingerprint text;
begin
  source:=pg_catalog.pg_get_functiondef('private.guard_refund_attempt_write()'::regprocedure);
  needle:=$needle$begin
  if tg_op='INSERT' then$needle$;
  replacement:=$replacement$begin
  if tg_op='INSERT' then
    if exists(select 1 from private.sale_refund_finalization_phases p
        where p.shop_id=new.shop_id and p.authorization_id=new.authorization_id and p.phase='open') then
      raise exception 'refund_state_invalid' using errcode='23514';
    end if;$replacement$;
  if pg_catalog.strpos(source,needle)=0 then
    raise exception 'refund_attempt_phase_guard_anchor_missing' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;

  source:=pg_catalog.pg_get_functiondef('private.guard_refund_attempt_report_write()'::regprocedure);
  needle:=$needle$begin
  if tg_op<>'INSERT' then raise exception 'refund attempt reports are immutable' using errcode='23514'; end if;
  select a.* into attempt_row$needle$;
  replacement:=$replacement$begin
  if tg_op<>'INSERT' then raise exception 'refund attempt reports are immutable' using errcode='23514'; end if;
  if exists(select 1 from private.sale_refund_finalization_phases p
      where p.shop_id=new.shop_id and p.authorization_id=new.authorization_id and p.phase='open') then
    raise exception 'refund_state_invalid' using errcode='23514';
  end if;
  select a.* into attempt_row$replacement$;
  if pg_catalog.strpos(source,needle)=0 then
    raise exception 'refund_report_phase_guard_anchor_missing' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;

  capability_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  for expected in select * from (values
      ('private.guard_refund_attempt_write()'),
      ('private.guard_refund_attempt_report_write()')) f(signature)
  loop
    marker:=pg_catalog.quote_literal(expected.signature)||',';
    if pg_catalog.strpos(capability_source,marker)=0 then
      raise exception 'refund_phase_capability_anchor_missing:%',expected.signature using errcode='P0001';
    end if;
    tail:=pg_catalog.substr(capability_source,pg_catalog.strpos(capability_source,marker)+pg_catalog.length(marker));
    if pg_catalog.substr(tail,1,1)<>'''' then
      raise exception 'refund_phase_capability_hash_missing:%',expected.signature using errcode='P0001';
    end if;
    old_fingerprint:=pg_catalog.substr(tail,2,64);
    if old_fingerprint !~ '^[0-9a-f]{64}$' then
      raise exception 'refund_phase_capability_hash_invalid:%',expected.signature using errcode='P0001';
    end if;
    new_fingerprint:=pg_catalog.encode(extensions.digest(
      pg_catalog.pg_get_functiondef(expected.signature::regprocedure),'sha256'),'hex');
    capability_source:=pg_catalog.replace(capability_source,
      marker||pg_catalog.quote_literal(old_fingerprint),marker||pg_catalog.quote_literal(new_fingerprint));
  end loop;
  execute capability_source;
end
$refund_freeze_execution_children$;

revoke all on function private.guard_refund_attempt_write(),private.guard_refund_attempt_report_write(),
  private.assert_sprint13_2b_capabilities() from public,anon,authenticated,service_role;

select private.assert_sprint13_2b_capabilities();
