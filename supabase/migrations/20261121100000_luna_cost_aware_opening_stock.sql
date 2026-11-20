begin;

-- Cost-aware opening stock (CEO decisions D1 to D3, 2026-11-21).
--
-- Problem: after shop-wide costing is activated, inventory.opening_balance records quantity with no cost, and
-- private.cost_post_movement classifies every opening quantity UNKNOWN. Declarations are refused after activation,
-- a second opening is refused, so a product introduced with opening stock stays unknown-cost permanently.
--
-- Fix: payload version 2 of inventory.opening_balance. Every stocked line states its acquisition cost explicitly:
--   {basis:'known',      totalCostCents:'25000', evidence:'Supplier invoice 1042'}   total paid for the whole line
--   {basis:'known_zero', totalCostCents:'0',     evidence:'Free sample from supplier'} an explicit R0.00 (never a blank)
--   {basis:'unknown'}                                                                  an explicit "cost unknown"
-- The cost is stored in public.inventory_opening_line_costs in the SAME transaction as the opening line and is read by
-- the cost trigger when the opening movement is inserted, so quantity and valuation are recorded atomically and before
-- the units can be sold. Nothing is reclassified and no historical row is touched.
--
-- Unchanged: Owner-only, one opening per product, OPEN or ACTIVE current session (no trading, no new session, no
-- count, no second shop-wide activation), product-row lock order, replay through the operation envelope.
-- v1 keeps its exact behaviour (quantity UNKNOWN after activation) and a v1 request that carries a cost field is
-- rejected, never accepted and never silently ignored. v2 is refused before activation: until then the declaration
-- flow owns opening costs, so there is never a second cost source.
--
-- The mandatory plumbing for a new durable fact and a new payload version is all here: the fact table with RLS,
-- grants, immutability and no-truncate; private.guard_inventory_fact; the deferred private.assert_inventory_source
-- payload-versus-row invariant; the version-2 validator; the writer; the cost trigger; the operation-type registry;
-- the execution policy and its pinned fingerprint; the no-external-effect classifier.
-- Everything is patched from the live definition; an anchor that is missing or ambiguous aborts the migration.

-- ---------------------------------------------------------------------------------------------------------
-- 1. The fact table
-- ---------------------------------------------------------------------------------------------------------
create table if not exists public.inventory_opening_line_costs (
  shop_id uuid not null,
  opening_id uuid not null,
  opening_line_id uuid not null,
  operation_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  cost_basis text not null check (cost_basis in ('known','known_zero','unknown')),
  line_cost_cents bigint,
  evidence text,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, opening_line_id),
  foreign key (shop_id, opening_line_id) references public.inventory_opening_lines(shop_id, id) on delete restrict,
  foreign key (shop_id, opening_id) references public.inventory_openings(shop_id, id) on delete restrict,
  foreign key (shop_id, operation_id) references public.operations(shop_id, operation_id) on delete restrict,
  constraint inventory_opening_line_costs_shape_ck check (
    (cost_basis = 'known' and line_cost_cents between 1 and 99999999999 and evidence is not null)
    or (cost_basis = 'known_zero' and line_cost_cents = 0 and evidence is not null)
    or (cost_basis = 'unknown' and line_cost_cents is null and evidence is null)),
  constraint inventory_opening_line_costs_evidence_ck check (
    evidence is null or (evidence = btrim(evidence) and length(evidence) between 1 and 500 and evidence !~ '[[:cntrl:]]'))
);

alter table public.inventory_opening_line_costs enable row level security;
revoke all on table public.inventory_opening_line_costs from public, anon, authenticated;
grant select on table public.inventory_opening_line_costs to authenticated;

drop policy if exists inventory_owner_read_opening_costs on public.inventory_opening_line_costs;
create policy inventory_owner_read_opening_costs on public.inventory_opening_line_costs for select to authenticated using
  (exists(select 1 from public.shop_memberships m where m.shop_id = inventory_opening_line_costs.shop_id
    and m.user_id = (select auth.uid()) and m.role = 'owner' and m.revoked_at is null));

drop trigger if exists inventory_opening_line_costs_guard on public.inventory_opening_line_costs;
create trigger inventory_opening_line_costs_guard before insert or update or delete on public.inventory_opening_line_costs
  for each row execute function private.guard_inventory_fact();
drop trigger if exists inventory_opening_line_costs_no_truncate on public.inventory_opening_line_costs;
create trigger inventory_opening_line_costs_no_truncate before truncate on public.inventory_opening_line_costs
  for each statement execute function private.reject_inventory_truncate();

