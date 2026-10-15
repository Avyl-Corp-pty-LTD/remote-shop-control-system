begin;

-- Sprint 11.4 Migration A: canonical stock initialization, zero opening,
-- ordinary receipt safety and initialization guards on every physical writer.
-- Fail-closed preflights run first; they never synthesize openings or rewrite history.

do $preflight$
declare bad_count bigint;
begin
  -- A. physical movement(s) without any canonical opening for the product.
  select count(*) into bad_count from public.inventory_movements m
   where not exists(select 1 from public.inventory_opening_lines l where l.shop_id=m.shop_id and l.product_id=m.product_id);
  if bad_count>0 then
    raise exception 'sprint_11_4_preflight: % movement(s) exist for products without a canonical opening; stop for owner-authorized remediation', bad_count using errcode='23514';
  end if;
  -- B/D. opening/movement cardinality: positive lines need exactly one movement, zero lines none.
  select count(*) into bad_count from public.inventory_opening_lines l
   where (select count(*) from public.inventory_movements m where m.opening_line_id=l.id)<>(case when l.quantity>0 then 1 else 0 end);
  if bad_count>0 then
    raise exception 'sprint_11_4_preflight: % opening line(s) have an invalid movement cardinality', bad_count using errcode='23514';
  end if;
  -- C. a positive opening line must have its exact corresponding opening movement.
  select count(*) into bad_count from public.inventory_opening_lines l
   where l.quantity>0 and not exists(select 1 from public.inventory_movements m
     where m.opening_line_id=l.id and m.movement_type='opening_balance' and m.quantity_delta=l.quantity);
  if bad_count>0 then
    raise exception 'sprint_11_4_preflight: % positive opening line(s) lack an exact opening movement', bad_count using errcode='23514';
  end if;
  -- Opening must be the earliest stock event for its product.
  select count(*) into bad_count from public.inventory_movements o
   join public.inventory_movements e on e.shop_id=o.shop_id and e.product_id=o.product_id
   where o.opening_line_id is not null and (e.recorded_at,e.id)<(o.recorded_at,o.id);
  if bad_count>0 then
    raise exception 'sprint_11_4_preflight: % movement(s) precede their canonical opening', bad_count using errcode='23514';
  end if;
  -- Every accepted source operation must already satisfy the source-completeness rules.
  perform private.assert_inventory_source(s.shop_id,s.operation_id)
   from (select distinct m.shop_id,m.operation_id from public.inventory_movements m) s;
end $preflight$;

-- Zero opening is a legitimate immutable baseline; positive quantities are unchanged.
alter table public.inventory_opening_lines drop constraint inventory_opening_lines_quantity_check;
alter table public.inventory_opening_lines add constraint inventory_opening_lines_quantity_check check(quantity>=0);

-- Canonical initialization predicate: only an opening line initializes a physical product.
-- Callers must invoke it in a statement that starts after their product locks.
create function private.physical_products_uninitialized(target_shop uuid,target_products uuid[])
returns boolean language sql stable security definer set search_path='' as $function$
 select exists(select 1 from public.products p
   where p.shop_id=target_shop and p.id=any(target_products) and p.kind='physical'
     and not exists(select 1 from public.inventory_opening_lines l where l.shop_id=p.shop_id and l.product_id=p.id));
$function$;

-- Operation authority for ordinary receipt: current membership provenance, empty dependencies, online.
create or replace function private.operation_execution_policy(p_operation_type text, p_payload_version integer)
returns jsonb language sql immutable set search_path = ''
as $function$
  select case
    when p_operation_type = 'expense.record' and p_payload_version = 1 then
      jsonb_build_object('membershipProvenance', 'checked_when_present', 'dependencies', 'allow_wait',
        'missingSession', 'await', 'gate', 'expense_worker_v1')
    when p_operation_type = 'expense.record' and p_payload_version = 2 then
      jsonb_build_object('membershipProvenance', 'required', 'dependencies', 'require_empty',
        'missingSession', 'terminal_needs_attention', 'gate', null)
    when p_operation_type = 'purchase.receive' and p_payload_version = 1 then
      jsonb_build_object('membershipProvenance', 'required', 'dependencies', 'require_empty',
        'missingSession', 'terminal_needs_attention', 'gate', null)
    else
      jsonb_build_object('membershipProvenance', 'unchecked', 'dependencies', 'allow_wait',
        'missingSession', 'await', 'gate', null)
  end
