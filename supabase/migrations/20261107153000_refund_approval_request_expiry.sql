begin;

-- Exception approvals reserve authority only for a bounded period. The saved
-- request/policy version remains immutable; expiry affects only its unused
-- approval reservation and never authorizes a payout.
alter table private.sale_refund_approval_requests
  add column expires_at timestamptz;
update private.sale_refund_approval_requests
  set expires_at=created_at+interval '24 hours';
alter table private.sale_refund_approval_requests
  alter column expires_at set default (clock_timestamp()+interval '24 hours'),
  alter column expires_at set not null;
alter table private.sale_refund_approval_requests
  add constraint sale_refund_approval_expiry_after_creation_check check (expires_at>created_at);

alter table private.sale_refund_approval_requests
  drop constraint sale_refund_approval_requests_check1,
  add constraint sale_refund_approval_requests_decision_provenance_check check (
    (state='expired' and decided_by is null and decided_at is not null)
    or (state in ('approved','declined','used') and decided_by is not null and decided_at is not null)
    or (state='pending' and decided_by is null and decided_at is null)
  );

create table private.sale_refund_approval_expirations (
  shop_id uuid not null,
  request_id uuid not null,
  expires_at timestamptz not null,
  expired_at timestamptz not null default clock_timestamp(),
  reason_code text not null default 'approval_window_elapsed'
    check (reason_code='approval_window_elapsed'),
  primary key(shop_id,request_id),
  foreign key(shop_id,request_id)
    references private.sale_refund_approval_requests(shop_id,id) on delete restrict
);

create function private.guard_refund_approval_expiration_immutable()
returns trigger language plpgsql set search_path=''
as $function$
begin
  if tg_op<>'INSERT' then
    raise exception 'refund approval expiration history is immutable' using errcode='23514';
  end if;
  return new;
end
$function$;
create trigger sale_refund_approval_expirations_immutable
  before update or delete on private.sale_refund_approval_expirations
  for each row execute function private.guard_refund_approval_expiration_immutable();
revoke all on private.sale_refund_approval_expirations from public,anon,authenticated,service_role;

create function private.expire_refund_approval_requests(p_shop_id uuid)
returns integer language plpgsql security definer set search_path=''
as $function$
declare expired_at_value timestamptz:=clock_timestamp(); expired_count integer;
begin
  perform 1 from public.shops s where s.id=p_shop_id for update;
  with expired as (
    update private.sale_refund_approval_requests r
      set state='expired',decided_at=expired_at_value,decided_by=null
      where r.shop_id=p_shop_id and r.state in ('pending','approved') and r.expires_at<=expired_at_value
      returning r.shop_id,r.id,r.expires_at
  )
  insert into private.sale_refund_approval_expirations(shop_id,request_id,expires_at,expired_at)
    select shop_id,id,expires_at,expired_at_value from expired;
  get diagnostics expired_count=row_count;
  return expired_count;
end
$function$;
revoke all on function private.expire_refund_approval_requests(uuid) from public,anon,authenticated,service_role;
insert into private.refund_consumer_registry(consumer_signature,classification)
values ('private.expire_refund_approval_requests(uuid)','canonical_writer')
on conflict(consumer_signature) do update set classification=excluded.classification;

-- Expire before an Owner makes a decision. An expired request cannot be
-- approved or declined as though it were still a live reservation.
do $refund_approval_expiry_decision$
declare source text; old_text text; new_text text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_decide_refund_approval_v1(uuid,uuid,text,text)'::regprocedure);
  old_text:='  perform private.require_owner_dashboard(p_shop_id);';
  new_text:=old_text||E'\n  perform private.expire_refund_approval_requests(p_shop_id);';
  if pg_catalog.strpos(source,old_text)=0 then raise exception 'refund_approval_expiry_decision_anchor_missing'; end if;
  source:=pg_catalog.replace(source,old_text,new_text);
  old_text:='  if request.state<>''pending'' then return jsonb_build_object(''ok'',false,''code'',''request_already_resolved''); end if;';
  new_text:='  if request.state=''expired'' then return jsonb_build_object(''ok'',false,''code'',''refund_approval_expired''); end if;'||E'\n'||old_text;
  if pg_catalog.strpos(source,old_text)=0 then raise exception 'refund_approval_expiry_state_anchor_missing'; end if;
  source:=pg_catalog.replace(source,old_text,new_text);
  if pg_catalog.strpos(source,'private.expire_refund_approval_requests(p_shop_id)')=0
    or pg_catalog.strpos(source,'refund_approval_expired')=0 then
    raise exception 'refund_approval_expiry_decision_patch_incomplete';
  end if;
  execute source;
end
$refund_approval_expiry_decision$;

