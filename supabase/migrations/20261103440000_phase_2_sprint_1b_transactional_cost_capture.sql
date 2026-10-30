begin;

-- Phase 2 / Sprint 1 / Batch 1B — transactional inventory cost capture.
--
-- Every authoritative inventory movement of an ACTIVATED shop is costed inside the transaction
-- that inserts it, by the AFTER INSERT trigger inventory_movements_cost_capture, verified per row by
-- inventory_movements_cost_verify and at commit by the deferred inventory_cost_entries_commit_check. A shop without a
-- private.inventory_costing_activations row behaves as before: the trigger only passes the shared
-- cost gate and returns. This migration creates no activation, approves no release and grants
-- nothing to an application role. Activation stays unreachable until a separately approved
-- release inserts a private.inventory_costing_release_approvals row.
--
-- Policies (contract luna.wac.bounded.v1; decision record PHASE_2_SPRINT_1B_TRANSACTIONAL_COST_CAPTURE.md):
--   * weighted-average cost over a known pool (quantity K, value V) and a separate unknown pool U;
--   * every issue depletes both pools pro rata (HALF_EVEN); an issue larger than the position is
--     rejected (CS001); no estimated cost is ever invented;
--   * receipts carry the purchase line's recorded cost by cumulative proportional share; a line
--     without a recorded cost, an opening balance and a count increase enter the unknown pool;
--   * sellable returns and correction restorations restore the original frozen snapshot cost by
--     cumulative share (never today's WAC); a source sold before activation restores as unknown;
--   * conversions conserve input cost: declared loss is split off explicitly and the remainder goes
--     to a single output; allocations that would need a basis no authoritative input provides fail
--     closed (CV001);
--   * rounding residuals are diagnostic rows only and never enter positions, reports or profit.
--
-- Lock hierarchy (decision record §4): operation claim → shop → session → command documents →
-- products FOR UPDATE in ascending id at the writer's first product access → cost gate (advisory:
-- shared for writers, exclusive for activation; a mutex only) → cost rows. The posting re-takes the
-- product row FOR UPDATE NOWAIT: a no-op for a conforming writer, an immediate error otherwise.
-- No caller-provided setting or lock is accepted as proof of anything.
--
-- SQLSTATEs: CS001 issue exceeds stock; CR001 restoration exceeds its source; CV001 conversion
-- allocation without an authoritative basis; CA001 activation refused; CA003 commit-time
-- completeness violation; 0A000 movement class without a costing contract.

create function private.cost_contract_version()
returns text language sql immutable set search_path=''
as $function$ select 'luna.wac.bounded.v1'::text $function$;

-- One row per movement class admitted by inventory_movements_movement_type_check.
create function private.cost_posting_policy(p_movement_type text)
returns table(direction text,operation_types text[],basis text)
language sql immutable set search_path=''
as $function$
  select v.direction,v.operation_types,v.basis from (values
    ('opening_balance','inflow',array['inventory.opening_balance'],'unknown_opening'),
    ('receipt','inflow',array['purchase.receive','purchase.record_emergency'],'purchase_line_cost_share'),
    ('sale','outflow',array['sale.create'],'pool_issue_with_sale_snapshot'),
    ('write_off','outflow',array['inventory.write_off'],'pool_issue_loss'),
    ('count_adjustment','signed',array['stock.reconciliation_decide'],'pool_issue_or_unknown_increase'),
    ('correction_restore','inflow',array['sale.correct'],'source_snapshot_restoration'),
    ('correction_replace','outflow',array['sale.correct'],'pool_issue_with_amendment_snapshot'),
    ('refund_restore','inflow',array['sale.refund.finalize','sale.refund.authorize'],'source_snapshot_restoration'),
    ('conversion_input','outflow',array['inventory.convert'],'pool_issue_with_declared_loss'),
    ('conversion_output','inflow',array['inventory.convert'],'conversion_net_input_allocation')
  ) v(movement_type,direction,operation_types,basis) where v.movement_type=p_movement_type
$function$;

-- The reviewed writers that insert inventory movements (data, not function source, so the
-- Sprint 13.2A credit catalog scan does not read writer names as credit consumers). Activation
-- refuses while any unregistered function inserts movements: a new writer must be reviewed first.
create table private.inventory_cost_registered_writers (
  writer_signature text primary key check(writer_signature ~ '^(public|private)\.[a-z0-9_]+\([a-z0-9_,]*\)$'),
  reviewed_in text not null check(reviewed_in ~ '^[0-9]{14}$')
);
insert into private.inventory_cost_registered_writers(writer_signature,reviewed_in) values
  ('public.create_sale(jsonb)','20261103440000'),('public.purchase_receive(jsonb)','20261103440000'),
  ('public.inventory_write_off(jsonb)','20261103440000'),('public.inventory_opening_balance(jsonb)','20261103440000'),
  ('public.inventory_convert(jsonb)','20261103440000'),('private.purchase_record_emergency_v1(jsonb)','20261103440000'),
  ('private.purchase_record_emergency_v2(jsonb)','20261103440000'),('public.stock_reconciliation_decide(jsonb)','20261103440000'),
  ('public.correct_sale(jsonb)','20261103440000'),('private.sale_refund_complete(uuid,uuid,uuid,text)','20261103440000');

-- The dedicated Owner operation that authorises an activation; no other operation type can. No
-- client command or execution policy is added: activation remains a controlled release step.
insert into public.operation_types(code,min_payload_version,max_payload_version) values ('inventory.costing.activate',1,1);

-- Deterministic HALF_EVEN integer division, identical to packages/domain costing-postings.ts.
create function private.cost_round_half_even(p_numerator numeric,p_denominator numeric)
returns numeric language plpgsql immutable set search_path=''
as $function$
declare q numeric; r numeric;
begin
  if p_denominator is null or p_numerator is null or p_denominator<=0 or p_numerator<0
     or p_numerator<>trunc(p_numerator) or p_denominator<>trunc(p_denominator) then
    raise exception 'cost rounding domain violation' using errcode='22003';
  end if;
  q:=div(p_numerator,p_denominator); r:=mod(p_numerator,p_denominator);
  if r*2>p_denominator or (r*2=p_denominator and mod(q,2)=1) then return q+1; end if;
  return q;
end;
$function$;

create function private.cost_assert_bounded(p_value numeric,p_maximum numeric,p_label text)
returns void language plpgsql immutable set search_path=''
as $function$
begin
  if p_value is null or p_value<0 or p_value<>trunc(p_value) or p_value>p_maximum then
    raise exception 'cost % outside the bounded contract',p_label using errcode='22003';
  end if;
end;
$function$;

-- Pro-rata issue of p_issue milli-units from a pool of p_costed milli (value p_value micro-minor)
-- plus p_uncosted milli of unknown cost. A complete depletion takes the exact remaining value.
create function private.cost_plan_issue(p_costed numeric,p_value numeric,p_uncosted numeric,p_issue numeric)
returns table(issue_costed numeric,issue_uncosted numeric,issue_value numeric,
  split_residual_numerator numeric,split_residual_denominator numeric,
  value_residual_numerator numeric,value_residual_denominator numeric)
language plpgsql immutable set search_path=''
as $function$
declare total numeric; k numeric; v numeric;
begin
  perform private.cost_assert_bounded(p_costed,999999999999,'costed quantity');
  perform private.cost_assert_bounded(p_uncosted,999999999999,'uncosted quantity');
  perform private.cost_assert_bounded(p_value,99999999999999999,'value');
  perform private.cost_assert_bounded(p_issue,999999999999,'issue quantity');
  total:=p_costed+p_uncosted;
  if total>999999999999 or p_issue=0 or (p_costed=0 and p_value<>0) then
    raise exception 'cost issue outside the bounded contract' using errcode='22003';
  end if;
  if p_issue>total then
    raise exception 'NEGATIVE_STOCK_REJECTED: issue of % milli exceeds the available % milli',p_issue,total using errcode='CS001';
  end if;
  k:=case when p_issue=total then p_costed else private.cost_round_half_even(p_issue*p_costed,total) end;
  v:=case when k=p_costed then p_value when k=0 then 0 else private.cost_round_half_even(p_value*k,p_costed) end;
  return query select trunc(k),trunc(p_issue-k),trunc(v),trunc(p_issue*p_costed-k*total),trunc(total),
    case when p_costed=0 then 0::numeric else trunc(p_value*k-v*p_costed) end,
    case when p_costed=0 then 1::numeric else trunc(p_costed) end;
end;
$function$;

-- Cumulative proportional share of an immutable source (a purchase line or a frozen cost snapshot)
-- of quantity Q, K of it costed with value V, after p_prior has already been taken. Shares are
-- differences of cumulative HALF_EVEN amounts, so taking the whole source conserves it exactly.
create function private.cost_plan_cumulative_share(p_source_quantity numeric,p_source_costed numeric,
  p_source_value numeric,p_prior numeric,p_quantity numeric)
returns table(share_costed numeric,share_uncosted numeric,share_value numeric,
  value_residual_numerator numeric,value_residual_denominator numeric)
language plpgsql immutable set search_path=''
as $function$
declare c1 numeric; k0 numeric; k1 numeric; v0 numeric; v1 numeric;
begin
  perform private.cost_assert_bounded(p_source_quantity,999999999999,'source quantity');
  perform private.cost_assert_bounded(p_source_costed,999999999999,'source costed quantity');
  perform private.cost_assert_bounded(p_source_value,99999999999999999,'source value');
  perform private.cost_assert_bounded(p_prior,999999999999,'prior share');
  perform private.cost_assert_bounded(p_quantity,999999999999,'share quantity');
  if p_source_quantity=0 or p_quantity=0 or p_source_costed>p_source_quantity
     or (p_source_costed=0 and p_source_value<>0) then
    raise exception 'cumulative share outside the bounded contract' using errcode='22003';
  end if;
  c1:=p_prior+p_quantity;
  if c1>p_source_quantity then
    raise exception 'SHARE_EXCEEDS_SOURCE: cumulative % milli exceeds the source quantity of % milli',c1,p_source_quantity
      using errcode='CR001';
  end if;
  k0:=case when p_prior=p_source_quantity then p_source_costed else private.cost_round_half_even(p_prior*p_source_costed,p_source_quantity) end;
  k1:=case when c1=p_source_quantity then p_source_costed else private.cost_round_half_even(c1*p_source_costed,p_source_quantity) end;
  v0:=case when k0=p_source_costed then p_source_value when k0=0 then 0 else private.cost_round_half_even(p_source_value*k0,p_source_costed) end;
  v1:=case when k1=p_source_costed then p_source_value when k1=0 then 0 else private.cost_round_half_even(p_source_value*k1,p_source_costed) end;
  return query select trunc(k1-k0),trunc(p_quantity-(k1-k0)),trunc(v1-v0),trunc(p_source_value*c1-v1*p_source_quantity),trunc(p_source_quantity);
