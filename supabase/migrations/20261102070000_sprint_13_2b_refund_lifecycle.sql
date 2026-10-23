-- Sprint 13.2B part 1: preserve unresolved positive count decisions as ambiguous.
-- The revised overlap helper keeps every established branch and mutation anchor.
begin;

create or replace function private.stock_count_line_decision_state(target_shop uuid,target_count uuid,target_product uuid)
returns text language sql stable security definer set search_path=''
as $function$
  select case
    when exists(select 1 from public.stock_reconciliation_decision_lines dl
      where dl.shop_id=target_shop and dl.count_id=target_count and dl.product_id=target_product
        and dl.decision='approve') then 'approved'
    when exists(select 1 from public.stock_reconciliation_decision_lines dl
      where dl.shop_id=target_shop and dl.count_id=target_count and dl.product_id=target_product
        and dl.decision='reject') then 'rejected'
    when exists(select 1 from public.stock_counts c
      join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id
      where c.shop_id=target_shop and c.id=target_count and l.product_id=target_product
        and not exists(select 1 from public.stock_reconciliation_decision_lines dl
          where dl.shop_id=c.shop_id and dl.count_id=c.id and dl.product_id=l.product_id)
        and not exists(select 1 from public.stock_counts newer
          join public.stock_count_lines nl on nl.shop_id=newer.shop_id and nl.count_id=newer.id and nl.product_id=l.product_id
          where newer.shop_id=c.shop_id and newer.shop_count_ordinal>c.shop_count_ordinal and newer.validity='valid')
        and not exists(select 1 from public.stock_counts newer
          join public.stock_count_scope_exclusions ex on ex.shop_id=newer.shop_id and ex.count_id=newer.id and ex.product_id=l.product_id
          where newer.shop_id=c.shop_id and newer.shop_count_ordinal>c.shop_count_ordinal and newer.validity='valid'
            and ex.exclusion_reason='inactive_zero_expected')) then 'pending'
    when exists(select 1 from public.stock_counts c
      join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id
      where c.shop_id=target_shop and c.id=target_count and l.product_id=target_product
        and not exists(select 1 from public.stock_reconciliation_decision_lines dl
          where dl.shop_id=c.shop_id and dl.count_id=c.id and dl.product_id=l.product_id)) then 'superseded_undecided'
    else 'pending'
  end