$function$;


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
   if private.physical_products_uninitialized(shop,array[product_id]) then return private.sale_result(shop,op_id,'rejected','inventory_not_initialized'); end if;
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

create or replace function private.inventory_payload_valid(p jsonb,kind text) returns boolean language plpgsql immutable set search_path='' as $function$
declare item jsonb; n int; k text;
begin
 if jsonb_typeof(p)<>'object' then return false; end if;
 if kind='purchase.record' then
  if (select count(*) from jsonb_object_keys(p))<>4 or not(p?'purchaseId' and p?'supplierId' and p?'purchaseDate' and p?'lines') or jsonb_typeof(p->'lines')<>'array' or not private.inventory_uuid(p->>'purchaseId') or not private.inventory_uuid(p->>'supplierId') then return false; end if;
  if p->>'purchaseDate' !~ '^\d{4}-\d{2}-\d{2}$' then return false; end if; perform (p->>'purchaseDate')::date;
  n:=jsonb_array_length(p->'lines'); if n not between 1 and 100 or (select count(distinct value->>'lineId') from jsonb_array_elements(p->'lines'))<>n then return false; end if;
  for item in select value from jsonb_array_elements(p->'lines') loop if jsonb_typeof(item)<>'object' or (select count(*) from jsonb_object_keys(item))<>4 or not(item?'lineId' and item?'productId' and item?'quantityThousandths' and item?'lineCostCents') or not private.inventory_uuid(item->>'lineId') or not private.inventory_uuid(item->>'productId') or item->>'quantityThousandths' !~ '^[1-9][0-9]{0,13}$' or item->>'lineCostCents' !~ '^[1-9][0-9]{0,18}$' or (item->>'lineCostCents')::numeric>9223372036854775807 then return false; end if; end loop;
 elsif kind='purchase.receive' then
  if (select count(*) from jsonb_object_keys(p))<>3 or not(p?'receiptId' and p?'purchaseId' and p?'lines') or jsonb_typeof(p->'lines')<>'array' or not private.inventory_uuid(p->>'receiptId') or not private.inventory_uuid(p->>'purchaseId') then return false; end if;
  n:=jsonb_array_length(p->'lines'); if n not between 1 and 100 or (select count(distinct value->>'receiptLineId') from jsonb_array_elements(p->'lines'))<>n or (select count(distinct value->>'purchaseLineId') from jsonb_array_elements(p->'lines'))<>n then return false; end if;
  for item in select value from jsonb_array_elements(p->'lines') loop if jsonb_typeof(item)<>'object' or (select count(*) from jsonb_object_keys(item))<>3 or not(item?'receiptLineId' and item?'purchaseLineId' and item?'quantityThousandths') or not private.inventory_uuid(item->>'receiptLineId') or not private.inventory_uuid(item->>'purchaseLineId') or item->>'quantityThousandths' !~ '^[1-9][0-9]{0,13}$' then return false; end if; end loop;
 elsif kind='purchase.record_emergency' then
  if (select count(*) from jsonb_object_keys(p))<>4 or not(p?'purchaseId' and p?'receiptId' and p?'supplierName' and p?'lines') or jsonb_typeof(p->'lines')<>'array' or not private.inventory_uuid(p->>'purchaseId') or not private.inventory_uuid(p->>'receiptId') then return false; end if;
  n:=jsonb_array_length(p->'lines'); if n not between 1 and 100 or (select count(distinct value->>'purchaseLineId') from jsonb_array_elements(p->'lines'))<>n or (select count(distinct value->>'receiptLineId') from jsonb_array_elements(p->'lines'))<>n then return false; end if;
  for item in select value from jsonb_array_elements(p->'lines') loop if jsonb_typeof(item)<>'object' or (select count(*) from jsonb_object_keys(item))<>5 or not(item?'purchaseLineId' and item?'receiptLineId' and item?'productId' and item?'quantityThousandths' and item?'lineCostCents') or not private.inventory_uuid(item->>'purchaseLineId') or not private.inventory_uuid(item->>'receiptLineId') or not private.inventory_uuid(item->>'productId') or item->>'quantityThousandths' !~ '^[1-9][0-9]{0,13}$' or (item->'lineCostCents'<>'null'::jsonb and (item->>'lineCostCents' !~ '^[1-9][0-9]{0,18}$' or (item->>'lineCostCents')::numeric>9223372036854775807)) then return false; end if; end loop;
 elsif kind='inventory.write_off' or kind='inventory.opening_balance' then
  k:=case when kind='inventory.write_off' then 'writeOffId' else 'openingId' end;
  if (select count(*) from jsonb_object_keys(p))<>2 or not(p?k and p?'lines') or not private.inventory_uuid(p->>k) or jsonb_typeof(p->'lines')<>'array' then return false; end if;
  n:=jsonb_array_length(p->'lines'); if n not between 1 and 100 or (select count(distinct value->>'lineId') from jsonb_array_elements(p->'lines'))<>n or (kind='inventory.write_off' and (select count(distinct value->>'productId') from jsonb_array_elements(p->'lines'))<>n) or (kind='inventory.opening_balance' and (select count(distinct value->>'productId') from jsonb_array_elements(p->'lines'))<>n) then return false; end if;
  for item in select value from jsonb_array_elements(p->'lines') loop if jsonb_typeof(item)<>'object' or not private.inventory_uuid(item->>'lineId') or not private.inventory_uuid(item->>'productId') or item->>'quantityThousandths' !~ (case when kind='inventory.opening_balance' then '^(0|[1-9][0-9]{0,13})$' else '^[1-9][0-9]{0,13}$' end) or (kind='inventory.write_off' and ((select count(*) from jsonb_object_keys(item))<>4 or not(item?'reasonCode' and item->>'reasonCode' in ('damaged','expired','lost')))) or (kind='inventory.opening_balance' and ((select count(*) from jsonb_object_keys(item))<>3 or (item?'reasonCode'))) then return false; end if; end loop;
 elsif kind='inventory.convert' then
  if (select count(*) from jsonb_object_keys(p))<>3 or not(p?'conversionId' and p?'inputs' and p?'outputs') or not private.inventory_uuid(p->>'conversionId') or jsonb_typeof(p->'inputs')<>'array' or jsonb_typeof(p->'outputs')<>'array' or jsonb_array_length(p->'inputs') not between 1 and 10 or jsonb_array_length(p->'outputs') not between 1 and 10 then return false; end if;
  for item in select value from jsonb_array_elements(p->'inputs') union all select value from jsonb_array_elements(p->'outputs') loop
   if jsonb_typeof(item)<>'object' or not private.inventory_uuid(item->>'lineId') or not private.inventory_uuid(item->>'productId') or item->>'quantityThousandths' !~ '^[1-9][0-9]{0,13}$' or ((item?'declaredLossThousandths') and (select count(*) from jsonb_object_keys(item))<>4) or (not(item?'declaredLossThousandths') and (select count(*) from jsonb_object_keys(item))<>3) or ((item?'declaredLossThousandths') and (item->>'declaredLossThousandths') !~ '^(0|[1-9][0-9]{0,13})$') then return false; end if;
  end loop;
  if (select count(distinct value->>'lineId') from (select value from jsonb_array_elements(p->'inputs') union all select value from jsonb_array_elements(p->'outputs')) all_lines)<>jsonb_array_length(p->'inputs')+jsonb_array_length(p->'outputs') then return false; end if;
  if exists(select 1 from jsonb_array_elements(p->'inputs') x(value) where not(x.value?'declaredLossThousandths')) or exists(select 1 from jsonb_array_elements(p->'outputs') x(value) where x.value?'declaredLossThousandths') then return false; end if;
  return true;
 end if;
 return true;
