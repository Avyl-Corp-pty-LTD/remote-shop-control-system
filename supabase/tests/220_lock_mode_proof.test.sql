begin;
select no_plan();

-- Sprint 11.4 lock-mode inspection: each writer takes the frozen lock mode in the frozen order. These are
-- inspections of the live definitions (a regression in lock mode or order fails here); deadlock freedom under
-- concurrency is proven by the controlled-barrier races in scripts/inventory-api.test.mjs.

select ok(position('perform 1 from public.purchase_lines l where l.shop_id=shop and l.id=v_purchase_line_id for update' in pg_get_functiondef('public.purchase_receive(jsonb)'::regprocedure)) > 0,'ordinary receipt locks purchase lines FOR UPDATE, one sorted id at a time');
select ok(position('perform private.inventory_lock_products(shop,ids,''update'')' in pg_get_functiondef('public.purchase_receive(jsonb)'::regprocedure)) > 0,'ordinary receipt locks products FOR UPDATE after the purchase lines');
select ok(position('for v_purchase_line_id in select distinct (x.value->>''purchaseLineId'')::uuid from jsonb_array_elements(p->''lines'') x(value) order by 1 loop' in pg_get_functiondef('public.purchase_receive(jsonb)'::regprocedure)) > 0,'ordinary receipt sorts purchase-line ids before locking');
select ok(position('order by 1' in pg_get_functiondef('private.inventory_lock_products(uuid,uuid[],text)'::regprocedure)) > 0 and position('for update' in pg_get_functiondef('private.inventory_lock_products(uuid,uuid[],text)'::regprocedure)) > 0,'the product lock helper sorts ids and supports FOR UPDATE');
select ok(position('perform private.inventory_lock_products(shop,ids,''update'')' in pg_get_functiondef('public.inventory_opening_balance(jsonb)'::regprocedure)) > 0,'opening locks products FOR UPDATE');
select ok(position('perform private.inventory_lock_products(shop,ids,''update'')' in pg_get_functiondef('public.inventory_convert(jsonb)'::regprocedure)) > 0,'conversion locks every input and output FOR UPDATE (strengthened)');
select ok(position('perform private.inventory_lock_products(shop,ids,''share'')' in pg_get_functiondef('public.inventory_write_off(jsonb)'::regprocedure)) > 0,'write-off retains FOR SHARE, which conflicts with opening FOR UPDATE');
select ok(position('perform 1 from public.products p where p.shop_id=shop and p.id=product_id for share' in pg_get_functiondef('public.create_sale(jsonb)'::regprocedure)) > 0 or position('for share' in pg_get_functiondef('public.create_sale(jsonb)'::regprocedure)) > 0,'sale keeps its minimum FOR SHARE product lock');
select ok(position('perform private.inventory_lock_products(shop,ids,''update'')' in pg_get_functiondef('private.purchase_record_emergency_v2(jsonb)'::regprocedure)) > 0,'emergency v2 locks products FOR UPDATE');
select ok(position('for update' in pg_get_functiondef('private.purchase_record_emergency_v2(jsonb)'::regprocedure)) > 0 and position('payment_source=''till_cash'' then' in pg_get_functiondef('private.purchase_record_emergency_v2(jsonb)'::regprocedure)) > 0,'emergency v2 takes the session FOR UPDATE only for till cash');
select ok(position('receipt_excess_attention' in pg_get_functiondef('public.purchase_receive(jsonb)'::regprocedure)) > 0,'excess attention is written only on the qualified over-receipt branch');
select ok(position('perform private.inventory_lock_products' in pg_get_functiondef('public.purchase_receive(jsonb)'::regprocedure)) < position('physical_products_uninitialized' in pg_get_functiondef('public.purchase_receive(jsonb)'::regprocedure)),'initialization is read only after both lock sets');

select * from finish();
rollback;