-- ---------------------------------------------------------------------------------------------------------
-- 2. Patch the live definitions (fail closed)
-- ---------------------------------------------------------------------------------------------------------
do $cost_aware_opening$
declare
  src text; patched text; n integer;
  old_policy_fp text; new_policy_fp text;

  -- Replaces exactly one occurrence of old_text. A text that is already patched (new_text present, old_text
  -- absent) is skipped, so a manual re-run is a no-op.
  function_sig text; old_text text; new_text text;
begin
  ---------------------------------------------------------------- guard_inventory_fact
  function_sig := 'private.guard_inventory_fact()';
  src := pg_catalog.pg_get_functiondef(function_sig::regprocedure);
  if position($a$when 'inventory_opening_line_costs' then operation_type='inventory.opening_balance'$a$ in src) = 0 then
    old_text := $a$  when 'inventory_opening_lines' then operation_type='inventory.opening_balance'$a$;
    n := (length(src) - length(replace(src, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: guard_inventory_fact (found %)', n using errcode='P0001'; end if;
    execute replace(src, old_text, old_text || E'\n  when ''inventory_opening_line_costs'' then operation_type=''inventory.opening_balance''');
  end if;

  ---------------------------------------------------------------- inventory_payload_valid: version-2 shape
  function_sig := 'private.inventory_payload_valid(jsonb,text)';
  src := pg_catalog.pg_get_functiondef(function_sig::regprocedure);
  if position('inventory.opening_balance.v2' in src) = 0 then
    old_text := $a$ elsif kind='inventory.convert' then$a$;
    n := (length(src) - length(replace(src, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: inventory_payload_valid (found %)', n using errcode='P0001'; end if;
    new_text := $a$ elsif kind='inventory.opening_balance.v2' then
  if (select count(*) from jsonb_object_keys(p))<>2 or not(p?'openingId' and p?'lines') or not private.inventory_uuid(p->>'openingId') or jsonb_typeof(p->'lines')<>'array' then return false; end if;
  n:=jsonb_array_length(p->'lines');
  if n not between 1 and 100 or (select count(distinct value->>'lineId') from jsonb_array_elements(p->'lines'))<>n or (select count(distinct value->>'productId') from jsonb_array_elements(p->'lines'))<>n then return false; end if;
  for item in select value from jsonb_array_elements(p->'lines') loop
   if jsonb_typeof(item)<>'object' or not(item?'lineId' and item?'productId' and item?'quantityThousandths') or not private.inventory_uuid(item->>'lineId') or not private.inventory_uuid(item->>'productId')
     or jsonb_typeof(item->'quantityThousandths')<>'string' or item->>'quantityThousandths' !~ '^(0|[1-9][0-9]{0,13})$' then return false; end if;
   if item->>'quantityThousandths'='0' then
    -- A zero opening only initializes the product: it carries no cost and a blank is never read as zero.
    if (select count(*) from jsonb_object_keys(item))<>3 or item?'cost' then return false; end if;
   else
    if (select count(*) from jsonb_object_keys(item))<>4 or not(item?'cost') or jsonb_typeof(item->'cost')<>'object' or coalesce(jsonb_typeof(item->'cost'->'basis'),'')<>'string' then return false; end if;
    if item->'cost'->>'basis'='unknown' then
     if (select count(*) from jsonb_object_keys(item->'cost'))<>1 then return false; end if;
    elsif item->'cost'->>'basis' in ('known','known_zero') then
     if (select count(*) from jsonb_object_keys(item->'cost'))<>3 or not(item->'cost' ?& array['totalCostCents','evidence'])
       or jsonb_typeof(item->'cost'->'totalCostCents')<>'string' or jsonb_typeof(item->'cost'->'evidence')<>'string'
       or length(btrim(item->'cost'->>'evidence')) not between 1 and 500 or (item->'cost'->>'evidence') ~ '[[:cntrl:]]' then return false; end if;
     if item->'cost'->>'basis'='known' and item->'cost'->>'totalCostCents' !~ '^[1-9][0-9]{0,10}$' then return false; end if;
     if item->'cost'->>'basis'='known_zero' and item->'cost'->>'totalCostCents' <> '0' then return false; end if;
    else return false; end if;
   end if;
  end loop;
$a$ || old_text;
    execute replace(src, old_text, new_text);
  end if;

  ---------------------------------------------------------------- inventory_opening_balance: version-aware writer
  function_sig := 'public.inventory_opening_balance(jsonb)';
  src := pg_catalog.pg_get_functiondef(function_sig::regprocedure);
  if position('inventory.opening_balance.v2' in src) = 0 then
    patched := src;
    -- declaration
    old_text := 'status text; ids uuid[]; v_constraint_name text;';
    n := (length(patched) - length(replace(patched, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: opening declare (found %)', n using errcode='P0001'; end if;
    patched := replace(patched, old_text, old_text || ' v2 boolean:=false;');
    -- validator selection and the v2-before-activation refusal
    old_text := $a$ if not private.inventory_payload_valid(p,'inventory.opening_balance') or jsonb_typeof(p->'openingId')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;$a$;
    n := (length(patched) - length(replace(patched, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: opening validation (found %)', n using errcode='P0001'; end if;
    patched := replace(patched, old_text, $a$ v2:=(op.payload_version=2);
 if not private.inventory_payload_valid(p,case when v2 then 'inventory.opening_balance.v2' else 'inventory.opening_balance' end) or jsonb_typeof(p->'openingId')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 -- Before activation the declaration flow owns opening costs; a second source is never accepted.
 if v2 and not exists(select 1 from private.inventory_costing_activations a where a.shop_id=shop) then return private.inventory_result(shop,oid,'rejected','cost_input_not_supported_before_activation'); end if;$a$);
    -- the strict v1 line-shape guard applies to v1 only
    old_text := $a$ for item in select value from jsonb_array_elements(p->'lines') loop if (select count(*) from jsonb_object_keys(item))<>3 or not(item?'lineId' and item?'productId' and item?'quantityThousandths') then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if; end loop;$a$;
    n := (length(patched) - length(replace(patched, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: opening v1 shape guard (found %)', n using errcode='P0001'; end if;
    patched := replace(patched, old_text, ' if not v2 then ' || old_text || ' end if;');
    -- the cost fact, written before the movement so the cost trigger can read it
    old_text := '-- A zero opening initializes the product through its line alone: no zero-valued movement exists.';
    n := (length(patched) - length(replace(patched, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: opening cost insert (found %)', n using errcode='P0001'; end if;
    patched := replace(patched, old_text, $a$if v2 and (item->>'quantityThousandths')::numeric>0 then
    insert into public.inventory_opening_line_costs(shop_id,opening_id,opening_line_id,operation_id,actor_user_id,cost_basis,line_cost_cents,evidence)
    values(shop,opening_id,(item->>'lineId')::uuid,oid,actor,item->'cost'->>'basis',(item->'cost'->>'totalCostCents')::bigint,nullif(btrim(item->'cost'->>'evidence'),''));
   end if;
   $a$ || old_text);
    execute patched;
  end if;

  ---------------------------------------------------------------- cost trigger: read the opening line cost
  function_sig := 'private.cost_post_movement(uuid)';
  src := pg_catalog.pg_get_functiondef(function_sig::regprocedure);
  if position('public.inventory_opening_line_costs' in src) = 0 then
    patched := src;
    old_text := 'cl public.conversion_lines%rowtype; payload jsonb; n_in integer; n_out integer; inp record;';
    n := (length(patched) - length(replace(patched, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: cost trigger declare (found %)', n using errcode='P0001'; end if;
    patched := replace(patched, old_text, old_text || E'\n  oc public.inventory_opening_line_costs%rowtype;');
    old_text := $a$  elsif mv.movement_type in ('opening_balance','count_adjustment') then
    -- These writers carry no authoritative cost input: the quantity is classified unknown.
    u:=q;$a$;
    n := (length(patched) - length(replace(patched, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: cost trigger branch (found %)', n using errcode='P0001'; end if;
    patched := replace(patched, old_text, $a$  elsif mv.movement_type='opening_balance' then
    -- A version-2 opening states its cost explicitly. A version-1 opening (or an explicit unknown) carries no
    -- authoritative cost: the quantity is classified unknown. A blank is never read as zero.
    select c.* into oc from public.inventory_opening_line_costs c where c.shop_id=mv.shop_id and c.opening_line_id=mv.opening_line_id;
    if oc.opening_line_id is not null and oc.cost_basis in ('known','known_zero') then
      k:=q; v:=oc.line_cost_cents::numeric*1000000;
    else
      u:=q;
    end if;
  elsif mv.movement_type='count_adjustment' then
    -- This writer carries no authoritative cost input: the quantity is classified unknown.
    u:=q;$a$);
    execute patched;
  end if;

  ---------------------------------------------------------------- assert_inventory_source: payload versus cost rows
  function_sig := 'private.assert_inventory_source(uuid,uuid)';
  src := pg_catalog.pg_get_functiondef(function_sig::regprocedure);
  if position('inventory_opening_line_costs' in src) = 0 then
    old_text := '-- Emergency line costs: every known line has exactly its recorded cost row; unknown lines have none.';
    n := (length(src) - length(replace(src, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: assert_inventory_source (found %)', n using errcode='P0001'; end if;
    execute replace(src, old_text, $a$-- Opening cost facts: a version-1 opening owns none; a version-2 opening owns exactly the cost its payload declared
 -- for every stocked line and none for a zero line.
 if op.operation_type='inventory.opening_balance' and op.state='accepted' then
  if op.payload_version=1 and exists(select 1 from public.inventory_opening_line_costs c where c.shop_id=target_shop and c.operation_id=target_operation) then
   raise exception 'version-1 opening must not own cost rows' using errcode='23514'; end if;
  if op.payload_version=2 and (
    (select count(*) from public.inventory_opening_line_costs c where c.shop_id=target_shop and c.operation_id=target_operation)
      <> (select count(*) from public.operation_payloads pl cross join lateral jsonb_array_elements(pl.payload->'lines') x(value)
          where pl.shop_id=target_shop and pl.operation_id=target_operation and (x.value->>'quantityThousandths')::numeric>0)
    or exists(select 1 from public.operation_payloads pl cross join lateral jsonb_array_elements(pl.payload->'lines') x(value)
        left join public.inventory_opening_line_costs c on c.shop_id=pl.shop_id and c.opening_line_id=(x.value->>'lineId')::uuid
        where pl.shop_id=target_shop and pl.operation_id=target_operation and (
          ((x.value->>'quantityThousandths')::numeric>0 and (c.opening_line_id is null or c.operation_id<>target_operation
             or c.cost_basis is distinct from (x.value->'cost'->>'basis')
             or c.line_cost_cents is distinct from (x.value->'cost'->>'totalCostCents')::bigint
             or c.evidence is distinct from nullif(btrim(x.value->'cost'->>'evidence'),'')))
          or ((x.value->>'quantityThousandths')::numeric=0 and c.opening_line_id is not null)))) then
   raise exception 'opening line cost row invariant failed' using errcode='23514'; end if;
 end if;
 $a$ || old_text);
  end if;

  ---------------------------------------------------------------- no-external-effect classifier
  function_sig := 'rcss_resolution.no_external_effect_v1(text,integer)';
  src := pg_catalog.pg_get_functiondef(function_sig::regprocedure);
  if position($a$('inventory.opening_balance',2)$a$ in src) = 0 then
    old_text := $a$('inventory.opening_balance',1),$a$;
    n := (length(src) - length(replace(src, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: no_external_effect_v1 (found %)', n using errcode='P0001'; end if;
    execute replace(src, old_text, old_text || $a$('inventory.opening_balance',2),$a$);
  end if;

  ---------------------------------------------------------------- execution policy and its pinned fingerprint
  function_sig := 'private.operation_execution_policy(text,integer)';
  src := pg_catalog.pg_get_functiondef(function_sig::regprocedure);
  if position($a$p_operation_type='inventory.opening_balance' and p_payload_version=2$a$ in src) = 0 then
    old_policy_fp := encode(extensions.digest(src, 'sha256'), 'hex');
    old_text := $a$    else jsonb_build_object('membershipProvenance','unchecked','dependencies','allow_wait','missingSession','await','gate',null)$a$;
    n := (length(src) - length(replace(src, old_text, ''))) / length(old_text);
    if n <> 1 then raise exception 'opening_cost_anchor_missing_or_ambiguous: execution policy (found %)', n using errcode='P0001'; end if;
    execute replace(src, old_text, $a$    when p_operation_type='inventory.opening_balance' and p_payload_version=2 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
$a$ || old_text);
    new_policy_fp := encode(extensions.digest(pg_catalog.pg_get_functiondef(function_sig::regprocedure), 'sha256'), 'hex');
    -- The policy is fingerprinted inside the capability assertion; re-pin it to the new definition.
    src := pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
    if position(old_policy_fp in src) = 0 then
      raise exception 'opening_cost_policy_fingerprint_pin_not_found' using errcode='P0001';
    end if;
    execute replace(src, old_policy_fp, new_policy_fp);
    revoke all on function private.assert_sprint13c_capabilities() from public, anon, authenticated, service_role;
  end if;
end
$cost_aware_opening$;

-- ---------------------------------------------------------------------------------------------------------
-- 3. Register payload version 2 (monotonic widening only; the registry guard allows nothing else)
-- ---------------------------------------------------------------------------------------------------------
update public.operation_types set max_payload_version = 2
  where code = 'inventory.opening_balance' and max_payload_version = 1;

commit;
