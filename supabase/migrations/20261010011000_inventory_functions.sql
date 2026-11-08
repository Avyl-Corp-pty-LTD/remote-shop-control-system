begin;

create or replace function public.create_product(
 p_product_id uuid,p_shop_id uuid,p_name text,p_kind public.product_kind,
 p_unit_code text,p_pricing_mode public.pricing_mode,p_price_id uuid,p_price_cents bigint
) returns public.products language plpgsql security definer set search_path='' as $function$
declare actor uuid; result public.products; existing public.products; normalized text;
begin
 actor:=private.require_catalogue_owner(p_shop_id);
 if (p_pricing_mode='fixed' and (p_price_id is null or p_price_cents is null)) or
    (p_pricing_mode in ('entered_at_sale','not_for_sale') and (p_price_id is not null or p_price_cents is not null)) then
  raise exception 'invalid_pricing_arguments' using errcode='P0001'; end if;
 if not ((p_kind='physical' and p_pricing_mode in ('fixed','not_for_sale')) or
         (p_kind='digital_service' and p_unit_code='each' and p_pricing_mode in ('fixed','entered_at_sale'))) then
  raise exception 'invalid_product_rules' using errcode='P0001'; end if;
 if p_name is null or length(btrim(p_name)) not between 1 and 120 then raise exception 'invalid_product_name' using errcode='P0001'; end if;
 normalized:=regexp_replace(btrim(p_name),'[[:space:]]+',' ','g');
 select p.* into existing from public.products p where p.id=p_product_id;
 if found then
  if existing.shop_id=p_shop_id and existing.name=normalized and existing.kind=p_kind and existing.unit_code=p_unit_code and existing.pricing_mode=p_pricing_mode and
    ((p_pricing_mode in ('entered_at_sale','not_for_sale') and not exists(select 1 from public.product_prices pp where pp.product_id=p_product_id)) or
     exists(select 1 from public.product_prices pp where pp.id=p_price_id and pp.product_id=p_product_id and pp.shop_id=p_shop_id and pp.price_cents=p_price_cents)) then return existing; end if;
  raise exception 'product_id_conflict' using errcode='P0001'; end if;
 if p_price_cents is not null and p_price_cents<=0 then raise exception 'invalid_price' using errcode='P0001'; end if;
 perform set_config('avyl.catalogue_write','trusted',true);
 begin
  insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by) values(p_product_id,p_shop_id,normalized,p_kind,p_unit_code,p_pricing_mode,actor,actor) returning * into result;
 exception when unique_violation then raise exception 'product_conflict' using errcode='P0001'; end;
 if p_pricing_mode='fixed' then
  begin insert into public.product_prices(id,product_id,shop_id,price_cents,effective_from,created_by) values(p_price_id,p_product_id,p_shop_id,p_price_cents,clock_timestamp(),actor);
  exception when unique_violation then raise exception 'price_id_conflict' using errcode='P0001'; end;
 end if;
 perform set_config('avyl.catalogue_write','untrusted',true); return result;
end; $function$;