$function$;
revoke all on function private.stock_count_line_decision_state(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Deliberately repin the inherited 13.0C capability assertion. Preserve all
-- of its existing assertions and add an exact fingerprint for the new state
-- classifier; the replacement helper remains non-callable by API roles.
do $capability_patch$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  source:=pg_catalog.replace(source,
    '63c97826dc72ded4fd0fd0348203ab0d4ff0b114bc696120b526106716951056',
    '9de4bdbf1f758331b72d725a9488e87c8a1571da6a22ecced090b5a42adec17e');
  source:=pg_catalog.replace(source,
    $needle$    ('private.assert_amendment_event(uuid,uuid)'::regprocedure,'AMENDMENT_ASSERTION','9dfca90d00b454743ffb320da9c4d5a163ecaf6141310e31aa1c0fd5a1b87c99'),$needle$,
    $replacement$    ('private.stock_count_line_decision_state(uuid,uuid,uuid)'::regprocedure,'STOCK_DECISION_STATE','b86d52c5b0020617958848ffe84f6faf37ca982daacaeffc872cb1e5553ee144'),
    ('private.assert_amendment_event(uuid,uuid)'::regprocedure,'AMENDMENT_ASSERTION','9dfca90d00b454743ffb320da9c4d5a163ecaf6141310e31aa1c0fd5a1b87c99'),$replacement$);
  if source not like '%9de4bdbf1f758331b72d725a9488e87c8a1571da6a22ecced090b5a42adec17e%'
    or source not like '%STOCK_DECISION_STATE%' then
    raise exception 'sprint13c_capability_repin_failed' using errcode='P0001';
  end if;
  execute source;
end
$capability_patch$;
revoke all on function private.assert_sprint13c_capabilities() from public,anon,authenticated,service_role;

create or replace function private.sale_correction_stock_overlap(target_shop uuid,target_sale uuid,target_source_kind text,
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
    if count_line.difference<=0 then
      saw_not_absorbed:=true;
      not_absorbed_count_id:=candidate.id;
      continue;
    end if;
    if decision.id is null then
      if private.stock_count_line_decision_state(target_shop,candidate.id,source_product)='pending' then
        saw_unknown:=true;
      else
        saw_not_absorbed:=true;
        not_absorbed_count_id:=candidate.id;
      end if;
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

-- Refund plan and lifecycle relations (design §8.1–§8.7).
create table if not exists private.sale_refund_authorizations (
  shop_id uuid not null,
  id uuid not null,
  sale_id uuid not null,
  operation_id uuid not null,
  authorization_session_id uuid not null,
  authorized_by uuid not null,
  authorized_role public.shop_role not null check(authorized_role='owner'),
  expected_revision bigint not null check(expected_revision>=0),
  refund_value_cents bigint not null check(refund_value_cents>0),
  cash_reversal_cents bigint not null check(cash_reversal_cents>=0),
  card_reversal_cents bigint not null check(card_reversal_cents>=0),
  credit_reversal_cents bigint not null check(credit_reversal_cents>=0),
  planned_reduction_cents bigint not null check(planned_reduction_cents>=0),
  reimb_cash_cents bigint not null check(reimb_cash_cents>=0),
  reimb_card_cents bigint not null check(reimb_card_cents>=0),
  stock_effect_ack text not null check(stock_effect_ack in ('none','defer_to_count')),
  reason_code text not null check(reason_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  authorized_at timestamptz not null,
  expires_at timestamptz not null,
  creation_xid xid8 not null,
  current_state text not null check(current_state in ('authorized','executing','executed','completed','cancelled')),
  state_seq integer not null check(state_seq>=0),
  primary key(shop_id,id), unique(shop_id,operation_id), unique(shop_id,id,sale_id),
  unique(shop_id,id,sale_id,creation_xid), unique(shop_id,id,sale_id,credit_reversal_cents,creation_xid),
  foreign key(shop_id,operation_id,authorization_session_id,authorized_by,authorized_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict,
  foreign key(shop_id,sale_id) references public.sales(shop_id,id) on delete restrict,
  check(cash_reversal_cents::numeric+card_reversal_cents::numeric+credit_reversal_cents::numeric=refund_value_cents::numeric),
  check(planned_reduction_cents<=credit_reversal_cents),
  check(reimb_cash_cents::numeric+reimb_card_cents::numeric=credit_reversal_cents::numeric-planned_reduction_cents::numeric),
  check(expires_at>authorized_at), check(state_seq<>0 or current_state='authorized')
);
create unique index if not exists sale_refund_authorizations_open_sale_uidx
  on private.sale_refund_authorizations(shop_id,sale_id)
  where current_state in ('authorized','executing','executed');

create table if not exists private.sale_refund_authorization_credit (
  shop_id uuid not null, authorization_id uuid not null, sale_id uuid not null,
  customer_id uuid not null, obligation_id uuid not null,
  credit_reversal_cents bigint not null check(credit_reversal_cents>0), creation_xid xid8 not null,
  primary key(shop_id,authorization_id), unique(shop_id,authorization_id,sale_id,customer_id,obligation_id),
  foreign key(shop_id,authorization_id,sale_id,credit_reversal_cents,creation_xid)
    references private.sale_refund_authorizations(shop_id,id,sale_id,credit_reversal_cents,creation_xid) on delete restrict,
  foreign key(shop_id,customer_id,obligation_id,sale_id)
    references public.credit_obligations(shop_id,customer_id,id,sale_id) on delete restrict
);

create table if not exists private.sale_refund_authorization_legs (
  shop_id uuid not null, authorization_id uuid not null, sale_id uuid not null,
  method text not null check(method in ('cash','card')),
  tender_reversal_cents bigint not null check(tender_reversal_cents>=0),
  reimbursement_cents bigint not null check(reimbursement_cents>=0),
  amount_cents bigint generated always as(tender_reversal_cents+reimbursement_cents) stored check(amount_cents>0),
  creation_xid xid8 not null,
  primary key(shop_id,authorization_id,method),
  unique(shop_id,authorization_id,sale_id,method,amount_cents),
  unique(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,amount_cents),
  foreign key(shop_id,authorization_id,sale_id,creation_xid)
    references private.sale_refund_authorizations(shop_id,id,sale_id,creation_xid) on delete restrict
);

create table if not exists private.sale_refund_authorization_lines (
  shop_id uuid not null, authorization_id uuid not null, sale_id uuid not null,
  line_number smallint not null check(line_number between 1 and 200),
  source_type text not null check(source_type in ('sale_line','amendment_replacement')),
  original_sale_line_id uuid, original_amendment_line_id uuid,
  product_id uuid not null, product_kind public.product_kind not null,
  quantity numeric(14,3) not null check(quantity>0), planned_value_cents bigint not null check(planned_value_cents>=0),
  return_disposition text not null check(return_disposition in ('returned_sellable','returned_damaged','returned_expired','not_returned','digital')),
  creation_xid xid8 not null,
  primary key(shop_id,authorization_id,line_number),
  foreign key(shop_id,authorization_id,sale_id,creation_xid)
    references private.sale_refund_authorizations(shop_id,id,sale_id,creation_xid) on delete restrict,
  foreign key(shop_id,original_sale_line_id,sale_id) references public.sale_lines(shop_id,id,sale_id) on delete restrict,
  foreign key(shop_id,original_amendment_line_id,sale_id) references public.sale_amendment_lines(shop_id,id,sale_id) on delete restrict,
  foreign key(product_id,shop_id) references public.products(id,shop_id) on delete restrict,
  check((source_type='sale_line' and original_sale_line_id is not null and original_amendment_line_id is null)
    or (source_type='amendment_replacement' and original_amendment_line_id is not null and original_sale_line_id is null)),
  check((product_kind='physical')=(return_disposition<>'digital'))
);
create unique index if not exists sale_refund_lines_sale_source_uidx on private.sale_refund_authorization_lines(shop_id,authorization_id,original_sale_line_id) where original_sale_line_id is not null;
create unique index if not exists sale_refund_lines_amendment_source_uidx on private.sale_refund_authorization_lines(shop_id,authorization_id,original_amendment_line_id) where original_amendment_line_id is not null;

create table if not exists private.sale_refund_authorization_transitions (
  shop_id uuid not null, authorization_id uuid not null, sale_id uuid not null,
  seq integer not null check(seq>=1), from_state text not null, to_state text not null,
  operation_id uuid not null, session_id uuid not null, actor_user_id uuid not null,
  actor_role public.shop_role not null, reason_code text not null check(reason_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  recorded_at timestamptz not null, creation_xid xid8 not null,
  primary key(shop_id,authorization_id,seq),
  foreign key(shop_id,authorization_id,sale_id) references private.sale_refund_authorizations(shop_id,id,sale_id) on delete restrict,
  foreign key(shop_id,operation_id,session_id,actor_user_id,actor_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict,
  check((seq=1)=(from_state='none')),
  check((from_state,to_state) in (('none','authorized'),('authorized','completed'),('authorized','executing'),
    ('executing','authorized'),('executing','executed'),('executed','completed'),('authorized','cancelled')))
);
-- A zero-leg authorization may create two ordered transition events in its
-- single operation (none -> authorized -> completed).  Keep operation and
-- event identity qualified, while the trigger below limits that exception to
-- this one legitimate path.
alter table private.sale_refund_authorization_transitions
  drop constraint if exists sale_refund_authorization_transitions_shop_id_operation_id_key;
alter table private.sale_refund_authorization_transitions
  add constraint sale_refund_transition_operation_event_unique
  unique(shop_id,operation_id,authorization_id,seq);

create table if not exists private.sale_refund_attempts (
  shop_id uuid not null, id uuid not null, authorization_id uuid not null, sale_id uuid not null,
  method text not null check(method in ('cash','card')), amount_cents bigint not null check(amount_cents>0),
  start_operation_id uuid not null, execution_session_id uuid not null, started_by uuid not null,
  started_role public.shop_role not null check(started_role in ('owner','worker')),
  authority_basis text not null check(authority_basis in ('authoriser_active','execution_in_progress')),
  started_at timestamptz not null, outcome text not null check(outcome in ('unresolved','executed','not_executed')),
  resolved_report_seq integer, creation_xid xid8 not null,
  primary key(shop_id,id), unique(shop_id,start_operation_id), unique(shop_id,id,authorization_id,sale_id),
  unique(shop_id,id,authorization_id,sale_id,method,amount_cents,execution_session_id,outcome),
  foreign key(shop_id,authorization_id,sale_id,method,amount_cents)
    references private.sale_refund_authorization_legs(shop_id,authorization_id,sale_id,method,amount_cents) on delete restrict,
  foreign key(shop_id,start_operation_id,execution_session_id,started_by,started_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict,
  check((outcome='unresolved')=(resolved_report_seq is null))
);
create unique index if not exists sale_refund_attempt_live_leg_uidx on private.sale_refund_attempts(shop_id,authorization_id,method) where outcome in ('unresolved','executed');

create table if not exists private.sale_refund_attempt_reports (
  shop_id uuid not null, attempt_id uuid not null, authorization_id uuid not null, sale_id uuid not null,
  seq integer not null check(seq>=1), reported_outcome text not null check(reported_outcome in ('executed','not_executed','uncertain')),
  operation_id uuid not null, report_session_id uuid not null, reporter_user_id uuid not null,
  reporter_role public.shop_role not null check(reporter_role in ('owner','worker')),
  external_reference text check(external_reference is null or length(external_reference)<=120),
  recorded_at timestamptz not null, creation_xid xid8 not null,
  primary key(shop_id,attempt_id,seq), unique(shop_id,operation_id),
  foreign key(shop_id,attempt_id,authorization_id,sale_id) references private.sale_refund_attempts(shop_id,id,authorization_id,sale_id) on delete restrict,
  foreign key(shop_id,operation_id,report_session_id,reporter_user_id,reporter_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict
);

create table if not exists private.sale_refund_finalization_phases (
  shop_id uuid not null, authorization_id uuid not null, sale_id uuid not null, amendment_id uuid not null,
  operation_id uuid not null, session_id uuid not null, actor_user_id uuid not null,
  actor_role public.shop_role not null, path text not null check(path in ('immediate','finalize')),
  phase text not null check(phase in ('open','sealed')), opened_at timestamptz not null,
  sealed_at timestamptz, creation_xid xid8 not null,
  primary key(shop_id,authorization_id), unique(shop_id,operation_id), unique(shop_id,amendment_id),
  foreign key(shop_id,authorization_id,sale_id) references private.sale_refund_authorizations(shop_id,id,sale_id) on delete restrict,
  foreign key(shop_id,operation_id,session_id,actor_user_id,actor_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict,
  check((phase='open')=(sealed_at is null))
);

do $refund_amendment_key$
begin
  if not exists(select 1 from pg_catalog.pg_constraint where conrelid='public.sale_amendments'::regclass
      and conname='sale_amendments_refund_provenance_unique') then
    alter table public.sale_amendments add constraint sale_amendments_refund_provenance_unique
      unique(shop_id,id,sale_id,operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,creation_xid);
  end if;
end
$refund_amendment_key$;

create table if not exists private.sale_refund_completions (
  shop_id uuid not null, authorization_id uuid not null, sale_id uuid not null, amendment_id uuid not null,
  amendment_kind text not null check(amendment_kind='refund'), completion_operation_id uuid not null,
  event_session_id uuid not null, actor_user_id uuid not null, actor_role public.shop_role not null,
  completion_path text not null check(completion_path in ('immediate','finalize')),
  recorded_at timestamptz not null, creation_xid xid8 not null,
  primary key(shop_id,authorization_id), unique(shop_id,amendment_id), unique(shop_id,completion_operation_id),
  unique(shop_id,authorization_id,amendment_id,sale_id,completion_operation_id,event_session_id,creation_xid),
  foreign key(shop_id,authorization_id,sale_id) references private.sale_refund_authorizations(shop_id,id,sale_id) on delete restrict,
  foreign key(shop_id,amendment_id,sale_id,completion_operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,creation_xid)
    references public.sale_amendments(shop_id,id,sale_id,operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,creation_xid) on delete restrict,
  foreign key(shop_id,completion_operation_id,event_session_id,actor_user_id,actor_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict
);

create table if not exists private.sale_refund_payouts (
  shop_id uuid not null, id uuid not null, authorization_id uuid not null, sale_id uuid not null,
  amendment_id uuid not null, attempt_id uuid not null, method text not null check(method in ('cash','card')),
  execution_session_id uuid not null, attempt_outcome text not null check(attempt_outcome='executed'),
  amount_cents bigint not null check(amount_cents>0), tender_reversal_cents bigint not null check(tender_reversal_cents>=0),
  reimbursement_cents bigint not null check(reimbursement_cents>=0),
  custody_state text not null check(custody_state in ('till','not_applicable')),
  completion_operation_id uuid not null, event_session_id uuid not null, actor_user_id uuid not null,
  recorded_at timestamptz not null, creation_xid xid8 not null,
  primary key(shop_id,id), unique(shop_id,attempt_id), unique(shop_id,authorization_id,method),
  unique(shop_id,id,amount_cents,method,completion_operation_id,event_session_id,actor_user_id),
  unique(shop_id,id,authorization_id,sale_id,method,reimbursement_cents,creation_xid),
  foreign key(shop_id,authorization_id,amendment_id,sale_id,completion_operation_id,event_session_id,creation_xid)
    references private.sale_refund_completions(shop_id,authorization_id,amendment_id,sale_id,completion_operation_id,event_session_id,creation_xid) on delete restrict,
  foreign key(shop_id,attempt_id,authorization_id,sale_id,method,amount_cents,execution_session_id,attempt_outcome)
    references private.sale_refund_attempts(shop_id,id,authorization_id,sale_id,method,amount_cents,execution_session_id,outcome) on delete restrict,
  foreign key(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,amount_cents)
    references private.sale_refund_authorization_legs(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,amount_cents) on delete restrict,
  check(amount_cents::numeric=tender_reversal_cents::numeric+reimbursement_cents::numeric),
  check((method='cash' and custody_state='till' and execution_session_id=event_session_id)
    or (method='card' and custody_state='not_applicable'))
);

create table if not exists private.sale_refund_payout_reimbursements (
  shop_id uuid not null, payout_id uuid not null, authorization_id uuid not null, sale_id uuid not null,
  customer_id uuid not null, obligation_id uuid not null, method text not null check(method in ('cash','card')),
  reimbursement_cents bigint not null check(reimbursement_cents>0), creation_xid xid8 not null,
  primary key(shop_id,payout_id),
  foreign key(shop_id,payout_id,authorization_id,sale_id,method,reimbursement_cents,creation_xid)
    references private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,method,reimbursement_cents,creation_xid) on delete restrict,
  foreign key(shop_id,authorization_id,sale_id,customer_id,obligation_id)
    references private.sale_refund_authorization_credit(shop_id,authorization_id,sale_id,customer_id,obligation_id) on delete restrict
);

-- All private refund relations are inaccessible through API roles.  The
-- lifecycle RPCs added later are the only intended write boundary.
do $refund_rls$
declare relation_name text;
begin
  foreach relation_name in array array[
    'sale_refund_authorizations','sale_refund_authorization_credit','sale_refund_authorization_legs',
    'sale_refund_authorization_lines','sale_refund_authorization_transitions','sale_refund_attempts','sale_refund_attempt_reports',
    'sale_refund_finalization_phases','sale_refund_completions','sale_refund_payouts','sale_refund_payout_reimbursements'] loop
    execute format('alter table private.%I enable row level security',relation_name);
    execute format('alter table private.%I force row level security',relation_name);
    execute format('revoke all on private.%I from public,anon,authenticated,service_role',relation_name);
  end loop;
end
$refund_rls$;

-- Register the canonical online refund operations with the same envelope
-- protocol used by sale correction and repayment.
insert into public.operation_types(code,min_payload_version,max_payload_version) values
  ('sale.refund.authorize',1,1),('sale.refund.attempt_start',1,1),('sale.refund.attempt_report',1,1),
  ('sale.refund.finalize',1,1),('sale.refund.cancel',1,1)
on conflict(code) do nothing;

create or replace function private.operation_execution_policy(p_operation_type text,p_payload_version integer)
returns jsonb language sql immutable set search_path=''
as $function$
  select case
    when p_operation_type in ('sale.refund.authorize','sale.refund.attempt_start','sale.refund.attempt_report',
      'sale.refund.finalize','sale.refund.cancel') and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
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

create or replace function private.refund_phase_open(target_shop uuid,target_authorization uuid,target_operation uuid)
returns boolean language sql stable security definer set search_path=''
as $function$
  select exists(select 1 from private.sale_refund_finalization_phases p
    join private.sale_refund_authorizations a on a.shop_id=p.shop_id and a.id=p.authorization_id
    where p.shop_id=target_shop and p.authorization_id=target_authorization and p.operation_id=target_operation
      and p.phase='open' and p.creation_xid=pg_catalog.pg_current_xact_id()
      and ((p.path='finalize' and a.current_state='executed') or (p.path='immediate' and a.current_state='authorized')))
$function$;
revoke all on function private.refund_phase_open(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create or replace function private.guard_refund_financial_child()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare shop uuid; authid uuid; operation uuid; actor uuid; token_name text; token_value text;
  payout private.sale_refund_payouts; op public.operations;
begin
  if tg_op<>'INSERT' then raise exception 'refund financial facts are immutable' using errcode='23514'; end if;
  shop:=(to_jsonb(new)->>'shop_id')::uuid;
  authid:=(to_jsonb(new)->>'authorization_id')::uuid;
  actor:=auth.uid();
  if tg_table_name='sale_refund_completions' then
    operation:=(to_jsonb(new)->>'completion_operation_id')::uuid; token_name:='avyl.refund_completion_write';
  elsif tg_table_name='sale_refund_payouts' then
    operation:=(to_jsonb(new)->>'completion_operation_id')::uuid; token_name:='avyl.refund_payout_write';
  else
    select p.* into payout from private.sale_refund_payouts p
      where p.shop_id=shop and p.id=(to_jsonb(new)->>'payout_id')::uuid;
    if not found then raise exception 'refund reimbursement payout missing' using errcode='23503'; end if;
    authid:=payout.authorization_id; operation:=payout.completion_operation_id; token_name:='avyl.refund_reimbursement_write';
  end if;
  token_value:=current_setting(token_name,true);
  if operation is null or not private.refund_phase_open(shop,authid,operation)
    or token_value is distinct from shop::text||':'||authid::text||':'||operation::text||':'||pg_catalog.pg_current_xact_id()::text then
    raise exception 'refund financial child requires an open canonical phase' using errcode='42501';
  end if;
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=operation;
  if not found or op.state<>'claimed' or op.actor_user_id is distinct from actor
    or op.operation_type not in ('sale.refund.finalize','sale.refund.authorize') then
    raise exception 'refund financial child operation is not claimed' using errcode='42501';
  end if;
  return new;
end
$function$;
drop trigger if exists sale_refund_completions_write_guard on private.sale_refund_completions;
create trigger sale_refund_completions_write_guard before insert or update or delete on private.sale_refund_completions
  for each row execute function private.guard_refund_financial_child();
drop trigger if exists sale_refund_payouts_write_guard on private.sale_refund_payouts;
create trigger sale_refund_payouts_write_guard before insert or update or delete on private.sale_refund_payouts
  for each row execute function private.guard_refund_financial_child();
drop trigger if exists sale_refund_reimbursements_write_guard on private.sale_refund_payout_reimbursements;
create trigger sale_refund_reimbursements_write_guard before insert or update or delete on private.sale_refund_payout_reimbursements
  for each row execute function private.guard_refund_financial_child();
revoke all on function private.guard_refund_financial_child() from public,anon,authenticated,service_role;

create or replace function private.guard_refund_authorization_insert()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare op public.operations; expected text;
begin
  if tg_op<>'INSERT' then raise exception 'refund authorisations are immutable except through lifecycle transitions' using errcode='23514'; end if;
  expected:=new.shop_id::text||':'||new.sale_id::text||':'||new.operation_id::text||':'||new.creation_xid::text;
  select o.* into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id for update;
  if new.creation_xid<>pg_catalog.pg_current_xact_id()
    or current_setting('avyl.refund_authorization_write',true) is distinct from expected
    or not found or op.operation_type<>'sale.refund.authorize' or op.state<>'claimed'
    or op.actor_user_id is distinct from auth.uid() or op.actor_role<>'owner'
    or op.shop_session_id is distinct from new.authorization_session_id
    or op.actor_user_id is distinct from new.authorized_by or op.actor_role is distinct from new.authorized_role
    or new.current_state<>'authorized' or new.state_seq<>0 then
    raise exception 'refund authorisation requires claimed owner operation' using errcode='42501';
  end if;
  return new;
end
$function$;
drop trigger if exists sale_refund_authorizations_insert_guard on private.sale_refund_authorizations;
create trigger sale_refund_authorizations_insert_guard before insert
  on private.sale_refund_authorizations for each row execute function private.guard_refund_authorization_insert();

create or replace function private.guard_refund_authorization_state()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare transition_row private.sale_refund_authorization_transitions;
begin
  if tg_op='DELETE' then raise exception 'refund authorisations cannot be deleted' using errcode='23514'; end if;
  if (to_jsonb(new)-array['current_state','state_seq']) is distinct from (to_jsonb(old)-array['current_state','state_seq'])
    or new.state_seq<>old.state_seq+1 then
    raise exception 'refund authorisation plan is immutable' using errcode='23514';
  end if;
  if current_setting('avyl.refund_transition_write',true) is distinct from
      new.shop_id::text||':'||new.id::text||':'||current_setting('avyl.refund_transition_operation',true)
    then raise exception 'refund transition requires canonical transition helper' using errcode='42501'; end if;
  select t.* into transition_row from private.sale_refund_authorization_transitions t
    where t.shop_id=new.shop_id and t.authorization_id=new.id and t.seq=new.state_seq
      and t.from_state=case when old.state_seq=0 then 'none' else old.current_state end
      and t.to_state=new.current_state
      and t.operation_id=current_setting('avyl.refund_transition_operation',true)::uuid;
  if not found or transition_row.creation_xid<>pg_catalog.pg_current_xact_id() then
    raise exception 'refund lifecycle transition row missing' using errcode='23514';
  end if;
  if new.current_state='completed' and not exists(select 1 from private.sale_refund_finalization_phases p
      where p.shop_id=new.shop_id and p.authorization_id=new.id and p.operation_id=transition_row.operation_id
        and p.phase='sealed' and p.creation_xid=pg_catalog.pg_current_xact_id()) then
    raise exception 'refund completion requires sealed finalisation phase' using errcode='23514';
  end if;
  return new;
end
$function$;
drop trigger if exists sale_refund_authorizations_state_guard on private.sale_refund_authorizations;
create trigger sale_refund_authorizations_state_guard before update or delete
  on private.sale_refund_authorizations for each row execute function private.guard_refund_authorization_state();

create or replace function private.guard_refund_transition_insert()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare parent private.sale_refund_authorizations; op public.operations; expected text;
begin
  if tg_op<>'INSERT' then raise exception 'refund transitions are immutable' using errcode='23514'; end if;
  select a.* into parent from private.sale_refund_authorizations a
    where a.shop_id=new.shop_id and a.id=new.authorization_id for update;
  select o.* into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id for update;
  expected:=new.shop_id::text||':'||new.authorization_id::text||':'||new.operation_id::text;
  if new.creation_xid<>pg_catalog.pg_current_xact_id()
    or current_setting('avyl.refund_transition_write',true) is distinct from expected
    or not found or op.state<>'claimed' or op.actor_user_id is distinct from auth.uid()
    or op.shop_session_id is distinct from new.session_id or op.actor_user_id is distinct from new.actor_user_id
    or op.actor_role is distinct from new.actor_role or parent.sale_id is distinct from new.sale_id
    or new.from_state is distinct from (case when new.seq=1 then 'none' else parent.current_state end)
    or new.seq<>parent.state_seq+1 then
    raise exception 'refund transition requires claimed canonical operation' using errcode='42501';
  end if;
  if (new.from_state='none' and (op.operation_type<>'sale.refund.authorize' or op.actor_role<>'owner'))
    or (new.to_state='cancelled' and (op.operation_type<>'sale.refund.cancel' or op.actor_role<>'owner'))
    or (new.to_state='executing' and (op.operation_type<>'sale.refund.attempt_start' or op.actor_role not in ('owner','worker')))
    or (new.from_state='executing' and new.to_state in ('authorized','executed')
      and (op.operation_type<>'sale.refund.attempt_report' or op.actor_role not in ('owner','worker')))
    or (new.to_state='completed' and op.operation_type not in ('sale.refund.finalize','sale.refund.authorize')) then
    raise exception 'refund transition actor role not permitted' using errcode='42501';
  end if;
  if exists(select 1 from private.sale_refund_authorization_transitions t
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
  end if;
  if new.to_state='completed' and not private.refund_phase_open(new.shop_id,new.authorization_id,new.operation_id) then
    raise exception 'refund finalisation phase is not open' using errcode='23514';
  end if;
  return new;
end
$function$;
drop trigger if exists sale_refund_transitions_guard on private.sale_refund_authorization_transitions;
create trigger sale_refund_transitions_guard before insert or update or delete
  on private.sale_refund_authorization_transitions for each row execute function private.guard_refund_transition_insert();

create or replace function private.sale_refund_transition(target_shop uuid,target_authorization uuid,target_operation uuid,
  target_to_state text,target_reason text)
returns void language plpgsql security definer set search_path=''
as $function$
declare parent private.sale_refund_authorizations; op public.operations; next_seq integer;
begin
  select a.* into parent from private.sale_refund_authorizations a
    where a.shop_id=target_shop and a.id=target_authorization for update;
  if not found then raise exception 'refund authorisation missing' using errcode='23503'; end if;
  select o.* into op from public.operations o where o.shop_id=target_shop and o.operation_id=target_operation for update;
  if not found or op.state<>'claimed' or op.actor_user_id is distinct from auth.uid() then
    raise exception 'refund transition operation is not claimed' using errcode='42501';
  end if;
  next_seq:=parent.state_seq+1;
  perform set_config('avyl.refund_transition_operation',target_operation::text,true);
  perform set_config('avyl.refund_transition_write',target_shop::text||':'||target_authorization::text||':'||target_operation::text,true);
  insert into private.sale_refund_authorization_transitions(shop_id,authorization_id,sale_id,seq,from_state,to_state,
    operation_id,session_id,actor_user_id,actor_role,reason_code,recorded_at,creation_xid)
  values(target_shop,target_authorization,parent.sale_id,next_seq,
    case when next_seq=1 then 'none' else parent.current_state end,target_to_state,target_operation,
    op.shop_session_id,op.actor_user_id,op.actor_role,target_reason,clock_timestamp(),pg_catalog.pg_current_xact_id());
  if target_to_state='completed' then
    update private.sale_refund_finalization_phases set phase='sealed',sealed_at=clock_timestamp()
      where shop_id=target_shop and authorization_id=target_authorization and operation_id=target_operation and phase='open';
    if not found then raise exception 'refund finalisation phase missing' using errcode='23514'; end if;
  end if;
  update private.sale_refund_authorizations set current_state=target_to_state,state_seq=next_seq
    where shop_id=target_shop and id=target_authorization;
end
$function$;
revoke all on function private.sale_refund_transition(uuid,uuid,uuid,text,text),
  private.guard_refund_authorization_state(),private.guard_refund_transition_insert()
  from public,anon,authenticated,service_role;

create or replace function private.guard_refund_phase_write()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare parent private.sale_refund_authorizations; op public.operations;
begin
  if tg_op='DELETE' then raise exception 'refund finalisation phase is immutable' using errcode='23514'; end if;
  if tg_op='INSERT' then
    select a.* into parent from private.sale_refund_authorizations a
      where a.shop_id=new.shop_id and a.id=new.authorization_id for update;
    select o.* into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id for update;
    if new.creation_xid<>pg_catalog.pg_current_xact_id() or new.phase<>'open' or new.sealed_at is not null
      or not found or op.state<>'claimed' or op.actor_user_id is distinct from auth.uid()
      or op.shop_session_id is distinct from new.session_id or parent.sale_id is distinct from new.sale_id
      or parent.current_state is distinct from (case when new.path='immediate' then 'authorized' else 'executed' end)
      or (new.path='immediate' and (op.operation_type<>'sale.refund.authorize' or parent.state_seq<>1
        or parent.operation_id<>new.operation_id or parent.creation_xid<>pg_catalog.pg_current_xact_id()
        or exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=new.shop_id and l.authorization_id=new.authorization_id)))
      or (new.path='finalize' and (op.operation_type<>'sale.refund.finalize'
        or not exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=new.shop_id and l.authorization_id=new.authorization_id)
        or exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=new.shop_id and l.authorization_id=new.authorization_id
          and not exists(select 1 from private.sale_refund_attempts a where a.shop_id=l.shop_id and a.authorization_id=l.authorization_id
            and a.method=l.method and a.outcome='executed'))))
      or current_setting('avyl.refund_phase_write',true) is distinct from new.shop_id::text||':'||new.authorization_id::text||':'||new.operation_id::text||':'||new.creation_xid::text then
      raise exception 'refund finalisation phase lacks canonical operation' using errcode='42501';
    end if;
    return new;
  end if;
  if (to_jsonb(new)-array['phase','sealed_at']) is distinct from (to_jsonb(old)-array['phase','sealed_at'])
    or old.phase<>'open' or new.phase<>'sealed' or new.sealed_at is null
    or current_setting('avyl.refund_transition_operation',true) is distinct from new.operation_id::text
    or current_setting('avyl.refund_transition_write',true) is distinct from new.shop_id::text||':'||new.authorization_id::text||':'||new.operation_id::text then
    raise exception 'refund phase can only be sealed by its terminal transition' using errcode='42501';
  end if;
  return new;
end
$function$;
drop trigger if exists sale_refund_phase_guard on private.sale_refund_finalization_phases;
create trigger sale_refund_phase_guard before insert or update or delete
  on private.sale_refund_finalization_phases for each row execute function private.guard_refund_phase_write();
create or replace function private.reject_refund_phase_truncate()
returns trigger language plpgsql security definer set search_path=''
as $function$ begin raise exception 'refund finalisation phases are immutable' using errcode='23514'; end $function$;
drop trigger if exists sale_refund_phase_no_truncate on private.sale_refund_finalization_phases;
create trigger sale_refund_phase_no_truncate before truncate on private.sale_refund_finalization_phases
  for each statement execute function private.reject_refund_phase_truncate();
revoke all on function private.guard_refund_phase_write(),private.reject_refund_phase_truncate()
  from public,anon,authenticated,service_role;

create or replace function private.guard_refund_plan_child()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare parent private.sale_refund_authorizations; expected text; op public.operations;
begin
  if tg_op<>'INSERT' then raise exception 'refund plans are immutable' using errcode='23514'; end if;
  select a.* into parent from private.sale_refund_authorizations a
    where a.shop_id=new.shop_id and a.id=new.authorization_id for update;
  if not found then raise exception 'refund authorisation missing' using errcode='23503'; end if;
  expected:=new.shop_id::text||':'||new.sale_id::text||':'||parent.operation_id::text||':'||new.creation_xid::text;
  select o.* into op from public.operations o where o.shop_id=parent.shop_id and o.operation_id=parent.operation_id;
  if parent.sale_id is distinct from new.sale_id or parent.creation_xid<>pg_catalog.pg_current_xact_id()
    or new.creation_xid<>pg_catalog.pg_current_xact_id() or parent.current_state<>'authorized' or parent.state_seq<>0
    or current_setting('avyl.refund_authorization_write',true) is distinct from expected
    or op.operation_type<>'sale.refund.authorize' or op.state<>'claimed' or op.actor_user_id is distinct from auth.uid() then
    raise exception 'refund plan is sealed or lacks canonical authorisation provenance' using errcode='42501';
  end if;
  if tg_table_name='sale_refund_authorization_lines' then
    if to_jsonb(new)->>'original_amendment_line_id' is not null
      and not exists(select 1 from public.sale_amendment_lines l where l.shop_id=new.shop_id
        and l.id=(to_jsonb(new)->>'original_amendment_line_id')::uuid
        and l.sale_id=new.sale_id and l.line_role='replacement') then
      raise exception 'refund source must be an effective replacement line' using errcode='23514';
    end if;
  end if;
  return new;
end
$function$;
drop trigger if exists sale_refund_authorization_credit_guard on private.sale_refund_authorization_credit;
create trigger sale_refund_authorization_credit_guard before insert or update or delete
  on private.sale_refund_authorization_credit for each row execute function private.guard_refund_plan_child();
drop trigger if exists sale_refund_authorization_legs_guard on private.sale_refund_authorization_legs;
create trigger sale_refund_authorization_legs_guard before insert or update or delete
  on private.sale_refund_authorization_legs for each row execute function private.guard_refund_plan_child();
drop trigger if exists sale_refund_authorization_lines_guard on private.sale_refund_authorization_lines;
create trigger sale_refund_authorization_lines_guard before insert or update or delete
  on private.sale_refund_authorization_lines for each row execute function private.guard_refund_plan_child();
revoke all on function private.guard_refund_authorization_insert(),private.guard_refund_plan_child()
  from public,anon,authenticated,service_role;

-- Durable execution attempts are separate from both authorisation and
-- financial completion.  The insert is the sanction to perform the physical
-- act; only a later report operation can resolve it.
create or replace function private.guard_refund_attempt_write()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare parent private.sale_refund_authorizations; op public.operations; leg private.sale_refund_authorization_legs;
begin
  if tg_op='INSERT' then
    select a.* into parent from private.sale_refund_authorizations a
      where a.shop_id=new.shop_id and a.id=new.authorization_id for update;
    select o.* into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.start_operation_id for update;
    select l.* into leg from private.sale_refund_authorization_legs l
      where l.shop_id=new.shop_id and l.authorization_id=new.authorization_id and l.method=new.method;
    if new.creation_xid<>pg_catalog.pg_current_xact_id()
      or current_setting('avyl.refund_attempt_write',true) is distinct from new.shop_id::text||':'||new.authorization_id::text||':'||new.start_operation_id::text||':'||new.creation_xid::text
      or parent.sale_id is distinct from new.sale_id or parent.current_state not in ('authorized','executing')
      or parent.expires_at<=clock_timestamp() or op.operation_type<>'sale.refund.attempt_start'
      or op.state<>'claimed' or op.actor_user_id is distinct from auth.uid()
      or op.shop_session_id is distinct from new.execution_session_id or op.actor_user_id is distinct from new.started_by
      or op.actor_role is distinct from new.started_role or new.amount_cents is distinct from leg.amount_cents
      or new.outcome<>'unresolved' or new.resolved_report_seq is not null
      or (new.started_role not in ('owner','worker'))
      or (new.method='cash' and not exists(select 1 from public.shop_sessions s where s.shop_id=new.shop_id
            and s.id=new.execution_session_id and s.state='active'))
      or (new.method='cash' and exists(select 1 from private.sale_refund_authorization_legs cl
            where cl.shop_id=new.shop_id and cl.authorization_id=new.authorization_id and cl.method='card')
          and not exists(select 1 from private.sale_refund_attempts ca where ca.shop_id=new.shop_id
            and ca.authorization_id=new.authorization_id and ca.method='card' and ca.outcome='executed')) then
      raise exception 'refund attempt lacks canonical live-leg authority' using errcode='42501';
    end if;
    return new;
  end if;
  if tg_op='DELETE' then raise exception 'refund attempts are immutable' using errcode='23514'; end if;
  if (to_jsonb(new)-array['outcome','resolved_report_seq']) is distinct from (to_jsonb(old)-array['outcome','resolved_report_seq'])
    or old.outcome<>'unresolved' or new.outcome not in ('executed','not_executed')
    or new.resolved_report_seq is null
    or current_setting('avyl.refund_report_write',true) is distinct from
      new.shop_id::text||':'||new.id::text||':'||current_setting('avyl.refund_report_operation',true)||':'||pg_catalog.pg_current_xact_id()::text
    or not exists(select 1 from private.sale_refund_attempt_reports r where r.shop_id=new.shop_id and r.attempt_id=new.id
      and r.seq=new.resolved_report_seq and r.operation_id=current_setting('avyl.refund_report_operation',true)::uuid
      and ((new.outcome='executed' and r.reported_outcome='executed') or (new.outcome='not_executed' and r.reported_outcome='not_executed'))) then
    raise exception 'refund attempt outcome requires matching report' using errcode='42501';
  end if;
  return new;
end
$function$;
drop trigger if exists sale_refund_attempt_write_guard on private.sale_refund_attempts;
create trigger sale_refund_attempt_write_guard before insert or update or delete on private.sale_refund_attempts
  for each row execute function private.guard_refund_attempt_write();

create or replace function private.guard_refund_attempt_report_write()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare attempt_row private.sale_refund_attempts; op public.operations; parent private.sale_refund_authorizations; next_seq integer;
begin
  if tg_op<>'INSERT' then raise exception 'refund attempt reports are immutable' using errcode='23514'; end if;
  select a.* into attempt_row from private.sale_refund_attempts a
    where a.shop_id=new.shop_id and a.id=new.attempt_id for update;
  select p.* into parent from private.sale_refund_authorizations p
    where p.shop_id=new.shop_id and p.id=new.authorization_id for update;
  select o.* into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id for update;
  select coalesce(max(r.seq),0)+1 into next_seq from private.sale_refund_attempt_reports r
    where r.shop_id=new.shop_id and r.attempt_id=new.attempt_id;
  if new.creation_xid<>pg_catalog.pg_current_xact_id()
    or current_setting('avyl.refund_report_write',true) is distinct from new.shop_id::text||':'||new.attempt_id::text||':'||new.operation_id::text||':'||new.creation_xid::text
    or attempt_row.outcome<>'unresolved' or attempt_row.authorization_id is distinct from new.authorization_id
    or attempt_row.sale_id is distinct from new.sale_id or parent.current_state not in ('executing','authorized')
    or op.operation_type<>'sale.refund.attempt_report' or op.state<>'claimed'
    or op.actor_user_id is distinct from auth.uid() or op.shop_session_id is distinct from new.report_session_id
    or op.actor_user_id is distinct from new.reporter_user_id or op.actor_role is distinct from new.reporter_role
    or new.seq<>next_seq or (attempt_row.method='cash' and new.report_session_id is distinct from attempt_row.execution_session_id) then
    raise exception 'refund report lacks unresolved attributable attempt' using errcode='42501';
  end if;
  return new;
end
$function$;
drop trigger if exists sale_refund_attempt_report_write_guard on private.sale_refund_attempt_reports;
create trigger sale_refund_attempt_report_write_guard before insert or update or delete on private.sale_refund_attempt_reports
  for each row execute function private.guard_refund_attempt_report_write();
revoke all on function private.guard_refund_attempt_write(),private.guard_refund_attempt_report_write()
  from public,anon,authenticated,service_role;

create or replace function public.sale_refund_attempt_start(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
#variable_conflict use_variable
declare started jsonb; env jsonb; payload jsonb; op public.operations; parent private.sale_refund_authorizations;
  leg private.sale_refund_authorization_legs; session_row public.shop_sessions; shop uuid; opid uuid;
  authid uuid; saleid uuid; actor uuid; method text; expected_amount numeric; attempt_id uuid:=gen_random_uuid();
  has_in_progress boolean; authorizer_active boolean; basis text;
begin
  started:=private.begin_operation(p_envelope,'sale.refund.attempt_start');
  if started->>'kind'<>'execute' then return started; end if;
  opid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope);
  shop:=(env->>'shop_id')::uuid; actor:=auth.uid(); payload:=env->'payload';
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=opid;
  if op.actor_role not in ('owner','worker') then return private.finish_operation(shop,opid,'rejected','not_authorized','{}'); end if;
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>3
    or not(payload?'authorizationId' and payload?'method' and payload?'expectedAmountCents')
    or not private.inventory_uuid(payload->>'authorizationId') or payload->>'method' not in ('cash','card')
    or jsonb_typeof(payload->'expectedAmountCents')<>'string'
    or coalesce(payload->>'expectedAmountCents','') !~ '^[1-9][0-9]{0,18}$' then
    return private.finish_operation(shop,opid,'rejected','invalid_payload','{}');
  end if;
  authid:=(payload->>'authorizationId')::uuid; method:=payload->>'method'; expected_amount:=(payload->>'expectedAmountCents')::numeric;
  if expected_amount>9223372036854775807::numeric then return private.finish_operation(shop,opid,'rejected','invalid_payload','{}'); end if;
  perform 1 from public.shops s where s.id=shop for share;
  if method='cash' then
    select s.* into session_row from public.shop_sessions s where s.shop_id=shop and s.id=op.shop_session_id for update;
  else
    select s.* into session_row from public.shop_sessions s where s.shop_id=shop and s.id=op.shop_session_id for share;
  end if;
  if session_row.id is null or session_row.state<>'active' then return private.finish_operation(shop,opid,'rejected','session_not_active','{}'); end if;
  select a.sale_id into saleid from private.sale_refund_authorizations a where a.shop_id=shop and a.id=authid;
  if saleid is null then return private.finish_operation(shop,opid,'rejected','refund_authorization_not_found','{}'); end if;
  perform private.lock_sale_amendment_subject(shop,saleid);
  select a.* into parent from private.sale_refund_authorizations a where a.shop_id=shop and a.id=authid for update;
  if parent.current_state not in ('authorized','executing') then return private.finish_operation(shop,opid,'rejected','refund_state_invalid','{}'); end if;
  if parent.expires_at<=clock_timestamp() and parent.current_state='authorized' then return private.finish_operation(shop,opid,'rejected','refund_authorization_expired','{}'); end if;
  select l.* into leg from private.sale_refund_authorization_legs l where l.shop_id=shop and l.authorization_id=authid and l.method=method;
  if not found or leg.amount_cents::numeric<>expected_amount then return private.finish_operation(shop,opid,'rejected','refund_leg_mismatch','{}'); end if;
  if method='cash' and exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=shop and l.authorization_id=authid and l.method='card')
    and not exists(select 1 from private.sale_refund_attempts a where a.shop_id=shop and a.authorization_id=authid and a.method='card' and a.outcome='executed') then
    return private.finish_operation(shop,opid,'rejected','refund_card_leg_first','{}');
  end if;
  if exists(select 1 from private.sale_refund_attempts a where a.shop_id=shop and a.authorization_id=authid and a.method=method and a.outcome in ('unresolved','executed')) then
    return private.finish_operation(shop,opid,'rejected','refund_attempt_active','{}');
  end if;
  select exists(select 1 from private.sale_refund_attempts a where a.shop_id=shop and a.authorization_id=authid and a.outcome in ('unresolved','executed')) into has_in_progress;
  if not has_in_progress then
    select exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=parent.authorized_by and m.role='owner' and m.revoked_at is null for share) into authorizer_active;
    if not authorizer_active then return private.finish_operation(shop,opid,'rejected','refund_authority_revoked','{}'); end if;
    basis:='authoriser_active';
  else basis:='execution_in_progress'; end if;
  perform set_config('avyl.refund_attempt_write',shop::text||':'||authid::text||':'||opid::text||':'||pg_catalog.pg_current_xact_id()::text,true);
  insert into private.sale_refund_attempts(shop_id,id,authorization_id,sale_id,method,amount_cents,start_operation_id,
    execution_session_id,started_by,started_role,authority_basis,started_at,outcome,resolved_report_seq,creation_xid)
  values(shop,attempt_id,authid,parent.sale_id,method,leg.amount_cents,opid,op.shop_session_id,actor,op.actor_role,
    basis,clock_timestamp(),'unresolved',null,pg_catalog.pg_current_xact_id());
  if parent.current_state='authorized' then perform private.sale_refund_transition(shop,authid,opid,'executing','attempt_started'); end if;
  return private.finish_operation(shop,opid,'accepted','refund_attempt_started',jsonb_build_object('entity_refs',jsonb_build_array(
    jsonb_build_object('type','refund_authorization','id',authid::text),jsonb_build_object('type','refund_attempt','id',attempt_id::text))));
end
$function$;

create or replace function public.sale_refund_attempt_report(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
#variable_conflict use_variable
declare started jsonb; env jsonb; payload jsonb; op public.operations; attempt_row private.sale_refund_attempts;
  parent private.sale_refund_authorizations; shop uuid; opid uuid; attemptid uuid; saleid uuid; attempt_method text; actor uuid; outcome text;
  external_reference text; next_seq integer; state_after text; open_left boolean; executed_left boolean; authorization_id uuid; execution_session_id uuid;
begin
  started:=private.begin_operation(p_envelope,'sale.refund.attempt_report');
  if started->>'kind'<>'execute' then return started; end if;
  opid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope);
  shop:=(env->>'shop_id')::uuid; actor:=auth.uid(); payload:=env->'payload';
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=opid;
  if op.actor_role not in ('owner','worker') then return private.finish_operation(shop,opid,'rejected','not_authorized','{}'); end if;
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload)) not between 2 and 3
    or not(payload?'attemptId' and payload?'outcome') or exists(select 1 from jsonb_object_keys(payload) k where k not in ('attemptId','outcome','externalReference'))
    or not private.inventory_uuid(payload->>'attemptId') or payload->>'outcome' not in ('executed','not_executed','uncertain')
    or (payload?'externalReference' and (jsonb_typeof(payload->'externalReference')<>'string' or length(payload->>'externalReference')>120)) then
    return private.finish_operation(shop,opid,'rejected','invalid_payload','{}');
  end if;
  attemptid:=(payload->>'attemptId')::uuid; outcome:=payload->>'outcome'; external_reference:=nullif(payload->>'externalReference','');
  perform 1 from public.shops s where s.id=shop for share;
  select a.sale_id,a.method,a.authorization_id,a.execution_session_id into saleid,attempt_method,authorization_id,execution_session_id
    from private.sale_refund_attempts a where a.shop_id=shop and a.id=attemptid;
  if saleid is null then return private.finish_operation(shop,opid,'rejected','refund_attempt_not_found','{}'); end if;
  if attempt_method='cash' then
    perform 1 from public.shop_sessions s where s.shop_id=shop and s.id=execution_session_id and s.state='active' for update;
    if not found then return private.finish_operation(shop,opid,'rejected','session_not_active','{}'); end if;
    if op.shop_session_id is distinct from execution_session_id then
      return private.finish_operation(shop,opid,'rejected','refund_report_session_mismatch','{}');
    end if;
  else
    perform 1 from public.shop_sessions s where s.shop_id=shop and s.id=op.shop_session_id and s.state='active' for share;
    if not found then return private.finish_operation(shop,opid,'rejected','session_not_active','{}'); end if;
  end if;
  perform private.lock_sale_amendment_subject(shop,saleid);
  select a.* into parent from private.sale_refund_authorizations a where a.shop_id=shop and a.id=authorization_id for update;
  select a.* into attempt_row from private.sale_refund_attempts a where a.shop_id=shop and a.id=attemptid for update;
  if attempt_method='cash' and op.shop_session_id is distinct from attempt_row.execution_session_id then
    return private.finish_operation(shop,opid,'rejected','refund_report_session_mismatch','{}');
  end if;
  if attempt_row.outcome<>'unresolved' then return private.finish_operation(shop,opid,'rejected','refund_attempt_already_resolved','{}'); end if;
  select coalesce(max(r.seq),0)+1 into next_seq from private.sale_refund_attempt_reports r where r.shop_id=shop and r.attempt_id=attemptid;
  perform set_config('avyl.refund_report_write',shop::text||':'||attemptid::text||':'||opid::text||':'||pg_catalog.pg_current_xact_id()::text,true);
  perform set_config('avyl.refund_report_operation',opid::text,true);
  insert into private.sale_refund_attempt_reports(shop_id,attempt_id,authorization_id,sale_id,seq,reported_outcome,operation_id,
    report_session_id,reporter_user_id,reporter_role,external_reference,recorded_at,creation_xid)
  values(shop,attemptid,attempt_row.authorization_id,attempt_row.sale_id,next_seq,outcome,opid,op.shop_session_id,
    actor,op.actor_role,external_reference,clock_timestamp(),pg_catalog.pg_current_xact_id());
  if outcome in ('executed','not_executed') then
    update private.sale_refund_attempts set outcome=case outcome when 'executed' then 'executed' else 'not_executed' end,
      resolved_report_seq=next_seq where shop_id=shop and id=attemptid;
    select exists(select 1 from private.sale_refund_attempts a where a.shop_id=shop and a.authorization_id=parent.id and a.outcome='unresolved'),
      exists(select 1 from private.sale_refund_attempts a where a.shop_id=shop and a.authorization_id=parent.id and a.outcome='executed')
      into open_left,executed_left;
    if not open_left and not executed_left then state_after:='authorized';
    elsif not open_left and not exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=shop and l.authorization_id=parent.id
      and not exists(select 1 from private.sale_refund_attempts a where a.shop_id=l.shop_id and a.authorization_id=l.authorization_id and a.method=l.method and a.outcome='executed')) then state_after:='executed';
    else state_after:=null; end if;
    if state_after is not null and state_after is distinct from parent.current_state then
      perform private.sale_refund_transition(shop,parent.id,opid,state_after,case when state_after='executed' then 'all_legs_executed' else 'attempt_not_executed' end);
    end if;
  end if;
  return private.finish_operation(shop,opid,'accepted','refund_attempt_reported',jsonb_build_object('entity_refs',jsonb_build_array(
    jsonb_build_object('type','refund_attempt','id',attemptid::text))));
end
$function$;

create or replace function public.sale_refund_cancel(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
#variable_conflict use_variable
declare started jsonb; env jsonb; payload jsonb; op public.operations; parent private.sale_refund_authorizations;
  shop uuid; opid uuid; authid uuid; saleid uuid; reason text;
begin
  started:=private.begin_operation(p_envelope,'sale.refund.cancel');
  if started->>'kind'<>'execute' then return started; end if;
  opid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope);
  shop:=(env->>'shop_id')::uuid; payload:=env->'payload';
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=opid;
  if op.actor_role<>'owner' then return private.finish_operation(shop,opid,'rejected','not_authorized','{}'); end if;
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>2
    or not(payload?'authorizationId' and payload?'reasonCode') or not private.inventory_uuid(payload->>'authorizationId')
    or jsonb_typeof(payload->'reasonCode')<>'string' or coalesce(payload->>'reasonCode','') !~ '^[a-z][a-z0-9_]{0,63}$' then
    return private.finish_operation(shop,opid,'rejected','invalid_payload','{}');
  end if;
  authid:=(payload->>'authorizationId')::uuid; reason:=payload->>'reasonCode';
  perform 1 from public.shops s where s.id=shop for share;
  perform 1 from public.shop_sessions s where s.shop_id=shop and s.id=op.shop_session_id and s.state='active' for share;
  if not found then return private.finish_operation(shop,opid,'rejected','session_not_active','{}'); end if;
  select a.sale_id into saleid from private.sale_refund_authorizations a where a.shop_id=shop and a.id=authid;
  if saleid is null then return private.finish_operation(shop,opid,'rejected','refund_authorization_not_found','{}'); end if;
  perform private.lock_sale_amendment_subject(shop,saleid);
  select a.* into parent from private.sale_refund_authorizations a where a.shop_id=shop and a.id=authid for update;
  if not found then return private.finish_operation(shop,opid,'rejected','refund_authorization_not_found','{}'); end if;
  if parent.current_state<>'authorized' then return private.finish_operation(shop,opid,'rejected','refund_execution_in_progress','{}'); end if;
  if exists(select 1 from private.sale_refund_attempts a where a.shop_id=shop and a.authorization_id=authid and a.outcome in ('unresolved','executed')) then
    return private.finish_operation(shop,opid,'rejected','refund_execution_in_progress','{}');
  end if;
  perform private.sale_refund_transition(shop,authid,opid,'cancelled',reason);
  return private.finish_operation(shop,opid,'accepted','refund_cancelled',jsonb_build_object('entity_refs',jsonb_build_array(
    jsonb_build_object('type','refund_authorization','id',authid::text))));
end
$function$;
revoke all on function public.sale_refund_attempt_start(jsonb),public.sale_refund_attempt_report(jsonb),public.sale_refund_cancel(jsonb)
  from public,anon,service_role;
grant execute on function public.sale_refund_attempt_start(jsonb),public.sale_refund_attempt_report(jsonb),public.sale_refund_cancel(jsonb)
  to authenticated;

create or replace function private.assert_refund_plan(target_shop uuid,target_authorization uuid)
returns void language plpgsql security definer set search_path=''
as $function$
declare parent private.sale_refund_authorizations; line_total numeric; leg_count integer; expected_count integer;
  planned record; effective record; source_row record; prior_qty numeric; prior_value numeric; expected_value numeric;
  cash_value numeric; card_value numeric; credit_value numeric; ledger_remaining numeric; reserved numeric;
begin
  select a.* into parent from private.sale_refund_authorizations a
    where a.shop_id=target_shop and a.id=target_authorization for update;
  if not found or not ((parent.current_state='authorized' and parent.state_seq=0)
      or (parent.current_state in ('authorized','executing','executed') and parent.state_seq>=1)) then
    raise exception 'refund_plan_not_in_plan_phase' using errcode='23514';
  end if;
  select coalesce(sum(l.planned_value_cents::numeric),0) into line_total
    from private.sale_refund_authorization_lines l
    where l.shop_id=target_shop and l.authorization_id=target_authorization;
  if line_total<>parent.refund_value_cents::numeric
    or not exists(select 1 from private.sale_refund_authorization_lines l
      where l.shop_id=target_shop and l.authorization_id=target_authorization) then
    raise exception 'refund_plan_line_value_mismatch' using errcode='23514';
  end if;
  for planned in select l.* from private.sale_refund_authorization_lines l
      where l.shop_id=target_shop and l.authorization_id=target_authorization order by l.line_number loop
    select e.* into effective from private.effective_sale_lines(target_shop,parent.sale_id) e
      where e.line_id=coalesce(planned.original_sale_line_id,planned.original_amendment_line_id)
        and e.is_replacement=(planned.source_type='amendment_replacement');
    if effective.line_id is null or planned.quantity>effective.quantity or effective.product_id is distinct from planned.product_id
      or effective.product_kind is distinct from planned.product_kind then
      raise exception 'refund_plan_source_no_longer_effective' using errcode='23514';
    end if;
    if planned.source_type='sale_line' then
      select s.unit_price_cents into source_row from public.sale_lines s
        where s.shop_id=target_shop and s.id=planned.original_sale_line_id and s.sale_id=parent.sale_id;
      select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_qty,prior_value
        from public.sale_amendment_lines l where l.shop_id=target_shop and l.sale_id=parent.sale_id
          and l.line_role='reversed' and l.original_sale_line_id=planned.original_sale_line_id;
    else
      select s.unit_price_cents into source_row from public.sale_amendment_lines s
        where s.shop_id=target_shop and s.id=planned.original_amendment_line_id and s.sale_id=parent.sale_id and s.line_role='replacement';
      select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_qty,prior_value
        from public.sale_amendment_lines l where l.shop_id=target_shop and l.sale_id=parent.sale_id
          and l.line_role='reversed' and l.original_amendment_line_id=planned.original_amendment_line_id;
    end if;
    expected_value:=floor(((prior_qty+planned.quantity)*1000*source_row.unit_price_cents+500)/1000)-prior_value;
    if expected_value<>planned.planned_value_cents::numeric then
      raise exception 'refund_plan_source_value_changed' using errcode='23514';
    end if;
  end loop;
  select coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='cash'),0),
    coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='card'),0),
    coalesce(sum(t.amount_cents::numeric) filter(where t.tender_type='credit'),0)
    into cash_value,card_value,credit_value from private.effective_sale_tenders(target_shop,parent.sale_id) t;
  if parent.cash_reversal_cents::numeric>cash_value or parent.card_reversal_cents::numeric>card_value
    or parent.credit_reversal_cents::numeric>credit_value then
    raise exception 'refund_plan_tender_capacity_changed' using errcode='23514';
  end if;
  select c.customer_id,c.obligation_id into effective from private.sale_refund_authorization_credit c
    where c.shop_id=target_shop and c.authorization_id=target_authorization;
  if effective.obligation_id is not null then
    select l.remaining_cents into ledger_remaining from private.checked_credit_obligation_ledger(target_shop,effective.customer_id) l
      where l.obligation_id=effective.obligation_id;
    select coalesce(sum(a.planned_reduction_cents::numeric),0) into reserved from private.sale_refund_authorizations a
      join private.sale_refund_authorization_credit c on c.shop_id=a.shop_id and c.authorization_id=a.id
      where c.shop_id=target_shop and c.obligation_id=effective.obligation_id
        and a.current_state in ('authorized','executing','executed') and a.expires_at>clock_timestamp();
    if ledger_remaining is null or reserved>ledger_remaining then
      raise exception 'credit_refund_reservation_invalid' using errcode='23514';
    end if;
  end if;
  select count(*) into leg_count from private.sale_refund_authorization_legs l
    where l.shop_id=target_shop and l.authorization_id=target_authorization;
  select count(*) into expected_count from (values
    (parent.cash_reversal_cents::numeric+parent.reimb_cash_cents::numeric),
    (parent.card_reversal_cents::numeric+parent.reimb_card_cents::numeric)) x(amount) where amount>0;
  if leg_count<>expected_count
    or exists(select 1 from (values
        ('cash',parent.cash_reversal_cents::numeric,parent.reimb_cash_cents::numeric),
        ('card',parent.card_reversal_cents::numeric,parent.reimb_card_cents::numeric)) x(method,tender,reimbursement)
      left join private.sale_refund_authorization_legs l
        on l.shop_id=target_shop and l.authorization_id=target_authorization and l.method=x.method
      where (x.tender+x.reimbursement>0 and (l.method is null or l.tender_reversal_cents::numeric<>x.tender
        or l.reimbursement_cents::numeric<>x.reimbursement))
        or (x.tender+x.reimbursement=0 and l.method is not null)) then
    raise exception 'refund_plan_leg_mismatch' using errcode='23514';
  end if;
  if (parent.credit_reversal_cents>0)<>(select count(*)=1 from private.sale_refund_authorization_credit c
      where c.shop_id=target_shop and c.authorization_id=target_authorization
        and c.credit_reversal_cents=parent.credit_reversal_cents)
    or (parent.credit_reversal_cents=0 and exists(select 1 from private.sale_refund_authorization_credit c
      where c.shop_id=target_shop and c.authorization_id=target_authorization)) then
    raise exception 'refund_plan_credit_binding_mismatch' using errcode='23514';
  end if;
