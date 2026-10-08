begin;
alter table public.sale_payments drop constraint sale_payments_method_check;
alter table public.sale_payments add constraint sale_payments_method_check check(method in ('cash','card','credit'));
alter table public.sale_payments drop constraint sale_payments_check;
alter table public.sale_payments add constraint sale_payments_check check((method='cash' and terminal_approved is null) or (method='card' and terminal_approved is true) or (method='credit' and terminal_approved is null));
alter table public.sales add column credit_customer_id uuid;
alter table public.sales add constraint sales_credit_customer_unique unique(shop_id,id,credit_customer_id);
alter table public.sales add constraint sales_credit_operation_unique unique(shop_id,id,operation_id);
alter table public.sales add constraint sales_credit_customer_fkey foreign key(shop_id,credit_customer_id) references public.customers(shop_id,id) on delete restrict;
alter table public.credit_obligations add column sale_id uuid, add column operation_id uuid, add column effective_limit_cents_applied bigint, add column outstanding_before_cents bigint;
alter table public.credit_obligations add constraint credit_obligations_sale_identity_check check((source='legacy' and sale_id is null and operation_id is null and effective_limit_cents_applied is null and outstanding_before_cents is null) or (source='sale' and legacy_balance_id is null and sale_id is not null and operation_id is not null and effective_limit_cents_applied is not null and outstanding_before_cents is not null));
alter table public.credit_obligations add constraint credit_obligations_sale_snapshot_check check(source<>'sale' or (effective_limit_cents_applied>=0 and outstanding_before_cents>=0 and due_on=issued_on+90));
alter table public.credit_obligations add constraint credit_obligations_sale_unique unique(shop_id,sale_id), add constraint credit_obligations_sale_provenance_fkey foreign key(shop_id,sale_id,operation_id) references public.sales(shop_id,id,operation_id) on delete restrict, add constraint credit_obligations_customer_sale_fkey foreign key(shop_id,sale_id,customer_id) references public.sales(shop_id,id,credit_customer_id) on delete restrict;
create unique index credit_obligations_operation_uidx on public.credit_obligations(shop_id,operation_id) where source='sale';
update public.operation_types set max_payload_version=3 where code='sale.create';
create or replace view private._sale_tender_view with (security_invoker=true) as
 select s.shop_id,s.id as sale_id,s.operation_id,s.shop_session_id,s.actor_user_id,s.total_cents::text as total_cents,
   coalesce(sum(p.amount_cents) filter(where p.method='cash'),0)::text as cash_amount_cents,
   coalesce(sum(p.amount_cents) filter(where p.method='card'),0)::text as card_amount_cents,
   (count(p.id)>0) as tender_recorded,
   (count(p.id)=0 and o.payload_version=1) as legacy_v1_untendered,
   coalesce(sum(p.amount_cents) filter(where p.method='credit'),0)::text as credit_amount_cents
 from public.sales s join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id
 left join public.sale_payments p on p.shop_id=s.shop_id and p.sale_id=s.id
 group by s.shop_id,s.id,s.operation_id,s.shop_session_id,s.actor_user_id,s.total_cents,o.payload_version;
create or replace view public.sale_tender_view with (security_invoker=true) as
 select (v).* from private.read_sale_tender_view() v;
create or replace function private.guard_credit_fact_insert() returns trigger language plpgsql security definer set search_path='' as $function$
declare expected text;
begin
 if tg_op<>'INSERT' then raise exception 'credit facts are immutable' using errcode='23514'; end if;
 if tg_table_name='credit_policies' then expected:=new.shop_id::text||':'||new.request_id::text; if current_setting('avyl.credit_policy_write',true) is distinct from expected then raise exception 'credit policy insert requires trusted RPC' using errcode='42501'; end if;
 elsif tg_table_name='customer_credit_limits' then expected:=new.shop_id::text||':'||new.customer_id::text||':'||new.request_id::text; if current_setting('avyl.customer_credit_limit_write',true) is distinct from expected then raise exception 'customer limit insert requires trusted RPC' using errcode='42501'; end if;
 elsif tg_table_name='credit_obligations' then
  if new.source='legacy' then expected:=new.shop_id::text||':'||new.customer_id::text||':'||new.legacy_balance_id::text; if current_setting('avyl.legacy_credit_write',true) is distinct from expected then raise exception 'legacy obligation insert requires trusted RPC' using errcode='42501'; end if;
  else expected:=new.shop_id::text||':'||new.customer_id::text||':'||new.sale_id::text; if current_setting('avyl.sale_credit_write',true) is distinct from expected then raise exception 'sale obligation insert requires trusted sale.create' using errcode='42501'; end if; end if;
 end if; return new;
