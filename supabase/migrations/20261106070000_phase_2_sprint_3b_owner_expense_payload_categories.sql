begin;

-- The canonical expense validators predate the approved Owner-only operating
-- categories. Extend only their category allowlists; expense_record remains
-- the sole writer and Worker-specific policy remains enforced separately.
do $owner_category_payloads$
declare
  target regprocedure;
  source text;
  old_fragment text;
  new_fragment text;
  replaced text;
  owner_before oid;
  security_before boolean;
  config_before text[];
  acl_before aclitem[];
begin
  foreach target in array array[
    'private.cash_payload_valid(jsonb,text)'::regprocedure,
    'private.expense_payload_v2_valid(jsonb)'::regprocedure
  ] loop
    select p.proowner,p.prosecdef,p.proconfig,p.proacl
      into owner_before,security_before,config_before,acl_before
    from pg_catalog.pg_proc p where p.oid=target;
    if not found then
      raise exception 'sprint_3b_expense_payload_validator_missing' using errcode='P0001';
    end if;

    source:=pg_catalog.pg_get_functiondef(target);
    if target='private.cash_payload_valid(jsonb,text)'::regprocedure then
      old_fragment:=$old$p->>'categoryCode' not in ('purchase_payment','purchase_transport','utilities','repairs_maintenance','supplies','bank_charges','other')$old$;
      new_fragment:=$new$p->>'categoryCode' not in ('purchase_payment','purchase_transport','utilities','repairs_maintenance','supplies','bank_charges','other','rent','wages','security','communications')$new$;
    else
      old_fragment:=$old$p->>'categoryCode' not in ('purchase_transport', 'utilities', 'repairs_maintenance', 'supplies', 'bank_charges', 'other')$old$;
      new_fragment:=$new$p->>'categoryCode' not in ('purchase_transport', 'utilities', 'repairs_maintenance', 'supplies', 'bank_charges', 'other', 'rent', 'wages', 'security', 'communications')$new$;
    end if;
    if pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_fragment,''))<>pg_catalog.length(old_fragment) then
      raise exception 'sprint_3b_expense_payload_anchor_missing_or_ambiguous'
        using errcode='P0001',detail=target::text;
    end if;
    replaced:=pg_catalog.replace(source,old_fragment,new_fragment);
    execute replaced;

    if (select p.proowner is distinct from owner_before
        or p.prosecdef is distinct from security_before
        or p.proconfig is distinct from config_before
        or p.proacl is distinct from acl_before
        from pg_catalog.pg_proc p where p.oid=target) then
      raise exception 'sprint_3b_expense_payload_validator_security_changed'
        using errcode='P0001',detail=target::text;
    end if;
  end loop;

  if not private.cash_payload_valid(
       jsonb_build_object('expenseId','99300000-0000-4000-8000-000000000001',
         'categoryCode','rent','description','Monthly rent','amountCents','1','paymentSource','non_till'),
       'expense.record')
     or not private.expense_payload_v2_valid(
       jsonb_build_object('expenseId','99300000-0000-4000-8000-000000000002',
         'categoryCode','communications','description','Internet service','amountCents','1','paymentSource','non_till')) then
    raise exception 'sprint_3b_owner_category_validator_postcondition_failed' using errcode='P0001';
  end if;
end
$owner_category_payloads$;

commit;
