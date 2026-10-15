begin;

update public.operation_types set max_payload_version=2 where code='cash.count';

create function private.assert_exact_attempt_bindings()
returns void language plpgsql security definer set search_path = '' as $function$
declare spec record; c record; child_cols text[]; parent_cols text[]; parent_key boolean; fk_count integer; index_row record; ref_predicate text;
  group_name text; detail_code text;
begin
  for spec in select * from (values
    ('C1','cash_evidence_exact_attempt_unbound','public.cash_counts'::regclass,array['shop_session_id','shop_id','closing_attempt_seq','closing_state']::text[],'public.shop_session_state_history'::regclass,array['session_id','shop_id','seq','to_state']::text[]),
    ('C2','cash_evidence_exact_attempt_unbound','public.cash_counts'::regclass,array['shop_id','operation_id','shop_session_id','actor_user_id']::text[],'public.operations'::regclass,array['shop_id','operation_id','shop_session_id','actor_user_id']::text[]),
    ('C3','cash_evidence_exact_attempt_unbound','public.cash_counts'::regclass,array['shop_id','shop_session_id','closing_attempt_seq','blind_context_id']::text[],'public.closing_attempt_contexts'::regclass,array['shop_id','session_id','closing_attempt_seq','context_id']::text[]),
    ('S1','stock_evidence_exact_attempt_unbound','public.stock_counts'::regclass,array['closing_history_id','shop_session_id','shop_id','closing_attempt_seq','closing_to_state']::text[],'public.shop_session_state_history'::regclass,array['id','session_id','shop_id','seq','to_state']::text[]),
    ('S2','stock_evidence_exact_attempt_unbound','public.stock_counts'::regclass,array['shop_id','operation_id','shop_session_id','actor_user_id']::text[],'public.operations'::regclass,array['shop_id','operation_id','shop_session_id','actor_user_id']::text[]),
    ('S3','stock_evidence_exact_attempt_unbound','public.stock_counts'::regclass,array['shop_session_id','shop_id']::text[],'public.shop_sessions'::regclass,array['id','shop_id']::text[]),
    ('S4','stock_evidence_exact_attempt_unbound','public.stock_count_lines'::regclass,array['shop_id','count_id']::text[],'public.stock_counts'::regclass,array['shop_id','id']::text[]),
    ('S5','stock_evidence_exact_attempt_unbound','public.stock_count_scope_exclusions'::regclass,array['shop_id','count_id']::text[],'public.stock_counts'::regclass,array['shop_id','id']::text[]),
    ('X1','close_evidence_exact_attempt_unbound','public.shop_session_closes'::regclass,array['session_id','shop_id','closing_attempt_seq','closing_to_state']::text[],'public.shop_session_state_history'::regclass,array['session_id','shop_id','seq','to_state']::text[]),
    ('X2','close_evidence_exact_attempt_unbound','public.shop_session_closes'::regclass,array['session_id','shop_id','closed_history_seq','closed_to_state']::text[],'public.shop_session_state_history'::regclass,array['session_id','shop_id','seq','to_state']::text[]),
    ('X3','close_evidence_exact_attempt_unbound','public.shop_session_closes'::regclass,array['shop_id','cash_count_id','session_id','closing_attempt_seq']::text[],'public.cash_counts'::regclass,array['shop_id','id','shop_session_id','closing_attempt_seq']::text[]),
    ('X4','close_evidence_exact_attempt_unbound','public.shop_session_closes'::regclass,array['shop_id','stock_count_id','session_id','closing_attempt_seq']::text[],'public.stock_counts'::regclass,array['shop_id','id','shop_session_id','closing_attempt_seq']::text[]),
    ('X5','close_evidence_exact_attempt_unbound','public.shop_session_closes'::regclass,array['session_id','shop_id']::text[],'public.shop_sessions'::regclass,array['id','shop_id']::text[]),
    ('X6','close_evidence_exact_attempt_unbound','public.shop_session_close_exceptions'::regclass,array['shop_id','close_id']::text[],'public.shop_session_closes'::regclass,array['shop_id','close_id']::text[]),
    ('X7','close_evidence_exact_attempt_unbound','public.shop_session_close_exception_items'::regclass,array['shop_id','close_id']::text[],'public.shop_session_close_exceptions'::regclass,array['shop_id','close_id']::text[])
  ) as v(id,detail_code,child_table,child_columns,parent_table,parent_columns) loop
    select count(*) into fk_count from pg_catalog.pg_constraint fk where fk.contype='f'
      and fk.conrelid=spec.child_table and fk.confrelid=spec.parent_table and fk.convalidated
      and fk.confdeltype in ('a','r') and fk.confupdtype in ('a','r') and fk.confmatchtype='s'
      and array(select a.attname::text from unnest(fk.conkey) with ordinality k(attnum,n)
        join pg_catalog.pg_attribute a on a.attrelid=fk.conrelid and a.attnum=k.attnum order by k.n)=spec.child_columns
      and array(select a.attname::text from unnest(fk.confkey) with ordinality k(attnum,n)
        join pg_catalog.pg_attribute a on a.attrelid=fk.confrelid and a.attnum=k.attnum order by k.n)=spec.parent_columns;
    if fk_count=0 then raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail=spec.detail_code||':'||spec.id; end if;
    select exists(select 1 from pg_catalog.pg_constraint uk where uk.contype in ('p','u') and uk.conrelid=spec.parent_table
      and array(select a.attname::text from unnest(uk.conkey) with ordinality k(attnum,n)
        join pg_catalog.pg_attribute a on a.attrelid=uk.conrelid and a.attnum=k.attnum order by k.n)=spec.parent_columns) into parent_key;
    if not parent_key then raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail=spec.detail_code||':parent_key_'||spec.id; end if;
  end loop;
  -- C5/S6 are parent-key capability rows, not foreign keys. C5 also requires
  -- the partial unique root-per-attempt index used to reject a second count.
  if not exists(select 1 from pg_catalog.pg_constraint u where u.contype in ('p','u') and u.conrelid='public.cash_counts'::regclass
    and array(select a.attname::text from unnest(u.conkey) with ordinality k(attnum,n) join pg_catalog.pg_attribute a on a.attrelid=u.conrelid and a.attnum=k.attnum order by k.n)=array['shop_id','id','shop_session_id','closing_attempt_seq']::text[])
    or not exists(select 1 from pg_catalog.pg_constraint u where u.contype in ('p','u') and u.conrelid='public.stock_counts'::regclass
    and array(select a.attname::text from unnest(u.conkey) with ordinality k(attnum,n) join pg_catalog.pg_attribute a on a.attrelid=u.conrelid and a.attnum=k.attnum order by k.n)=array['shop_id','id','shop_session_id','closing_attempt_seq']::text[])
    or not exists(select 1 from pg_catalog.pg_constraint u where u.contype in ('p','u') and u.conrelid='public.stock_counts'::regclass
    and array(select a.attname::text from unnest(u.conkey) with ordinality k(attnum,n) join pg_catalog.pg_attribute a on a.attrelid=u.conrelid and a.attnum=k.attnum order by k.n)=array['shop_id','shop_session_id','closing_attempt_seq']::text[]) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='cash_evidence_exact_attempt_unbound:C5';
  end if;
  execute 'drop table if exists pg_temp.f16_root_ref';
  execute 'create temp table pg_temp.f16_root_ref (like public.cash_counts) on commit drop';
  execute 'create unique index f16_root_ref_idx on pg_temp.f16_root_ref(shop_id,shop_session_id,closing_attempt_seq) where supersedes_count_id is null';
  select pg_get_expr(i.indpred,i.indrelid) into ref_predicate from pg_catalog.pg_index i join pg_catalog.pg_class index_class on index_class.oid=i.indexrelid where index_class.oid='pg_temp.f16_root_ref_idx'::regclass;
  select i.* into index_row from pg_catalog.pg_index i where i.indrelid='public.cash_counts'::regclass and i.indisunique and i.indisvalid and i.indisready
    and i.indnkeyatts=3 and array(select a.attname::text from unnest(i.indkey::smallint[]) with ordinality k(attnum,n) join pg_catalog.pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.attnum where k.n<=i.indnkeyatts order by k.n)=array['shop_id','shop_session_id','closing_attempt_seq']::text[]
    and pg_get_expr(i.indpred,i.indrelid)=ref_predicate;
  if not found then raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='cash_evidence_exact_attempt_unbound:C5_root_unique'; end if;
  execute 'drop table pg_temp.f16_root_ref';
  if exists(select 1 from (values
    ('public.cash_counts'::regclass,'shop_id'),('public.cash_counts'::regclass,'shop_session_id'),('public.cash_counts'::regclass,'closing_attempt_seq'),
    ('public.stock_counts'::regclass,'shop_id'),('public.stock_counts'::regclass,'shop_session_id'),('public.stock_counts'::regclass,'closing_attempt_seq'),
    ('public.shop_session_closes'::regclass,'shop_id'),('public.shop_session_closes'::regclass,'session_id'),('public.shop_session_closes'::regclass,'closing_attempt_seq')
  ) required(relid,attname) left join pg_catalog.pg_attribute a on a.attrelid=required.relid and a.attname=required.attname and not a.attisdropped
    where a.attnotnull is distinct from true) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_identity_nullable';
  end if;
