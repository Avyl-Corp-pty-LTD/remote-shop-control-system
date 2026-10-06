begin;

create function private.parse_sale_payload_v1(value jsonb)
returns jsonb language plpgsql immutable set search_path = ''
as $function$
declare line jsonb; key text; mode text; line_count integer; seen_ids uuid[] := array[]::uuid[];
begin
  if value is null or jsonb_typeof(value) <> 'object'
     or (select count(*) from jsonb_object_keys(value)) <> 2
     or not (value ? 'saleId' and value ? 'lines')
     or jsonb_typeof(value->'saleId') <> 'string'
     or value->>'saleId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or jsonb_typeof(value->'lines') <> 'array' then
    return null;
  end if;
  line_count := jsonb_array_length(value->'lines');
  if line_count < 1 or line_count > 100 then return null; end if;
  for line in select e.value from jsonb_array_elements(value->'lines') with ordinality e(value,ord) order by e.ord loop
    if jsonb_typeof(line) <> 'object'
       or jsonb_typeof(line->'lineId') <> 'string'
       or coalesce(line->>'lineId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       or jsonb_typeof(line->'productId') <> 'string'
       or coalesce(line->>'productId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       or jsonb_typeof(line->'pricingMode') <> 'string' then return null; end if;
    mode := line->>'pricingMode';
    if mode = 'fixed' then
      if (select count(*) from jsonb_object_keys(line)) <> 6
         or not (line ? 'quantityThousandths' and line ? 'priceId' and line ? 'expectedLineTotalCents')
         or jsonb_typeof(line->'quantityThousandths') <> 'string'
         or coalesce(line->>'quantityThousandths','') !~ '^[1-9][0-9]{0,13}$'
         or (line->>'quantityThousandths')::numeric > 99999999999999
         or jsonb_typeof(line->'priceId') <> 'string'
         or coalesce(line->>'priceId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         or jsonb_typeof(line->'expectedLineTotalCents') <> 'string'
         or coalesce(line->>'expectedLineTotalCents','') !~ '^[1-9][0-9]{0,18}$'
         or (line->>'expectedLineTotalCents')::numeric > 9223372036854775807 then return null; end if;
    elsif mode = 'entered_at_sale' then
      if (select count(*) from jsonb_object_keys(line)) <> 5
         or not (line ? 'quantityThousandths' and line ? 'unitPriceCents')
         or jsonb_typeof(line->'quantityThousandths') <> 'string'
         or line->>'quantityThousandths' <> '1000'
         or jsonb_typeof(line->'unitPriceCents') <> 'string'
         or coalesce(line->>'unitPriceCents','') !~ '^[1-9][0-9]{0,18}$'
         or (line->>'unitPriceCents')::numeric > 9223372036854775807 then return null; end if;
    else return null; end if;
    if (line->>'lineId')::uuid = any(seen_ids) then return null; end if;
    seen_ids := array_append(seen_ids,(line->>'lineId')::uuid);
  end loop;
  return value;
exception when others then return null;
end;
$function$;

create function private.sale_result(target_shop_id uuid, target_operation_id uuid, target_state text, target_code text, target_metadata jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
begin
  return private.finish_operation(target_shop_id,target_operation_id,target_state,target_code,target_metadata);
end;
$function$;

create function public.create_sale(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare
  started jsonb; parsed jsonb; payload jsonb; line jsonb; product_row public.products; price_row public.product_prices;
  session_row public.shop_sessions; operation_row public.operations; actor uuid; op_id uuid; shop uuid;
  sale_id uuid; line_id uuid; v_product_id uuid; price_id uuid; mode_text text; quantity_value numeric;
  quantity_thousandths numeric; unit_price numeric; line_total numeric; total_value numeric := 0;
  line_no integer; result_lines jsonb := '[]'::jsonb; line_data jsonb; expected numeric;
  code text; state_value text; existing boolean;
begin
  started := private.begin_operation(p_envelope,'sale.create');
  if started->>'kind' <> 'execute' then return started; end if;
  op_id := (started->>'operationId')::uuid;
  parsed := private.parse_operation_envelope(p_envelope);
  shop := (parsed->>'shop_id')::uuid;
  actor := (select auth.uid());
  select o.* into operation_row from public.operations o where o.shop_id=shop and o.operation_id=op_id;
  if operation_row.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then
    return private.sale_result(shop,op_id,'rejected','not_authorized');
  end if;
  payload := private.parse_sale_payload_v1(parsed->'payload');
  if payload is null then return private.sale_result(shop,op_id,'rejected','invalid_payload'); end if;
  sale_id := (payload->>'saleId')::uuid;

  select s.* into session_row from public.shop_sessions s
    where s.id=operation_row.shop_session_id and s.shop_id=shop for share;
  if not found then return private.sale_result(shop,op_id,'awaiting_dependencies','session_unresolved'); end if;
  if session_row.state <> 'active' then return private.sale_result(shop,op_id,'needs_attention','session_not_active'); end if;

  -- Lock each referenced product once in stable UUID order.
  for v_product_id in
    select distinct (l.value->>'productId')::uuid
    from jsonb_array_elements(payload->'lines') l(value)
    order by (l.value->>'productId')::uuid
  loop
    perform 1 from public.products p where p.id=v_product_id and p.shop_id=shop for share;
  end loop;

  if exists(select 1 from public.sales s where s.shop_id=shop and s.id=sale_id) then
    return private.sale_result(shop,op_id,'rejected','sale_id_conflict');
  end if;
  if exists (
    select 1 from public.sale_lines sl
    join jsonb_array_elements(payload->'lines') l(value)
      on sl.id=(l.value->>'lineId')::uuid
    where sl.shop_id=shop
  ) then return private.sale_result(shop,op_id,'rejected','line_id_conflict'); end if;

  line_no := 0;
  for line in select e.value from jsonb_array_elements(payload->'lines') with ordinality e(value,ord) order by e.ord loop
    line_no := line_no + 1;
    line_id := (line->>'lineId')::uuid;
    v_product_id := (line->>'productId')::uuid;
    mode_text := line->>'pricingMode';
    select p.* into product_row from public.products p where p.id=v_product_id and p.shop_id=shop;
    if not found then return private.sale_result(shop,op_id,'rejected','product_not_found'); end if;
    if product_row.pricing_mode::text <> mode_text then return private.sale_result(shop,op_id,'rejected','line_pricing_mode_mismatch'); end if;
    if not product_row.is_active then return private.sale_result(shop,op_id,'needs_attention','product_inactive'); end if;

    quantity_thousandths := (line->>'quantityThousandths')::numeric;
    quantity_value := quantity_thousandths / 1000;
    if quantity_thousandths % power(10::numeric,3-(select u.max_decimals from public.units u where u.code=product_row.unit_code)) <> 0 then
      return private.sale_result(shop,op_id,'rejected','quantity_invalid_for_unit');
    end if;
    if mode_text='fixed' then
      price_id := (line->>'priceId')::uuid;
      select pp.* into price_row from public.product_prices pp
        where pp.id=price_id and pp.product_id=v_product_id and pp.shop_id=shop for share;
      if not found then return private.sale_result(shop,op_id,'rejected','price_reference_invalid'); end if;
      if price_row.superseded_at is not null then return private.sale_result(shop,op_id,'needs_attention','price_superseded'); end if;
      unit_price := price_row.price_cents::numeric;
      line_total := floor((quantity_thousandths*unit_price+500)/1000);
      if line_total < 1 then return private.sale_result(shop,op_id,'rejected','line_amount_invalid'); end if;
      if line_total > 9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
      expected := (line->>'expectedLineTotalCents')::numeric;
      if expected <> line_total then return private.sale_result(shop,op_id,'needs_attention','line_total_mismatch'); end if;
      line_data := jsonb_build_object('id',line_id,'line_number',line_no,'product_id',v_product_id,'product_name',product_row.name,
        'product_kind',product_row.kind,'unit_code',product_row.unit_code,'pricing_mode',product_row.pricing_mode,
        'quantity',quantity_value,'unit_price_cents',unit_price,'line_total_cents',line_total,'product_price_id',price_id);
    else
      unit_price := (line->>'unitPriceCents')::numeric;
      line_total := unit_price;
      if line_total > 9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
      line_data := jsonb_build_object('id',line_id,'line_number',line_no,'product_id',v_product_id,'product_name',product_row.name,
        'product_kind',product_row.kind,'unit_code',product_row.unit_code,'pricing_mode',product_row.pricing_mode,
        'quantity',1,'unit_price_cents',unit_price,'line_total_cents',line_total,'product_price_id',null);
    end if;
    total_value := total_value + line_total;
    if total_value > 9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
    result_lines := result_lines || jsonb_build_array(line_data);
  end loop;

  perform set_config('avyl.sale_write',shop::text||':'||op_id::text,true);
  begin
    insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents)
      values(sale_id,shop,op_id,operation_row.shop_session_id,actor,total_value::bigint);
    insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,
      quantity,unit_price_cents,line_total_cents,product_price_id)
    select (x->>'id')::uuid,shop,sale_id,(x->>'line_number')::smallint,(x->>'product_id')::uuid,x->>'product_name',
      (x->>'product_kind')::public.product_kind,x->>'unit_code',(x->>'pricing_mode')::public.pricing_mode,
      (x->>'quantity')::numeric,(x->>'unit_price_cents')::bigint,(x->>'line_total_cents')::bigint,nullif(x->>'product_price_id','')::uuid
      from jsonb_array_elements(result_lines) x;
  exception when unique_violation then
    get stacked diagnostics code = constraint_name;
    if code='sales_pkey' then
      return private.sale_result(shop,op_id,'rejected','sale_id_conflict');
    elsif code='sale_lines_pkey' then
      return private.sale_result(shop,op_id,'rejected','line_id_conflict');
    else raise; end if;
  end;
  return private.sale_result(shop,op_id,'accepted','sale_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','sale','id',sale_id))));
end;
$function$;

insert into public.operation_types(code,min_payload_version,max_payload_version) values('sale.create',1,1);

revoke all on function private.parse_sale_payload_v1(jsonb), private.sale_result(uuid,uuid,text,text,jsonb) from public,anon,authenticated;
revoke all on function public.create_sale(jsonb) from public,anon,authenticated;
grant execute on function public.create_sale(jsonb) to authenticated;

commit;
