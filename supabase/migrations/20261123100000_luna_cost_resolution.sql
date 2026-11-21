-- Consolidated feature-local WS4 corrections. Keep the complete migration atomic so the version is
-- never left unrecorded after only an earlier source section has committed.

-- BEGIN CONSOLIDATED SOURCE: 20261123100000_luna_cost_resolution.sql
begin;

-- Workstream 4: Resolve unknown stock cost (approved design: docs/proposals/LUNA_RESOLVE_UNKNOWN_STOCK_COST_PROPOSAL_2026-11-20.md).
--
-- inventory.cost_resolution v1 (Owner only, online only, after costing activation): moves k units of a product's
-- CURRENTLY ON-HAND unknown pool into its known pool at a stated total cost, prospectively and immutably.
--   * Exactly one ledger entry (purpose cost_resolution): quantity 0, costed +k, uncosted -k, value +v, state PARTIAL.
--     Total physical stock and every other entry, movement and sale snapshot are untouched; the commit-time check
--     already proves costed+uncosted = authoritative stock after every entry.
--   * History is never re-costed: units already sold keep their UNKNOWN/PARTIAL snapshots forever. Only future sales
--     draw from the new pool composition, and the covered-sales measure rises only for new, fully costed sales.
--   * Stale protection: the Owner approves a position (entryCount, costed, uncosted, value) and the operation applies
--     only if the CURRENT position still equals it. entryCount only grows (the ledger is append-only), so a sale and a
--     receipt that bring the three pool values back to the same triple still invalidate the approval.
--   * Lock order: operation claim, session share lock, product row FOR UPDATE, shared cost-gate advisory lock, then the
--     activation / eligibility re-check and a FRESH position read (READ COMMITTED), then the writes.
--   * Not a fake purchase, receipt, write-off or opening: no movement, no purchase tables, no payment.
-- Patch-from-live with exactly-once anchors; fail closed.

---------------------------------------------------------------------------------------------------------
-- 1. The fact
---------------------------------------------------------------------------------------------------------
create table if not exists public.inventory_cost_resolutions (
  shop_id uuid not null,
  resolution_id uuid not null,
  product_id uuid not null,
  operation_id uuid not null,
  shop_session_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  basis text not null check (basis in ('known','known_zero')),
  resolved_quantity_milli numeric not null,
  total_cost_cents bigint not null,
  evidence text not null,
  entry_count_before bigint not null check (entry_count_before >= 0),
  costed_before_milli numeric not null check (costed_before_milli >= 0),
  uncosted_before_milli numeric not null check (uncosted_before_milli > 0),
  value_before_subminor numeric not null check (value_before_subminor >= 0),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, resolution_id),
  unique (shop_id, operation_id),
  foreign key (product_id, shop_id) references public.products(id, shop_id) on delete restrict,
  foreign key (shop_id, operation_id, shop_session_id, actor_user_id)
    references public.operations(shop_id, operation_id, shop_session_id, actor_user_id) on delete restrict,
  constraint inventory_cost_resolutions_quantity_ck check (
    resolved_quantity_milli = trunc(resolved_quantity_milli) and resolved_quantity_milli between 1 and 999999999999
    and resolved_quantity_milli <= uncosted_before_milli),
  constraint inventory_cost_resolutions_cost_ck check (
    (basis = 'known' and total_cost_cents between 1 and 99999999999) or (basis = 'known_zero' and total_cost_cents = 0)),
  constraint inventory_cost_resolutions_evidence_ck check (
    evidence = btrim(evidence) and length(evidence) between 1 and 500 and evidence !~ '[[:cntrl:]]')
);
alter table public.inventory_cost_resolutions enable row level security;
revoke all on table public.inventory_cost_resolutions from public, anon, authenticated;
grant select on table public.inventory_cost_resolutions to authenticated;
drop policy if exists inventory_cost_resolutions_owner_read on public.inventory_cost_resolutions;
create policy inventory_cost_resolutions_owner_read on public.inventory_cost_resolutions for select to authenticated using
  (exists(select 1 from public.shop_memberships m where m.shop_id = inventory_cost_resolutions.shop_id
    and m.user_id = (select auth.uid()) and m.role = 'owner' and m.revoked_at is null));
drop trigger if exists inventory_cost_resolutions_guard on public.inventory_cost_resolutions;
create trigger inventory_cost_resolutions_guard before insert or update or delete on public.inventory_cost_resolutions
  for each row execute function private.guard_inventory_fact();
drop trigger if exists inventory_cost_resolutions_no_truncate on public.inventory_cost_resolutions;
create trigger inventory_cost_resolutions_no_truncate before truncate on public.inventory_cost_resolutions
  for each statement execute function private.reject_inventory_truncate();