end
$function$;
revoke all on function private.assert_refund_plan(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.sale_refund_authorize(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
#variable_conflict use_variable
declare started jsonb; env jsonb; payload jsonb; op public.operations; sale_row public.sales;
  line_item jsonb; effective_row record; source_row record; product_ids uuid[]:='{}'::uuid[];
  shop uuid; opid uuid; actor uuid; saleid uuid; authid uuid:=gen_random_uuid(); customer uuid; obligation uuid;
  expected_revision bigint; revision bigint; source_kind text; source_id uuid; qty_milli numeric;
  prior_qty numeric; prior_value numeric; line_value numeric; total_value numeric:=0; line_no integer:=0;
  credit_before numeric:=0; debt_before numeric:=0; reserved_credit numeric:=0; card_cap numeric:=0; c_cash numeric; c_card numeric; c_credit numeric;
  reimb_cash numeric; reimb_card numeric; reduction numeric; refund_value numeric; ack text; reason text;
  cash_cap numeric; card_tender_cap numeric; leg_amount numeric; creation xid8:=pg_catalog.pg_current_xact_id();
  session_row public.shop_sessions; created_at timestamptz:=clock_timestamp();
begin
  started:=private.begin_operation(p_envelope,'sale.refund.authorize');
  if started->>'kind'<>'execute' then return started; end if;
  opid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope);
  shop:=(env->>'shop_id')::uuid; actor:=auth.uid(); payload:=env->'payload';
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=opid;
  if op.actor_role<>'owner' then return private.finish_operation(shop,opid,'rejected','not_authorized','{}'); end if;
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>7
    or not(payload?'saleId' and payload?'expectedRevision' and payload?'lines' and payload?'tenderInstruction'
      and payload?'reimbursementInstruction' and payload?'stockEffectAck' and payload?'reasonCode')
    or jsonb_typeof(payload->'saleId')<>'string' or not private.inventory_uuid(payload->>'saleId')
    or jsonb_typeof(payload->'expectedRevision')<>'number' or coalesce(payload->>'expectedRevision','') !~ '^(0|[1-9][0-9]{0,18})$'
    or jsonb_typeof(payload->'lines')<>'array' or jsonb_array_length(payload->'lines') not between 1 and 200
    or jsonb_typeof(payload->'tenderInstruction')<>'object'
    or jsonb_typeof(payload->'reimbursementInstruction')<>'object'
    or jsonb_typeof(payload->'stockEffectAck')<>'string'
    or payload->>'stockEffectAck' not in ('none','defer_to_count')
    or jsonb_typeof(payload->'reasonCode')<>'string' or coalesce(payload->>'reasonCode','') !~ '^[a-z][a-z0-9_]{0,63}$' then
    return private.finish_operation(shop,opid,'rejected','invalid_payload','{}');
  end if;
  if (payload->>'expectedRevision')::numeric>9223372036854775806::numeric then
    return private.finish_operation(shop,opid,'rejected','invalid_payload','{}');
  end if;
  saleid:=(payload->>'saleId')::uuid; expected_revision:=(payload->>'expectedRevision')::bigint;
  ack:=payload->>'stockEffectAck'; reason:=payload->>'reasonCode';
  if (select count(*) from jsonb_object_keys(payload->'tenderInstruction'))<>3
    or not(payload->'tenderInstruction'?'cashReversalCents' and payload->'tenderInstruction'?'cardReversalCents'
      and payload->'tenderInstruction'?'creditReversalCents')
    or (select count(*) from jsonb_object_keys(payload->'reimbursementInstruction'))<>2
    or not(payload->'reimbursementInstruction'?'cashCents' and payload->'reimbursementInstruction'?'cardCents') then
    return private.finish_operation(shop,opid,'rejected','invalid_payload','{}');
  end if;
  if exists(select 1 from jsonb_each(payload->'tenderInstruction') x where jsonb_typeof(x.value)<>'string' or x.value#>>'{}' !~ '^(0|[1-9][0-9]{0,18})$')
    or exists(select 1 from jsonb_each(payload->'reimbursementInstruction') x where jsonb_typeof(x.value)<>'string' or x.value#>>'{}' !~ '^(0|[1-9][0-9]{0,18})$') then
    return private.finish_operation(shop,opid,'rejected','invalid_payload','{}');
  end if;
  c_cash:=(payload->'tenderInstruction'->>'cashReversalCents')::numeric;
  c_card:=(payload->'tenderInstruction'->>'cardReversalCents')::numeric;
  c_credit:=(payload->'tenderInstruction'->>'creditReversalCents')::numeric;
  reimb_cash:=(payload->'reimbursementInstruction'->>'cashCents')::numeric;
  reimb_card:=(payload->'reimbursementInstruction'->>'cardCents')::numeric;
  if greatest(c_cash,c_card,c_credit,reimb_cash,reimb_card)>9223372036854775807::numeric then
    return private.finish_operation(shop,opid,'rejected','amount_out_of_range','{}');
  end if;
  perform 1 from public.shops s where s.id=shop for share;
  select s.* into session_row from public.shop_sessions s where s.shop_id=shop and s.id=op.shop_session_id and s.state='active' for update;
  if session_row.id is null then return private.finish_operation(shop,opid,'rejected','session_not_active','{}'); end if;
  perform private.lock_sale_amendment_subject(shop,saleid);
  select s.* into sale_row from public.sales s where s.shop_id=shop and s.id=saleid for update;
  if sale_row.id is null then return private.finish_operation(shop,opid,'rejected','sale_not_found','{}'); end if;
  revision:=private.sale_amendment_revision(shop,saleid);
  if revision<>expected_revision then return private.finish_operation(shop,opid,'rejected','sale_revision_conflict','{}'); end if;
  if exists(select 1 from private.sale_refund_authorizations a where a.shop_id=shop and a.sale_id=saleid
      and a.current_state in ('authorized','executing','executed') and a.expires_at>clock_timestamp()) then
    return private.finish_operation(shop,opid,'rejected','refund_authorization_open','{}');
  end if;
  for line_item in select value from jsonb_array_elements(payload->'lines') x(value) loop
    if jsonb_typeof(line_item)<>'object' or (select count(*) from jsonb_object_keys(line_item))<>4
      or not(line_item?'sourceType' and line_item?'sourceLineId' and line_item?'reverseQuantityThousandths' and line_item?'returnDisposition')
      or jsonb_typeof(line_item->'sourceType')<>'string' or jsonb_typeof(line_item->'sourceLineId')<>'string'
      or line_item->>'sourceType' not in ('sale_line','replacement_line') or not private.inventory_uuid(line_item->>'sourceLineId')
      or jsonb_typeof(line_item->'reverseQuantityThousandths')<>'string'
      or coalesce(line_item->>'reverseQuantityThousandths','') !~ '^[1-9][0-9]{0,13}$'
      or jsonb_typeof(line_item->'returnDisposition')<>'string'
      or line_item->>'returnDisposition' not in ('returned_sellable','returned_damaged','returned_expired','not_returned','digital') then
      return private.finish_operation(shop,opid,'rejected','invalid_payload','{}');
    end if;
    source_kind:=line_item->>'sourceType'; source_id:=(line_item->>'sourceLineId')::uuid;
    if exists(select 1 from jsonb_array_elements(payload->'lines') with ordinality prior(value,ordinality)
      where prior.ordinality<=line_no and prior.value->>'sourceType'=source_kind
        and prior.value->>'sourceLineId'=source_id::text) then
      -- A source may appear only once in a plan. Combining quantities in a
      -- single line keeps cumulative cent rounding and inventory provenance
      -- canonical.
      return private.finish_operation(shop,opid,'rejected','refund_duplicate_source_line','{}');
    end if;
    qty_milli:=(line_item->>'reverseQuantityThousandths')::numeric;
    select e.* into effective_row from private.effective_sale_lines(shop,saleid) e
      where e.line_id=source_id and e.is_replacement=(source_kind='replacement_line');
    if effective_row.line_id is null or qty_milli/1000>effective_row.quantity then
      return private.finish_operation(shop,opid,'rejected','refund_line_not_effective','{}');
    end if;
    if source_kind='sale_line' then
      select l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,l.pricing_mode,l.quantity,l.unit_price_cents,l.line_total_cents,l.product_price_id
        into source_row from public.sale_lines l where l.shop_id=shop and l.sale_id=saleid and l.id=source_id;
      select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_qty,prior_value
        from public.sale_amendment_lines l where l.shop_id=shop and l.sale_id=saleid and l.line_role='reversed' and l.original_sale_line_id=source_id;
    else
      select l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,l.pricing_mode,l.quantity,l.unit_price_cents,l.line_total_cents,l.product_price_id
        into source_row from public.sale_amendment_lines l where l.shop_id=shop and l.sale_id=saleid and l.id=source_id and l.line_role='replacement';
      select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_qty,prior_value
        from public.sale_amendment_lines l where l.shop_id=shop and l.sale_id=saleid and l.line_role='reversed' and l.original_amendment_line_id=source_id;
    end if;
    if source_row.id is null or source_row.product_kind<>effective_row.product_kind
      or (source_row.product_kind='physical' and line_item->>'returnDisposition'='digital')
      or (source_row.product_kind<>'physical' and line_item->>'returnDisposition'<>'digital') then
      return private.finish_operation(shop,opid,'rejected','refund_line_invalid','{}');
    end if;
    line_value:=floor(((prior_qty+qty_milli/1000)*1000*source_row.unit_price_cents+500)/1000)-prior_value;
    if line_value<0 or line_value>9223372036854775807::numeric then
      return private.finish_operation(shop,opid,'rejected','refund_line_amount_invalid','{}');
    end if;
    total_value:=total_value+line_value; line_no:=line_no+1;
    product_ids:=array_append(product_ids,source_row.product_id);
  end loop;
  select coalesce(array_agg(distinct x order by x),'{}'::uuid[]) into product_ids from unnest(product_ids) x;
  select coalesce(sum(t.amount_cents::numeric),0) into cash_cap from private.effective_sale_tenders(shop,saleid) t where t.tender_type='cash';
  select coalesce(sum(t.amount_cents::numeric),0) into card_tender_cap from private.effective_sale_tenders(shop,saleid) t where t.tender_type='card';
  select coalesce(sum(t.amount_cents::numeric),0) into credit_before from private.effective_sale_tenders(shop,saleid) t where t.tender_type='credit';
  if cash_cap<0 or card_tender_cap<0 or credit_before<0 then return private.finish_operation(shop,opid,'rejected','sale_financial_state_invalid','{}'); end if;
  refund_value:=total_value;
  if c_cash>cash_cap or c_card>card_tender_cap or c_credit>credit_before
    or c_cash+c_card+c_credit<>refund_value then
    return private.finish_operation(shop,opid,'rejected','refund_tender_allocation_invalid','{}');
  end if;
  select o.customer_id,o.id into customer,obligation from public.credit_obligations o where o.shop_id=shop and o.sale_id=saleid and o.source='sale';
  if c_credit>0 and obligation is null then return private.finish_operation(shop,opid,'rejected','credit_obligation_not_found','{}'); end if;
  if obligation is not null then
    perform private.customer_credit_lock(shop,customer);
    perform 1 from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer order by o.ledger_seq,o.id for update;
    select coalesce(l.remaining_cents,0) into debt_before from private.checked_credit_obligation_ledger(shop,customer) l where l.obligation_id=obligation;
    select coalesce(sum(a.planned_reduction_cents::numeric),0) into reserved_credit
      from private.sale_refund_authorizations a join private.sale_refund_authorization_credit c
        on c.shop_id=a.shop_id and c.authorization_id=a.id
      where c.shop_id=shop and c.obligation_id=obligation and a.current_state in ('authorized','executing','executed')
        and a.expires_at>clock_timestamp();
    if reserved_credit>debt_before then return private.finish_operation(shop,opid,'rejected','credit_refund_reservation_invalid','{}'); end if;
    debt_before:=greatest(debt_before-reserved_credit,0);
    select coalesce(sum(a.amount_cents::numeric),0) into card_cap from public.credit_repayment_allocations a
      join public.credit_repayments r on r.shop_id=a.shop_id and r.id=a.repayment_id
      where a.shop_id=shop and a.customer_id=customer and a.obligation_id=obligation and r.method='card';
    select card_cap-coalesce(sum(x.reimbursement_cents::numeric),0) into card_cap
      from private.sale_refund_payout_reimbursements x where x.shop_id=shop and x.customer_id=customer and x.obligation_id=obligation and x.method='card';
  else debt_before:=0; card_cap:=0; end if;
  reduction:=least(c_credit,greatest(debt_before,0));
  if c_credit<least(refund_value,greatest(debt_before,0)) then
    return private.finish_operation(shop,opid,'rejected','debt_first_violation','{}');
  end if;
  if reimb_cash+reimb_card<>c_credit-reduction or reimb_card>greatest(card_cap,0) then
    return private.finish_operation(shop,opid,'rejected','credit_reimbursement_invalid','{}');
  end if;
  if refund_value=reduction and cardinality(product_ids)>0 then
    perform private.inventory_lock_products(shop,product_ids,'update');
  end if;
  if (c_cash+c_card+reimb_cash+reimb_card)>0 and ack<>'defer_to_count'
    and exists(select 1 from jsonb_array_elements(payload->'lines') x
      join lateral private.effective_sale_lines(shop,saleid) e
        on e.line_id=(x.value->>'sourceLineId')::uuid
       and e.is_replacement=(x.value->>'sourceType'='replacement_line')
      where x.value->>'returnDisposition'='returned_sellable' and e.product_kind='physical') then
    return private.finish_operation(shop,opid,'rejected','stock_effect_ack_required','{}');
  end if;
  authid:=gen_random_uuid();
  perform set_config('avyl.refund_authorization_write',shop::text||':'||saleid::text||':'||opid::text||':'||creation::text,true);
  insert into private.sale_refund_authorizations(shop_id,id,sale_id,operation_id,authorization_session_id,authorized_by,authorized_role,
    expected_revision,refund_value_cents,cash_reversal_cents,card_reversal_cents,credit_reversal_cents,planned_reduction_cents,
    reimb_cash_cents,reimb_card_cents,stock_effect_ack,reason_code,authorized_at,expires_at,creation_xid,current_state,state_seq)
  values(shop,authid,saleid,opid,op.shop_session_id,actor,'owner',revision,refund_value::bigint,c_cash::bigint,c_card::bigint,c_credit::bigint,
    reduction::bigint,reimb_cash::bigint,reimb_card::bigint,ack,reason,created_at,created_at+interval '24 hours',creation,'authorized',0);
  perform set_config('avyl.refund_authorization_write',shop::text||':'||saleid::text||':'||opid::text||':'||creation::text,true);
  line_no:=0;
  for line_item in select value from jsonb_array_elements(payload->'lines') x(value) loop
    line_no:=line_no+1; source_kind:=line_item->>'sourceType'; source_id:=(line_item->>'sourceLineId')::uuid; qty_milli:=(line_item->>'reverseQuantityThousandths')::numeric;
    select e.* into effective_row from private.effective_sale_lines(shop,saleid) e where e.line_id=source_id and e.is_replacement=(source_kind='replacement_line');
    if source_kind='sale_line' then
      select l.* into source_row from public.sale_lines l where l.shop_id=shop and l.sale_id=saleid and l.id=source_id;
      select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_qty,prior_value from public.sale_amendment_lines l
        where l.shop_id=shop and l.sale_id=saleid and l.line_role='reversed' and l.original_sale_line_id=source_id;
    else
      select l.* into source_row from public.sale_amendment_lines l where l.shop_id=shop and l.sale_id=saleid and l.id=source_id and l.line_role='replacement';
      select coalesce(sum(l.quantity),0),coalesce(sum(l.line_total_cents::numeric),0) into prior_qty,prior_value from public.sale_amendment_lines l
        where l.shop_id=shop and l.sale_id=saleid and l.line_role='reversed' and l.original_amendment_line_id=source_id;
    end if;
    line_value:=floor(((prior_qty+qty_milli/1000)*1000*source_row.unit_price_cents+500)/1000)-prior_value;
    insert into private.sale_refund_authorization_lines(shop_id,authorization_id,sale_id,line_number,source_type,original_sale_line_id,original_amendment_line_id,
      product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
    values(shop,authid,saleid,line_no,case when source_kind='sale_line' then 'sale_line' else 'amendment_replacement' end,
      case when source_kind='sale_line' then source_id end,
      case when source_kind='replacement_line' then source_id end,source_row.product_id,source_row.product_kind,qty_milli/1000,
      line_value::bigint,line_item->>'returnDisposition',creation);
  end loop;
  if c_credit>0 then
    insert into private.sale_refund_authorization_credit(shop_id,authorization_id,sale_id,customer_id,obligation_id,credit_reversal_cents,creation_xid)
    values(shop,authid,saleid,customer,obligation,c_credit::bigint,creation);
  end if;
  if c_cash+reimb_cash>0 then insert into private.sale_refund_authorization_legs(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,creation_xid)
    values(shop,authid,saleid,'cash',c_cash::bigint,reimb_cash::bigint,creation); end if;
  if c_card+reimb_card>0 then insert into private.sale_refund_authorization_legs(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,creation_xid)
    values(shop,authid,saleid,'card',c_card::bigint,reimb_card::bigint,creation); end if;
  perform private.assert_refund_plan(shop,authid);
  perform private.sale_refund_transition(shop,authid,opid,'authorized',reason);
  if not exists(select 1 from private.sale_refund_authorization_legs l
      where l.shop_id=shop and l.authorization_id=authid) then
    perform private.sale_refund_complete(shop,authid,opid,'immediate');
  end if;
  return private.finish_operation(shop,opid,'accepted','refund_authorized',jsonb_build_object('entity_refs',jsonb_build_array(
    jsonb_build_object('type','refund_authorization','id',authid::text))));
end
$function$;
revoke all on function public.sale_refund_authorize(jsonb) from public,anon,service_role;
grant execute on function public.sale_refund_authorize(jsonb) to authenticated;

create or replace function private.assert_sale_refund_integrity(target_shop uuid,target_authorization uuid,target_mode text)
returns void language plpgsql security definer set search_path=''
as $function$
declare a private.sale_refund_authorizations; completion private.sale_refund_completions; phase private.sale_refund_finalization_phases;
begin
  select x.* into a from private.sale_refund_authorizations x
    where x.shop_id=target_shop and x.id=target_authorization;
  if not found then raise exception 'refund_authorization_missing' using errcode='23503'; end if;
  select p.* into phase from private.sale_refund_finalization_phases p
    where p.shop_id=target_shop and p.authorization_id=target_authorization;
  select c.* into completion from private.sale_refund_completions c
    where c.shop_id=target_shop and c.authorization_id=target_authorization;
  if target_mode='pre_seal' then
    if phase.phase is distinct from 'open' or phase.creation_xid<>pg_catalog.pg_current_xact_id()
      or a.current_state not in ('authorized','executed') or completion.authorization_id is null then
      raise exception 'refund_preseal_phase_or_completion_mismatch' using errcode='23514';
    end if;
  elsif target_mode='commit' then
    if (a.current_state='completed')<>(completion.authorization_id is not null)
      or (a.current_state='completed') is distinct from coalesce(phase.phase='sealed',false)
      or phase.phase='open' or (a.current_state not in ('completed','cancelled') and phase.authorization_id is not null) then
      raise exception 'refund_terminal_phase_cardinality_mismatch' using errcode='23514';
    end if;
  else raise exception 'refund_integrity_mode_invalid' using errcode='22023'; end if;
  if completion.authorization_id is not null then
    if completion.sale_id is distinct from a.sale_id or completion.amendment_kind<>'refund'
      or completion.creation_xid<>phase.creation_xid or completion.event_session_id<>phase.session_id
      or completion.completion_operation_id<>phase.operation_id then
      raise exception 'refund_completion_provenance_mismatch' using errcode='23514';
    end if;
    if exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=target_shop and l.authorization_id=target_authorization
      and (select count(*) from private.sale_refund_payouts p where p.shop_id=l.shop_id and p.authorization_id=l.authorization_id and p.method=l.method)<>1)
      or (select count(*) from private.sale_refund_payouts p where p.shop_id=target_shop and p.authorization_id=target_authorization)
        <> (select count(*) from private.sale_refund_authorization_legs l where l.shop_id=target_shop and l.authorization_id=target_authorization) then
      raise exception 'refund_payout_cardinality_mismatch' using errcode='23514';
    end if;
    if exists(select 1 from private.sale_refund_payouts p where p.shop_id=target_shop and p.authorization_id=target_authorization
      and ((p.reimbursement_cents>0 and (select count(*) from private.sale_refund_payout_reimbursements r where r.shop_id=p.shop_id and r.payout_id=p.id)<>1)
        or (p.reimbursement_cents=0 and exists(select 1 from private.sale_refund_payout_reimbursements r where r.shop_id=p.shop_id and r.payout_id=p.id)))) then
      raise exception 'refund_reimbursement_cardinality_mismatch' using errcode='23514';
    end if;
    if exists(select 1 from private.sale_refund_payouts p where p.shop_id=target_shop and p.authorization_id=target_authorization
      and ((p.method='cash' and (select count(*) from public.cash_movements m where m.shop_id=p.shop_id and m.sale_refund_payout_id=p.id)<>1)
        or (p.method='card' and exists(select 1 from public.cash_movements m where m.shop_id=p.shop_id and m.sale_refund_payout_id=p.id)))) then
      raise exception 'refund_cash_movement_cardinality_mismatch' using errcode='23514';
    end if;
    if a.planned_reduction_cents>0 and (select count(*) from private.credit_obligation_reductions r
        join private.sale_refund_authorization_credit c on c.shop_id=r.shop_id and c.obligation_id=r.obligation_id
       where c.shop_id=target_shop and c.authorization_id=target_authorization and r.sale_amendment_id=completion.amendment_id
         and r.amount_cents=a.planned_reduction_cents)<>1 then
      raise exception 'refund_credit_reduction_mismatch' using errcode='23514';
    end if;
    if (select coalesce(sum(r.reimbursement_cents::numeric),0) from private.sale_refund_payout_reimbursements r
        where r.shop_id=target_shop and r.authorization_id=target_authorization)
      <> (a.reimb_cash_cents::numeric+a.reimb_card_cents::numeric)
      or (select coalesce(sum(r.reimbursement_cents::numeric),0) from private.sale_refund_payout_reimbursements r
        where r.shop_id=target_shop and r.authorization_id=target_authorization)
        >(select coalesce(sum(x.amount_cents::numeric),0) from private.sale_refund_authorization_credit c
          join public.credit_repayment_allocations x on x.shop_id=c.shop_id and x.customer_id=c.customer_id and x.obligation_id=c.obligation_id
          where c.shop_id=target_shop and c.authorization_id=target_authorization)
      or a.reimb_card_cents::numeric>(select coalesce(sum(x.amount_cents::numeric),0)
        from private.sale_refund_authorization_credit c join public.credit_repayment_allocations x
          on x.shop_id=c.shop_id and x.customer_id=c.customer_id and x.obligation_id=c.obligation_id
        join public.credit_repayments r on r.shop_id=x.shop_id and r.id=x.repayment_id and r.method='card'
        where c.shop_id=target_shop and c.authorization_id=target_authorization) then
      raise exception 'refund_credit_reimbursement_conservation_failed' using errcode='23514';
    end if;
  end if;
end
$function$;
revoke all on function private.assert_sale_refund_integrity(uuid,uuid,text) from public,anon,authenticated,service_role;

create or replace function private.sale_refund_complete(target_shop uuid,target_authorization uuid,target_operation uuid,target_path text)
returns uuid language plpgsql security definer set search_path=''
as $function$
declare a private.sale_refund_authorizations; op public.operations; sale_row public.sales; current_session public.shop_sessions;
  leg private.sale_refund_authorization_legs; attempt_row private.sale_refund_attempts; source record; plan record; overlap record;
  amendment uuid:=gen_random_uuid(); line_id uuid; payout_id uuid; customer uuid; obligation uuid; product_ids uuid[]:='{}'::uuid[];
  line_num integer:=0; inv_state text; stock_count uuid; decision_line uuid; effective_revision bigint;
begin
  select x.* into a from private.sale_refund_authorizations x
    where x.shop_id=target_shop and x.id=target_authorization for update;
  if not found then raise exception 'refund_authorization_missing' using errcode='23503'; end if;
  select o.* into op from public.operations o where o.shop_id=target_shop and o.operation_id=target_operation for update;
  if not found or op.state<>'claimed' or op.actor_user_id is distinct from auth.uid()
    or op.operation_type<>(case when target_path='immediate' then 'sale.refund.authorize' else 'sale.refund.finalize' end)
    or op.actor_role not in ('owner','worker') then raise exception 'refund_completion_operation_invalid' using errcode='42501'; end if;
  select s.* into sale_row from public.sales s where s.shop_id=target_shop and s.id=a.sale_id for update;
  select ss.* into current_session from public.shop_sessions ss where ss.shop_id=target_shop and ss.id=op.shop_session_id
    and ss.state='active' for update;
  if current_session.id is null then raise exception 'refund_completion_session_not_active' using errcode='23514'; end if;
  if target_path='finalize' and a.current_state<>'executed' then raise exception 'refund_execution_incomplete' using errcode='23514'; end if;
  if target_path='immediate' and (a.current_state<>'authorized' or a.operation_id<>target_operation
    or exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=target_shop and l.authorization_id=target_authorization)) then
    raise exception 'refund_immediate_completion_invalid' using errcode='23514'; end if;
  if exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=target_shop and l.authorization_id=target_authorization
    and (select count(*) from private.sale_refund_attempts x where x.shop_id=l.shop_id and x.authorization_id=l.authorization_id
      and x.method=l.method and x.outcome='executed')<>1)
    or exists(select 1 from private.sale_refund_attempts x where x.shop_id=target_shop and x.authorization_id=target_authorization and x.outcome='unresolved') then
    raise exception 'refund_execution_incomplete' using errcode='23514';
  end if;
  if exists(select 1 from private.sale_refund_authorization_legs l join private.sale_refund_attempts x
      on x.shop_id=l.shop_id and x.authorization_id=l.authorization_id and x.method=l.method and x.outcome='executed'
    where l.shop_id=target_shop and l.authorization_id=target_authorization and l.method='cash'
      and x.execution_session_id<>current_session.id) then
    raise exception 'refund_cash_session_mismatch' using errcode='23514';
  end if;
  select c.customer_id,c.obligation_id into customer,obligation from private.sale_refund_authorization_credit c
    where c.shop_id=target_shop and c.authorization_id=target_authorization;
  if customer is not null then
    perform private.customer_credit_lock(target_shop,customer);
    perform 1 from public.credit_obligations o where o.shop_id=target_shop and o.customer_id=customer order by o.ledger_seq,o.id for update;
    if a.planned_reduction_cents>0 and not exists(select 1 from private.checked_credit_obligation_ledger(target_shop,customer) l
        where l.obligation_id=obligation and l.remaining_cents>=a.planned_reduction_cents) then
      raise exception 'credit_refund_reservation_invalid' using errcode='23514';
    end if;
  end if;
  select coalesce(array_agg(distinct l.product_id order by l.product_id),'{}'::uuid[]) into product_ids
    from private.sale_refund_authorization_lines l where l.shop_id=target_shop and l.authorization_id=target_authorization
      and l.product_kind='physical';
  if cardinality(product_ids)>0 then
    perform private.inventory_lock_products(target_shop,product_ids,'update');
    perform 1 from public.stock_count_lines cl where cl.shop_id=target_shop and cl.product_id=any(product_ids) order by cl.count_id,cl.product_id for update;
  end if;
  effective_revision:=private.sale_amendment_revision(target_shop,a.sale_id);
  if effective_revision<>a.expected_revision then raise exception 'refund_sale_revision_changed' using errcode='23514'; end if;
  perform private.assert_refund_plan(target_shop,target_authorization);

  perform set_config('avyl.refund_phase_write',target_shop::text||':'||target_authorization::text||':'||target_operation::text||':'||pg_catalog.pg_current_xact_id()::text,true);
  insert into private.sale_refund_finalization_phases(shop_id,authorization_id,sale_id,amendment_id,operation_id,session_id,
    actor_user_id,actor_role,path,phase,opened_at,creation_xid)
  values(target_shop,target_authorization,a.sale_id,amendment,target_operation,current_session.id,op.actor_user_id,op.actor_role,
    target_path,'open',clock_timestamp(),pg_catalog.pg_current_xact_id());

  perform set_config('avyl.sale_amendment_write',target_shop::text||':'||a.sale_id::text||':'||target_operation::text,true);
  insert into public.sale_amendments(id,shop_id,sale_id,original_sale_operation_id,original_sale_session_id,original_sale_actor_user_id,
    operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,seq,stock_effect_ack)
  values(amendment,target_shop,a.sale_id,sale_row.operation_id,sale_row.shop_session_id,sale_row.actor_user_id,
    target_operation,current_session.id,op.actor_user_id,op.actor_role,'refund',effective_revision+1,a.stock_effect_ack);
  perform set_config('avyl.sale_amendment_child_write',target_shop::text||':'||amendment::text,true);
  for plan in select l.* from private.sale_refund_authorization_lines l where l.shop_id=target_shop and l.authorization_id=target_authorization order by l.line_number loop
    if plan.source_type='sale_line' then
      select l.* into source from public.sale_lines l where l.shop_id=target_shop and l.id=plan.original_sale_line_id and l.sale_id=a.sale_id;
    else
      select l.* into source from public.sale_amendment_lines l where l.shop_id=target_shop and l.id=plan.original_amendment_line_id and l.sale_id=a.sale_id and l.line_role='replacement';
    end if;
    inv_state:=case when plan.product_kind<>'physical' then 'not_applicable'
      when plan.return_disposition<>'returned_sellable' then 'not_restored' else 'restore_posted' end;
    stock_count:=null; decision_line:=null;
    if plan.product_kind='physical' and plan.return_disposition='returned_sellable' then
      select * into overlap from private.sale_correction_stock_overlap(target_shop,a.sale_id,
        case when plan.source_type='sale_line' then 'sale_line' else 'replacement_line' end,
        coalesce(plan.original_sale_line_id,plan.original_amendment_line_id),current_session.id,plan.quantity);
      if overlap.disposition='absorbed' then inv_state:='absorbed_by_count'; stock_count:=overlap.count_id; decision_line:=overlap.decision_line_id;
      elsif overlap.disposition in ('unknown','capacity_exceeded') then
        if a.stock_effect_ack='defer_to_count' then inv_state:='deferred_to_count';
        else raise exception 'reconciliation_overlap_unknown' using errcode='23514'; end if;
      elsif overlap.disposition='not_absorbed' then inv_state:='restore_posted';
      else raise exception 'refund_inventory_overlap_invalid' using errcode='23514'; end if;
    end if;
    line_id:=gen_random_uuid(); line_num:=line_num+1;
    insert into public.sale_amendment_lines(id,shop_id,amendment_id,sale_id,line_number,line_role,original_sale_line_id,
      original_amendment_line_id,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,
      line_total_cents,product_price_id,inventory_effect_state,overlap_count_id,return_disposition)
    values(line_id,target_shop,amendment,a.sale_id,line_num,'reversed',plan.original_sale_line_id,plan.original_amendment_line_id,
      source.product_id,source.product_name,source.product_kind,source.unit_code,source.pricing_mode,plan.quantity,source.unit_price_cents,
      plan.planned_value_cents,source.product_price_id,inv_state,stock_count,plan.return_disposition);
  end loop;
  line_num:=0;
  for plan in select * from (values ('cash',a.cash_reversal_cents),('card',a.card_reversal_cents),('credit',a.credit_reversal_cents)) x(method,amount) where amount>0 loop
    line_num:=line_num+1;
    insert into public.sale_amendment_tenders(id,shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state)
    values(gen_random_uuid(),target_shop,amendment,a.sale_id,plan.method,'reversal',plan.amount,-1,
      case when plan.method='cash' then 'till' else 'not_applicable' end);
  end loop;
  perform set_config('avyl.refund_completion_write',target_shop::text||':'||target_authorization::text||':'||target_operation::text||':'||pg_catalog.pg_current_xact_id()::text,true);
  insert into private.sale_refund_completions(shop_id,authorization_id,sale_id,amendment_id,amendment_kind,completion_operation_id,
    event_session_id,actor_user_id,actor_role,completion_path,recorded_at,creation_xid)
  values(target_shop,target_authorization,a.sale_id,amendment,'refund',target_operation,current_session.id,op.actor_user_id,op.actor_role,
    target_path,clock_timestamp(),pg_catalog.pg_current_xact_id());
  for leg in select l.* from private.sale_refund_authorization_legs l where l.shop_id=target_shop and l.authorization_id=target_authorization order by case l.method when 'card' then 1 else 2 end loop
    select x.* into attempt_row from private.sale_refund_attempts x where x.shop_id=target_shop and x.authorization_id=target_authorization
      and x.method=leg.method and x.outcome='executed' for share;
    payout_id:=gen_random_uuid();
    perform set_config('avyl.refund_payout_write',target_shop::text||':'||target_authorization::text||':'||target_operation::text||':'||pg_catalog.pg_current_xact_id()::text,true);
    insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,
      attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,
      actor_user_id,recorded_at,creation_xid)
    values(target_shop,payout_id,target_authorization,a.sale_id,amendment,attempt_row.id,leg.method,attempt_row.execution_session_id,
      'executed',leg.amount_cents,leg.tender_reversal_cents,leg.reimbursement_cents,case when leg.method='cash' then 'till' else 'not_applicable' end,
      target_operation,current_session.id,op.actor_user_id,clock_timestamp(),pg_catalog.pg_current_xact_id());
    if leg.reimbursement_cents>0 then
      perform set_config('avyl.refund_reimbursement_write',target_shop::text||':'||target_authorization::text||':'||target_operation::text||':'||pg_catalog.pg_current_xact_id()::text,true);
      insert into private.sale_refund_payout_reimbursements(shop_id,payout_id,authorization_id,sale_id,customer_id,obligation_id,method,reimbursement_cents,creation_xid)
      values(target_shop,payout_id,target_authorization,a.sale_id,customer,obligation,leg.method,leg.reimbursement_cents,pg_catalog.pg_current_xact_id());
    end if;
  end loop;
  if a.planned_reduction_cents>0 then
    perform set_config('avyl.credit_reduction_write',target_shop::text||':'||amendment::text||':'||target_operation::text||':'||pg_catalog.pg_current_xact_id()::text,true);
    insert into private.credit_obligation_reductions(shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
    values(target_shop,customer,obligation,a.sale_id,amendment,a.planned_reduction_cents,clock_timestamp());
  end if;
  perform set_config('avyl.cash_write',target_shop::text||':'||target_operation::text,true);
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_refund_payout_id,sale_refund_payout_method)
  select p.shop_id,target_operation,current_session.id,op.actor_user_id,'cash_refund',p.amount_cents,'out',p.id,'cash'
    from private.sale_refund_payouts p where p.shop_id=target_shop and p.authorization_id=target_authorization and p.method='cash';
  for plan in select l.* from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=amendment
      and l.line_role='reversed' order by l.line_number loop
    if plan.inventory_effect_state='absorbed_by_count' then
      select d.id into decision_line from public.stock_reconciliation_decision_lines d
        where d.shop_id=target_shop and d.count_id=plan.overlap_count_id and d.product_id=plan.product_id and d.decision='approve';
      if decision_line is null then raise exception 'refund_overlap_decision_missing' using errcode='23514'; end if;
      perform set_config('avyl.sale_amendment_claim_write',target_shop::text||':'||amendment::text,true);
      insert into public.sale_amendment_inventory_overlap_claims(id,shop_id,amendment_id,sale_id,correction_line_id,count_id,
        product_id,decision_line_id,quantity)
      values(gen_random_uuid(),target_shop,amendment,a.sale_id,plan.id,plan.overlap_count_id,plan.product_id,decision_line,plan.quantity);
    elsif plan.inventory_effect_state='restore_posted' then
      perform set_config('avyl.operation_claim',target_shop::text||':'||target_operation::text,true);
      perform set_config('avyl.operation_execute',target_shop::text||':'||target_operation::text,true);
      perform set_config('avyl.inventory_write',target_shop::text||':'||target_operation::text,true);
      insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
        sale_amendment_line_id,operation_id,shop_session_id,actor_user_id)
      values(target_shop,plan.product_id,'physical',plan.unit_code,plan.quantity,'refund_restore',plan.id,target_operation,current_session.id,op.actor_user_id);
    end if;
  end loop;
  perform private.assert_sale_refund_integrity(target_shop,target_authorization,'pre_seal');
  perform private.assert_amendment_event(target_shop,amendment);
  perform private.sale_refund_transition(target_shop,target_authorization,target_operation,'completed',a.reason_code);
  return amendment;