exception when others then return false;
end; $function$;

create or replace function public.inventory_opening_balance(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; opening_id uuid; actor uuid; product public.products; status text; ids uuid[]; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'inventory.opening_balance'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role<>'owner' then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if; p:=env->'payload';
 if not private.inventory_payload_valid(p,'inventory.opening_balance') or jsonb_typeof(p->'openingId')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 opening_id:=(p->>'openingId')::uuid; status:=private.inventory_session_status(shop,op.shop_session_id,'opening'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 for item in select value from jsonb_array_elements(p->'lines') loop if (select count(*) from jsonb_object_keys(item))<>3 or not(item?'lineId' and item?'productId' and item?'quantityThousandths') then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if; end loop;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value);
 perform private.inventory_lock_products(shop,ids,'update');
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid; if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 -- Deliberately separate from the locking statement: READ COMMITTED refreshes this snapshot after waits.
 if exists(select 1 from public.inventory_movements m where m.shop_id=shop and m.product_id=any(ids)) or exists(select 1 from public.inventory_opening_lines l where l.shop_id=shop and l.product_id=any(ids)) then return private.inventory_result(shop,oid,'rejected','opening_already_initialized'); end if;
 if exists(select 1 from public.inventory_openings where shop_id=shop and id=opening_id) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.inventory_openings(id,shop_id,operation_id,shop_session_id,actor_user_id) values(opening_id,shop,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
   insert into public.inventory_opening_lines(id,shop_id,opening_id,product_id,unit_code,quantity) values((item->>'lineId')::uuid,shop,opening_id,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000);
   -- A zero opening initializes the product through its line alone: no zero-valued movement exists.
   if (item->>'quantityThousandths')::numeric>0 then
    insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,opening_line_id,operation_id,shop_session_id,actor_user_id) values(shop,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000,'opening_balance',(item->>'lineId')::uuid,oid,op.shop_session_id,actor);
   end if;
  end loop;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name='inventory_opening_lines_shop_id_product_id_key' then return private.inventory_result(shop,oid,'rejected','opening_already_initialized'); elsif v_constraint_name in ('inventory_openings_pkey','inventory_opening_lines_pkey','inventory_movement_opening_source_uidx') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); else raise; end if; end;
 return private.inventory_result(shop,oid,'accepted','opening_recorded','opening',opening_id);