---------------------------------------------------------------------------------------------------------
-- 2. The ledger admits exactly one new shape: purpose cost_resolution
---------------------------------------------------------------------------------------------------------
do $ledger$
begin
  if not exists(select 1 from pg_constraint where conrelid='private.inventory_cost_entries'::regclass and conname='inventory_cost_entries_entry_purpose_check' and pg_get_constraintdef(oid) like '%cost_resolution%') then
    alter table private.inventory_cost_entries drop constraint inventory_cost_entries_entry_purpose_check;
    alter table private.inventory_cost_entries add constraint inventory_cost_entries_entry_purpose_check
      check (entry_purpose = any (array['inventory_movement','cost_adjustment','sale_snapshot','cost_resolution']));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='private.inventory_cost_entries'::regclass and conname='inventory_cost_entries_purpose_shape_ck' and pg_get_constraintdef(oid) like '%cost_resolution%') then
    alter table private.inventory_cost_entries drop constraint inventory_cost_entries_purpose_shape_ck;
    alter table private.inventory_cost_entries add constraint inventory_cost_entries_purpose_shape_ck check (
      ((entry_purpose = 'inventory_movement' and activation_id is not null and movement_id is not null and movement_ledger_seq is not null and sale_line_id is null and source_kind = 'inventory_movement' and source_id = movement_id and quantity_numerator <> 0)
      or (entry_purpose = 'cost_adjustment' and activation_id is not null and movement_id is null and movement_ledger_seq is null and sale_line_id is null and quantity_numerator = 0 and costed_quantity_numerator = 0 and uncosted_quantity_numerator = 0 and source_kind = 'cost_adjustment' and source_id = operation_id)
      or (entry_purpose = 'sale_snapshot' and movement_id is null and movement_ledger_seq is null and activation_id is not null and sale_line_id is not null and source_kind = 'sale_line' and source_id = sale_line_id and quantity_numerator > 0)
      or (entry_purpose = 'cost_resolution' and activation_id is not null and movement_id is null and movement_ledger_seq is null and sale_line_id is null
          and quantity_numerator = 0 and costed_quantity_numerator > 0 and uncosted_quantity_numerator < 0
          and costed_quantity_numerator * uncosted_quantity_denominator + uncosted_quantity_numerator * costed_quantity_denominator = 0
          and source_kind = 'cost_resolution' and source_id is not null)));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='private.inventory_cost_entries'::regclass and conname='inventory_cost_entries_quantity_direction_ck' and pg_get_constraintdef(oid) like '%cost_resolution%') then
    alter table private.inventory_cost_entries drop constraint inventory_cost_entries_quantity_direction_ck;
    alter table private.inventory_cost_entries add constraint inventory_cost_entries_quantity_direction_ck check (
      (quantity_numerator > 0 and costed_quantity_numerator >= 0 and uncosted_quantity_numerator >= 0)
      or (quantity_numerator < 0 and costed_quantity_numerator <= 0 and uncosted_quantity_numerator <= 0)
      or (quantity_numerator = 0 and costed_quantity_numerator = 0 and uncosted_quantity_numerator = 0)
      or (entry_purpose = 'cost_resolution' and quantity_numerator = 0 and costed_quantity_numerator > 0 and uncosted_quantity_numerator < 0));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='private.inventory_cost_entries'::regclass and conname='inventory_cost_entries_value_direction_ck' and pg_get_constraintdef(oid) like '%cost_resolution%') then
    alter table private.inventory_cost_entries drop constraint inventory_cost_entries_value_direction_ck;
    alter table private.inventory_cost_entries add constraint inventory_cost_entries_value_direction_ck check (
      entry_purpose = 'cost_adjustment' or value_minor_numerator is null
      or (quantity_numerator > 0 and value_minor_numerator >= 0) or (quantity_numerator < 0 and value_minor_numerator <= 0)
      or (entry_purpose = 'cost_resolution' and value_minor_numerator >= 0));
  end if;
end
$ledger$;

---------------------------------------------------------------------------------------------------------
-- 3. Deferred cross-check: fact, payload and ledger entry agree exactly
---------------------------------------------------------------------------------------------------------
create function private.assert_cost_resolution(target_shop uuid, target_resolution uuid)
returns void
language plpgsql
security definer
set search_path=''
as $function$
declare r public.inventory_cost_resolutions; op public.operations; pl jsonb; e private.inventory_cost_entries; n integer; unit text;
begin
 select * into r from public.inventory_cost_resolutions where shop_id=target_shop and resolution_id=target_resolution;
 if not found then return; end if;
 select * into op from public.operations where shop_id=r.shop_id and operation_id=r.operation_id;
 if not found or op.operation_type<>'inventory.cost_resolution' or op.state<>'accepted' or op.actor_role<>'owner'
    or op.actor_user_id<>r.actor_user_id or op.shop_session_id<>r.shop_session_id then
  raise exception 'cost resolution operation invariant failed' using errcode='23514'; end if;
 select p.payload into pl from public.operation_payloads p where p.shop_id=r.shop_id and p.operation_id=r.operation_id;
 if pl is null or pl->>'resolutionId' is distinct from r.resolution_id::text or pl->>'productId' is distinct from r.product_id::text
    or (pl->>'resolveQuantityThousandths')::numeric is distinct from r.resolved_quantity_milli
    or (pl->>'totalCostCents')::bigint is distinct from r.total_cost_cents or pl->>'basis' is distinct from r.basis
    or btrim(pl->>'evidence') is distinct from r.evidence
    or (pl->'expectedPosition'->>'entryCount')::bigint is distinct from r.entry_count_before
    or (pl->'expectedPosition'->>'costedThousandths')::numeric is distinct from r.costed_before_milli
    or (pl->'expectedPosition'->>'uncostedThousandths')::numeric is distinct from r.uncosted_before_milli
    or (pl->'expectedPosition'->>'valueSubminor')::numeric is distinct from r.value_before_subminor then
  raise exception 'cost resolution payload invariant failed' using errcode='23514'; end if;
 select count(*) into n from private.inventory_cost_entries x where x.shop_id=r.shop_id and x.entry_purpose='cost_resolution' and x.source_id=r.resolution_id;
 if n<>1 then raise exception 'cost resolution entry invariant failed' using errcode='23514'; end if;
 select * into e from private.inventory_cost_entries x where x.shop_id=r.shop_id and x.entry_purpose='cost_resolution' and x.source_id=r.resolution_id;
 select p.unit_code into unit from public.products p where p.shop_id=r.shop_id and p.id=r.product_id;
 if e.product_id<>r.product_id or e.operation_id<>r.operation_id or e.shop_session_id<>r.shop_session_id or e.actor_user_id<>r.actor_user_id
    or e.cost_state<>'PARTIAL' or e.unit_code is distinct from unit or e.product_kind<>'physical' or e.quantity_numerator<>0
    or e.costed_quantity_numerator*1000<>r.resolved_quantity_milli*e.costed_quantity_denominator
    or -e.uncosted_quantity_numerator*1000<>r.resolved_quantity_milli*e.uncosted_quantity_denominator
    or e.value_minor_numerator is distinct from r.total_cost_cents*e.value_minor_denominator
    or e.movement_id is not null or e.sale_line_id is not null then
  raise exception 'cost resolution ledger entry invariant failed' using errcode='23514'; end if;
 if exists(select 1 from public.inventory_movements m where m.shop_id=r.shop_id and m.operation_id=r.operation_id) then
  raise exception 'a cost resolution must not own an inventory movement' using errcode='23514'; end if;
end
$function$;
alter function private.assert_cost_resolution(uuid,uuid) owner to postgres;
revoke all on function private.assert_cost_resolution(uuid,uuid) from public, anon, authenticated, service_role;

create function private.check_cost_resolution()
returns trigger
language plpgsql
security definer
set search_path=''
as $function$
begin
 perform private.assert_cost_resolution(new.shop_id,new.resolution_id);
 return null;