end
$function$;
revoke all on function private.sale_refund_complete(uuid,uuid,uuid,text),private.assert_sale_refund_integrity(uuid,uuid,text)
  from public,anon,authenticated,service_role;

create or replace function public.sale_refund_finalize(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
#variable_conflict use_variable
declare started jsonb; env jsonb; payload jsonb; op public.operations; parent private.sale_refund_authorizations;
  shop uuid; opid uuid; authid uuid; saleid uuid; session_row public.shop_sessions; amendment uuid;
begin
  started:=private.begin_operation(p_envelope,'sale.refund.finalize');
  if started->>'kind'<>'execute' then return started; end if;
  opid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; payload:=env->'payload';
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=opid;
  if op.actor_role not in ('owner','worker') then return private.finish_operation(shop,opid,'rejected','not_authorized','{}'); end if;
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>1
    or not(payload?'authorizationId') or jsonb_typeof(payload->'authorizationId')<>'string'
    or not private.inventory_uuid(payload->>'authorizationId') then
    return private.finish_operation(shop,opid,'rejected','invalid_payload','{}');
  end if;
  authid:=(payload->>'authorizationId')::uuid;
  select a.sale_id into saleid from private.sale_refund_authorizations a where a.shop_id=shop and a.id=authid;
  if saleid is null then return private.finish_operation(shop,opid,'rejected','refund_authorization_not_found','{}'); end if;
  perform 1 from public.shops s where s.id=shop for share;
  select s.* into session_row from public.shop_sessions s where s.shop_id=shop and s.id=op.shop_session_id and s.state='active' for update;
  if session_row.id is null then return private.finish_operation(shop,opid,'rejected','session_not_active','{}'); end if;
  perform private.lock_sale_amendment_subject(shop,saleid);
  select a.* into parent from private.sale_refund_authorizations a where a.shop_id=shop and a.id=authid for update;
  if not found then return private.finish_operation(shop,opid,'rejected','refund_authorization_not_found','{}'); end if;
  if parent.current_state<>'executed' then return private.finish_operation(shop,opid,'rejected','refund_execution_incomplete','{}'); end if;
  perform 1 from private.sale_refund_attempts x where x.shop_id=shop and x.authorization_id=authid order by x.id for share;
  if exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=shop and l.authorization_id=authid
    and not exists(select 1 from private.sale_refund_attempts x where x.shop_id=l.shop_id and x.authorization_id=l.authorization_id
      and x.method=l.method and x.outcome='executed'))
    or exists(select 1 from private.sale_refund_attempts x where x.shop_id=shop and x.authorization_id=authid and x.outcome='unresolved') then
    return private.finish_operation(shop,opid,'rejected','refund_execution_incomplete','{}');
  end if;
  amendment:=private.sale_refund_complete(shop,authid,opid,'finalize');
  return private.finish_operation(shop,opid,'accepted','refund_completed',jsonb_build_object('entity_refs',jsonb_build_array(
    jsonb_build_object('type','refund_authorization','id',authid::text),jsonb_build_object('type','sale_amendment','id',amendment::text))));
