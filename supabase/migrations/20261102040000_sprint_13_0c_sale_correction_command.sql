begin;

insert into public.operation_types(code,min_payload_version,max_payload_version)
values ('sale.correct',1,1);

create or replace function private.operation_execution_policy(p_operation_type text,p_payload_version integer)
returns jsonb language sql immutable set search_path=''
as $function$
  select case
    when p_operation_type='expense.record' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','checked_when_present','dependencies','allow_wait','missingSession','await','gate','expense_worker_v1')
    when p_operation_type='expense.record' and p_payload_version=2 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='purchase.record_emergency' and p_payload_version=2 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='purchase.receive' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='sale.correct' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    else jsonb_build_object('membershipProvenance','unchecked','dependencies','allow_wait','missingSession','await','gate',null)
  end
$function$;

alter table public.sale_amendments
  add column stock_effect_ack text not null default 'none'
    check (stock_effect_ack in ('none','defer_to_count'));

alter table public.sale_amendment_lines
  add constraint sale_amendment_lines_shop_id_id_sale_id_key unique(shop_id,id,sale_id),
  add column original_amendment_line_id uuid,
  add column inventory_effect_state text not null default 'not_applicable',
  add column overlap_count_id uuid,
  add constraint sale_amendment_lines_prior_amendment_fkey
    foreign key (shop_id,original_amendment_line_id,sale_id)
    references public.sale_amendment_lines(shop_id,id,sale_id) on delete restrict,
  add constraint sale_amendment_lines_overlap_count_fkey
    foreign key (shop_id,overlap_count_id) references public.stock_counts(shop_id,id) on delete restrict;

alter table public.sale_lines add constraint sale_lines_shop_id_id_sale_id_key unique(shop_id,id,sale_id);
alter table public.sale_amendment_lines drop constraint sale_amendment_lines_original_fkey;
alter table public.sale_amendment_lines add constraint sale_amendment_lines_original_fkey
  foreign key (shop_id,original_sale_line_id,sale_id)
  references public.sale_lines(shop_id,id,sale_id) on delete restrict;

alter table public.sale_amendment_lines
  drop constraint sale_amendment_lines_role_linkage_ck,
  add constraint sale_amendment_lines_role_linkage_ck check (
    (line_role='reversed' and num_nonnulls(original_sale_line_id,original_amendment_line_id)=1)
    or (line_role='replacement' and original_sale_line_id is null and original_amendment_line_id is null)
  ),
  drop constraint sale_amendment_lines_line_total_cents_check,
  add constraint sale_amendment_lines_line_total_cents_check check (line_total_cents>=0),
  drop constraint sale_amendment_lines_exact_amount_ck,
  add constraint sale_amendment_lines_exact_amount_ck check (
    line_role='reversed'
    or line_total_cents::numeric=floor((quantity*1000*unit_price_cents+500)/1000)
  ),
  add constraint sale_amendment_lines_inventory_state_ck check (
    (line_role='reversed' and inventory_effect_state in ('restore_posted','absorbed_by_count','deferred_to_count','not_applicable')
      and ((inventory_effect_state='absorbed_by_count')=(overlap_count_id is not null)))
    or (line_role='replacement' and inventory_effect_state in ('replacement_posted','not_applicable') and overlap_count_id is null)
  );

create table public.sale_amendment_inventory_overlap_claims (
  id uuid not null,
  shop_id uuid not null,
  amendment_id uuid not null,
  sale_id uuid not null,
  correction_line_id uuid not null,
  count_id uuid not null,
  product_id uuid not null,
  decision_line_id uuid not null,
  quantity numeric(14,3) not null check (quantity>0),
  creation_xid xid8 not null default pg_catalog.pg_current_xact_id(),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id,id),
  unique (shop_id,correction_line_id),
  constraint sale_amendment_inventory_claim_event_fkey foreign key (shop_id,amendment_id,sale_id)
    references public.sale_amendments(shop_id,id,sale_id) on delete restrict,
  constraint sale_amendment_inventory_claim_line_fkey foreign key (shop_id,correction_line_id)
    references public.sale_amendment_lines(shop_id,id) on delete restrict,
  constraint sale_amendment_inventory_claim_count_line_fkey foreign key (shop_id,count_id,product_id)
    references public.stock_count_lines(shop_id,count_id,product_id) on delete restrict,
  constraint sale_amendment_inventory_claim_decision_fkey foreign key (shop_id,decision_line_id)
    references public.stock_reconciliation_decision_lines(shop_id,id) on delete restrict
);
create index sale_amendment_inventory_claim_capacity_idx
  on public.sale_amendment_inventory_overlap_claims(shop_id,count_id,product_id);

alter table public.cash_movements add column sale_amendment_tender_id uuid;
alter table public.cash_movements drop constraint cash_movements_check;
alter table public.cash_movements add constraint cash_movements_check check
  (num_nonnulls(sale_payment_id,expense_id,bank_deposit_id,repayment_id,sale_amendment_tender_id)=1);
alter table public.cash_movements drop constraint cash_movements_check1;
alter table public.cash_movements add constraint cash_movements_check1 check (
  (movement_type='cash_sale' and direction='in' and sale_payment_id is not null and repayment_id is null and sale_amendment_tender_id is null)
  or (movement_type='cash_repayment' and direction='in' and repayment_id is not null and sale_payment_id is null and expense_id is null and bank_deposit_id is null and sale_amendment_tender_id is null)
  or (movement_type in ('cash_expense','bank_deposit') and direction='out'
    and ((movement_type='cash_expense' and expense_id is not null) or (movement_type='bank_deposit' and bank_deposit_id is not null))
    and repayment_id is null and sale_amendment_tender_id is null)
  or (movement_type='cash_correction' and direction in ('in','out') and sale_amendment_tender_id is not null
    and sale_payment_id is null and expense_id is null and bank_deposit_id is null and repayment_id is null)
);
alter table public.cash_movements drop constraint cash_movements_movement_type_check;
alter table public.cash_movements add constraint cash_movements_movement_type_check
  check (movement_type in ('cash_sale','cash_expense','bank_deposit','cash_repayment','cash_correction'));
alter table public.cash_movements add constraint cash_movements_amendment_tender_fkey
  foreign key (shop_id,sale_amendment_tender_id) references public.sale_amendment_tenders(shop_id,id) on delete restrict;
create unique index cash_movement_amendment_tender_uidx
  on public.cash_movements(shop_id,sale_amendment_tender_id) where sale_amendment_tender_id is not null;

alter table public.inventory_movements
  drop constraint inventory_movements_movement_type_check,
  add constraint inventory_movements_movement_type_check check
    (movement_type in ('opening_balance','receipt','conversion_output','sale','conversion_input','write_off','count_adjustment','correction_restore','correction_replace')),
  drop constraint inventory_movements_one_source,
  add column sale_amendment_line_id uuid,
  add constraint inventory_movements_one_source check
    (num_nonnulls(sale_line_id,receipt_line_id,conversion_line_id,write_off_line_id,opening_line_id,reconciliation_line_id,sale_amendment_line_id)=1),
  drop constraint inventory_movements_sign,
  add constraint inventory_movements_sign check (
    (movement_type in ('opening_balance','receipt','conversion_output','correction_restore') and quantity_delta>0)
    or (movement_type in ('sale','conversion_input','write_off','correction_replace') and quantity_delta<0)
    or (movement_type='count_adjustment' and quantity_delta<>0)
  ),
  drop constraint inventory_movements_check,
  add constraint inventory_movements_check check (
    (movement_type='sale' and sale_line_id is not null)
    or (movement_type='receipt' and receipt_line_id is not null)
    or (movement_type in ('conversion_input','conversion_output') and conversion_line_id is not null)
    or (movement_type='write_off' and write_off_line_id is not null)
    or (movement_type='opening_balance' and opening_line_id is not null)
    or (movement_type='count_adjustment' and reconciliation_line_id is not null)
    or (movement_type in ('correction_restore','correction_replace') and sale_amendment_line_id is not null)
  ),
  drop constraint inventory_movements_reconciliation_source_check,
  add constraint inventory_movements_reconciliation_source_check check
    ((movement_type='count_adjustment' and reconciliation_line_id is not null)
      or (movement_type<>'count_adjustment' and reconciliation_line_id is null)),
  add constraint inventory_movements_amendment_source_check check
    ((movement_type in ('correction_restore','correction_replace') and sale_amendment_line_id is not null)
      or (movement_type not in ('correction_restore','correction_replace') and sale_amendment_line_id is null)),
  add constraint inventory_movements_amendment_source_fkey foreign key (shop_id,sale_amendment_line_id)
    references public.sale_amendment_lines(shop_id,id) on delete restrict;
create unique index inventory_movement_amendment_source_uidx
  on public.inventory_movements(shop_id,sale_amendment_line_id) where sale_amendment_line_id is not null;

create or replace function private.effective_sale_lines(target_shop uuid,target_sale uuid)
returns table(line_id uuid,product_id uuid,product_name text,product_kind public.product_kind,unit_code text,
  quantity numeric,line_total_cents bigint,is_replacement boolean)
language sql stable security definer set search_path=''
as $function$
  select l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,
    greatest(l.quantity-coalesce(sum(a.quantity) filter(where a.line_role='reversed'),0),0),
    greatest(l.line_total_cents-coalesce(sum(a.line_total_cents) filter(where a.line_role='reversed'),0),0),false
  from public.sale_lines l left join public.sale_amendment_lines a
    on a.shop_id=l.shop_id and a.sale_id=l.sale_id and a.original_sale_line_id=l.id
  where l.shop_id=target_shop and l.sale_id=target_sale
  group by l.shop_id,l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,l.quantity,l.line_total_cents
  union all
  select l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,
    greatest(l.quantity-coalesce(sum(a.quantity) filter(where a.line_role='reversed'),0),0),
    greatest(l.line_total_cents-coalesce(sum(a.line_total_cents) filter(where a.line_role='reversed'),0),0),true
  from public.sale_amendment_lines l join public.sale_amendments e on e.shop_id=l.shop_id and e.id=l.amendment_id
  left join public.sale_amendment_lines a on a.shop_id=l.shop_id and a.sale_id=l.sale_id
    and a.original_amendment_line_id=l.id and a.line_role='reversed'
  where l.shop_id=target_shop and l.sale_id=target_sale and l.line_role='replacement'
  group by l.shop_id,l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,l.quantity,l.line_total_cents
$function$;

-- The 13.0B capability check pins the effective-line helper. Replace only its
-- expected helper fingerprint after the cumulative projection adds amendment
-- reversal support; all other 13.0B checks remain byte-for-byte in force.
do $migration$
declare definition text;
begin
  -- Replace the helper in place so already-defined capability wrappers keep
  -- resolving the same function OID after this forward pin update.
  definition:=pg_catalog.pg_get_functiondef('private.assert_amendment_ledger_semantics()'::regprocedure);
  -- pg_get_functiondef runs inside the SECURITY DEFINER validator's empty
  -- search_path, so PostgreSQL qualifies referenced enum types differently
  -- than it does for a direct catalog read.
  definition:=replace(definition,'c6d0dafb9e9f53fceb91429842981d7188cc681a91f1469edc72fa737ae17a26','28a72798c4620ffb7be3f48b63e6c43e1c616d50e74a70353905524e2b19b1e5');
  definition:=replace(definition,'e9113b2120c93573aaf4da25ce6c119abbe3404759f94dacac7f09f35a66257b','9dfca90d00b454743ffb320da9c4d5a163ecaf6141310e31aa1c0fd5a1b87c99');
  definition:=replace(definition,
    'and c.conrelid=''public.sale_amendment_lines''::regclass and (not c.convalidated or cardinality(c.conkey)<>2 or cardinality(c.confkey)<>2)) then',
    'and c.conrelid=''public.sale_amendment_lines''::regclass and (not c.convalidated or cardinality(c.conkey)<>3 or cardinality(c.confkey)<>3)) then');
  execute definition;
end
$migration$;

-- Activated cash bases use allocated/backfilled session ordinals as the
-- count-anchor boundary. Unknown-order sessions remain unproven; they are not
-- ordered by opened_at or UUID. The opening float remains an event-time anchor.
create or replace function private.cash_session_basis(target_shop uuid,target_session uuid)
returns table(basis_cents bigint,basis_source text)
language plpgsql stable security definer set search_path=''
as $function$
declare current_session public.shop_sessions; float_row public.cash_opening_floats;
  float_session public.shop_sessions; anchor_count public.cash_counts; anchor_session public.shop_sessions;
  preceding_ordinal bigint; net numeric; carried numeric;
