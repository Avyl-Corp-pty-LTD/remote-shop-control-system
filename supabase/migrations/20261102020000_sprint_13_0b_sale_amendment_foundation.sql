begin;

alter table public.operations add constraint operations_amendment_provenance_unique
  unique (shop_id,operation_id,shop_session_id,actor_user_id,actor_role);

create table public.sale_amendments (
  id uuid not null,
  shop_id uuid not null,
  sale_id uuid not null,
  original_sale_operation_id uuid not null,
  original_sale_session_id uuid not null,
  original_sale_actor_user_id uuid not null,
  operation_id uuid not null,
  event_session_id uuid not null,
  actor_user_id uuid not null,
  actor_role public.shop_role not null,
  amendment_kind text not null check (amendment_kind in ('correction','refund')),
  seq bigint not null check (seq > 0),
  recorded_at timestamptz not null default clock_timestamp(),
  creation_xid xid8 not null default pg_catalog.pg_current_xact_id(),
  primary key (shop_id,id),
  unique (shop_id,operation_id),
  unique (shop_id,sale_id,seq),
  unique (shop_id,id,sale_id),
  constraint sale_amendments_original_sale_fkey foreign key
    (shop_id,sale_id,original_sale_operation_id,original_sale_session_id,original_sale_actor_user_id)
    references public.sales(shop_id,id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  constraint sale_amendments_operation_fkey foreign key
    (shop_id,operation_id,event_session_id,actor_user_id,actor_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict,
  constraint sale_amendments_event_session_fkey foreign key (event_session_id,shop_id)
    references public.shop_sessions(id,shop_id) on delete restrict
);
create index sale_amendments_sale_order_idx on public.sale_amendments(shop_id,sale_id,seq);

create table public.sale_amendment_lines (
  id uuid not null,
  shop_id uuid not null,
  amendment_id uuid not null,
  sale_id uuid not null,
  line_number smallint not null check (line_number between 1 and 200),
  line_role text not null check (line_role in ('reversed','replacement')),
  original_sale_line_id uuid,
  product_id uuid not null,
  product_name text not null check (length(btrim(product_name)) between 1 and 120),
  product_kind public.product_kind not null,
  unit_code text not null references public.units(code) on update restrict on delete restrict,
  pricing_mode public.pricing_mode not null,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price_cents bigint not null check (unit_price_cents > 0),
  line_total_cents bigint not null check (line_total_cents > 0),
  product_price_id uuid,
  primary key (shop_id,id),
  unique (shop_id,amendment_id,line_number),
  constraint sale_amendment_lines_event_fkey foreign key (shop_id,amendment_id,sale_id)
    references public.sale_amendments(shop_id,id,sale_id) on delete restrict,
  constraint sale_amendment_lines_original_fkey foreign key (shop_id,original_sale_line_id)
    references public.sale_lines(shop_id,id) on delete restrict,
  constraint sale_amendment_lines_product_snapshot_fkey foreign key
    (product_id,shop_id,product_kind,unit_code,pricing_mode)
    references public.products(id,shop_id,kind,unit_code,pricing_mode) on delete restrict,
  constraint sale_amendment_lines_price_provenance_fkey foreign key
    (product_price_id,product_id,shop_id,unit_price_cents)
    references public.product_prices(id,product_id,shop_id,price_cents) on delete restrict,
  constraint sale_amendment_lines_role_linkage_ck check (
    (line_role='reversed' and original_sale_line_id is not null)
    or (line_role='replacement' and original_sale_line_id is null)
  ),
  constraint sale_amendment_lines_pricing_reference_ck check (
    (pricing_mode='fixed' and product_price_id is not null)
    or (pricing_mode='entered_at_sale' and product_price_id is null and quantity=1)
  ),
  constraint sale_amendment_lines_exact_amount_ck check (
    line_total_cents::numeric = floor((quantity * 1000 * unit_price_cents + 500) / 1000)
  )
);
create index sale_amendment_lines_event_idx on public.sale_amendment_lines(shop_id,amendment_id,line_number);

create table public.sale_amendment_tenders (
  id uuid not null,
  shop_id uuid not null,
  amendment_id uuid not null,
  sale_id uuid not null,
  tender_type text not null check (tender_type in ('cash','card','credit')),
  effect_type text not null check (effect_type in ('reclass_in','reclass_out','reversal')),
  amount_cents bigint not null check (amount_cents > 0),
  direction smallint not null check (direction in (-1,1)),
  custody_state text check (custody_state in ('till','outside_till','not_applicable')),
  primary key (shop_id,id),
  unique (shop_id,amendment_id,id),
  constraint sale_amendment_tenders_event_fkey foreign key (shop_id,amendment_id,sale_id)
    references public.sale_amendments(shop_id,id,sale_id) on delete restrict,
  constraint sale_amendment_tenders_effect_ck check (
    (effect_type='reclass_in' and direction=1)
    or (effect_type in ('reclass_out','reversal') and direction=-1)
  ),
  constraint sale_amendment_tenders_custody_ck check (
    (tender_type='cash' and custody_state in ('till','outside_till'))
    or (tender_type in ('card','credit') and custody_state='not_applicable')
  )
);
create index sale_amendment_tenders_event_idx on public.sale_amendment_tenders(shop_id,amendment_id);

create function private.lock_sale_amendment_subject(target_shop uuid,target_sale uuid)
returns void language sql security invoker set search_path = '' as $function$
  select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target_shop::text||':'||target_sale::text,13))