end;
$function$;

-- Allocation of a conversion's net (post-loss) input to ONE output of p_output milli-units.
create function private.cost_plan_conversion_output(p_net_costed numeric,p_net_value numeric,
  p_net_uncosted numeric,p_output numeric)
returns table(output_costed numeric,output_uncosted numeric,output_value numeric,
  split_residual_numerator numeric,split_residual_denominator numeric)
language plpgsql immutable set search_path=''
as $function$
declare nq numeric; k numeric;
begin
  perform private.cost_assert_bounded(p_net_costed,999999999999,'net costed quantity');
  perform private.cost_assert_bounded(p_net_uncosted,999999999999,'net uncosted quantity');
  perform private.cost_assert_bounded(p_net_value,99999999999999999,'net value');
  perform private.cost_assert_bounded(p_output,999999999999,'output quantity');
  nq:=p_net_costed+p_net_uncosted;
  if p_output=0 or (p_net_costed=0 and p_net_value<>0) then
    raise exception 'conversion allocation outside the bounded contract' using errcode='22003';
  end if;
  if nq=0 then
    raise exception 'CONVERSION_NET_INPUT_ZERO: every input unit was declared lost' using errcode='CV001';
  end if;
  k:=case when p_net_uncosted=0 then p_output when p_net_costed=0 then 0 else private.cost_round_half_even(p_output*p_net_costed,nq) end;
  if (k>0)<>(p_net_costed>0) or (p_output-k>0)<>(p_net_uncosted>0) then
    raise exception 'CONVERSION_COVERAGE_UNREPRESENTABLE: an output of % milli cannot carry the input coverage',p_output
      using errcode='CV001';
  end if;
  return query select trunc(k),trunc(p_output-k),trunc(p_net_value),trunc(p_output*p_net_costed-k*nq),trunc(nq);
end;
$function$;

create function private.cost_gate_key(p_shop_id uuid)
returns bigint language sql immutable set search_path=''
as $function$ select pg_catalog.hashtextextended('rcss.cost.gate:'||p_shop_id::text,0) $function$;

-- Release approvals. Empty: this migration approves no contract for activation.
create table private.inventory_costing_release_approvals (
  calculation_contract_version text primary key
    check(calculation_contract_version ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  approval_reference text not null check(length(btrim(approval_reference)) between 1 and 200),
  approved_by text not null check(length(btrim(approved_by)) between 1 and 120),
  approved_at timestamptz not null default clock_timestamp()
);

-- Auditable opening declaration of the stock that exists when a shop is activated.
create table private.inventory_costing_opening_declarations (
  shop_id uuid not null,
  activation_id uuid not null,
  calculation_contract_version text not null,
  product_id uuid not null,
  product_kind public.product_kind not null default 'physical' check(product_kind='physical'),
  unit_code text not null,
  quantity_milli numeric not null check(quantity_milli>0 and quantity_milli=trunc(quantity_milli) and quantity_milli<=999999999999),
  cost_state text not null check(cost_state in ('KNOWN','UNKNOWN')),
  value_subminor numeric check(value_subminor is null or
    (value_subminor>=0 and value_subminor=trunc(value_subminor) and value_subminor<=99999999999999999)),
  evidence text not null check(length(btrim(evidence)) between 1 and 500),
  declared_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,product_id),
  check((cost_state='KNOWN')=(value_subminor is not null)),
  foreign key(shop_id,activation_id,calculation_contract_version)
    references private.inventory_costing_activations(shop_id,activation_id,calculation_contract_version) on delete restrict,
  foreign key(product_id,shop_id,product_kind,unit_code)
    references public.products(id,shop_id,kind,unit_code) on delete restrict,
  foreign key(declared_by) references auth.users(id) on delete restrict
);

-- Authorisation provenance of each activation: the inventory.costing.activate operation it consumed
-- (shop, session, Owner) and the release approval it relied on.
create table private.inventory_costing_activation_provenance (
  shop_id uuid not null,
  activation_id uuid not null,
  calculation_contract_version text not null,
  operation_id uuid not null,
  operation_type text not null check(operation_type='inventory.costing.activate'),
  shop_session_id uuid not null,
  actor_user_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,activation_id),
  unique(shop_id),
  unique(shop_id,operation_id),
  foreign key(shop_id,activation_id,calculation_contract_version)
    references private.inventory_costing_activations(shop_id,activation_id,calculation_contract_version) on delete restrict,
  foreign key(calculation_contract_version)
    references private.inventory_costing_release_approvals(calculation_contract_version) on delete restrict,
  foreign key(shop_id,operation_id,shop_session_id,actor_user_id)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  foreign key(operation_type) references public.operation_types(code) on delete restrict
);

-- Movement and selling-price provenance of every frozen sale cost snapshot (a Batch 1 snapshot
-- entry cannot carry its movement).
create table private.sale_cost_snapshot_sources (
  shop_id uuid not null,
  sale_line_id uuid not null,
  sale_id uuid not null,
  snapshot_entry_id uuid not null,
  movement_id uuid not null,
  movement_ledger_seq bigint not null,
  movement_entry_id uuid not null,
  unit_price_cents bigint not null,
  line_total_cents bigint not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,sale_line_id),
  unique(shop_id,snapshot_entry_id),
  unique(shop_id,movement_id),
  unique(shop_id,movement_entry_id),
  foreign key(shop_id,sale_line_id,sale_id) references public.sale_lines(shop_id,id,sale_id) on delete restrict,
  foreign key(shop_id,snapshot_entry_id) references private.inventory_cost_entries(shop_id,entry_id) on delete restrict,
  foreign key(shop_id,movement_entry_id) references private.inventory_cost_entries(shop_id,entry_id) on delete restrict,
  foreign key(shop_id,movement_id,movement_ledger_seq)
    references public.inventory_movements(shop_id,id,ledger_seq) on delete restrict
);

-- Frozen cost of every costed sale amendment line: reversed lines (restorations, sourced from the
-- original snapshot) and replacement lines (issues; the snapshot a later reversal restores from).
create table private.sale_amendment_cost_snapshots (
  shop_id uuid not null,
  amendment_line_id uuid not null,
  amendment_id uuid not null,
  sale_id uuid not null,
  line_role text not null check(line_role in ('reversed','replacement')),
  source_kind text not null check(source_kind in ('sale_snapshot','amendment_snapshot','none','issue')),
  source_sale_line_id uuid,
  source_amendment_line_id uuid,
  unsnapshotted_source_line_id uuid,
  movement_id uuid not null,
  movement_ledger_seq bigint not null,
  movement_entry_id uuid not null,
  activation_id uuid not null,
  calculation_contract_version text not null,
  product_id uuid not null,
  product_kind public.product_kind not null default 'physical' check(product_kind='physical'),
  unit_code text not null,
  cost_state text not null check(cost_state in ('KNOWN','UNKNOWN','PARTIAL')),
  quantity_milli numeric not null,
  costed_milli numeric not null,
  uncosted_milli numeric not null,
  value_subminor numeric,
  operation_id uuid not null,
  shop_session_id uuid not null,
  actor_user_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,amendment_line_id),
  unique(shop_id,movement_id),
  unique(shop_id,movement_entry_id),
  foreign key(shop_id,amendment_line_id,sale_id) references public.sale_amendment_lines(shop_id,id,sale_id) on delete restrict,
  foreign key(shop_id,amendment_id,sale_id) references public.sale_amendments(shop_id,id,sale_id) on delete restrict,
  foreign key(shop_id,source_sale_line_id,sale_id) references public.sale_lines(shop_id,id,sale_id) on delete restrict,
  foreign key(shop_id,source_amendment_line_id)
    references private.sale_amendment_cost_snapshots(shop_id,amendment_line_id) on delete restrict,
  foreign key(shop_id,movement_id,movement_ledger_seq) references public.inventory_movements(shop_id,id,ledger_seq) on delete restrict,
  foreign key(shop_id,movement_entry_id) references private.inventory_cost_entries(shop_id,entry_id) on delete restrict,
  foreign key(shop_id,activation_id,calculation_contract_version)
    references private.inventory_costing_activations(shop_id,activation_id,calculation_contract_version) on delete restrict,
  foreign key(product_id,shop_id,product_kind,unit_code) references public.products(id,shop_id,kind,unit_code) on delete restrict,
  foreign key(shop_id,operation_id,shop_session_id,actor_user_id)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  constraint sale_amendment_cost_snapshots_integer_ck check(
    quantity_milli>0 and quantity_milli=trunc(quantity_milli) and costed_milli>=0 and costed_milli=trunc(costed_milli)
    and uncosted_milli>=0 and uncosted_milli=trunc(uncosted_milli) and quantity_milli=costed_milli+uncosted_milli
    and (value_subminor is null or (value_subminor>=0 and value_subminor=trunc(value_subminor)))),
  constraint sale_amendment_cost_snapshots_state_ck check(
    (cost_state='KNOWN' and costed_milli>0 and uncosted_milli=0 and value_subminor is not null) or
    (cost_state='UNKNOWN' and costed_milli=0 and value_subminor is null) or
    (cost_state='PARTIAL' and costed_milli>0 and uncosted_milli>0 and value_subminor is not null)),
  constraint sale_amendment_cost_snapshots_source_ck check(
    (line_role='replacement' and source_kind='issue'
      and num_nonnulls(source_sale_line_id,source_amendment_line_id,unsnapshotted_source_line_id)=0) or
    (line_role='reversed' and source_kind='sale_snapshot' and source_sale_line_id is not null
      and num_nonnulls(source_amendment_line_id,unsnapshotted_source_line_id)=0) or
    (line_role='reversed' and source_kind='amendment_snapshot' and source_amendment_line_id is not null
      and num_nonnulls(source_sale_line_id,unsnapshotted_source_line_id)=0) or
    (line_role='reversed' and source_kind='none' and unsnapshotted_source_line_id is not null and cost_state='UNKNOWN'
      and num_nonnulls(source_sale_line_id,source_amendment_line_id)=0))
);
create index sale_amendment_cost_snapshots_sale_source_idx
  on private.sale_amendment_cost_snapshots(shop_id,source_sale_line_id) where source_sale_line_id is not null;
