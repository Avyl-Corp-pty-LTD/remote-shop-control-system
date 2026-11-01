begin;

-- Additive operating categories. Purchase payment remains non-operating.
do $category_extension$
declare existing_check text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into existing_check
  from pg_catalog.pg_constraint c
  where c.conrelid='public.expense_categories'::regclass and c.conname='expense_categories_code_check';
  if existing_check is distinct from
    'CHECK ((code = ANY (ARRAY[''purchase_payment''::text, ''purchase_transport''::text, ''utilities''::text, ''repairs_maintenance''::text, ''supplies''::text, ''bank_charges''::text, ''other''::text])))' then
    raise exception 'sprint_3b_expense_category_precondition_failed' using errcode='P0001',detail=coalesce(existing_check,'missing');
  end if;
  alter table public.expense_categories drop constraint expense_categories_code_check;
  alter table public.expense_categories add constraint expense_categories_code_check
    check (code in ('purchase_payment','purchase_transport','utilities','repairs_maintenance','supplies','bank_charges','other',
      'rent','wages','security','communications'));
  alter table public.expense_categories disable trigger expense_categories_immutable;
  insert into public.expense_categories(code,label,is_operating_expense,requires_purchase) values
    ('rent','Rent',true,false),('wages','Wages',true,false),('security','Security',true,false),('communications','Communications',true,false);
  alter table public.expense_categories enable trigger expense_categories_immutable;
  if (select count(*) from public.expense_categories where code in ('rent','wages','security','communications')
      and is_operating_expense and not requires_purchase)<>4
     or not exists(select 1 from public.expense_categories where code='purchase_transport' and is_operating_expense and not requires_purchase)
     or not exists(select 1 from public.expense_categories where code='purchase_payment' and not is_operating_expense and requires_purchase) then
    raise exception 'sprint_3b_expense_category_postcondition_failed' using errcode='P0001';
  end if;
end
$category_extension$;

-- CC22: preserve the canonical operation writer. Worker v2 remains ACTIVE-only;
-- only Owner non-till operations may pass the counted-session guard in CLOSING.
do $cc22$
declare source text; old_guard text; new_guard text; changed integer;
  owner_before oid; security_before boolean; config_before text[]; acl_before aclitem[];
  owner_after oid; security_after boolean; config_after text[]; acl_after aclitem[];
begin
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into owner_before,security_before,config_before,acl_before
    from pg_catalog.pg_proc p where p.oid='public.expense_record(jsonb)'::regprocedure;
  if not found or not security_before or config_before is distinct from array['search_path=""']::text[] then
    raise exception 'sprint_3b_expense_writer_precondition_failed' using errcode='P0001';
  end if;
  source:=pg_catalog.pg_get_functiondef('public.expense_record(jsonb)'::regprocedure);
  old_guard:=$old$if s.state='closing' and exists(select 1 from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.session_id=sid and h.to_state='closing')) then$old$;
  new_guard:=$new$if source='till_cash' and s.state='closing' and exists(select 1 from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.session_id=sid and h.to_state='closing')) then$new$;
  changed:=pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_guard,''));
  if changed<>pg_catalog.length(old_guard) then
    raise exception 'sprint_3b_cc22_anchor_missing_or_ambiguous' using errcode='P0001';
  end if;
  execute pg_catalog.replace(source,old_guard,new_guard);
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into owner_after,security_after,config_after,acl_after
    from pg_catalog.pg_proc p where p.oid='public.expense_record(jsonb)'::regprocedure;
  if owner_after is distinct from owner_before or security_after is distinct from security_before
     or config_after is distinct from config_before or acl_after is distinct from acl_before
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.expense_record(jsonb)'::regprocedure),
        'if source=''till_cash'' and s.state=''closing'' and exists')=0 then
    raise exception 'sprint_3b_cc22_postcondition_failed' using errcode='P0001';
  end if;
end
$cc22$;

create function public.owner_record_operating_expense_v1(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare parsed jsonb; shop uuid; actor uuid; category text; payload jsonb; membership_role public.shop_role;
begin
  actor:=auth.uid();
  if coalesce(auth.role(),'')<>'authenticated' or actor is null or jsonb_typeof(p_envelope)<>'object'
    or p_envelope->>'operationType'<>'expense.record' or p_envelope->>'payloadVersion'<>'1' then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  parsed:=private.parse_operation_envelope(p_envelope);
  shop:=(parsed->>'shop_id')::uuid;
  payload:=parsed->'payload';
  category:=payload->>'categoryCode';
  select m.role into membership_role from public.shop_memberships m
    where m.shop_id=shop and m.user_id=actor and m.revoked_at is null for share;
  if not found or membership_role<>'owner'::public.shop_role then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if payload ? 'purchaseId' or not exists(select 1 from public.expense_categories c
    where c.code=category and c.is_operating_expense and not c.requires_purchase) then
    raise exception 'unsupported_operating_expense_category' using errcode='22023';
  end if;
  return public.expense_record(p_envelope);
end
$function$;
revoke all on function public.owner_record_operating_expense_v1(jsonb) from public,anon,service_role;
grant execute on function public.owner_record_operating_expense_v1(jsonb) to authenticated;

do $owner_expense_contract$
begin
  if (select count(*) from public.expense_categories where code in ('rent','wages','security','communications')
      and is_operating_expense and not requires_purchase)<>4
    or has_function_privilege('anon','public.owner_record_operating_expense_v1(jsonb)','execute')
    or has_function_privilege('service_role','public.owner_record_operating_expense_v1(jsonb)','execute')
    or not has_function_privilege('authenticated','public.owner_record_operating_expense_v1(jsonb)','execute')
    or not (select p.prosecdef and p.proconfig @> array['search_path=""']::text[]
      from pg_catalog.pg_proc p where p.oid='public.owner_record_operating_expense_v1(jsonb)'::regprocedure) then
    raise exception 'sprint_3b_owner_expense_contract_invalid' using errcode='P0001';
  end if;
end
$owner_expense_contract$;

commit;