end; $function$;

create or replace function public.inventory_convert(p_envelope jsonb) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; cid uuid; actor uuid; product public.products; status text; ids uuid[]; role_value text; loss numeric; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'inventory.convert'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role<>'owner' then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if; p:=env->'payload';
 if not private.inventory_payload_valid(p,'inventory.convert') or jsonb_typeof(p->'conversionId')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 cid:=(p->>'conversionId')::uuid; status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 if exists(select 1 from jsonb_array_elements(p->'inputs') i(value) join jsonb_array_elements(p->'outputs') o(value) on i.value->>'productId'=o.value->>'productId') or
   (select count(distinct value->>'productId') from jsonb_array_elements(p->'inputs'))<>jsonb_array_length(p->'inputs') or (select count(distinct value->>'productId') from jsonb_array_elements(p->'outputs'))<>jsonb_array_length(p->'outputs') then return private.inventory_result(shop,oid,'rejected','conversion_invalid'); end if;
 for item in select value from jsonb_array_elements(p->'inputs') union all select value from jsonb_array_elements(p->'outputs') loop
  if (select count(*) from jsonb_object_keys(item))<>(case when item?'declaredLossThousandths' then 4 else 3 end) or not(item?'lineId' and item?'productId' and item?'quantityThousandths') then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
  if item?'declaredLossThousandths' and (item->>'declaredLossThousandths') !~ '^(0|[1-9][0-9]{0,13})$' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
  if item?'declaredLossThousandths' and (item->>'declaredLossThousandths')::numeric>(item->>'quantityThousandths')::numeric then return private.inventory_result(shop,oid,'rejected','conversion_invalid'); end if;
  select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid; if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0 or (item?'declaredLossThousandths' and (item->>'declaredLossThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0) then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from (select value from jsonb_array_elements(p->'inputs') union all select value from jsonb_array_elements(p->'outputs')) x(value); perform private.inventory_lock_products(shop,ids,'update');
 if private.physical_products_uninitialized(shop,ids) then return private.inventory_result(shop,oid,'rejected','inventory_not_initialized'); end if;
 if exists(select 1 from public.inventory_conversions where shop_id=shop and id=cid) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.inventory_conversions(id,shop_id,operation_id,shop_session_id,actor_user_id) values(cid,shop,oid,op.shop_session_id,actor);
  for role_value,item in select 'input',value from jsonb_array_elements(p->'inputs') union all select 'output',value from jsonb_array_elements(p->'outputs') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid; loss:=case when role_value='input' then coalesce((item->>'declaredLossThousandths')::numeric,0)/1000 else 0 end;
   insert into public.conversion_lines(id,shop_id,conversion_id,role,product_id,unit_code,quantity,declared_loss) values((item->>'lineId')::uuid,shop,cid,role_value,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000,loss);
   insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,conversion_line_id,operation_id,shop_session_id,actor_user_id) values(shop,product.id,product.unit_code,(case when role_value='input' then -1 else 1 end)*(item->>'quantityThousandths')::numeric/1000,case when role_value='input' then 'conversion_input' else 'conversion_output' end,(item->>'lineId')::uuid,oid,op.shop_session_id,actor);
  end loop;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name in ('inventory_conversions_pkey','conversion_lines_pkey','inventory_movement_conversion_source_uidx') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); elsif v_constraint_name='conversion_lines_shop_id_conversion_id_role_product_id_key' then return private.inventory_result(shop,oid,'rejected','conversion_invalid'); else raise; end if; end;
 return private.inventory_result(shop,oid,'accepted','conversion_recorded','conversion',cid);