end
$function$;
alter function private.check_cost_resolution() owner to postgres;
revoke all on function private.check_cost_resolution() from public, anon, authenticated, service_role;
drop trigger if exists inventory_cost_resolutions_source_check on public.inventory_cost_resolutions;
create constraint trigger inventory_cost_resolutions_source_check after insert on public.inventory_cost_resolutions
  deferrable initially deferred for each row execute function private.check_cost_resolution();

---------------------------------------------------------------------------------------------------------
-- 4. Payload validator (kind 'inventory.cost_resolution')
---------------------------------------------------------------------------------------------------------
do $validator$
declare src text; old_text text; n integer;
begin
  src:=pg_catalog.pg_get_functiondef('private.inventory_payload_valid(jsonb,text)'::regprocedure);
  if position('inventory.cost_resolution' in src)=0 then
    old_text:=' elsif kind=''inventory.convert'' then';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws4_anchor_missing_or_ambiguous: validator (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,$a$ elsif kind='inventory.cost_resolution' then
  if (select count(*) from jsonb_object_keys(p))<>7 or not(p ?& array['resolutionId','productId','expectedPosition','resolveQuantityThousandths','totalCostCents','basis','evidence'])
    or not private.inventory_uuid(p->>'resolutionId') or not private.inventory_uuid(p->>'productId')
    or jsonb_typeof(p->'expectedPosition')<>'object' or jsonb_typeof(p->'resolveQuantityThousandths')<>'string'
    or jsonb_typeof(p->'totalCostCents')<>'string' or jsonb_typeof(p->'basis')<>'string' or jsonb_typeof(p->'evidence')<>'string' then return false; end if;
  if (select count(*) from jsonb_object_keys(p->'expectedPosition'))<>4 or not(p->'expectedPosition' ?& array['entryCount','costedThousandths','uncostedThousandths','valueSubminor'])
    or jsonb_typeof(p->'expectedPosition'->'entryCount')<>'string' or jsonb_typeof(p->'expectedPosition'->'costedThousandths')<>'string'
    or jsonb_typeof(p->'expectedPosition'->'uncostedThousandths')<>'string' or jsonb_typeof(p->'expectedPosition'->'valueSubminor')<>'string'
    or p->'expectedPosition'->>'entryCount' !~ '^(0|[1-9][0-9]{0,17})$'
    or p->'expectedPosition'->>'costedThousandths' !~ '^(0|[1-9][0-9]{0,11})$'
    or p->'expectedPosition'->>'uncostedThousandths' !~ '^[1-9][0-9]{0,11}$'
    or p->'expectedPosition'->>'valueSubminor' !~ '^(0|[1-9][0-9]{0,17})$' then return false; end if;
  if p->>'resolveQuantityThousandths' !~ '^[1-9][0-9]{0,11}$' or p->>'basis' not in ('known','known_zero')
    or length(btrim(p->>'evidence')) not between 1 and 500 or (p->>'evidence') ~ '[[:cntrl:]]' then return false; end if;
  if p->>'basis'='known' and p->>'totalCostCents' !~ '^[1-9][0-9]{0,10}$' then return false; end if;
  if p->>'basis'='known_zero' and p->>'totalCostCents'<>'0' then return false; end if;
  if (p->>'resolveQuantityThousandths')::numeric>(p->'expectedPosition'->>'uncostedThousandths')::numeric then return false; end if;
$a$||old_text);
  end if;
end
$validator$;

---------------------------------------------------------------------------------------------------------
-- 5. The writer
---------------------------------------------------------------------------------------------------------
create function public.inventory_cost_resolve(p_envelope jsonb)
returns jsonb
language plpgsql
security definer
set search_path=''
as $function$
declare refused jsonb; started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid;
  pid uuid; rid uuid; product public.products; status text; act private.inventory_costing_activations; pos record;
  entries bigint; stock numeric; k numeric; cents bigint; ex jsonb;