begin
  if not exists(select 1 from public.closing_regime_activations a where a.shop_id=target_shop) then
    return query select b.basis_cents,b.basis_source from private.cash_session_basis_legacy(target_shop,target_session) b;
    return;
  end if;
  if not exists(select 1 from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session)
    or (auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m
      where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null)) then
    return query select null::bigint,'none'::text; return;
  end if;
  select s.* into current_session from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session;
  select f.* into float_row from public.cash_opening_floats f where f.shop_id=target_shop;
  if float_row.shop_id is not null and float_row.shop_session_id=current_session.id then
    basis_cents:=float_row.amount_cents; basis_source:='opening_float'; return next; return;
  end if;
  if current_session.session_ordinal is null then return query select null::bigint,'none'::text; return; end if;

  -- Any canonical count with unknown session order could be the physical
  -- anchor for this session. Do not select around it by timestamp.
  if exists(select 1 from public.cash_counts c
    join public.shop_sessions cs on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
    where c.shop_id=target_shop and cs.session_ordinal is null and cs.state='closed'
      and private.closing_attempt_status(c.shop_id,c.shop_session_id,c.closing_attempt_seq)='closed'
      and (c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq))
      and not exists(select 1 from public.cash_counts newer where newer.shop_id=c.shop_id and newer.supersedes_count_id=c.id)) then
    return query select null::bigint,'none'::text; return;
  end if;

  select c.* into anchor_count from public.cash_counts c
    join public.shop_sessions cs on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
  where c.shop_id=target_shop and cs.state='closed' and cs.session_ordinal<current_session.session_ordinal
    and private.closing_attempt_status(c.shop_id,c.shop_session_id,c.closing_attempt_seq)='closed'
    and (c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq))
    and not exists(select 1 from public.cash_counts newer where newer.shop_id=c.shop_id and newer.supersedes_count_id=c.id)
  order by cs.session_ordinal desc,c.recorded_at desc,c.id desc limit 1;
  if anchor_count.id is not null then
    select s.* into anchor_session from public.shop_sessions s where s.shop_id=target_shop and s.id=anchor_count.shop_session_id;
    -- With a count anchor, any cash fact in an unknown-order session may be
    -- between that count and the requested session.
    if exists(select 1 from public.cash_movements m join public.shop_sessions ms
        on ms.shop_id=m.shop_id and ms.id=m.shop_session_id
      where m.shop_id=target_shop and ms.session_ordinal is null) then
      return query select null::bigint,'none'::text; return;
    end if;
    select max(s.session_ordinal) into preceding_ordinal from public.shop_sessions s
      where s.shop_id=target_shop and s.state='closed' and s.session_ordinal<current_session.session_ordinal;
    select coalesce(sum(m.delta_cents::numeric),0) into net from public.cash_movements m
      join public.shop_sessions ms on ms.shop_id=m.shop_id and ms.id=m.shop_session_id
      where m.shop_id=target_shop and ms.session_ordinal>anchor_session.session_ordinal
        and ms.session_ordinal<current_session.session_ordinal;
    carried:=anchor_count.counted_cents::numeric+net;
    basis_source:=case when preceding_ordinal=anchor_session.session_ordinal then 'prior_count' else 'carried_uncounted' end;
  else
    if float_row.shop_id is null then return query select null::bigint,'none'::text; return; end if;
    select s.* into float_session from public.shop_sessions s
      where s.shop_id=target_shop and s.id=float_row.shop_session_id;
    if float_session.id is null or float_session.session_ordinal is null
      or float_session.session_ordinal>=current_session.session_ordinal then
      return query select null::bigint,'none'::text; return;
    end if;
    if exists(select 1 from public.cash_movements m join public.shop_sessions ms
        on ms.shop_id=m.shop_id and ms.id=m.shop_session_id
      where m.shop_id=target_shop and ms.session_ordinal is null and m.recorded_at>=float_row.recorded_at) then
      return query select null::bigint,'none'::text; return;
    end if;
    if exists(select 1 from public.cash_movements m join public.shop_sessions ms
        on ms.shop_id=m.shop_id and ms.id=m.shop_session_id
      where m.shop_id=target_shop and ms.session_ordinal<current_session.session_ordinal
        and m.recorded_at=float_row.recorded_at) then
      return query select null::bigint,'none'::text; return;
    end if;
    select coalesce(sum(m.delta_cents::numeric),0) into net from public.cash_movements m
      join public.shop_sessions ms on ms.shop_id=m.shop_id and ms.id=m.shop_session_id
      where m.shop_id=target_shop and ms.session_ordinal<current_session.session_ordinal
        and m.recorded_at>float_row.recorded_at;
    carried:=float_row.amount_cents::numeric+net;
    basis_source:='carried_uncounted';
  end if;
  if carried not between -9223372036854775808::numeric and 9223372036854775807::numeric then
    raise exception 'cash_amount_out_of_range' using errcode='22003';
  end if;
  basis_cents:=carried::bigint; return next;
end
$function$;
-- Both cash basis helpers are internal to SECURITY DEFINER readers and
-- commands. CREATE OR REPLACE retains ACL history, so restate the full grant
-- boundary after redefining the activated helper.
revoke all on function private.cash_session_basis(uuid,uuid),private.cash_session_basis_legacy(uuid,uuid)
  from public,anon,authenticated,service_role;

create function private.sale_correction_cash_custody(target_shop uuid,target_sale uuid,target_session uuid)
returns text language plpgsql stable security definer set search_path=''
as $function$
declare sale_row public.sales; current_session public.shop_sessions; sale_session public.shop_sessions;
  float_row public.cash_opening_floats; float_session public.shop_sessions; anchor_count public.cash_counts;
begin
  select * into sale_row from public.sales s where s.shop_id=target_shop and s.id=target_sale;
  select * into current_session from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session;
  select * into sale_session from public.shop_sessions s where s.shop_id=target_shop and s.id=sale_row.shop_session_id;
  if sale_row.id is null or current_session.id is null or sale_session.id is null then return 'UNKNOWN_UNSAFE'; end if;
  if sale_row.shop_session_id=current_session.id and current_session.state='active' then return 'SAME_SESSION_OPEN'; end if;
  if current_session.session_ordinal is null or sale_session.session_ordinal is null then return 'UNKNOWN_UNSAFE'; end if;

  if exists(select 1 from public.cash_counts c
    join public.shop_sessions cs on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
    join public.shop_session_closes close_row on close_row.shop_id=c.shop_id and close_row.cash_count_id=c.id
    where c.shop_id=target_shop and cs.session_ordinal is null and cs.state='closed'
      and private.closing_attempt_status(c.shop_id,c.shop_session_id,c.closing_attempt_seq)='closed'
      and (c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq))
      and not exists(select 1 from public.cash_counts newer where newer.shop_id=c.shop_id and newer.supersedes_count_id=c.id)) then
    return 'UNKNOWN_UNSAFE';
  end if;

  select c.* into anchor_count
  from public.cash_counts c
  join public.shop_sessions cs on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
  join public.shop_session_closes close_row on close_row.shop_id=c.shop_id and close_row.cash_count_id=c.id
  where c.shop_id=target_shop and cs.state='closed' and cs.session_ordinal<current_session.session_ordinal
    and private.closing_attempt_status(c.shop_id,c.shop_session_id,c.closing_attempt_seq)='closed'
    and (c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq))
    and not exists(select 1 from public.cash_counts newer where newer.shop_id=c.shop_id and newer.supersedes_count_id=c.id)
  order by cs.session_ordinal desc,c.recorded_at desc,c.id desc limit 1;
  if anchor_count.id is not null then
    if sale_session.session_ordinal<= (select s.session_ordinal from public.shop_sessions s where s.shop_id=target_shop and s.id=anchor_count.shop_session_id) then
      return 'COUNTED';
    end if;
    return 'CARRIED_UNCOUNTED';
  end if;

  select f.* into float_row from public.cash_opening_floats f where f.shop_id=target_shop;
  if float_row.id is null then return 'UNKNOWN_UNSAFE'; end if;
  select s.* into float_session from public.shop_sessions s where s.shop_id=target_shop and s.id=float_row.shop_session_id;
  if float_session.id is null or float_session.session_ordinal is null then return 'UNKNOWN_UNSAFE'; end if;
  if float_session.id=sale_session.id then
    if sale_row.recorded_at>float_row.recorded_at then return 'CARRIED_UNCOUNTED'; end if;
    return 'UNKNOWN_UNSAFE';
  end if;
  if float_session.session_ordinal<sale_session.session_ordinal and sale_row.recorded_at>float_row.recorded_at then
    return 'CARRIED_UNCOUNTED';
  end if;
  return 'UNKNOWN_UNSAFE';
end
$function$;

create function private.sale_correction_stock_overlap(target_shop uuid,target_sale uuid,target_source_kind text,
  target_source_line uuid,target_session uuid,target_quantity numeric)
returns table(disposition text,count_id uuid,decision_line_id uuid)
language plpgsql security definer set search_path=''
as $function$
declare source_event_session uuid; source_product uuid; source_kind public.product_kind;
  source_movement public.inventory_movements; source_session public.shop_sessions; current_session public.shop_sessions;
  candidate record; count_line public.stock_count_lines; exclusion public.stock_count_scope_exclusions;
  decision public.stock_reconciliation_decision_lines; has_possible_count boolean;
  saw_unknown boolean:=false; saw_not_absorbed boolean:=false; saw_capacity_exhausted boolean:=false;
  not_absorbed_count_id uuid; capacity_count_id uuid; capacity_decision_line_id uuid;
  claimed numeric; available numeric;
begin
  if target_source_kind='sale_line' then
    select s.shop_session_id,l.product_id,l.product_kind into source_event_session,source_product,source_kind
    from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id
    where l.shop_id=target_shop and l.sale_id=target_sale and l.id=target_source_line;
    select m.* into source_movement from public.inventory_movements m
    where m.shop_id=target_shop and m.sale_line_id=target_source_line and m.movement_type='sale';
  else
    select e.event_session_id,l.product_id,l.product_kind into source_event_session,source_product,source_kind
    from public.sale_amendment_lines l join public.sale_amendments e on e.shop_id=l.shop_id and e.id=l.amendment_id
    where l.shop_id=target_shop and l.sale_id=target_sale and l.id=target_source_line and l.line_role='replacement';
    select m.* into source_movement from public.inventory_movements m
    where m.shop_id=target_shop and m.sale_amendment_line_id=target_source_line and m.movement_type='correction_replace';
  end if;
  if source_kind is null then return query select 'unknown'::text,null::uuid,null::uuid; return; end if;
  if source_kind<>'physical' then return query select 'not_applicable'::text,null::uuid,null::uuid; return; end if;
  if source_event_session=target_session then return query select 'not_absorbed'::text,null::uuid,null::uuid; return; end if;
  if source_movement.id is null or source_movement.ledger_seq_basis<>'recorded' or source_movement.ledger_seq is null then
    return query select 'unknown'::text,null::uuid,null::uuid; return;
  end if;
  select * into source_session from public.shop_sessions s where s.shop_id=target_shop and s.id=source_event_session;
  select * into current_session from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session;
  if source_session.session_ordinal is null or current_session.session_ordinal is null then
    return query select 'unknown'::text,null::uuid,null::uuid; return;
  end if;
  if source_session.session_ordinal>current_session.session_ordinal then
    return query select 'unknown'::text,null::uuid,null::uuid; return;
  end if;

  -- Unknown-order closing counts and missing product evidence remain material
  -- ambiguity, but neither may mask a different candidate that fully proves
  -- absorption. Fold all evidence in the bounded source-to-correction window.
  if exists(select 1 from public.stock_counts c join public.shop_sessions cs
      on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
    where c.shop_id=target_shop and cs.session_ordinal is null and c.validity='valid'
      and exists(select 1 from public.shop_session_closes cl where cl.shop_id=c.shop_id
        and cl.session_id=c.shop_session_id and cl.stock_count_id=c.id)
      and private.closing_attempt_status(c.shop_id,c.shop_session_id,c.closing_attempt_seq)='closed'
      and not exists(select 1 from public.shop_session_state_history rh where rh.shop_id=c.shop_id
        and rh.session_id=c.shop_session_id and rh.seq>c.closing_attempt_seq and rh.to_state='active')) then
    saw_unknown:=true;
  end if;
  select exists(select 1 from public.stock_counts c
    join public.shop_sessions cs on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
      where c.shop_id=target_shop and cs.session_ordinal>=source_session.session_ordinal
        and cs.session_ordinal<current_session.session_ordinal and c.validity='valid'
        and exists(select 1 from public.shop_session_closes cl where cl.shop_id=c.shop_id
          and cl.session_id=c.shop_session_id and cl.stock_count_id=c.id)
        and private.closing_attempt_status(c.shop_id,c.shop_session_id,c.closing_attempt_seq)='closed'
        and not exists(select 1 from public.shop_session_state_history rh where rh.shop_id=c.shop_id
          and rh.session_id=c.shop_session_id and rh.seq>c.closing_attempt_seq and rh.to_state='active')
        and not exists(select 1 from public.stock_count_lines l where l.shop_id=c.shop_id
          and l.count_id=c.id and l.product_id=source_product)
        and not exists(select 1 from public.stock_count_scope_exclusions x where x.shop_id=c.shop_id
          and x.count_id=c.id and x.product_id=source_product)) into has_possible_count;
  saw_unknown:=saw_unknown or has_possible_count;

  -- Session equality is eligible for a canonical closing count. Evaluate each
  -- product-relevant record newest-first: later zero/exclusion evidence is an
  -- observation, not a supersession of an earlier independently proven fact.
  for candidate in
    select c.* from public.stock_counts c
      join public.shop_sessions cs on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
    where c.shop_id=target_shop and cs.session_ordinal>=source_session.session_ordinal
      and cs.session_ordinal<current_session.session_ordinal and c.validity='valid'
      and exists(select 1 from public.shop_session_closes cl where cl.shop_id=c.shop_id
        and cl.session_id=c.shop_session_id and cl.stock_count_id=c.id)
      and private.closing_attempt_status(c.shop_id,c.shop_session_id,c.closing_attempt_seq)='closed'
      and not exists(select 1 from public.shop_session_state_history rh where rh.shop_id=c.shop_id
        and rh.session_id=c.shop_session_id and rh.seq>c.closing_attempt_seq and rh.to_state='active')
      and (exists(select 1 from public.stock_count_lines l where l.shop_id=c.shop_id and l.count_id=c.id and l.product_id=source_product)
        or exists(select 1 from public.stock_count_scope_exclusions x where x.shop_id=c.shop_id and x.count_id=c.id and x.product_id=source_product))
    order by c.shop_count_ordinal desc,c.recorded_at desc,c.id desc
  loop
    count_line:=null; exclusion:=null; decision:=null;
    if candidate.inventory_watermark_basis<>'recorded' or candidate.inventory_ledger_watermark is null then
      saw_unknown:=true;
      continue;
    end if;
    select l.* into count_line from public.stock_count_lines l
      where l.shop_id=target_shop and l.count_id=candidate.id and l.product_id=source_product for update;
    select x.* into exclusion from public.stock_count_scope_exclusions x
      where x.shop_id=target_shop and x.count_id=candidate.id and x.product_id=source_product;
    if count_line.product_id is null then
      if exclusion.exclusion_reason='inactive_zero_expected' then
        saw_not_absorbed:=true;
        not_absorbed_count_id:=candidate.id;
      else
        saw_unknown:=true;
      end if;
      continue;
    end if;
    if source_movement.ledger_seq>candidate.inventory_ledger_watermark then
      saw_not_absorbed:=true;
      not_absorbed_count_id:=candidate.id;
      continue;
    end if;
    select dl.* into decision from public.stock_reconciliation_decision_lines dl
      join public.stock_reconciliation_decisions d on d.shop_id=dl.shop_id and d.id=dl.decision_id
      join public.operations o on o.shop_id=d.shop_id and o.operation_id=d.operation_id
      join public.inventory_movements adjustment on adjustment.shop_id=dl.shop_id and adjustment.reconciliation_line_id=dl.id
      where dl.shop_id=target_shop and dl.count_id=candidate.id and dl.product_id=source_product
        and dl.decision='approve' and dl.approved_delta>0 and adjustment.quantity_delta=dl.approved_delta
        and adjustment.movement_type='count_adjustment' and o.operation_type='stock.reconciliation_decide' and o.state='accepted';
    if decision.id is null or count_line.difference<=0 then
      saw_not_absorbed:=true;
      not_absorbed_count_id:=candidate.id;
      continue;
    end if;
    select coalesce(sum(c.quantity),0) into claimed from public.sale_amendment_inventory_overlap_claims c
      where c.shop_id=target_shop and c.count_id=candidate.id and c.product_id=source_product;
    available:=decision.approved_delta::numeric-claimed;
    if available<target_quantity then
      saw_capacity_exhausted:=true;
      capacity_count_id:=candidate.id;
      capacity_decision_line_id:=decision.id;
      continue;
    end if;
    return query select 'absorbed'::text,candidate.id,decision.id;
    return;
  end loop;

  if saw_unknown then return query select 'unknown'::text,null::uuid,null::uuid; return; end if;
  if saw_capacity_exhausted then
    return query select 'capacity_exceeded'::text,capacity_count_id,capacity_decision_line_id;
    return;
  end if;
  return query select 'not_absorbed'::text,not_absorbed_count_id,null::uuid;