create index sale_amendment_cost_snapshots_amendment_source_idx
  on private.sale_amendment_cost_snapshots(shop_id,source_amendment_line_id) where source_amendment_line_id is not null;
create index sale_amendment_cost_snapshots_unsnapshotted_idx
  on private.sale_amendment_cost_snapshots(shop_id,unsnapshotted_source_line_id) where unsnapshotted_source_line_id is not null;

-- Explicit conversion loss: the declared-loss share of an input issue, which never reaches an output.
create table private.inventory_cost_conversion_losses (
  shop_id uuid not null,
  conversion_line_id uuid not null,
  conversion_id uuid not null,
  movement_entry_id uuid not null,
  loss_milli numeric not null check(loss_milli>0 and loss_milli=trunc(loss_milli)),
  costed_milli numeric not null check(costed_milli>=0 and costed_milli=trunc(costed_milli)),
  uncosted_milli numeric not null check(uncosted_milli>=0 and uncosted_milli=trunc(uncosted_milli)),
  value_subminor numeric not null check(value_subminor>=0 and value_subminor=trunc(value_subminor)),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,conversion_line_id),
  unique(shop_id,movement_entry_id),
  check(loss_milli=costed_milli+uncosted_milli and (costed_milli>0 or value_subminor=0)),
  foreign key(shop_id,conversion_line_id) references public.conversion_lines(shop_id,id) on delete restrict,
  foreign key(shop_id,conversion_id) references public.inventory_conversions(shop_id,id) on delete restrict,
  foreign key(shop_id,movement_entry_id) references private.inventory_cost_entries(shop_id,entry_id) on delete restrict
);

-- Signed diagnostic rounding residuals. Never read by positions, reports or profit.
create table private.inventory_cost_rounding_residuals (
  shop_id uuid not null,
  entry_id uuid not null,
  residual_kind text not null check(residual_kind in ('issue_quantity_split','issue_value','cumulative_share_value',
    'conversion_loss_quantity_split','conversion_loss_value','conversion_output_quantity_split')),
  residual_numerator numeric not null check(residual_numerator=trunc(residual_numerator) and residual_numerator<>0),
  residual_denominator numeric not null check(residual_denominator=trunc(residual_denominator) and residual_denominator>0),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,entry_id,residual_kind),
  foreign key(shop_id,entry_id) references private.inventory_cost_entries(shop_id,entry_id) on delete restrict
);

-- Immutability, TRUNCATE guards, forced RLS and Owner-only reads for every new cost relation.
create trigger inventory_costing_release_approvals_immutable before update or delete on private.inventory_costing_release_approvals
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger inventory_cost_registered_writers_immutable before update or delete on private.inventory_cost_registered_writers
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger inventory_costing_opening_declarations_immutable before update or delete on private.inventory_costing_opening_declarations
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger inventory_costing_activation_provenance_immutable before update or delete on private.inventory_costing_activation_provenance
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger sale_cost_snapshot_sources_immutable before update or delete on private.sale_cost_snapshot_sources
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger sale_amendment_cost_snapshots_immutable before update or delete on private.sale_amendment_cost_snapshots
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger inventory_cost_conversion_losses_immutable before update or delete on private.inventory_cost_conversion_losses
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger inventory_cost_rounding_residuals_immutable before update or delete on private.inventory_cost_rounding_residuals
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger inventory_costing_release_approvals_no_truncate before truncate on private.inventory_costing_release_approvals
  for each statement execute function private.reject_inventory_truncate();
create trigger inventory_cost_registered_writers_no_truncate before truncate on private.inventory_cost_registered_writers
  for each statement execute function private.reject_inventory_truncate();
create trigger inventory_costing_opening_declarations_no_truncate before truncate on private.inventory_costing_opening_declarations
  for each statement execute function private.reject_inventory_truncate();
create trigger inventory_costing_activation_provenance_no_truncate before truncate on private.inventory_costing_activation_provenance
  for each statement execute function private.reject_inventory_truncate();
create trigger sale_cost_snapshot_sources_no_truncate before truncate on private.sale_cost_snapshot_sources
  for each statement execute function private.reject_inventory_truncate();
create trigger sale_amendment_cost_snapshots_no_truncate before truncate on private.sale_amendment_cost_snapshots
  for each statement execute function private.reject_inventory_truncate();
create trigger inventory_cost_conversion_losses_no_truncate before truncate on private.inventory_cost_conversion_losses
  for each statement execute function private.reject_inventory_truncate();
create trigger inventory_cost_rounding_residuals_no_truncate before truncate on private.inventory_cost_rounding_residuals
  for each statement execute function private.reject_inventory_truncate();

alter table private.inventory_costing_release_approvals enable row level security;
alter table private.inventory_costing_release_approvals force row level security;
alter table private.inventory_cost_registered_writers enable row level security;
alter table private.inventory_cost_registered_writers force row level security;
alter table private.inventory_costing_opening_declarations enable row level security;
alter table private.inventory_costing_opening_declarations force row level security;
alter table private.inventory_costing_activation_provenance enable row level security;
alter table private.inventory_costing_activation_provenance force row level security;
alter table private.sale_cost_snapshot_sources enable row level security;
alter table private.sale_cost_snapshot_sources force row level security;
alter table private.sale_amendment_cost_snapshots enable row level security;
alter table private.sale_amendment_cost_snapshots force row level security;
alter table private.inventory_cost_conversion_losses enable row level security;
alter table private.inventory_cost_conversion_losses force row level security;
alter table private.inventory_cost_rounding_residuals enable row level security;
alter table private.inventory_cost_rounding_residuals force row level security;

create policy inventory_costing_opening_declarations_owner_read on private.inventory_costing_opening_declarations
  for select to authenticated using (exists(select 1 from public.shop_memberships m
    where m.shop_id=inventory_costing_opening_declarations.shop_id and m.user_id=(select auth.uid())
      and m.role='owner' and m.revoked_at is null));
create policy inventory_costing_activation_provenance_owner_read on private.inventory_costing_activation_provenance
  for select to authenticated using (exists(select 1 from public.shop_memberships m
    where m.shop_id=inventory_costing_activation_provenance.shop_id and m.user_id=(select auth.uid())
      and m.role='owner' and m.revoked_at is null));
create policy sale_cost_snapshot_sources_owner_read on private.sale_cost_snapshot_sources
  for select to authenticated using (exists(select 1 from public.shop_memberships m
    where m.shop_id=sale_cost_snapshot_sources.shop_id and m.user_id=(select auth.uid())
      and m.role='owner' and m.revoked_at is null));
create policy sale_amendment_cost_snapshots_owner_read on private.sale_amendment_cost_snapshots
  for select to authenticated using (exists(select 1 from public.shop_memberships m
    where m.shop_id=sale_amendment_cost_snapshots.shop_id and m.user_id=(select auth.uid())
      and m.role='owner' and m.revoked_at is null));
create policy inventory_cost_conversion_losses_owner_read on private.inventory_cost_conversion_losses
  for select to authenticated using (exists(select 1 from public.shop_memberships m
    where m.shop_id=inventory_cost_conversion_losses.shop_id and m.user_id=(select auth.uid())
      and m.role='owner' and m.revoked_at is null));
create policy inventory_cost_rounding_residuals_owner_read on private.inventory_cost_rounding_residuals
  for select to authenticated using (exists(select 1 from public.shop_memberships m
    where m.shop_id=inventory_cost_rounding_residuals.shop_id and m.user_id=(select auth.uid())
      and m.role='owner' and m.revoked_at is null));

revoke all on table private.inventory_costing_release_approvals,private.inventory_cost_registered_writers,private.inventory_costing_opening_declarations,
  private.inventory_costing_activation_provenance,
  private.sale_cost_snapshot_sources,private.sale_amendment_cost_snapshots,private.inventory_cost_conversion_losses,
  private.inventory_cost_rounding_residuals from public,anon,authenticated,service_role;
-- Reads only, scoped by forced RLS to active Owner memberships (as for the Batch 1 tables).
grant select on table private.inventory_costing_opening_declarations,private.inventory_costing_activation_provenance,
  private.sale_cost_snapshot_sources,
  private.sale_amendment_cost_snapshots,private.inventory_cost_conversion_losses,private.inventory_cost_rounding_residuals
  to authenticated;

-- Bounded position: opening declaration plus every movement and adjustment entry. Fails closed on
-- any value that is not an exact integer in milli-units / micro-minor units or leaves the bounds.
create function private.cost_position(p_shop_id uuid,p_product_id uuid)
returns table(costed_milli numeric,value_subminor numeric,uncosted_milli numeric)
language plpgsql volatile set search_path=''
as $function$
declare qk numeric; vk numeric; qu numeric; exact boolean;
begin
  select coalesce(sum(x.k),0),coalesce(sum(x.v),0),coalesce(sum(x.u),0),coalesce(bool_and(x.exact),true)
    into qk,vk,qu,exact
  from (
    select e.costed_quantity_numerator*1000/e.costed_quantity_denominator k,
           coalesce(e.value_minor_numerator*1000000/e.value_minor_denominator,0) v,
           e.uncosted_quantity_numerator*1000/e.uncosted_quantity_denominator u,
           mod(e.costed_quantity_numerator*1000,e.costed_quantity_denominator)=0
             and mod(e.uncosted_quantity_numerator*1000,e.uncosted_quantity_denominator)=0
             and (e.value_minor_numerator is null or mod(e.value_minor_numerator*1000000,e.value_minor_denominator)=0) exact
    from private.inventory_cost_entries e
    where e.shop_id=p_shop_id and e.product_id=p_product_id and e.entry_purpose in ('inventory_movement','cost_adjustment')
    union all
    select case when d.cost_state='KNOWN' then d.quantity_milli else 0 end,coalesce(d.value_subminor,0),
           case when d.cost_state='UNKNOWN' then d.quantity_milli else 0 end,true
    from private.inventory_costing_opening_declarations d where d.shop_id=p_shop_id and d.product_id=p_product_id
  ) x;
  if not exact or qk<0 or qu<0 or vk<0 or (qk=0 and vk<>0)
     or qk+qu>999999999999 or vk>99999999999999999 then
    raise exception 'cost position is not representable in the bounded contract' using errcode='22003';
  end if;
  return query select trunc(qk),trunc(vk),trunc(qu);
end;
$function$;