begin
 refused:=private.emergency_membership_refusal(p_envelope,'inventory.cost_resolution'); if refused is not null then return refused; end if;
 started:=private.begin_operation(p_envelope,'inventory.cost_resolution'); if started->>'kind'<>'execute' then return started; end if;
 oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid());
 select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role<>'owner' then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload';
 if not private.inventory_payload_valid(p,'inventory.cost_resolution') then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'cost resolution requires READ COMMITTED' using errcode='25000'; end if;
 pid:=(p->>'productId')::uuid; rid:=(p->>'resolutionId')::uuid; k:=(p->>'resolveQuantityThousandths')::numeric; cents:=(p->>'totalCostCents')::bigint;
 ex:=p->'expectedPosition';
 -- Lock order: session (share), product row (FOR UPDATE), shared cost gate; every eligibility fact is re-read afterwards.
 status:=private.inventory_session_status(shop,op.shop_session_id,'opening'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 perform private.inventory_lock_products(shop,array[pid],'update');
 select * into product from public.products where shop_id=shop and id=pid;
 if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
 if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
 perform pg_catalog.pg_advisory_xact_lock_shared(private.cost_gate_key(shop));
 select a.* into act from private.inventory_costing_activations a where a.shop_id=shop;
 if not found then return private.inventory_result(shop,oid,'rejected','costing_not_active'); end if;
 -- Fresh reads under every lock (separate statements: READ COMMITTED refreshes the snapshot after waits).
 select * into pos from private.cost_position(shop,pid);
 select count(*) into entries from private.inventory_cost_entries e where e.shop_id=shop and e.product_id=pid;
 select coalesce(sum(m.quantity_delta),0)*1000 into stock from public.inventory_movements m where m.shop_id=shop and m.product_id=pid;
 if pos.costed_milli+pos.uncosted_milli<>stock then return private.inventory_result(shop,oid,'needs_attention','cost_position_inconsistent'); end if;
 if entries<>(ex->>'entryCount')::bigint or pos.costed_milli<>(ex->>'costedThousandths')::numeric
    or pos.uncosted_milli<>(ex->>'uncostedThousandths')::numeric or pos.value_subminor<>(ex->>'valueSubminor')::numeric then
  return private.inventory_result(shop,oid,'rejected','position_changed'); end if;
 if k>pos.uncosted_milli then return private.inventory_result(shop,oid,'rejected','exceeds_unknown_stock'); end if;
 if exists(select 1 from public.inventory_cost_resolutions r where r.shop_id=shop and r.resolution_id=rid) then
  return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.inventory_cost_resolutions(shop_id,resolution_id,product_id,operation_id,shop_session_id,actor_user_id,basis,
      resolved_quantity_milli,total_cost_cents,evidence,entry_count_before,costed_before_milli,uncosted_before_milli,value_before_subminor)
   values(shop,rid,pid,oid,op.shop_session_id,actor,p->>'basis',k,cents,btrim(p->>'evidence'),entries,pos.costed_milli,pos.uncosted_milli,pos.value_subminor);
  insert into private.inventory_cost_entries(
      shop_id,entry_id,entry_purpose,activation_id,calculation_contract_version,product_id,product_kind,unit_code,cost_state,
      quantity_numerator,quantity_denominator,costed_quantity_numerator,costed_quantity_denominator,
      uncosted_quantity_numerator,uncosted_quantity_denominator,value_minor_numerator,value_minor_denominator,
      source_kind,source_id,operation_id,shop_session_id,actor_user_id)
   values(shop,gen_random_uuid(),'cost_resolution',act.activation_id,act.calculation_contract_version,pid,'physical',product.unit_code,'PARTIAL',
      0,1000,k,1000,-k,1000,cents*1000000,1000000,'cost_resolution',rid,oid,op.shop_session_id,actor);
 exception when unique_violation then
  return private.inventory_result(shop,oid,'rejected','entity_id_conflict');
 end;
 return private.inventory_result(shop,oid,'accepted','cost_resolved','cost_resolution',rid);
end; $function$;
alter function public.inventory_cost_resolve(jsonb) owner to postgres;
revoke all on function public.inventory_cost_resolve(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.inventory_cost_resolve(jsonb) to authenticated;

---------------------------------------------------------------------------------------------------------
-- 6. Reader for the Owner screen
---------------------------------------------------------------------------------------------------------
create function public.owner_unknown_cost_stock_v1(p_shop_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path=''
set statement_timeout='10s'
as $function$
declare active boolean;
begin
 perform private.require_owner_dashboard(p_shop_id);
 active:=exists(select 1 from private.inventory_costing_activations a where a.shop_id=p_shop_id);
 return jsonb_build_object('definitionVersion',1,'costingActive',active,
  'products',case when not active then '[]'::jsonb else coalesce((
    select jsonb_agg(jsonb_build_object('productId',p.id,'name',p.name,'unitCode',p.unit_code,
        'unitMaxDecimals',(select u.max_decimals from public.units u where u.code=p.unit_code),
        'onHandThousandths',(pos.costed_milli+pos.uncosted_milli)::text,'costedThousandths',pos.costed_milli::text,
        'uncostedThousandths',pos.uncosted_milli::text,'valueSubminor',pos.value_subminor::text,
        'entryCount',(select count(*)::text from private.inventory_cost_entries e where e.shop_id=p.shop_id and e.product_id=p.id))
      order by p.name,p.id)
    from public.products p cross join lateral private.cost_position(p.shop_id,p.id) pos
    where p.shop_id=p_shop_id and p.kind='physical' and pos.uncosted_milli>0),'[]'::jsonb) end,
  'recentResolutions',coalesce((select jsonb_agg(x order by x->>'recordedAt' desc) from (
    select jsonb_build_object('resolutionId',r.resolution_id,'productId',r.product_id,'productName',p.name,'unitCode',p.unit_code,
        'resolvedThousandths',r.resolved_quantity_milli::text,'totalCostCents',r.total_cost_cents::text,'basis',r.basis,
        'evidence',r.evidence,'recordedAt',r.recorded_at,'recordedByRole','owner') x
    from public.inventory_cost_resolutions r join public.products p on p.shop_id=r.shop_id and p.id=r.product_id
    where r.shop_id=p_shop_id order by r.recorded_at desc limit 20) s),'[]'::jsonb));
end
$function$;
alter function public.owner_unknown_cost_stock_v1(uuid) owner to postgres;
revoke all on function public.owner_unknown_cost_stock_v1(uuid) from public, anon, service_role;
grant execute on function public.owner_unknown_cost_stock_v1(uuid) to authenticated;

---------------------------------------------------------------------------------------------------------
-- 7. Shared plumbing: guard allow-list, provenance, readers, registry, policy and recovery classification
---------------------------------------------------------------------------------------------------------
do $plumbing$
declare src text; old_text text; n integer; old_policy_fp text; new_policy_fp text; fn text;
begin
  ---------------------------------------------------------------- guard_inventory_fact
  src:=pg_catalog.pg_get_functiondef('private.guard_inventory_fact()'::regprocedure);
  if position('inventory_cost_resolutions' in src)=0 then
    old_text:=' elsif tg_table_name=''inventory_openings'' then source_operation_id:=new.operation_id;';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws4_anchor_missing_or_ambiguous: guard source (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,old_text||E'\n elsif tg_table_name=''inventory_cost_resolutions'' then source_operation_id:=new.operation_id;');
    old_text:='  when ''inventory_opening_line_costs'' then operation_type=''inventory.opening_balance''';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws4_anchor_missing_or_ambiguous: guard allow (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,old_text||E'\n  when ''inventory_cost_resolutions'' then operation_type=''inventory.cost_resolution''');
  end if;

  ---------------------------------------------------------------- provenance trigger on the ledger
  src:=pg_catalog.pg_get_functiondef('private.validate_inventory_cost_entry_provenance()'::regprocedure);
  if position('cost_resolution' in src)=0 then
    old_text:='  source_sale public.sales%rowtype;'||E'\nbegin';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws4_anchor_missing_or_ambiguous: provenance declare (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,'  source_sale public.sales%rowtype;'||E'\n  source_resolution public.inventory_cost_resolutions%rowtype;\nbegin');
    old_text:='  elsif new.source_id is distinct from new.operation_id then';
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws4_anchor_missing_or_ambiguous: provenance fallback (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,$a$  elsif new.entry_purpose='cost_resolution' then
    select r.* into source_resolution from public.inventory_cost_resolutions r where r.shop_id=new.shop_id and r.resolution_id=new.source_id;
    if not found or
      new.product_id is distinct from source_resolution.product_id or
      new.operation_id is distinct from source_resolution.operation_id or
      new.shop_session_id is distinct from source_resolution.shop_session_id or
      new.actor_user_id is distinct from source_resolution.actor_user_id or
      new.costed_quantity_numerator*1000 is distinct from source_resolution.resolved_quantity_milli*new.costed_quantity_denominator or
      new.value_minor_numerator is distinct from source_resolution.total_cost_cents*new.value_minor_denominator then
      raise exception 'cost resolution entry does not match its resolution fact' using errcode='23514';
    end if;
$a$||old_text);
  end if;

  ---------------------------------------------------------------- position readers include the new purpose exactly once
  for fn in select unnest(array['private.cost_position(uuid,uuid)','private.cost_report_positions(uuid)','public.owner_financial_position_v1(uuid,date)']) loop
    src:=pg_catalog.pg_get_functiondef(fn::regprocedure);
    if position('cost_resolution' in src)=0 then
      old_text:='e.entry_purpose in (''inventory_movement'',''cost_adjustment'')';
      n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
      if n<>1 then raise exception 'ws4_anchor_missing_or_ambiguous: % (found %)',fn,n using errcode='P0001'; end if;
      execute replace(src,old_text,'e.entry_purpose in (''inventory_movement'',''cost_adjustment'',''cost_resolution'')');
    end if;
  end loop;

  ---------------------------------------------------------------- recovery classification
  src:=pg_catalog.pg_get_functiondef('rcss_resolution.no_external_effect_v1(text,integer)'::regprocedure);
  if position($a$('inventory.cost_resolution',1)$a$ in src)=0 then
    old_text:=$a$('inventory.stock_receive',1),$a$;
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws4_anchor_missing_or_ambiguous: no_external_effect (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,old_text||$a$('inventory.cost_resolution',1),$a$);
  end if;

  ---------------------------------------------------------------- registry, execution policy and its pinned fingerprint
  insert into public.operation_types(code,min_payload_version,max_payload_version) values ('inventory.cost_resolution',1,1) on conflict do nothing;
  src:=pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure);
  if position($a$p_operation_type='inventory.cost_resolution'$a$ in src)=0 then
    old_policy_fp:=encode(extensions.digest(src,'sha256'),'hex');
    old_text:=$a$    else jsonb_build_object('membershipProvenance','unchecked','dependencies','allow_wait','missingSession','await','gate',null)$a$;
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'ws4_anchor_missing_or_ambiguous: policy (found %)',n using errcode='P0001'; end if;
    execute replace(src,old_text,$a$    when p_operation_type='inventory.cost_resolution' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
$a$||old_text);
    new_policy_fp:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),'sha256'),'hex');
    src:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
    if position(old_policy_fp in src)=0 then raise exception 'ws4_policy_fingerprint_pin_not_found' using errcode='P0001'; end if;
    execute replace(src,old_policy_fp,new_policy_fp);
    revoke all on function private.assert_sprint13c_capabilities() from public, anon, authenticated, service_role;
  end if;
