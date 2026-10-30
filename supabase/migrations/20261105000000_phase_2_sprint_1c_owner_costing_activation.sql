begin;

-- Phase 2 / Sprint 1C: shop-scoped authorization and terminal stock refusal.
-- This migration does not issue an authorization or activate any shop.

create table private.inventory_costing_shop_release_authorizations (
  authorization_id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  contract_version text not null references private.inventory_costing_release_approvals(calculation_contract_version) on delete restrict,
  approval_reference text not null check (length(btrim(approval_reference)) between 1 and 200),
  authorized_by text not null check (length(btrim(authorized_by)) between 1 and 120),
  authorized_at timestamptz not null,
  expires_at timestamptz not null,
  check (expires_at > authorized_at and expires_at <= authorized_at + interval '7 days')
);
create index inventory_costing_shop_release_authorizations_shop_contract_idx
  on private.inventory_costing_shop_release_authorizations(shop_id, contract_version, expires_at desc, authorized_at desc);
create table private.inventory_costing_shop_release_consumptions (
  authorization_id uuid primary key references private.inventory_costing_shop_release_authorizations(authorization_id) on delete restrict,
  shop_id uuid not null,
  activation_id uuid not null,
  operation_id uuid not null,
  shop_session_id uuid not null,
  owner_actor_id uuid not null references auth.users(id) on delete restrict,
  consumed_at timestamptz not null default clock_timestamp(),
  unique(shop_id),
  foreign key(shop_id,activation_id) references private.inventory_costing_activations(shop_id,activation_id) on delete restrict,
  foreign key(shop_id,operation_id,shop_session_id,owner_actor_id)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict
);
create table private.inventory_costing_checkpoint_attestations (
  attestation_id uuid not null default gen_random_uuid() primary key,
  shop_id uuid not null references public.shops(id) on delete restrict,
  operation_id uuid not null,
  shop_session_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  known_device_count integer not null check(known_device_count between 1 and 1000),
  evidence text not null check(length(btrim(evidence)) between 1 and 500),
  attested_at timestamptz not null default clock_timestamp(),
  unique(shop_id,operation_id),
  foreign key(shop_id,operation_id,shop_session_id,actor_user_id)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict
);
create table private.inventory_costing_declaration_revisions (
  shop_id uuid not null references public.shops(id) on delete restrict,
  product_id uuid not null,
  revision_id uuid not null default gen_random_uuid(),
  revision_number integer not null check(revision_number>0),
  previous_revision_id uuid,
  declared_quantity_milli numeric not null check(declared_quantity_milli>0 and declared_quantity_milli=trunc(declared_quantity_milli) and declared_quantity_milli<=999999999999),
  basis text not null check(basis in ('KNOWN','UNKNOWN')),
  value_minor bigint,
  evidence text not null check(length(btrim(evidence)) between 1 and 500),
  stale boolean not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  operation_id uuid not null,
  shop_session_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,revision_id),
  unique(shop_id,product_id,revision_number),
  foreign key(product_id,shop_id) references public.products(id,shop_id) on delete restrict,
  foreign key(shop_id,previous_revision_id) references private.inventory_costing_declaration_revisions(shop_id,revision_id) on delete restrict,
  foreign key(shop_id,operation_id,shop_session_id,actor_user_id)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  check((basis='KNOWN')=(value_minor is not null)),
  check(value_minor is null or value_minor between 0 and 9223372036854775807)
);
create index inventory_costing_declaration_latest_idx
  on private.inventory_costing_declaration_revisions(shop_id,product_id,revision_number desc);
alter table private.inventory_costing_declaration_revisions enable row level security;
alter table private.inventory_costing_declaration_revisions force row level security;
create policy inventory_costing_declaration_owner_read on private.inventory_costing_declaration_revisions
  for select to authenticated using(exists(select 1 from public.shop_memberships m
    where m.shop_id=inventory_costing_declaration_revisions.shop_id and m.user_id=(select auth.uid())
      and m.role='owner' and m.revoked_at is null));
revoke all on private.inventory_costing_declaration_revisions from public,anon,authenticated,service_role;
grant select on private.inventory_costing_declaration_revisions to authenticated;
create function private.reject_cost_declaration_mutation()
returns trigger language plpgsql set search_path=''
as $function$ begin raise exception 'cost declarations are append-only' using errcode='23514'; end; $function$;
revoke all on function private.reject_cost_declaration_mutation() from public,anon,authenticated,service_role;
create trigger inventory_costing_declaration_immutable before update or delete on private.inventory_costing_declaration_revisions
  for each row execute function private.reject_cost_declaration_mutation();
create trigger inventory_costing_declaration_no_truncate before truncate on private.inventory_costing_declaration_revisions
  for each statement execute function private.reject_inventory_truncate();
create trigger inventory_costing_authorization_immutable before update or delete on private.inventory_costing_shop_release_authorizations
  for each row execute function private.reject_cost_declaration_mutation();