-- Shop inventory value for reporting: the bounded 22-digit aggregate with its explicit coverage.
create function private.cost_shop_inventory_value(p_shop_id uuid)
returns table(value_subminor numeric,costed_milli numeric,uncosted_milli numeric,coverage text)
language plpgsql volatile set search_path=''
as $function$
declare v numeric:=0; k numeric:=0; u numeric:=0; pos record; pid uuid;
begin
  for pid in select distinct x.product_id from (
      select e.product_id from private.inventory_cost_entries e where e.shop_id=p_shop_id and e.entry_purpose<>'sale_snapshot'
      union all select d.product_id from private.inventory_costing_opening_declarations d where d.shop_id=p_shop_id) x
  loop
    select * into pos from private.cost_position(p_shop_id,pid);
    v:=v+pos.value_subminor; k:=k+pos.costed_milli; u:=u+pos.uncosted_milli;
  end loop;
  if v>9999999999999999999999 then
    raise exception 'reporting aggregate outside the 22-digit bound' using errcode='22003';
  end if;
  return query select v,k,u,case when k=0 and u=0 then 'NO_STOCK' when u=0 then 'COMPLETE' when k=0 then 'UNKNOWN' else 'PARTIAL' end;
end;
$function$;

-- Activation readiness. Read-only; cost_activate_shop re-evaluates it under the activation locks.
create function private.cost_activation_preflight(p_shop_id uuid,p_contract text,p_declarations jsonb)
returns table(code text,product_id uuid,detail text)
language plpgsql volatile set search_path=''
as $function$
declare d jsonb; i integer:=0; r record; declared jsonb:='{}'::jsonb; pid uuid;
begin
  if not exists(select 1 from private.inventory_costing_release_approvals a where a.calculation_contract_version=p_contract) then
    code:='RELEASE_NOT_APPROVED'; product_id:=null; detail:=p_contract; return next;
  end if;
  if exists(select 1 from private.inventory_costing_activations a where a.shop_id=p_shop_id) then
    code:='ALREADY_ACTIVATED'; product_id:=null; detail:=null; return next;
  end if;
  if p_contract is distinct from private.cost_contract_version() then
    code:='UNSUPPORTED_CONTRACT_VERSION'; product_id:=null; detail:=p_contract; return next;
  end if;
  if not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='public.inventory_movements'::regclass
      and t.tgname='inventory_movements_cost_capture' and t.tgenabled in ('O','A') and t.tgtype=5
      and t.tgfoid='private.cost_capture_movement()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='public.inventory_movements'::regclass
      and t.tgname='inventory_movements_cost_verify' and t.tgenabled in ('O','A') and t.tgtype=5
      and t.tgfoid='private.cost_capture_verify()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.inventory_cost_entries'::regclass
      and t.tgname='inventory_cost_entries_commit_check' and t.tgenabled in ('O','A') and t.tgdeferrable
      and t.tginitdeferred and t.tgfoid='private.cost_capture_commit_check()'::regprocedure) then
    code:='CAPTURE_TRIGGER_MISSING'; product_id:=null; detail:=null; return next;
  end if;
  for r in select m[1] movement_type from pg_catalog.pg_constraint c,
      regexp_matches(pg_catalog.pg_get_constraintdef(c.oid),'''([a-z_]+)''','g') m
    where c.conrelid='public.inventory_movements'::regclass and c.conname='inventory_movements_movement_type_check' loop
    if not exists(select 1 from private.cost_posting_policy(r.movement_type)) then
      code:='WRITER_CONTRACT_INCOMPLETE'; product_id:=null; detail:='movement_type:'||r.movement_type; return next;
    end if;
  end loop;
  -- The search pattern is split so that this function's own source does not match it.
  for r in select p.oid::regprocedure::text sig from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname in ('public','private') and p.prosrc ilike '%insert into public.'||'inventory_movements%'
        and not exists(select 1 from private.inventory_cost_registered_writers w where w.writer_signature=p.oid::regprocedure::text) loop
    code:='WRITER_CONTRACT_INCOMPLETE'; product_id:=null; detail:='writer:'||r.sig; return next;
  end loop;

  if p_declarations is null or jsonb_typeof(p_declarations)<>'array' then
    code:='INVALID_DECLARATION'; product_id:=null; detail:='declarations must be an array'; return next;
  else
    for d in select x.value from jsonb_array_elements(p_declarations) x loop
      i:=i+1;
      if jsonb_typeof(d)<>'object'
         or not (d ?& array['productId','expectedQuantityThousandths','basis','evidence'])
         or (select count(*) from jsonb_object_keys(d))<>(case when d?'valueMinor' then 5 else 4 end)
         or jsonb_typeof(d->'productId')<>'string'
         or d->>'productId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or jsonb_typeof(d->'expectedQuantityThousandths')<>'string' or d->>'expectedQuantityThousandths' !~ '^[1-9][0-9]{0,11}$'
         or jsonb_typeof(d->'basis')<>'string' or d->>'basis' not in ('known','unknown')
         or (d->>'basis'='known')<>(d?'valueMinor')
         or (d?'valueMinor' and (jsonb_typeof(d->'valueMinor')<>'string' or d->>'valueMinor' !~ '^(0|[1-9][0-9]{0,10})$'))
         or jsonb_typeof(d->'evidence')<>'string' or length(btrim(d->>'evidence')) not between 1 and 500 then
        code:='INVALID_DECLARATION'; product_id:=null; detail:='index:'||i; return next;
        continue;
      end if;
      if declared ? (d->>'productId') then
        code:='DUPLICATE_DECLARATION'; product_id:=(d->>'productId')::uuid; detail:=null; return next;
        continue;
      end if;
      declared:=declared||jsonb_build_object(d->>'productId',d);
    end loop;
  end if;

  for r in select m.product_id pid,sum(m.quantity_delta)*1000 qty from public.inventory_movements m
      where m.shop_id=p_shop_id group by m.product_id having sum(m.quantity_delta)<>0 order by m.product_id loop
    if r.qty<0 then
      code:='NEGATIVE_HISTORICAL_STOCK'; product_id:=r.pid; detail:=r.qty::text; return next;
    elsif r.qty>999999999999 or r.qty<>trunc(r.qty) then
      code:='HISTORICAL_STOCK_OUT_OF_BOUNDS'; product_id:=r.pid; detail:=r.qty::text; return next;
    elsif not (declared ? r.pid::text) then
      code:='UNDECLARED_HISTORICAL_STOCK'; product_id:=r.pid; detail:=trunc(r.qty)::text; return next;
    elsif (declared->r.pid::text->>'expectedQuantityThousandths')::numeric<>r.qty then
      code:='DECLARATION_QUANTITY_MISMATCH'; product_id:=r.pid;
      detail:='declared '||(declared->r.pid::text->>'expectedQuantityThousandths')||' actual '||trunc(r.qty)::text; return next;
    end if;
  end loop;
  for pid in select k::uuid from jsonb_object_keys(declared) k loop
    if not exists(select 1 from public.products p where p.shop_id=p_shop_id and p.id=pid and p.kind='physical')
       or coalesce((select sum(m.quantity_delta) from public.inventory_movements m
         where m.shop_id=p_shop_id and m.product_id=pid),0)<=0 then
      code:='DECLARATION_WITHOUT_STOCK'; product_id:=pid; detail:=null; return next;
    end if;
  end loop;
end;
$function$;

