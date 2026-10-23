begin;

-- Existing movements are deliberately left without an invented sequence.
create sequence private.inventory_movement_ledger_seq as bigint start with 1;
revoke all on sequence private.inventory_movement_ledger_seq from public, anon, authenticated, service_role;

alter table public.inventory_movements
  add column ledger_seq bigint,
  add column ledger_seq_basis text not null default 'legacy_unsequenced';
alter table public.inventory_movements
  alter column ledger_seq_basis set default 'recorded',
  add constraint inventory_movements_ledger_sequence_pair_ck
    check (ledger_seq_basis in ('recorded','legacy_unsequenced') and
      ((ledger_seq_basis='recorded' and ledger_seq is not null and ledger_seq > 0) or
       (ledger_seq_basis='legacy_unsequenced' and ledger_seq is null)));
create unique index inventory_movements_ledger_seq_uidx
  on public.inventory_movements(ledger_seq) where ledger_seq is not null;

create function private.assign_inventory_movement_ledger_seq()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op <> 'INSERT' then raise exception 'inventory movements are immutable' using errcode='23514'; end if;
  new.ledger_seq:=nextval('private.inventory_movement_ledger_seq'::regclass);
  new.ledger_seq_basis:='recorded';
  return new;
end;
$function$;
revoke all on function private.assign_inventory_movement_ledger_seq() from public,anon,authenticated,service_role;
create trigger inventory_movements_ledger_sequence
  before insert on public.inventory_movements
  for each row execute function private.assign_inventory_movement_ledger_seq();

-- Historical counts remain explicitly unrecorded. Canonical count submission
-- reaches this trigger only after it owns the session and sorted product locks.
alter table public.stock_counts
  add column inventory_ledger_watermark bigint,
  add column inventory_watermark_basis text not null default 'legacy_unrecorded';
alter table public.stock_counts
  add constraint stock_counts_inventory_watermark_pair_ck
    check (inventory_watermark_basis in ('recorded','legacy_unrecorded') and
      ((inventory_watermark_basis='recorded' and inventory_ledger_watermark is not null and inventory_ledger_watermark >= 0) or
       (inventory_watermark_basis='legacy_unrecorded' and inventory_ledger_watermark is null)));

create function private.capture_stock_count_inventory_watermark()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.stock_count_write',true) is distinct from 'trusted' then
    raise exception 'stock count watermark requires canonical count submission' using errcode='42501';
  end if;
  select coalesce(max(m.ledger_seq),0) into new.inventory_ledger_watermark
    from public.inventory_movements m where m.shop_id=new.shop_id;
  new.inventory_watermark_basis:='recorded';
  return new;
end;
$function$;
revoke all on function private.capture_stock_count_inventory_watermark() from public,anon,authenticated,service_role;
create trigger stock_counts_watermark_capture
  before insert on public.stock_counts
  for each row execute function private.capture_stock_count_inventory_watermark();

-- Extend the existing activation CHECK manifest without replacing or
-- renumbering its CK1–CK23 contract.
alter function private.assert_required_check_semantics() rename to assert_required_check_semantics_sprint12;
create function private.assert_required_check_semantics()
returns void language plpgsql security definer set search_path = '' as $function$
declare
  spec record;
  function_spec record;
  actual_function_fingerprint text;
  actual_function_metadata_valid boolean;
  ref_expr text;
  ref_cols text[];
  actual_count integer;
  manifest record;
  column_not_null boolean;
  ck24_entries integer:=0;
