begin;
drop function if exists public.credit_local_fault_legacy(uuid,uuid,uuid,text,date,date);
drop function if exists public.credit_local_fault_repayment(jsonb,text);
drop function if exists public.credit_local_fault_sale(jsonb,text);
drop trigger if exists credit_local_fault_finish on public.operations;
drop trigger if exists credit_local_fault_legacy on public.credit_obligations;
drop trigger if exists credit_local_fault_cash on public.cash_movements;
drop function if exists private.credit_local_fault();
commit;