end
$function$;
revoke all on function public.sale_refund_finalize(jsonb) from public,anon,service_role;
grant execute on function public.sale_refund_finalize(jsonb) to authenticated;

-- Extend the existing amendment gates without changing their correction
-- branch. Refund amendments additionally require the canonical open phase.
create or replace function private.guard_sale_amendment_write()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare expected bigint; op public.operations;
begin
  if tg_op<>'INSERT' then raise exception 'sale amendment ledger is immutable' using errcode='23514'; end if;
  if new.creation_xid is distinct from pg_catalog.pg_current_xact_id() then
    raise exception 'sale amendment creation transaction stamp is database controlled' using errcode='23514';
  end if;
  perform private.lock_sale_amendment_subject(new.shop_id,new.sale_id);
  select coalesce(max(a.seq),0)+1 into expected from public.sale_amendments a where a.shop_id=new.shop_id and a.sale_id=new.sale_id;
  if new.seq<>expected then raise exception 'sale amendment revision conflict' using errcode='23514'; end if;
  select o.* into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id for update;
  if new.amendment_kind='refund' then
    if current_setting('avyl.sale_amendment_write',true) is distinct from new.shop_id::text||':'||new.sale_id::text||':'||new.operation_id::text
      or not found or op.state<>'claimed' or op.actor_user_id is distinct from auth.uid()
      or op.operation_type not in ('sale.refund.finalize','sale.refund.authorize')
      or not exists(select 1 from private.sale_refund_finalization_phases p
        where p.shop_id=new.shop_id and p.amendment_id=new.id and p.operation_id=new.operation_id and p.phase='open'
          and p.creation_xid=pg_catalog.pg_current_xact_id() and private.refund_phase_open(p.shop_id,p.authorization_id,p.operation_id)) then
      raise exception 'refund amendment requires canonical open phase' using errcode='42501';
    end if;
  elsif current_setting('avyl.sale_amendment_write',true) is distinct from new.shop_id::text||':'||new.sale_id::text||':'||new.operation_id::text then
    -- Preserve the established 13.0B correction writer contract verbatim.
    raise exception 'sale amendment insert requires trusted future command' using errcode='42501';
  end if;
  return new;
end
$function$;

create or replace function private.guard_sale_amendment_child_write()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare event_id uuid; event_shop uuid; parent_created_xid xid8; event_row public.sale_amendments;
begin
  if tg_op<>'INSERT' then raise exception 'sale amendment ledger is immutable' using errcode='23514'; end if;
  event_id:=new.amendment_id; event_shop:=new.shop_id;
  if current_setting('avyl.sale_amendment_child_write',true) is distinct from event_shop::text||':'||event_id::text then
    raise exception 'sale amendment child insert requires trusted writer' using errcode='42501';
  end if;
  select a.* into event_row from public.sale_amendments a where a.shop_id=event_shop and a.id=event_id;
  parent_created_xid:=event_row.creation_xid;
  if parent_created_xid is distinct from pg_catalog.pg_current_xact_id() then
    raise exception 'sale amendment children must be created with their event' using errcode='23514';
  end if;
  if event_row.amendment_kind='refund' and not exists(select 1 from private.sale_refund_finalization_phases p
      where p.shop_id=event_shop and p.amendment_id=event_id and p.operation_id=event_row.operation_id
        and p.phase='open' and p.creation_xid=pg_catalog.pg_current_xact_id()
        and private.refund_phase_open(p.shop_id,p.authorization_id,p.operation_id)) then
    raise exception 'refund amendment child requires open phase' using errcode='23514';
  end if;
  return new;
end
$function$;

-- Preserve the fully reviewed 13.0C correction assertion before extending
-- the public assertion with its refund branch.
do $preserve_13c_assertion$
declare source text;
begin
  if to_regprocedure('private.assert_amendment_event_13c(uuid,uuid)') is null then
    source:=pg_catalog.pg_get_functiondef('private.assert_amendment_event(uuid,uuid)'::regprocedure);
    source:=pg_catalog.replace(source,'FUNCTION private.assert_amendment_event(', 'FUNCTION private.assert_amendment_event_13c(');
    execute source;
  end if;
end
$preserve_13c_assertion$;

create or replace function private.assert_amendment_event(target_shop uuid,target_amendment uuid)
returns void language plpgsql security definer set search_path=''
as $function$
declare e public.sale_amendments; line_delta numeric; tender_delta numeric; a private.sale_refund_authorizations;
  completion private.sale_refund_completions; source_row record; reversed_row record;
  cumulative_qty numeric; cumulative_value numeric; expected_value numeric; invalid boolean;