end; $function$;

create or replace function public.inventory_write_off(p_envelope jsonb) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; wid uuid; actor uuid; product public.products; status text; ids uuid[]; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'inventory.write_off'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role<>'owner' then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if; p:=env->'payload';
 if not private.inventory_payload_valid(p,'inventory.write_off') or jsonb_typeof(p->'writeOffId')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 wid:=(p->>'writeOffId')::uuid; status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value); perform private.inventory_lock_products(shop,ids,'share');
 if private.physical_products_uninitialized(shop,ids) then return private.inventory_result(shop,oid,'rejected','inventory_not_initialized'); end if;
 for item in select value from jsonb_array_elements(p->'lines') loop
  if (select count(*) from jsonb_object_keys(item))<>4 or not(item?'lineId' and item?'productId' and item?'quantityThousandths' and item?'reasonCode') or item->>'reasonCode' not in ('damaged','expired','lost') then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
  select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid; if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 if exists(select 1 from public.stock_write_offs where shop_id=shop and id=wid) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.stock_write_offs(id,shop_id,operation_id,shop_session_id,actor_user_id) values(wid,shop,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
   insert into public.stock_write_off_lines(id,shop_id,write_off_id,product_id,unit_code,quantity,reason_code) values((item->>'lineId')::uuid,shop,wid,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000,item->>'reasonCode');
   insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,write_off_line_id,operation_id,shop_session_id,actor_user_id) values(shop,product.id,product.unit_code,-(item->>'quantityThousandths')::numeric/1000,'write_off',(item->>'lineId')::uuid,oid,op.shop_session_id,actor);
  end loop;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name in ('stock_write_offs_pkey','stock_write_off_lines_pkey','inventory_movement_write_off_source_uidx') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); else raise; end if; end;
 return private.inventory_result(shop,oid,'accepted','write_off_recorded','write_off',wid);
end; $function$;

create or replace function public.purchase_record_emergency(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; purchase_id uuid; v_receipt_id uuid; actor uuid; product public.products; supplier_name text; raw_name text; status text; ids uuid[]; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'purchase.record_emergency'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload'; if not private.inventory_payload_valid(p,'purchase.record_emergency') or jsonb_typeof(p->'supplierName')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 raw_name:=p->>'supplierName'; if length(btrim(raw_name)) not between 1 and 120 or raw_name~'[[:cntrl:]]' or raw_name~'[0-9]{13,}' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 supplier_name:=regexp_replace(btrim(raw_name),'[[:space:]]+',' ','g'); purchase_id:=(p->>'purchaseId')::uuid; v_receipt_id:=(p->>'receiptId')::uuid;
 status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value); perform private.inventory_lock_products(shop,ids,'update');
 if private.physical_products_uninitialized(shop,ids) then return private.inventory_result(shop,oid,'rejected','inventory_not_initialized'); end if;
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid; if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 if exists(select 1 from public.purchases p0 where p0.shop_id=shop and p0.id=purchase_id) or exists(select 1 from public.receipts r where r.shop_id=shop and r.id=v_receipt_id) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_name,purchase_date) values(purchase_id,shop,oid,op.shop_session_id,actor,'emergency_local',supplier_name,(select ss.business_date from public.shop_sessions ss where ss.id=op.shop_session_id and ss.shop_id=shop));
  insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id) values(v_receipt_id,shop,purchase_id,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
   insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity) values((item->>'purchaseLineId')::uuid,shop,purchase_id,product.id,product.unit_code,product.name,(item->>'quantityThousandths')::numeric/1000);
   if item->'lineCostCents'<>'null'::jsonb then insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents) values(shop,(item->>'purchaseLineId')::uuid,(item->>'lineCostCents')::bigint); end if;
   insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity) values((item->>'receiptLineId')::uuid,shop,v_receipt_id,purchase_id,(item->>'purchaseLineId')::uuid,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000);
  end loop;
  insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id)
   select l.shop_id,l.product_id,l.unit_code,l.quantity,'receipt',l.id,oid,op.shop_session_id,actor from public.receipt_lines l where l.shop_id=shop and l.receipt_id=v_receipt_id;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name in ('purchases_pkey','receipts_pkey','purchase_lines_pkey','purchase_line_costs_pkey','receipt_lines_pkey','inventory_movement_receipt_source_uidx') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); else raise; end if; end;
 return private.finish_operation(shop,oid,'accepted','emergency_stock_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','purchase','id',purchase_id),jsonb_build_object('type','receipt','id',v_receipt_id))));
