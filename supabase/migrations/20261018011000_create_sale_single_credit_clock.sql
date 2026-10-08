begin;

create or replace function public.create_sale(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
#variable_conflict use_variable
declare started jsonb; parsed jsonb; payload jsonb; line jsonb; payment jsonb; product_row public.products; price_row public.product_prices;
 operation_row public.operations; session_row public.shop_sessions; shop uuid; op_id uuid; actor uuid; sale_id uuid; line_id uuid; product_id uuid; price_id uuid;
 mode_text text; qty_thousandths numeric; qty numeric; unit_price numeric; line_total numeric; total_value numeric:=0; payment_total numeric:=0;
 expected numeric; cash_basis record; current_cash numeric; proposed_movement_net numeric; cash_amount numeric; projected_cash numeric;
 line_no integer:=0; lines jsonb:='[]'::jsonb; line_data jsonb; constraint_name text; customer_id uuid; credit_amount numeric:=0; credit_limit bigint; outstanding numeric; issue_date date; operation_instant timestamptz; obligation_id uuid; next_seq bigint; actor_membership uuid; delinquency record;
begin
 started:=private.begin_operation(p_envelope,'sale.create'); if started->>'kind'<>'execute' then return started; end if;
 op_id:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope); shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid();
 select * into operation_row from public.operations o where o.shop_id=shop and o.operation_id=op_id;
 if operation_row.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.sale_result(shop,op_id,'rejected','not_authorized'); end if;
 if operation_row.payload_version=1 then return private.sale_result(shop,op_id,'needs_attention','payment_allocation_required'); end if;
 if operation_row.payload_version=3 then payload:=private.parse_sale_payload_v3(parsed->'payload'); else payload:=private.parse_sale_payload_v2(parsed->'payload'); end if; if payload is null then return private.sale_result(shop,op_id,'rejected','invalid_payload'); end if;
 sale_id:=(payload->>'saleId')::uuid;
 if operation_row.payload_version=3 and exists(select 1 from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='credit') then
  -- Shop policy writes take the shop lock first; use the same order before session validation.
  perform 1 from public.shops s where s.id=shop for share;
 end if;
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
   perform private.customer_credit_lock(shop,customer_id);
   operation_instant:=clock_timestamp();
   select private.effective_credit_limit(shop,customer_id) into credit_limit;
   select (select coalesce(sum(o.original_cents::numeric),0::numeric) from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer_id)
      -(select coalesce(sum(a.amount_cents::numeric),0::numeric) from public.credit_repayment_allocations a where a.shop_id=shop and a.customer_id=customer_id)
    into outstanding;
   if credit_limit is null then return private.sale_result(shop,op_id,'rejected','credit_policy_unconfigured'); end if;
   select * into delinquency from private.credit_delinquency_state(shop,customer_id,private.johannesburg_date(operation_instant));
   if delinquency.ban_active then return private.sale_result(shop,op_id,'rejected','credit_ban_active'); end if;
   if delinquency.has_unpaid_overdue then return private.sale_result(shop,op_id,'rejected','credit_overdue_outstanding'); end if;
   if outstanding+credit_amount>9223372036854775807::numeric then return private.sale_result(shop,op_id,'rejected','credit_balance_out_of_range'); end if;
   if credit_limit=0 or outstanding+credit_amount>credit_limit::numeric then return private.sale_result(shop,op_id,'rejected','credit_limit_exceeded'); end if;
   issue_date:=private.johannesburg_date(operation_instant);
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

revoke all on function public.create_sale(jsonb) from public, anon, service_role;
grant execute on function public.create_sale(jsonb) to authenticated;

commit;
