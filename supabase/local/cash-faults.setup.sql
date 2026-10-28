begin;

drop index if exists public.cash_fault_opening_float_synthetic_unique;
drop index if exists public.cash_fault_policy_synthetic_unique;
drop function if exists public.cash_set_policy_with_local_fault(uuid,uuid,bigint,smallint[]);

create or replace function private.cash_local_fault() returns trigger
language plpgsql security definer set search_path='' as $function$
declare selector text:=current_setting('avyl.test_cash_fault',true); row_data jsonb:=to_jsonb(new);
begin
 if selector='after_expense' and tg_table_name='expenses' then raise exception 'local cash fault after expense' using errcode='P0001'; end if;
 if selector='after_sale_payment' and tg_table_name='sale_payments' then raise exception 'local cash fault after sale payment' using errcode='P0001'; end if;
 if selector='after_inventory_movement' and tg_table_name='inventory_movements' then raise exception 'local cash fault after inventory movement' using errcode='P0001'; end if;
 if selector='unknown_unique' and tg_table_name in ('sale_payments','expenses','bank_deposits','cash_counts') then
   raise unique_violation using message='synthetic unmapped cash unique failure', constraint='cash_fault_synthetic_unique';
 end if;
 if selector='unknown_config_policy_unique' and tg_table_name='cash_policies' then
   raise unique_violation using message='synthetic unmapped policy unique failure', constraint='cash_fault_synthetic_policy_unique';
 end if;
 if selector='unknown_config_float_unique' and tg_table_name='cash_opening_floats' then
   raise unique_violation using message='synthetic unmapped opening-float unique failure', constraint='cash_fault_synthetic_float_unique';
 end if;
 if selector='after_deposit' and tg_table_name='bank_deposits' then raise exception 'local cash fault after deposit' using errcode='P0001'; end if;
 if selector='after_count' and tg_table_name='cash_counts' then raise exception 'local cash fault after count' using errcode='P0001'; end if;
 if selector='after_movement' and tg_table_name='cash_movements' then raise exception 'local cash fault after movement' using errcode='P0001'; end if;
 if selector='after_cash_movement' and tg_table_name='cash_movements' then raise exception 'local cash fault after cash movement' using errcode='P0001'; end if;
 if selector='finish_operation' and tg_table_name='operations' and row_data->>'state'='accepted'
   and row_data->>'operation_type' in ('sale.create','expense.record','bank_deposit.record','cash.count') then raise exception 'local cash fault at finish' using errcode='P0001'; end if;
 return new;
end $function$;
create or replace function private.cash_local_deferred_fault() returns trigger
language plpgsql security definer set search_path='' as $function$
begin
 if current_setting('avyl.test_cash_fault',true)='deferred' then raise exception 'local deferred cash fault' using errcode='P0001'; end if;
 return null;
end $function$;
create or replace function private.cash_local_transition_hold() returns trigger
language plpgsql security definer set search_path='' as $function$
declare hold_kind text:=current_setting('avyl.cash_transition_hold',true);
begin
 if tg_table_name='shop_session_state_history' and hold_kind='resume' then
  if new.to_state='active' then perform pg_catalog.pg_advisory_xact_lock(82183201,1); end if;
  return new;
 end if;
 if (tg_table_name='expenses' and hold_kind='expense')
    or (tg_table_name='bank_deposits' and hold_kind='deposit')
    or (tg_table_name='cash_counts' and hold_kind='count')
    or (tg_table_name='cash_movements' and hold_kind in ('sale','repayment','emergency'))
    or (tg_table_name='shop_session_closes' and hold_kind='close') then
   perform pg_catalog.pg_advisory_xact_lock(82183201,1);
 end if;
 return new;