end;
$function$;

create function private.assert_required_check_semantics()
returns void language plpgsql security definer set search_path = '' as $function$
declare spec record; ref_expr text; actual_expr text; ref_cols text[]; actual_cols text[]; found_match boolean; found_any boolean; c record; manifest record; null_ok boolean; group_name text;
begin
  for spec in select * from (values
    ('CK1','public.cash_counts'::regclass,'cash_evidence','closing_state = ''closing'''),
    ('CK2','public.cash_counts'::regclass,'cash_evidence','counted_cents >= 0'),
    ('CK3','public.cash_counts'::regclass,'cash_evidence','count_regime IN (1, 2)'),
    ('CK4','public.cash_counts'::regclass,'cash_evidence','count_regime = 1 OR (blind_context_id IS NOT NULL AND visibility_generation IS NOT NULL AND supersedes_count_id IS NULL AND actor_role IS NOT DISTINCT FROM ''worker''::public.shop_role)'),
    ('CK5','public.cash_counts'::regclass,'cash_evidence','basis_source IN (''opening_float'',''prior_count'',''carried_uncounted'',''none'') AND ((basis_source = ''none'') = (basis_cents IS NULL AND expected_cents IS NULL AND variance_cents IS NULL))'),
    ('CK6','public.cash_counts'::regclass,'cash_evidence','variance_cents IS NOT DISTINCT FROM (counted_cents::numeric - expected_cents::numeric) AND expected_cents IS NOT DISTINCT FROM (basis_cents::numeric + movement_net_cents::numeric)'),
    ('CK7','public.cash_counts'::regclass,'cash_evidence','num_nonnulls(policy_id, petty_cash_target_cents, retained_expected_cents, expected_deposit_cents) = 0 OR (num_nonnulls(policy_id, petty_cash_target_cents, retained_expected_cents, expected_deposit_cents) = 4 AND retained_expected_cents::numeric + expected_deposit_cents::numeric = counted_cents::numeric)'),
    ('CK8','public.stock_counts'::regclass,'stock_evidence','closing_to_state = ''closing'''),
    ('CK9','public.stock_counts'::regclass,'stock_evidence','closing_attempt_seq > 0'),
    ('CK10','public.stock_counts'::regclass,'stock_evidence','validity IN (''valid'',''invalidated'')'),
    ('CK11','public.shop_session_closes'::regclass,'close_evidence','closing_to_state = ''closing'''),
    ('CK12','public.shop_session_closes'::regclass,'close_evidence','closed_to_state = ''closed'''),
    ('CK13a','public.shop_session_closes'::regclass,'close_evidence','mode IN (''normal'',''exception'')'),
    ('CK13b','public.shop_session_closes'::regclass,'close_evidence','cash_status IN (''satisfied'',''missing_excepted'')'),
    ('CK13c','public.shop_session_closes'::regclass,'close_evidence','stock_status IN (''satisfied'',''grandfathered_exempt'',''missing_excepted'')'),
    ('CK14','public.shop_session_closes'::regclass,'close_evidence','mode <> ''normal'' OR (cash_status = ''satisfied'' AND stock_status IN (''satisfied'',''grandfathered_exempt''))'),
    ('CK15','public.shop_session_closes'::regclass,'close_evidence','mode <> ''exception'' OR (cash_status = ''missing_excepted'' OR stock_status = ''missing_excepted'')'),
    ('CK16a','public.shop_session_closes'::regclass,'close_evidence','(cash_status = ''satisfied'') = (cash_count_id IS NOT NULL)'),
    ('CK16b','public.shop_session_closes'::regclass,'close_evidence','(stock_status = ''satisfied'') = (stock_count_id IS NOT NULL)'),
    ('CK17','public.shop_session_closes'::regclass,'close_evidence','closing_attempt_seq > 0 AND closed_history_seq > closing_attempt_seq'),
    ('CK18','public.shop_session_close_exceptions'::regclass,'close_evidence','reason_code IN (''worker_unavailable'',''physical_count_unavailable'',''device_or_system_failure'',''unresolved_operation_recovery'',''operational_emergency'')'),
    ('CK19','public.shop_session_close_exceptions'::regclass,'close_evidence','(note IS NULL OR (length(note) BETWEEN 1 AND 200 AND note !~ ''[[:cntrl:]]'' AND note !~ ''[0-9]{13,}'')) AND authorizing_role = ''owner''::public.shop_role'),
    ('CK20','public.shop_session_close_exception_items'::regclass,'close_evidence','item_code IN (''cash_count_missing'',''stock_count_missing'')'),
    ('CK21','public.closing_regime_activation_gate'::regclass,'activation','id = true'),
    ('CK22','public.closing_regime_activations'::regclass,'activation','boundary_closing_attempt_seq IS NULL OR boundary_session_id IS NOT NULL'),
    ('CK23','public.cash_counts'::regclass,'cash_evidence','count_regime = 1 OR (device_attested_queued_count IS NOT NULL AND device_attested_leased_count IS NOT NULL AND device_attested_awaiting_dependencies_count IS NOT NULL AND device_attested_needs_attention_count IS NOT NULL AND device_attested_rejected_count IS NOT NULL AND device_attested_local_recovery_count IS NOT NULL AND local_unresolved_physical_count IS NOT NULL AND device_attested_queued_count BETWEEN 0 AND 10000 AND device_attested_leased_count BETWEEN 0 AND 10000 AND device_attested_awaiting_dependencies_count BETWEEN 0 AND 10000 AND device_attested_needs_attention_count BETWEEN 0 AND 10000 AND device_attested_rejected_count BETWEEN 0 AND 10000 AND device_attested_local_recovery_count BETWEEN 0 AND 10000 AND local_unresolved_physical_count = device_attested_needs_attention_count + device_attested_rejected_count + device_attested_local_recovery_count)')
  ) as v(check_id,child_table,group_name,source_expression) loop
    execute 'drop table if exists pg_temp.f16_ref';
    execute format('create temp table pg_temp.f16_ref (like %s) on commit drop',spec.child_table);
    execute format('alter table pg_temp.f16_ref add constraint f16_ref_chk check (%s)',spec.source_expression);
    select pg_get_expr(conbin,conrelid) into ref_expr from pg_catalog.pg_constraint where conrelid='pg_temp.f16_ref'::regclass and conname='f16_ref_chk';
    select array_agg(a.attname::text order by k.n) into ref_cols from pg_catalog.pg_constraint rc
      cross join lateral unnest(rc.conkey) with ordinality k(attnum,n)
      join pg_catalog.pg_attribute a on a.attrelid=rc.conrelid and a.attnum=k.attnum
      where rc.conrelid='pg_temp.f16_ref'::regclass and rc.conname='f16_ref_chk';
    if exists(select 1 from unnest(ref_cols) ref_column(name)
      where not exists(select 1 from (values
        ('cash_counts','closing_state','CK1'),('cash_counts','counted_cents','CK2'),('cash_counts','count_regime','CK3'),
        ('cash_counts','count_regime','CK4'),('cash_counts','blind_context_id','CK4'),('cash_counts','visibility_generation','CK4'),('cash_counts','supersedes_count_id','CK4'),('cash_counts','actor_role','CK4'),
        ('cash_counts','basis_source','CK5'),('cash_counts','basis_cents','CK5'),('cash_counts','expected_cents','CK5'),('cash_counts','variance_cents','CK5'),
        ('cash_counts','variance_cents','CK6'),('cash_counts','counted_cents','CK6'),('cash_counts','expected_cents','CK6'),('cash_counts','basis_cents','CK6'),('cash_counts','movement_net_cents','CK6'),
        ('cash_counts','count_regime','CK23'),('cash_counts','device_attested_queued_count','CK23'),('cash_counts','device_attested_leased_count','CK23'),('cash_counts','device_attested_awaiting_dependencies_count','CK23'),('cash_counts','device_attested_needs_attention_count','CK23'),('cash_counts','device_attested_rejected_count','CK23'),('cash_counts','device_attested_local_recovery_count','CK23'),('cash_counts','local_unresolved_physical_count','CK23'),
        ('cash_counts','policy_id','CK7'),('cash_counts','petty_cash_target_cents','CK7'),('cash_counts','retained_expected_cents','CK7'),('cash_counts','expected_deposit_cents','CK7'),('cash_counts','counted_cents','CK7'),
        ('stock_counts','closing_to_state','CK8'),('stock_counts','closing_attempt_seq','CK9'),('stock_counts','validity','CK10'),
        ('shop_session_closes','closing_to_state','CK11'),('shop_session_closes','closed_to_state','CK12'),('shop_session_closes','mode','CK13a'),('shop_session_closes','cash_status','CK13b'),('shop_session_closes','stock_status','CK13c'),
        ('shop_session_closes','mode','CK14'),('shop_session_closes','cash_status','CK14'),('shop_session_closes','stock_status','CK14'),('shop_session_closes','mode','CK15'),('shop_session_closes','cash_status','CK15'),('shop_session_closes','stock_status','CK15'),
        ('shop_session_closes','cash_status','CK16a'),('shop_session_closes','cash_count_id','CK16a'),('shop_session_closes','stock_status','CK16b'),('shop_session_closes','stock_count_id','CK16b'),('shop_session_closes','closing_attempt_seq','CK17'),('shop_session_closes','closed_history_seq','CK17'),
        ('shop_session_close_exceptions','reason_code','CK18'),('shop_session_close_exceptions','note','CK19'),('shop_session_close_exceptions','authorizing_role','CK19'),
        ('shop_session_close_exception_items','item_code','CK20'),('closing_regime_activation_gate','id','CK21'),('closing_regime_activations','boundary_closing_attempt_seq','CK22'),('closing_regime_activations','boundary_session_id','CK22')
      ) as manifest_row(table_name,column_name,check_id) where manifest_row.table_name=replace(spec.child_table::text,'public.','') and manifest_row.column_name=ref_column.name and manifest_row.check_id=spec.check_id)
    ) then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='check_manifest_incomplete:'||spec.check_id;
    end if;
    found_match:=false; found_any:=false;
    for c in select con.convalidated,pg_get_expr(con.conbin,con.conrelid) as expr,
      array(select a.attname::text from unnest(con.conkey) with ordinality k(attnum,n)
        join pg_catalog.pg_attribute a on a.attrelid=con.conrelid and a.attnum=k.attnum order by k.n) as cols
      from pg_catalog.pg_constraint con where con.contype='c' and con.conrelid=spec.child_table loop
      if c.cols=ref_cols then
        found_any:=true;
        if c.expr=ref_expr and c.convalidated then found_match:=true; end if;
      end if;
      if c.cols=ref_cols and c.expr=ref_expr and not c.convalidated then
        raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail=spec.group_name||'_check_unvalidated:'||spec.check_id;
      end if;
    end loop;
    execute 'drop table pg_temp.f16_ref';
    if not found_match then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail=spec.group_name||case when found_any then '_check_weakened:' else '_check_missing:' end||spec.check_id;
    end if;
  end loop;

  -- Frozen F16-1 nullability manifest. Every required CHECK-referenced column
  -- is explicitly RN or IN; runtime check text is never used to infer nullability.
  for manifest in select * from (values
    ('public.cash_counts'::regclass,'closing_state','RN','CK1'),('public.cash_counts'::regclass,'counted_cents','RN','CK2,CK6,CK7'),('public.cash_counts'::regclass,'count_regime','RN','CK3,CK4,CK23'),
    ('public.cash_counts'::regclass,'blind_context_id','IN','CK4'),('public.cash_counts'::regclass,'visibility_generation','IN','CK4'),('public.cash_counts'::regclass,'supersedes_count_id','IN','CK4'),('public.cash_counts'::regclass,'actor_role','IN','CK4'),
    ('public.cash_counts'::regclass,'basis_source','RN','CK5'),('public.cash_counts'::regclass,'basis_cents','IN','CK5,CK6'),('public.cash_counts'::regclass,'expected_cents','IN','CK5,CK6'),('public.cash_counts'::regclass,'variance_cents','IN','CK5,CK6'),('public.cash_counts'::regclass,'movement_net_cents','RN','CK6'),
    ('public.cash_counts'::regclass,'policy_id','IN','CK7'),('public.cash_counts'::regclass,'petty_cash_target_cents','IN','CK7'),('public.cash_counts'::regclass,'retained_expected_cents','IN','CK7'),('public.cash_counts'::regclass,'expected_deposit_cents','IN','CK7'),
    ('public.cash_counts'::regclass,'device_attested_queued_count','IN','CK23'),('public.cash_counts'::regclass,'device_attested_leased_count','IN','CK23'),('public.cash_counts'::regclass,'device_attested_awaiting_dependencies_count','IN','CK23'),('public.cash_counts'::regclass,'device_attested_needs_attention_count','IN','CK23'),('public.cash_counts'::regclass,'device_attested_rejected_count','IN','CK23'),('public.cash_counts'::regclass,'device_attested_local_recovery_count','IN','CK23'),('public.cash_counts'::regclass,'local_unresolved_physical_count','IN','CK23'),
    ('public.stock_counts'::regclass,'closing_to_state','RN','CK8'),('public.stock_counts'::regclass,'closing_attempt_seq','RN','CK9'),('public.stock_counts'::regclass,'validity','RN','CK10'),
    ('public.shop_session_closes'::regclass,'closing_to_state','RN','CK11'),('public.shop_session_closes'::regclass,'closed_to_state','RN','CK12'),('public.shop_session_closes'::regclass,'mode','RN','CK13,CK14,CK15'),('public.shop_session_closes'::regclass,'cash_status','RN','CK13,CK14,CK15,CK16'),('public.shop_session_closes'::regclass,'stock_status','RN','CK13,CK14,CK15,CK16'),('public.shop_session_closes'::regclass,'closing_attempt_seq','RN','CK17'),('public.shop_session_closes'::regclass,'closed_history_seq','RN','CK17'),('public.shop_session_closes'::regclass,'cash_count_id','IN','CK16'),('public.shop_session_closes'::regclass,'stock_count_id','IN','CK16'),
    ('public.shop_session_close_exceptions'::regclass,'reason_code','RN','CK18'),('public.shop_session_close_exceptions'::regclass,'note','IN','CK19'),('public.shop_session_close_exceptions'::regclass,'authorizing_role','RN','CK19'),('public.shop_session_close_exception_items'::regclass,'item_code','RN','CK20'),('public.closing_regime_activation_gate'::regclass,'id','RN','CK21'),('public.closing_regime_activations'::regclass,'boundary_closing_attempt_seq','IN','CK22'),('public.closing_regime_activations'::regclass,'boundary_session_id','IN','CK22')
  ) as v(table_name,column_name,nullability_class,check_ids) loop
    select a.attnotnull into null_ok from pg_catalog.pg_attribute a where a.attrelid=manifest.table_name and a.attname=manifest.column_name and not a.attisdropped;
    if not found then raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='check_manifest_incomplete:'||manifest.table_name||'.'||manifest.column_name; end if;
    if manifest.nullability_class='RN' and not null_ok then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='cash_evidence_required_column_nullable:'||manifest.table_name||'.'||manifest.column_name||' ('||manifest.check_ids||')';
    elsif manifest.nullability_class='IN' and null_ok then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='close_evidence_nullable_column_constrained:'||manifest.table_name||'.'||manifest.column_name||' ('||manifest.check_ids||')';
    end if;
  end loop;
