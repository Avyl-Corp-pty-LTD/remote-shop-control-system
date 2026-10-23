begin;

create or replace function private.sales_local_fault()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare row_data jsonb := to_jsonb(new);
begin
  if current_setting('avyl.test_sales_fault', true) = 'line_insert'
     and tg_table_name = 'sale_lines'
     and row_data->>'id' = current_setting('avyl.test_sales_fault_line_id', true) then
    raise exception 'local sales fault during line insert' using errcode = 'P0001';
  end if;
  if current_setting('avyl.test_sales_fault', true) = 'finish'
     and tg_table_name = 'operations'
     and row_data->>'operation_type' = 'sale.create' and row_data->>'state' = 'accepted' then
    raise exception 'local sales fault during finish' using errcode = 'P0001';
  end if;
  return null;
end;
$function$;

drop trigger if exists sales_local_line_fault on public.sale_lines;
create trigger sales_local_line_fault after insert on public.sale_lines
for each row execute function private.sales_local_fault();
drop trigger if exists sales_local_finish_fault on public.operations;
create trigger sales_local_finish_fault after update on public.operations
for each row execute function private.sales_local_fault();

create or replace function private.sales_local_deferred_fault()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if current_setting('avyl.test_sales_fault', true) = 'deferred' then
    raise exception 'local deferred sales fault' using errcode = 'P0001';
  end if;
  return null;
end;
$function$;
drop trigger if exists sales_local_deferred_fault on public.sales;
create constraint trigger sales_local_deferred_fault
after insert on public.sales deferrable initially deferred
for each row execute function private.sales_local_deferred_fault();

create or replace function public.create_sale_with_local_fault(
  p_envelope jsonb, p_fault text, p_fault_line_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
begin
  if p_fault not in ('line_insert','finish','deferred') then
    raise exception 'invalid local fault selector' using errcode='22023';
  end if;
  perform set_config('avyl.test_sales_fault', p_fault, true);
  perform set_config('avyl.test_sales_fault_line_id', coalesce(p_fault_line_id::text, ''), true);
  return public.create_sale(p_envelope);
end;
$function$;
revoke all on function public.create_sale_with_local_fault(jsonb,text,uuid) from public, anon;
grant execute on function public.create_sale_with_local_fault(jsonb,text,uuid) to authenticated;

insert into private.credit_consumer_test_registry(consumer_signature,classification)
values ('public.create_sale_with_local_fault(jsonb,text,uuid)','canonical_helper')
on conflict (consumer_signature) do nothing;

commit;