-- Activation. No application role can execute it and it refuses until a release approval exists
-- for the contract. It consumes a dedicated inventory.costing.activate operation of an active Owner,
-- claimed for execution by private.begin_operation in this same transaction, whose payload is exactly
-- {calculationContractVersion, declarations}; the operation is accepted with the activation, so it
-- cannot be reused. Serialised against every writer through the lock hierarchy: operation claim →
-- session KEY SHARE → every product of the shop FOR UPDATE (ascending) → exclusive cost gate. A
-- writer holding the shared gate already holds its product locks, so it either finished before
-- activation locked its products or waits behind activation and then posts.
create function private.cost_activate_shop(p_shop_id uuid,p_operation_id uuid,p_contract text,p_declarations jsonb)
returns uuid language plpgsql set search_path=''
as $function$
declare op public.operations%rowtype; activation uuid:=gen_random_uuid(); refused text; d jsonb; product public.products%rowtype;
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
    raise exception 'cost activation requires an inventory.costing.activate operation of an active Owner of the shop, claimed in this transaction'
      using errcode='42501';
  end if;
  if (select pl.payload from public.operation_payloads pl where pl.shop_id=p_shop_id and pl.operation_id=p_operation_id)
     is distinct from jsonb_build_object('calculationContractVersion',p_contract,'declarations',p_declarations) then
    raise exception 'cost activation arguments differ from the activation operation payload' using errcode='42501';
  end if;
  perform 1 from public.shop_sessions s where s.id=op.shop_session_id and s.shop_id=p_shop_id for key share;
  if not found then
    raise exception 'cost activation operation session does not belong to the shop' using errcode='42501';
  end if;
  perform 1 from public.products p where p.shop_id=p_shop_id order by p.id for update;
  perform pg_catalog.pg_advisory_xact_lock(private.cost_gate_key(p_shop_id));
  -- Fresh statement after the exclusive gate: every movement that will not be costed is committed.
  select string_agg(f.code||coalesce(':'||f.product_id::text,'')||coalesce(':'||f.detail,''),'; ' order by f.code,f.product_id)
    into refused from private.cost_activation_preflight(p_shop_id,p_contract,p_declarations) f;
  if refused is not null then
    raise exception 'COSTING_ACTIVATION_REFUSED: %',refused using errcode='CA001';
  end if;
  insert into private.inventory_costing_activations(shop_id,activation_id,activated_at,activated_by,operation_id,
    shop_session_id,calculation_contract_version)
  values(p_shop_id,activation,clock_timestamp(),op.actor_user_id,op.operation_id,op.shop_session_id,p_contract);
  insert into private.inventory_costing_activation_provenance(shop_id,activation_id,calculation_contract_version,
    operation_id,operation_type,shop_session_id,actor_user_id)
  values(p_shop_id,activation,p_contract,op.operation_id,op.operation_type,op.shop_session_id,op.actor_user_id);
  for d in select x.value from jsonb_array_elements(p_declarations) x loop
    select p.* into product from public.products p where p.shop_id=p_shop_id and p.id=(d->>'productId')::uuid;
    insert into private.inventory_costing_opening_declarations(shop_id,activation_id,calculation_contract_version,
      product_id,product_kind,unit_code,quantity_milli,cost_state,value_subminor,evidence,declared_by)
    values(p_shop_id,activation,p_contract,product.id,product.kind,product.unit_code,
      (d->>'expectedQuantityThousandths')::numeric,case when d->>'basis'='known' then 'KNOWN' else 'UNKNOWN' end,
      case when d->>'basis'='known' then (d->>'valueMinor')::numeric*1000000 end,btrim(d->>'evidence'),op.actor_user_id);
  end loop;
  perform private.finish_operation(p_shop_id,p_operation_id,'accepted','costing_activated',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','costing_activation','id',activation::text))));
  return activation;
end;
$function$;

create function private.cost_record_residual(p_shop_id uuid,p_entry_id uuid,p_kind text,p_numerator numeric,p_denominator numeric)
returns void language plpgsql set search_path=''
as $function$
begin
  if p_numerator is not null and p_numerator<>0 then
    insert into private.inventory_cost_rounding_residuals(shop_id,entry_id,residual_kind,residual_numerator,residual_denominator)
    values(p_shop_id,p_entry_id,p_kind,p_numerator,p_denominator);
  end if;
end;
$function$;

-- Cost one authoritative movement of an activated shop. Called by the capture trigger inside the
-- inserting transaction; a repeated call for the same movement returns the original entry.
create function private.cost_post_movement(p_movement_id uuid)
returns uuid language plpgsql set search_path=''
as $function$
declare
  mv public.inventory_movements%rowtype; act private.inventory_costing_activations%rowtype; pol record; op_type text;
  existing uuid; pos record; plan record; q numeric; inflow boolean; entry uuid:=gen_random_uuid(); snapshot_entry uuid;
  k numeric:=0; u numeric:=0; v numeric:=0; state text;
  r1_kind text; r1_num numeric; r1_den numeric; r2_kind text; r2_num numeric; r2_den numeric;
  rl public.receipt_lines%rowtype; pl public.purchase_lines%rowtype; line_cost bigint; prior numeric;
  am public.sale_amendment_lines%rowtype; sl public.sale_lines%rowtype; src_kind text; src_q numeric; src_k numeric;
  src_v numeric; src_line uuid; snap private.inventory_cost_entries%rowtype; asnap private.sale_amendment_cost_snapshots%rowtype;
  cl public.conversion_lines%rowtype; payload jsonb; n_in integer; n_out integer; inp record;
  net_k numeric:=0; net_v numeric:=0; net_u numeric:=0; any_known boolean:=false; any_unknown boolean:=false; any_partial boolean:=false;
begin
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'cost posting requires READ COMMITTED' using errcode='25000';
  end if;
  select m.* into mv from public.inventory_movements m where m.id=p_movement_id;
  if not found then raise exception 'authoritative inventory movement not found' using errcode='23503'; end if;
  select a.* into act from private.inventory_costing_activations a where a.shop_id=mv.shop_id;
  if not found then raise exception 'costing is not activated for this shop' using errcode='55000'; end if;
  if act.calculation_contract_version<>private.cost_contract_version() then
    raise exception 'activation contract is not the bounded posting contract' using errcode='55000';
  end if;
  -- The writer already holds this row exclusively (first product access, protocol §4), so this is a
  -- no-op; a writer that does not fails here immediately instead of waiting or upgrading a lock.
  perform 1 from public.products p where p.shop_id=mv.shop_id and p.id=mv.product_id for update nowait;
  select e.entry_id into existing from private.inventory_cost_entries e
    where e.shop_id=mv.shop_id and e.movement_id=mv.id and e.entry_purpose='inventory_movement';
  if found then return existing; end if;

  select * into pol from private.cost_posting_policy(mv.movement_type);
  if not found then
    raise exception 'COST_POSTING_CONTRACT_MISSING: movement type %',mv.movement_type using errcode='0A000';
  end if;
  select o.operation_type into op_type from public.operations o where o.shop_id=mv.shop_id and o.operation_id=mv.operation_id;
  inflow:=mv.quantity_delta>0;
  if op_type is null or not (op_type=any(pol.operation_types))
     or (pol.direction='inflow' and not inflow) or (pol.direction='outflow' and inflow) then
    raise exception 'movement does not match its costing contract' using errcode='23514';
  end if;
  q:=abs(mv.quantity_delta)*1000;
  perform private.cost_assert_bounded(q,999999999999,'movement quantity');
  q:=trunc(q);
  -- A fresh statement after every lock: the authoritative pre-movement position.
  select * into pos from private.cost_position(mv.shop_id,mv.product_id);

  if not inflow then
    select * into plan from private.cost_plan_issue(pos.costed_milli,pos.value_subminor,pos.uncosted_milli,q);
    k:=plan.issue_costed; u:=plan.issue_uncosted; v:=plan.issue_value;
    r1_kind:='issue_quantity_split'; r1_num:=plan.split_residual_numerator; r1_den:=plan.split_residual_denominator;
    r2_kind:='issue_value'; r2_num:=plan.value_residual_numerator; r2_den:=plan.value_residual_denominator;
  elsif mv.movement_type='receipt' then
    select r.* into rl from public.receipt_lines r where r.shop_id=mv.shop_id and r.id=mv.receipt_line_id;
    select l.* into pl from public.purchase_lines l where l.shop_id=rl.shop_id and l.id=rl.purchase_line_id;
    if rl.id is null or pl.id is null or rl.product_id<>mv.product_id or rl.quantity*1000<>q then
      raise exception 'receipt movement does not match its receipt line' using errcode='23514';
    end if;
    select c.line_cost_cents into line_cost from public.purchase_line_costs c where c.shop_id=pl.shop_id and c.purchase_line_id=pl.id;
    if line_cost is null then
      u:=q;
    else
      select coalesce(sum(r.quantity),0)*1000 into prior from public.receipt_lines r
        where r.shop_id=rl.shop_id and r.purchase_line_id=pl.id and r.id<>rl.id;
      select * into plan from private.cost_plan_cumulative_share(pl.quantity*1000,pl.quantity*1000,line_cost::numeric*1000000,prior,q);
      k:=plan.share_costed; u:=plan.share_uncosted; v:=plan.share_value;
      r1_kind:='cumulative_share_value'; r1_num:=plan.value_residual_numerator; r1_den:=plan.value_residual_denominator;
    end if;
  elsif mv.movement_type in ('opening_balance','count_adjustment') then
    -- These writers carry no authoritative cost input: the quantity is classified unknown.
    u:=q;
  elsif mv.movement_type in ('refund_restore','correction_restore') then
    select l.* into am from public.sale_amendment_lines l where l.shop_id=mv.shop_id and l.id=mv.sale_amendment_line_id;
    if am.id is null or am.line_role<>'reversed' or am.product_id<>mv.product_id or am.quantity*1000<>q then
      raise exception 'restoration movement does not match its reversed amendment line' using errcode='23514';
    end if;
    if am.original_sale_line_id is not null then
      src_line:=am.original_sale_line_id;
      select s.* into sl from public.sale_lines s where s.shop_id=am.shop_id and s.id=src_line and s.sale_id=am.sale_id;
      src_q:=sl.quantity*1000;
      select e.* into snap from private.inventory_cost_entries e where e.shop_id=am.shop_id and e.entry_purpose='sale_snapshot'
        and e.sale_line_id=src_line and e.calculation_contract_version=act.calculation_contract_version;
      if snap.entry_id is not null then
        src_kind:='sale_snapshot';
        src_k:=snap.costed_quantity_numerator*1000/snap.costed_quantity_denominator;
        src_v:=coalesce(snap.value_minor_numerator*1000000/snap.value_minor_denominator,0);
      else src_kind:='none'; end if;
    else
      src_line:=am.original_amendment_line_id;
      select l.quantity*1000 into src_q from public.sale_amendment_lines l
        where l.shop_id=am.shop_id and l.id=src_line and l.sale_id=am.sale_id and l.line_role='replacement';
      select c.* into asnap from private.sale_amendment_cost_snapshots c where c.shop_id=am.shop_id and c.amendment_line_id=src_line;
      if asnap.amendment_line_id is not null then
        src_kind:='amendment_snapshot'; src_k:=asnap.costed_milli; src_v:=coalesce(asnap.value_subminor,0);
      else src_kind:='none'; end if;
    end if;
    select coalesce(sum(c.quantity_milli),0) into prior from private.sale_amendment_cost_snapshots c
      where c.shop_id=am.shop_id and c.line_role='reversed'
        and src_line in (c.source_sale_line_id,c.source_amendment_line_id,c.unsnapshotted_source_line_id);
    if src_q is null or prior+q>src_q then
      raise exception 'RESTORATION_EXCEEDS_ORIGINAL: % milli restored against a source of % milli',prior+q,src_q using errcode='CR001';
    end if;
    if src_kind='none' then
      u:=q;
    else
      select * into plan from private.cost_plan_cumulative_share(src_q,src_k,src_v,prior,q);
      k:=plan.share_costed; u:=plan.share_uncosted; v:=plan.share_value;
      r1_kind:='cumulative_share_value'; r1_num:=plan.value_residual_numerator; r1_den:=plan.value_residual_denominator;
    end if;
  elsif mv.movement_type='conversion_output' then
    select c.* into cl from public.conversion_lines c where c.shop_id=mv.shop_id and c.id=mv.conversion_line_id;
    if cl.id is null or cl.role<>'output' or cl.product_id<>mv.product_id or cl.quantity*1000<>q then
      raise exception 'conversion output movement does not match its conversion line' using errcode='23514';
    end if;
    select x.payload into payload from public.operation_payloads x where x.shop_id=mv.shop_id and x.operation_id=mv.operation_id;
    n_in:=jsonb_array_length(payload->'inputs'); n_out:=jsonb_array_length(payload->'outputs');
    if n_in is null or n_out is null or n_in<>(select count(*) from public.conversion_lines c
        join public.inventory_movements m on m.shop_id=c.shop_id and m.conversion_line_id=c.id
        join private.inventory_cost_entries e on e.shop_id=m.shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement'
        where c.shop_id=cl.shop_id and c.conversion_id=cl.conversion_id and c.role='input') then
      raise exception 'CONVERSION_INPUTS_UNCOSTED: every input must be costed before an output' using errcode='CV001';
    end if;
    for inp in select -e.costed_quantity_numerator*1000/e.costed_quantity_denominator-coalesce(x.costed_milli,0) nk,
          -coalesce(e.value_minor_numerator*1000000/e.value_minor_denominator,0)-coalesce(x.value_subminor,0) nv,
          -e.uncosted_quantity_numerator*1000/e.uncosted_quantity_denominator-coalesce(x.uncosted_milli,0) nu
        from public.conversion_lines c
        join public.inventory_movements m on m.shop_id=c.shop_id and m.conversion_line_id=c.id
        join private.inventory_cost_entries e on e.shop_id=m.shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement'
        left join private.inventory_cost_conversion_losses x on x.shop_id=c.shop_id and x.conversion_line_id=c.id
        where c.shop_id=cl.shop_id and c.conversion_id=cl.conversion_id and c.role='input' loop
      net_k:=net_k+inp.nk; net_v:=net_v+inp.nv; net_u:=net_u+inp.nu;
      if inp.nk>0 and inp.nu>0 then any_partial:=true; elsif inp.nk>0 then any_known:=true; elsif inp.nu>0 then any_unknown:=true; end if;
    end loop;
    if n_out>1 then
      if net_k<>0 or net_v<>0 then
        raise exception 'CONVERSION_MULTI_OUTPUT_ALLOCATION_BASIS_MISSING: known input cost cannot be split between outputs'
          using errcode='CV001';
      end if;
      select * into plan from private.cost_plan_conversion_output(0,0,net_u,q);
    elsif n_in>1 and (any_partial or (any_known and any_unknown)) then
      raise exception 'CONVERSION_MIXED_COVERAGE_ALLOCATION_BASIS_MISSING: inputs of mixed cost coverage' using errcode='CV001';
    else
      select * into plan from private.cost_plan_conversion_output(net_k,net_v,net_u,q);
    end if;
    k:=plan.output_costed; u:=plan.output_uncosted; v:=plan.output_value;
    r1_kind:='conversion_output_quantity_split'; r1_num:=plan.split_residual_numerator; r1_den:=plan.split_residual_denominator;
  else
    raise exception 'COST_POSTING_CONTRACT_MISSING: inflow class %',mv.movement_type using errcode='0A000';
  end if;

  state:=case when k>0 and u>0 then 'PARTIAL' when k>0 then 'KNOWN' else 'UNKNOWN' end;
  if inflow then
    perform private.cost_assert_bounded(pos.costed_milli+pos.uncosted_milli+q,999999999999,'position quantity');
    perform private.cost_assert_bounded(pos.value_subminor+v,99999999999999999,'position value');
  end if;
  insert into private.inventory_cost_entries(
    shop_id,entry_id,entry_purpose,activation_id,calculation_contract_version,product_id,product_kind,unit_code,cost_state,
    quantity_numerator,quantity_denominator,costed_quantity_numerator,costed_quantity_denominator,
    uncosted_quantity_numerator,uncosted_quantity_denominator,value_minor_numerator,value_minor_denominator,
    movement_id,movement_ledger_seq,source_kind,source_id,operation_id,shop_session_id,actor_user_id)
  values(
    mv.shop_id,entry,'inventory_movement',act.activation_id,act.calculation_contract_version,mv.product_id,mv.product_kind,
    mv.unit_code,state,
    case when inflow then q else -q end,1000,case when inflow then k else -k end,1000,case when inflow then u else -u end,1000,
    case when k>0 then case when inflow then v else -v end end,case when k>0 then 1000000 end,
    mv.id,mv.ledger_seq,'inventory_movement',mv.id,mv.operation_id,mv.shop_session_id,mv.actor_user_id);
  perform private.cost_record_residual(mv.shop_id,entry,r1_kind,r1_num,r1_den);
  perform private.cost_record_residual(mv.shop_id,entry,r2_kind,r2_num,r2_den);

  if mv.movement_type='sale' then
    select s.* into sl from public.sale_lines s where s.shop_id=mv.shop_id and s.id=mv.sale_line_id;
    snapshot_entry:=gen_random_uuid();
    insert into private.inventory_cost_entries(
      shop_id,entry_id,entry_purpose,activation_id,calculation_contract_version,product_id,product_kind,unit_code,cost_state,
      quantity_numerator,quantity_denominator,costed_quantity_numerator,costed_quantity_denominator,
      uncosted_quantity_numerator,uncosted_quantity_denominator,value_minor_numerator,value_minor_denominator,
      sale_line_id,source_kind,source_id,operation_id,shop_session_id,actor_user_id)
    values(
      mv.shop_id,snapshot_entry,'sale_snapshot',act.activation_id,act.calculation_contract_version,mv.product_id,mv.product_kind,
      mv.unit_code,state,q,1000,k,1000,u,1000,case when k>0 then v end,case when k>0 then 1000000 end,
      mv.sale_line_id,'sale_line',mv.sale_line_id,mv.operation_id,mv.shop_session_id,mv.actor_user_id);
    insert into private.sale_cost_snapshot_sources(shop_id,sale_line_id,sale_id,snapshot_entry_id,movement_id,movement_ledger_seq,
      movement_entry_id,unit_price_cents,line_total_cents)
    values(mv.shop_id,sl.id,sl.sale_id,snapshot_entry,mv.id,mv.ledger_seq,entry,sl.unit_price_cents,sl.line_total_cents);
  elsif mv.movement_type in ('correction_replace','refund_restore','correction_restore') then
    if mv.movement_type='correction_replace' then
      select l.* into am from public.sale_amendment_lines l where l.shop_id=mv.shop_id and l.id=mv.sale_amendment_line_id;
      if am.id is null or am.line_role<>'replacement' or am.product_id<>mv.product_id or am.quantity*1000<>q then
        raise exception 'replacement movement does not match its replacement amendment line' using errcode='23514';
      end if;
      src_kind:='issue'; src_line:=null;
    end if;
    insert into private.sale_amendment_cost_snapshots(shop_id,amendment_line_id,amendment_id,sale_id,line_role,source_kind,
      source_sale_line_id,source_amendment_line_id,unsnapshotted_source_line_id,movement_id,movement_ledger_seq,movement_entry_id,
      activation_id,calculation_contract_version,product_id,product_kind,unit_code,cost_state,quantity_milli,costed_milli,
      uncosted_milli,value_subminor,operation_id,shop_session_id,actor_user_id)
    values(mv.shop_id,am.id,am.amendment_id,am.sale_id,am.line_role,src_kind,
      case when src_kind='sale_snapshot' then src_line end,case when src_kind='amendment_snapshot' then src_line end,
      case when src_kind='none' then src_line end,mv.id,mv.ledger_seq,entry,act.activation_id,act.calculation_contract_version,
      mv.product_id,mv.product_kind,mv.unit_code,state,q,k,u,case when k>0 then v end,mv.operation_id,mv.shop_session_id,mv.actor_user_id);
  elsif mv.movement_type='conversion_input' then
    select c.* into cl from public.conversion_lines c where c.shop_id=mv.shop_id and c.id=mv.conversion_line_id;
    if cl.id is null or cl.role<>'input' or cl.product_id<>mv.product_id or cl.quantity*1000<>q then
      raise exception 'conversion input movement does not match its conversion line' using errcode='23514';
    end if;
    if cl.declared_loss>0 then
      select * into plan from private.cost_plan_issue(k,v,u,trunc(cl.declared_loss*1000));
      insert into private.inventory_cost_conversion_losses(shop_id,conversion_line_id,conversion_id,movement_entry_id,
        loss_milli,costed_milli,uncosted_milli,value_subminor)
      values(mv.shop_id,cl.id,cl.conversion_id,entry,trunc(cl.declared_loss*1000),plan.issue_costed,plan.issue_uncosted,plan.issue_value);
      perform private.cost_record_residual(mv.shop_id,entry,'conversion_loss_quantity_split',
        plan.split_residual_numerator,plan.split_residual_denominator);
      perform private.cost_record_residual(mv.shop_id,entry,'conversion_loss_value',
        plan.value_residual_numerator,plan.value_residual_denominator);
    end if;
  end if;
  return entry;
end;
$function$;

-- Capture trigger: every movement insert passes the shared cost gate (serialising it against an
-- activation); a movement of an activated shop is costed in the same statement.
create function private.cost_capture_movement()
returns trigger language plpgsql set search_path=''
as $function$
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(private.cost_gate_key(new.shop_id));
  -- Separate statement after the gate: an activation committed while this waited is visible.
  if exists(select 1 from private.inventory_costing_activations a where a.shop_id=new.shop_id) then
    perform private.cost_post_movement(new.id);
  end if;
  return null;
end;
$function$;

-- Per-movement verification, immediately after capture (trigger names sort capture before verify,
-- so each row is verified right after it is costed): an activated shop's movement must carry exactly
-- one entry and its mandatory snapshot or loss record. Fails if capture was bypassed or disabled.
create function private.cost_capture_verify()
returns trigger language plpgsql set search_path=''
as $function$
declare act private.inventory_costing_activations%rowtype; e private.inventory_cost_entries%rowtype; cl public.conversion_lines%rowtype;
begin
  select a.* into act from private.inventory_costing_activations a where a.shop_id=new.shop_id;
  if not found then return null; end if;
  select x.* into e from private.inventory_cost_entries x
    where x.shop_id=new.shop_id and x.movement_id=new.id and x.entry_purpose='inventory_movement';
  if not found then
    -- Only a movement inserted earlier in the activating transaction itself predates the activation;
    -- the opening declaration covers it.
    if new.recorded_at<act.activated_at then return null; end if;
    raise exception 'COSTING_INCOMPLETE: movement % of an activated shop has no cost entry',new.id using errcode='CA003';
  end if;
  if new.movement_type='sale' and not exists(select 1 from private.sale_cost_snapshot_sources s
      join private.inventory_cost_entries x on x.shop_id=s.shop_id and x.entry_id=s.snapshot_entry_id and x.entry_purpose='sale_snapshot'
      where s.shop_id=new.shop_id and s.movement_id=new.id and s.sale_line_id=new.sale_line_id and s.movement_entry_id=e.entry_id) then
    raise exception 'COSTING_INCOMPLETE: sale movement % has no frozen cost snapshot',new.id using errcode='CA003';
  end if;
  if new.movement_type in ('refund_restore','correction_restore','correction_replace') and not exists(
      select 1 from private.sale_amendment_cost_snapshots s where s.shop_id=new.shop_id and s.movement_id=new.id
        and s.amendment_line_id=new.sale_amendment_line_id and s.movement_entry_id=e.entry_id) then
    raise exception 'COSTING_INCOMPLETE: amendment movement % has no amendment cost snapshot',new.id using errcode='CA003';
  end if;
  if new.movement_type='conversion_input' then
    select c.* into cl from public.conversion_lines c where c.shop_id=new.shop_id and c.id=new.conversion_line_id;
    if cl.declared_loss>0 and not exists(select 1 from private.inventory_cost_conversion_losses x
        where x.shop_id=cl.shop_id and x.conversion_line_id=cl.id and x.movement_entry_id=e.entry_id) then
      raise exception 'COSTING_INCOMPLETE: conversion input % has no explicit loss entry',new.id using errcode='CA003';
    end if;
  end if;
  return null;
end;
$function$;

-- Commit-time invariants for every bounded-contract movement entry (queued only for activated
-- shops, so unactivated shops carry no pending trigger events): the conversion conserves value
-- and has no uncosted line, and the product's cost position equals authoritative stock.
-- SECURITY DEFINER because deferred triggers fire as the session role, outside the writer.
create function private.cost_capture_commit_check()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare mv public.inventory_movements%rowtype; pos record; stock numeric; cl public.conversion_lines%rowtype;
  in_v numeric; out_v numeric; loss_v numeric;
begin
  select m.* into mv from public.inventory_movements m where m.shop_id=new.shop_id and m.id=new.movement_id;
  if mv.movement_type in ('conversion_input','conversion_output') then
    select c.* into cl from public.conversion_lines c where c.shop_id=mv.shop_id and c.id=mv.conversion_line_id;
    if exists(select 1 from public.conversion_lines c where c.shop_id=cl.shop_id and c.conversion_id=cl.conversion_id
        and not exists(select 1 from public.inventory_movements m join private.inventory_cost_entries x
          on x.shop_id=m.shop_id and x.movement_id=m.id and x.entry_purpose='inventory_movement'
          where m.shop_id=c.shop_id and m.conversion_line_id=c.id)) then
      raise exception 'COSTING_INCOMPLETE: conversion % has an uncosted line',cl.conversion_id using errcode='CA003';
    end if;
    select coalesce(sum(case when c.role='input' then -coalesce(x.value_minor_numerator*1000000/x.value_minor_denominator,0) end),0),
           coalesce(sum(case when c.role='output' then coalesce(x.value_minor_numerator*1000000/x.value_minor_denominator,0) end),0)
      into in_v,out_v
    from public.conversion_lines c join public.inventory_movements m on m.shop_id=c.shop_id and m.conversion_line_id=c.id
    join private.inventory_cost_entries x on x.shop_id=m.shop_id and x.movement_id=m.id and x.entry_purpose='inventory_movement'
    where c.shop_id=cl.shop_id and c.conversion_id=cl.conversion_id;
    select coalesce(sum(x.value_subminor),0) into loss_v from private.inventory_cost_conversion_losses x
      where x.shop_id=cl.shop_id and x.conversion_id=cl.conversion_id;
    if in_v<>out_v+loss_v then
      raise exception 'COSTING_INCOMPLETE: conversion % does not conserve value (in %, out %, loss %)',cl.conversion_id,in_v,out_v,loss_v
        using errcode='CA003';
    end if;
  end if;
  select * into pos from private.cost_position(new.shop_id,new.product_id);
  select coalesce(sum(m.quantity_delta),0)*1000 into stock from public.inventory_movements m
    where m.shop_id=new.shop_id and m.product_id=new.product_id;
  if pos.costed_milli+pos.uncosted_milli<>stock then
    raise exception 'COSTING_INCOMPLETE: cost position % milli diverges from authoritative stock % milli for product %',
      pos.costed_milli+pos.uncosted_milli,stock,new.product_id using errcode='CA003';
  end if;
  return null;
end;
$function$;

create trigger inventory_movements_cost_capture
  after insert on public.inventory_movements
  for each row execute function private.cost_capture_movement();
create trigger inventory_movements_cost_verify
  after insert on public.inventory_movements
  for each row execute function private.cost_capture_verify();
create constraint trigger inventory_cost_entries_commit_check
  after insert on private.inventory_cost_entries deferrable initially deferred
  for each row when (new.entry_purpose='inventory_movement' and new.calculation_contract_version='luna.wac.bounded.v1')
  execute function private.cost_capture_commit_check();

-- Diagnostic: movements of an activated shop without a cost entry (empty while the capture
-- trigger is enabled; pre-activation stock is represented by the opening declaration).
create function private.cost_unposted_movements(p_shop_id uuid)
returns table(movement_id uuid) language sql stable set search_path=''
as $function$
  select m.id from public.inventory_movements m
  join private.inventory_costing_activations a on a.shop_id=m.shop_id
  where m.shop_id=p_shop_id and m.recorded_at>a.activated_at
    and not exists(select 1 from private.inventory_cost_entries e
      where e.shop_id=m.shop_id and e.movement_id=m.id and e.entry_purpose='inventory_movement')
$function$;

revoke all on function
  private.cost_contract_version(),private.cost_posting_policy(text),
  private.cost_round_half_even(numeric,numeric),private.cost_assert_bounded(numeric,numeric,text),
  private.cost_plan_issue(numeric,numeric,numeric,numeric),
  private.cost_plan_cumulative_share(numeric,numeric,numeric,numeric,numeric),
  private.cost_plan_conversion_output(numeric,numeric,numeric,numeric),private.cost_gate_key(uuid),
  private.cost_position(uuid,uuid),private.cost_shop_inventory_value(uuid),
  private.cost_activation_preflight(uuid,text,jsonb),private.cost_activate_shop(uuid,uuid,text,jsonb),
  private.cost_record_residual(uuid,uuid,text,numeric,numeric),private.cost_post_movement(uuid),
  private.cost_capture_movement(),private.cost_capture_verify(),private.cost_capture_commit_check(),private.cost_unposted_movements(uuid)
  from public,anon,authenticated,service_role;

-- Writer lock amendments. sale.create and inventory.write_off were the only writers whose first
-- product access was FOR SHARE; both now take the same rows FOR UPDATE in the same ascending order,
-- which removes every share-to-exclusive upgrade. Each body is otherwise identical to its live
-- definition (pg_get_functiondef after 20261103430000; last defined in 20261102060000 and
-- 20261028010000 respectively). CREATE OR REPLACE preserves owner and ACLs.
CREATE OR REPLACE FUNCTION public.create_sale(p_envelope jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_variable
declare started jsonb; parsed jsonb; payload jsonb; line jsonb; payment jsonb; product_row public.products; price_row public.product_prices;
 operation_row public.operations; session_row public.shop_sessions; shop uuid; op_id uuid; actor uuid; sale_id uuid; line_id uuid; product_id uuid; price_id uuid;
 mode_text text; qty_thousandths numeric; qty numeric; unit_price numeric; line_total numeric; total_value numeric:=0; payment_total numeric:=0;
 expected numeric; cash_basis record; current_cash numeric; proposed_movement_net numeric; cash_amount numeric; projected_cash numeric;
 line_no integer:=0; lines jsonb:='[]'::jsonb; line_data jsonb; constraint_name text; customer_id uuid; credit_amount numeric:=0; credit_limit bigint; outstanding numeric; issue_date date; operation_instant timestamptz; obligation_id uuid; next_seq bigint; actor_membership uuid; credit_state record;
begin
 started:=private.begin_operation(p_envelope,'sale.create'); if started->>'kind'<>'execute' then return started; end if;
 op_id:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope); shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid();
 select * into operation_row from public.operations o where o.shop_id=shop and o.operation_id=op_id;
 if operation_row.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.sale_result(shop,op_id,'rejected','not_authorized'); end if;
 if operation_row.payload_version=1 then return private.sale_result(shop,op_id,'needs_attention','payment_allocation_required'); end if;
 if operation_row.payload_version=3 then payload:=private.parse_sale_payload_v3(parsed->'payload'); else payload:=private.parse_sale_payload_v2(parsed->'payload'); end if; if payload is null then return private.sale_result(shop,op_id,'rejected','invalid_payload'); end if;
 sale_id:=(payload->>'saleId')::uuid;
 if operation_row.payload_version=3 and exists(select 1 from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='credit') then
  -- Shop policy writes take the shop lock first; use the same order before session validation.
  perform 1 from public.shops s where s.id=shop for share;
 end if;
 if exists(select 1 from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='cash') then
  select * into session_row from public.shop_sessions s where s.id=operation_row.shop_session_id and s.shop_id=shop for update;
 else
  select * into session_row from public.shop_sessions s where s.id=operation_row.shop_session_id and s.shop_id=shop for share;
 end if;
 if not found then return private.sale_result(shop,op_id,'awaiting_dependencies','session_unresolved'); end if;
 if session_row.state<>'active' then return private.sale_result(shop,op_id,'needs_attention','session_not_active'); end if;
 if operation_row.payload_version=3 then
  select coalesce(sum((x.value->>'amountCents')::numeric),0) into credit_amount from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='credit';
  if credit_amount>0 then
   customer_id:=(payload->>'customerId')::uuid;
   if not exists(select 1 from public.customers c where c.shop_id=shop and c.id=customer_id) then return private.sale_result(shop,op_id,'rejected','customer_unavailable'); end if;
   if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'credit_write_isolation_unsupported' using errcode='P0001'; end if;
   perform private.customer_credit_lock(shop,customer_id);
   operation_instant:=clock_timestamp();
   select * into credit_state from private.customer_credit_state(shop,customer_id,private.johannesburg_date(operation_instant));
   credit_limit:=credit_state.effective_limit_cents::bigint;
   outstanding:=credit_state.outstanding_cents;
   if credit_limit is null then return private.sale_result(shop,op_id,'rejected','credit_policy_unconfigured'); end if;

   if credit_state.ban_active then return private.sale_result(shop,op_id,'rejected','credit_ban_active'); end if;
   if credit_state.has_unpaid_overdue then return private.sale_result(shop,op_id,'rejected','credit_overdue_outstanding'); end if;
   if outstanding+credit_amount>9223372036854775807::numeric then return private.sale_result(shop,op_id,'rejected','credit_balance_out_of_range'); end if;
   if credit_limit=0 or outstanding+credit_amount>credit_limit::numeric then return private.sale_result(shop,op_id,'rejected','credit_limit_exceeded'); end if;
   issue_date:=private.johannesburg_date(operation_instant);
  end if;
 end if;
 for product_id in select distinct (x.value->>'productId')::uuid from jsonb_array_elements(payload->'lines') x(value) order by (x.value->>'productId')::uuid loop
  perform 1 from public.products p where p.shop_id=shop and p.id=product_id for update;
 end loop;
 if exists(select 1 from public.sales s where s.shop_id=shop and s.id=sale_id) then return private.sale_result(shop,op_id,'rejected','sale_id_conflict'); end if;
 if exists(select 1 from public.sale_lines sl join jsonb_array_elements(payload->'lines') x(value) on sl.id=(x.value->>'lineId')::uuid where sl.shop_id=shop) then return private.sale_result(shop,op_id,'rejected','line_id_conflict'); end if;
 for line in select x.value from jsonb_array_elements(payload->'lines') with ordinality x(value,ord) order by x.ord loop
  line_no:=line_no+1; line_id:=(line->>'lineId')::uuid; product_id:=(line->>'productId')::uuid; mode_text:=line->>'pricingMode';
  select * into product_row from public.products p where p.shop_id=shop and p.id=product_id;
  if not found then return private.sale_result(shop,op_id,'rejected','product_not_found'); end if;
  if product_row.pricing_mode='not_for_sale' then return private.sale_result(shop,op_id,'rejected','product_not_sellable'); end if;
  if product_row.pricing_mode::text<>mode_text then return private.sale_result(shop,op_id,'rejected','line_pricing_mode_mismatch'); end if;
  if not product_row.is_active then return private.sale_result(shop,op_id,'needs_attention','product_inactive'); end if;
  qty_thousandths:=(line->>'quantityThousandths')::numeric; qty:=qty_thousandths/1000;
  if qty_thousandths%power(10::numeric,3-(select u.max_decimals from public.units u where u.code=product_row.unit_code))<>0 then return private.sale_result(shop,op_id,'rejected','quantity_invalid_for_unit'); end if;
   if private.physical_products_uninitialized(shop,array[product_id]) then return private.sale_result(shop,op_id,'rejected','inventory_not_initialized'); end if;
  if mode_text='fixed' then
   price_id:=(line->>'priceId')::uuid; select * into price_row from public.product_prices pp where pp.id=price_id and pp.product_id=product_id and pp.shop_id=shop for share;
   if not found then return private.sale_result(shop,op_id,'rejected','price_reference_invalid'); end if;
   if price_row.superseded_at is not null then return private.sale_result(shop,op_id,'needs_attention','price_superseded'); end if;
   unit_price:=price_row.price_cents::numeric; line_total:=floor((qty_thousandths*unit_price+500)/1000);
   if line_total<1 then return private.sale_result(shop,op_id,'rejected','line_amount_invalid'); end if;
   if line_total>9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
   expected:=(line->>'expectedLineTotalCents')::numeric; if expected<>line_total then return private.sale_result(shop,op_id,'needs_attention','line_total_mismatch'); end if;
  else unit_price:=(line->>'unitPriceCents')::numeric; line_total:=unit_price; price_id:=null; end if;
  total_value:=total_value+line_total; if total_value>9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
  lines:=lines||jsonb_build_array(jsonb_build_object('id',line_id,'line_number',line_no,'product_id',product_id,'product_name',product_row.name,'product_kind',product_row.kind,'unit_code',product_row.unit_code,'pricing_mode',product_row.pricing_mode,'quantity',case when mode_text='entered_at_sale' then 1 else qty end,'unit_price_cents',unit_price,'line_total_cents',line_total,'product_price_id',price_id));
 end loop;
 constraint_name:=private.digital_sale_rejection(shop,op_id,total_value,lines);
 if constraint_name is not null then return private.sale_result(shop,op_id,'rejected',constraint_name); end if;
 for payment in select x.value from jsonb_array_elements(payload->'payments') x(value) loop payment_total:=payment_total+(payment->>'amountCents')::numeric; end loop;
 if payment_total<>total_value then return private.sale_result(shop,op_id,'rejected','payment_total_mismatch'); end if;
 select coalesce(sum((x.value->>'amountCents')::numeric),0) into cash_amount from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='cash';
 if cash_amount>0 then
  select * into cash_basis from private.cash_session_basis(shop,operation_row.shop_session_id);
  -- Separate statement after the conditional session lock gets a fresh ledger snapshot.
  select coalesce(sum(m.delta_cents::numeric),0) into current_cash from public.cash_movements m where m.shop_id=shop and m.shop_session_id=operation_row.shop_session_id;
  proposed_movement_net:=current_cash+cash_amount;
  projected_cash:=coalesce(cash_basis.basis_cents::numeric,0)+proposed_movement_net;
  if not private.cash_movement_net_in_bigint_range(current_cash,proposed_movement_net)
    or projected_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then
   return private.sale_result(shop,op_id,'rejected','amount_out_of_range');
  end if;
 end if;
 perform set_config('avyl.sale_write',shop::text||':'||op_id::text,true); perform set_config('avyl.inventory_write',shop::text||':'||op_id::text,true); perform set_config('avyl.cash_write',shop::text||':'||op_id::text,true);
 begin
  insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents,credit_customer_id) values(sale_id,shop,op_id,operation_row.shop_session_id,actor,total_value::bigint,case when credit_amount>0 then customer_id else null end);
  insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
   select (x->>'id')::uuid,shop,sale_id,(x->>'line_number')::smallint,(x->>'product_id')::uuid,x->>'product_name',(x->>'product_kind')::public.product_kind,x->>'unit_code',(x->>'pricing_mode')::public.pricing_mode,(x->>'quantity')::numeric,(x->>'unit_price_cents')::bigint,(x->>'line_total_cents')::bigint,nullif(x->>'product_price_id','')::uuid from jsonb_array_elements(lines) x;
  insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id)
   select sl.shop_id,sl.product_id,sl.product_kind,sl.unit_code,-sl.quantity,'sale',sl.id,op_id,operation_row.shop_session_id,actor from public.sale_lines sl where sl.shop_id=shop and sl.sale_id=sale_id and sl.product_kind='physical';
  insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id)
   select (x.value->>'paymentId')::uuid,shop,sale_id,x.value->>'method',(x.value->>'amountCents')::bigint,case when x.value->>'method'='card' then true else null end,op_id,operation_row.shop_session_id,actor from jsonb_array_elements(payload->'payments') x(value);
  if operation_row.payload_version=3 and credit_amount>0 then
   select coalesce(max(o.ledger_seq),0)+1 into next_seq from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer_id;
   obligation_id:=gen_random_uuid();
   select m.id into actor_membership from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null limit 1;
   perform set_config('avyl.sale_credit_write',shop::text||':'||customer_id::text||':'||sale_id::text,true);
   insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,sale_id,operation_id,effective_limit_cents_applied,outstanding_before_cents,recorded_by,recorded_membership_id)
   values(obligation_id,shop,customer_id,next_seq,'sale','sale_issue',credit_amount::bigint,issue_date,issue_date+90,sale_id,op_id,credit_limit,outstanding::bigint,actor,actor_membership);
  end if;
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
   select p.shop_id,p.operation_id,p.shop_session_id,p.actor_user_id,'cash_sale',p.amount_cents,'in',p.id from public.sale_payments p where p.shop_id=shop and p.sale_id=sale_id and p.method='cash';
 exception when unique_violation then get stacked diagnostics constraint_name=constraint_name;
  if constraint_name='sales_pkey' then return private.sale_result(shop,op_id,'rejected','sale_id_conflict');
  elsif constraint_name='sale_lines_pkey' then return private.sale_result(shop,op_id,'rejected','line_id_conflict');
  elsif constraint_name='sale_payments_pkey' then return private.sale_result(shop,op_id,'rejected','payment_id_conflict'); else raise; end if;
 end;
 return private.sale_result(shop,op_id,'accepted','sale_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','sale','id',sale_id))));
