begin;
do $worker_attempt$
declare source text; old_pin text; new_pin text; capabilities text;
begin
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_attempt_start(jsonb)'::regprocedure);
  if position('parent.policy_version is not null and m.role=''worker''' in source)>0 then
    null;
  else
    source:=replace(source,
      'select exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=parent.authorized_by and m.role=''owner'' and m.revoked_at is null for share) into authorizer_active;',
      'select exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=parent.authorized_by and m.revoked_at is null and (m.role=''owner'' or (parent.authorized_role=''worker'' and parent.policy_version is not null and m.role=''worker'')) for share) into authorizer_active;');
    if position('parent.policy_version is not null and m.role=''worker''' in source)=0 then
      raise exception 'worker_refund_attempt_authority_patch_incomplete'; end if;
    execute source;
  end if;
  new_pin:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.sale_refund_attempt_start(jsonb)'::regprocedure),'sha256'),'hex');
  old_pin:='3d696d1225cb8be3350d4a5eedc12971082c01b25ad4bc2cd05b297a1794c65f';
  capabilities:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  if position(old_pin in capabilities)>0 then
    capabilities:=replace(capabilities,old_pin,new_pin);
    execute capabilities;
  end if;
  if position(new_pin in pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure))=0 then
    raise exception 'worker_refund_attempt_capability_repin_failed'; end if;
end
$worker_attempt$;
select private.assert_sprint13_2b_capabilities();
commit;
