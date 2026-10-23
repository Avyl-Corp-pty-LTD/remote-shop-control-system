begin;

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
    when p_operation_type in ('cash.count','stock.count_submit','stock.reconciliation_decide','purchase.record','inventory.opening_balance',
      'sale.refund.authorize','sale.refund.attempt_report','sale.refund.finalize','sale.refund.cancel',
      'resolution.verify','resolution.acknowledge','resolution.withdraw','recovery.claim_submit') then 'NO_EXTERNAL_EFFECT'
    when p_operation_type='sale.refund.attempt_start' then case
      when payload->>'method'='card' then 'POSSIBLE_EXTERNAL_PAYMENT'
      when payload->>'method'='cash' then 'POSSIBLE_CASH_CUSTODY'
      else 'UNKNOWN_EFFECT' end
    else 'UNKNOWN_EFFECT' end from effects
$function$;
revoke all on function private.owner_operation_effect_risk(uuid,uuid,text) from public,anon,authenticated,service_role;

commit;