-- Forward replacement preserves the Sprint 6 payload and outcome contract.
create or replace function public.create_sale(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
#variable_conflict use_variable
declare
  started jsonb; parsed jsonb; payload jsonb; line jsonb; item jsonb; product_row public.products; price_row public.product_prices;
  session_row public.shop_sessions; operation_row public.operations; actor uuid; op_id uuid; shop uuid;
  sale_id uuid; line_id uuid; v_product_id uuid; price_id uuid; mode_text text; quantity_value numeric;
  quantity_thousandths numeric; unit_price numeric; line_total numeric; total_value numeric := 0;
  line_no integer; result_lines jsonb := '[]'::jsonb; line_data jsonb; expected numeric;
  code text;
begin
  started := private.begin_operation(p_envelope,'sale.create');
  if started->>'kind' <> 'execute' then return started; end if;
  op_id := (started->>'operationId')::uuid;
  parsed := private.parse_operation_envelope(p_envelope);
  shop := (parsed->>'shop_id')::uuid;
  actor := (select auth.uid());
  select o.* into operation_row from public.operations o where o.shop_id=shop and o.operation_id=op_id;
  if operation_row.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.sale_result(shop,op_id,'rejected','not_authorized'); end if;
  payload := private.parse_sale_payload_v1(parsed->'payload');
  if payload is null then return private.sale_result(shop,op_id,'rejected','invalid_payload'); end if;
  sale_id := (payload->>'saleId')::uuid;
  select s.* into session_row from public.shop_sessions s where s.id=operation_row.shop_session_id and s.shop_id=shop for share;
  if not found then return private.sale_result(shop,op_id,'awaiting_dependencies','session_unresolved'); end if;
  if session_row.state<>'active' then return private.sale_result(shop,op_id,'needs_attention','session_not_active'); end if;
  for v_product_id in select distinct (l.value->>'productId')::uuid from jsonb_array_elements(payload->'lines') l(value) order by (l.value->>'productId')::uuid loop
    perform 1 from public.products p where p.id=v_product_id and p.shop_id=shop for share;
  end loop;
  if exists(select 1 from public.sales s where s.shop_id=shop and s.id=sale_id) then return private.sale_result(shop,op_id,'rejected','sale_id_conflict'); end if;
  if exists(select 1 from public.sale_lines sl join jsonb_array_elements(payload->'lines') l(value) on sl.id=(l.value->>'lineId')::uuid where sl.shop_id=shop) then return private.sale_result(shop,op_id,'rejected','line_id_conflict'); end if;
  line_no:=0;
  for line in select e.value from jsonb_array_elements(payload->'lines') with ordinality e(value,ord) order by e.ord loop
    line_no:=line_no+1; line_id:=(line->>'lineId')::uuid; v_product_id:=(line->>'productId')::uuid; mode_text:=line->>'pricingMode';
    select p.* into product_row from public.products p where p.id=v_product_id and p.shop_id=shop;
    if not found then return private.sale_result(shop,op_id,'rejected','product_not_found'); end if;
    if product_row.pricing_mode='not_for_sale' then return private.sale_result(shop,op_id,'rejected','product_not_sellable'); end if;
    if product_row.pricing_mode::text<>mode_text then return private.sale_result(shop,op_id,'rejected','line_pricing_mode_mismatch'); end if;
    if not product_row.is_active then return private.sale_result(shop,op_id,'needs_attention','product_inactive'); end if;
    quantity_thousandths:=(line->>'quantityThousandths')::numeric; quantity_value:=quantity_thousandths/1000;
    if quantity_thousandths%power(10::numeric,3-(select u.max_decimals from public.units u where u.code=product_row.unit_code))<>0 then return private.sale_result(shop,op_id,'rejected','quantity_invalid_for_unit'); end if;
    if mode_text='fixed' then
      price_id:=(line->>'priceId')::uuid;
      select pp.* into price_row from public.product_prices pp where pp.id=price_id and pp.product_id=v_product_id and pp.shop_id=shop for share;
      if not found then return private.sale_result(shop,op_id,'rejected','price_reference_invalid'); end if;
      if price_row.superseded_at is not null then return private.sale_result(shop,op_id,'needs_attention','price_superseded'); end if;
      unit_price:=price_row.price_cents::numeric; line_total:=floor((quantity_thousandths*unit_price+500)/1000);
      if line_total<1 then return private.sale_result(shop,op_id,'rejected','line_amount_invalid'); end if;
      if line_total>9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
      expected:=(line->>'expectedLineTotalCents')::numeric;
      if expected<>line_total then return private.sale_result(shop,op_id,'needs_attention','line_total_mismatch'); end if;
      line_data:=jsonb_build_object('id',line_id,'line_number',line_no,'product_id',v_product_id,'product_name',product_row.name,'product_kind',product_row.kind,'unit_code',product_row.unit_code,'pricing_mode',product_row.pricing_mode,'quantity',quantity_value,'unit_price_cents',unit_price,'line_total_cents',line_total,'product_price_id',price_id);
    else
      unit_price:=(line->>'unitPriceCents')::numeric; line_total:=unit_price;
      if line_total>9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
      line_data:=jsonb_build_object('id',line_id,'line_number',line_no,'product_id',v_product_id,'product_name',product_row.name,'product_kind',product_row.kind,'unit_code',product_row.unit_code,'pricing_mode',product_row.pricing_mode,'quantity',1,'unit_price_cents',unit_price,'line_total_cents',line_total,'product_price_id',null);
    end if;
    total_value:=total_value+line_total;
    if total_value>9223372036854775807 then return private.sale_result(shop,op_id,'rejected','amount_out_of_range'); end if;
    result_lines:=result_lines||jsonb_build_array(line_data);
  end loop;
  perform set_config('avyl.sale_write',shop::text||':'||op_id::text,true);
  perform set_config('avyl.inventory_write',shop::text||':'||op_id::text,true);
  begin
    insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents) values(sale_id,shop,op_id,operation_row.shop_session_id,actor,total_value::bigint);
    insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
      select (x->>'id')::uuid,shop,sale_id,(x->>'line_number')::smallint,(x->>'product_id')::uuid,x->>'product_name',(x->>'product_kind')::public.product_kind,x->>'unit_code',(x->>'pricing_mode')::public.pricing_mode,(x->>'quantity')::numeric,(x->>'unit_price_cents')::bigint,(x->>'line_total_cents')::bigint,nullif(x->>'product_price_id','')::uuid from jsonb_array_elements(result_lines) x;
    insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id)
      select sl.shop_id,sl.product_id,sl.product_kind,sl.unit_code,-sl.quantity,'sale',sl.id,op_id,operation_row.shop_session_id,actor
      from public.sale_lines sl where sl.shop_id=shop and sl.sale_id=sale_id and sl.product_kind='physical'
        and not exists(select 1 from public.inventory_movements existing where existing.shop_id=sl.shop_id and existing.sale_line_id=sl.id);
  exception when unique_violation then
    get stacked diagnostics code=constraint_name;
    if code='sales_pkey' then return private.sale_result(shop,op_id,'rejected','sale_id_conflict');
    elsif code='sale_lines_pkey' then return private.sale_result(shop,op_id,'rejected','line_id_conflict');
    else raise; end if;
  end;
  return private.sale_result(shop,op_id,'accepted','sale_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','sale','id',sale_id))));