$function$;

create function private.sale_amendment_revision(target_shop uuid,target_sale uuid)
returns bigint language sql stable security definer set search_path = '' as $function$
  select count(*)::bigint from public.sale_amendments a where a.shop_id=target_shop and a.sale_id=target_sale
$function$;

create function private.guard_sale_amendment_write()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare expected bigint;
begin
  if tg_op<>'INSERT' then raise exception 'sale amendment ledger is immutable' using errcode='23514'; end if;
  if new.creation_xid is distinct from pg_catalog.pg_current_xact_id() then
    raise exception 'sale amendment creation transaction stamp is database controlled' using errcode='23514';
  end if;
  if current_setting('avyl.sale_amendment_write',true) is distinct from new.shop_id::text||':'||new.sale_id::text||':'||new.operation_id::text then
    raise exception 'sale amendment insert requires trusted future command' using errcode='42501';
  end if;
  perform private.lock_sale_amendment_subject(new.shop_id,new.sale_id);
  select coalesce(max(a.seq),0)+1 into expected from public.sale_amendments a where a.shop_id=new.shop_id and a.sale_id=new.sale_id;
  if new.seq<>expected then raise exception 'sale amendment revision conflict' using errcode='23514'; end if;
  return new;
end;
$function$;

create function private.guard_sale_amendment_child_write()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare event_id uuid; event_shop uuid; parent_created_xid xid8;
begin
  if tg_op<>'INSERT' then raise exception 'sale amendment ledger is immutable' using errcode='23514'; end if;
  event_id:=new.amendment_id; event_shop:=new.shop_id;
  if current_setting('avyl.sale_amendment_child_write',true) is distinct from event_shop::text||':'||event_id::text then
    raise exception 'sale amendment child insert requires trusted future command' using errcode='42501';
  end if;
  select a.creation_xid into parent_created_xid from public.sale_amendments a
    where a.shop_id=event_shop and a.id=event_id;
  if parent_created_xid is distinct from pg_catalog.pg_current_xact_id() then
    raise exception 'sale amendment children must be created with their event' using errcode='23514';
  end if;
  return new;
end;
$function$;
create trigger sale_amendments_guard before insert or update or delete on public.sale_amendments for each row execute function private.guard_sale_amendment_write();
create trigger sale_amendment_lines_guard before insert or update or delete on public.sale_amendment_lines for each row execute function private.guard_sale_amendment_child_write();
create trigger sale_amendment_tenders_guard before insert or update or delete on public.sale_amendment_tenders for each row execute function private.guard_sale_amendment_child_write();