create trigger inventory_costing_authorization_no_truncate before truncate on private.inventory_costing_shop_release_authorizations
  for each statement execute function private.reject_inventory_truncate();
create trigger inventory_costing_consumption_immutable before update or delete on private.inventory_costing_shop_release_consumptions
  for each row execute function private.reject_cost_declaration_mutation();
create trigger inventory_costing_consumption_no_truncate before truncate on private.inventory_costing_shop_release_consumptions
  for each statement execute function private.reject_inventory_truncate();
create trigger inventory_costing_checkpoint_immutable before update or delete on private.inventory_costing_checkpoint_attestations
  for each row execute function private.reject_cost_declaration_mutation();
create trigger inventory_costing_checkpoint_no_truncate before truncate on private.inventory_costing_checkpoint_attestations
  for each statement execute function private.reject_inventory_truncate();
alter table private.inventory_costing_shop_release_authorizations enable row level security;
alter table private.inventory_costing_shop_release_authorizations force row level security;
alter table private.inventory_costing_shop_release_consumptions enable row level security;
alter table private.inventory_costing_shop_release_consumptions force row level security;
alter table private.inventory_costing_checkpoint_attestations enable row level security;
alter table private.inventory_costing_checkpoint_attestations force row level security;
revoke all on private.inventory_costing_shop_release_authorizations,
  private.inventory_costing_shop_release_consumptions,
  private.inventory_costing_checkpoint_attestations from public, anon, authenticated, service_role;

insert into public.operation_types(code,min_payload_version,max_payload_version)
values ('inventory.costing.checkpoint_attest',1,1),('inventory.costing.declaration_save',1,1);