end
$function$;

create or replace function private.guard_inventory_movement()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare expected text; op_type text;
begin
  if tg_op<>'INSERT' then raise exception 'inventory movements are immutable' using errcode='23514'; end if;
  expected:=new.shop_id::text||':'||new.operation_id::text;
  if current_setting('avyl.operation_claim',true) is distinct from expected
    or current_setting('avyl.operation_execute',true) is distinct from expected
    or current_setting('avyl.inventory_write',true) is distinct from expected then
    raise exception 'inventory movement requires trusted typed execution' using errcode='42501';
  end if;
  select o.operation_type into op_type from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
  if not ((new.movement_type='sale' and op_type='sale.create')
    or (new.movement_type='receipt' and op_type in ('purchase.receive','purchase.record_emergency'))
    or (new.movement_type in ('conversion_input','conversion_output') and op_type='inventory.convert')
    or (new.movement_type='write_off' and op_type='inventory.write_off')
    or (new.movement_type='opening_balance' and op_type='inventory.opening_balance')
    or (new.movement_type='count_adjustment' and op_type='stock.reconciliation_decide')
    or (new.movement_type in ('correction_restore','correction_replace') and op_type='sale.correct'
      and new.sale_amendment_line_id is not null)) then
    raise exception 'movement operation type mismatch' using errcode='23514';
  end if;
  return new;
end
$function$;

create function private.guard_sale_amendment_overlap_claim()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare event_row public.sale_amendments; correction_line public.sale_amendment_lines;
  line_row public.stock_count_lines; decision_row public.stock_reconciliation_decision_lines; claimed numeric;
begin
  if tg_op<>'INSERT' then raise exception 'sale correction overlap claims are immutable' using errcode='23514'; end if;
  if new.creation_xid is distinct from pg_catalog.pg_current_xact_id()
    or current_setting('avyl.sale_amendment_claim_write',true) is distinct from new.shop_id::text||':'||new.amendment_id::text then
    raise exception 'sale correction overlap claim requires trusted event creation' using errcode='42501';
  end if;
  select a.* into event_row from public.sale_amendments a where a.shop_id=new.shop_id and a.id=new.amendment_id;
  select l.* into correction_line from public.sale_amendment_lines l where l.shop_id=new.shop_id and l.id=new.correction_line_id;
  if event_row.creation_xid is distinct from pg_catalog.pg_current_xact_id()
    or correction_line.amendment_id is distinct from event_row.id or correction_line.sale_id is distinct from event_row.sale_id
    or correction_line.line_role<>'reversed' or correction_line.inventory_effect_state<>'absorbed_by_count'
    or correction_line.overlap_count_id is distinct from new.count_id or correction_line.product_id is distinct from new.product_id
    or correction_line.quantity is distinct from new.quantity then
    raise exception 'sale correction overlap claim does not match its correction line' using errcode='23514';
  end if;
  select l.* into line_row from public.stock_count_lines l
    where l.shop_id=new.shop_id and l.count_id=new.count_id and l.product_id=new.product_id for update;
  select d.* into decision_row from public.stock_reconciliation_decision_lines d
    where d.shop_id=new.shop_id and d.id=new.decision_line_id and d.count_id=new.count_id and d.product_id=new.product_id;
  if line_row.product_id is null or line_row.difference<=0 or decision_row.id is null
    or decision_row.decision<>'approve' or decision_row.approved_delta<=0
    or decision_row.approved_delta is distinct from line_row.difference
    or not exists(select 1 from public.inventory_movements m where m.shop_id=new.shop_id
      and m.reconciliation_line_id=decision_row.id and m.movement_type='count_adjustment'
      and m.quantity_delta=decision_row.approved_delta) then
    raise exception 'sale correction overlap proof is invalid' using errcode='23514';
  end if;
  select coalesce(sum(c.quantity),0) into claimed from public.sale_amendment_inventory_overlap_claims c
    where c.shop_id=new.shop_id and c.count_id=new.count_id and c.product_id=new.product_id;
  if claimed+new.quantity>decision_row.approved_delta then
    raise exception 'reconciliation_overlap_capacity_exceeded' using errcode='23514';
  end if;
  return new;
end
$function$;

create function private.guard_sale_amendment_effect_movement()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare event_row public.sale_amendments; effect_line public.sale_amendment_lines;
  tender_row public.sale_amendment_tenders; op_row public.operations; expected text;
begin
  if tg_op<>'INSERT' then raise exception 'correction movements are immutable' using errcode='23514'; end if;
  expected:=new.shop_id::text||':'||new.operation_id::text;
  if current_setting('avyl.operation_claim',true) is distinct from expected
    or current_setting('avyl.operation_execute',true) is distinct from expected then
    raise exception 'correction movement requires trusted operation execution' using errcode='42501';
  end if;
  if tg_table_name='cash_movements' then
    if new.movement_type<>'cash_correction' then
      if new.sale_amendment_tender_id is not null then raise exception 'non-correction cash movement cannot bind an amendment' using errcode='23514'; end if;
      return new;
    end if;
    select t.* into tender_row from public.sale_amendment_tenders t
      where t.shop_id=new.shop_id and t.id=new.sale_amendment_tender_id;
    select a.* into event_row from public.sale_amendments a
      where a.shop_id=tender_row.shop_id and a.id=tender_row.amendment_id and a.sale_id=tender_row.sale_id;
    select o.* into op_row from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
    if tender_row.id is null or event_row.creation_xid is distinct from pg_catalog.pg_current_xact_id()
      or event_row.operation_id is distinct from new.operation_id or event_row.event_session_id is distinct from new.shop_session_id
      or event_row.actor_user_id is distinct from new.actor_user_id or op_row.operation_type<>'sale.correct'
      or tender_row.tender_type<>'cash' or tender_row.custody_state<>'till'
      or tender_row.amount_cents is distinct from new.amount_cents
      or (tender_row.direction=1 and new.direction<>'in') or (tender_row.direction=-1 and new.direction<>'out') then
      raise exception 'cash correction source mismatch' using errcode='23514';
    end if;
    return new;
  end if;

  if new.movement_type not in ('correction_restore','correction_replace') then
    if new.sale_amendment_line_id is not null then raise exception 'non-correction inventory movement cannot bind an amendment' using errcode='23514'; end if;
    return new;
  end if;
  select l.* into effect_line from public.sale_amendment_lines l
    where l.shop_id=new.shop_id and l.id=new.sale_amendment_line_id;
  select a.* into event_row from public.sale_amendments a
    where a.shop_id=effect_line.shop_id and a.id=effect_line.amendment_id and a.sale_id=effect_line.sale_id;
  select o.* into op_row from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
  if effect_line.id is null or event_row.creation_xid is distinct from pg_catalog.pg_current_xact_id()
    or event_row.operation_id is distinct from new.operation_id or event_row.event_session_id is distinct from new.shop_session_id
    or event_row.actor_user_id is distinct from new.actor_user_id or op_row.operation_type<>'sale.correct'
    or effect_line.product_kind<>'physical' or new.product_id is distinct from effect_line.product_id
    or new.product_kind is distinct from effect_line.product_kind or new.unit_code is distinct from effect_line.unit_code
    or (new.movement_type='correction_restore' and (effect_line.line_role<>'reversed'
      or effect_line.inventory_effect_state<>'restore_posted' or new.quantity_delta is distinct from effect_line.quantity))
    or (new.movement_type='correction_replace' and (effect_line.line_role<>'replacement'
      or effect_line.inventory_effect_state<>'replacement_posted' or new.quantity_delta is distinct from -effect_line.quantity)) then
    raise exception 'correction inventory source mismatch' using errcode='23514';
  end if;
  return new;
end
$function$;

create function private.reject_sale_amendment_overlap_truncate()
returns trigger language plpgsql set search_path=''
as $function$ begin raise exception 'sale correction overlap claims are immutable' using errcode='23514'; end $function$;

create trigger sale_amendment_inventory_claim_guard before insert or update or delete
  on public.sale_amendment_inventory_overlap_claims for each row execute function private.guard_sale_amendment_overlap_claim();
create trigger sale_amendment_inventory_claim_no_truncate before truncate
  on public.sale_amendment_inventory_overlap_claims for each statement execute function private.reject_sale_amendment_overlap_truncate();
create trigger cash_movements_correction_source_guard before insert
  on public.cash_movements for each row execute function private.guard_sale_amendment_effect_movement();
create trigger inventory_movements_correction_source_guard before insert
  on public.inventory_movements for each row execute function private.guard_sale_amendment_effect_movement();

create or replace function private.assert_amendment_event(target_shop uuid,target_amendment uuid)
returns void language plpgsql security definer set search_path=''
as $function$
declare e public.sale_amendments; line_delta numeric; tender_delta numeric; invalid boolean;
  source_row record; reversed_row record; cumulative_qty numeric; cumulative_value numeric; expected_value numeric;
begin
  select a.* into e from public.sale_amendments a where a.shop_id=target_shop and a.id=target_amendment;
  if not found then return; end if;
  if not exists(select 1 from public.operations o where o.shop_id=e.shop_id and o.operation_id=e.operation_id
      and o.state='accepted' and o.actor_user_id=e.actor_user_id and o.actor_role=e.actor_role and o.shop_session_id=e.event_session_id
      and o.operation_type='sale.correct') or e.amendment_kind<>'correction'
    or e.original_sale_operation_id=e.operation_id then
    raise exception 'sale correction operation binding failed' using errcode='23514';
  end if;
  select coalesce(sum(case l.line_role when 'replacement' then l.line_total_cents else -l.line_total_cents end),0)
    into line_delta from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=target_amendment;
  select coalesce(sum(t.amount_cents::numeric*t.direction),0) into tender_delta
    from public.sale_amendment_tenders t where t.shop_id=target_shop and t.amendment_id=target_amendment;
  if line_delta<>tender_delta or line_delta<>0 then
    raise exception 'sale correction must conserve exact sale value' using errcode='23514';
  end if;
  if e.stock_effect_ack='defer_to_count' and not exists(select 1 from public.sale_amendment_lines l
      where l.shop_id=target_shop and l.amendment_id=target_amendment and l.inventory_effect_state='deferred_to_count') then
    raise exception 'sale correction defer acknowledgement has no unproven stock effect' using errcode='23514';
  end if;
  if exists(select 1 from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=target_amendment
      and l.line_role='reversed' and not (
        exists(select 1 from public.sale_lines s where s.shop_id=l.shop_id and s.sale_id=e.sale_id and s.id=l.original_sale_line_id
          and l.original_amendment_line_id is null and s.product_id=l.product_id and s.product_kind=l.product_kind
          and s.unit_code=l.unit_code and s.pricing_mode=l.pricing_mode and s.unit_price_cents=l.unit_price_cents
          and s.product_name=l.product_name and s.product_price_id is not distinct from l.product_price_id)
        or exists(select 1 from public.sale_amendment_lines s join public.sale_amendments prior
            on prior.shop_id=s.shop_id and prior.id=s.amendment_id
          where s.shop_id=l.shop_id and s.sale_id=e.sale_id and s.id=l.original_amendment_line_id
            and l.original_sale_line_id is null and s.line_role='replacement' and prior.seq<e.seq
            and s.product_id=l.product_id and s.product_kind=l.product_kind and s.unit_code=l.unit_code
            and s.pricing_mode=l.pricing_mode and s.unit_price_cents=l.unit_price_cents
            and s.product_name=l.product_name and s.product_price_id is not distinct from l.product_price_id))) then
    raise exception 'reversed amendment line snapshot mismatch' using errcode='23514';
  end if;

  for source_row in
    select 'sale_line'::text source_kind,s.id source_id,s.quantity source_quantity,s.unit_price_cents,s.line_total_cents
      from public.sale_lines s where s.shop_id=target_shop and s.sale_id=e.sale_id
    union all
    select 'replacement_line',s.id,s.quantity,s.unit_price_cents,s.line_total_cents
      from public.sale_amendment_lines s join public.sale_amendments a on a.shop_id=s.shop_id and a.id=s.amendment_id
      where s.shop_id=target_shop and s.sale_id=e.sale_id and s.line_role='replacement'
  loop
    cumulative_qty:=0; cumulative_value:=0;
    for reversed_row in
      select l.quantity,l.line_total_cents from public.sale_amendment_lines l
        join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
      where l.shop_id=target_shop and l.sale_id=e.sale_id and l.line_role='reversed'
        and ((source_row.source_kind='sale_line' and l.original_sale_line_id=source_row.source_id)
          or (source_row.source_kind='replacement_line' and l.original_amendment_line_id=source_row.source_id))
      order by a.seq,l.line_number
    loop
      expected_value:=floor(((cumulative_qty+reversed_row.quantity)*1000*source_row.unit_price_cents+500)/1000)-cumulative_value;
      if reversed_row.line_total_cents::numeric<>expected_value or expected_value<0 then
        raise exception 'sale correction cumulative value allocation failed' using errcode='23514';
      end if;
      cumulative_qty:=cumulative_qty+reversed_row.quantity;
      cumulative_value:=cumulative_value+reversed_row.line_total_cents;
    end loop;
    if cumulative_qty>source_row.source_quantity or cumulative_value>source_row.line_total_cents then
      raise exception 'effective sale line cannot be reversed beyond its cap' using errcode='23514';
    end if;
  end loop;
  select exists(select 1 from private.effective_sale_tenders(target_shop,e.sale_id) x where x.amount_cents<0) into invalid;
  if invalid then raise exception 'effective sale tender cannot be negative' using errcode='23514'; end if;
end
$function$;