end; $function$;

create function private.inventory_result(target_shop uuid,target_operation uuid,target_state text,target_code text,target_type text default null,target_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare metadata jsonb:='{}'::jsonb;
begin
 if target_state='accepted' and target_type is not null then metadata:=jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type',target_type,'id',target_id))); end if;
 return private.finish_operation(target_shop,target_operation,target_state,target_code,metadata);
end; $function$;

create function private.inventory_uuid(value text) returns boolean language sql immutable set search_path='' as $function$
 select coalesce(value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',false)
$function$;
create function private.inventory_payload_valid(p jsonb,kind text) returns boolean language plpgsql immutable set search_path='' as $function$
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
  for item in select value from jsonb_array_elements(p->'lines') loop if jsonb_typeof(item)<>'object' or not private.inventory_uuid(item->>'lineId') or not private.inventory_uuid(item->>'productId') or item->>'quantityThousandths' !~ '^[1-9][0-9]{0,13}$' or (kind='inventory.write_off' and ((select count(*) from jsonb_object_keys(item))<>4 or not(item?'reasonCode' and item->>'reasonCode' in ('damaged','expired','lost')))) or (kind='inventory.opening_balance' and ((select count(*) from jsonb_object_keys(item))<>3 or (item?'reasonCode'))) then return false; end if; end loop;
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

create function private.inventory_lock_products(target_shop uuid, ids uuid[], lock_mode text default 'share') returns void language plpgsql security definer set search_path='' as $function$
declare product uuid;
begin
 for product in select distinct unnest(ids) order by 1 loop
  if lock_mode='update' then perform 1 from public.products p where p.shop_id=target_shop and p.id=product for update;
  else perform 1 from public.products p where p.shop_id=target_shop and p.id=product for share; end if;
 end loop;
end; $function$;

create function private.inventory_session_status(target_shop uuid,target_session uuid,requirement text) returns text language plpgsql security definer set search_path='' as $function$
declare s public.shop_sessions; current_session uuid;
begin
 select * into s from public.shop_sessions where id=target_session and shop_id=target_shop for share;
 if not found then return 'session_not_current'; end if;
 if requirement='active' then return case when s.state='active' then null else 'session_not_active' end; end if;
 if requirement='opening' and s.state='closing' then return 'session_not_active'; end if;
 select ss.id into current_session from public.shop_sessions ss where ss.shop_id=target_shop and ss.state<>'closed' order by ss.opened_at desc,ss.id desc limit 1;
 if current_session is null then select ss.id into current_session from public.shop_sessions ss where ss.shop_id=target_shop order by ss.opened_at desc,ss.id desc limit 1; end if;
 if current_session is distinct from target_session then return 'session_not_current'; end if;
 return null;
end; $function$;

create function public.create_supplier(p_supplier_id uuid,p_shop_id uuid,p_name text) returns public.suppliers language plpgsql security definer set search_path='' as $function$
declare actor uuid:= (select auth.uid()); result public.suppliers;
begin
 perform private.require_catalogue_owner(p_shop_id);
 if p_name is null or length(btrim(p_name)) not between 1 and 120 then raise exception 'invalid_supplier_name' using errcode='P0001'; end if;
 select * into result from public.suppliers where shop_id=p_shop_id and id=p_supplier_id;
 if found then if result.name=regexp_replace(btrim(p_name),'[[:space:]]+',' ','g') then return result; end if; raise exception 'supplier_id_conflict' using errcode='P0001'; end if;
 perform set_config('avyl.supplier_write',p_shop_id::text||':'||p_supplier_id::text,true);
 insert into public.suppliers(shop_id,id,name,created_by,updated_by) values(p_shop_id,p_supplier_id,p_name,actor,actor) returning * into result; return result;
end; $function$;
create function public.rename_supplier(p_supplier_id uuid,p_name text) returns public.suppliers language plpgsql security definer set search_path='' as $function$
declare result public.suppliers; actor uuid:=(select auth.uid());
begin
 select * into result from public.suppliers where id=p_supplier_id;
 if not found then raise exception 'supplier_not_found' using errcode='P0002'; end if;
 if not exists(select 1 from public.shop_memberships m where m.shop_id=result.shop_id and m.user_id=actor) then raise exception 'supplier_not_found' using errcode='P0002'; end if;
 perform private.require_catalogue_owner(result.shop_id);
 if p_name is null or length(btrim(p_name)) not between 1 and 120 then raise exception 'invalid_supplier_name' using errcode='P0001'; end if;
 perform set_config('avyl.supplier_write',result.shop_id::text||':'||p_supplier_id::text,true);
 update public.suppliers set name=regexp_replace(btrim(p_name),'[[:space:]]+',' ','g'),updated_at=clock_timestamp(),updated_by=actor where shop_id=result.shop_id and id=p_supplier_id returning * into result; return result;
end; $function$;
create function public.set_supplier_active(p_supplier_id uuid,p_is_active boolean) returns public.suppliers language plpgsql security definer set search_path='' as $function$
declare result public.suppliers; actor uuid:=(select auth.uid());
begin
 select * into result from public.suppliers where id=p_supplier_id;
 if not found then raise exception 'supplier_not_found' using errcode='P0002'; end if;
 if not exists(select 1 from public.shop_memberships m where m.shop_id=result.shop_id and m.user_id=actor) then raise exception 'supplier_not_found' using errcode='P0002'; end if;
 perform private.require_catalogue_owner(result.shop_id);
 perform set_config('avyl.supplier_write',result.shop_id::text||':'||p_supplier_id::text,true);
 update public.suppliers set is_active=p_is_active,updated_at=clock_timestamp(),updated_by=actor where shop_id=result.shop_id and id=p_supplier_id returning * into result; return result;
end; $function$;

create function public.purchase_record(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; actor uuid; entity uuid; supplier public.suppliers; product public.products; status text; ids uuid[]:='{}'; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'purchase.record'); if started->>'kind'<>'execute' then return started; end if;
 oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid());
 select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role<>'owner' then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload'; if not private.inventory_payload_valid(p,'purchase.record') or coalesce(jsonb_typeof(p->'purchaseId'),'')<>'string' or coalesce(jsonb_typeof(p->'supplierId'),'')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 entity:=(p->>'purchaseId')::uuid;
 status:=private.inventory_session_status(shop,op.shop_session_id,'current'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select * into supplier from public.suppliers where shop_id=shop and id=(p->>'supplierId')::uuid and is_active;
 if not found then return private.inventory_result(shop,oid,'rejected','supplier_not_found'); end if;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value);
 perform private.inventory_lock_products(shop,ids,'share');
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
  if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=product.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
 end loop;
 if exists(select 1 from public.purchases where shop_id=shop and id=entity) or exists(select 1 from jsonb_array_elements(p->'lines') x(value) join public.purchase_lines l on l.shop_id=shop and l.id=(x.value->>'lineId')::uuid) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_id,supplier_name,purchase_date)
   values(entity,shop,oid,op.shop_session_id,actor,'owner_procurement',supplier.id,supplier.name,(p->>'purchaseDate')::date);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
   insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity)
    values((item->>'lineId')::uuid,shop,entity,product.id,product.unit_code,product.name,(item->>'quantityThousandths')::numeric/1000);
   insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents) values(shop,(item->>'lineId')::uuid,(item->>'lineCostCents')::bigint);
  end loop;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name in ('purchases_pkey','purchase_lines_pkey','purchase_line_costs_pkey') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); else raise; end if; end;
 return private.inventory_result(shop,oid,'accepted','purchase_recorded','purchase',entity);
