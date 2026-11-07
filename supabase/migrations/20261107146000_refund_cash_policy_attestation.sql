begin;

insert into private.refund_consumer_registry(consumer_signature,classification)
values ('private.check_owner_refund_cash_capacity(uuid,uuid,numeric)','canonical_writer')
on conflict(consumer_signature) do update set classification=excluded.classification;

-- The legacy setter remains callable for existing Owner clients, but cannot
-- enable cash reimbursement of card-funded sales without the new explicit
-- Owner declaration in v2.
do $policy_attestation$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_set_refund_policy_v1(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer)'::regprocedure);
  source:=replace(source,
    'or p_require_return is null or p_allow_card_funded_cash is null',
    'or p_require_return is null or p_allow_card_funded_cash is null or p_allow_card_funded_cash');
  if position('or p_allow_card_funded_cash' in source)=0 then raise exception 'legacy_policy_attestation_guard_missing'; end if;
  execute source;

  source:=pg_catalog.pg_get_functiondef('public.owner_set_refund_policy_v1(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer)'::regprocedure);
  source:=replace(source,
    'CREATE OR REPLACE FUNCTION public.owner_set_refund_policy_v1(p_shop_id uuid, p_return_window_days integer, p_worker_per_refund_cents text, p_worker_daily_cents text, p_shop_daily_cents text, p_allowed_reasons text[], p_allowed_conditions text[], p_require_return boolean, p_allow_card_funded_cash boolean, p_owner_approval_reasons text[], p_blocked_reasons text[], p_repeat_refund_threshold integer)',
    'CREATE OR REPLACE FUNCTION public.owner_set_refund_policy_v2(p_shop_id uuid, p_return_window_days integer, p_worker_per_refund_cents text, p_worker_daily_cents text, p_shop_daily_cents text, p_allowed_reasons text[], p_allowed_conditions text[], p_require_return boolean, p_allow_card_funded_cash boolean, p_owner_approval_reasons text[], p_blocked_reasons text[], p_repeat_refund_threshold integer, p_card_rules_confirmed boolean)');
  source:=replace(source,
    'or p_require_return is null or p_allow_card_funded_cash is null or p_allow_card_funded_cash',
    'or p_require_return is null or p_allow_card_funded_cash is null
    or (p_allow_card_funded_cash and p_card_rules_confirmed is distinct from true)');
  if position('owner_set_refund_policy_v2' in source)=0
    or position('p_card_rules_confirmed is distinct from true' in source)=0 then
    raise exception 'policy_v2_attestation_patch_incomplete';
  end if;
  execute source;
end
$policy_attestation$;

revoke all on function public.owner_set_refund_policy_v2(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer,boolean) from public,anon,service_role;
grant execute on function public.owner_set_refund_policy_v2(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer,boolean) to authenticated;

select private.assert_refund_consumer_registry();
commit;