create function public.correct_sale(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
#variable_conflict use_variable
declare
  started jsonb; env jsonb; payload jsonb; item jsonb; replacement jsonb; tender_spec jsonb;
  op public.operations; sale_row public.sales; current_session public.shop_sessions;
  product_row public.products; price_row public.product_prices;
  source_row record; effective_row record; overlap_row record;
  shop uuid; op_id uuid; actor uuid; sale_id uuid; amendment_id uuid; revision bigint;
  expected_revision bigint; preflight_revision bigint; payload_key_count integer; source_kind text; source_id uuid;
  reverse_thousandths numeric; reverse_quantity numeric; prior_quantity numeric; prior_value numeric;
  reverse_value numeric; replacement_thousandths numeric; replacement_quantity numeric;
  replacement_price numeric; replacement_total numeric; replacement_price_id uuid;
  zero_final_remainder boolean; line_delta numeric:=0;
  cash_before numeric; card_before numeric; credit_before numeric;
  cash_after numeric; card_after numeric; credit_after numeric;
  cash_delta numeric; card_delta numeric; custody text; ack text;
  product_ids uuid[]:='{}'; effect_lines jsonb:='[]'::jsonb; line_doc jsonb;
  source_product_ids uuid[]; line_number integer:=0; line_id uuid; replacement_line_id uuid;
  amount numeric; current_stock numeric; proposed_stock_delta numeric;
  preflight_cash_before numeric; requested_cash numeric;
  requires_cash_session_lock boolean;
  unknown_stock boolean:=false; constraint_name text; error_message text;
begin
  started:=private.begin_operation(p_envelope,'sale.correct');
  if started->>'kind'<>'execute' then return started; end if;
  op_id:=(started->>'operationId')::uuid;
  env:=private.parse_operation_envelope(p_envelope);
  shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); payload:=env->'payload';
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=op_id;
  if op.operation_type<>'sale.correct' or op.payload_version<>1 or op.actor_user_id is distinct from actor
    or op.shop_session_id is distinct from (env->>'session_id')::uuid
    or op.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then
    return private.finish_operation(shop,op_id,'rejected','not_authorized','{}'::jsonb);
  end if;
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>5
    or not(payload?'saleId' and payload?'expectedRevision' and payload?'lineCorrections'
      and payload?'effectiveTenderCents' and payload?'stockEffectAck')
    or jsonb_typeof(payload->'saleId')<>'string' or not private.inventory_uuid(payload->>'saleId')
    or jsonb_typeof(payload->'expectedRevision')<>'number'
    or coalesce(payload->>'expectedRevision','') !~ '^(0|[1-9][0-9]{0,18})$'
    or jsonb_typeof(payload->'lineCorrections')<>'array' or jsonb_array_length(payload->'lineCorrections')>100
    or jsonb_typeof(payload->'effectiveTenderCents')<>'object'
    or (select count(*) from jsonb_object_keys(payload->'effectiveTenderCents'))<>3
    or not(payload->'effectiveTenderCents'?'cash' and payload->'effectiveTenderCents'?'card' and payload->'effectiveTenderCents'?'credit')
    or jsonb_typeof(payload->'stockEffectAck')<>'string'
    or payload->>'stockEffectAck' not in ('none','defer_to_count') then
    return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
  end if;
  if (payload->>'expectedRevision')::numeric>9223372036854775806::numeric then
    return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
  end if;
  expected_revision:=(payload->>'expectedRevision')::bigint;
  ack:=payload->>'stockEffectAck'; sale_id:=(payload->>'saleId')::uuid;
  for tender_spec in select value from jsonb_each(payload->'effectiveTenderCents') x(key,value) loop
    if jsonb_typeof(tender_spec)<>'string' or coalesce(tender_spec#>>'{}','') !~ '^(0|[1-9][0-9]{0,18})$'
      or (tender_spec#>>'{}')::numeric>9223372036854775807::numeric then
      return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
    end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(payload->'lineCorrections') x(value)
    where jsonb_typeof(x.value)<>'object' or (select count(*) from jsonb_object_keys(x.value))<>4
      or not(x.value?'sourceType' and x.value?'sourceLineId' and x.value?'reverseQuantityThousandths' and x.value?'replacement')
      or x.value->>'sourceType' not in ('sale_line','replacement_line')
      or jsonb_typeof(x.value->'sourceLineId')<>'string' or not private.inventory_uuid(x.value->>'sourceLineId')
      or jsonb_typeof(x.value->'reverseQuantityThousandths')<>'string'
      or coalesce(x.value->>'reverseQuantityThousandths','') !~ '^[1-9][0-9]{0,13}$'
      or jsonb_typeof(x.value->'replacement')<>'object'
      or (select count(*) from jsonb_object_keys(x.value->'replacement'))<>4
      or not(x.value->'replacement'?'productId' and x.value->'replacement'?'quantityThousandths'
        and x.value->'replacement'?'pricingMode')
      or jsonb_typeof(x.value->'replacement'->'productId')<>'string'
      or not private.inventory_uuid(x.value->'replacement'->>'productId')
      or jsonb_typeof(x.value->'replacement'->'quantityThousandths')<>'string'
      or coalesce(x.value->'replacement'->>'quantityThousandths','') !~ '^[1-9][0-9]{0,13}$'
      or jsonb_typeof(x.value->'replacement'->'pricingMode')<>'string'
      or x.value->'replacement'->>'pricingMode' not in ('fixed','entered_at_sale')
      or (x.value->'replacement'->>'pricingMode'='fixed' and
        (not(x.value->'replacement'?'priceId') or jsonb_typeof(x.value->'replacement'->'priceId')<>'string'
          or not private.inventory_uuid(x.value->'replacement'->>'priceId') or x.value->'replacement'?'unitPriceCents'))
      or (x.value->'replacement'->>'pricingMode'='entered_at_sale' and
        (not(x.value->'replacement'?'unitPriceCents') or jsonb_typeof(x.value->'replacement'->'unitPriceCents')<>'string'
          or coalesce(x.value->'replacement'->>'unitPriceCents','') !~ '^[1-9][0-9]{0,18}$' or x.value->'replacement'?'priceId'))
  ) or (select count(*) from jsonb_array_elements(payload->'lineCorrections'))<>
       (select count(distinct ((x.value->>'sourceType')||':'||(x.value->>'sourceLineId'))) from jsonb_array_elements(payload->'lineCorrections') x(value)) then
    return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
  end if;

  -- A cash correction later enters the shared custody writer, which locks the
  -- session row FOR UPDATE. Choose that lock before the sale subject lock to
  -- avoid upgrading a held session SHARE lock while another correction waits
  -- on the same sale. If expected_revision differs from this preflight revision,
  -- a predecessor may commit between the tender snapshot and session lock; take
  -- UPDATE conservatively because it can change both the revision and cash.
  -- Eligibility, revision and all economics are re-read after the subject lock.
  requested_cash:=(payload->'effectiveTenderCents'->>'cash')::numeric;
  preflight_revision:=private.sale_amendment_revision(shop,sale_id);
  preflight_cash_before:=coalesce((select t.amount_cents from private.effective_sale_tenders(shop,sale_id) t
    where t.tender_type='cash'),0);
  requires_cash_session_lock:=requested_cash<>preflight_cash_before or expected_revision<>preflight_revision;

  -- Lock order: membership share and operation claim are acquired by begin_operation;
  -- current active session (UPDATE when the preflight predicts a custody write,
  -- an intervening revision, or stale expected revision; otherwise SHARE); sale
  -- subject advisory; expected revision; effective sale state; sorted product
  -- locks; then count-line evidence/claim locks.
  if requires_cash_session_lock then
    select s.* into current_session from public.shop_sessions s where s.shop_id=shop and s.state='active'
      order by s.session_ordinal desc nulls last,s.opened_at desc,s.id desc limit 1 for update;
  else
    select s.* into current_session from public.shop_sessions s where s.shop_id=shop and s.state='active'
      order by s.session_ordinal desc nulls last,s.opened_at desc,s.id desc limit 1 for share;
  end if;
  if current_session.id is null or current_session.id is distinct from op.shop_session_id then
    return private.finish_operation(shop,op_id,'rejected','session_not_active','{}'::jsonb);
  end if;
  perform private.lock_sale_amendment_subject(shop,sale_id);
  revision:=private.sale_amendment_revision(shop,sale_id);
  if revision<>expected_revision then return private.finish_operation(shop,op_id,'rejected','revision_stale','{}'::jsonb); end if;
  select s.* into sale_row from public.sales s where s.shop_id=shop and s.id=sale_id;
  if sale_row.id is null then return private.finish_operation(shop,op_id,'rejected','sale_not_found','{}'::jsonb); end if;
  if sale_row.operation_id=op_id then return private.finish_operation(shop,op_id,'rejected','operation_id_conflict','{}'::jsonb); end if;
  if not exists(select 1 from public.operations source_op where source_op.shop_id=shop
      and source_op.operation_id=sale_row.operation_id and source_op.operation_type='sale.create' and source_op.state='accepted') then
    return private.finish_operation(shop,op_id,'rejected','sale_not_found','{}'::jsonb);
  end if;
  if (select coalesce(sum(l.line_total_cents::numeric),0) from private.effective_sale_lines(shop,sale_id) l)<>sale_row.total_cents::numeric then
    return private.finish_operation(shop,op_id,'rejected','correction_state_unverifiable','{}'::jsonb);
  end if;
  cash_before:=coalesce((select t.amount_cents from private.effective_sale_tenders(shop,sale_id) t where t.tender_type='cash'),0);
  card_before:=coalesce((select t.amount_cents from private.effective_sale_tenders(shop,sale_id) t where t.tender_type='card'),0);
  credit_before:=coalesce((select t.amount_cents from private.effective_sale_tenders(shop,sale_id) t where t.tender_type='credit'),0);
  cash_after:=(payload->'effectiveTenderCents'->>'cash')::numeric;
  card_after:=(payload->'effectiveTenderCents'->>'card')::numeric;
  credit_after:=(payload->'effectiveTenderCents'->>'credit')::numeric;
  if cash_before<0 or card_before<0 or credit_before<0
    or cash_after+card_after+credit_after<>sale_row.total_cents::numeric then
    return private.finish_operation(shop,op_id,'rejected','tender_total_mismatch','{}'::jsonb);
  end if;
  if op.actor_role='worker' and (sale_row.actor_user_id is distinct from actor
      or sale_row.shop_session_id is distinct from current_session.id) then
    return private.finish_operation(shop,op_id,'rejected','not_authorized','{}'::jsonb);
  end if;
  if credit_after<>credit_before then return private.finish_operation(shop,op_id,'rejected','credit_correction_forbidden','{}'::jsonb); end if;
  if op.actor_role='worker' and (credit_before>0 or credit_after>0) then
    return private.finish_operation(shop,op_id,'rejected','credit_correction_forbidden','{}'::jsonb);
  end if;
  cash_delta:=cash_after-cash_before; card_delta:=card_after-card_before;
  if cash_delta+card_delta<>0 then return private.finish_operation(shop,op_id,'rejected','tender_total_mismatch','{}'::jsonb); end if;
  if op.actor_role='worker' and cash_after<cash_before then
    return private.finish_operation(shop,op_id,'rejected','worker_cash_reduction_forbidden','{}'::jsonb);
  end if;

  -- Check every proposed source against the effective line projection before
  -- locking products. The second pass re-reads the same state after locks.
  for item in select value from jsonb_array_elements(payload->'lineCorrections') x(value) loop
    source_kind:=item->>'sourceType'; source_id:=(item->>'sourceLineId')::uuid;
    select l.* into effective_row from private.effective_sale_lines(shop,sale_id) l
      where l.line_id=source_id and l.is_replacement=(source_kind='replacement_line');
    if effective_row.line_id is null or effective_row.quantity<=0 then
      return private.finish_operation(shop,op_id,'rejected','correction_line_not_effective','{}'::jsonb);
    end if;
    product_ids:=array_append(product_ids,effective_row.product_id);
    product_ids:=array_append(product_ids,(item->'replacement'->>'productId')::uuid);
  end loop;
  select coalesce(array_agg(distinct x order by x),'{}'::uuid[]) into product_ids from unnest(product_ids) x where x is not null;
  if cardinality(product_ids)>0 then perform private.inventory_lock_products(shop,product_ids,'update'); end if;

  for item in select value from jsonb_array_elements(payload->'lineCorrections') x(value) loop
    source_kind:=item->>'sourceType'; source_id:=(item->>'sourceLineId')::uuid;
    reverse_thousandths:=(item->>'reverseQuantityThousandths')::numeric;
    reverse_quantity:=reverse_thousandths/1000;
    replacement:=item->'replacement'; replacement_thousandths:=(replacement->>'quantityThousandths')::numeric;
    replacement_quantity:=replacement_thousandths/1000;
    select l.* into effective_row from private.effective_sale_lines(shop,sale_id) l
      where l.line_id=source_id and l.is_replacement=(source_kind='replacement_line');
    if effective_row.line_id is null or reverse_quantity>effective_row.quantity then
      return private.finish_operation(shop,op_id,'rejected','correction_quantity_exceeds_effective','{}'::jsonb);
    end if;
    if source_kind='sale_line' then
      select l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,l.pricing_mode,l.quantity,
        l.unit_price_cents,l.line_total_cents,l.product_price_id into source_row
      from public.sale_lines l where l.shop_id=shop and l.sale_id=sale_id and l.id=source_id;
      select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_quantity,prior_value
      from public.sale_amendment_lines l where l.shop_id=shop and l.sale_id=sale_id and l.line_role='reversed'
        and l.original_sale_line_id=source_id;
    else
      select l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,l.pricing_mode,l.quantity,
        l.unit_price_cents,l.line_total_cents,l.product_price_id into source_row
      from public.sale_amendment_lines l join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
      where l.shop_id=shop and l.sale_id=sale_id and l.id=source_id and l.line_role='replacement';
      select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_quantity,prior_value
      from public.sale_amendment_lines l where l.shop_id=shop and l.sale_id=sale_id and l.line_role='reversed'
        and l.original_amendment_line_id=source_id;
    end if;
    if source_row.id is null or source_row.product_kind<>effective_row.product_kind
      or prior_quantity+reverse_quantity>source_row.quantity then
      return private.finish_operation(shop,op_id,'rejected','correction_quantity_exceeds_effective','{}'::jsonb);
    end if;
    reverse_value:=floor(((prior_quantity+reverse_quantity)*1000*source_row.unit_price_cents+500)/1000)-prior_value;
    if reverse_value<0 or reverse_value>9223372036854775807::numeric then
      return private.finish_operation(shop,op_id,'rejected','amount_out_of_range','{}'::jsonb);
    end if;
    zero_final_remainder:=reverse_value=0 and prior_quantity+reverse_quantity=source_row.quantity
      and prior_value=source_row.line_total_cents;
    if reverse_value=0 and not zero_final_remainder then
      return private.finish_operation(shop,op_id,'rejected','line_amount_invalid','{}'::jsonb);
    end if;

    replacement_price_id:=null;
    select p.* into product_row from public.products p where p.shop_id=shop and p.id=(replacement->>'productId')::uuid;
    if product_row.id is null then return private.finish_operation(shop,op_id,'rejected','product_not_found','{}'::jsonb); end if;
    if not product_row.is_active then return private.finish_operation(shop,op_id,'rejected','product_inactive','{}'::jsonb); end if;
    if product_row.pricing_mode::text<>replacement->>'pricingMode' or product_row.pricing_mode='not_for_sale' then
      return private.finish_operation(shop,op_id,'rejected','line_pricing_mode_mismatch','{}'::jsonb);
    end if;
    if replacement_thousandths%power(10::numeric,3-(select u.max_decimals from public.units u where u.code=product_row.unit_code))<>0 then
      return private.finish_operation(shop,op_id,'rejected','quantity_invalid_for_unit','{}'::jsonb);
    end if;
    if product_row.pricing_mode='fixed' then
      select pp.* into price_row from public.product_prices pp
        where pp.shop_id=shop and pp.product_id=product_row.id and pp.id=(replacement->>'priceId')::uuid for share;
      if price_row.id is null then return private.finish_operation(shop,op_id,'rejected','price_reference_invalid','{}'::jsonb); end if;
      if price_row.superseded_at is not null then return private.finish_operation(shop,op_id,'rejected','price_superseded','{}'::jsonb); end if;
      replacement_price:=price_row.price_cents;
      replacement_price_id:=price_row.id;
    else
      if replacement_thousandths<>1000 then return private.finish_operation(shop,op_id,'rejected','quantity_invalid_for_unit','{}'::jsonb); end if;
      replacement_price:=(replacement->>'unitPriceCents')::numeric;
    end if;
    replacement_total:=floor((replacement_thousandths*replacement_price+500)/1000);
    if replacement_total<1 then return private.finish_operation(shop,op_id,'rejected','line_amount_invalid','{}'::jsonb); end if;
    if replacement_total>9223372036854775807::numeric or replacement_price>9223372036854775807::numeric then
      return private.finish_operation(shop,op_id,'rejected','amount_out_of_range','{}'::jsonb);
    end if;
    if product_row.kind='physical' and private.physical_products_uninitialized(shop,array[product_row.id]) then
      return private.finish_operation(shop,op_id,'rejected','inventory_not_initialized','{}'::jsonb);
    end if;

    select 'not_applicable'::text disposition,null::uuid count_id,null::uuid decision_line_id into overlap_row;
    if source_row.product_kind='physical' then
      select * into overlap_row from private.sale_correction_stock_overlap(shop,sale_id,source_kind,source_id,
        current_session.id,reverse_quantity);
      if overlap_row.disposition='unknown' then
        unknown_stock:=true;
        if op.actor_role='worker' or ack<>'defer_to_count' then
          return private.finish_operation(shop,op_id,'rejected','reconciliation_overlap_unknown','{}'::jsonb);
        end if;
      elsif overlap_row.disposition='capacity_exceeded' then
        return private.finish_operation(shop,op_id,'rejected','reconciliation_overlap_capacity_exceeded','{}'::jsonb);
      end if;
    end if;
    if zero_final_remainder and source_row.product_kind='physical'
      and overlap_row.disposition not in ('not_absorbed','absorbed')
      and not (overlap_row.disposition='unknown' and op.actor_role='owner' and ack='defer_to_count') then
      return private.finish_operation(shop,op_id,'rejected','line_amount_invalid','{}'::jsonb);
    end if;
    line_id:=gen_random_uuid(); replacement_line_id:=gen_random_uuid();
    line_doc:=jsonb_build_object(
      'reversedId',line_id,'replacementId',replacement_line_id,
      'sourceType',source_kind,'sourceLineId',source_id,
      'sourceProductId',source_row.product_id,'sourceProductName',source_row.product_name,
      'sourceProductKind',source_row.product_kind::text,'sourceUnitCode',source_row.unit_code,
      'sourcePricingMode',source_row.pricing_mode::text,'sourceUnitPriceCents',source_row.unit_price_cents::text,
      'sourceProductPriceId',source_row.product_price_id,'reverseQuantity',reverse_quantity::text,
      'reverseValue',reverse_value::text,'replacementProductId',product_row.id,
      'replacementProductName',product_row.name,'replacementProductKind',product_row.kind::text,
      'replacementUnitCode',product_row.unit_code,'replacementPricingMode',product_row.pricing_mode::text,
      'replacementQuantity',case when product_row.pricing_mode='entered_at_sale' then '1' else replacement_quantity::text end,
      'replacementQuantityThousandths',replacement_thousandths::text,
      'replacementUnitPriceCents',replacement_price::text,'replacementTotal',replacement_total::text,
      'replacementPriceId',replacement_price_id,'overlapDisposition',overlap_row.disposition,
      'overlapCountId',case when overlap_row.disposition='absorbed' then overlap_row.count_id else null end,
      'decisionLineId',case when overlap_row.disposition='absorbed' then overlap_row.decision_line_id else null end,
      'reverseInventoryState',case when source_row.product_kind<>'physical' then 'not_applicable'
        when overlap_row.disposition='absorbed' then 'absorbed_by_count'
        when overlap_row.disposition='unknown' then 'deferred_to_count' else 'restore_posted' end,
      'replacementInventoryState',case when product_row.kind='physical' then 'replacement_posted' else 'not_applicable' end
    );
    effect_lines:=effect_lines||jsonb_build_array(line_doc);
    line_delta:=line_delta+replacement_total-reverse_value;
  end loop;
  if ack='defer_to_count' and not unknown_stock then
    return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
  end if;
  if line_delta<>0 or (jsonb_array_length(payload->'lineCorrections')=0 and cash_delta=0 and card_delta=0) then
    return private.finish_operation(shop,op_id,'rejected','correction_value_change_not_supported','{}'::jsonb);
  end if;

  if cash_delta<>0 then
    custody:=private.sale_correction_cash_custody(shop,sale_id,current_session.id);
    if custody='UNKNOWN_UNSAFE' then return private.finish_operation(shop,op_id,'rejected','cash_basis_unverifiable','{}'::jsonb); end if;
    if custody in ('SAME_SESSION_OPEN','CARRIED_UNCOUNTED') then
      select coalesce(sum(m.delta_cents::numeric),0) into cash_before from public.cash_movements m
        where m.shop_id=shop and m.shop_session_id=current_session.id;
      if not private.cash_movement_net_in_bigint_range(cash_before,cash_before+cash_delta) then
        return private.finish_operation(shop,op_id,'rejected','amount_out_of_range','{}'::jsonb);
      end if;
    end if;
  else
    custody:='COUNTED';
  end if;

  -- A recorded closed count can suppress only the exact proved positive
  -- discrepancy. The count line is locked before checking immutable claims.
  for source_row in
    select product_id from (
      select (x.value->>'sourceProductId')::uuid product_id,
        (x.value->>'reverseInventoryState') state,(x.value->>'reverseQuantity')::numeric quantity
      from jsonb_array_elements(effect_lines) x(value)
      union all
      select (x.value->>'replacementProductId')::uuid,
        (x.value->>'replacementInventoryState')::text,-(x.value->>'replacementQuantity')::numeric
      from jsonb_array_elements(effect_lines) x(value)
    ) q where state in ('restore_posted','replacement_posted') group by product_id
  loop
    select coalesce(sum(case when x.value->>'sourceProductId'=source_row.product_id::text
          and x.value->>'reverseInventoryState'='restore_posted' then (x.value->>'reverseQuantity')::numeric else 0 end),0)
      -coalesce(sum(case when x.value->>'replacementProductId'=source_row.product_id::text
          and x.value->>'replacementInventoryState'='replacement_posted' then (x.value->>'replacementQuantity')::numeric else 0 end),0)
      into proposed_stock_delta from jsonb_array_elements(effect_lines) x(value);
    select coalesce(sum(m.quantity_delta),0) into current_stock from public.inventory_movements m
      where m.shop_id=shop and m.product_id=source_row.product_id;
    if current_stock+proposed_stock_delta<0 then
      return private.finish_operation(shop,op_id,'rejected','insufficient_stock','{}'::jsonb);
    end if;
  end loop;

  amendment_id:=gen_random_uuid();
  begin
    perform set_config('avyl.sale_amendment_write',shop::text||':'||sale_id::text||':'||op_id::text,true);
    insert into public.sale_amendments(id,shop_id,sale_id,original_sale_operation_id,original_sale_session_id,
      original_sale_actor_user_id,operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,seq,stock_effect_ack)
    values(amendment_id,shop,sale_id,sale_row.operation_id,sale_row.shop_session_id,sale_row.actor_user_id,
      op_id,current_session.id,actor,op.actor_role,'correction',expected_revision+1,ack);
    perform set_config('avyl.sale_amendment_child_write',shop::text||':'||amendment_id::text,true);
    for line_doc in select value from jsonb_array_elements(effect_lines) x(value) loop
      line_number:=line_number+1;
      insert into public.sale_amendment_lines(id,shop_id,amendment_id,sale_id,line_number,line_role,
        original_sale_line_id,original_amendment_line_id,product_id,product_name,product_kind,unit_code,
        pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id,inventory_effect_state,overlap_count_id)
      values((line_doc->>'reversedId')::uuid,shop,amendment_id,sale_id,line_number,'reversed',
        case when line_doc->>'sourceType'='sale_line' then (line_doc->>'sourceLineId')::uuid else null end,
        case when line_doc->>'sourceType'='replacement_line' then (line_doc->>'sourceLineId')::uuid else null end,
        (line_doc->>'sourceProductId')::uuid,line_doc->>'sourceProductName',(line_doc->>'sourceProductKind')::public.product_kind,
        line_doc->>'sourceUnitCode',(line_doc->>'sourcePricingMode')::public.pricing_mode,
        (line_doc->>'reverseQuantity')::numeric,(line_doc->>'sourceUnitPriceCents')::bigint,
        (line_doc->>'reverseValue')::bigint,nullif(line_doc->>'sourceProductPriceId','')::uuid,
        line_doc->>'reverseInventoryState',nullif(line_doc->>'overlapCountId','')::uuid);
      if line_doc->>'reverseInventoryState'='absorbed_by_count' then
        perform set_config('avyl.sale_amendment_claim_write',shop::text||':'||amendment_id::text,true);
        insert into public.sale_amendment_inventory_overlap_claims(id,shop_id,amendment_id,sale_id,correction_line_id,
          count_id,product_id,decision_line_id,quantity)
        values(gen_random_uuid(),shop,amendment_id,sale_id,(line_doc->>'reversedId')::uuid,
          (line_doc->>'overlapCountId')::uuid,(line_doc->>'sourceProductId')::uuid,
          (line_doc->>'decisionLineId')::uuid,(line_doc->>'reverseQuantity')::numeric);
      end if;
      if line_doc->>'reverseInventoryState'='restore_posted' then
        perform set_config('avyl.inventory_write',shop::text||':'||op_id::text,true);
        insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
          sale_amendment_line_id,operation_id,shop_session_id,actor_user_id)
        values(shop,(line_doc->>'sourceProductId')::uuid,'physical',(line_doc->>'sourceUnitCode'),
          (line_doc->>'reverseQuantity')::numeric,'correction_restore',(line_doc->>'reversedId')::uuid,
          op_id,current_session.id,actor);
      end if;
      line_number:=line_number+1;
      insert into public.sale_amendment_lines(id,shop_id,amendment_id,sale_id,line_number,line_role,
        original_sale_line_id,original_amendment_line_id,product_id,product_name,product_kind,unit_code,
        pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id,inventory_effect_state)
      values((line_doc->>'replacementId')::uuid,shop,amendment_id,sale_id,line_number,'replacement',null,null,
        (line_doc->>'replacementProductId')::uuid,line_doc->>'replacementProductName',
        (line_doc->>'replacementProductKind')::public.product_kind,line_doc->>'replacementUnitCode',
        (line_doc->>'replacementPricingMode')::public.pricing_mode,(line_doc->>'replacementQuantity')::numeric,
        (line_doc->>'replacementUnitPriceCents')::bigint,(line_doc->>'replacementTotal')::bigint,
        nullif(line_doc->>'replacementPriceId','')::uuid,line_doc->>'replacementInventoryState');
      if line_doc->>'replacementInventoryState'='replacement_posted' then
        perform set_config('avyl.inventory_write',shop::text||':'||op_id::text,true);
        insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
          sale_amendment_line_id,operation_id,shop_session_id,actor_user_id)
        values(shop,(line_doc->>'replacementProductId')::uuid,'physical',(line_doc->>'replacementUnitCode'),
          -(line_doc->>'replacementQuantity')::numeric,'correction_replace',(line_doc->>'replacementId')::uuid,
          op_id,current_session.id,actor);
      end if;
    end loop;

    if cash_delta<>0 then
      insert into public.sale_amendment_tenders(id,shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state)
      values(gen_random_uuid(),shop,amendment_id,sale_id,'cash',case when cash_delta>0 then 'reclass_in' else 'reclass_out' end,
        abs(cash_delta)::bigint,case when cash_delta>0 then 1 else -1 end,
        case when custody in ('SAME_SESSION_OPEN','CARRIED_UNCOUNTED') then 'till' else 'outside_till' end);
      if custody in ('SAME_SESSION_OPEN','CARRIED_UNCOUNTED') then
        perform set_config('avyl.cash_write',shop::text||':'||op_id::text,true);
        insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,
          amount_cents,direction,sale_amendment_tender_id)
        select t.shop_id,op_id,current_session.id,actor,'cash_correction',t.amount_cents,
          case when t.direction=1 then 'in' else 'out' end,t.id
        from public.sale_amendment_tenders t where t.shop_id=shop and t.amendment_id=amendment_id and t.tender_type='cash';
      end if;
    end if;
    if card_delta<>0 then
      insert into public.sale_amendment_tenders(id,shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state)
      values(gen_random_uuid(),shop,amendment_id,sale_id,'card',case when card_delta>0 then 'reclass_in' else 'reclass_out' end,
        abs(card_delta)::bigint,case when card_delta>0 then 1 else -1 end,'not_applicable');
    end if;
    return private.finish_operation(shop,op_id,'accepted','sale_corrected',
      jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','sale_amendment','id',amendment_id))));
  exception when unique_violation then
    get stacked diagnostics constraint_name=constraint_name;
    if constraint_name in ('sale_amendments_pkey','sale_amendments_shop_id_operation_id_key') then
      return private.finish_operation(shop,op_id,'rejected','operation_id_conflict','{}'::jsonb);
    end if;
    return private.finish_operation(shop,op_id,'rejected','entity_id_conflict','{}'::jsonb);
  when check_violation then
    get stacked diagnostics error_message=message_text;
    if error_message='reconciliation_overlap_capacity_exceeded' then
      return private.finish_operation(shop,op_id,'rejected','reconciliation_overlap_capacity_exceeded','{}'::jsonb);
    end if;
    raise;
  end;
end
$function$;

create function private.assert_sale_correction_integrity(target_shop uuid,target_operation uuid)
returns void language plpgsql security definer set search_path=''
as $function$
declare op public.operations; event_row public.sale_amendments; event_count bigint; line_count bigint;
begin
  select o.* into op from public.operations o where o.shop_id=target_shop and o.operation_id=target_operation;
  if not found or op.operation_type<>'sale.correct' then return; end if;
  select count(*) into event_count from public.sale_amendments a where a.shop_id=target_shop and a.operation_id=target_operation;
  if op.state='accepted' then
    if event_count<>1 then raise exception 'accepted sale.correct requires one amendment' using errcode='23514'; end if;
    select a.* into event_row from public.sale_amendments a where a.shop_id=target_shop and a.operation_id=target_operation;
    select count(*) into line_count from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=event_row.id;
    if line_count%2<>0 or (line_count>0 and line_count<2)
      or (select count(*) from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=event_row.id and l.line_role='reversed')
         <>(select count(*) from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=event_row.id and l.line_role='replacement')
      or (line_count=0 and not exists(select 1 from public.sale_amendment_tenders t where t.shop_id=target_shop and t.amendment_id=event_row.id)) then
      raise exception 'accepted sale correction line pairing invalid' using errcode='23514';
    end if;
    if exists(select 1 from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=event_row.id
        and l.line_role='reversed' and l.product_kind='physical'
        and ((l.inventory_effect_state='restore_posted' and (select count(*) from public.inventory_movements m
              where m.shop_id=l.shop_id and m.sale_amendment_line_id=l.id and m.movement_type='correction_restore'
                and m.quantity_delta=l.quantity)<>1)
          or (l.inventory_effect_state='absorbed_by_count' and (select count(*) from public.sale_amendment_inventory_overlap_claims c
              where c.shop_id=l.shop_id and c.correction_line_id=l.id and c.count_id=l.overlap_count_id
                and c.quantity=l.quantity)<>1)
          or (l.inventory_effect_state in ('deferred_to_count','not_applicable') and exists(select 1
              from public.inventory_movements m where m.shop_id=l.shop_id and m.sale_amendment_line_id=l.id)))) then
      raise exception 'sale correction restoration effect mismatch' using errcode='23514';
    end if;
    if exists(select 1 from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=event_row.id
        and l.line_role='replacement' and ((l.product_kind='physical' and l.inventory_effect_state='replacement_posted'
          and (select count(*) from public.inventory_movements m where m.shop_id=l.shop_id
            and m.sale_amendment_line_id=l.id and m.movement_type='correction_replace'
            and m.quantity_delta=-l.quantity)<>1)
        or (l.product_kind='physical' and l.inventory_effect_state='not_applicable')
        or (l.product_kind<>'physical' and exists(select 1 from public.inventory_movements m
          where m.shop_id=l.shop_id and m.sale_amendment_line_id=l.id)))) then
      raise exception 'sale correction replacement effect mismatch' using errcode='23514';
    end if;
    if exists(select 1 from public.sale_amendment_inventory_overlap_claims c
        where c.shop_id=target_shop and c.amendment_id=event_row.id and not exists(
          select 1 from public.sale_amendment_lines l where l.shop_id=c.shop_id and l.id=c.correction_line_id
            and l.inventory_effect_state='absorbed_by_count' and l.overlap_count_id=c.count_id
            and l.product_id=c.product_id and l.quantity=c.quantity)) then
      raise exception 'sale correction overlap claim mismatch' using errcode='23514';
    end if;
    if exists(select 1 from public.sale_amendment_tenders t where t.shop_id=target_shop and t.amendment_id=event_row.id
      and ((t.tender_type='cash' and t.custody_state='till' and (select count(*) from public.cash_movements m
            where m.shop_id=t.shop_id and m.sale_amendment_tender_id=t.id and m.movement_type='cash_correction'
              and m.amount_cents=t.amount_cents and m.direction=case when t.direction=1 then 'in' else 'out' end)<>1)
        or (t.tender_type='cash' and t.custody_state='outside_till' and exists(select 1 from public.cash_movements m
            where m.shop_id=t.shop_id and m.sale_amendment_tender_id=t.id))
        or (t.tender_type<>'cash' and exists(select 1 from public.cash_movements m
            where m.shop_id=t.shop_id and m.sale_amendment_tender_id=t.id)))) then
      raise exception 'sale correction cash custody effect mismatch' using errcode='23514';
    end if;
    if exists(select 1 from public.cash_movements m where m.shop_id=target_shop and m.operation_id=target_operation
        and m.movement_type='cash_correction' and not exists(select 1 from public.sale_amendment_tenders t
          join public.sale_amendments a on a.shop_id=t.shop_id and a.id=t.amendment_id
          where t.shop_id=m.shop_id and t.id=m.sale_amendment_tender_id and a.operation_id=target_operation))
      or exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation
        and m.movement_type in ('correction_restore','correction_replace') and not exists(
          select 1 from public.sale_amendment_lines l join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
          where l.shop_id=m.shop_id and l.id=m.sale_amendment_line_id and a.operation_id=target_operation)) then
      raise exception 'sale correction has an unbound financial effect' using errcode='23514';
    end if;
  elsif event_count<>0 or exists(select 1 from public.cash_movements m where m.shop_id=target_shop
      and m.operation_id=target_operation and m.movement_type='cash_correction')
    or exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation
      and m.movement_type in ('correction_restore','correction_replace'))
    or exists(select 1 from public.sale_amendment_inventory_overlap_claims c join public.sale_amendments a
      on a.shop_id=c.shop_id and a.id=c.amendment_id where a.shop_id=target_shop and a.operation_id=target_operation) then
    raise exception 'rejected sale.correct left financial residue' using errcode='23514';
  end if;