end $function$;
create function private.parse_sale_payload_v3(value jsonb) returns jsonb language plpgsql immutable set search_path='' as $function$
declare payment jsonb; method_seen text[]:='{}'; id_seen uuid[]:='{}'; amount_text text;
begin
 if jsonb_typeof(value)<>'object' or (select count(*) from jsonb_object_keys(value)) not between 3 and 4 or not(value?'saleId' and value?'lines' and value?'payments') or (value?'customerId' and (jsonb_typeof(value->'customerId')<>'string' or coalesce(value->>'customerId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')) then return null; end if;
 if private.parse_sale_payload_v1(value-'payments'-'customerId') is null or jsonb_typeof(value->'payments')<>'array' or jsonb_array_length(value->'payments') not between 1 and 3 then return null; end if;
 for payment in select x.value from jsonb_array_elements(value->'payments') x(value) loop
  if jsonb_typeof(payment)<>'object' or payment->>'method' not in ('cash','card','credit') or coalesce(payment->>'paymentId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return null; end if;
  if payment->>'method' in ('cash','credit') and ((select count(*) from jsonb_object_keys(payment))<>3 or not(payment?'amountCents') or payment?'terminalApproved') then return null; end if;
  if payment->>'method'='card' and ((select count(*) from jsonb_object_keys(payment))<>4 or not(payment?'amountCents' and payment->'terminalApproved'='true'::jsonb)) then return null; end if;
  amount_text:=payment->>'amountCents'; if jsonb_typeof(payment->'amountCents')<>'string' or amount_text !~ '^[1-9][0-9]{0,18}$' or amount_text::numeric>9223372036854775807 then return null; end if;
  if (payment->>'paymentId')::uuid=any(id_seen) or payment->>'method'=any(method_seen) then return null; end if;
  id_seen:=array_append(id_seen,(payment->>'paymentId')::uuid); method_seen:=array_append(method_seen,payment->>'method');
 end loop;
 if exists(select 1 from jsonb_array_elements(value->'payments') x(value) where x.value->>'method'='credit') and not(value?'customerId') then return null; end if;
 return value;
exception when others then return null;
end $function$;

create or replace function public.create_sale(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
#variable_conflict use_variable
declare started jsonb; parsed jsonb; payload jsonb; line jsonb; payment jsonb; product_row public.products; price_row public.product_prices;
 operation_row public.operations; session_row public.shop_sessions; shop uuid; op_id uuid; actor uuid; sale_id uuid; line_id uuid; product_id uuid; price_id uuid;
 mode_text text; qty_thousandths numeric; qty numeric; unit_price numeric; line_total numeric; total_value numeric:=0; payment_total numeric:=0;
 expected numeric; cash_basis record; current_cash numeric; proposed_movement_net numeric; cash_amount numeric; projected_cash numeric;
 line_no integer:=0; lines jsonb:='[]'::jsonb; line_data jsonb; constraint_name text; customer_id uuid; credit_amount numeric:=0; credit_limit bigint; outstanding numeric; issue_date date; obligation_id uuid; next_seq bigint; actor_membership uuid;
begin
 started:=private.begin_operation(p_envelope,'sale.create'); if started->>'kind'<>'execute' then return started; end if;
 op_id:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope); shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid();
 select * into operation_row from public.operations o where o.shop_id=shop and o.operation_id=op_id;
 if operation_row.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.sale_result(shop,op_id,'rejected','not_authorized'); end if;
 if operation_row.payload_version=1 then return private.sale_result(shop,op_id,'needs_attention','payment_allocation_required'); end if;
 if operation_row.payload_version=3 then payload:=private.parse_sale_payload_v3(parsed->'payload'); else payload:=private.parse_sale_payload_v2(parsed->'payload'); end if; if payload is null then return private.sale_result(shop,op_id,'rejected','invalid_payload'); end if;
 sale_id:=(payload->>'saleId')::uuid;
 if exists(select 1 from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='cash') then
  select * into session_row from public.shop_sessions s where s.id=operation_row.shop_session_id and s.shop_id=shop for update;
 else
  select * into session_row from public.shop_sessions s where s.id=operation_row.shop_session_id and s.shop_id=shop for share;
 end if;
 if not found then return private.sale_result(shop,op_id,'awaiting_dependencies','session_unresolved'); end if;
 if session_row.state<>'active' then return private.sale_result(shop,op_id,'needs_attention','session_not_active'); end if;
 if operation_row.payload_version=3 then
  select coalesce(sum((x.value->>'amountCents')::numeric),0) into credit_amount from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='credit';
  if credit_amount>0 then
   customer_id:=(payload->>'customerId')::uuid;
   if not exists(select 1 from public.customers c where c.shop_id=shop and c.id=customer_id) then return private.sale_result(shop,op_id,'rejected','customer_unavailable'); end if;
   perform 1 from public.shops s where s.id=shop for share;
   perform private.customer_credit_lock(shop,customer_id);
   select private.effective_credit_limit(shop,customer_id) into credit_limit;
   select coalesce(sum(o.original_cents::numeric),0::numeric) into outstanding from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer_id;
   if credit_limit is null then return private.sale_result(shop,op_id,'rejected','credit_policy_unconfigured'); end if;
   if outstanding+credit_amount>9223372036854775807::numeric then return private.sale_result(shop,op_id,'rejected','credit_balance_out_of_range'); end if;
   if credit_limit=0 or outstanding+credit_amount>credit_limit::numeric then return private.sale_result(shop,op_id,'rejected','credit_limit_exceeded'); end if;
   issue_date:=(clock_timestamp() at time zone 'Africa/Johannesburg')::date;
  end if;
 end if;
 for product_id in select distinct (x.value->>'productId')::uuid from jsonb_array_elements(payload->'lines') x(value) order by (x.value->>'productId')::uuid loop
  perform 1 from public.products p where p.shop_id=shop and p.id=product_id for share;
 end loop;
 if exists(select 1 from public.sales s where s.shop_id=shop and s.id=sale_id) then return private.sale_result(shop,op_id,'rejected','sale_id_conflict'); end if;
 if exists(select 1 from public.sale_lines sl join jsonb_array_elements(payload->'lines') x(value) on sl.id=(x.value->>'lineId')::uuid where sl.shop_id=shop) then return private.sale_result(shop,op_id,'rejected','line_id_conflict'); end if;
 for line in select x.value from jsonb_array_elements(payload->'lines') with ordinality x(value,ord) order by x.ord loop
  line_no:=line_no+1; line_id:=(line->>'lineId')::uuid; product_id:=(line->>'productId')::uuid; mode_text:=line->>'pricingMode';
  select * into product_row from public.products p where p.shop_id=shop and p.id=product_id;
  if not found then return private.sale_result(shop,op_id,'rejected','product_not_found'); end if;
  if product_row.pricing_mode='not_for_sale' then return private.sale_result(shop,op_id,'rejected','product_not_sellable'); end if;
  if product_row.pricing_mode::text<>mode_text then return private.sale_result(shop,op_id,'rejected','line_pricing_mode_mismatch'); end if;
  if not product_row.is_active then return private.sale_result(shop,op_id,'needs_attention','product_inactive'); end if;
  qty_thousandths:=(line->>'quantityThousandths')::numeric; qty:=qty_thousandths/1000;
  if qty_thousandths%power(10::numeric,3-(select u.max_decimals from public.units u where u.code=product_row.unit_code))<>0 then return private.sale_result(shop,op_id,'rejected','quantity_invalid_for_unit'); end if;
  if mode_text='fixed' then
   price_id:=(line->>'priceId')::uuid; select * into price_row from public.product_prices pp where pp.id=price_id and pp.product_id=product_id and pp.shop_id=shop for share;
   if not found then return private.sale_result(shop,op_id,'rejected','price_reference_invalid'); end if;
   if price_row.superseded_at is not null then return private.sale_result(shop,op_id,'needs_attention','price_superseded'); end if;
   unit_price:=price_row.price_cents::numeric; line_total:=floor((qty_thousandths*unit_price+500)/1000);
   if line_total<1 then return private.sale_result(shop,op_id,'rejected','line_amount_invalid'); end if;
   if line_total>9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
   expected:=(line->>'expectedLineTotalCents')::numeric; if expected<>line_total then return private.sale_result(shop,op_id,'needs_attention','line_total_mismatch'); end if;
  else unit_price:=(line->>'unitPriceCents')::numeric; line_total:=unit_price; price_id:=null; end if;
  total_value:=total_value+line_total; if total_value>9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
  lines:=lines||jsonb_build_array(jsonb_build_object('id',line_id,'line_number',line_no,'product_id',product_id,'product_name',product_row.name,'product_kind',product_row.kind,'unit_code',product_row.unit_code,'pricing_mode',product_row.pricing_mode,'quantity',case when mode_text='entered_at_sale' then 1 else qty end,'unit_price_cents',unit_price,'line_total_cents',line_total,'product_price_id',price_id));
 end loop;
 for payment in select x.value from jsonb_array_elements(payload->'payments') x(value) loop payment_total:=payment_total+(payment->>'amountCents')::numeric; end loop;
 if payment_total<>total_value then return private.sale_result(shop,op_id,'rejected','payment_total_mismatch'); end if;
 select coalesce(sum((x.value->>'amountCents')::numeric),0) into cash_amount from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='cash';
 if cash_amount>0 then
  select * into cash_basis from private.cash_session_basis(shop,operation_row.shop_session_id);
  -- Separate statement after the conditional session lock gets a fresh ledger snapshot.
  select coalesce(sum(m.delta_cents::numeric),0) into current_cash from public.cash_movements m where m.shop_id=shop and m.shop_session_id=operation_row.shop_session_id;
  proposed_movement_net:=current_cash+cash_amount;
  projected_cash:=coalesce(cash_basis.basis_cents::numeric,0)+proposed_movement_net;
  if not private.cash_movement_net_in_bigint_range(current_cash,proposed_movement_net)
    or projected_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then
   return private.sale_result(shop,op_id,'rejected','amount_out_of_range');
  end if;
 end if;
 perform set_config('avyl.sale_write',shop::text||':'||op_id::text,true); perform set_config('avyl.inventory_write',shop::text||':'||op_id::text,true); perform set_config('avyl.cash_write',shop::text||':'||op_id::text,true);
 begin
  insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents,credit_customer_id) values(sale_id,shop,op_id,operation_row.shop_session_id,actor,total_value::bigint,case when credit_amount>0 then customer_id else null end);
  insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
   select (x->>'id')::uuid,shop,sale_id,(x->>'line_number')::smallint,(x->>'product_id')::uuid,x->>'product_name',(x->>'product_kind')::public.product_kind,x->>'unit_code',(x->>'pricing_mode')::public.pricing_mode,(x->>'quantity')::numeric,(x->>'unit_price_cents')::bigint,(x->>'line_total_cents')::bigint,nullif(x->>'product_price_id','')::uuid from jsonb_array_elements(lines) x;
  insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id)
   select sl.shop_id,sl.product_id,sl.product_kind,sl.unit_code,-sl.quantity,'sale',sl.id,op_id,operation_row.shop_session_id,actor from public.sale_lines sl where sl.shop_id=shop and sl.sale_id=sale_id and sl.product_kind='physical';
  insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id)
   select (x.value->>'paymentId')::uuid,shop,sale_id,x.value->>'method',(x.value->>'amountCents')::bigint,case when x.value->>'method'='card' then true else null end,op_id,operation_row.shop_session_id,actor from jsonb_array_elements(payload->'payments') x(value);
  if operation_row.payload_version=3 and credit_amount>0 then
   select coalesce(max(o.ledger_seq),0)+1 into next_seq from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer_id;
   obligation_id:=gen_random_uuid();
   select m.id into actor_membership from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null limit 1;
   perform set_config('avyl.sale_credit_write',shop::text||':'||customer_id::text||':'||sale_id::text,true);
   insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,sale_id,operation_id,effective_limit_cents_applied,outstanding_before_cents,recorded_by,recorded_membership_id)
   values(obligation_id,shop,customer_id,next_seq,'sale','sale_issue',credit_amount::bigint,issue_date,issue_date+90,sale_id,op_id,credit_limit,outstanding::bigint,actor,actor_membership);
  end if;
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
   select p.shop_id,p.operation_id,p.shop_session_id,p.actor_user_id,'cash_sale',p.amount_cents,'in',p.id from public.sale_payments p where p.shop_id=shop and p.sale_id=sale_id and p.method='cash';
 exception when unique_violation then get stacked diagnostics constraint_name=constraint_name;
  if constraint_name='sales_pkey' then return private.sale_result(shop,op_id,'rejected','sale_id_conflict');
  elsif constraint_name='sale_lines_pkey' then return private.sale_result(shop,op_id,'rejected','line_id_conflict');
  elsif constraint_name='sale_payments_pkey' then return private.sale_result(shop,op_id,'rejected','payment_id_conflict'); else raise; end if;
 end;
 return private.sale_result(shop,op_id,'accepted','sale_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','sale','id',sale_id))));