-- The Owner exception queue is a lifecycle surface: refreshing it stamps
-- elapsed requests into the immutable expiry journal, then returns them for
-- history. No refund authorization or financial fact is created.
do $refund_approval_expiry_queue$
declare source text; old_text text; new_text text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_refund_approval_queue_v1(uuid)'::regprocedure);
  if pg_catalog.strpos(source,'STABLE')=0 then raise exception 'refund_approval_queue_stability_anchor_missing'; end if;
  source:=pg_catalog.replace(source,'STABLE','VOLATILE');
  old_text:='  perform private.require_owner_dashboard(p_shop_id);';
  new_text:=old_text||E'\n  perform private.expire_refund_approval_requests(p_shop_id);';
  if pg_catalog.strpos(source,old_text)=0 then raise exception 'refund_approval_queue_expiry_anchor_missing'; end if;
  source:=pg_catalog.replace(source,old_text,new_text);
  old_text:='''createdAt'',r.created_at,''state'',r.state,';
  new_text:='''createdAt'',r.created_at,''expiresAt'',r.expires_at,''state'',r.state,';
  if pg_catalog.strpos(source,old_text)=0 then raise exception 'refund_approval_queue_expiry_field_anchor_missing'; end if;
  source:=pg_catalog.replace(source,old_text,new_text);
  old_text:='r.state in (''pending'',''approved'')';
  new_text:='r.state in (''pending'',''approved'',''expired'')';
  if pg_catalog.strpos(source,old_text)=0 then raise exception 'refund_approval_queue_expiry_filter_anchor_missing'; end if;
  source:=pg_catalog.replace(source,old_text,new_text);
  execute source;
end
$refund_approval_expiry_queue$;

-- Worker and Owner authorization decisions are the other lifecycle boundaries
-- that can consume or reserve daily/shop/till capacity. Expire first, and make
-- the time predicate defensive in every reservation subtotal.
do $refund_approval_expiry_checks$
declare source text; marker text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.check_worker_refund_policy(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)'::regprocedure);
  marker:='  fingerprint:=encode(extensions.digest(convert_to(p_payload::text,''UTF8''),''sha256''),''hex'');';
  replacement:='  perform private.expire_refund_approval_requests(p_shop_id);'||E'\n'||marker;
  if pg_catalog.strpos(source,marker)=0 then raise exception 'worker_refund_expiry_anchor_missing'; end if;
  source:=pg_catalog.replace(source,marker,replacement);
  source:=pg_catalog.replace(source,'and r.state in (''pending'',''approved'')',
    'and r.state in (''pending'',''approved'') and r.expires_at>clock_timestamp()');
  if pg_catalog.strpos(source,'private.expire_refund_approval_requests(p_shop_id)')=0
    or pg_catalog.strpos(source,'r.expires_at>clock_timestamp()')=0 then
    raise exception 'worker_refund_expiry_patch_incomplete';
  end if;
  execute source;

  source:=pg_catalog.pg_get_functiondef('private.check_owner_refund_policy_and_cash(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)'::regprocedure);
  marker:='begin'||E'\n  if p_cash_amount<0';
  replacement:='begin'||E'\n  perform private.expire_refund_approval_requests(p_shop_id);'||E'\n  if p_cash_amount<0';
  if pg_catalog.strpos(source,marker)=0 then raise exception 'owner_refund_expiry_anchor_missing'; end if;
  source:=pg_catalog.replace(source,marker,replacement);
  source:=pg_catalog.replace(source,'and r.state in (''pending'',''approved'')',
    'and r.state in (''pending'',''approved'') and r.expires_at>clock_timestamp()');
  if pg_catalog.strpos(source,'private.expire_refund_approval_requests(p_shop_id)')=0
    or pg_catalog.strpos(source,'r.expires_at>clock_timestamp()')=0 then
    raise exception 'owner_refund_expiry_patch_incomplete';
  end if;
  execute source;

  source:=pg_catalog.pg_get_functiondef('private.check_owner_refund_cash_capacity(uuid,uuid,numeric)'::regprocedure);
  source:=pg_catalog.replace(source,
    'begin'||E'\n  if p_amount<0',
    'begin'||E'\n  perform private.expire_refund_approval_requests(p_shop_id);'||E'\n  if p_amount<0');
  source:=pg_catalog.replace(source,'and r.state in (''pending'',''approved'')',
    'and r.state in (''pending'',''approved'') and r.expires_at>clock_timestamp()');
  if pg_catalog.strpos(source,'private.expire_refund_approval_requests(p_shop_id)')=0
    or pg_catalog.strpos(source,'r.expires_at>clock_timestamp()')=0 then
    raise exception 'owner_cash_capacity_expiry_patch_incomplete';
  end if;
  execute source;
end
$refund_approval_expiry_checks$;

select private.assert_refund_consumer_registry();
commit;