end
$function$;

create function private.check_sale_correction_integrity()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare target_shop uuid; target_operation uuid;
begin
  if tg_table_name='operations' then
    target_shop:=new.shop_id; target_operation:=new.operation_id;
  elsif tg_table_name='sale_amendments' then
    target_shop:=new.shop_id; target_operation:=new.operation_id;
  elsif tg_table_name in ('sale_amendment_lines','sale_amendment_tenders') then
    select a.shop_id,a.operation_id into target_shop,target_operation from public.sale_amendments a
      where a.shop_id=new.shop_id and a.id=new.amendment_id;
  elsif tg_table_name='sale_amendment_inventory_overlap_claims' then
    select a.shop_id,a.operation_id into target_shop,target_operation from public.sale_amendments a
      where a.shop_id=new.shop_id and a.id=new.amendment_id;
  elsif tg_table_name='cash_movements' and new.movement_type='cash_correction' then
    target_shop:=new.shop_id; target_operation:=new.operation_id;
  elsif tg_table_name='inventory_movements' and new.movement_type in ('correction_restore','correction_replace') then
    target_shop:=new.shop_id; target_operation:=new.operation_id;
  else
    return null;
  end if;
  perform private.assert_sale_correction_integrity(target_shop,target_operation);
  return null;
end
$function$;