end $function$;

CREATE OR REPLACE FUNCTION public.inventory_write_off(p_envelope jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; wid uuid; actor uuid; product public.products; status text; ids uuid[]; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'inventory.write_off'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role<>'owner' then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if; p:=env->'payload';
 if not private.inventory_payload_valid(p,'inventory.write_off') or jsonb_typeof(p->'writeOffId')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 wid:=(p->>'writeOffId')::uuid; status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value); perform private.inventory_lock_products(shop,ids,'update');
 if private.physical_products_uninitialized(shop,ids) then return private.inventory_result(shop,oid,'rejected','inventory_not_initialized'); end if;
 for item in select value from jsonb_array_elements(p->'lines') loop
  if (select count(*) from jsonb_object_keys(item))<>4 or not(item?'lineId' and item?'productId' and item?'quantityThousandths' and item?'reasonCode') or item->>'reasonCode' not in ('damaged','expired','lost') then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
  select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid; if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 if exists(select 1 from public.stock_write_offs where shop_id=shop and id=wid) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.stock_write_offs(id,shop_id,operation_id,shop_session_id,actor_user_id) values(wid,shop,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
   insert into public.stock_write_off_lines(id,shop_id,write_off_id,product_id,unit_code,quantity,reason_code) values((item->>'lineId')::uuid,shop,wid,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000,item->>'reasonCode');
   insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,write_off_line_id,operation_id,shop_session_id,actor_user_id) values(shop,product.id,product.unit_code,-(item->>'quantityThousandths')::numeric/1000,'write_off',(item->>'lineId')::uuid,oid,op.shop_session_id,actor);
  end loop;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name in ('stock_write_offs_pkey','stock_write_off_lines_pkey','inventory_movement_write_off_source_uidx') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); else raise; end if; end;
 return private.inventory_result(shop,oid,'accepted','write_off_recorded','write_off',wid);
end; $function$;

-- The Sprint 13.2A capability assertion pins create_sale's definition fingerprint. Re-pin it to the
-- amended definition with the established anchored-replacement pattern (20261103150000), then run
-- the assertion so a drifted anchor or any other capability failure aborts this migration.
do $cost_capture_create_sale_repin$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:='(''public.create_sale(jsonb)'',''42d9d5fa683e553361417fc586b3ffbd1770d0ed8e3777d5a256f284e9482a7a'')';
  replacement:='(''public.create_sale(jsonb)'','''||pg_catalog.encode(extensions.digest(
    pg_catalog.pg_get_functiondef('public.create_sale(jsonb)'::regprocedure),'sha256'),'hex')||''')';
  if pg_catalog.strpos(source,anchor)>0 then
    execute pg_catalog.replace(source,anchor,replacement);
  elsif pg_catalog.strpos(source,replacement)=0 then
    raise exception 'sprint1b_create_sale_fingerprint_anchor_missing' using errcode='P0001';
  end if;
end
$cost_capture_create_sale_repin$;
select private.assert_sprint13_2a_capabilities();

commit;