end $function$;


create or replace function private.assert_cash_operation(target_shop uuid,target_operation uuid) returns void
language plpgsql security definer set search_path='' as $function$
declare op public.operations; payment_count bigint; cash_count bigint; expense_count bigint; deposit_count bigint; count_count bigint; movement_count bigint; total_payments numeric; sale_total bigint; credit_count bigint; credit_amount bigint; obligation_count bigint; obligation_amount bigint;
begin
 select * into op from public.operations o where o.shop_id=target_shop and o.operation_id=target_operation;
 if not found then return; end if;
 select count(*) into payment_count from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation;
 select count(*) into cash_count from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation and p.method='cash';
 select count(*) into expense_count from public.expenses e where e.shop_id=target_shop and e.operation_id=target_operation;
 select count(*) into deposit_count from public.bank_deposits d where d.shop_id=target_shop and d.operation_id=target_operation;
 select count(*) into count_count from public.cash_counts c where c.shop_id=target_shop and c.operation_id=target_operation;
 select count(*) into movement_count from public.cash_movements m where m.shop_id=target_shop and m.operation_id=target_operation;
 if expense_count>0 and op.operation_type<>'expense.record' then raise exception 'expense belongs to wrong operation type' using errcode='23514'; end if;
 if deposit_count>0 and op.operation_type<>'bank_deposit.record' then raise exception 'deposit belongs to wrong operation type' using errcode='23514'; end if;
 if count_count>0 and op.operation_type<>'cash.count' then raise exception 'cash count belongs to wrong operation type' using errcode='23514'; end if;
 if payment_count>0 and (op.operation_type<>'sale.create' or op.payload_version not in (2,3)) then raise exception 'sale payment requires accepted v2 sale operation' using errcode='23514'; end if;
 if op.state<>'accepted' and (payment_count+expense_count+deposit_count+count_count+movement_count)>0 then raise exception 'non-accepted operation owns cash facts' using errcode='23514'; end if;
 if op.operation_type='expense.record' and op.state='accepted' then
  if expense_count<>1 then raise exception 'accepted expense.record must own one expense' using errcode='23514'; end if;
  if exists(select 1 from public.expenses e where e.shop_id=target_shop and e.operation_id=target_operation and ((e.payment_source='till_cash' and (select count(*) from public.cash_movements m where m.shop_id=e.shop_id and m.expense_id=e.id)<>1) or (e.payment_source='non_till' and exists(select 1 from public.cash_movements m where m.shop_id=e.shop_id and m.expense_id=e.id)))) then raise exception 'expense cash effect mismatch' using errcode='23514'; end if;
 elsif op.operation_type='bank_deposit.record' and op.state='accepted' then
  if deposit_count<>1 or movement_count<>1 then raise exception 'accepted bank deposit requires one source and movement' using errcode='23514'; end if;
 elsif op.operation_type='cash.count' and op.state='accepted' then
  if count_count<>1 or movement_count<>0 then raise exception 'accepted cash count is an anchor without movement' using errcode='23514'; end if;
 elsif op.operation_type='sale.create' and op.payload_version=2 and op.state='accepted' then
  if payment_count not between 1 and 2 then raise exception 'accepted v2 sale requires tender allocations' using errcode='23514'; end if;
  select s.total_cents into sale_total from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation;
  select coalesce(sum(p.amount_cents::numeric),0) into total_payments from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation;
  if sale_total is null or total_payments<>sale_total::numeric then raise exception 'sale tender total mismatch' using errcode='23514'; end if;
  if cash_count<>(select count(*) from public.cash_movements m join public.sale_payments p on p.shop_id=m.shop_id and p.id=m.sale_payment_id where p.shop_id=target_shop and p.operation_id=target_operation) then raise exception 'sale cash movement mismatch' using errcode='23514'; end if;
 elsif op.operation_type='sale.create' and op.payload_version=3 and op.state='accepted' then
  if payment_count not between 1 and 3 then raise exception 'accepted v3 sale requires tender allocations' using errcode='23514'; end if;
  select s.total_cents into sale_total from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation;
  select coalesce(sum(p.amount_cents::numeric),0) into total_payments from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation;
  if sale_total is null or total_payments<>sale_total::numeric then raise exception 'sale tender total mismatch' using errcode='23514'; end if;
  if cash_count<>(select count(*) from public.cash_movements m join public.sale_payments p on p.shop_id=m.shop_id and p.id=m.sale_payment_id where p.shop_id=target_shop and p.operation_id=target_operation) then raise exception 'sale cash movement mismatch' using errcode='23514'; end if;
  select count(*),coalesce(sum(p.amount_cents),0) into credit_count,credit_amount from public.sale_payments p where p.shop_id=target_shop and p.operation_id=target_operation and p.method='credit';
  select count(*),coalesce(max(o.original_cents),0) into obligation_count,obligation_amount from public.credit_obligations o where o.shop_id=target_shop and o.operation_id=target_operation and o.source='sale';
  if (credit_count=0 and obligation_count<>0) or (credit_count=1 and (obligation_count<>1 or credit_amount<>obligation_amount)) or (credit_count>1) then raise exception 'sale credit payment and obligation mismatch' using errcode='23514'; end if;
  if credit_count=1 and not exists(select 1 from public.sales s join public.credit_obligations o on o.shop_id=s.shop_id and o.sale_id=s.id and o.operation_id=s.operation_id and o.customer_id=s.credit_customer_id where s.shop_id=target_shop and s.operation_id=target_operation) then raise exception 'sale credit customer provenance mismatch' using errcode='23514'; end if;
 elsif op.operation_type='sale.create' and op.state<>'accepted' then
  if exists(select 1 from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation) then raise exception 'non-accepted sale owns business facts' using errcode='23514'; end if;
 end if;
 if movement_count>0 and op.state<>'accepted' then raise exception 'cash movement requires accepted operation' using errcode='23514'; end if;
end $function$;

create constraint trigger cash_operation_guard_from_credit_obligation
after insert on public.credit_obligations deferrable initially deferred
for each row execute function private.check_cash_operation_commit();

revoke all on function private.parse_sale_payload_v3(jsonb) from public,anon,authenticated,service_role;
revoke all on function public.create_sale(jsonb) from public,anon;
grant execute on function public.create_sale(jsonb) to authenticated;
commit;