create constraint trigger sale_correction_integrity_from_operation after insert or update on public.operations
  deferrable initially deferred for each row execute function private.check_sale_correction_integrity();
create constraint trigger sale_correction_integrity_from_amendment after insert on public.sale_amendments
  deferrable initially deferred for each row execute function private.check_sale_correction_integrity();
create constraint trigger sale_correction_integrity_from_line after insert on public.sale_amendment_lines
  deferrable initially deferred for each row execute function private.check_sale_correction_integrity();
create constraint trigger sale_correction_integrity_from_tender after insert on public.sale_amendment_tenders
  deferrable initially deferred for each row execute function private.check_sale_correction_integrity();
create constraint trigger sale_correction_integrity_from_claim after insert on public.sale_amendment_inventory_overlap_claims
  deferrable initially deferred for each row execute function private.check_sale_correction_integrity();
create constraint trigger sale_correction_integrity_from_cash after insert on public.cash_movements
  deferrable initially deferred for each row when (new.movement_type='cash_correction')
  execute function private.check_sale_correction_integrity();
create constraint trigger sale_correction_integrity_from_inventory after insert on public.inventory_movements
  deferrable initially deferred for each row when (new.movement_type in ('correction_restore','correction_replace'))
  execute function private.check_sale_correction_integrity();

alter table public.sale_amendment_inventory_overlap_claims enable row level security;
revoke all on public.sale_amendment_inventory_overlap_claims from public,anon,authenticated,service_role;
revoke all on function private.sale_correction_cash_custody(uuid,uuid,uuid),
  private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric),private.guard_sale_amendment_overlap_claim(),
  private.guard_sale_amendment_effect_movement(),private.reject_sale_amendment_overlap_truncate(),
  private.assert_sale_correction_integrity(uuid,uuid),private.check_sale_correction_integrity() from public,anon,authenticated,service_role;
revoke all on function public.correct_sale(jsonb) from public,anon,service_role;
grant execute on function public.correct_sale(jsonb) to authenticated;

-- Existing sale readers must consume the same effective lines and tenders as
-- the correction command. Keep the public payload shape stable.
create function public.sale_effective_line_rows()
returns table(line_id uuid,shop_id uuid,sale_id uuid,line_number smallint,product_id uuid,product_name text,
  product_kind public.product_kind,unit_code text,pricing_mode public.pricing_mode,quantity_thousandths text,
  unit_price_cents text,line_total_cents text,product_price_id uuid)
language sql stable security definer set search_path=''
as $function$
  select e.line_id,s.shop_id,s.id,coalesce(original.line_number,replacement.line_number)::smallint,
    e.product_id,e.product_name,e.product_kind,e.unit_code,
    coalesce(original.pricing_mode,replacement.pricing_mode),
    (e.quantity*1000)::numeric(17,0)::text,
    coalesce(original.unit_price_cents,replacement.unit_price_cents)::text,
    e.line_total_cents::text,coalesce(original.product_price_id,replacement.product_price_id)
  from public.sales s
  cross join lateral private.effective_sale_lines(s.shop_id,s.id) e
  left join public.sale_lines original on not e.is_replacement and original.shop_id=s.shop_id
    and original.sale_id=s.id and original.id=e.line_id
  left join public.sale_amendment_lines replacement on e.is_replacement and replacement.shop_id=s.shop_id
    and replacement.sale_id=s.id and replacement.id=e.line_id and replacement.line_role='replacement'
  where e.quantity>0 and (auth.role()='service_role' or exists(
    select 1 from public.shop_memberships m where m.shop_id=s.shop_id and m.user_id=auth.uid() and m.revoked_at is null
      and (m.role='owner'::public.shop_role or s.actor_user_id=auth.uid())))
$function$;
revoke all on function public.sale_effective_line_rows() from public,anon;
grant execute on function public.sale_effective_line_rows() to authenticated,service_role;
create or replace view public.sale_line_read_view with (security_invoker=true) as
  select * from public.sale_effective_line_rows();

-- Cash consumers must report the corrected canonical tender allocation.
drop view public.sale_tender_view;
drop function private.read_sale_tender_view();
drop view private._sale_tender_view;
create view private._sale_tender_view as
 select s.shop_id,s.id as sale_id,s.operation_id,s.shop_session_id,s.actor_user_id,s.total_cents::text as total_cents,
   coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='cash'),0)::text as cash_amount_cents,
   coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='card'),0)::text as card_amount_cents,
   (count(t.tender_type)>0) as tender_recorded,
   (count(t.tender_type)=0 and o.payload_version=1) as legacy_v1_untendered
 from public.sales s join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id
 left join lateral private.effective_sale_tenders(s.shop_id,s.id) t on true
 group by s.shop_id,s.id,s.operation_id,s.shop_session_id,s.actor_user_id,s.total_cents,o.payload_version;
create function private.read_sale_tender_view() returns setof private._sale_tender_view
language sql stable security definer set search_path='' as $function$
 select v from private._sale_tender_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid()))
  and private.cash_reader_visible(v.shop_id,v.shop_session_id)
$function$;
revoke all on function private.read_sale_tender_view() from public,anon,authenticated,service_role;
grant execute on function private.read_sale_tender_view() to authenticated,service_role;
create view public.sale_tender_view with (security_invoker=true) as select (v).* from private.read_sale_tender_view() v;
revoke all on public.sale_tender_view from public,anon;
grant select on public.sale_tender_view to authenticated,service_role;

alter function public.owner_sales_summary(uuid,text) rename to owner_sales_summary_sprint12;
revoke all on function public.owner_sales_summary_sprint12(uuid,text) from public,anon,authenticated,service_role;
create function public.owner_sales_summary(p_shop_id uuid,p_window text default 'TODAY')
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb; gross numeric; tx bigint; cash numeric; card numeric; credit numeric; unknown_tender numeric;
  products_by_quantity jsonb; products_by_revenue jsonb; recent jsonb; correction_risk boolean;