end;
$function$;

create function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path = '' as $function$
begin
  perform private.assert_exact_attempt_bindings();
  perform private.assert_required_check_semantics();
  if not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='cash_movements_zz_custody_open' and t.tgenabled<>'D' and t.tgrelid='public.cash_movements'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='expenses_zz_custody_open' and t.tgenabled<>'D' and t.tgrelid='public.expenses'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='deposits_zz_custody_open' and t.tgenabled<>'D' and t.tgrelid='public.bank_deposits'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='cash_counts_guard' and t.tgenabled<>'D' and t.tgrelid='public.cash_counts'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='cash_counts_no_truncate' and t.tgenabled<>'D' and t.tgrelid='public.cash_counts'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='stock_count_lines_immutable' and t.tgenabled<>'D' and t.tgrelid='public.stock_count_lines'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='shop_session_history_guard' and t.tgenabled<>'D' and t.tgrelid='public.shop_session_state_history'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='stock_activation_choke' and t.tgenabled<>'D' and t.tgrelid='public.stock_count_regime_activations'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='closing_activation_choke' and t.tgenabled<>'D' and t.tgrelid='public.closing_regime_activations'::regclass) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='close_evidence_integrity_incomplete';
  end if;
  if not exists(select 1 from pg_catalog.pg_constraint c where c.conname='cash_counts_device_attestation_ck'
    and c.conrelid='public.cash_counts'::regclass and c.contype='c' and c.convalidated) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='device_attestation_integrity_incomplete';
  end if;