begin
  perform private.assert_required_check_semantics_sprint12();
  for spec in select * from (values
    ('CK24','public.stock_counts'::regclass,
     'inventory_watermark_basis IN (''recorded'',''legacy_unrecorded'') AND ((inventory_watermark_basis = ''recorded'' AND inventory_ledger_watermark IS NOT NULL AND inventory_ledger_watermark >= 0) OR (inventory_watermark_basis = ''legacy_unrecorded'' AND inventory_ledger_watermark IS NULL))'),
    ('INV1','public.inventory_movements'::regclass,
     'ledger_seq_basis IN (''recorded'',''legacy_unsequenced'') AND ((ledger_seq_basis = ''recorded'' AND ledger_seq IS NOT NULL AND ledger_seq > 0) OR (ledger_seq_basis = ''legacy_unsequenced'' AND ledger_seq IS NULL))')
  ) v(check_id,table_name,source_expression) loop
    if spec.check_id='CK24' then ck24_entries:=ck24_entries+1; end if;
    execute 'drop table if exists pg_temp.sprint13_inventory_check_ref';
    execute format('create temp table pg_temp.sprint13_inventory_check_ref (like %s) on commit drop',spec.table_name);
    execute format('alter table pg_temp.sprint13_inventory_check_ref add constraint sprint13_inventory_check_ref_ck check (%s)',spec.source_expression);
    select pg_catalog.pg_get_expr(c.conbin,c.conrelid),
      array(select a.attname::text from unnest(c.conkey) with ordinality k(attnum,n)
        join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum order by k.n)
      into ref_expr,ref_cols from pg_catalog.pg_constraint c
      where c.conrelid='pg_temp.sprint13_inventory_check_ref'::regclass and c.conname='sprint13_inventory_check_ref_ck';
    select count(*) into actual_count from pg_catalog.pg_constraint c
      where c.conrelid=spec.table_name and c.contype='c' and c.convalidated
        and pg_catalog.pg_get_expr(c.conbin,c.conrelid)=ref_expr
        and array(select a.attname::text from unnest(c.conkey) with ordinality k(attnum,n)
          join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum order by k.n)=ref_cols;
    execute 'drop table pg_temp.sprint13_inventory_check_ref';
    if actual_count=0 then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',
        detail=case when spec.check_id='CK24' then 'stock_evidence_check_missing:CK24' else 'inventory_ledger_provenance_check_missing:INV1' end;
    end if;
  end loop;
  if ck24_entries<>1 then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='check_manifest_incomplete:CK24';
  end if;

  -- These SHA-256 fingerprints cover the exact canonical pg_get_functiondef
  -- output. Any intentional function edit requires a forward migration that
  -- explicitly changes this frozen capability manifest.
  for function_spec in select * from (values
    ('private.assign_inventory_movement_ledger_seq()'::regprocedure,
      '3facdd4ead5fc669d2bd0fdac4aa3e8ec51a063446452cb72c70d560ffb2b45e',
      'inventory_sequence_semantics_invalid'),
    ('private.capture_stock_count_inventory_watermark()'::regprocedure,
      'cffadda776c2fcc0a3ebe0a3a660eafc441192569e522c13851770cf97d2d056',
      'inventory_watermark_capture_semantics_invalid')
  ) v(function_oid,expected_fingerprint,failure_code) loop
    select encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex'),
      p.pronamespace='private'::regnamespace
        and p.prokind='f'
        and p.pronargs=0
        and p.prorettype='trigger'::regtype
        and l.lanname='plpgsql'
        and pg_catalog.pg_get_userbyid(p.proowner)='postgres'
        and p.prosecdef
        and p.provolatile='v'
        and p.proconfig=array['search_path=""']::text[]
        and p.proacl=array['postgres=X/postgres'::aclitem]
      into actual_function_fingerprint,actual_function_metadata_valid
      from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid=p.prolang
      where p.oid=function_spec.function_oid;
    if not found or not actual_function_metadata_valid
      or actual_function_fingerprint<>function_spec.expected_fingerprint then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail=function_spec.failure_code;
    end if;
  end loop;

  if not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='inventory_movements_ledger_sequence'
      and t.tgenabled<>'D' and t.tgrelid='public.inventory_movements'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='stock_counts_watermark_capture'
      and t.tgenabled<>'D' and t.tgrelid='public.stock_counts'::regclass)
    or not exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='private' and c.relname='inventory_movement_ledger_seq' and c.relkind='S') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='inventory_ledger_generation_incomplete';
  end if;

  if (select count(*) from (values
      ('public.stock_counts'::regclass,'inventory_watermark_basis','RN','CK24'),
      ('public.stock_counts'::regclass,'inventory_ledger_watermark','IN','CK24'),
      ('public.inventory_movements'::regclass,'ledger_seq_basis','RN','INV1')
    ) required(table_name,column_name,nullability_class,check_ids)) <> 3 then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='check_manifest_incomplete:13.0A_nullability';
  end if;
  for manifest in select * from (values
      ('public.stock_counts'::regclass,'inventory_watermark_basis','RN','CK24'),
      ('public.stock_counts'::regclass,'inventory_ledger_watermark','IN','CK24'),
      ('public.inventory_movements'::regclass,'ledger_seq_basis','RN','INV1')
    ) v(table_name,column_name,nullability_class,check_ids) loop
    select a.attnotnull into column_not_null from pg_catalog.pg_attribute a
      where a.attrelid=manifest.table_name and a.attname=manifest.column_name and not a.attisdropped;
    if not found then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='check_manifest_incomplete:'||manifest.table_name||'.'||manifest.column_name;
    end if;
    if (manifest.nullability_class='RN' and not column_not_null)
      or (manifest.nullability_class='IN' and column_not_null) then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='inventory_watermark_nullability_invalid:'||manifest.table_name||'.'||manifest.column_name||' ('||manifest.check_ids||')';
    end if;
  end loop;
end;
$function$;

-- Keep the existing trigger manifest and extend it with the two real guards
-- protecting immutable provenance fields introduced by 13.0A.
alter function private.assert_closing_regime_capabilities() rename to assert_closing_regime_capabilities_sprint12;
create function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path = '' as $function$
declare spec record;
begin
  perform private.assert_closing_regime_capabilities_sprint12();
  for spec in select * from (values
    ('public.stock_counts'::regclass,'stock_counts_immutable','private.guard_stock_count_evidence()'::regprocedure,31),
    ('public.inventory_movements'::regclass,'inventory_movements_guard','private.guard_inventory_movement()'::regprocedure,31),
    ('public.inventory_movements'::regclass,'inventory_movements_ledger_sequence','private.assign_inventory_movement_ledger_seq()'::regprocedure,7),
    ('public.stock_counts'::regclass,'stock_counts_watermark_capture','private.capture_stock_count_inventory_watermark()'::regprocedure,7)
  ) v(relid,name,funcid,expected_type) loop
    if not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid=spec.relid
      and t.tgname=spec.name and t.tgenabled in ('O','A') and t.tgfoid=spec.funcid
      and t.tgtype=spec.expected_type and not t.tgisinternal) then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',
        detail='trigger_shape_invalid:'||spec.relid::text||'.'||spec.name;
    end if;
  end loop;
end;
$function$;
revoke all on function private.assert_required_check_semantics_sprint12(),private.assert_required_check_semantics()
  from public,anon,authenticated,service_role;
revoke all on function private.assert_closing_regime_capabilities_sprint12(),private.assert_closing_regime_capabilities()
  from public,anon,authenticated,service_role;

commit;