begin
  result:=public.owner_sales_summary_sprint12(p_shop_id,p_window);
  if result->>'status'<>'AVAILABLE' then return result; end if;
  with chosen as (
    select (s->>'sessionId')::uuid session_id from jsonb_array_elements(result->'sessions') s
  ), rows as (
    select sale.*,op.payload_version,op.actor_role,t.cash,t.card,t.credit
    from public.sales sale join chosen c on c.session_id=sale.shop_session_id
    join public.operations op on op.shop_id=sale.shop_id and op.operation_id=sale.operation_id
    cross join lateral (
      select coalesce(sum(amount_cents::numeric) filter(where method='cash'),0) cash,
        coalesce(sum(amount_cents::numeric) filter(where method='card'),0) card,
        coalesce(sum(amount_cents::numeric) filter(where method='credit'),0) credit
      from public.sale_payments p where p.shop_id=sale.shop_id and p.sale_id=sale.id
    ) t
    where sale.shop_id=p_shop_id
  )
  select coalesce(sum(r.total_cents::numeric),0),count(*)::bigint,
    coalesce(sum(r.cash),0)+coalesce((select sum(t.amount_cents::numeric*t.direction) from public.sale_amendment_tenders t
      join public.sale_amendments a on a.shop_id=t.shop_id and a.id=t.amendment_id
      join chosen c on c.session_id=a.event_session_id where t.shop_id=p_shop_id and t.tender_type='cash'),0),
    coalesce(sum(r.card),0)+coalesce((select sum(t.amount_cents::numeric*t.direction) from public.sale_amendment_tenders t
      join public.sale_amendments a on a.shop_id=t.shop_id and a.id=t.amendment_id
      join chosen c on c.session_id=a.event_session_id where t.shop_id=p_shop_id and t.tender_type='card'),0),
    coalesce(sum(case when r.payload_version=3 then r.credit else 0 end),0),
    coalesce(sum(case when r.payload_version=1 then greatest(r.total_cents::numeric-r.cash-r.card,0) else 0 end),0)
  into gross,tx,cash,card,credit,unknown_tender from rows r;
  select coalesce(jsonb_agg(jsonb_build_object('productId',q.product_id,'productName',q.product_name,
      'unitCode',q.unit_code,'quantityThousandths',q.quantity_thousandths::text,'grossSalesCents',q.gross_cents::text)
      order by q.quantity_thousandths desc,q.product_id),'[]'::jsonb)
  into products_by_quantity
  from (select e.product_id,max(e.product_name) product_name,e.unit_code,(sum(e.quantity)*1000)::bigint quantity_thousandths,
      sum(e.line_total_cents::numeric) gross_cents
    from (
      select l.product_id,l.product_name,l.unit_code,l.quantity quantity,l.line_total_cents::numeric line_total_cents
      from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id
      join jsonb_array_elements(result->'sessions') as session_row(value)
        on (session_row.value->>'sessionId')::uuid=s.shop_session_id
      where l.shop_id=p_shop_id
      union all
      select l.product_id,l.product_name,l.unit_code,
        l.quantity*case when l.line_role='reversed' then -1 else 1 end,
        l.line_total_cents::numeric*case when l.line_role='reversed' then -1 else 1 end
      from public.sale_amendment_lines l join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
      join jsonb_array_elements(result->'sessions') as session_row(value)
        on (session_row.value->>'sessionId')::uuid=a.event_session_id
      where l.shop_id=p_shop_id
    ) e
    group by e.product_id,e.unit_code
    having sum(e.quantity)<>0 or sum(e.line_total_cents)<>0
    order by sum(e.quantity) desc,e.product_id limit 20) q;
  select coalesce(jsonb_agg(jsonb_build_object('productId',q.product_id,'productName',q.product_name,
      'unitCode',q.unit_code,'quantityThousandths',q.quantity_thousandths::text,'grossSalesCents',q.gross_cents::text)
      order by q.gross_cents desc,q.product_id),'[]'::jsonb)
  into products_by_revenue
  from (select e.product_id,max(e.product_name) product_name,e.unit_code,(sum(e.quantity)*1000)::bigint quantity_thousandths,
      sum(e.line_total_cents::numeric) gross_cents
    from (
      select l.product_id,l.product_name,l.unit_code,l.quantity quantity,l.line_total_cents::numeric line_total_cents
      from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id
      join jsonb_array_elements(result->'sessions') as session_row(value)
        on (session_row.value->>'sessionId')::uuid=s.shop_session_id
      where l.shop_id=p_shop_id
      union all
      select l.product_id,l.product_name,l.unit_code,
        l.quantity*case when l.line_role='reversed' then -1 else 1 end,
        l.line_total_cents::numeric*case when l.line_role='reversed' then -1 else 1 end
      from public.sale_amendment_lines l join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
      join jsonb_array_elements(result->'sessions') as session_row(value)
        on (session_row.value->>'sessionId')::uuid=a.event_session_id
      where l.shop_id=p_shop_id
    ) e
    group by e.product_id,e.unit_code
    having sum(e.quantity)<>0 or sum(e.line_total_cents)<>0
    order by sum(e.line_total_cents) desc,e.product_id limit 20) q;
  select coalesce(jsonb_agg(jsonb_build_object('saleId',r.id,'sessionId',r.shop_session_id,'recordedAt',r.recorded_at,
      'grossCents',r.total_cents::text,'cashCents',r.cash::text,'cardCents',r.card::text,
      'creditCents',(case when r.payload_version=3 then r.credit else 0 end)::text,
      'unallocatedTenderCents',(case when r.payload_version=1 then greatest(r.total_cents::numeric-r.cash-r.card,0) else 0 end)::text,
      'actorRole',r.actor_role::text) order by r.recorded_at desc,r.id desc),'[]'::jsonb)
  into recent
  from (select sale.*,op.payload_version,op.actor_role,t.cash,t.card,t.credit
    from public.sales sale join jsonb_array_elements(result->'sessions') as session_row(value)
      on (session_row.value->>'sessionId')::uuid=sale.shop_session_id
    join public.operations op on op.shop_id=sale.shop_id and op.operation_id=sale.operation_id
    cross join lateral (select coalesce(sum(amount_cents::numeric) filter(where method='cash'),0) cash,
        coalesce(sum(amount_cents::numeric) filter(where method='card'),0) card,
        coalesce(sum(amount_cents::numeric) filter(where method='credit'),0) credit
      from public.sale_payments p where p.shop_id=sale.shop_id and p.sale_id=sale.id) t
    where sale.shop_id=p_shop_id order by sale.recorded_at desc,sale.id desc limit 20) r;
  select exists(select 1 from public.operations o join jsonb_array_elements(result->'sessions') as session_row(value)
      on (session_row.value->>'sessionId')::uuid=o.shop_session_id
    where o.shop_id=p_shop_id and o.operation_type='sale.correct' and o.state in ('rejected','needs_attention')
      and private.owner_operation_effect_risk(o.shop_id,o.operation_id,o.operation_type)<>'NO_EXTERNAL_EFFECT') into correction_risk;
  result:=jsonb_set(result,'{grossSalesCents}',to_jsonb(gross::text),true);
  result:=jsonb_set(result,'{transactionCount}',to_jsonb(tx),true);
  result:=jsonb_set(result,'{cashCents}',to_jsonb(cash::text),true);
  result:=jsonb_set(result,'{cardCents}',to_jsonb(card::text),true);
  result:=jsonb_set(result,'{creditCents}',to_jsonb(credit::text),true);
  result:=jsonb_set(result,'{unallocatedTenderCents}',to_jsonb(unknown_tender::text),true);
  result:=jsonb_set(result,'{averageBasketNumeratorCents}',to_jsonb(gross::text),true);
  result:=jsonb_set(result,'{averageBasketDenominator}',to_jsonb(tx),true);
  result:=jsonb_set(result,'{topProductsByQuantity}',products_by_quantity,true);
  result:=jsonb_set(result,'{topProductsByRevenue}',products_by_revenue,true);
  result:=jsonb_set(result,'{recentSales}',recent,true);
  if correction_risk then result:=jsonb_set(result,'{quality}','"NEEDS_ATTENTION"'::jsonb,true); end if;
  return result;
end
$function$;
revoke all on function public.owner_sales_summary(uuid,text) from public,anon,service_role;
grant execute on function public.owner_sales_summary(uuid,text) to authenticated;