end; $function$;

create or replace function private.assert_inventory_source(target_shop uuid,target_operation uuid)
returns void language plpgsql security definer set search_path='' as $function$
declare op public.operations; bad boolean;
begin
 select * into op from public.operations where shop_id=target_shop and operation_id=target_operation;
 if not found then return; end if;
 if op.state<>'accepted' then
  if exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation)
   or exists(select 1 from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation)
   or exists(select 1 from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation)
   or exists(select 1 from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)
   or exists(select 1 from public.inventory_conversions c where c.shop_id=target_shop and c.operation_id=target_operation)
   or exists(select 1 from public.stock_write_offs w where w.shop_id=target_shop and w.operation_id=target_operation)
   or exists(select 1 from public.inventory_openings o where o.shop_id=target_shop and o.operation_id=target_operation) then
   raise exception 'non-accepted operation cannot own inventory facts' using errcode='23514';
  end if;
  return;
 end if;
 if op.operation_type='sale.create' then
  select exists(select 1 from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.sale_line_id=l.id
   where l.shop_id=target_shop and s.operation_id=target_operation and ((l.product_kind='physical' and (m.id is null or m.movement_type<>'sale' or m.quantity_delta<>-l.quantity or m.product_id<>l.product_id or m.operation_id<>s.operation_id or m.shop_session_id<>s.shop_session_id or m.actor_user_id<>s.actor_user_id)) or (l.product_kind='digital_service' and m.id is not null))) into bad;
  if bad then raise exception 'sale source movement invariant failed' using errcode='23514'; end if;
 end if;
 if op.operation_type='purchase.record' and (select count(*) from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation and p.origin='owner_procurement')<>1 then raise exception 'accepted purchase.record must own one owner purchase' using errcode='23514'; end if;
 if op.operation_type='purchase.record' and (select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<1 then raise exception 'purchase requires lines' using errcode='23514'; end if;
 if op.operation_type='purchase.record' and (select count(*) from public.purchase_line_costs c join public.purchase_lines l on l.shop_id=c.shop_id and l.id=c.purchase_line_id join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<>(select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation) then raise exception 'purchase lines require costs' using errcode='23514'; end if;
 if op.operation_type='purchase.record' and (exists(select 1 from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation) or exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation)) then raise exception 'purchase.record has no receipt or movement' using errcode='23514'; end if;
 if op.operation_type='purchase.receive' and (select count(*) from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)<>1 then raise exception 'accepted purchase.receive must own one receipt' using errcode='23514'; end if;
 if op.operation_type in ('purchase.receive','purchase.record_emergency') and (select count(*) from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where r.shop_id=target_shop and r.operation_id=target_operation)<1 then raise exception 'receipt requires lines' using errcode='23514'; end if;
 if op.operation_type in ('purchase.receive','purchase.record_emergency') and exists(select 1 from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.receipt_line_id=l.id where r.shop_id=target_shop and r.operation_id=target_operation and (m.id is null or m.movement_type<>'receipt' or m.quantity_delta<>l.quantity or m.product_id<>l.product_id or m.operation_id<>r.operation_id or m.shop_session_id<>r.shop_session_id or m.actor_user_id<>r.actor_user_id)) then raise exception 'receipt movement invariant failed' using errcode='23514'; end if;
 if op.operation_type='purchase.record_emergency' and ((select count(*) from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation and p.origin='emergency_local')<>1 or (select count(*) from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)<>1 or (select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<>(select count(*) from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where r.shop_id=target_shop and r.operation_id=target_operation)) then raise exception 'emergency purchase pairing invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.convert' and ((select count(*) from public.inventory_conversions c where c.shop_id=target_shop and c.operation_id=target_operation)<>1 or (select count(*) from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id where c.shop_id=target_shop and c.operation_id=target_operation and l.role='input')<1 or (select count(*) from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id where c.shop_id=target_shop and c.operation_id=target_operation and l.role='output')<1) then raise exception 'conversion shape invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.convert' and exists(select 1 from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.conversion_line_id=l.id where c.shop_id=target_shop and c.operation_id=target_operation and (m.id is null or m.product_id<>l.product_id or m.operation_id<>c.operation_id or m.shop_session_id<>c.shop_session_id or m.actor_user_id<>c.actor_user_id or (l.role='input' and (m.movement_type<>'conversion_input' or m.quantity_delta<>-l.quantity)) or (l.role='output' and (m.movement_type<>'conversion_output' or m.quantity_delta<>l.quantity)))) then raise exception 'conversion movement invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.write_off' and ((select count(*) from public.stock_write_offs w where w.shop_id=target_shop and w.operation_id=target_operation)<>1 or (select count(*) from public.stock_write_off_lines l join public.stock_write_offs w on w.shop_id=l.shop_id and w.id=l.write_off_id where w.shop_id=target_shop and w.operation_id=target_operation)<1) then raise exception 'write-off shape invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.write_off' and exists(select 1 from public.stock_write_off_lines l join public.stock_write_offs w on w.shop_id=l.shop_id and w.id=l.write_off_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.write_off_line_id=l.id where w.shop_id=target_shop and w.operation_id=target_operation and (m.id is null or m.movement_type<>'write_off' or m.quantity_delta<>-l.quantity or m.product_id<>l.product_id or m.operation_id<>w.operation_id or m.shop_session_id<>w.shop_session_id or m.actor_user_id<>w.actor_user_id)) then raise exception 'write-off movement invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.opening_balance' and ((select count(*) from public.inventory_openings o where o.shop_id=target_shop and o.operation_id=target_operation)<>1 or (select count(*) from public.inventory_opening_lines l join public.inventory_openings o on o.shop_id=l.shop_id and o.id=l.opening_id where o.shop_id=target_shop and o.operation_id=target_operation)<1) then raise exception 'opening shape invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.opening_balance' and exists(select 1 from public.inventory_opening_lines l join public.inventory_openings o on o.shop_id=l.shop_id and o.id=l.opening_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.opening_line_id=l.id where o.shop_id=target_shop and o.operation_id=target_operation and ((l.quantity=0 and m.id is not null) or (l.quantity>0 and (m.id is null or m.movement_type<>'opening_balance' or m.quantity_delta<>l.quantity or m.product_id<>l.product_id or m.operation_id<>o.operation_id or m.shop_session_id<>o.shop_session_id or m.actor_user_id<>o.actor_user_id)))) then raise exception 'opening movement invariant failed' using errcode='23514'; end if;
 if exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation and
  ((m.sale_line_id is not null and not exists(select 1 from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id where l.shop_id=m.shop_id and l.id=m.sale_line_id and s.operation_id=m.operation_id and m.movement_type='sale' and m.quantity_delta=-l.quantity)) or
   (m.receipt_line_id is not null and not exists(select 1 from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where l.shop_id=m.shop_id and l.id=m.receipt_line_id and r.operation_id=m.operation_id and m.movement_type='receipt' and m.quantity_delta=l.quantity)) or
   (m.conversion_line_id is not null and not exists(select 1 from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id where l.shop_id=m.shop_id and l.id=m.conversion_line_id and c.operation_id=m.operation_id and ((l.role='input' and m.movement_type='conversion_input' and m.quantity_delta=-l.quantity) or (l.role='output' and m.movement_type='conversion_output' and m.quantity_delta=l.quantity)))) or
   (m.write_off_line_id is not null and not exists(select 1 from public.stock_write_off_lines l join public.stock_write_offs w on w.shop_id=l.shop_id and w.id=l.write_off_id where l.shop_id=m.shop_id and l.id=m.write_off_line_id and w.operation_id=m.operation_id and m.movement_type='write_off' and m.quantity_delta=-l.quantity)) or
   (m.opening_line_id is not null and not exists(select 1 from public.inventory_opening_lines l join public.inventory_openings o on o.shop_id=l.shop_id and o.id=l.opening_id where l.shop_id=m.shop_id and l.id=m.opening_line_id and o.operation_id=m.operation_id and m.movement_type='opening_balance' and m.quantity_delta=l.quantity)))) then raise exception 'orphan inventory movement' using errcode='23514'; end if;
end; $function$;

-- Ordinary expected-purchase receiving (Sprint 11.4 I13–I24): owner_procurement origin only,
-- sorted purchase-line then product FOR UPDATE locks, fresh initialization and remaining reads,
-- all-or-nothing writes. Remaining is never clipped and never falls back to emergency purchase.
create or replace function public.purchase_receive(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; v_receipt_id uuid; actor uuid; purchase public.purchases; line public.purchase_lines; product public.products; status text; ids uuid[]; v_purchase_line_id uuid; remaining_qty numeric; requested_qty numeric; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'purchase.receive'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid;
 env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload'; if not private.inventory_payload_valid(p,'purchase.receive') or coalesce(jsonb_typeof(p->'receiptId'),'')<>'string' or coalesce(jsonb_typeof(p->'purchaseId'),'')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 v_receipt_id:=(p->>'receiptId')::uuid; status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select * into purchase from public.purchases where shop_id=shop and id=(p->>'purchaseId')::uuid;
 -- Emergency/local purchases are never ordinary receipt targets; the server does not rely on UI filtering.
 if not found or purchase.origin<>'owner_procurement' then return private.inventory_result(shop,oid,'rejected','purchase_not_found'); end if;
 if exists(select 1 from jsonb_array_elements(p->'lines') x(value) where not exists(select 1 from public.purchase_lines l where l.shop_id=shop and l.purchase_id=purchase.id and l.id=(x.value->>'purchaseLineId')::uuid)) then return private.inventory_result(shop,oid,'rejected','purchase_line_not_found'); end if;
 -- Lock order: session (above), purchase lines sorted FOR UPDATE, then products sorted FOR UPDATE.
 for v_purchase_line_id in select distinct (x.value->>'purchaseLineId')::uuid from jsonb_array_elements(p->'lines') x(value) order by 1 loop
  perform 1 from public.purchase_lines l where l.shop_id=shop and l.id=v_purchase_line_id for update;
 end loop;
 select array_agg(distinct l.product_id order by l.product_id) into ids from jsonb_array_elements(p->'lines') x(value) join public.purchase_lines l on l.shop_id=shop and l.id=(x.value->>'purchaseLineId')::uuid;
 perform private.inventory_lock_products(shop,ids,'update');
 -- Fresh statement after both lock sets: initialization is a canonical opening, never a receipt.
 if private.physical_products_uninitialized(shop,ids) then return private.inventory_result(shop,oid,'rejected','inventory_not_initialized'); end if;
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into line from public.purchase_lines where shop_id=shop and id=(item->>'purchaseLineId')::uuid;
  select * into product from public.products where id=line.product_id and shop_id=shop;
  if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=line.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 -- Remaining = ordered - accepted receipt lines, read in a fresh statement after the locks.
 for item in select value from jsonb_array_elements(p->'lines') loop
  select l.quantity-coalesce((select sum(rl.quantity) from public.receipt_lines rl where rl.shop_id=shop and rl.purchase_line_id=l.id),0) into remaining_qty
   from public.purchase_lines l where l.shop_id=shop and l.id=(item->>'purchaseLineId')::uuid;
  requested_qty:=(item->>'quantityThousandths')::numeric/1000;
  if requested_qty>remaining_qty then return private.inventory_result(shop,oid,'rejected','quantity_exceeds_remaining'); end if;
 end loop;
 if exists(select 1 from public.receipts r where r.shop_id=shop and r.id=v_receipt_id) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id) values(v_receipt_id,shop,purchase.id,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into line from public.purchase_lines where shop_id=shop and id=(item->>'purchaseLineId')::uuid;
   insert into public.receipt_lines(id,shop_id,receipt_id,purchase_id,purchase_line_id,product_id,unit_code,quantity)
    values((item->>'receiptLineId')::uuid,shop,v_receipt_id,purchase.id,line.id,line.product_id,line.unit_code,(item->>'quantityThousandths')::numeric/1000);
  end loop;
  insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,receipt_line_id,operation_id,shop_session_id,actor_user_id)
   select l.shop_id,l.product_id,l.unit_code,l.quantity,'receipt',l.id,oid,op.shop_session_id,actor from public.receipt_lines l where l.shop_id=shop and l.receipt_id=v_receipt_id;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name in ('receipts_pkey','receipt_lines_pkey','inventory_movement_receipt_source_uidx') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); else raise; end if; end;
 return private.inventory_result(shop,oid,'accepted','receipt_recorded','receipt',v_receipt_id);
end; $function$;

revoke all on function private.physical_products_uninitialized(uuid,uuid[]) from public,anon,authenticated;

commit;