create function public.inventory_costing_declaration_save_v1(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare started jsonb; parsed jsonb; payload jsonb; op public.operations%rowtype; product public.products%rowtype;
  shop uuid; oid uuid; actor uuid; target_product_id uuid; expected_qty numeric; actual_qty numeric; basis text;
  amount bigint; evidence_text text; expected_revision uuid; latest private.inventory_costing_declaration_revisions%rowtype;
  revision integer; next_revision uuid:=gen_random_uuid(); is_stale boolean;
begin
  started:=private.begin_operation(p_envelope,'inventory.costing.declaration_save');
  if started->>'kind'<>'execute' then return started; end if;
  oid:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope);
  shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid(); payload:=parsed->'payload';
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
  perform set_config('avyl.operation_execute',shop::text||':'||oid::text,true);
  if op.actor_role<>'owner' or jsonb_typeof(payload)<>'object'
    or not(payload ?& array['productId','expectedQuantityThousandths','basis','evidence','expectedRevisionId'])
    or (select count(*) from jsonb_object_keys(payload)) not in (5,6)
    or jsonb_typeof(payload->'productId')<>'string' or (payload->>'productId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or jsonb_typeof(payload->'expectedQuantityThousandths')<>'string' or (payload->>'expectedQuantityThousandths') !~ '^[1-9][0-9]{0,11}$'
    or jsonb_typeof(payload->'basis')<>'string' or payload->>'basis' not in ('known','unknown')
    or jsonb_typeof(payload->'evidence')<>'string' or length(btrim(payload->>'evidence')) not between 1 and 500
    or not(payload->'expectedRevisionId'='null'::jsonb or (jsonb_typeof(payload->'expectedRevisionId')='string' and (payload->>'expectedRevisionId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
    or ((payload->>'basis'='known')<>(payload?'valueMinor'))
    or (payload?'valueMinor' and (jsonb_typeof(payload->'valueMinor')<>'string' or (payload->>'valueMinor') !~ '^(0|[1-9][0-9]{0,10})$')) then
    return private.finish_operation(shop,oid,'rejected','invalid_payload');
  end if;
  target_product_id:=(payload->>'productId')::uuid; expected_qty:=(payload->>'expectedQuantityThousandths')::numeric;
  basis:=upper(payload->>'basis'); evidence_text:=btrim(payload->>'evidence');
  amount:=case when basis='KNOWN' then (payload->>'valueMinor')::bigint else null end;
  expected_revision:=case when payload->'expectedRevisionId'='null'::jsonb then null else (payload->>'expectedRevisionId')::uuid end;
  select p.* into product from public.products p where p.shop_id=shop and p.id=target_product_id and p.kind='physical' for update;
  if not found then return private.finish_operation(shop,oid,'rejected','product_not_found'); end if;
  if exists(select 1 from private.inventory_costing_activations a where a.shop_id=shop) then
    return private.finish_operation(shop,oid,'rejected','costing_already_active');
  end if;
  if not exists(select 1 from public.shop_sessions s where s.shop_id=shop and s.id=op.shop_session_id and s.state='active') then
    return private.finish_operation(shop,oid,'needs_attention','session_not_active');
  end if;
  select r.* into latest from private.inventory_costing_declaration_revisions r
    where r.shop_id=shop and r.product_id=target_product_id order by r.revision_number desc limit 1;
  if latest.revision_id is distinct from expected_revision then return private.finish_operation(shop,oid,'rejected','declaration_revision_conflict'); end if;
  select coalesce(sum(m.quantity_delta),0)*1000 into actual_qty from public.inventory_movements m
    where m.shop_id=shop and m.product_id=target_product_id;
  is_stale:=actual_qty is distinct from expected_qty;
  revision:=coalesce(latest.revision_number,0)+1;
  insert into private.inventory_costing_declaration_revisions(shop_id,product_id,revision_id,revision_number,previous_revision_id,
    declared_quantity_milli,basis,value_minor,evidence,stale,actor_user_id,operation_id,shop_session_id)
  values(shop,target_product_id,next_revision,revision,latest.revision_id,expected_qty,basis,amount,evidence_text,is_stale,actor,oid,op.shop_session_id);
  return private.finish_operation(shop,oid,'accepted',case when is_stale then 'declaration_saved_stale' else 'declaration_saved' end,
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','cost_declaration_revision','id',next_revision::text))));
end;
$function$;
revoke all on function public.inventory_costing_declaration_save_v1(jsonb) from public,anon;
grant execute on function public.inventory_costing_declaration_save_v1(jsonb) to authenticated;

create function public.inventory_costing_declarations_v1(p_shop_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $function$
begin
  perform private.require_catalogue_owner(p_shop_id);
  return coalesce((select jsonb_agg(jsonb_build_object('productId',r.product_id,'revisionId',r.revision_id,
    'revisionNumber',r.revision_number,'previousRevisionId',r.previous_revision_id,
    'declaredQuantityThousandths',trunc(r.declared_quantity_milli)::text,'basis',lower(r.basis),
    'valueMinor',case when r.value_minor is null then null else r.value_minor::text end,
    'evidence',r.evidence,'stale',r.stale or r.declared_quantity_milli is distinct from coalesce((
      select sum(m.quantity_delta)*1000 from public.inventory_movements m
      where m.shop_id=r.shop_id and m.product_id=r.product_id),0),
    'actorId',r.actor_user_id,'recordedAt',r.recorded_at)
    order by r.product_id,r.revision_number) from private.inventory_costing_declaration_revisions r where r.shop_id=p_shop_id),'[]'::jsonb);
end;
$function$;
revoke all on function public.inventory_costing_declarations_v1(uuid) from public,anon;
grant execute on function public.inventory_costing_declarations_v1(uuid) to authenticated;

create function public.inventory_costing_checkpoint_attest(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare started jsonb; parsed jsonb; payload jsonb; op public.operations%rowtype; shop uuid; oid uuid; actor uuid;
  device_count integer; note text; current_session public.shop_sessions%rowtype; closed_at timestamptz;
begin
  started:=private.begin_operation(p_envelope,'inventory.costing.checkpoint_attest');
  if started->>'kind'<>'execute' then return started; end if;
  oid:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope);
  shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid();
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
  perform set_config('avyl.operation_execute',shop::text||':'||oid::text,true);
  payload:=parsed->'payload';
  if op.actor_role<>'owner' or jsonb_typeof(payload)<>'object'
     or not (payload ?& array['knownDeviceCount','evidence']) or (select count(*) from jsonb_object_keys(payload))<>2
     or jsonb_typeof(payload->'knownDeviceCount')<>'number'
     or (payload->>'knownDeviceCount') !~ '^[1-9][0-9]{0,2}$'
     or jsonb_typeof(payload->'evidence')<>'string' or length(btrim(payload->>'evidence')) not between 1 and 500 then
    return private.finish_operation(shop,oid,'rejected','invalid_payload');
  end if;
  device_count:=(payload->>'knownDeviceCount')::integer; note:=btrim(payload->>'evidence');
  if device_count>1000 then return private.finish_operation(shop,oid,'rejected','invalid_payload'); end if;
  select s.* into current_session from public.shop_sessions s where s.shop_id=shop and s.id=op.shop_session_id for key share;
  if not found or current_session.state<>'active' then return private.finish_operation(shop,oid,'needs_attention','session_not_active'); end if;
  select max(s.closed_at) into closed_at from public.shop_sessions s where s.shop_id=shop and s.state='closed';
  if closed_at is null or current_session.opened_at<=closed_at
     or exists(select 1 from public.shop_sessions s where s.shop_id=shop and s.id<>current_session.id and s.state in ('active','closing'))
     or exists(select 1 from public.operations o where o.shop_id=shop and o.operation_id<>oid and o.state in ('claimed','awaiting_dependencies'))
     or exists(select 1 from public.stock_counts c join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id
       where c.shop_id=shop and c.validity='valid' and l.difference<>0 and not exists(
         select 1 from public.stock_reconciliation_decision_lines d where d.shop_id=c.shop_id and d.count_id=c.id and d.product_id=l.product_id)) then
    return private.finish_operation(shop,oid,'needs_attention','operational_checkpoint_incomplete');
  end if;
  insert into private.inventory_costing_checkpoint_attestations(shop_id,operation_id,shop_session_id,actor_user_id,known_device_count,evidence)
  values(shop,oid,op.shop_session_id,actor,device_count,note)
  on conflict(shop_id,operation_id) do nothing;
  if not exists(select 1 from private.inventory_costing_checkpoint_attestations a where a.shop_id=shop
    and a.operation_id=oid and a.shop_session_id=op.shop_session_id and a.actor_user_id=actor) then
    return private.finish_operation(shop,oid,'rejected','checkpoint_attestation_conflict');
  end if;
  return private.finish_operation(shop,oid,'accepted','checkpoint_attested');
end;
$function$;
revoke all on function public.inventory_costing_checkpoint_attest(jsonb) from public,anon;
grant execute on function public.inventory_costing_checkpoint_attest(jsonb) to authenticated;

-- Only a direct privileged maintenance session may issue an approval. Application roles receive no
-- table or function grant; the operator uses the runbook after independently verifying AVYL authority.
create function private.issue_inventory_costing_shop_authorization(
  p_shop_id uuid, p_contract text, p_reference text, p_authority text,
  p_authorized_at timestamptz default null, p_expires_at timestamptz default null
) returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_id uuid := gen_random_uuid(); v_expiry timestamptz; v_issued_at timestamptz := clock_timestamp();
begin
  if session_user <> 'postgres' then raise exception 'privileged maintenance session required' using errcode='42501'; end if;
  v_expiry := coalesce(p_expires_at, v_issued_at + interval '7 days');
  if p_shop_id is null or p_contract is distinct from private.cost_contract_version()
     or not exists(select 1 from private.inventory_costing_release_approvals a where a.calculation_contract_version=p_contract)
     or length(btrim(coalesce(p_reference,''))) not between 1 and 200
     or length(btrim(coalesce(p_authority,''))) not between 1 and 120
     or (p_authorized_at is not null and (p_authorized_at > v_issued_at or p_authorized_at < v_issued_at - interval '5 minutes'))
     or v_expiry <= v_issued_at or v_expiry > v_issued_at + interval '7 days'
     or exists(select 1 from private.inventory_costing_activations a where a.shop_id=p_shop_id) then
    raise exception 'shop release authorization refused' using errcode='CA001';
  end if;
  insert into private.inventory_costing_shop_release_authorizations
    (authorization_id,shop_id,contract_version,approval_reference,authorized_by,authorized_at,expires_at)
  values(v_id,p_shop_id,p_contract,btrim(p_reference),btrim(p_authority),v_issued_at,v_expiry);
  return v_id;
end;
$function$;
revoke all on function private.issue_inventory_costing_shop_authorization(uuid,text,text,text,timestamptz,timestamptz)
  from public,anon,authenticated,service_role;

-- Require a valid, unused shop-specific authorization and consume it in the same transaction as
-- activation. The existing global contract approval remains an independent gate.
create or replace function private.cost_activate_shop(p_shop_id uuid,p_operation_id uuid,p_contract text,p_declarations jsonb)
returns uuid language plpgsql set search_path=''
as $function$
declare op public.operations%rowtype; activation uuid:=gen_random_uuid(); refused text; d jsonb; product public.products%rowtype;
  release_auth private.inventory_costing_shop_release_authorizations%rowtype;
begin
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'cost activation requires READ COMMITTED' using errcode='25000';
  end if;
  select o.* into op from public.operations o where o.shop_id=p_shop_id and o.operation_id=p_operation_id;
  if not found or op.operation_type<>'inventory.costing.activate' or op.payload_version<>1 or op.state<>'claimed'
     or current_setting('avyl.operation_claim',true) is distinct from p_shop_id::text||':'||p_operation_id::text
     or current_setting('avyl.operation_execute',true) is distinct from p_shop_id::text||':'||p_operation_id::text
     or op.actor_role<>'owner' or not exists(select 1 from public.shop_memberships m
      where m.shop_id=p_shop_id and m.user_id=op.actor_user_id and m.role='owner' and m.revoked_at is null) then
    raise exception 'cost activation requires a claimed activation operation of an active Owner' using errcode='42501';
  end if;
  if (select pl.payload from public.operation_payloads pl where pl.shop_id=p_shop_id and pl.operation_id=p_operation_id)
     is distinct from jsonb_build_object('calculationContractVersion',p_contract,'declarations',p_declarations) then
    raise exception 'cost activation arguments differ from the activation operation payload' using errcode='42501';
  end if;
  perform 1 from public.shop_sessions s where s.id=op.shop_session_id and s.shop_id=p_shop_id and s.state='active' for update;
  if not found then raise exception 'activation requires a fresh active Owner session' using errcode='CA001'; end if;
  if not exists(select 1 from private.inventory_costing_checkpoint_attestations a
      where a.shop_id=p_shop_id and a.shop_session_id=op.shop_session_id and a.actor_user_id=op.actor_user_id
        and a.attested_at>=clock_timestamp()-interval '30 minutes' and a.attested_at<=clock_timestamp()) then
    raise exception 'COSTING_ACTIVATION_REFUSED: OFFLINE_CHECKPOINT_ATTESTATION_MISSING_OR_STALE' using errcode='CA001';
  end if;
  if exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.id<>op.shop_session_id and s.state in ('active','closing')) then
    raise exception 'COSTING_ACTIVATION_REFUSED: OPEN_SESSION' using errcode='CA001';
  end if;
  if exists(select 1 from public.operations o where o.shop_id=p_shop_id and o.operation_id<>p_operation_id and o.state in ('claimed','awaiting_dependencies')) then
    raise exception 'COSTING_ACTIVATION_REFUSED: PENDING_OPERATION' using errcode='CA001';
  end if;
  if exists(select 1 from public.stock_counts c join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id
       where c.shop_id=p_shop_id and c.validity='valid' and l.difference<>0 and not exists(
         select 1 from public.stock_reconciliation_decision_lines d where d.shop_id=c.shop_id and d.count_id=c.id and d.product_id=l.product_id)) then
    raise exception 'COSTING_ACTIVATION_REFUSED: PENDING_RECONCILIATION' using errcode='CA001';
  end if;
  perform 1 from public.products p where p.shop_id=p_shop_id order by p.id for update;
  perform pg_catalog.pg_advisory_xact_lock(private.cost_gate_key(p_shop_id));
  if not exists(select 1 from private.inventory_costing_release_approvals a where a.calculation_contract_version=p_contract) then
    raise exception 'COSTING_ACTIVATION_REFUSED: RELEASE_NOT_APPROVED' using errcode='CA001';
  end if;
  select a.* into release_auth from private.inventory_costing_shop_release_authorizations a
    where a.shop_id=p_shop_id and a.contract_version=p_contract and a.authorized_at<=clock_timestamp() and a.expires_at>clock_timestamp()
      and not exists(select 1 from private.inventory_costing_shop_release_consumptions c where c.authorization_id=a.authorization_id)
    order by a.authorized_at desc,a.authorization_id desc limit 1 for update;
  if not found then raise exception 'COSTING_ACTIVATION_REFUSED: SHOP_AUTHORIZATION_MISSING_EXPIRED_OR_CONSUMED' using errcode='CA001'; end if;
  select string_agg(f.code||coalesce(':'||f.product_id::text,'')||coalesce(':'||f.detail,''),'; ' order by f.code,f.product_id)
    into refused from private.cost_activation_preflight(p_shop_id,p_contract,p_declarations) f;
  if refused is not null then raise exception 'COSTING_ACTIVATION_REFUSED: %',refused using errcode='CA001'; end if;
  for d in select x.value from jsonb_array_elements(p_declarations) x loop
    if not exists(select 1 from private.inventory_costing_declaration_revisions r
      where r.shop_id=p_shop_id and r.product_id=(d->>'productId')::uuid and r.stale=false
        and r.declared_quantity_milli=(d->>'expectedQuantityThousandths')::numeric
        and r.basis=case when d->>'basis'='known' then 'KNOWN' else 'UNKNOWN' end
        and r.value_minor is not distinct from case when d->>'basis'='known' then (d->>'valueMinor')::bigint else null end
        and r.evidence=btrim(d->>'evidence')
        and r.revision_number=(select max(x.revision_number) from private.inventory_costing_declaration_revisions x
          where x.shop_id=r.shop_id and x.product_id=r.product_id)) then
      raise exception 'COSTING_ACTIVATION_REFUSED: DECLARATION_NOT_CURRENT_REVISION' using errcode='CA001';
    end if;
  end loop;
  insert into private.inventory_costing_activations(shop_id,activation_id,activated_at,activated_by,operation_id,shop_session_id,calculation_contract_version)
    values(p_shop_id,activation,clock_timestamp(),op.actor_user_id,op.operation_id,op.shop_session_id,p_contract);
  insert into private.inventory_costing_activation_provenance(shop_id,activation_id,calculation_contract_version,operation_id,operation_type,shop_session_id,actor_user_id)
    values(p_shop_id,activation,p_contract,op.operation_id,op.operation_type,op.shop_session_id,op.actor_user_id);
  insert into private.inventory_costing_shop_release_consumptions(authorization_id,shop_id,activation_id,operation_id,shop_session_id,owner_actor_id)
    values(release_auth.authorization_id,p_shop_id,activation,op.operation_id,op.shop_session_id,op.actor_user_id);
  for d in select x.value from jsonb_array_elements(p_declarations) x loop
    select p.* into product from public.products p where p.shop_id=p_shop_id and p.id=(d->>'productId')::uuid;
    insert into private.inventory_costing_opening_declarations(shop_id,activation_id,calculation_contract_version,product_id,product_kind,unit_code,quantity_milli,cost_state,value_subminor,evidence,declared_by)
    values(p_shop_id,activation,p_contract,product.id,product.kind,product.unit_code,(d->>'expectedQuantityThousandths')::numeric,
      case when d->>'basis'='known' then 'KNOWN' else 'UNKNOWN' end,
      case when d->>'basis'='known' then (d->>'valueMinor')::numeric*1000000 end,btrim(d->>'evidence'),op.actor_user_id);
  end loop;
  perform private.finish_operation(p_shop_id,p_operation_id,'accepted','costing_activated',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','costing_activation','id',activation::text))));
  return activation;
end;
$function$;
revoke all on function private.cost_activate_shop(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;

create function public.inventory_costing_activate(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare started jsonb; parsed jsonb; payload jsonb; shop uuid; oid uuid; contract text; declarations jsonb;
  activation uuid; failure text; refusal text; product_refs jsonb;
begin
  started:=private.begin_operation(p_envelope,'inventory.costing.activate');
  if started->>'kind'<>'execute' then return started; end if;
  oid:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope);
  shop:=(parsed->>'shop_id')::uuid; payload:=parsed->'payload';
  perform set_config('avyl.operation_execute',shop::text||':'||oid::text,true);
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>2
    or not (payload ?& array['calculationContractVersion','declarations'])
    or jsonb_typeof(payload->'calculationContractVersion')<>'string' or jsonb_typeof(payload->'declarations')<>'array' then
    return private.finish_operation(shop,oid,'rejected','invalid_payload');
  end if;
  contract:=payload->>'calculationContractVersion'; declarations:=payload->'declarations';
  begin
    activation:=private.cost_activate_shop(shop,oid,contract,declarations);
  exception when sqlstate 'CA001' then
    get stacked diagnostics failure=message_text;
    refusal:=case
      when failure like '%OFFLINE_CHECKPOINT_ATTESTATION_MISSING_OR_STALE%' then 'offline_checkpoint_attestation_missing_or_stale'
      when failure like '%: OPEN_SESSION%' then 'open_session'
      when failure like '%: PENDING_OPERATION%' then 'pending_operation'
      when failure like '%: PENDING_RECONCILIATION%' then 'pending_reconciliation'
      when failure like '%fresh active Owner session%' then 'session_not_active'
      when failure like '%SHOP_AUTHORIZATION_MISSING_EXPIRED_OR_CONSUMED%' then 'shop_authorization_missing_expired_or_consumed'
      when failure like '%RELEASE_NOT_APPROVED%' then 'global_release_not_approved'
      when failure like '%NEGATIVE_HISTORICAL_STOCK%' then 'negative_stock_blocker'
      when failure like '%DECLARATION_QUANTITY_MISMATCH%' then 'declaration_quantity_mismatch'
      when failure like '%UNDECLARED_HISTORICAL_STOCK%' then 'declaration_missing'
      when failure like '%DECLARATION_NOT_CURRENT_REVISION%' then 'declaration_revision_stale'
      else 'preflight_refused' end;
    select coalesce(jsonb_agg(jsonb_build_object('type','product','id',x.product_id::text) order by x.product_id),'[]'::jsonb)
      into product_refs from (
        select distinct f.product_id from private.cost_activation_preflight(shop,contract,declarations) f
          where f.product_id is not null and f.code in ('NEGATIVE_HISTORICAL_STOCK','DECLARATION_QUANTITY_MISMATCH','UNDECLARED_HISTORICAL_STOCK')
        union
        select distinct (d->>'productId')::uuid from jsonb_array_elements(declarations) d
          where failure like '%DECLARATION_NOT_CURRENT_REVISION%'
      ) x;
    return private.finish_operation(shop,oid,'rejected',refusal,jsonb_build_object('entity_refs',product_refs));
  end;
  return private.operation_result_json(shop,oid,false);
end;
$function$;
revoke all on function public.inventory_costing_activate(jsonb) from public,anon;
grant execute on function public.inventory_costing_activate(jsonb) to authenticated;

create function public.inventory_costing_status_v1(p_shop_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare active boolean; global_release boolean; shop_release boolean; last_refusal text; current_state text;
  positions integer; missing integer; negative integer; unresolved integer; checkpoint_ready boolean; reconciliation_pending boolean;
  session_conflict boolean;
  current_session uuid;
begin
  perform private.require_catalogue_owner(p_shop_id);
  select exists(select 1 from private.inventory_costing_activations a where a.shop_id=p_shop_id) into active;
  select exists(select 1 from private.inventory_costing_release_approvals a where a.calculation_contract_version=private.cost_contract_version()) into global_release;
  select exists(select 1 from private.inventory_costing_shop_release_authorizations a where a.shop_id=p_shop_id
    and a.contract_version=private.cost_contract_version() and a.expires_at>clock_timestamp()
    and not exists(select 1 from private.inventory_costing_shop_release_consumptions c where c.authorization_id=a.authorization_id)) into shop_release;
  select o.result_code into last_refusal from public.operations o
    where o.shop_id=p_shop_id and o.operation_type='inventory.costing.activate' and o.state='rejected'
    order by o.processed_at desc limit 1;
  select count(*)::integer into positions from (select m.product_id,sum(m.quantity_delta) quantity from public.inventory_movements m
    where m.shop_id=p_shop_id group by m.product_id having sum(m.quantity_delta)<>0) q;
  select count(*)::integer into negative from (select m.product_id,sum(m.quantity_delta) quantity from public.inventory_movements m
    where m.shop_id=p_shop_id group by m.product_id having sum(m.quantity_delta)<0) q;
  select count(*)::integer into missing from (select m.product_id,sum(m.quantity_delta)*1000 quantity from public.inventory_movements m
    where m.shop_id=p_shop_id group by m.product_id having sum(m.quantity_delta)>0) q
    where not exists(select 1 from private.inventory_costing_declaration_revisions r where r.shop_id=p_shop_id
      and r.product_id=q.product_id and r.revision_number=(select max(x.revision_number) from private.inventory_costing_declaration_revisions x
        where x.shop_id=r.shop_id and x.product_id=r.product_id) and r.stale=false and r.declared_quantity_milli=q.quantity);
  select count(*)::integer into unresolved from public.operations o where o.shop_id=p_shop_id and o.state in ('claimed','awaiting_dependencies');
  select exists(select 1 from public.stock_counts c join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id
    where c.shop_id=p_shop_id and c.validity='valid' and l.difference<>0 and not exists(
      select 1 from public.stock_reconciliation_decision_lines d where d.shop_id=c.shop_id and d.count_id=c.id and d.product_id=l.product_id)) into reconciliation_pending;
  select s.id into current_session from public.shop_sessions s where s.shop_id=p_shop_id and s.state='active'
    order by s.opened_at desc,s.id desc limit 1;
  select exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.id is distinct from current_session and s.state in ('active','closing'))
    into session_conflict;
  select exists(select 1 from private.inventory_costing_checkpoint_attestations a where a.shop_id=p_shop_id
    and a.shop_session_id=current_session and a.actor_user_id=auth.uid()
    and a.attested_at>=clock_timestamp()-interval '30 minutes' and a.attested_at<=clock_timestamp()) into checkpoint_ready;
  current_state:=case when active then 'ACTIVE' when not global_release then 'NOT_RELEASED'
    when negative>0 then 'BLOCKED'
    when missing>0 then 'PREPARING'
    when unresolved>0 or reconciliation_pending or not checkpoint_ready or session_conflict then 'BLOCKED'
    when not shop_release then 'AWAITING_AUTHORIZATION' else 'READY' end;
  return jsonb_build_object('state',current_state,'active',active,'globalRelease',global_release,
    'shopAuthorizationAvailable',shop_release,'positionCount',positions,'missingDeclarations',missing,
    'negativePositions',negative,'unresolvedOperations',unresolved,'checkpointReady',checkpoint_ready,
    'reconciliationPending',reconciliation_pending,'sessionConflict',session_conflict,
    'lastRefusalCode',last_refusal,
    'offlineCompleteness','OWNER_ATTESTATION_REQUIRED');
end;
$function$;
revoke all on function public.inventory_costing_status_v1(uuid) from public,anon;
grant execute on function public.inventory_costing_status_v1(uuid) to authenticated;

-- A purchase can truthfully have an unknown acquisition basis. It remains absent from
-- purchase_line_costs and the existing costing writer records the receipt in the unknown pool.
do $owner_purchase_unknown_cost$
declare source text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.inventory_payload_valid(jsonb,text)'::regprocedure);
  replacement:=pg_catalog.replace(source,
    'or item->>''lineCostCents'' !~ ''^[1-9][0-9]{0,18}$'' or (item->>''lineCostCents'')::numeric>9223372036854775807',
    'or not (item->''lineCostCents''=''null''::jsonb or (jsonb_typeof(item->''lineCostCents'')=''string'' and item->>''lineCostCents'' ~ ''^[1-9][0-9]{0,18}$'' and (item->>''lineCostCents'')::numeric<=9223372036854775807))');
  if replacement=source then raise exception 'sprint1c purchase payload cost anchor missing' using errcode='P0001'; end if;
  execute replacement;
  source:=pg_catalog.pg_get_functiondef('public.purchase_record(jsonb)'::regprocedure);
  replacement:=pg_catalog.replace(source,
    '   insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents) values(shop,(item->>''lineId'')::uuid,(item->>''lineCostCents'')::bigint);',
    '   if item->''lineCostCents''<>''null''::jsonb then insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents) values(shop,(item->>''lineId'')::uuid,(item->>''lineCostCents'')::bigint); end if;');
  if replacement=source then raise exception 'sprint1c purchase_record cost anchor missing' using errcode='P0001'; end if;
  execute replacement;
  source:=pg_catalog.pg_get_functiondef('private.assert_inventory_source(uuid,uuid)'::regprocedure);
  replacement:=pg_catalog.replace(source,
    ' if op.operation_type=''purchase.record'' and (select count(*) from public.purchase_line_costs c join public.purchase_lines l on l.shop_id=c.shop_id and l.id=c.purchase_line_id join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<>(select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation) then raise exception ''purchase lines require costs'' using errcode=''23514''; end if;',
    ' -- An absent purchase_line_costs row means explicitly unknown acquisition cost.');
  if replacement=source then raise exception 'sprint1c purchase cost integrity anchor missing' using errcode='P0001'; end if;
  execute replacement;
end;
$owner_purchase_unknown_cost$;

create or replace view public.purchase_line_cost_view with (security_invoker=true) as
select p.shop_id,p.id as purchase_id,p.origin,p.supplier_id,p.supplier_name,p.purchase_date,p.recorded_at,
 l.id as purchase_line_id,l.product_id,l.product_name,l.unit_code,(l.quantity*1000)::numeric(17,0)::text as quantity_thousandths,
 c.line_cost_cents::text as line_cost_cents,
 case when c.line_cost_cents is null then null else (c.line_cost_cents::numeric*1000/l.quantity)::numeric(30,3)::text end as derived_unit_cost_micros
from public.purchase_lines l
join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id
left join public.purchase_line_costs c on c.shop_id=l.shop_id and c.purchase_line_id=l.id;

-- CS001 is caught inside the writer's existing subtransaction. Its uncommitted sale and cash/stock
-- rows roll back, while the operation kernel records a committed, replayable rejection.
do $costing_cs001_handlers$
declare source text; replacement text; prior_create_sale text; prior_fingerprint text; next_fingerprint text; assertion text;
  prior_correction text; needle text; old_fingerprint text; new_fingerprint text; tail text;
begin
  source:=pg_catalog.pg_get_functiondef('public.create_sale(jsonb)'::regprocedure);
  prior_create_sale:=source;
  replacement:=pg_catalog.replace(source,
    ' exception when unique_violation then get stacked diagnostics constraint_name=constraint_name;',
    ' exception when sqlstate ''CS001'' then return private.sale_result(shop,op_id,''rejected'',''insufficient_stock''); when unique_violation then get stacked diagnostics constraint_name=constraint_name;');
  if replacement=source then raise exception 'sprint1c create_sale CS001 handler anchor missing' using errcode='P0001'; end if;
  execute replacement;
  source:=pg_catalog.pg_get_functiondef('public.inventory_write_off(jsonb)'::regprocedure);
  replacement:=pg_catalog.replace(source,
    ' exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME;',
    ' exception when sqlstate ''CS001'' then return private.inventory_result(shop,oid,''rejected'',''insufficient_stock''); when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME;');
  if replacement=source then raise exception 'sprint1c inventory_write_off CS001 handler anchor missing' using errcode='P0001'; end if;
  execute replacement;

  source:=pg_catalog.pg_get_functiondef('public.inventory_convert(jsonb)'::regprocedure);
  replacement:=pg_catalog.replace(source,
    ' exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME;',
    ' exception when sqlstate ''CS001'' then return private.inventory_result(shop,oid,''rejected'',''insufficient_stock''); when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME;');
  if replacement=source then raise exception 'sprint1c inventory_convert CS001 handler anchor missing' using errcode='P0001'; end if;
  execute replacement;

  prior_correction:=pg_catalog.pg_get_functiondef('public.correct_sale(jsonb)'::regprocedure);
  source:=prior_correction;
  replacement:=pg_catalog.replace(source,
    '  exception when unique_violation then',
    '  exception when sqlstate ''CS001'' then return private.finish_operation(shop,op_id,''rejected'',''insufficient_stock'',''{}''::jsonb);'||chr(10)||'  when unique_violation then');
  if replacement=source then raise exception 'sprint1c correct_sale CS001 handler anchor missing' using errcode='P0001'; end if;
  execute replacement;
  assertion:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  needle:=$n$'public.correct_sale(jsonb)'::regprocedure,'CORRECTION_COMMAND',$n$;
  if pg_catalog.strpos(assertion,needle)=0 then raise exception 'sprint1c correction capability anchor missing' using errcode='P0001'; end if;
  tail:=pg_catalog.substr(assertion,pg_catalog.length(assertion)
    -pg_catalog.strpos(pg_catalog.reverse(assertion),pg_catalog.reverse(needle))+2);
  old_fingerprint:=pg_catalog.substr(tail,2,64);
  new_fingerprint:=pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef('public.correct_sale(jsonb)'::regprocedure),'sha256'),'hex');
  assertion:=pg_catalog.replace(assertion,needle||pg_catalog.quote_literal(old_fingerprint),needle||pg_catalog.quote_literal(new_fingerprint));
  execute assertion;
  perform private.assert_sprint13c_capabilities();

  prior_fingerprint:=pg_catalog.encode(extensions.digest(prior_create_sale,'sha256'),'hex');
  next_fingerprint:=pg_catalog.encode(extensions.digest(pg_catalog.pg_get_functiondef('public.create_sale(jsonb)'::regprocedure),'sha256'),'hex');
  assertion:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  if pg_catalog.strpos(assertion,prior_fingerprint)=0 then raise exception 'sprint1c create_sale capability anchor missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(assertion,prior_fingerprint,next_fingerprint);
end;
$costing_cs001_handlers$;
select private.assert_sprint13_2a_capabilities();

commit;