alter function public.owner_cash_summary(uuid) rename to owner_cash_summary_sprint12;
revoke all on function public.owner_cash_summary_sprint12(uuid) from public,anon,authenticated,service_role;
create function public.owner_cash_summary(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb; sid uuid; correction_net numeric; correction_unresolved integer;
begin
  result:=public.owner_cash_summary_sprint12(p_shop_id);
  if result->>'status'<>'AVAILABLE' then return result; end if;
  sid:=(result->>'sessionId')::uuid;
  select coalesce(sum(m.delta_cents::numeric),0) into correction_net from public.cash_movements m
    where m.shop_id=p_shop_id and m.shop_session_id=sid and m.movement_type='cash_correction';
  select count(*)::integer into correction_unresolved from public.operations o
    where o.shop_id=p_shop_id and o.shop_session_id=sid and o.operation_type='sale.correct'
      and o.state in ('awaiting_dependencies','needs_attention');
  result:=jsonb_set(result,'{movementTotals,cashCorrectionsNetCents}',to_jsonb(correction_net::text),true);
  result:=jsonb_set(result,'{awaitingCashOperations}',to_jsonb(coalesce((result->>'awaitingCashOperations')::integer,0)+correction_unresolved),true);
  if correction_unresolved>0 and result->>'quality' not in ('NEEDS_ATTENTION','UNKNOWN') then
    result:=jsonb_set(result,'{quality}','"INCOMPLETE"'::jsonb,true);
  end if;
  return result;
end
$function$;
revoke all on function public.owner_cash_summary(uuid) from public,anon,service_role;
grant execute on function public.owner_cash_summary(uuid) to authenticated;

create or replace function private.owner_operation_effect_risk(p_shop_id uuid,p_operation_id uuid,p_operation_type text)
returns text language sql stable security definer set search_path=''
as $function$
  with source as (
    select p.payload,o.state operation_state from (select 1) seed
    left join public.operations o on o.shop_id=p_shop_id and o.operation_id=p_operation_id and o.operation_type=p_operation_type
    left join public.operation_payloads p on p.shop_id=p_shop_id and p.operation_id=p_operation_id
  ), effects as (
    select payload,operation_state,
      case when jsonb_typeof(payload->'lines')='array' then exists(
        select 1 from jsonb_array_elements(payload->'lines') line
        join public.products product on product.shop_id=p_shop_id and product.id=case
          when line->>'productId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then (line->>'productId')::uuid end where product.kind='physical') else false end has_physical,
      case when jsonb_typeof(payload->'payments')='array' then exists(
        select 1 from jsonb_array_elements(payload->'payments') payment where payment->>'method'='cash') else false end has_cash,
      case when jsonb_typeof(payload->'payments')='array' then exists(
        select 1 from jsonb_array_elements(payload->'payments') payment where payment->>'method'='card') else false end has_card
    from source
  )
  select case
    when p_operation_type='sale.correct' and operation_state='rejected' then 'NO_EXTERNAL_EFFECT'
    when p_operation_type='sale.create' then case
      when payload is null or jsonb_typeof(payload->'lines') is distinct from 'array'
        or jsonb_typeof(payload->'payments') is distinct from 'array' then 'UNKNOWN_EFFECT'
      when has_physical and (has_cash or has_card) then 'POSSIBLE_COMBINED'
      when has_physical then 'POSSIBLE_PHYSICAL_GOODS'
      when has_cash then 'POSSIBLE_CASH_CUSTODY'
      when has_card then 'POSSIBLE_EXTERNAL_PAYMENT'
      else 'NO_EXTERNAL_EFFECT' end
    when p_operation_type='sale.correct' then case
      when payload is null or jsonb_typeof(payload->'lineCorrections') is distinct from 'array'
        or jsonb_typeof(payload->'effectiveTenderCents') is distinct from 'object' then 'UNKNOWN_EFFECT'
      when jsonb_array_length(payload->'lineCorrections')>0 then 'POSSIBLE_COMBINED'
      else 'POSSIBLE_CASH_CUSTODY' end
    when p_operation_type='expense.record' then case when payload->>'paymentSource'='till_cash' then 'POSSIBLE_CASH_CUSTODY' when payload->>'paymentSource'='non_till' then 'POSSIBLE_EXTERNAL_PAYMENT' else 'UNKNOWN_EFFECT' end
    when p_operation_type='credit.repayment.record' then case when payload->>'method'='cash' then 'POSSIBLE_CASH_CUSTODY' when payload->>'method'='card' then 'POSSIBLE_EXTERNAL_PAYMENT' else 'UNKNOWN_EFFECT' end
    when p_operation_type='bank_deposit.record' then 'POSSIBLE_CASH_CUSTODY'
    when p_operation_type='purchase.record_emergency' then case when payload->>'paymentSource' in ('till_cash','non_till') then 'POSSIBLE_COMBINED' else 'UNKNOWN_EFFECT' end
    when p_operation_type in ('purchase.receive','inventory.convert','inventory.write_off') then 'POSSIBLE_PHYSICAL_GOODS'
    when p_operation_type in ('cash.count','stock.count_submit','stock.reconciliation_decide','purchase.record','inventory.opening_balance') then 'NO_EXTERNAL_EFFECT'
    else 'UNKNOWN_EFFECT' end from effects
$function$;
revoke all on function private.owner_operation_effect_risk(uuid,uuid,text) from public,anon,authenticated,service_role;

alter function private.assert_closing_regime_capabilities() rename to assert_closing_regime_capabilities_sprint13pre;
do $migration$
declare definition text;
begin
  definition:=pg_catalog.pg_get_functiondef('private.assert_closing_regime_capabilities_sprint13pre()'::regprocedure);
  definition:=replace(definition,'74030c9ba7c13f6eef863d8017a9db6a01bef3b4e4e698baf95e686f6db91a69','f7556ac8a905f0d1439d1d172a92b73e00129d02388b284b65837944efa45dd4');
  execute definition;
end
$migration$;
create function private.assert_sprint13c_capabilities()
returns void language plpgsql security definer set search_path=''
as $function$
declare actual text; function_spec record;
begin
  if (select count(*) from public.operation_types t where t.code='sale.correct' and t.min_payload_version=1 and t.max_payload_version=1)<>1
    or exists(select 1 from public.operation_types t where t.code='sale.refund') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='sale_correction_operation_domain_invalid';
  end if;
  if not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.cash_movements'::regclass
      and c.conname='cash_movements_movement_type_check' and c.contype='c' and c.convalidated
      and pg_catalog.pg_get_constraintdef(c.oid)='CHECK ((movement_type = ANY (ARRAY[''cash_sale''::text, ''cash_expense''::text, ''bank_deposit''::text, ''cash_repayment''::text, ''cash_correction''::text])))')
    or not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.inventory_movements'::regclass
      and c.conname='inventory_movements_movement_type_check' and c.contype='c' and c.convalidated
      and pg_catalog.pg_get_constraintdef(c.oid)='CHECK ((movement_type = ANY (ARRAY[''opening_balance''::text, ''receipt''::text, ''conversion_output''::text, ''sale''::text, ''conversion_input''::text, ''write_off''::text, ''count_adjustment''::text, ''correction_restore''::text, ''correction_replace''::text])))') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='sale_correction_movement_domain_invalid';
  end if;
  if exists(select 1 from pg_catalog.pg_proc p
      cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
    where p.oid in ('private.cash_session_basis(uuid,uuid)'::regprocedure,
        'private.cash_session_basis_legacy(uuid,uuid)'::regprocedure)
      and acl.privilege_type='EXECUTE'
      and (acl.grantee=0 or acl.grantee in (select r.oid from pg_catalog.pg_roles r
        where r.rolname in ('anon','authenticated','service_role')))) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='cash_session_basis_acl_invalid';
  end if;
  if has_table_privilege('authenticated','public.sale_amendment_inventory_overlap_claims','INSERT')
    or has_table_privilege('service_role','public.sale_amendment_inventory_overlap_claims','INSERT')
    or has_table_privilege('anon','public.sale_amendment_inventory_overlap_claims','INSERT')
    or has_table_privilege('authenticated','public.sale_amendments','INSERT')
    or has_table_privilege('service_role','public.sale_amendments','INSERT')
    or has_table_privilege('anon','public.sale_amendments','INSERT')
    or has_table_privilege('authenticated','public.sale_amendment_lines','INSERT')
    or has_table_privilege('service_role','public.sale_amendment_lines','INSERT')
    or has_table_privilege('anon','public.sale_amendment_lines','INSERT')
    or has_table_privilege('authenticated','public.sale_amendment_tenders','INSERT')
    or has_table_privilege('service_role','public.sale_amendment_tenders','INSERT')
    or has_table_privilege('anon','public.sale_amendment_tenders','INSERT')
    or exists(select 1 from (values
        ('public.sale_amendments'::regclass),('public.sale_amendment_lines'::regclass),
        ('public.sale_amendment_tenders'::regclass),('public.sale_amendment_inventory_overlap_claims'::regclass),
        ('public.cash_movements'::regclass),('public.inventory_movements'::regclass)
      ) tables(relid) cross join (values('anon'::name,'INSERT'::text),('authenticated'::name,'INSERT'::text),
        ('service_role'::name,'INSERT'::text)) writers(role_name,privilege)
      where tables.relid in ('public.cash_movements'::regclass,'public.inventory_movements'::regclass)
        and has_table_privilege(writers.role_name,tables.relid,writers.privilege))
    or exists(select 1 from (values
        ('public.sale_amendments'::regclass),('public.sale_amendment_lines'::regclass),
        ('public.sale_amendment_tenders'::regclass),('public.sale_amendment_inventory_overlap_claims'::regclass),
        ('public.cash_movements'::regclass),('public.inventory_movements'::regclass)
      ) tables(relid) cross join (values('anon'::name,'UPDATE'::text),('anon'::name,'DELETE'::text),('anon'::name,'TRUNCATE'::text),
        ('authenticated'::name,'UPDATE'::text),('authenticated'::name,'DELETE'::text),('authenticated'::name,'TRUNCATE'::text),
        ('service_role'::name,'UPDATE'::text),('service_role'::name,'DELETE'::text),('service_role'::name,'TRUNCATE'::text)) writers(role_name,privilege)
      where has_table_privilege(writers.role_name,tables.relid,writers.privilege)) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='sale_correction_direct_write_authority_present';
  end if;
  if has_function_privilege('anon','public.correct_sale(jsonb)','EXECUTE')
    or has_function_privilege('service_role','public.correct_sale(jsonb)','EXECUTE')
    or not has_function_privilege('authenticated','public.correct_sale(jsonb)','EXECUTE') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='sale_correction_command_authority_invalid';
  end if;
  if not (select relrowsecurity from pg_catalog.pg_class where oid='public.sale_amendment_inventory_overlap_claims'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='public.sale_amendment_inventory_overlap_claims'::regclass
      and t.tgname='sale_amendment_inventory_claim_guard' and t.tgenabled<>'D' and t.tgfoid='private.guard_sale_amendment_overlap_claim()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='public.sale_amendment_inventory_overlap_claims'::regclass
      and t.tgname='sale_amendment_inventory_claim_no_truncate' and t.tgenabled in ('O','A') and t.tgtype=34
      and t.tgfoid='private.reject_sale_amendment_overlap_truncate()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='public.cash_movements'::regclass
      and t.tgname='cash_movements_correction_source_guard' and t.tgenabled<>'D'
      and t.tgfoid='private.guard_sale_amendment_effect_movement()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='public.inventory_movements'::regclass
      and t.tgname='inventory_movements_correction_source_guard' and t.tgenabled<>'D'
      and t.tgfoid='private.guard_sale_amendment_effect_movement()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='public.operations'::regclass
      and t.tgname='sale_correction_integrity_from_operation' and t.tgenabled<>'D' and t.tgdeferrable and t.tginitdeferred
      and t.tgfoid='private.check_sale_correction_integrity()'::regprocedure) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='sale_correction_integrity_guard_invalid';
  end if;
  if exists(select 1 from (values
      ('public.operations'::regclass,'sale_correction_integrity_from_operation'),
      ('public.sale_amendments'::regclass,'sale_correction_integrity_from_amendment'),
      ('public.sale_amendment_lines'::regclass,'sale_correction_integrity_from_line'),
      ('public.sale_amendment_tenders'::regclass,'sale_correction_integrity_from_tender'),
      ('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_correction_integrity_from_claim'),
      ('public.cash_movements'::regclass,'sale_correction_integrity_from_cash'),
      ('public.inventory_movements'::regclass,'sale_correction_integrity_from_inventory')
    ) required(relid,name) where not exists(select 1 from pg_catalog.pg_trigger t
      where t.tgrelid=required.relid and t.tgname=required.name and t.tgenabled<>'D'
        and t.tgdeferrable and t.tginitdeferred and t.tgfoid='private.check_sale_correction_integrity()'::regprocedure)) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='sale_correction_deferred_assertion_trigger_set_invalid';
  end if;
  if not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.sale_amendments'::regclass
      and c.conname='sale_amendments_operation_fkey' and c.contype='f' and c.convalidated
      and c.confrelid='public.operations'::regclass
      and (select array_agg(a.attname::text order by k.ordinality) from unnest(c.conkey) with ordinality k(attnum,ordinality)
        join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum)=array['shop_id','operation_id','event_session_id','actor_user_id','actor_role']::text[]
      and (select array_agg(a.attname::text order by k.ordinality) from unnest(c.confkey) with ordinality k(attnum,ordinality)
        join pg_catalog.pg_attribute a on a.attrelid=c.confrelid and a.attnum=k.attnum)=array['shop_id','operation_id','shop_session_id','actor_user_id','actor_role']::text[])
    or not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.sale_amendment_inventory_overlap_claims'::regclass
      and c.conname='sale_amendment_inventory_claim_count_line_fkey' and c.contype='f' and c.convalidated
      and c.confrelid='public.stock_count_lines'::regclass
      and (select array_agg(a.attname::text order by k.ordinality) from unnest(c.conkey) with ordinality k(attnum,ordinality)
        join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum)=array['shop_id','count_id','product_id']::text[]
      and (select array_agg(a.attname::text order by k.ordinality) from unnest(c.confkey) with ordinality k(attnum,ordinality)
        join pg_catalog.pg_attribute a on a.attrelid=c.confrelid and a.attnum=k.attnum)=array['shop_id','count_id','product_id']::text[])
    or not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.inventory_movements'::regclass
      and c.conname='inventory_movements_amendment_source_fkey' and c.contype='f' and c.convalidated
      and c.confrelid='public.sale_amendment_lines'::regclass
      and (select array_agg(a.attname::text order by k.ordinality) from unnest(c.conkey) with ordinality k(attnum,ordinality)
        join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum)=array['shop_id','sale_amendment_line_id']::text[]
      and (select array_agg(a.attname::text order by k.ordinality) from unnest(c.confkey) with ordinality k(attnum,ordinality)
        join pg_catalog.pg_attribute a on a.attrelid=c.confrelid and a.attnum=k.attnum)=array['shop_id','id']::text[])
    or not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.cash_movements'::regclass
      and c.conname='cash_movements_amendment_tender_fkey' and c.contype='f' and c.convalidated
      and c.confrelid='public.sale_amendment_tenders'::regclass
      and (select array_agg(a.attname::text order by k.ordinality) from unnest(c.conkey) with ordinality k(attnum,ordinality)
        join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum)=array['shop_id','sale_amendment_tender_id']::text[]
      and (select array_agg(a.attname::text order by k.ordinality) from unnest(c.confkey) with ordinality k(attnum,ordinality)
        join pg_catalog.pg_attribute a on a.attrelid=c.confrelid and a.attnum=k.attnum)=array['shop_id','id']::text[]) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='sale_correction_relational_binding_invalid';
  end if;
  if exists(select 1 from (values
      ('public.sale_amendments'::regclass,'sale_amendments_original_sale_fkey','public.sales'::regclass,
        array['shop_id','sale_id','original_sale_operation_id','original_sale_session_id','original_sale_actor_user_id']::text[],
        array['shop_id','id','operation_id','shop_session_id','actor_user_id']::text[]),
      ('public.sale_amendments'::regclass,'sale_amendments_event_session_fkey','public.shop_sessions'::regclass,
        array['event_session_id','shop_id']::text[],array['id','shop_id']::text[]),
      ('public.sale_amendment_lines'::regclass,'sale_amendment_lines_event_fkey','public.sale_amendments'::regclass,
        array['shop_id','amendment_id','sale_id']::text[],array['shop_id','id','sale_id']::text[]),
      ('public.sale_amendment_lines'::regclass,'sale_amendment_lines_original_fkey','public.sale_lines'::regclass,
        array['shop_id','original_sale_line_id','sale_id']::text[],array['shop_id','id','sale_id']::text[]),
      ('public.sale_amendment_lines'::regclass,'sale_amendment_lines_product_snapshot_fkey','public.products'::regclass,
        array['product_id','shop_id','product_kind','unit_code','pricing_mode']::text[],
        array['id','shop_id','kind','unit_code','pricing_mode']::text[]),
      ('public.sale_amendment_lines'::regclass,'sale_amendment_lines_price_provenance_fkey','public.product_prices'::regclass,
        array['product_price_id','product_id','shop_id','unit_price_cents']::text[],
        array['id','product_id','shop_id','price_cents']::text[]),
      ('public.sale_amendment_lines'::regclass,'sale_amendment_lines_prior_amendment_fkey','public.sale_amendment_lines'::regclass,
        array['shop_id','original_amendment_line_id','sale_id']::text[],array['shop_id','id','sale_id']::text[]),
      ('public.sale_amendment_lines'::regclass,'sale_amendment_lines_overlap_count_fkey','public.stock_counts'::regclass,
        array['shop_id','overlap_count_id']::text[],array['shop_id','id']::text[]),
      ('public.sale_amendment_tenders'::regclass,'sale_amendment_tenders_event_fkey','public.sale_amendments'::regclass,
        array['shop_id','amendment_id','sale_id']::text[],array['shop_id','id','sale_id']::text[]),
      ('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_amendment_inventory_claim_event_fkey','public.sale_amendments'::regclass,
        array['shop_id','amendment_id','sale_id']::text[],array['shop_id','id','sale_id']::text[]),
      ('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_amendment_inventory_claim_line_fkey','public.sale_amendment_lines'::regclass,
        array['shop_id','correction_line_id']::text[],array['shop_id','id']::text[]),
      ('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_amendment_inventory_claim_decision_fkey','public.stock_reconciliation_decision_lines'::regclass,
        array['shop_id','decision_line_id']::text[],array['shop_id','id']::text[])
    ) expected(local_rel,constraint_name,referenced_rel,local_columns,referenced_columns)
    where not exists(select 1 from pg_catalog.pg_constraint c
      where c.conrelid=expected.local_rel and c.conname=expected.constraint_name and c.contype='f'
        and c.convalidated and c.confrelid=expected.referenced_rel
        and (select array_agg(a.attname::text order by k.ordinality)
          from unnest(c.conkey) with ordinality k(attnum,ordinality)
          join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum)=expected.local_columns
        and (select array_agg(a.attname::text order by k.ordinality)
          from unnest(c.confkey) with ordinality k(attnum,ordinality)
          join pg_catalog.pg_attribute a on a.attrelid=c.confrelid and a.attnum=k.attnum)=expected.referenced_columns)) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_exact_binding_invalid';
  end if;
  for function_spec in select * from (values
    ('private.operation_execution_policy(text,integer)'::regprocedure,'OPERATION_POLICY','336555ecf964a4a61ec62867fb3bdb29c573aa925341f0ef2af03ff8277f5732'),
    ('private.cash_session_basis(uuid,uuid)'::regprocedure,'CASH_SESSION_BASIS','f7556ac8a905f0d1439d1d172a92b73e00129d02388b284b65837944efa45dd4'),
    ('public.correct_sale(jsonb)'::regprocedure,'CORRECTION_COMMAND','8aa782c27b0b9e6575fec7efbb4c8575fb497fd5c08acb16bde644127e2a55f3'),
    ('private.read_sale_tender_view()'::regprocedure,'CORRECTION_TENDER_READ','27031f9ca0bcb830a450c9c5841e74804984a0737a645d72981383023cc63818'),
    ('private.sale_correction_cash_custody(uuid,uuid,uuid)'::regprocedure,'CASH_CUSTODY','ddcdf66076c6bb02a41bae0e5aad62a0b18c908e65755701ddeea413ed4b1d72'),
    ('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure,'STOCK_OVERLAP','63c97826dc72ded4fd0fd0348203ab0d4ff0b114bc696120b526106716951056'),
    ('private.assert_amendment_event(uuid,uuid)'::regprocedure,'AMENDMENT_ASSERTION','9dfca90d00b454743ffb320da9c4d5a163ecaf6141310e31aa1c0fd5a1b87c99'),
    ('private.assert_sale_correction_integrity(uuid,uuid)'::regprocedure,'CORRECTION_ASSERTION','f075590b57b3171a1c55915093ec2321b77cd7f4c35f43e39138fd6493049fd5'),
    ('private.guard_sale_amendment_effect_movement()'::regprocedure,'EFFECT_IMMUTABILITY','82b4229fdb89fbdaf56e58400f54bbc53240a959a14814135bbb52caaf0a8ad5'),
    ('private.guard_sale_amendment_overlap_claim()'::regprocedure,'CLAIM_CAPACITY','477e1ddd2c0221edf8dadce29c1236256eef6a197a10f783802f1541fb4b0fc7'),
    ('private.guard_sale_amendment_child_write()'::regprocedure,'CHILD_IMMUTABILITY','c65a2898944eee1b5493771f1570efcf48270319b9855fbf6cf4a3d1c302ee6b'),
    ('private.reject_sale_amendment_overlap_truncate()'::regprocedure,'CLAIM_NO_TRUNCATE','c288d13f6249ec2f275a32385610daf55ed4e50cae1a4b59ef949f6c45a117dd'),
    ('private.guard_inventory_movement()'::regprocedure,'INVENTORY_AUTHORITY','015110e7103aa1e6538e4389bd7fc8e0ad65dc9b8b996ad63ff9eeb8a0486a43'),
    ('private.check_sale_correction_integrity()'::regprocedure,'DEFERRED_ASSERTION','d92bfc08abd03beadfb0270f7b5b9b0292ab11943a589b28f0e7153d9f128f6d'),
    ('private.effective_sale_lines(uuid,uuid)'::regprocedure,'EFFECTIVE_LINES','28a72798c4620ffb7be3f48b63e6c43e1c616d50e74a70353905524e2b19b1e5'),
    ('private.effective_sale_tenders(uuid,uuid)'::regprocedure,'EFFECTIVE_TENDERS','1d1c7aeef06f240a50d4d292b321637877ca996eeb86e3bfa38767c2bb9a73c8')
  ) f(function_oid,code,expected_fingerprint) loop
    select encode(extensions.digest(pg_catalog.pg_get_functiondef(function_spec.function_oid::oid),'sha256'),'hex') into actual;
    if actual is distinct from function_spec.expected_fingerprint then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='sale_correction_function_semantics_invalid:'||function_spec.code||':'||coalesce(actual,'missing');
    end if;
  end loop;
end
$function$;
revoke all on function private.assert_sprint13c_capabilities() from public,anon,authenticated,service_role;

create or replace function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path=''
as $function$
begin
  perform private.assert_closing_regime_capabilities_sprint13pre();
  perform private.assert_sprint13c_capabilities();
end
$function$;
revoke all on function private.assert_closing_regime_capabilities_sprint13pre(),
  private.assert_closing_regime_capabilities() from public,anon,authenticated,service_role;
grant execute on function private.assert_closing_regime_capabilities() to service_role;

commit;