create function private.reject_sale_amendment_truncate()
returns trigger language plpgsql set search_path = '' as $function$
begin raise exception 'sale amendment ledger cannot be truncated' using errcode='23514'; end
$function$;
create trigger sale_amendments_no_truncate before truncate on public.sale_amendments for each statement execute function private.reject_sale_amendment_truncate();
create trigger sale_amendment_lines_no_truncate before truncate on public.sale_amendment_lines for each statement execute function private.reject_sale_amendment_truncate();
create trigger sale_amendment_tenders_no_truncate before truncate on public.sale_amendment_tenders for each statement execute function private.reject_sale_amendment_truncate();

create function private.effective_sale_tenders(target_shop uuid,target_sale uuid)
returns table(tender_type text,amount_cents bigint)
language sql stable security definer set search_path = '' as $function$
  with original as (
    select p.method::text as tender_type,p.amount_cents from public.sale_payments p where p.shop_id=target_shop and p.sale_id=target_sale
  ), effects as (
    select t.tender_type,sum(t.amount_cents::numeric*t.direction)::numeric as amount_cents
    from public.sale_amendment_tenders t where t.shop_id=target_shop and t.sale_id=target_sale group by t.tender_type
  ), totals as (
    select tender_type,sum(amount_cents::numeric) amount_cents from original group by tender_type
    union all
    select tender_type,amount_cents from effects
  )
  select t.tender_type,sum(t.amount_cents)::bigint from totals t group by t.tender_type
$function$;

create function private.effective_sale_lines(target_shop uuid,target_sale uuid)
returns table(line_id uuid,product_id uuid,product_name text,product_kind public.product_kind,unit_code text,
  quantity numeric,line_total_cents bigint,is_replacement boolean)
language sql stable security definer set search_path = '' as $function$
  select l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,
    greatest(l.quantity-coalesce(sum(a.quantity) filter (where a.line_role='reversed'),0),0),
    greatest(l.line_total_cents-coalesce(sum(a.line_total_cents) filter (where a.line_role='reversed'),0),0),false
  from public.sale_lines l left join public.sale_amendment_lines a
    on a.shop_id=l.shop_id and a.sale_id=l.sale_id and a.original_sale_line_id=l.id
  where l.shop_id=target_shop and l.sale_id=target_sale
  group by l.shop_id,l.id,l.product_id,l.product_name,l.product_kind,l.unit_code,l.quantity,l.line_total_cents
  union all
  select a.id,a.product_id,a.product_name,a.product_kind,a.unit_code,a.quantity,a.line_total_cents,true
  from public.sale_amendment_lines a join public.sale_amendments e on e.shop_id=a.shop_id and e.id=a.amendment_id
  where a.shop_id=target_shop and a.sale_id=target_sale and a.line_role='replacement'
$function$;