end; $function$;

create function public.purchase_receive(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; v_receipt_id uuid; actor uuid; purchase public.purchases; line public.purchase_lines; product public.products; status text; ids uuid[]; line_ids uuid[]; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'purchase.receive'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid;
 env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload'; if not private.inventory_payload_valid(p,'purchase.receive') or coalesce(jsonb_typeof(p->'receiptId'),'')<>'string' or coalesce(jsonb_typeof(p->'purchaseId'),'')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 v_receipt_id:=(p->>'receiptId')::uuid; status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select * into purchase from public.purchases where shop_id=shop and id=(p->>'purchaseId')::uuid;
 if not found then if exists(select 1 from public.operation_dependencies d join public.operations dep on dep.shop_id=d.shop_id and dep.operation_id=d.depends_on_operation_id where d.shop_id=shop and d.operation_id=oid and dep.operation_type='purchase.record' and dep.state in ('claimed','awaiting_dependencies')) then return private.inventory_result(shop,oid,'awaiting_dependencies','dependencies_unresolved'); end if; return private.inventory_result(shop,oid,'rejected','purchase_not_found'); end if;
 select array_agg(distinct l.product_id order by l.product_id),array_agg(distinct l.id order by l.id) into ids,line_ids from jsonb_array_elements(p->'lines') x(value) join public.purchase_lines l on l.shop_id=shop and l.purchase_id=purchase.id and l.id=(x.value->>'purchaseLineId')::uuid;
 if ids is null then return private.inventory_result(shop,oid,'rejected','purchase_line_not_found'); end if;
 perform private.inventory_lock_products(shop,ids,'share');
 for item in select value from jsonb_array_elements(p->'lines') loop
  select * into line from public.purchase_lines where shop_id=shop and purchase_id=purchase.id and id=(item->>'purchaseLineId')::uuid;
  if not found then return private.inventory_result(shop,oid,'rejected','purchase_line_not_found'); end if;
  select * into product from public.products where id=line.product_id and shop_id=shop;
  if not found then return private.inventory_result(shop,oid,'rejected','product_not_found'); end if;
  if product.kind<>'physical' then return private.inventory_result(shop,oid,'rejected','product_not_physical'); end if;
  if (item->>'quantityThousandths')::numeric % power(10::numeric,3-(select max_decimals from public.units where code=line.unit_code))<>0 then return private.inventory_result(shop,oid,'rejected','quantity_invalid_for_unit'); end if;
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

create function public.purchase_record_emergency(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; purchase_id uuid; v_receipt_id uuid; actor uuid; product public.products; supplier_name text; raw_name text; status text; ids uuid[]; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'purchase.record_emergency'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if;
 p:=env->'payload'; if not private.inventory_payload_valid(p,'purchase.record_emergency') or jsonb_typeof(p->'supplierName')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 raw_name:=p->>'supplierName'; if length(btrim(raw_name)) not between 1 and 120 or raw_name~'[[:cntrl:]]' or raw_name~'[0-9]{13,}' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 supplier_name:=regexp_replace(btrim(raw_name),'[[:space:]]+',' ','g'); purchase_id:=(p->>'purchaseId')::uuid; v_receipt_id:=(p->>'receiptId')::uuid;
 status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value); perform private.inventory_lock_products(shop,ids,'share');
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

create function public.inventory_write_off(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; wid uuid; actor uuid; product public.products; status text; ids uuid[]; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'inventory.write_off'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if; p:=env->'payload';
 if not private.inventory_payload_valid(p,'inventory.write_off') or jsonb_typeof(p->'writeOffId')<>'string' then return private.inventory_result(shop,oid,'rejected','invalid_payload'); end if;
 wid:=(p->>'writeOffId')::uuid; status:=private.inventory_session_status(shop,op.shop_session_id,'active'); if status is not null then return private.inventory_result(shop,oid,'needs_attention',status); end if;
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from jsonb_array_elements(p->'lines') x(value); perform private.inventory_lock_products(shop,ids,'share');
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

create function public.inventory_opening_balance(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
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
 if exists(select 1 from public.inventory_movements m where m.shop_id=shop and m.product_id=any(ids)) then return private.inventory_result(shop,oid,'rejected','opening_already_initialized'); end if;
 if exists(select 1 from public.inventory_openings where shop_id=shop and id=opening_id) then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); end if;
 perform set_config('avyl.inventory_write',shop::text||':'||oid::text,true);
 begin
  insert into public.inventory_openings(id,shop_id,operation_id,shop_session_id,actor_user_id) values(opening_id,shop,oid,op.shop_session_id,actor);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into product from public.products where shop_id=shop and id=(item->>'productId')::uuid;
   insert into public.inventory_opening_lines(id,shop_id,opening_id,product_id,unit_code,quantity) values((item->>'lineId')::uuid,shop,opening_id,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000);
   insert into public.inventory_movements(shop_id,product_id,unit_code,quantity_delta,movement_type,opening_line_id,operation_id,shop_session_id,actor_user_id) values(shop,product.id,product.unit_code,(item->>'quantityThousandths')::numeric/1000,'opening_balance',(item->>'lineId')::uuid,oid,op.shop_session_id,actor);
  end loop;
 exception when unique_violation then get stacked diagnostics v_constraint_name=CONSTRAINT_NAME; if v_constraint_name='inventory_opening_lines_shop_id_product_id_key' then return private.inventory_result(shop,oid,'rejected','opening_already_initialized'); elsif v_constraint_name in ('inventory_openings_pkey','inventory_opening_lines_pkey','inventory_movement_opening_source_uidx') then return private.inventory_result(shop,oid,'rejected','entity_id_conflict'); else raise; end if; end;
 return private.inventory_result(shop,oid,'accepted','opening_recorded','opening',opening_id);
end; $function$;

create function public.inventory_convert(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; cid uuid; actor uuid; product public.products; status text; ids uuid[]; role_value text; loss numeric; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'inventory.convert'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role not in ('owner','worker') then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if; p:=env->'payload';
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
 select array_agg(distinct (x.value->>'productId')::uuid order by (x.value->>'productId')::uuid) into ids from (select value from jsonb_array_elements(p->'inputs') union all select value from jsonb_array_elements(p->'outputs')) x(value); perform private.inventory_lock_products(shop,ids,'share');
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

commit;