end
$plumbing$;

-- Re-pin the C1-C7 boundary fingerprint (pinned pipeline functions were patched above).
do $cost_aware_resolution_manifest_repin$
declare source text; old_hash constant text:='c60d4647a21637846faab0af683e104d148958248c8c6bc46d7ec6bd195db4f3';
  expected_hash constant text:='1db4ee0a6a369579ef7d15c0b4275974e8d2ee921682565581cdb6391a784212';
  actual_count bigint; actual_hash text; saved_owner oid; saved_secdef boolean; saved_config text[]; saved_acl aclitem[];
  after_owner oid; after_secdef boolean; after_config text[]; after_acl aclitem[];
begin
  if current_setting('server_version_num')::integer / 10000<>17
     or (select max(version) from supabase_migrations.schema_migrations)<>'20261122170000'
     or exists(select 1 from supabase_migrations.schema_migrations where version>'20261122170000')
     or not exists(select 1 from supabase_migrations.schema_migrations where version='20261122170000' and name='luna_procurement_retirement')
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'cost_aware_resolution_manifest_repin_precondition_failed' using errcode='P0001';
  end if;
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into saved_owner,saved_secdef,saved_config,saved_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('rcss_resolution.resolution_boundary_manifest()'::regprocedure);
  if saved_owner is distinct from 'postgres'::regrole::oid or saved_secdef is distinct from true
     or saved_config is distinct from array['search_path=""']::text[]
     or saved_acl is distinct from '{postgres=X/postgres}'::aclitem[]
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_hash,''))<>64 then
    raise exception 'cost_aware_resolution_manifest_definition_precondition_failed' using errcode='P0001';
  end if;
  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with pinned_functions as (
    select unnest(array[
      'public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,
      'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure,
      'rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'::regprocedure,'rcss_resolution.resolution_begin(jsonb,text)'::regprocedure,
      'rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb)'::regprocedure,'rcss_resolution.resolution_lock_context(uuid,uuid)'::regprocedure,
      'rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[])'::regprocedure,'rcss_resolution.resolution_snapshot(uuid,text,uuid)'::regprocedure,
      'rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)'::regprocedure,'rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'::regprocedure,
      'rcss_resolution.resolution_residue_present(uuid,uuid)'::regprocedure,'rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb)'::regprocedure,
      'rcss_resolution.assert_resolution_record(uuid,uuid)'::regprocedure,'rcss_resolution.resolution_boundary_intact()'::regprocedure,
      'rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8)'::regprocedure,'rcss_resolution.resolution_subject_eligible(uuid,text,uuid)'::regprocedure
    ]) oid
    union
    select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where (n.nspname='private' and p.proname=any(array[
      'begin_operation','finish_operation','enroll_device_actor','preserve_revoked_operation','operation_result_json',
      'evaluate_operation_dependencies','operation_dependency_cycle','operation_origin_membership','operation_execution_policy',
      'operation_minimum_gate','run_operation_gate','offline_operation_eligible','parse_operation_envelope','operation_semantic_hash',
      'canonical_json_text','validate_canonical_keys','validate_operation_result_metadata','revoked_preservation_limit',
      'cash_payload_valid','expense_payload_v2_valid','parse_sale_payload_v1','parse_sale_payload_v2','parse_sale_payload_v3',
      'owner_operation_effect_risk','stock_count_line_decision_state','stock_operation_quantity_provenance',
      'contains_control_or_format','contains_id_like_digits','guard_operation_write','guard_operation_payload',
      'guard_operation_conflict','guard_operation_dependency','guard_device_identity','guard_device_actor',
      'reject_operation_truncate','check_operation_commit','assert_operation_commit','check_operation_sale_commit',
      'assert_operation_sale_commit','check_inventory_source','assert_inventory_source','check_cash_operation_commit',
      'assert_cash_operation','check_repayment_operation_commit','assert_repayment_operation','check_sale_correction_integrity',
      'assert_sale_correction_integrity'
    ]::text[])) or (n.nspname='rcss_resolution' and p.proname=any(array[
      'guard_resolution_insert','reject_resolution_mutation','check_claim_payload_pair','check_resolution_record_commit'
    ]::text[]))
  ), graph_rows as (
    select n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' signature,
      encode(extensions.digest(pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
    from pinned_functions f join pg_proc p on p.oid=f.oid join pg_namespace n on n.oid=p.pronamespace
  )
  select count(*),encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex')
    into actual_count,actual_hash from graph_rows;
  perform pg_catalog.set_config('search_path','',true);
  if actual_count<>69 or actual_hash is distinct from expected_hash then
    raise exception 'cost_aware_resolution_c1c7_graph_mismatch' using errcode='P0001',detail=actual_count::text||':'||coalesce(actual_hash,'NULL');
  end if;
  execute pg_catalog.replace(source,old_hash,expected_hash);
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into after_owner,after_secdef,after_config,after_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  if after_owner is distinct from saved_owner or after_secdef is distinct from saved_secdef
     or after_config is distinct from saved_config or after_acl is distinct from saved_acl
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'cost_aware_resolution_c1c7_manifest_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_3_capabilities();
end
$cost_aware_resolution_manifest_repin$;



-- END CONSOLIDATED SOURCE: 20261123100000_luna_cost_resolution.sql

-- BEGIN CONSOLIDATED SOURCE: 20261123110000_luna_cost_resolution_precision_and_reader_bounds.sql
-- Forward-only corrections from independent review of inventory.cost_resolution v1.
-- Keep the original feature migration intact: unit precision is enforced after the product lock,
-- the bounded Owner reader discloses omitted products, and history returns account-level actor id.

create or replace function public.inventory_cost_resolve(p_envelope jsonb)
returns jsonb
language plpgsql
security definer
set search_path=''
as $function$
declare refused jsonb; started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid;
  pid uuid; rid uuid; product public.products; status text; act private.inventory_costing_activations; pos record;
  entries bigint; stock numeric; k numeric; cents bigint; ex jsonb; unit_precision smallint;
begin
 refused:=private.emergency_membership_refusal(p_envelope,'inventory.cost_resolution'); if refused is not null then return refused; end if;
 started:=private.begin_operation(p_envelope,'inventory.cost_resolution'); if started->>'kind'<>'execute' then return started; end if;
 oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid());
 select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role<>'owner' then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload';
 if not private.inventory_payload_valid(p,'inventory.cost_resolution') then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'cost resolution requires READ COMMITTED' using errcode='25000'; end if;
 pid:=(p->>'productId')::uuid; rid:=(p->>'resolutionId')::uuid; k:=(p->>'resolveQuantityThousandths')::numeric; cents:=(p->>'totalCostCents')::bigint;
 ex:=p->'expectedPosition';
 status:=private.inventory_session_status(shop,op.shop_session_id,'opening'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 perform private.inventory_lock_products(shop,array[pid],'update');
 select * into product from public.products where shop_id=shop and id=pid;
 if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
 if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
 select u.max_decimals into unit_precision from public.units u where u.code=product.unit_code;
 if k%power(10::numeric,3-unit_precision)<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 perform pg_catalog.pg_advisory_xact_lock_shared(private.cost_gate_key(shop));
 select a.* into act from private.inventory_costing_activations a where a.shop_id=shop;
 if not found then return private.inventory_result(shop,oid,'rejected','costing_not_active'); end if;
 select * into pos from private.cost_position(shop,pid);
 select count(*) into entries from private.inventory_cost_entries e where e.shop_id=shop and e.product_id=pid;
 select coalesce(sum(m.quantity_delta),0)*1000 into stock from public.inventory_movements m where m.shop_id=shop and m.product_id=pid;
 if pos.costed_milli+pos.uncosted_milli<>stock then return private.inventory_result(shop,oid,'needs_attention','cost_position_inconsistent'); end if;
 if entries<>(ex->>'entryCount')::bigint or pos.costed_milli<>(ex->>'costedThousandths')::numeric
    or pos.uncosted_milli<>(ex->>'uncostedThousandths')::numeric or pos.value_subminor<>(ex->>'valueSubminor')::numeric then
  return private.inventory_result(shop,oid,'rejected','position_changed'); end if;
 if k>pos.uncosted_milli then return private.inventory_result(shop,oid,'rejected','exceeds_unknown_stock'); end if;
 if exists(select 1 from public.inventory_cost_resolutions r where r.shop_id=shop and r.resolution_id=rid) then
  return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.inventory_cost_resolutions(shop_id,resolution_id,product_id,operation_id,shop_session_id,actor_user_id,basis,
      resolved_quantity_milli,total_cost_cents,evidence,entry_count_before,costed_before_milli,uncosted_before_milli,value_before_subminor)
   values(shop,rid,pid,oid,op.shop_session_id,actor,p->>'basis',k,cents,btrim(p->>'evidence'),entries,pos.costed_milli,pos.uncosted_milli,pos.value_subminor);
  insert into private.inventory_cost_entries(
      shop_id,entry_id,entry_purpose,activation_id,calculation_contract_version,product_id,product_kind,unit_code,cost_state,
      quantity_numerator,quantity_denominator,costed_quantity_numerator,costed_quantity_denominator,
      uncosted_quantity_numerator,uncosted_quantity_denominator,value_minor_numerator,value_minor_denominator,
      source_kind,source_id,operation_id,shop_session_id,actor_user_id)
   values(shop,gen_random_uuid(),'cost_resolution',act.activation_id,act.calculation_contract_version,pid,'physical',product.unit_code,'PARTIAL',
      0,1000,k,1000,-k,1000,cents*1000000,1000000,'cost_resolution',rid,oid,op.shop_session_id,actor);
 exception when unique_violation then
  return private.inventory_result(shop,oid,'rejected','entity_id_conflict');
 end;
 return private.inventory_result(shop,oid,'accepted','cost_resolved','cost_resolution',rid);
end; $function$;
alter function public.inventory_cost_resolve(jsonb) owner to postgres;

create or replace function public.owner_unknown_cost_stock_v1(p_shop_id uuid)
returns jsonb
language plpgsql
security definer
set search_path=''
set statement_timeout='10s'
as $function$
declare active boolean; eligible_count bigint;
begin
 perform private.require_owner_dashboard(p_shop_id);
 active:=exists(select 1 from private.inventory_costing_activations a where a.shop_id=p_shop_id);
 select count(*) into eligible_count from public.products p cross join lateral private.cost_position(p.shop_id,p.id) pos
  where p.shop_id=p_shop_id and p.kind='physical' and pos.uncosted_milli>0;
 return jsonb_build_object('definitionVersion',1,'costingActive',active,
  'productsTruncated',active and eligible_count>200,
  'products',case when not active then '[]'::jsonb else coalesce((
    select jsonb_agg(jsonb_build_object('productId',p.id,'name',p.name,'unitCode',p.unit_code,
        'unitMaxDecimals',(select u.max_decimals from public.units u where u.code=p.unit_code),
        'onHandThousandths',(pos.costed_milli+pos.uncosted_milli)::text,'costedThousandths',pos.costed_milli::text,
        'uncostedThousandths',pos.uncosted_milli::text,'valueSubminor',pos.value_subminor::text,
        'entryCount',(select count(*)::text from private.inventory_cost_entries e where e.shop_id=p.shop_id and e.product_id=p.id))
      order by p.name,p.id)
    from (select p.* from public.products p cross join lateral private.cost_position(p.shop_id,p.id) pos
      where p.shop_id=p_shop_id and p.kind='physical' and pos.uncosted_milli>0
      order by p.name,p.id limit 200) p
      cross join lateral private.cost_position(p.shop_id,p.id) pos),'[]'::jsonb) end,
  'recentResolutions',coalesce((select jsonb_agg(x order by x->>'recordedAt' desc) from (
    select jsonb_build_object('resolutionId',r.resolution_id,'productId',r.product_id,'productName',p.name,'unitCode',p.unit_code,
        'resolvedThousandths',r.resolved_quantity_milli::text,'totalCostCents',r.total_cost_cents::text,'basis',r.basis,
        'evidence',r.evidence,'recordedAt',r.recorded_at,'recordedByRole','owner','recordedByUserId',r.actor_user_id) x
    from public.inventory_cost_resolutions r join public.products p on p.shop_id=r.shop_id and p.id=r.product_id
    where r.shop_id=p_shop_id order by r.recorded_at desc limit 20) s),'[]'::jsonb));
end
$function$;
alter function public.owner_unknown_cost_stock_v1(uuid) owner to postgres;
revoke all on function public.owner_unknown_cost_stock_v1(uuid) from public, anon, service_role;
grant execute on function public.owner_unknown_cost_stock_v1(uuid) to authenticated;

-- END CONSOLIDATED SOURCE: 20261123110000_luna_cost_resolution_precision_and_reader_bounds.sql

-- BEGIN CONSOLIDATED SOURCE: 20261123120000_luna_cost_resolution_no_external_effect.sql
-- Cost resolution changes only the cost provenance of remaining inventory. It does not
-- represent cash custody, a payment, a sale, a stock movement or another external effect.
-- Keep rejected/awaiting inventory.cost_resolution attempts out of the financial reader's
-- possible-effects warning, while retaining the C1-C7 function fingerprint boundary.
do $ws4_effect_classification$
declare src text; old_text text; n integer; manifest_src text; graph_hash text; actual_count bigint;
  old_manifest_hash constant text:='1db4ee0a6a369579ef7d15c0b4275974e8d2ee921682565581cdb6391a784212';
  expected_graph_hash constant text:='a2c2d62cdb4cf86a129ee66b9a05d44bbd4bf1b483abadee1e842e61e06d9915';
  saved_owner oid; saved_secdef boolean; saved_config text[]; saved_acl aclitem[];
  after_owner oid; after_secdef boolean; after_config text[]; after_acl aclitem[];
begin
  if current_setting('server_version_num')::integer / 10000<>17
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'luna_cost_resolution_effect_manifest_precondition_failed' using errcode='P0001';
  end if;

  src:=pg_catalog.pg_get_functiondef('private.owner_operation_effect_risk(uuid,uuid,text)'::regprocedure);
  old_text:=$a$      'resolution.verify','resolution.acknowledge','resolution.withdraw','recovery.claim_submit') then 'NO_EXTERNAL_EFFECT'$a$;
  n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
  if n<>1 then
    raise exception 'luna_cost_resolution_effect_anchor_missing_or_ambiguous: owner_operation_effect_risk (found %)',n using errcode='P0001';
  end if;
  execute replace(src,old_text,$a$      'resolution.verify','resolution.acknowledge','resolution.withdraw','recovery.claim_submit',
      'inventory.cost_resolution') then 'NO_EXTERNAL_EFFECT'$a$);
  if private.owner_operation_effect_risk('00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002','inventory.cost_resolution')<>'NO_EXTERNAL_EFFECT' then
    raise exception 'luna_cost_resolution_effect_classification_postcondition_failed' using errcode='P0001';
  end if;

  select p.proowner,p.prosecdef,p.proconfig,p.proacl into saved_owner,saved_secdef,saved_config,saved_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  manifest_src:=pg_catalog.pg_get_functiondef('rcss_resolution.resolution_boundary_manifest()'::regprocedure);
  if saved_owner is distinct from 'postgres'::regrole::oid or saved_secdef is distinct from true
     or saved_config is distinct from array['search_path=""']::text[]
     or saved_acl is distinct from '{postgres=X/postgres}'::aclitem[]
     or length(manifest_src)-length(replace(manifest_src,old_manifest_hash,''))<>64 then
    raise exception 'luna_cost_resolution_effect_manifest_definition_precondition_failed' using errcode='P0001';
  end if;

  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with pinned_functions as (
    select unnest(array[
      'public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,
      'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure,
      'rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'::regprocedure,'rcss_resolution.resolution_begin(jsonb,text)'::regprocedure,
      'rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb)'::regprocedure,'rcss_resolution.resolution_lock_context(uuid,uuid)'::regprocedure,
      'rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[])'::regprocedure,'rcss_resolution.resolution_snapshot(uuid,text,uuid)'::regprocedure,
      'rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)'::regprocedure,'rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'::regprocedure,
      'rcss_resolution.resolution_residue_present(uuid,uuid)'::regprocedure,'rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb)'::regprocedure,
      'rcss_resolution.assert_resolution_record(uuid,uuid)'::regprocedure,'rcss_resolution.resolution_boundary_intact()'::regprocedure,
      'rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8)'::regprocedure,'rcss_resolution.resolution_subject_eligible(uuid,text,uuid)'::regprocedure
    ]) oid
    union
    select p.oid from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
    where (ns.nspname='private' and p.proname=any(array[
      'begin_operation','finish_operation','enroll_device_actor','preserve_revoked_operation','operation_result_json',
      'evaluate_operation_dependencies','operation_dependency_cycle','operation_origin_membership','operation_execution_policy',
      'operation_minimum_gate','run_operation_gate','offline_operation_eligible','parse_operation_envelope','operation_semantic_hash',
      'canonical_json_text','validate_canonical_keys','validate_operation_result_metadata','revoked_preservation_limit',
      'cash_payload_valid','expense_payload_v2_valid','parse_sale_payload_v1','parse_sale_payload_v2','parse_sale_payload_v3',
      'owner_operation_effect_risk','stock_count_line_decision_state','stock_operation_quantity_provenance',
      'contains_control_or_format','contains_id_like_digits','guard_operation_write','guard_operation_payload',
      'guard_operation_conflict','guard_operation_dependency','guard_device_identity','guard_device_actor',
      'reject_operation_truncate','check_operation_commit','assert_operation_commit','check_operation_sale_commit',
      'assert_operation_sale_commit','check_inventory_source','assert_inventory_source','check_cash_operation_commit',
      'assert_cash_operation','check_repayment_operation_commit','assert_repayment_operation','check_sale_correction_integrity',
      'assert_sale_correction_integrity'
    ]::text[])) or (ns.nspname='rcss_resolution' and p.proname=any(array[
      'guard_resolution_insert','reject_resolution_mutation','check_claim_payload_pair','check_resolution_record_commit'
    ]::text[]))
  ), graph_rows as (
    select ns.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' signature,
      encode(extensions.digest(pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
    from pinned_functions f join pg_proc p on p.oid=f.oid join pg_namespace ns on ns.oid=p.pronamespace
  )
  select count(*),encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex')
    into actual_count,graph_hash from graph_rows;
  perform pg_catalog.set_config('search_path','',true);
  if actual_count<>69 or graph_hash is distinct from expected_graph_hash then
    raise exception 'luna_cost_resolution_effect_manifest_graph_invalid: %:%',actual_count,graph_hash using errcode='P0001';
  end if;
  execute pg_catalog.replace(manifest_src,old_manifest_hash,graph_hash);
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into after_owner,after_secdef,after_config,after_acl
    from pg_proc p where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  if after_owner is distinct from saved_owner or after_secdef is distinct from saved_secdef
     or after_config is distinct from saved_config or after_acl is distinct from saved_acl
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'luna_cost_resolution_effect_manifest_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_3_capabilities();
end
$ws4_effect_classification$;

-- END CONSOLIDATED SOURCE: 20261123120000_luna_cost_resolution_no_external_effect.sql

-- BEGIN CONSOLIDATED SOURCE: 20261123130000_luna_cost_resolution_financial_position_manifest_repin.sql
-- Cost resolution is prospective, but the Owner financial-position reader includes its
-- resulting remaining inventory value. Keep the pre-existing Sprint 13.2A source pin
-- aligned with that reviewed reader definition so cumulative capability checks remain valid.
do $luna_cost_position_manifest$
declare src text; old_hash constant text:='a1c4f67b0368e3f524ec029c5308bb975a02159a274d99c625b8ed6c45ecd72d';
  expected_hash constant text:='e50783ed08799ab9e6c2355e398d61e2ce02a0d9857bbdcb09ee91c74f8b0c1e';
  actual_hash text; old_anchor text; n integer; saved_owner oid; saved_secdef boolean;
  saved_config text[]; saved_acl aclitem[]; after_owner oid; after_secdef boolean;
  after_config text[]; after_acl aclitem[];
begin
  if current_setting('server_version_num')::integer / 10000<>17
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'luna_cost_position_manifest_precondition_failed' using errcode='P0001';
  end if;

  perform pg_catalog.set_config('search_path','pg_catalog',true);
  actual_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef(
    'public.owner_financial_position_v1(uuid,date)'::regprocedure),'sha256'),'hex');
  if actual_hash is distinct from expected_hash then
    raise exception 'luna_cost_position_reader_fingerprint_mismatch: %',actual_hash using errcode='P0001';
  end if;

  src:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  old_anchor:=$a$('public.owner_financial_position_v1(uuid,date)','a1c4f67b0368e3f524ec029c5308bb975a02159a274d99c625b8ed6c45ecd72d')$a$;
  n:=(pg_catalog.length(src)-pg_catalog.length(pg_catalog.replace(src,old_anchor,'')))/pg_catalog.length(old_anchor);
  if n<>1 then
    raise exception 'luna_cost_position_manifest_anchor_missing_or_ambiguous: %',n using errcode='P0001';
  end if;
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into saved_owner,saved_secdef,saved_config,saved_acl
    from pg_catalog.pg_proc p where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure;
  if saved_owner is distinct from 'postgres'::regrole::oid or saved_secdef is distinct from true
     or saved_config is distinct from array['search_path=""']::text[]
     or saved_acl is distinct from '{postgres=X/postgres}'::aclitem[] then
    raise exception 'luna_cost_position_manifest_definition_precondition_failed' using errcode='P0001';
  end if;

  execute pg_catalog.replace(src,old_hash,expected_hash);
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into after_owner,after_secdef,after_config,after_acl
    from pg_catalog.pg_proc p where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure;
  if after_owner is distinct from saved_owner or after_secdef is distinct from saved_secdef
     or after_config is distinct from saved_config or after_acl is distinct from saved_acl then
    raise exception 'luna_cost_position_manifest_definition_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_2a_capabilities();
  perform private.assert_closing_regime_capabilities();
  if not rcss_resolution.resolution_boundary_intact() then
    raise exception 'luna_cost_position_manifest_boundary_postcondition_failed' using errcode='P0001';
  end if;
end
$luna_cost_position_manifest$;

commit;

-- END CONSOLIDATED SOURCE: 20261123130000_luna_cost_resolution_financial_position_manifest_repin.sql