end;
$function$;

create function public.enable_closing_regime_activation(p_capability_version text,p_enabled_by uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare existing public.closing_regime_activation_gate;
begin
  if coalesce((select auth.role()),'')<>'service_role' then raise exception 'not_authorized' using errcode='42501'; end if;
  if p_capability_version is null or length(p_capability_version) not between 1 and 64
    or not exists(select 1 from public.shop_memberships m where m.user_id=p_enabled_by and m.role='owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  perform private.assert_closing_regime_capabilities();
  select * into existing from public.closing_regime_activation_gate where id;
  if found then return jsonb_build_object('enabled',true,'replayed',true,'enabledBy',existing.enabled_by,'enabledAt',existing.enabled_at,'capabilityVersion',existing.capability_version); end if;
  insert into public.closing_regime_activation_gate(id,enabled_by,capability_version) values(true,p_enabled_by,p_capability_version) returning * into existing;
  return jsonb_build_object('enabled',true,'replayed',false,'enabledBy',existing.enabled_by,'enabledAt',existing.enabled_at,'capabilityVersion',existing.capability_version);
end;
$function$;

create or replace function public.activate_stock_count_regime(p_shop_id uuid,p_activated_by uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare session_row public.shop_sessions; boundary_seq integer; closing_attempt integer; new_row public.closing_regime_activations;
begin
  if coalesce((select auth.role()),'')<>'service_role' then raise exception 'not_authorized' using errcode='42501'; end if;
  if not exists(select 1 from public.closing_regime_activation_gate where id) then raise exception 'closing_regime_activation_not_enabled' using errcode='P0001'; end if;
  perform private.assert_closing_regime_capabilities();
  perform 1 from public.shops s where s.id=p_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  if not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=p_activated_by and m.role='owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  select * into new_row from public.closing_regime_activations a where a.shop_id=p_shop_id;
  if found then return jsonb_build_object('activated',true,'replayed',true,'closingRegime',true); end if;
  select s.* into session_row from public.shop_sessions s where s.shop_id=p_shop_id and s.state<>'closed' for update;
  if found then
    select h.seq into boundary_seq from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=session_row.id order by h.seq desc limit 1;
    if session_row.state='closing' then closing_attempt:=boundary_seq; end if;
  else
    boundary_seq:=null;
  end if;
  -- Path A has no 11.4b activation history to preserve, so establish the stock
  -- boundary from this same locked snapshot. Path B keeps its historical row
  -- untouched and receives only the separate 11.5 row below.
  if not exists(select 1 from public.stock_count_regime_activations a where a.shop_id=p_shop_id) then
    perform set_config('avyl.closing_regime_activation','trusted',true);
    perform set_config('avyl.stock_count_write','trusted',true);
    insert into public.stock_count_regime_activations(shop_id,boundary_session_id,boundary_history_seq,activated_by)
    values(p_shop_id,session_row.id,boundary_seq,p_activated_by);
    perform set_config('avyl.stock_count_write','',true);
  end if;
  perform set_config('avyl.closing_regime_activation','trusted',true);
  insert into public.closing_regime_activations(shop_id,boundary_session_id,boundary_closing_attempt_seq,boundary_history_seq,activated_by,capability_version)
  values(p_shop_id,session_row.id,closing_attempt,boundary_seq,p_activated_by,(select g.capability_version from public.closing_regime_activation_gate g where g.id));
  perform set_config('avyl.closing_regime_activation','',true);
  return jsonb_build_object('activated',true,'replayed',false,'closingRegime',true,'boundarySessionId',session_row.id,'boundaryClosingAttemptSeq',closing_attempt);
end;
$function$;

revoke all on function private.assert_exact_attempt_bindings(),private.assert_required_check_semantics(),private.assert_closing_regime_capabilities() from public,anon,authenticated,service_role;
revoke all on function public.enable_closing_regime_activation(text,uuid),public.activate_stock_count_regime(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.enable_closing_regime_activation(text,uuid),public.activate_stock_count_regime(uuid,uuid) to service_role;

commit;