create function private.assert_amendment_event(target_shop uuid,target_amendment uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare e public.sale_amendments; line_delta numeric; tender_delta numeric; invalid boolean;
begin
  select a.* into e from public.sale_amendments a where a.shop_id=target_shop and a.id=target_amendment;
  if not found then return; end if;
  if not exists(select 1 from public.operations o where o.shop_id=e.shop_id and o.operation_id=e.operation_id and o.state='accepted') then
    raise exception 'sale amendment requires an accepted operation' using errcode='23514';
  end if;
  select coalesce(sum(case l.line_role when 'replacement' then l.line_total_cents else -l.line_total_cents end),0)
    into line_delta from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=target_amendment;
  select coalesce(sum(t.amount_cents::numeric*t.direction),0) into tender_delta
    from public.sale_amendment_tenders t where t.shop_id=target_shop and t.amendment_id=target_amendment;
  if line_delta<>tender_delta then raise exception 'sale amendment money conservation failed' using errcode='23514'; end if;
  if e.amendment_kind='refund' and exists(select 1 from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=target_amendment and l.line_role<>'reversed') then
    raise exception 'refund amendment line mode invalid' using errcode='23514';
  end if;
  if e.amendment_kind='refund' and exists(select 1 from public.sale_amendment_tenders t where t.shop_id=target_shop and t.amendment_id=target_amendment and t.effect_type<>'reversal') then
    raise exception 'refund amendment tender mode invalid' using errcode='23514';
  end if;
  if exists(select 1 from public.sale_amendment_lines l where l.shop_id=target_shop and l.amendment_id=target_amendment and l.line_role='reversed'
      and not exists(select 1 from public.sale_lines s where s.shop_id=l.shop_id and s.sale_id=e.sale_id and s.id=l.original_sale_line_id
        and s.product_id=l.product_id and s.product_kind=l.product_kind and s.unit_code=l.unit_code and s.pricing_mode=l.pricing_mode
        and s.unit_price_cents=l.unit_price_cents and s.product_name=l.product_name)) then
    raise exception 'reversed amendment line snapshot mismatch' using errcode='23514';
  end if;
  if exists(select 1 from public.sale_lines s where s.shop_id=target_shop and s.sale_id=e.sale_id and
      (coalesce((select sum(l.quantity) from public.sale_amendment_lines l join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
        where l.shop_id=s.shop_id and a.sale_id=s.sale_id and l.original_sale_line_id=s.id and l.line_role='reversed'),0)>s.quantity
       or coalesce((select sum(l.line_total_cents) from public.sale_amendment_lines l join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id
        where l.shop_id=s.shop_id and a.sale_id=s.sale_id and l.original_sale_line_id=s.id and l.line_role='reversed'),0)>s.line_total_cents)) then
    raise exception 'effective sale line cannot be negative' using errcode='23514';
  end if;
  select exists(select 1 from private.effective_sale_tenders(target_shop,e.sale_id) x where x.amount_cents<0) into invalid;
  if invalid then raise exception 'effective sale tender cannot be negative' using errcode='23514'; end if;
end;
$function$;

create function private.check_amendment_event_commit()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_table_name='sale_amendments' then perform private.assert_amendment_event(new.shop_id,new.id);
  else perform private.assert_amendment_event(new.shop_id,new.amendment_id); end if;
  return null;
end;
$function$;
create constraint trigger sale_amendment_header_integrity after insert on public.sale_amendments deferrable initially deferred for each row execute function private.check_amendment_event_commit();
create constraint trigger sale_amendment_line_integrity after insert on public.sale_amendment_lines deferrable initially deferred for each row execute function private.check_amendment_event_commit();
create constraint trigger sale_amendment_tender_integrity after insert on public.sale_amendment_tenders deferrable initially deferred for each row execute function private.check_amendment_event_commit();

alter table public.sale_amendments enable row level security;
alter table public.sale_amendment_lines enable row level security;
alter table public.sale_amendment_tenders enable row level security;
create policy sale_amendments_select_active_owner_or_self on public.sale_amendments for select to authenticated
using (exists(select 1 from public.shop_memberships m where m.shop_id=sale_amendments.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null
  and (m.role='owner'::public.shop_role or sale_amendments.actor_user_id=(select auth.uid()))));
create policy sale_amendment_lines_select_active_owner_or_self on public.sale_amendment_lines for select to authenticated
using (exists(select 1 from public.sale_amendments a join public.shop_memberships m on m.shop_id=a.shop_id
  where a.shop_id=sale_amendment_lines.shop_id and a.id=sale_amendment_lines.amendment_id and m.user_id=(select auth.uid()) and m.revoked_at is null
  and (m.role='owner'::public.shop_role or a.actor_user_id=(select auth.uid()))));
create policy sale_amendment_tenders_select_active_owner_or_self on public.sale_amendment_tenders for select to authenticated
using (exists(select 1 from public.sale_amendments a join public.shop_memberships m on m.shop_id=a.shop_id
  where a.shop_id=sale_amendment_tenders.shop_id and a.id=sale_amendment_tenders.amendment_id and m.user_id=(select auth.uid()) and m.revoked_at is null
  and (m.role='owner'::public.shop_role or a.actor_user_id=(select auth.uid()))));
revoke all on table public.sale_amendments,public.sale_amendment_lines,public.sale_amendment_tenders from public,anon,authenticated,service_role;
grant select on public.sale_amendments,public.sale_amendment_lines,public.sale_amendment_tenders to authenticated,service_role;
revoke all on function private.lock_sale_amendment_subject(uuid,uuid),private.sale_amendment_revision(uuid,uuid),
  private.guard_sale_amendment_write(),private.guard_sale_amendment_child_write(),private.reject_sale_amendment_truncate(),
  private.effective_sale_tenders(uuid,uuid),private.effective_sale_lines(uuid,uuid),private.assert_amendment_event(uuid,uuid),private.check_amendment_event_commit()
  from public,anon,authenticated,service_role;
revoke all on function private.sale_amendment_revision(uuid,uuid),private.effective_sale_tenders(uuid,uuid),private.effective_sale_lines(uuid,uuid) from public,anon,authenticated,service_role;

-- Extend, never replace, the existing activation capability contract.
alter function private.assert_closing_regime_capabilities() rename to assert_closing_regime_capabilities_sprint13a;
create function private.assert_amendment_ledger_semantics()
returns void language plpgsql security definer set search_path = '' as $function$
declare spec record; matches boolean; actual_fingerprint text;
begin
  for spec in select * from (values
    ('public.sale_amendments'::regclass,'sale_amendments_guard','private.guard_sale_amendment_write()'::regprocedure,31,false),
    ('public.sale_amendment_lines'::regclass,'sale_amendment_lines_guard','private.guard_sale_amendment_child_write()'::regprocedure,31,false),
    ('public.sale_amendment_tenders'::regclass,'sale_amendment_tenders_guard','private.guard_sale_amendment_child_write()'::regprocedure,31,false),
    ('public.sale_amendments'::regclass,'sale_amendment_header_integrity','private.check_amendment_event_commit()'::regprocedure,5,true),
    ('public.sale_amendment_lines'::regclass,'sale_amendment_line_integrity','private.check_amendment_event_commit()'::regprocedure,5,true),
    ('public.sale_amendment_tenders'::regclass,'sale_amendment_tender_integrity','private.check_amendment_event_commit()'::regprocedure,5,true)
  ) v(relid,name,funcid,expected_type,is_constraint) loop
    select exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid=spec.relid and t.tgname=spec.name and t.tgenabled in ('O','A')
      and t.tgfoid=spec.funcid and t.tgtype=spec.expected_type and (t.tgconstraint<>0)=spec.is_constraint
      and (not spec.is_constraint or (t.tgdeferrable and t.tginitdeferred))) into matches;
    if not matches then raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_ledger_trigger_invalid:'||spec.name; end if;
  end loop;
  if (select count(*) from pg_catalog.pg_constraint c where c.conrelid='public.sale_amendments'::regclass and c.contype='c' and c.convalidated
      and c.conname='sale_amendments_amendment_kind_check'
      and pg_catalog.pg_get_constraintdef(c.oid)='CHECK ((amendment_kind = ANY (ARRAY[''correction''::text, ''refund''::text])))')<>1 then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_kind_domain_invalid';
  end if;
  if (select count(*) from pg_catalog.pg_constraint c where c.conrelid='public.sale_amendments'::regclass and c.contype='c' and c.convalidated
      and c.conname='sale_amendments_seq_check'
      and pg_catalog.pg_get_constraintdef(c.oid)='CHECK ((seq > 0))')<>1 then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_seq_domain_invalid';
  end if;
  if not exists(select 1 from pg_catalog.pg_attribute a join pg_catalog.pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
      where a.attrelid='public.sale_amendments'::regclass and a.attname='creation_xid' and a.attnotnull and a.atttypid='xid8'::pg_catalog.regtype
        and pg_catalog.lower(pg_catalog.pg_get_expr(d.adbin,d.adrelid)) like '%pg_current_xact_id()%') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_creation_transaction_stamp_invalid';
  end if;
  if (select count(*) from pg_catalog.pg_constraint c where c.conrelid='public.sale_amendment_lines'::regclass and c.contype='c' and c.convalidated
      and c.conname='sale_amendment_lines_line_role_check'
      and pg_catalog.pg_get_constraintdef(c.oid)='CHECK ((line_role = ANY (ARRAY[''reversed''::text, ''replacement''::text])))')<>1 then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_line_role_domain_invalid';
  end if;
  for spec in select * from (values
    ('public.sale_amendments'::regclass,'sale_amendments_no_truncate'),
    ('public.sale_amendment_lines'::regclass,'sale_amendment_lines_no_truncate'),
    ('public.sale_amendment_tenders'::regclass,'sale_amendment_tenders_no_truncate')
  ) v(relid,name) loop
    if not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid=spec.relid and t.tgname=spec.name
      and t.tgenabled in ('O','A') and t.tgtype=34 and t.tgfoid='private.reject_sale_amendment_truncate()'::regprocedure) then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_truncate_guard_invalid:'||spec.name;
    end if;
  end loop;
  for spec in select * from (values
    ('private.guard_sale_amendment_write()'::regprocedure,'6502b292bbff5d28933981080b593c1b041b407892489250139ab57681d80d04','amendment_header_guard_semantics_invalid'),
    ('private.guard_sale_amendment_child_write()'::regprocedure,'c65a2898944eee1b5493771f1570efcf48270319b9855fbf6cf4a3d1c302ee6b','amendment_child_guard_semantics_invalid'),
    ('private.assert_amendment_event(uuid,uuid)'::regprocedure,'e9113b2120c93573aaf4da25ce6c119abbe3404759f94dacac7f09f35a66257b','amendment_assertion_semantics_invalid'),
    ('private.check_amendment_event_commit()'::regprocedure,'97f98af40e7adec8edb216ecb270d0e726857d6ccfe058fed390fa24299526ec','amendment_deferred_assertion_semantics_invalid')
  ) v(function_oid,expected_fingerprint,failure_code) loop
    select encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') into actual_fingerprint
      from pg_catalog.pg_proc p where p.oid=spec.function_oid::oid;
    if actual_fingerprint is distinct from spec.expected_fingerprint then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail=spec.failure_code||':'||coalesce(actual_fingerprint,'missing');
    end if;
  end loop;
  if encode(extensions.digest(pg_catalog.pg_get_functiondef('private.guard_sale_amendment_child_write()'::regprocedure),'sha256'),'hex')
      <> 'c65a2898944eee1b5493771f1570efcf48270319b9855fbf6cf4a3d1c302ee6b' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_child_guard_semantics_invalid';
  end if;
  if encode(extensions.digest(pg_catalog.pg_get_functiondef('private.reject_sale_amendment_truncate()'::regprocedure),'sha256'),'hex')
      <> '36a525ce3d20ce99500b37c1d0c8f3d18468fc47332112c4af3dcd8260e70b1b' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_truncate_guard_semantics_invalid';
  end if;
  if encode(extensions.digest(pg_catalog.pg_get_functiondef('private.effective_sale_tenders(uuid,uuid)'::regprocedure),'sha256'),'hex')
      <> '1d1c7aeef06f240a50d4d292b321637877ca996eeb86e3bfa38767c2bb9a73c8' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='effective_tender_semantics_invalid';
  end if;
  if encode(extensions.digest(pg_catalog.pg_get_functiondef('private.effective_sale_lines(uuid,uuid)'::regprocedure),'sha256'),'hex')
      <> 'c6d0dafb9e9f53fceb91429842981d7188cc681a91f1469edc72fa737ae17a26' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='effective_line_semantics_invalid';
  end if;
  if not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.sale_amendments'::regclass and c.contype='u' and c.conname='sale_amendments_shop_id_sale_id_seq_key')
     or not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.sale_amendments'::regclass and c.contype='f' and c.conname='sale_amendments_original_sale_fkey')
     or not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.sale_amendments'::regclass and c.contype='f' and c.conname='sale_amendments_operation_fkey') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_ledger_binding_invalid';
  end if;
  if (select count(*) from pg_catalog.pg_constraint c where (c.conname in (
       'sale_amendments_original_sale_fkey','sale_amendments_operation_fkey','sale_amendments_event_session_fkey') and c.conrelid='public.sale_amendments'::regclass)
       or (c.conname in ('sale_amendment_lines_event_fkey','sale_amendment_lines_original_fkey') and c.conrelid='public.sale_amendment_lines'::regclass)
       or (c.conname='sale_amendment_tenders_event_fkey' and c.conrelid='public.sale_amendment_tenders'::regclass)) <> 6
     or exists(select 1 from pg_catalog.pg_constraint c where c.conname in (
       'sale_amendments_original_sale_fkey','sale_amendments_operation_fkey') and c.conrelid='public.sale_amendments'::regclass
       and (not c.convalidated or cardinality(c.conkey)<>5 or cardinality(c.confkey)<>5))
     or exists(select 1 from pg_catalog.pg_constraint c where c.conname='sale_amendments_event_session_fkey'
       and c.conrelid='public.sale_amendments'::regclass and (not c.convalidated or cardinality(c.conkey)<>2 or cardinality(c.confkey)<>2))
     or exists(select 1 from pg_catalog.pg_constraint c where c.conname in ('sale_amendment_lines_event_fkey','sale_amendment_tenders_event_fkey')
       and c.conrelid in ('public.sale_amendment_lines'::regclass,'public.sale_amendment_tenders'::regclass)
       and (not c.convalidated or cardinality(c.conkey)<>3 or cardinality(c.confkey)<>3))
     or exists(select 1 from pg_catalog.pg_constraint c where c.conname='sale_amendment_lines_original_fkey'
       and c.conrelid='public.sale_amendment_lines'::regclass and (not c.convalidated or cardinality(c.conkey)<>2 or cardinality(c.confkey)<>2)) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_composite_binding_invalid';
  end if;
  if has_table_privilege('authenticated','public.sale_amendments','INSERT') or has_table_privilege('service_role','public.sale_amendments','INSERT')
    or has_table_privilege('authenticated','public.sale_amendment_lines','INSERT') or has_table_privilege('service_role','public.sale_amendment_lines','INSERT')
    or has_table_privilege('authenticated','public.sale_amendment_tenders','INSERT') or has_table_privilege('service_role','public.sale_amendment_tenders','INSERT') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_direct_insert_authority_present';
  end if;
  if exists(select 1 from unnest(array['public.sale_amendments'::regclass,'public.sale_amendment_lines'::regclass,'public.sale_amendment_tenders'::regclass]) r(relid)
      cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p(privilege)
      where has_table_privilege('anon',r.relid,p.privilege))
    or exists(select 1 from unnest(array['public.sale_amendments'::regclass,'public.sale_amendment_lines'::regclass,'public.sale_amendment_tenders'::regclass]) r(relid)
      cross join unnest(array['UPDATE','DELETE','TRUNCATE']) p(privilege)
      where has_table_privilege('authenticated',r.relid,p.privilege) or has_table_privilege('service_role',r.relid,p.privilege)) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='amendment_mutation_or_anon_authority_present';
  end if;
end;
$function$;
revoke all on function private.assert_amendment_ledger_semantics() from public,anon,authenticated,service_role;

create function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path = '' as $function$
begin
  perform private.assert_closing_regime_capabilities_sprint13a();
  perform private.assert_amendment_ledger_semantics();
end;
$function$;
revoke all on function private.assert_closing_regime_capabilities_sprint13a() from public,anon,authenticated,service_role;
grant execute on function private.assert_closing_regime_capabilities() to service_role;

commit;