end $function$;
drop trigger if exists cash_local_fault_expense on public.expenses;
create trigger cash_local_fault_expense after insert on public.expenses for each row execute function private.cash_local_fault();
drop trigger if exists cash_local_fault_sale_payment on public.sale_payments;
create trigger cash_local_fault_sale_payment after insert on public.sale_payments for each row execute function private.cash_local_fault();
drop trigger if exists cash_local_fault_inventory_movement on public.inventory_movements;
create trigger cash_local_fault_inventory_movement after insert on public.inventory_movements for each row execute function private.cash_local_fault();
drop trigger if exists cash_local_fault_deposit on public.bank_deposits;
create trigger cash_local_fault_deposit after insert on public.bank_deposits for each row execute function private.cash_local_fault();
drop trigger if exists cash_local_fault_count on public.cash_counts;
create trigger cash_local_fault_count after insert on public.cash_counts for each row execute function private.cash_local_fault();
drop trigger if exists cash_local_fault_movement on public.cash_movements;
create trigger cash_local_fault_movement after insert on public.cash_movements for each row execute function private.cash_local_fault();
drop trigger if exists cash_local_fault_finish on public.operations;
create trigger cash_local_fault_finish after update on public.operations for each row execute function private.cash_local_fault();
drop trigger if exists cash_local_fault_deferred on public.cash_movements;
create constraint trigger cash_local_fault_deferred after insert on public.cash_movements deferrable initially deferred for each row execute function private.cash_local_deferred_fault();
drop trigger if exists cash_local_fault_deferred_count on public.cash_counts;
create constraint trigger cash_local_fault_deferred_count after insert on public.cash_counts deferrable initially deferred for each row execute function private.cash_local_deferred_fault();
drop trigger if exists cash_local_fault_policy_unique on public.cash_policies;
create trigger cash_local_fault_policy_unique after insert on public.cash_policies for each row execute function private.cash_local_fault();
drop trigger if exists cash_local_fault_float_unique on public.cash_opening_floats;
create trigger cash_local_fault_float_unique after insert on public.cash_opening_floats for each row execute function private.cash_local_fault();
drop trigger if exists cash_local_transition_hold_expense on public.expenses;
create trigger cash_local_transition_hold_expense after insert on public.expenses for each row execute function private.cash_local_transition_hold();
drop trigger if exists cash_local_transition_hold_deposit on public.bank_deposits;
create trigger cash_local_transition_hold_deposit after insert on public.bank_deposits for each row execute function private.cash_local_transition_hold();
drop trigger if exists cash_local_transition_hold_count on public.cash_counts;
create trigger cash_local_transition_hold_count after insert on public.cash_counts for each row execute function private.cash_local_transition_hold();
drop trigger if exists cash_local_transition_hold_sale on public.cash_movements;
create trigger cash_local_transition_hold_sale after insert on public.cash_movements for each row execute function private.cash_local_transition_hold();
drop trigger if exists cash_local_transition_hold_close on public.shop_session_closes;
create trigger cash_local_transition_hold_close after insert on public.shop_session_closes for each row execute function private.cash_local_transition_hold();
drop trigger if exists cash_local_transition_hold_resume on public.shop_session_state_history;
create trigger cash_local_transition_hold_resume after insert on public.shop_session_state_history for each row execute function private.cash_local_transition_hold();

