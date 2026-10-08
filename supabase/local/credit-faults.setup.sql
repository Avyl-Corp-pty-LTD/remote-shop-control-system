begin;

create or replace function private.credit_local_fault()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare selector text:=current_setting('avyl.test_credit_fault',true);
begin
 if tg_table_name='cash_movements' and to_jsonb(new)->>'movement_type'='cash_sale' and selector='sale_cash_movement' then
  raise exception 'local credit fault' using errcode='P0001';
 end if;
 if tg_table_name='cash_movements' and to_jsonb(new)->>'movement_type'='cash_repayment' and selector='repayment_cash_movement' then
  raise exception 'local credit fault' using errcode='P0001';
 end if;
 if tg_table_name='credit_obligations' and to_jsonb(new)->>'source'='legacy' and selector='legacy_obligation_insert' then
  raise exception 'local credit fault' using errcode='P0001';
 end if;
 if tg_table_name='operations' and to_jsonb(new)->>'state'='accepted' and selector in ('sale_finish','repayment_finish','card_repayment_finish')
  and ((selector='sale_finish' and to_jsonb(new)->>'operation_type'='sale.create')
   or (selector in ('repayment_finish','card_repayment_finish') and to_jsonb(new)->>'operation_type'='credit.repayment.record')) then
  raise exception 'local credit fault' using errcode='P0001';
 end if;
 return null;
end;
$function$;

drop trigger if exists credit_local_fault_cash on public.cash_movements;
create trigger credit_local_fault_cash after insert on public.cash_movements
for each row execute function private.credit_local_fault();
drop trigger if exists credit_local_fault_legacy on public.credit_obligations;
create trigger credit_local_fault_legacy after insert on public.credit_obligations
for each row execute function private.credit_local_fault();
drop trigger if exists credit_local_fault_finish on public.operations;
create trigger credit_local_fault_finish after update on public.operations
for each row execute function private.credit_local_fault();

create or replace function public.credit_local_fault_sale(p_envelope jsonb,p_fault text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
begin
 if p_fault not in ('none','sale_cash_movement','sale_finish') then raise exception 'invalid local selector' using errcode='22023'; end if;
 perform set_config('avyl.test_credit_fault',case when p_fault='none' then '' else p_fault end,true);
 begin return public.create_sale(p_envelope);
 exception when others then return jsonb_build_object('ok',false,'code','internal_error'); end;
end;
$function$;
create or replace function public.credit_local_fault_repayment(p_envelope jsonb,p_fault text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
begin
 if p_fault not in ('none','repayment_cash_movement','repayment_finish','card_repayment_finish') then raise exception 'invalid local selector' using errcode='22023'; end if;
 perform set_config('avyl.test_credit_fault',case when p_fault='none' then '' else p_fault end,true);
 begin return public.record_credit_repayment(p_envelope);
 exception when others then return jsonb_build_object('ok',false,'code','internal_error'); end;
end;
$function$;
create or replace function public.credit_local_fault_legacy(p_shop_id uuid,p_legacy_id uuid,p_customer_id uuid,p_amount text,p_known_date date,p_cutover_date date)
returns jsonb language plpgsql security definer set search_path=''
as $function$
begin
 perform set_config('avyl.test_credit_fault','legacy_obligation_insert',true);
 begin return public.record_legacy_credit_balance(p_shop_id,p_legacy_id,p_customer_id,p_amount,p_known_date,p_cutover_date);
 exception when others then return jsonb_build_object('ok',false,'code','internal_error'); end;
end;
$function$;
revoke all on function private.credit_local_fault(),public.credit_local_fault_sale(jsonb,text),public.credit_local_fault_repayment(jsonb,text),public.credit_local_fault_legacy(uuid,uuid,uuid,text,date,date) from public,anon;
grant execute on function public.credit_local_fault_sale(jsonb,text),public.credit_local_fault_repayment(jsonb,text),public.credit_local_fault_legacy(uuid,uuid,uuid,text,date,date) to authenticated;

commit;
