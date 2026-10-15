begin;

-- Canonical stock write-offs are Owner-authorized. The operation remains
-- durable and receives a privacy-safe rejection for a Worker caller, while no
-- stock write-off header, line, or movement is created.
create or replace function public.inventory_write_off(p_envelope jsonb) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; item jsonb; op public.operations; shop uuid; oid uuid; wid uuid; actor uuid; product public.products; status text; ids uuid[]; v_constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'inventory.write_off'); if started->>'kind'<>'execute' then return started; end if; oid:=(started->>'operationId')::uuid; env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; actor:=(select auth.uid()); select * into op from public.operations where shop_id=shop and operation_id=oid;
 if op.actor_role<>'owner' then return private.inventory_result(shop,oid,'rejected','not_authorized'); end if; p:=env->'payload';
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

-- Product conversion/repacking consumes and produces canonical stock, so it is
-- also Owner-authorized at the RPC boundary.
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

-- Repayment reads do not need a national ID. Workers may request a masked
-- identity confirmation only while a session is active; only Owners can use
-- the full-value Owner review/identity-confirmation contexts.
create or replace function public.reveal_customer_id_number(p_shop_id uuid,p_customer_id uuid,p_context text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); actor_role public.shop_role; membership_active boolean:=false; allowed boolean:=false; ident private.customer_identity_versions; revealed text; masked text;
 limits record; actor_allowed_count integer; customer_allowed_count integer; actor_denied_count integer; target_exists boolean;
begin
 if actor is null or p_shop_id is null or p_customer_id is null or p_context is null or p_context not in ('repayment','identity_confirmation','owner_review') then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null,'maskedIdNumber',null); end if;
 perform pg_advisory_xact_lock(hashtextextended('customer-reveal:'||actor::text,2));
 select m.role,(m.revoked_at is null) into actor_role,membership_active from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor order by (m.revoked_at is null) desc limit 1 for share;
 if not coalesce(membership_active,false) then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null,'maskedIdNumber',null); end if;
 select exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) into target_exists;
 select * into limits from private.customer_reveal_limits();
 select count(*) filter(where a.outcome='allowed'),count(*) filter(where a.outcome='denied') into actor_allowed_count,actor_denied_count from private.customer_identity_reveal_audit a where a.actor_user_id=actor and a.revealed_at>clock_timestamp()-interval '1 hour';
 select count(*) into customer_allowed_count from private.customer_identity_reveal_audit a where a.shop_id=p_shop_id and a.actor_user_id=actor and a.customer_id=p_customer_id and a.revealed_at>clock_timestamp()-interval '1 hour' and a.outcome='allowed';
 if actor_denied_count>=limits.actor_denied_per_hour then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null,'maskedIdNumber',null); end if;
 if membership_active and actor_role='owner' then allowed:=p_context in ('identity_confirmation','owner_review');
 elsif membership_active and actor_role='worker' then allowed:=p_context='identity_confirmation' and exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.state='active');
 end if;
 allowed:=allowed and target_exists and actor_allowed_count<limits.actor_allowed_per_hour and customer_allowed_count<limits.customer_allowed_per_hour and actor_denied_count<limits.actor_denied_per_hour;
 if allowed then
   select * into ident from private.customer_identity_versions i where i.shop_id=p_shop_id and i.customer_id=p_customer_id order by i.version_no desc limit 1;
   if not found then allowed:=false; end if;
 end if;
 insert into private.customer_identity_reveal_audit(shop_id,customer_id,actor_user_id,actor_role,reveal_context,outcome) values(p_shop_id,case when exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then p_customer_id else null end,actor,coalesce(actor_role,'worker'::public.shop_role),p_context,case when allowed then 'allowed' else 'denied' end);
 if not allowed then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null,'maskedIdNumber',null); end if;
 revealed:=private.identity_decrypt(p_shop_id,p_customer_id,ident.id_ciphertext,ident.encryption_key_version);
 if actor_role='worker' then
   masked:=repeat('*',greatest(length(revealed)-4,0))||right(revealed,4);
   return jsonb_build_object('allowed',true,'code','confirmed','idNumber',null,'maskedIdNumber',masked);
 end if;
 return jsonb_build_object('allowed',true,'code','revealed','idNumber',revealed,'maskedIdNumber',null);
end $function$;

commit;