begin
  select x.* into e from public.sale_amendments x where x.shop_id=target_shop and x.id=target_amendment;
  if not found then return; end if;
  if e.amendment_kind='refund' then
    select x.* into completion from private.sale_refund_completions x where x.shop_id=target_shop and x.amendment_id=target_amendment;
    select x.* into a from private.sale_refund_authorizations x where x.shop_id=target_shop and x.sale_id=e.sale_id
      and exists(select 1 from private.sale_refund_completions c where c.shop_id=x.shop_id and c.authorization_id=x.id and c.amendment_id=target_amendment);
    if completion.authorization_id is null or a.id is null
      or not exists(select 1 from public.operations o where o.shop_id=e.shop_id and o.operation_id=e.operation_id
        and o.actor_user_id=e.actor_user_id and o.actor_role=e.actor_role
        and o.shop_session_id=e.event_session_id and o.operation_type in ('sale.refund.finalize','sale.refund.authorize')
        and (o.state='accepted' or (o.state='claimed' and exists(select 1 from private.sale_refund_finalization_phases f
          where f.shop_id=o.shop_id and f.amendment_id=target_amendment and f.operation_id=o.operation_id
            and f.phase='open' and f.creation_xid=pg_catalog.pg_current_xact_id()))))
      or completion.creation_xid<>e.creation_xid then
      raise exception 'sale refund operation binding failed' using errcode='23514';
    end if;
    select coalesce(sum(-l.line_total_cents::numeric),0) into line_delta from public.sale_amendment_lines l
      where l.shop_id=target_shop and l.amendment_id=target_amendment and l.line_role='reversed';
    select coalesce(sum(t.amount_cents::numeric*t.direction),0) into tender_delta from public.sale_amendment_tenders t
      where t.shop_id=target_shop and t.amendment_id=target_amendment;
    if line_delta<>tender_delta or line_delta<>-a.refund_value_cents::numeric
      or exists(select 1 from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=target_amendment and l.line_role<>'reversed')
      or exists(select 1 from public.sale_amendment_tenders t where t.shop_id=target_shop and t.amendment_id=target_amendment
        and (t.effect_type<>'reversal' or t.direction<>-1)) then
      raise exception 'sale refund exact value conservation failed' using errcode='23514';
    end if;
    if exists(select 1 from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=target_amendment
      and l.line_role='reversed' and not (
        exists(select 1 from public.sale_lines s where s.shop_id=l.shop_id and s.sale_id=e.sale_id and s.id=l.original_sale_line_id
          and l.original_amendment_line_id is null and s.product_id=l.product_id and s.product_kind=l.product_kind
          and s.unit_code=l.unit_code and s.pricing_mode=l.pricing_mode and s.unit_price_cents=l.unit_price_cents
          and s.product_name=l.product_name and s.product_price_id is not distinct from l.product_price_id)
        or exists(select 1 from public.sale_amendment_lines s join public.sale_amendments prior
            on prior.shop_id=s.shop_id and prior.id=s.amendment_id where s.shop_id=l.shop_id and s.sale_id=e.sale_id
          and s.id=l.original_amendment_line_id and l.original_sale_line_id is null and s.line_role='replacement' and prior.seq<e.seq
          and s.product_id=l.product_id and s.product_kind=l.product_kind and s.unit_code=l.unit_code
          and s.pricing_mode=l.pricing_mode and s.unit_price_cents=l.unit_price_cents
          and s.product_name=l.product_name and s.product_price_id is not distinct from l.product_price_id))) then
      raise exception 'sale refund reversed line snapshot mismatch' using errcode='23514';
    end if;
    for source_row in
      select 'sale_line'::text source_kind,s.id source_id,s.quantity source_quantity,s.unit_price_cents,s.line_total_cents
        from public.sale_lines s where s.shop_id=target_shop and s.sale_id=e.sale_id
      union all
      select 'replacement_line',s.id,s.quantity,s.unit_price_cents,s.line_total_cents from public.sale_amendment_lines s
        join public.sale_amendments p on p.shop_id=s.shop_id and p.id=s.amendment_id
        where s.shop_id=target_shop and s.sale_id=e.sale_id and s.line_role='replacement'
    loop
      cumulative_qty:=0; cumulative_value:=0;
      for reversed_row in select l.quantity,l.line_total_cents from public.sale_amendment_lines l
        join public.sale_amendments p on p.shop_id=l.shop_id and p.id=l.amendment_id
        where l.shop_id=target_shop and l.sale_id=e.sale_id and l.line_role='reversed'
          and ((source_row.source_kind='sale_line' and l.original_sale_line_id=source_row.source_id)
            or (source_row.source_kind='replacement_line' and l.original_amendment_line_id=source_row.source_id))
        order by p.seq,l.line_number loop
        expected_value:=floor(((cumulative_qty+reversed_row.quantity)*1000*source_row.unit_price_cents+500)/1000)-cumulative_value;
        if reversed_row.line_total_cents::numeric<>expected_value or expected_value<0 then
          raise exception 'sale refund cumulative value allocation failed' using errcode='23514';
        end if;
        cumulative_qty:=cumulative_qty+reversed_row.quantity; cumulative_value:=cumulative_value+reversed_row.line_total_cents;
      end loop;
      if cumulative_qty>source_row.source_quantity or cumulative_value>source_row.line_total_cents then
        raise exception 'effective sale line cannot be refunded beyond its cap' using errcode='23514';
      end if;
    end loop;
    if exists(select 1 from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=target_amendment
      and (
        (l.product_kind='physical' and l.return_disposition='returned_sellable' and (
          (l.inventory_effect_state='restore_posted' and (select count(*) from public.inventory_movements m
            where m.shop_id=l.shop_id and m.sale_amendment_line_id=l.id and m.movement_type='refund_restore'
              and m.quantity_delta=l.quantity)<>1)
          or (l.inventory_effect_state='absorbed_by_count' and (select count(*) from public.sale_amendment_inventory_overlap_claims c
            where c.shop_id=l.shop_id and c.correction_line_id=l.id and c.count_id=l.overlap_count_id and c.quantity=l.quantity)<>1)
          or (l.inventory_effect_state in ('deferred_to_count','not_restored') and exists(select 1 from public.inventory_movements m
            where m.shop_id=l.shop_id and m.sale_amendment_line_id=l.id))))
        or (l.product_kind='physical' and l.return_disposition<>'returned_sellable' and l.inventory_effect_state<>'not_restored')
        or (l.product_kind<>'physical' and l.inventory_effect_state<>'not_applicable')
      )) then
      raise exception 'sale refund inventory disposition mismatch' using errcode='23514';
    end if;
    select exists(select 1 from private.effective_sale_tenders(target_shop,e.sale_id) x where x.amount_cents<0) into invalid;
    if invalid then raise exception 'effective sale tender cannot be negative' using errcode='23514'; end if;
    return;
  end if;
  -- Correction invariants remain delegated to the complete 13.0C assertion.
  perform private.assert_amendment_event_13c(target_shop,target_amendment);
end
$function$;

revoke all on function private.guard_sale_amendment_write(),private.guard_sale_amendment_child_write(),
  private.assert_amendment_event(uuid,uuid),private.assert_amendment_event_13c(uuid,uuid)
  from public,anon,authenticated,service_role;

-- The session row is the serialization point shared by a till action and
-- normal or exception close paths.  This table guard also covers close RPCs
-- that do not call a higher-level session transition helper.
create or replace function private.guard_refund_cash_session_close()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
  if tg_op='UPDATE' and old.state is distinct from new.state and new.state in ('closing','closed')
    and exists(select 1 from private.sale_refund_attempts a
      where a.shop_id=new.shop_id and a.execution_session_id=new.id and a.method='cash'
        and a.outcome in ('unresolved','executed')
        and not exists(select 1 from private.sale_refund_payouts p
          where p.shop_id=a.shop_id and p.attempt_id=a.id)) then
    raise exception 'refund_cash_payout_unresolved' using errcode='23514';
  end if;
  return new;
end
$function$;
drop trigger if exists shop_sessions_refund_cash_close_guard on public.shop_sessions;
create trigger shop_sessions_refund_cash_close_guard before update of state on public.shop_sessions
  for each row execute function private.guard_refund_cash_session_close();
revoke all on function private.guard_refund_cash_session_close() from public,anon,authenticated,service_role;

-- Reserve planned credit reductions while a refund remains open.  Repayments
-- keep strict FIFO order: if the next cent would enter reserved debt, reject
-- the repayment before its canonical repayment row is written.
do $refund_credit_reservation$
declare source text; needle text; replacement text; expected_hash text; capability_source text;
begin
  source:=pg_catalog.pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure);
  if pg_catalog.strpos(source,'credit_refund_pending')=0 then
    needle:=$needle$; next_cash numeric;
begin$needle$;
    replacement:=$replacement$; next_cash numeric; reserved numeric; available numeric;
begin$replacement$;
    if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_repayment_declaration_anchor_missing' using errcode='P0001'; end if;
    source:=pg_catalog.replace(source,needle,replacement);
    needle:=$needle$ if amount::numeric>remaining then return private.finish_operation(shop,opid,'rejected','repayment_exceeds_outstanding','{}'); end if;$needle$;
    replacement:=$replacement$ if amount::numeric>remaining then return private.finish_operation(shop,opid,'rejected','repayment_exceeds_outstanding','{}'); end if;
 left_cents:=amount::numeric;
 for row_ob in select o.* from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer order by o.ledger_seq,o.id for update loop
  exit when left_cents=0;
  select l.remaining_cents into allocated from private.checked_credit_obligation_ledger(shop,customer) l where l.obligation_id=row_ob.id;
  select coalesce(sum(a.planned_reduction_cents::numeric),0) into reserved
   from private.sale_refund_authorizations a join private.sale_refund_authorization_credit c
     on c.shop_id=a.shop_id and c.authorization_id=a.id
   where c.shop_id=shop and c.customer_id=customer and c.obligation_id=row_ob.id
     and a.current_state in ('authorized','executing','executed')
     and (a.current_state<>'authorized' or a.expires_at>clock_timestamp());
  if reserved>allocated then raise exception 'credit_refund_reservation_invalid' using errcode='23514'; end if;
  available:=greatest(allocated-reserved,0);
  if available>0 then left_cents:=left_cents-least(left_cents,available); end if;
  if left_cents>0 and reserved>0 then return private.finish_operation(shop,opid,'rejected','credit_refund_pending','{}'); end if;
 end loop;
 if left_cents>0 then return private.finish_operation(shop,opid,'rejected','credit_refund_pending','{}'); end if;$replacement$;
    if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_repayment_reservation_anchor_missing' using errcode='P0001'; end if;
    source:=pg_catalog.replace(source,needle,replacement);
    execute source;
  end if;
  expected_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure),'sha256'),'hex');
  capability_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  capability_source:=pg_catalog.replace(capability_source,
    'b8aa381e0a19d83be675a3d1f9f5c1151eb2c2387cbc6f21d010c2b2be6fe5ac',expected_hash);
  if capability_source not like '%'||expected_hash||'%' then
    raise exception 'refund_repayment_capability_repin_failed' using errcode='P0001';
  end if;
  execute capability_source;
end
$refund_credit_reservation$;
revoke all on function public.record_credit_repayment(jsonb) from public,anon,service_role;
grant execute on function public.record_credit_repayment(jsonb) to authenticated;

-- Keep all prior 13.0C capability checks and bind their changed dependency to
-- the exact current operation policy definition.
do $policy_repin$
declare source text; fingerprint text;
begin
  fingerprint:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),'sha256'),'hex');
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  source:=pg_catalog.replace(source,'336555ecf964a4a61ec62867fb3bdb29c573aa925341f0ef2af03ff8277f5732',fingerprint);
  if source not like '%'||fingerprint||'%' then raise exception 'operation_policy_capability_repin_failed' using errcode='P0001'; end if;
  execute source;
end
$policy_repin$;
revoke all on function private.assert_sprint13c_capabilities() from public,anon,authenticated,service_role;

-- Extend canonical economic ledgers with provenance-bound refund effects.
alter table public.cash_movements
  add column if not exists sale_refund_payout_id uuid,
  add column if not exists sale_refund_payout_method text;
alter table public.cash_movements drop constraint if exists cash_movements_check;
alter table public.cash_movements add constraint cash_movements_check check
  (num_nonnulls(sale_payment_id,expense_id,bank_deposit_id,repayment_id,sale_amendment_tender_id,sale_refund_payout_id)=1);
alter table public.cash_movements drop constraint if exists cash_movements_check1;
alter table public.cash_movements add constraint cash_movements_check1 check (
  (movement_type='cash_sale' and direction='in' and sale_payment_id is not null and repayment_id is null and sale_amendment_tender_id is null and sale_refund_payout_id is null)
  or (movement_type='cash_repayment' and direction='in' and repayment_id is not null and sale_payment_id is null and expense_id is null and bank_deposit_id is null and sale_amendment_tender_id is null and sale_refund_payout_id is null)
  or (movement_type in ('cash_expense','bank_deposit') and direction='out'
    and ((movement_type='cash_expense' and expense_id is not null) or (movement_type='bank_deposit' and bank_deposit_id is not null))
    and repayment_id is null and sale_amendment_tender_id is null and sale_refund_payout_id is null)
  or (movement_type='cash_correction' and direction in ('in','out') and sale_amendment_tender_id is not null
    and sale_payment_id is null and expense_id is null and bank_deposit_id is null and repayment_id is null and sale_refund_payout_id is null)
  or (movement_type='cash_refund' and direction='out' and sale_refund_payout_id is not null
    and sale_refund_payout_method='cash' and sale_payment_id is null and expense_id is null and bank_deposit_id is null
    and repayment_id is null and sale_amendment_tender_id is null)
);
alter table public.cash_movements drop constraint if exists cash_movements_movement_type_check;
alter table public.cash_movements add constraint cash_movements_movement_type_check
  check(movement_type in ('cash_sale','cash_expense','bank_deposit','cash_repayment','cash_correction','cash_refund'));
alter table public.cash_movements drop constraint if exists cash_movements_refund_method_ck;
alter table public.cash_movements add constraint cash_movements_refund_method_ck
  check((sale_refund_payout_id is null)=(sale_refund_payout_method is null)
    and (sale_refund_payout_method is null or sale_refund_payout_method='cash'));
alter table public.cash_movements drop constraint if exists cash_movements_refund_payout_fkey;
alter table public.cash_movements add constraint cash_movements_refund_payout_fkey
  foreign key(shop_id,sale_refund_payout_id,amount_cents,sale_refund_payout_method,operation_id,shop_session_id,actor_user_id)
  references private.sale_refund_payouts(shop_id,id,amount_cents,method,completion_operation_id,event_session_id,actor_user_id) on delete restrict;
create unique index if not exists cash_movement_refund_payout_uidx
  on public.cash_movements(shop_id,sale_refund_payout_id) where sale_refund_payout_id is not null;

alter table public.inventory_movements
  drop constraint if exists inventory_movements_movement_type_check,
  add constraint inventory_movements_movement_type_check check
    (movement_type in ('opening_balance','receipt','conversion_output','sale','conversion_input','write_off','count_adjustment','correction_restore','correction_replace','refund_restore')),
  drop constraint if exists inventory_movements_sign,
  add constraint inventory_movements_sign check (
    (movement_type in ('opening_balance','receipt','conversion_output','correction_restore','refund_restore') and quantity_delta>0)
    or (movement_type in ('sale','conversion_input','write_off','correction_replace') and quantity_delta<0)
    or (movement_type='count_adjustment' and quantity_delta<>0)),
  drop constraint if exists inventory_movements_check,
  add constraint inventory_movements_check check (
    (movement_type='sale' and sale_line_id is not null)
    or (movement_type='receipt' and receipt_line_id is not null)
    or (movement_type in ('conversion_input','conversion_output') and conversion_line_id is not null)
    or (movement_type='write_off' and write_off_line_id is not null)
    or (movement_type='opening_balance' and opening_line_id is not null)
    or (movement_type='count_adjustment' and reconciliation_line_id is not null)
    or (movement_type in ('correction_restore','correction_replace','refund_restore') and sale_amendment_line_id is not null)),
  drop constraint if exists inventory_movements_amendment_source_check,
  add constraint inventory_movements_amendment_source_check check
    ((movement_type in ('correction_restore','correction_replace','refund_restore') and sale_amendment_line_id is not null)
      or (movement_type not in ('correction_restore','correction_replace','refund_restore') and sale_amendment_line_id is null));

alter table public.sale_amendment_lines
  add column if not exists return_disposition text not null default 'not_returned';
alter table public.sale_amendment_lines drop constraint if exists sale_amendment_lines_return_disposition_ck;
alter table public.sale_amendment_lines add constraint sale_amendment_lines_return_disposition_ck check
  (return_disposition in ('returned_sellable','returned_damaged','returned_expired','not_returned','digital'));
alter table public.sale_amendment_lines drop constraint if exists sale_amendment_lines_inventory_state_ck;
alter table public.sale_amendment_lines add constraint sale_amendment_lines_inventory_state_ck check (
  (line_role='reversed' and inventory_effect_state in ('restore_posted','absorbed_by_count','deferred_to_count','not_restored','not_applicable')
    and ((inventory_effect_state='absorbed_by_count')=(overlap_count_id is not null)))
  or (line_role='replacement' and inventory_effect_state in ('replacement_posted','not_applicable') and overlap_count_id is null));

create or replace function private.guard_inventory_movement()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare expected text; op_type text; amendment public.sale_amendments; amendment_line public.sale_amendment_lines;
begin
  if tg_op<>'INSERT' then raise exception 'inventory movements are immutable' using errcode='23514'; end if;
  expected:=new.shop_id::text||':'||new.operation_id::text;
  if current_setting('avyl.operation_claim',true) is distinct from expected
    or current_setting('avyl.operation_execute',true) is distinct from expected
    or current_setting('avyl.inventory_write',true) is distinct from expected then
    raise exception 'inventory movement requires trusted typed execution' using errcode='42501';
  end if;
  select o.operation_type into op_type from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
  if new.movement_type='refund_restore' then
    select l.* into amendment_line from public.sale_amendment_lines l
      where l.shop_id=new.shop_id and l.id=new.sale_amendment_line_id;
    select a.* into amendment from public.sale_amendments a
      where a.shop_id=amendment_line.shop_id and a.id=amendment_line.amendment_id;
    if op_type not in ('sale.refund.finalize','sale.refund.authorize') or amendment.amendment_kind<>'refund'
      or not exists(select 1 from private.sale_refund_completions c where c.shop_id=amendment.shop_id
        and c.amendment_id=amendment.id and c.creation_xid=pg_catalog.pg_current_xact_id())
      or not exists(select 1 from private.sale_refund_finalization_phases p where p.shop_id=amendment.shop_id
        and p.amendment_id=amendment.id and p.phase='open' and private.refund_phase_open(p.shop_id,p.authorization_id,new.operation_id))
      or amendment_line.line_role<>'reversed' or amendment_line.return_disposition<>'returned_sellable'
      or amendment_line.inventory_effect_state<>'restore_posted' or amendment_line.product_kind<>'physical'
      or new.quantity_delta is distinct from amendment_line.quantity or new.product_id is distinct from amendment_line.product_id
      or new.product_kind is distinct from amendment_line.product_kind or new.unit_code is distinct from amendment_line.unit_code then
      raise exception 'refund restore source or phase mismatch' using errcode='23514';
    end if;
    return new;
  end if;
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

-- Extend the inherited effect-source guard only for the new refund branch;
-- the existing correction branches remain text-identical after their anchors.
do $refund_effect_guard$
declare source text; needle text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.guard_sale_amendment_effect_movement()'::regprocedure);
  if pg_catalog.strpos(source, 'new.movement_type=''cash_refund''')=0 then
  needle:=$needle$  if tg_table_name='cash_movements' then
    if new.movement_type<>'cash_correction' then$needle$;
  replacement:=$replacement$  if tg_table_name='cash_movements' then
    if new.movement_type='cash_refund' then
      if new.sale_refund_payout_id is null or new.sale_refund_payout_method<>'cash'
        or current_setting('avyl.cash_write',true) is distinct from new.shop_id::text||':'||new.operation_id::text
        or not exists(select 1 from private.sale_refund_payouts p join private.sale_refund_finalization_phases f
          on f.shop_id=p.shop_id and f.authorization_id=p.authorization_id
          where p.shop_id=new.shop_id and p.id=new.sale_refund_payout_id and p.method='cash'
            and p.completion_operation_id=new.operation_id and p.event_session_id=new.shop_session_id
            and p.actor_user_id=new.actor_user_id and p.amount_cents=new.amount_cents
            and private.refund_phase_open(f.shop_id,f.authorization_id,new.operation_id)) then
        raise exception 'cash refund movement lacks completed payout phase' using errcode='23514';
      end if;
      return new;
    end if;
    if new.movement_type<>'cash_correction' then$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'cash_refund_guard_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  end if;
  if pg_catalog.strpos(source, 'new.movement_type=''refund_restore''')=0 then
  needle:=$needle$  if new.movement_type not in ('correction_restore','correction_replace') then$needle$;
  replacement:=$replacement$  if new.movement_type='refund_restore' then
    if not exists(select 1 from public.sale_amendment_lines l join public.sale_amendments a
        on a.shop_id=l.shop_id and a.id=l.amendment_id join private.sale_refund_finalization_phases p
        on p.shop_id=a.shop_id and p.amendment_id=a.id
      where l.shop_id=new.shop_id and l.id=new.sale_amendment_line_id and a.amendment_kind='refund'
        and l.line_role='reversed' and l.return_disposition='returned_sellable' and l.inventory_effect_state='restore_posted'
        and a.operation_id=new.operation_id and a.event_session_id=new.shop_session_id and a.actor_user_id=new.actor_user_id
        and p.phase='open' and private.refund_phase_open(p.shop_id,p.authorization_id,new.operation_id)) then
      raise exception 'refund restore lacks canonical open phase' using errcode='23514';
    end if;
    return new;
  end if;
  if new.movement_type not in ('correction_restore','correction_replace') then$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_restore_guard_anchor_missing' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,needle,replacement);
  else
    execute source;
  end if;
end
$refund_effect_guard$;

create or replace function private.guard_cash_refund_movement()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
  if tg_op<>'INSERT' then raise exception 'cash movements are immutable' using errcode='23514'; end if;
  if new.movement_type<>'cash_refund' then return new; end if;
  if current_setting('avyl.cash_write',true) is distinct from new.shop_id::text||':'||new.operation_id::text
    or not exists(select 1 from private.sale_refund_payouts p join private.sale_refund_finalization_phases f
      on f.shop_id=p.shop_id and f.authorization_id=p.authorization_id
      where p.shop_id=new.shop_id and p.id=new.sale_refund_payout_id and p.method='cash'
        and p.amount_cents=new.amount_cents and p.completion_operation_id=new.operation_id
        and p.event_session_id=new.shop_session_id and p.actor_user_id=new.actor_user_id
        and private.refund_phase_open(f.shop_id,f.authorization_id,new.operation_id)) then
    raise exception 'cash refund requires canonical open payout phase' using errcode='23514';
  end if;
  return new;
end
$function$;
drop trigger if exists cash_movements_refund_source_guard on public.cash_movements;
create trigger cash_movements_refund_source_guard before insert or update or delete
  on public.cash_movements for each row execute function private.guard_cash_refund_movement();
revoke all on function private.guard_cash_refund_movement() from public,anon,authenticated,service_role;

do $refund_movement_capability$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  source:=pg_catalog.replace(source,
    $needle$''cash_correction''::text])))')$needle$,
    $replacement$''cash_correction''::text, ''cash_refund''::text])))')$replacement$);
  source:=pg_catalog.replace(source,
    $needle$''correction_replace''::text])))')$needle$,
    $replacement$''correction_replace''::text, ''refund_restore''::text])))')$replacement$);
  if source not like '%cash_refund%' or source not like '%refund_restore%' then
    raise exception 'refund_movement_capability_repin_failed' using errcode='P0001';
  end if;
  execute source;