create or replace function public.cash_with_local_fault(p_envelope jsonb,p_fault text)
returns jsonb language plpgsql security definer set search_path='' as $function$
begin
 if p_fault not in ('none','after_expense','after_sale_payment','after_inventory_movement','after_deposit','after_count','after_movement','after_cash_movement','finish_operation','deferred','unknown_unique') then raise exception 'invalid local cash fault selector' using errcode='22023'; end if;
 perform set_config('avyl.test_cash_fault',case when p_fault='none' then '' else p_fault end,true);
 case p_envelope->>'operationType'
  when 'sale.create' then
   if exists(
    select 1 from jsonb_array_elements(p_envelope#>'{payload,lines}') l(value)
    join public.products p on p.shop_id=(p_envelope->>'shopId')::uuid and p.id=(l.value->>'productId')::uuid
    where p.kind='digital_service'
   ) then return public.record_digital_sale(p_envelope); end if;
   return public.create_sale(p_envelope);
  when 'expense.record' then return public.expense_record(p_envelope);
  when 'bank_deposit.record' then return public.bank_deposit_record(p_envelope);
  when 'cash.count' then return public.cash_count(p_envelope);
  else raise exception 'unsupported local cash operation' using errcode='22023';
 end case;
end $function$;
create or replace function public.cash_set_policy_with_local_fault(p_shop_id uuid,p_policy_id uuid,p_petty_cash_target_cents text,p_banking_weekdays smallint[])
returns jsonb language plpgsql security definer set search_path='' as $function$
begin
 perform set_config('avyl.test_cash_fault','unknown_config_policy_unique',true);
 return public.set_cash_policy(p_shop_id,p_policy_id,p_petty_cash_target_cents,p_banking_weekdays);
end $function$;
create or replace function public.cash_record_float_with_local_fault(p_shop_id uuid,p_float_id uuid,p_session_id uuid,p_amount text)
returns jsonb language plpgsql security definer set search_path='' as $function$
begin
 perform set_config('avyl.test_cash_fault','unknown_config_float_unique',true);
 return public.record_opening_cash_float(p_shop_id,p_float_id,p_session_id,p_amount);
end $function$;
create or replace function public.cash_with_session_hold_local(p_envelope jsonb,p_hold_kind text)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare op_type text:=p_envelope->>'operationType'; result jsonb;
begin
 if p_hold_kind not in ('expense','deposit','count','sale','repayment','emergency')
   or (p_hold_kind='expense' and op_type<>'expense.record')
   or (p_hold_kind='deposit' and op_type<>'bank_deposit.record')
   or (p_hold_kind='count' and op_type<>'cash.count')
   or (p_hold_kind='sale' and op_type<>'sale.create')
   or (p_hold_kind='repayment' and op_type<>'credit.repayment.record')
   or (p_hold_kind='emergency' and op_type<>'purchase.record_emergency')
   or not exists(select 1 from public.shop_memberships m where m.shop_id=(p_envelope->>'shopId')::uuid and m.user_id=(select auth.uid()) and m.revoked_at is null)
 then raise exception 'invalid local session-transition hold request' using errcode='42501'; end if;
 perform set_config('avyl.cash_transition_hold',p_hold_kind,true);
 case op_type
  when 'expense.record' then result:=public.expense_record(p_envelope);
  when 'bank_deposit.record' then result:=public.bank_deposit_record(p_envelope);
  when 'cash.count' then result:=public.cash_count(p_envelope);
  when 'sale.create' then result:=public.create_sale(p_envelope);
  when 'credit.repayment.record' then result:=public.record_credit_repayment(p_envelope);
  when 'purchase.record_emergency' then result:=public.purchase_record_emergency(p_envelope);
  else raise exception 'unsupported local cash hold operation' using errcode='22023';
 end case;
 return result;
end $function$;
create or replace function public.close_with_session_hold_local(p_session_id uuid,p_attempt integer,p_close_id uuid,p_reason text,p_acknowledged text[])
returns jsonb language plpgsql security definer set search_path='' as $function$
begin
 if not exists(select 1 from public.shop_memberships m join public.shop_sessions s on s.shop_id=m.shop_id where s.id=p_session_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null) then raise exception 'not_authorized' using errcode='42501'; end if;
 perform set_config('avyl.cash_transition_hold','close',true);
 return public.close_shop_session_with_exception(p_session_id,p_attempt,p_close_id,p_reason,null,p_acknowledged);
end $function$;
create or replace function public.resume_with_session_hold_local(p_session_id uuid,p_expected_closing_attempt_seq integer)
returns public.shop_sessions language plpgsql security definer set search_path='' as $function$
begin
 if not exists(select 1 from public.shop_memberships m join public.shop_sessions s on s.shop_id=m.shop_id where s.id=p_session_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null) then raise exception 'not_authorized' using errcode='42501'; end if;
 perform set_config('avyl.cash_transition_hold','resume',true);
 return public.resume_shop_trading(p_session_id,p_expected_closing_attempt_seq);
end $function$;
revoke all on function private.cash_local_fault(),private.cash_local_deferred_fault(),private.cash_local_transition_hold(),public.cash_with_local_fault(jsonb,text),public.cash_set_policy_with_local_fault(uuid,uuid,text,smallint[]),public.cash_record_float_with_local_fault(uuid,uuid,uuid,text),public.cash_with_session_hold_local(jsonb,text),public.close_with_session_hold_local(uuid,integer,uuid,text,text[]),public.resume_with_session_hold_local(uuid,integer) from public,anon;
grant execute on function public.cash_with_local_fault(jsonb,text),public.cash_set_policy_with_local_fault(uuid,uuid,text,smallint[]),public.cash_record_float_with_local_fault(uuid,uuid,uuid,text),public.cash_with_session_hold_local(jsonb,text),public.close_with_session_hold_local(uuid,integer,uuid,text,text[]),public.resume_with_session_hold_local(uuid,integer) to authenticated;

insert into private.credit_consumer_test_registry(consumer_signature,classification) values
  ('public.cash_with_local_fault(jsonb,text)','canonical_helper'),
  ('public.cash_with_session_hold_local(jsonb,text)','canonical_helper')
on conflict (consumer_signature) do nothing;

notify pgrst, 'reload schema';

commit;