end
$refund_movement_capability$;

do $refund_guard_repin$
declare source text; inventory_fp text; effect_fp text;
begin
  inventory_fp:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.guard_inventory_movement()'::regprocedure),'sha256'),'hex');
  effect_fp:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.guard_sale_amendment_effect_movement()'::regprocedure),'sha256'),'hex');
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  source:=pg_catalog.replace(source,'015110e7103aa1e6538e4389bd7fc8e0ad65dc9b8b996ad63ff9eeb8a0486a43',inventory_fp);
  source:=pg_catalog.replace(source,'82b4229fdb89fbdaf56e58400f54bbc53240a959a14814135bbb52caaf0a8ad5',effect_fp);
  if source not like '%'||inventory_fp||'%' or source not like '%'||effect_fp||'%' then
    raise exception 'refund_guard_capability_repin_failed' using errcode='P0001';
  end if;
  execute source;
end
$refund_guard_repin$;
revoke all on function private.assert_sprint13c_capabilities() from public,anon,authenticated,service_role;

-- Credit reductions for refunds are permitted only inside the phase bound to
-- the same planned reduction. The original 13.2A headroom guard remains in
-- place and is extended in situ.
do $refund_reduction_guard$
declare source text; needle text; replacement text; capability text; fp text;
begin
  source:=pg_catalog.pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure);
  needle:=$needle$or amendment.event_session_id is null
    or current_setting('avyl.credit_reduction_write',true) is distinct from$needle$;
  replacement:=$replacement$or amendment.event_session_id is null
    or (amendment.amendment_kind='refund' and not exists(select 1 from private.sale_refund_finalization_phases f
      join private.sale_refund_completions c on c.shop_id=f.shop_id and c.authorization_id=f.authorization_id
      join private.sale_refund_authorizations a on a.shop_id=f.shop_id and a.id=f.authorization_id
      where f.shop_id=new.shop_id and f.amendment_id=new.sale_amendment_id and f.operation_id=amendment.operation_id
        and private.refund_phase_open(f.shop_id,f.authorization_id,f.operation_id)
        and a.planned_reduction_cents=new.amount_cents and c.creation_xid=pg_catalog.pg_current_xact_id()))
    or current_setting('avyl.credit_reduction_write',true) is distinct from$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_reduction_guard_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement); execute source;
  fp:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure),'sha256'),'hex');
  capability:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  capability:=pg_catalog.replace(capability,'1dddd1b0e224c42746fe370884a1beaa17a77625abc08c25f910fd9dda01de6a',fp);
  if capability not like '%'||fp||'%' then raise exception 'refund_reduction_capability_repin_failed' using errcode='P0001'; end if;
  execute capability;
end
$refund_reduction_guard$;
revoke all on function private.guard_credit_obligation_reduction() from public,anon,authenticated,service_role;
revoke all on function private.assert_sprint13_2a_capabilities() from public,anon,authenticated,service_role;

do $refund_credit_registry$
declare source text; needle text; replacement text;
begin
  insert into private.credit_consumer_registry(consumer_signature,classification) values
    ('private.assert_refund_plan(uuid,uuid)','canonical_helper'),
    ('private.assert_sale_refund_integrity(uuid,uuid,text)','trusted_guard'),
    ('private.check_sale_refund_commit()','trusted_guard'),
    ('private.sale_refund_complete(uuid,uuid,uuid,text)','trusted_guard'),
    ('public.sale_refund_authorize(jsonb)','approved_direct_source_exception'),
    ('public.sale_refund_finalize(jsonb)','ledger_consumer'),
    ('private.assert_sprint13_2b_capabilities()','trusted_guard')
  on conflict(consumer_signature) do update set classification=excluded.classification;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  needle:=$needle$"private.assert_cash_operation(uuid,uuid)":"trusted_guard",$needle$;
  replacement:=$replacement$"private.assert_cash_operation(uuid,uuid)":"trusted_guard",
        "private.assert_refund_plan(uuid,uuid)":"canonical_helper",
        "private.assert_sale_refund_integrity(uuid,uuid,text)":"trusted_guard",
        "private.check_sale_refund_commit()":"trusted_guard",
        "private.sale_refund_complete(uuid,uuid,uuid,text)":"trusted_guard",
        "public.sale_refund_authorize(jsonb)":"approved_direct_source_exception",
        "public.sale_refund_finalize(jsonb)":"ledger_consumer",
        "private.assert_sprint13_2b_capabilities()":"trusted_guard",$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_credit_registry_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  needle:=$needle$and p.prosrc like '%set_config(''avyl.credit_reduction_write''%'$needle$;
  replacement:=$replacement$and p.oid<>'private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure
      and p.prosrc like '%set_config(''avyl.credit_reduction_write''%'$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_credit_token_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  needle:=$needle$and p.prosrc like '%avyl.credit_reduction_write%')<>1$needle$;
  replacement:=$replacement$and p.oid<>'private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure
      and p.prosrc like '%avyl.credit_reduction_write%')<>1$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_credit_token_count_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;
end
$refund_credit_registry$;
revoke all on function private.assert_sprint13_2a_capabilities() from public,anon,authenticated,service_role;

create or replace function private.check_sale_refund_commit()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare shop uuid; authid uuid; parent private.sale_refund_authorizations;
begin
  shop:=(to_jsonb(new)->>'shop_id')::uuid;
  authid:=coalesce(nullif(to_jsonb(new)->>'authorization_id','')::uuid,
    nullif(to_jsonb(new)->>'id','')::uuid);
  select a.* into parent from private.sale_refund_authorizations a where a.shop_id=shop and a.id=authid;
  if not found then return null; end if;
  if parent.state_seq<1 or (select coalesce(max(t.seq),0) from private.sale_refund_authorization_transitions t
      where t.shop_id=shop and t.authorization_id=authid)<>parent.state_seq
    or (select t.to_state from private.sale_refund_authorization_transitions t
      where t.shop_id=shop and t.authorization_id=authid order by t.seq desc limit 1)<>parent.current_state then
    raise exception 'refund transition ledger mismatch' using errcode='23514';
  end if;
  if exists(
    select 1 from private.sale_refund_authorization_transitions t
    where t.shop_id=shop and t.authorization_id=authid
    group by t.shop_id,t.operation_id,t.authorization_id
    having count(*)>1 and (
      count(*)<>2
      or count(*) filter(where t.seq=1 and t.from_state='none' and t.to_state='authorized')<>1
      or count(*) filter(where t.seq=2 and t.from_state='authorized' and t.to_state='completed')<>1
      or not exists(select 1 from private.sale_refund_authorizations a
        join private.sale_refund_finalization_phases p on p.shop_id=a.shop_id and p.authorization_id=a.id
        join private.sale_refund_completions c on c.shop_id=a.shop_id and c.authorization_id=a.id
        where a.shop_id=t.shop_id and a.id=t.authorization_id and a.operation_id=t.operation_id
          and a.current_state='completed' and a.creation_xid=(select first_event.creation_xid
            from private.sale_refund_authorization_transitions first_event
            where first_event.shop_id=t.shop_id and first_event.authorization_id=t.authorization_id
              and first_event.operation_id=t.operation_id and first_event.seq=1)
          and p.operation_id=t.operation_id and p.path='immediate' and p.phase='sealed'
          and c.completion_operation_id=t.operation_id and c.completion_path='immediate'
          and not exists(select 1 from private.sale_refund_authorization_legs l
            where l.shop_id=a.shop_id and l.authorization_id=a.id))
    )
  ) then raise exception 'refund_operation_transition_sequence_invalid' using errcode='23514'; end if;
  if (parent.current_state='executing' and not exists(select 1 from private.sale_refund_attempts x
      where x.shop_id=shop and x.authorization_id=authid and x.outcome in ('unresolved','executed')))
    or (parent.current_state<>'executing' and exists(select 1 from private.sale_refund_attempts x
      where x.shop_id=shop and x.authorization_id=authid and x.outcome='unresolved')) then
    raise exception 'refund execution state and durable attempts mismatch' using errcode='23514';
  end if;
  if parent.current_state in ('executed','completed') and (
      exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=shop and l.authorization_id=authid
        and (select count(*) from private.sale_refund_attempts x where x.shop_id=l.shop_id and x.authorization_id=l.authorization_id
          and x.method=l.method and x.outcome='executed')<>1)
      or exists(select 1 from private.sale_refund_attempts x where x.shop_id=shop and x.authorization_id=authid and x.outcome='unresolved')) then
    raise exception 'refund executed state lacks exactly one executed attempt per leg' using errcode='23514';
  end if;
  perform private.assert_sale_refund_integrity(shop,authid,'commit');
  return null;
end
$function$;
revoke all on function private.check_sale_refund_commit() from public,anon,authenticated,service_role;
do $refund_deferred_assertions$
declare relation_name text;
begin
  foreach relation_name in array array['sale_refund_authorizations','sale_refund_authorization_transitions',
    'sale_refund_attempts','sale_refund_attempt_reports','sale_refund_completions','sale_refund_payouts',
    'sale_refund_payout_reimbursements','sale_refund_finalization_phases'] loop
    execute format('drop trigger if exists %I on private.%I',relation_name||'_commit_assertion',relation_name);
    execute format('create constraint trigger %I after insert or update on private.%I deferrable initially deferred for each row execute function private.check_sale_refund_commit()',
      relation_name||'_commit_assertion',relation_name);
  end loop;
end
$refund_deferred_assertions$;

do $refund_amendment_capability$
declare source text; fp text; child_fp text; header_fp text; amendment_semantics text;
begin
  fp:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.assert_amendment_event(uuid,uuid)'::regprocedure),'sha256'),'hex');
  child_fp:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.guard_sale_amendment_child_write()'::regprocedure),'sha256'),'hex');
  header_fp:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.guard_sale_amendment_write()'::regprocedure),'sha256'),'hex');
  amendment_semantics:=pg_catalog.pg_get_functiondef('private.assert_amendment_ledger_semantics()'::regprocedure);
  amendment_semantics:=pg_catalog.replace(amendment_semantics,
    '6502b292bbff5d28933981080b593c1b041b407892489250139ab57681d80d04',header_fp);
  amendment_semantics:=pg_catalog.replace(amendment_semantics,
    'c65a2898944eee1b5493771f1570efcf48270319b9855fbf6cf4a3d1c302ee6b',child_fp);
  amendment_semantics:=pg_catalog.replace(amendment_semantics,
    '9dfca90d00b454743ffb320da9c4d5a163ecaf6141310e31aa1c0fd5a1b87c99',fp);
  if amendment_semantics not like '%'||header_fp||'%' or amendment_semantics not like '%'||child_fp||'%'
    or amendment_semantics not like '%'||fp||'%' then
    raise exception 'refund_amendment_ledger_capability_repin_failed' using errcode='P0001';
  end if;
  execute amendment_semantics;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  source:=pg_catalog.replace(source,'9dfca90d00b454743ffb320da9c4d5a163ecaf6141310e31aa1c0fd5a1b87c99',fp);
  source:=pg_catalog.replace(source,'c65a2898944eee1b5493771f1570efcf48270319b9855fbf6cf4a3d1c302ee6b',child_fp);
  if source not like '%'||fp||'%' or source not like '%'||child_fp||'%' then raise exception 'refund_amendment_capability_repin_failed' using errcode='P0001'; end if;
  execute source;
end
$refund_amendment_capability$;
revoke all on function private.assert_sprint13c_capabilities() from public,anon,authenticated,service_role;

-- Freeze the refund implementation surface itself. Inherited assertions above
-- remain in force; this assertion adds fingerprints for the new RPCs, trusted
-- writers, transition guards and financial invariants.
create or replace function private.assert_sprint13_2b_capabilities()
returns void language plpgsql security definer set search_path=''
as $function$
declare spec record; actual text;
begin
  if (select count(*) from public.operation_types where code in
      ('sale.refund.authorize','sale.refund.attempt_start','sale.refund.attempt_report','sale.refund.finalize','sale.refund.cancel')
      and min_payload_version=1 and max_payload_version=1)<>5
    or (select count(*) from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='private' and c.relname in ('sale_refund_authorizations','sale_refund_authorization_credit',
        'sale_refund_authorization_legs','sale_refund_authorization_lines','sale_refund_authorization_transitions',
        'sale_refund_attempts','sale_refund_attempt_reports','sale_refund_finalization_phases','sale_refund_completions',
        'sale_refund_payouts','sale_refund_payout_reimbursements') and c.relrowsecurity and c.relforcerowsecurity)<>11
    or exists(select 1 from unnest(array['anon','authenticated','service_role']) r(role_name)
      cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p(privilege_name)
      cross join unnest(array['sale_refund_authorizations','sale_refund_authorization_credit',
        'sale_refund_authorization_legs','sale_refund_authorization_lines','sale_refund_authorization_transitions',
        'sale_refund_attempts','sale_refund_attempt_reports','sale_refund_finalization_phases',
        'sale_refund_completions','sale_refund_payouts','sale_refund_payout_reimbursements']) t(relation_name)
      where has_table_privilege(r.role_name,'private.'||t.relation_name,p.privilege_name)) then
    raise exception 'sprint13_2b_capabilities_incomplete' using errcode='P0001';
  end if;
  if exists(select 1 from unnest(array[
      'public.sale_refund_authorize(jsonb)'::regprocedure,
      'public.sale_refund_attempt_start(jsonb)'::regprocedure,
      'public.sale_refund_attempt_report(jsonb)'::regprocedure,
      'public.sale_refund_finalize(jsonb)'::regprocedure,
      'public.sale_refund_cancel(jsonb)'::regprocedure]) f(oid)
      join pg_catalog.pg_proc p on p.oid=f.oid
      where not p.prosecdef or not ('search_path=""'=any(p.proconfig)))
    or exists(select 1 from unnest(array['anon','service_role']) r(role_name)
      where has_function_privilege(r.role_name,'public.sale_refund_authorize(jsonb)','EXECUTE')
        or has_function_privilege(r.role_name,'public.sale_refund_finalize(jsonb)','EXECUTE')
        or has_function_privilege(r.role_name,'public.sale_refund_attempt_start(jsonb)','EXECUTE'))
    or exists(select 1 from unnest(array['anon','authenticated','service_role']) r(role_name)
      cross join unnest(array['private.sale_refund_complete(uuid,uuid,uuid,text)',
        'private.sale_refund_transition(uuid,uuid,uuid,text,text)',
        'private.refund_phase_open(uuid,uuid,uuid)',
        'private.assert_refund_plan(uuid,uuid)',
        'private.assert_sale_refund_integrity(uuid,uuid,text)']) f(signature)
      where has_function_privilege(r.role_name,f.signature,'EXECUTE')) then
    raise exception 'sprint13_2b_rpc_authority_invalid' using errcode='P0001';
  end if;
  for spec in select * from (values
    ('public.sale_refund_authorize(jsonb)','REFUND_AUTHORIZE_FP'),
    ('public.sale_refund_attempt_start(jsonb)','REFUND_ATTEMPT_START_FP'),
    ('public.sale_refund_attempt_report(jsonb)','REFUND_ATTEMPT_REPORT_FP'),
    ('public.sale_refund_finalize(jsonb)','REFUND_FINALIZE_FP'),
    ('public.sale_refund_cancel(jsonb)','REFUND_CANCEL_FP'),
    ('private.sale_refund_transition(uuid,uuid,uuid,text,text)','REFUND_TRANSITION_FP'),
    ('private.sale_refund_complete(uuid,uuid,uuid,text)','REFUND_COMPLETE_FP'),
    ('private.assert_refund_plan(uuid,uuid)','REFUND_PLAN_ASSERTION_FP'),
    ('private.assert_sale_refund_integrity(uuid,uuid,text)','REFUND_FINANCIAL_ASSERTION_FP'),
    ('private.guard_refund_authorization_state()','REFUND_STATE_GUARD_FP'),
    ('private.guard_refund_plan_child()','REFUND_PLAN_CHILD_GUARD_FP'),
    ('private.guard_refund_attempt_write()','REFUND_ATTEMPT_GUARD_FP'),
    ('private.guard_refund_attempt_report_write()','REFUND_REPORT_GUARD_FP'),
    ('private.guard_refund_phase_write()','REFUND_PHASE_GUARD_FP'),
    ('private.guard_refund_financial_child()','REFUND_FINANCIAL_CHILD_GUARD_FP'),
    ('private.guard_refund_cash_session_close()','REFUND_CASH_CLOSE_GUARD_FP'),
    ('private.check_sale_refund_commit()','REFUND_COMMIT_ASSERTION_FP')
  ) expected(signature,fingerprint) loop
    select encode(extensions.digest(pg_catalog.pg_get_functiondef(spec.signature::regprocedure),'sha256'),'hex') into actual;
    if actual is distinct from spec.fingerprint then
      raise exception 'sprint13_2b_function_drift:%',spec.signature using errcode='P0001';
    end if;
  end loop;
end
$function$;
revoke all on function private.assert_sprint13_2b_capabilities() from public,anon,authenticated,service_role;

do $refund_capability_fingerprints$
declare source text; spec record; fingerprint text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  for spec in select * from (values
    ('public.sale_refund_authorize(jsonb)','REFUND_AUTHORIZE_FP'),
    ('public.sale_refund_attempt_start(jsonb)','REFUND_ATTEMPT_START_FP'),
    ('public.sale_refund_attempt_report(jsonb)','REFUND_ATTEMPT_REPORT_FP'),
    ('public.sale_refund_finalize(jsonb)','REFUND_FINALIZE_FP'),
    ('public.sale_refund_cancel(jsonb)','REFUND_CANCEL_FP'),
    ('private.sale_refund_transition(uuid,uuid,uuid,text,text)','REFUND_TRANSITION_FP'),
    ('private.sale_refund_complete(uuid,uuid,uuid,text)','REFUND_COMPLETE_FP'),
    ('private.assert_refund_plan(uuid,uuid)','REFUND_PLAN_ASSERTION_FP'),
    ('private.assert_sale_refund_integrity(uuid,uuid,text)','REFUND_FINANCIAL_ASSERTION_FP'),
    ('private.guard_refund_authorization_state()','REFUND_STATE_GUARD_FP'),
    ('private.guard_refund_plan_child()','REFUND_PLAN_CHILD_GUARD_FP'),
    ('private.guard_refund_attempt_write()','REFUND_ATTEMPT_GUARD_FP'),
    ('private.guard_refund_attempt_report_write()','REFUND_REPORT_GUARD_FP'),
    ('private.guard_refund_phase_write()','REFUND_PHASE_GUARD_FP'),
    ('private.guard_refund_financial_child()','REFUND_FINANCIAL_CHILD_GUARD_FP'),
    ('private.guard_refund_cash_session_close()','REFUND_CASH_CLOSE_GUARD_FP'),
    ('private.check_sale_refund_commit()','REFUND_COMMIT_ASSERTION_FP')
  ) pins(signature,placeholder) loop
    fingerprint:=encode(extensions.digest(pg_catalog.pg_get_functiondef(spec.signature::regprocedure),'sha256'),'hex');
    if pg_catalog.strpos(source,spec.placeholder)=0 then raise exception 'refund_fingerprint_anchor_missing:%',spec.signature using errcode='P0001'; end if;
    source:=pg_catalog.replace(source,spec.placeholder,fingerprint);
  end loop;
  execute source;
end
$refund_capability_fingerprints$;
revoke all on function private.assert_sprint13_2b_capabilities() from public,anon,authenticated,service_role;

-- Owner and Worker task reader; cash attempts retain their execution session.
create function public.refund_execution_tasks(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid; rows jsonb;
begin
  actor:=private.require_stock_reader(p_shop_id);
  select coalesce(jsonb_agg(jsonb_build_object(
      'authorizationId',a.id,'saleId',a.sale_id,'state',a.current_state,
      'authorizedAt',a.authorized_at,'expiresAt',a.expires_at,'authorizedBy',a.authorized_by,
      'authorizedRole',a.authorized_role,'amountCents',a.refund_value_cents::text,
      'method',l.method,'amountToExecuteCents',l.amount_cents::text,
      'action',case when x.id is null then 'start' else 'report' end,
      'attemptId',x.id,'attemptOutcome',x.outcome,'executionSessionId',x.execution_session_id,
      'cardLegExecuted',exists(select 1 from private.sale_refund_attempts ca
        where ca.shop_id=a.shop_id and ca.authorization_id=a.id and ca.method='card' and ca.outcome='executed'))
    order by a.authorized_at,a.id,l.method),'[]'::jsonb) into rows
    from private.sale_refund_authorizations a
    join private.sale_refund_authorization_legs l on l.shop_id=a.shop_id and l.authorization_id=a.id
    left join lateral (select t.* from private.sale_refund_attempts t
      where t.shop_id=a.shop_id and t.authorization_id=a.id and t.method=l.method
        and t.outcome in ('unresolved','not_executed')
      order by t.started_at desc,t.id desc limit 1) x on true
    where a.shop_id=p_shop_id and a.current_state in ('authorized','executing','executed')
      and (a.current_state<>'authorized' or a.expires_at>clock_timestamp())
      and not exists(select 1 from private.sale_refund_attempts done
        where done.shop_id=a.shop_id and done.authorization_id=a.id and done.method=l.method and done.outcome='executed');
  return jsonb_build_object('status','AVAILABLE','asOf',clock_timestamp(),'tasks',rows);
end
$function$;
revoke all on function public.refund_execution_tasks(uuid) from public,anon,service_role;
grant execute on function public.refund_execution_tasks(uuid) to authenticated;

do $refund_dashboard_read_models$
declare source text; needle text; replacement text; assertion text; fingerprint text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_sales_summary(uuid,text)'::regprocedure);
  needle:=$needle$if correction_risk then result:=jsonb_set(result,'{quality}','"NEEDS_ATTENTION"'::jsonb,true); end if;
  return result;$needle$;
  replacement:=$replacement$if correction_risk then result:=jsonb_set(result,'{quality}','"NEEDS_ATTENTION"'::jsonb,true); end if;
  result:=jsonb_set(result,'{grossSalesCents}',to_jsonb((coalesce((result->>'grossSalesCents')::numeric,0)-coalesce((
    select sum(l.line_total_cents::numeric) from private.sale_refund_completions c
    join public.sale_amendment_lines l on l.shop_id=c.shop_id and l.amendment_id=c.amendment_id and l.line_role='reversed'
    join jsonb_array_elements(coalesce(result->'sessions','[]'::jsonb)) s on (s->>'sessionId')::uuid=c.event_session_id
    where c.shop_id=p_shop_id),0))::text),true);
  result:=jsonb_set(result,'{averageBasketNumeratorCents}',result->'grossSalesCents',true);
  return result;$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_sales_summary_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement); execute source;
  fingerprint:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.owner_sales_summary(uuid,text)'::regprocedure),'sha256'),'hex');
  assertion:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  assertion:=pg_catalog.replace(assertion,'b7b3fc95955285fddf9cfef4e309fe226498851f7e36238d777b050b27cb0e2c',fingerprint);
  if pg_catalog.strpos(assertion,fingerprint)=0 then raise exception 'refund_sales_capability_repin_failed' using errcode='P0001'; end if;
  execute assertion;

  source:=pg_catalog.pg_get_functiondef('public.owner_cash_summary(uuid)'::regprocedure);
  needle:=$needle$  if correction_unresolved>0 and result->>'quality' not in ('NEEDS_ATTENTION','UNKNOWN') then
    result:=jsonb_set(result,'{quality}','"INCOMPLETE"'::jsonb,true);
  end if;
  return result;$needle$;
  replacement:=$replacement$  if correction_unresolved>0 and result->>'quality' not in ('NEEDS_ATTENTION','UNKNOWN') then
    result:=jsonb_set(result,'{quality}','"INCOMPLETE"'::jsonb,true);
  end if;
  result:=jsonb_set(result,'{movementTotals,cashRefundsNetCents}',to_jsonb(coalesce((
    select -sum(m.delta_cents::numeric) from public.cash_movements m
    where m.shop_id=p_shop_id and m.shop_session_id=sid and m.movement_type='cash_refund'),0)::text),true);
  result:=jsonb_set(result,'{openRefundLifecycleItems}',to_jsonb((select count(*)::integer
    from private.sale_refund_authorizations a where a.shop_id=p_shop_id
      and a.current_state in ('authorized','executing','executed')
      and (a.current_state<>'authorized' or a.expires_at>clock_timestamp()))),true);
  return result;$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_cash_summary_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement); execute source;
end
$refund_dashboard_read_models$;
revoke all on function public.owner_sales_summary(uuid,text),public.owner_cash_summary(uuid) from public,anon,service_role;
grant execute on function public.owner_sales_summary(uuid,text),public.owner_cash_summary(uuid) to authenticated;

do $refund_owner_consumers$
declare source text; needle text; replacement text; assertion text; fingerprint text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_home_summary(uuid)'::regprocedure);
  needle:=$needle$'attention',jsonb_build_object('status',attention->>'status','actionableCount',attention->'totals'->'actionable','hasMore',attention->'hasMore'),
    'freshness',$needle$;
  replacement:=$replacement$'attention',jsonb_build_object('status',attention->>'status','actionableCount',attention->'totals'->'actionable','hasMore',attention->'hasMore'),
    'refundLifecycle',jsonb_build_object(
      'unresolvedAttempts',(select count(*)::integer from private.sale_refund_attempts a
        where a.shop_id=p_shop_id and a.outcome='unresolved'),
      'executedNotCompleted',(select count(*)::integer from private.sale_refund_attempts a
        join private.sale_refund_authorizations r on r.shop_id=a.shop_id and r.id=a.authorization_id
        where a.shop_id=p_shop_id and a.outcome='executed' and r.current_state='executed'),
      'revokedAuthorizerUntouched',(select count(*)::integer from private.sale_refund_authorizations r
        where r.shop_id=p_shop_id and r.current_state='authorized' and not exists(
          select 1 from private.sale_refund_attempts a where a.shop_id=r.shop_id and a.authorization_id=r.id)
          and not exists(select 1 from public.shop_memberships m where m.shop_id=r.shop_id and m.user_id=r.authorized_by
            and m.role='owner' and m.revoked_at is null)),
      'nearExpiry',(select count(*)::integer from private.sale_refund_authorizations r
        where r.shop_id=p_shop_id and r.current_state='authorized' and r.expires_at between clock_timestamp()
          and clock_timestamp()+interval '2 hours')),
    'freshness',$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_home_summary_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement); execute source;

  source:=pg_catalog.pg_get_functiondef('public.owner_activity_page(uuid,integer,jsonb)'::regprocedure);
  needle:=$needle$  ), picked as (select * from events order by at desc,id desc limit lim+1),$needle$;
  replacement:=$replacement$    union all (select * from (select t.recorded_at at,'sale.refund.'||lower(t.to_state::text) type,
      t.actor_role::text actor,jsonb_build_object('kind','refund_authorization','id',t.authorization_id) ref,
      'refund_state_changed' summary,'refund_transition:'||t.authorization_id::text||':'||lpad(t.seq::text,10,'0') id
      from private.sale_refund_authorization_transitions t where t.shop_id=p_shop_id
        and (cursor_time is null or (t.recorded_at,'refund_transition:'||t.authorization_id::text||':'||lpad(t.seq::text,10,'0'))<(cursor_time,cursor_id))
      order by t.recorded_at desc,('refund_transition:'||t.authorization_id::text||':'||lpad(t.seq::text,10,'0')) desc limit lim+1) q)
    union all (select * from (select a.started_at at,'sale.refund.attempt_started' type,a.started_role::text actor,
      jsonb_build_object('kind','refund_authorization','id',a.authorization_id) ref,'refund_attempt_started' summary,
      'refund_attempt:'||a.id::text id from private.sale_refund_attempts a where a.shop_id=p_shop_id
        and (cursor_time is null or (a.started_at,'refund_attempt:'||a.id::text)<(cursor_time,cursor_id))
      order by a.started_at desc,('refund_attempt:'||a.id::text) desc limit lim+1) q)
    union all (select * from (select r.recorded_at at,'sale.refund.attempt_reported' type,r.reporter_role::text actor,
      jsonb_build_object('kind','refund_authorization','id',r.authorization_id) ref,
      'refund_attempt_'||r.reported_outcome summary,'refund_report:'||r.attempt_id::text||':'||lpad(r.seq::text,10,'0') id
      from private.sale_refund_attempt_reports r where r.shop_id=p_shop_id
        and (cursor_time is null or (r.recorded_at,'refund_report:'||r.attempt_id::text||':'||lpad(r.seq::text,10,'0'))<(cursor_time,cursor_id))
      order by r.recorded_at desc,('refund_report:'||r.attempt_id::text||':'||lpad(r.seq::text,10,'0')) desc limit lim+1) q)
  ), picked as (select * from events order by at desc,id desc limit lim+1),$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_activity_page_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement); execute source;

  source:=pg_catalog.pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure);
  needle:=$needle$  ), all_items as (select item from op_items$needle$;
  replacement:=$replacement$  ), refund_items as (
    select jsonb_build_object('attentionId','refund:'||a.id::text,'type','A1','severity','ACTION_REQUIRED',
      'effectRisk',case when exists(select 1 from private.sale_refund_authorization_legs l
          where l.shop_id=a.shop_id and l.authorization_id=a.id and l.method='cash')
        and exists(select 1 from private.sale_refund_authorization_legs l
          where l.shop_id=a.shop_id and l.authorization_id=a.id and l.method='card') then 'POSSIBLE_COMBINED'
        when exists(select 1 from private.sale_refund_authorization_legs l
          where l.shop_id=a.shop_id and l.authorization_id=a.id and l.method='cash') then 'POSSIBLE_CASH_CUSTODY'
        else 'POSSIBLE_EXTERNAL_PAYMENT' end,
      'status','OPEN','openedAt',a.authorized_at,
      'canonicalRef',jsonb_build_object('kind','refund_authorization','id',a.id,'saleId',a.sale_id),
      'titleCode','A1','params',jsonb_build_object('amountCents',a.refund_value_cents::text,
        'reasonCode',case when exists(select 1 from private.sale_refund_attempts x
            where x.shop_id=a.shop_id and x.authorization_id=a.id and x.outcome='unresolved')
          then 'refund_attempt_unresolved' when a.current_state='executed' then 'refund_financial_finalization_pending'
          else 'refund_authorizer_revoked' end),
      'childReasons',coalesce((select jsonb_agg(jsonb_build_object('reasonCode','refund_attempt_'||x.outcome,
        'canonicalRef',jsonb_build_object('kind','refund_attempt','id',x.id,'sessionId',x.execution_session_id),
        'severity','ACTION_REQUIRED') order by x.started_at,x.id)
        from private.sale_refund_attempts x where x.shop_id=a.shop_id and x.authorization_id=a.id
          and x.outcome in ('unresolved','executed')),'[]'::jsonb),
      'actionRoute','refund','quality','NEEDS_ATTENTION','sourceLatestAt',coalesce(
        (select max(x.started_at) from private.sale_refund_attempts x where x.shop_id=a.shop_id and x.authorization_id=a.id),
        (select max(t.recorded_at) from private.sale_refund_authorization_transitions t
          where t.shop_id=a.shop_id and t.authorization_id=a.id),a.authorized_at)) item
    from private.sale_refund_authorizations a
    where a.shop_id=p_shop_id and (
      a.current_state in ('executing','executed') or
      (a.current_state='authorized' and not exists(select 1 from private.sale_refund_attempts x
        where x.shop_id=a.shop_id and x.authorization_id=a.id)
       and not exists(select 1 from public.shop_memberships m where m.shop_id=a.shop_id and m.user_id=a.authorized_by
         and m.role='owner' and m.revoked_at is null)))
  ), all_items as (select item from refund_items union all select item from op_items$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_attention_page_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement); execute source;
  fingerprint:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure),'sha256'),'hex');
  assertion:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  assertion:=pg_catalog.replace(assertion,'56aed6329e339547880ce5e69b636c54c506fb79f902e2fd1e1e585216f2d099',fingerprint);
  if pg_catalog.strpos(assertion,fingerprint)=0 then raise exception 'refund_attention_capability_repin_failed' using errcode='P0001'; end if;
  execute assertion;
end
$refund_owner_consumers$;

-- Refund authorization and correction share the sale-subject lock. A correction
-- that waits behind an authorization must observe the now-reserved sale and
-- reject before it can append an amendment.
do $refund_correction_exclusivity$
declare source text; needle text; replacement text; fingerprint text; assertion text;
begin
  source:=pg_catalog.pg_get_functiondef('public.correct_sale(jsonb)'::regprocedure);
  needle:=$needle$  perform private.lock_sale_amendment_subject(shop,sale_id);
  revision:=private.sale_amendment_revision(shop,sale_id);$needle$;
  replacement:=$replacement$  perform private.lock_sale_amendment_subject(shop,sale_id);
  if exists(select 1 from private.sale_refund_authorizations r where r.shop_id=shop and r.sale_id=sale_id
      and r.current_state in ('authorized','executing','executed') and r.expires_at>clock_timestamp()) then
    return private.finish_operation(shop,op_id,'rejected','sale_refund_pending','{}'::jsonb);
  end if;
  revision:=private.sale_amendment_revision(shop,sale_id);$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_correction_pending_guard_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;
  fingerprint:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.correct_sale(jsonb)'::regprocedure),'sha256'),'hex');
  assertion:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  assertion:=pg_catalog.replace(assertion,'8aa782c27b0b9e6575fec7efbb4c8575fb497fd5c08acb16bde644127e2a55f3',fingerprint);
  if pg_catalog.strpos(assertion,fingerprint)=0 then raise exception 'refund_correction_capability_repin_failed' using errcode='P0001'; end if;
  execute assertion;
end
$refund_correction_exclusivity$;
revoke all on function public.correct_sale(jsonb),private.assert_sprint13c_capabilities() from public,anon,service_role;

create table if not exists private.refund_consumer_registry(
  consumer_signature text primary key,
  classification text not null check(classification in ('financial_reader','lifecycle_reader','canonical_writer','custody_reader','inventory_reader'))
);
alter table private.refund_consumer_registry enable row level security;
alter table private.refund_consumer_registry force row level security;
revoke all on private.refund_consumer_registry from public,anon,authenticated,service_role;

create function private.refund_catalog_consumer_discovery()
returns table(consumer_signature text)
language sql stable security definer set search_path=''
as $function$
  with recursive definitions as (
    select pg_catalog.format('%I.%I(%s)',n.nspname,p.proname,pg_catalog.replace(pg_catalog.oidvectortypes(p.proargtypes),', ',',')) signature,
      pg_catalog.lower(p.prosrc) body
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and p.prokind='f' and p.proname not like 'refund_catalog_%'
    union all
    select n.nspname||'.'||c.relname,pg_catalog.lower(pg_catalog.pg_get_viewdef(c.oid,true))
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','private') and c.relkind in ('v','m')
  ), direct as (
    select signature,body from definitions
    where body ~ '\m(sale_refund_authorizations|sale_refund_authorization_legs|sale_refund_attempts|sale_refund_completions|sale_refund_payouts|sale_refund_payout_reimbursements|sale_refund_authorization_lines|sale_refund_finalization_phases)\M'
      or body ~ '\m(sale_refund_complete|refund_execution_tasks|owner_cash_summary|owner_sales_summary)\M'
  ), transitive(signature) as (
    select signature from direct
    union
    select d.signature from definitions d join transitive t
      on d.body ~ ('\m'||pg_catalog.split_part(pg_catalog.split_part(t.signature,'.',2),'(',1)||'\M')
      where d.signature<>t.signature
  ) select signature from transitive
$function$;
revoke all on function private.refund_catalog_consumer_discovery() from public,anon,authenticated,service_role;
insert into private.refund_consumer_registry(consumer_signature,classification)
select d.consumer_signature,
  case
    when d.consumer_signature in (
      'private.assert_amendment_event(uuid,uuid)','private.assert_amendment_ledger_semantics()',
      'private.assert_closing_regime_capabilities_sprint132a_pre()','private.assert_closing_regime_capabilities_sprint13a()',
      'private.assert_closing_regime_capabilities_sprint13b()','private.assert_closing_regime_capabilities_sprint13pre_evidence()',
      'private.assert_closing_regime_capabilities_sprint13pre()','private.assert_closing_regime_capabilities()',
      'private.assert_refund_plan(uuid,uuid)','private.assert_sale_refund_integrity(uuid,uuid,text)',
      'private.assert_sprint13_2a_capabilities()','private.assert_sprint13_2b_capabilities()','private.assert_sprint13c_capabilities()',
      'private.check_amendment_event_commit()','private.check_sale_refund_commit()',
      'private.credit_catalog_consumer_discovery()','private.credit_catalog_consumer_signatures()',
      'private.guard_cash_refund_movement()','private.guard_credit_obligation_reduction()',
      'private.guard_inventory_movement()','private.guard_refund_attempt_report_write()',
      'private.guard_refund_attempt_write()','private.guard_refund_authorization_state()',
      'private.guard_refund_cash_session_close()','private.guard_refund_financial_child()',
      'private.guard_refund_phase_write()','private.guard_refund_plan_child()',
      'private.guard_refund_transition_insert()','private.guard_sale_amendment_child_write()',
      'private.guard_sale_amendment_effect_movement()','private.guard_sale_amendment_write()',
      'private.refund_phase_open(uuid,uuid,uuid)','private.sale_refund_complete(uuid,uuid,uuid,text)',
      'private.sale_refund_transition(uuid,uuid,uuid,text,text)','private.scan_unclassified_credit_balance()',
      'public.sale_refund_attempt_report(jsonb)','public.sale_refund_attempt_start(jsonb)',
      'public.sale_refund_authorize(jsonb)','public.sale_refund_cancel(jsonb)','public.sale_refund_finalize(jsonb)',
      'public.correct_sale(jsonb)'
    ) then 'canonical_writer'
    when d.consumer_signature in ('public.owner_cash_summary(uuid)','public.owner_home_summary(uuid)',
      'public.owner_sales_summary(uuid,text)','public.record_credit_repayment(jsonb)') then 'financial_reader'
    when d.consumer_signature in ('public.refund_execution_tasks(uuid)','public.owner_activity_page(uuid,integer,jsonb)',
      'public.owner_attention_page(uuid,integer,jsonb)') then 'lifecycle_reader'
    when d.consumer_signature='public.activate_stock_count_regime(uuid,uuid)' then 'inventory_reader'
    when d.consumer_signature='public.enable_closing_regime_activation(text,uuid)' then 'custody_reader'
    else null end
from private.refund_catalog_consumer_discovery() d
on conflict(consumer_signature) do update set classification=excluded.classification;

do $refund_registry_inheritance$
declare source text; needle text; replacement text;
begin
  insert into private.credit_consumer_registry(consumer_signature,classification) values
    ('private.assert_refund_consumer_registry()','trusted_guard'),
    ('private.refund_catalog_consumer_discovery()','canonical_helper')
  on conflict(consumer_signature) do update set classification=excluded.classification;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  -- The capability manifest stores signatures with their SQL argument list.
  needle:=$needle$"private.assert_sprint13_2b_capabilities()":"trusted_guard"$needle$;
  replacement:=$replacement$"private.assert_sprint13_2b_capabilities()":"trusted_guard",
        "private.assert_refund_consumer_registry()":"trusted_guard",
        "private.refund_catalog_consumer_discovery()":"canonical_helper"$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'refund_consumer_credit_registry_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;
end
$refund_registry_inheritance$;
revoke all on function private.assert_sprint13_2a_capabilities() from public,anon,authenticated,service_role;

create function private.assert_refund_consumer_registry()
returns void language plpgsql security definer set search_path=''
as $function$
begin
  if exists(select 1 from private.refund_catalog_consumer_discovery() d
      left join private.refund_consumer_registry r using(consumer_signature) where r.consumer_signature is null)
    or exists(select 1 from private.refund_consumer_registry r
      where (position('(' in r.consumer_signature)>0 and to_regprocedure(r.consumer_signature) is null)
        or (position('(' in r.consumer_signature)=0 and to_regclass(r.consumer_signature) is null)) then
    raise exception 'unclassified_refund_consumer' using errcode='P0001';
  end if;
end
$function$;
revoke all on function private.assert_refund_consumer_registry() from public,anon,authenticated,service_role;
select private.assert_refund_consumer_registry();

-- Keep candidate count-line reads parameterized by the exact tenant/count key.
-- A broad hash join can otherwise scan nearly every line for one large shop,
-- despite the composite index and the shop-qualified count selection.
create or replace function private.owner_current_stock_reconciliation(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb;
begin
  with evidence as materialized (
    select e.shop_id,e.product_id,e.shop_count_ordinal
    from private.stock_supersession_evidence e
    where e.shop_id=p_shop_id
  ), latest_applicable as materialized (
    select e.product_id,max(e.shop_count_ordinal) shop_count_ordinal
    from evidence e group by e.product_id
  ), candidate_lines as (
    select candidate_count.id count_id,p.id product_id
    from public.stock_counts candidate_count
    cross join lateral (
      select candidate_line.product_id
      from public.stock_count_lines candidate_line
      where candidate_line.shop_id=candidate_count.shop_id
        and candidate_line.count_id=candidate_count.id
        and candidate_line.difference<>0
      offset 0
    ) candidate_line
    join public.products p on p.shop_id=candidate_count.shop_id
      and p.id=candidate_line.product_id
    left join latest_applicable latest on latest.product_id=p.id
    where candidate_count.shop_id=p_shop_id and candidate_count.validity='valid'
      and candidate_count.shop_count_ordinal>=coalesce(latest.shop_count_ordinal,0)
    union
    select distinct x.count_id,x.count_line_product_id product_id
    from public.stock_count_line_unresolved_ops x
    cross join lateral (
      select l.difference
      from public.stock_count_lines l
      where l.shop_id=x.shop_id and l.count_id=x.count_id
        and l.product_id=x.count_line_product_id
      offset 0
    ) l
    join public.stock_counts c on c.shop_id=x.shop_id and c.id=x.count_id and c.validity='valid'
    where x.shop_id=p_shop_id and l.difference<>0
    union
    select distinct x.count_id,x.product_id
    from public.stock_unresolved_physical_op_association_view x
    cross join lateral (
      select l.difference
      from public.stock_count_lines l
      where l.shop_id=x.shop_id and l.count_id=x.count_id and l.product_id=x.product_id
      offset 0
    ) l
    join public.stock_counts c on c.shop_id=x.shop_id and c.id=x.count_id and c.validity='valid'
    where x.shop_id=p_shop_id and l.difference<>0 and not x.represented_by_count_adjustment
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'countId',document->'countId','sessionId',document->'sessionId',
      'closingAttemptSeq',document->'closingAttemptSeq','countOrdinal',document->'countOrdinal',
      'recordedAt',document->'recordedAt','lines',(
        select coalesce(jsonb_agg(line order by line->>'productName',line->>'productId'),'[]'::jsonb)
        from jsonb_array_elements(document->'lines') line
        where line->>'state' in ('pending','pending_investigation')
      )) order by (document->>'countOrdinal')::bigint desc),'[]'::jsonb) into result
  from jsonb_array_elements(private.stock_reconciliation_counts(p_shop_id,
    array(select distinct count_id from candidate_lines))) document
  where exists(select 1 from jsonb_array_elements(document->'lines') line
    where line->>'state' in ('pending','pending_investigation'));
  return coalesce(result,'[]'::jsonb);
end $function$;
revoke all on function private.owner_current_stock_reconciliation(uuid) from public,anon,authenticated,service_role;

commit;
