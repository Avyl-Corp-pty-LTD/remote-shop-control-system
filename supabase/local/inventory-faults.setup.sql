begin;

create or replace function private.inventory_local_fault()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
 if current_setting('avyl.test_inventory_fault',true)='movement_insert' and tg_table_name='inventory_movements' then
  raise exception 'local inventory fault during movement insert' using errcode='P0001';
 end if;
 if current_setting('avyl.test_inventory_fault',true)='unique_violation' and tg_table_name in ('purchase_lines','conversion_lines') then
  raise exception 'synthetic unexpected inventory unique violation' using errcode='23505', constraint='synthetic_inventory_unique';
 end if;
 if current_setting('avyl.test_inventory_fault',true)='finish' and tg_table_name='operations' and to_jsonb(new)->>'state'='accepted' then
  raise exception 'local inventory fault during operation finish' using errcode='P0001';
 end if;
 return new;
end; $function$;
drop trigger if exists inventory_local_movement_fault on public.inventory_movements;
create trigger inventory_local_movement_fault before insert on public.inventory_movements for each row execute function private.inventory_local_fault();
drop trigger if exists inventory_local_unique_fault on public.purchase_lines;
create trigger inventory_local_unique_fault before insert on public.purchase_lines for each row execute function private.inventory_local_fault();
drop trigger if exists inventory_local_conversion_unique_fault on public.conversion_lines;
create trigger inventory_local_conversion_unique_fault before insert on public.conversion_lines for each row execute function private.inventory_local_fault();
drop trigger if exists inventory_local_finish_fault on public.operations;
create trigger inventory_local_finish_fault after update on public.operations for each row execute function private.inventory_local_fault();

create or replace function private.inventory_local_deferred_fault()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
 if current_setting('avyl.test_inventory_fault',true)='deferred' then raise exception 'local deferred inventory fault' using errcode='P0001'; end if;
 return null;
end; $function$;
drop trigger if exists inventory_local_deferred_fault on public.inventory_movements;
create constraint trigger inventory_local_deferred_fault after insert on public.inventory_movements deferrable initially deferred for each row execute function private.inventory_local_deferred_fault();

create or replace function public.submit_inventory_with_local_fault(p_envelope jsonb,p_fault text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare result jsonb; op_type text:=p_envelope->>'operationType';
begin
 if p_fault not in ('movement_insert','finish','deferred','unique_violation') then raise exception 'invalid local inventory fault selector' using errcode='22023'; end if;
 perform set_config('avyl.test_inventory_fault',p_fault,true);
 case op_type
  when 'sale.create' then result:=public.create_sale(p_envelope);
  when 'purchase.record' then result:=public.purchase_record(p_envelope);
  when 'purchase.receive' then result:=public.purchase_receive(p_envelope);
  when 'purchase.record_emergency' then result:=public.purchase_record_emergency(p_envelope);
  when 'inventory.convert' then result:=public.inventory_convert(p_envelope);
  when 'inventory.write_off' then result:=public.inventory_write_off(p_envelope);
  when 'inventory.opening_balance' then result:=public.inventory_opening_balance(p_envelope);
  else raise exception 'unsupported local inventory operation' using errcode='22023';
 end case;
 return result;
end; $function$;
revoke all on function public.submit_inventory_with_local_fault(jsonb,text) from public,anon;
grant execute on function public.submit_inventory_with_local_fault(jsonb,text) to authenticated;

create or replace function public.hold_inventory_products_local(p_shop_id uuid,p_session_id uuid,p_product_ids uuid[],p_lock text,p_seconds numeric default 2)
returns boolean language plpgsql security definer set search_path=''
as $function$
declare product uuid;
begin
 if p_lock not in ('share','update') or p_seconds<0 or p_seconds>10 or not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null) then
  raise exception 'invalid local inventory hold request' using errcode='42501'; end if;
 perform 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.id=p_session_id for share;
 for product in select distinct unnest(p_product_ids) order by 1 loop
  if p_lock='update' then perform 1 from public.products p where p.shop_id=p_shop_id and p.id=product for update;
  else perform 1 from public.products p where p.shop_id=p_shop_id and p.id=product for share; end if;
 end loop;
 perform pg_sleep(p_seconds); return true;
end; $function$;
revoke all on function public.hold_inventory_products_local(uuid,uuid,uuid[],text,numeric) from public,anon;
grant execute on function public.hold_inventory_products_local(uuid,uuid,uuid[],text,numeric) to authenticated;

-- Controlled lock-order race helper: run a typed operation while retaining the
-- requested product locks until the RPC transaction commits.
create or replace function public.submit_inventory_while_holding_products_local(
 p_envelope jsonb,p_product_ids uuid[],p_lock text,p_seconds numeric default 1
)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare product uuid; result jsonb; p_shop_id uuid:=(p_envelope->>'shopId')::uuid;
begin
 if p_lock not in ('share','update') or p_seconds<0 or p_seconds>10 or not exists(
  select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null
 ) then raise exception 'invalid local inventory hold request' using errcode='42501'; end if;
 perform set_config('application_name','rcss-inventory-hold:'||(p_envelope->>'operationId'),true);
 perform 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.id=(p_envelope->>'shopSessionId')::uuid for share;
 for product in select distinct unnest(p_product_ids) order by 1 loop
  if p_lock='update' then perform 1 from public.products p where p.shop_id=p_shop_id and p.id=product for update;
  else perform 1 from public.products p where p.shop_id=p_shop_id and p.id=product for share; end if;
 end loop;
 case p_envelope->>'operationType'
  when 'sale.create' then result:=public.create_sale(p_envelope);
  when 'purchase.receive' then result:=public.purchase_receive(p_envelope);
  when 'purchase.record_emergency' then result:=public.purchase_record_emergency(p_envelope);
  when 'inventory.convert' then result:=public.inventory_convert(p_envelope);
  when 'inventory.write_off' then result:=public.inventory_write_off(p_envelope);
  when 'inventory.opening_balance' then result:=public.inventory_opening_balance(p_envelope);
  else raise exception 'unsupported local inventory operation' using errcode='22023';
 end case;
 perform pg_sleep(p_seconds);
 return result;
end; $function$;
revoke all on function public.submit_inventory_while_holding_products_local(jsonb,uuid[],text,numeric) from public,anon;
grant execute on function public.submit_inventory_while_holding_products_local(jsonb,uuid[],text,numeric) to authenticated;

create or replace function public.begin_shop_closing_while_holding_session_local(
 p_session_id uuid,p_blind_contract integer,p_seconds numeric default 1
)
returns public.shop_sessions language plpgsql security definer set search_path=''
as $function$
declare result public.shop_sessions;
begin
 if p_seconds<0 or p_seconds>10 or not exists(
  select 1 from public.shop_sessions s join public.shop_memberships m on m.shop_id=s.shop_id
   where s.id=p_session_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null
 ) then raise exception 'invalid local closing hold request' using errcode='42501'; end if;
 result:=public.begin_shop_closing_v2(p_session_id,p_blind_contract);
 perform pg_sleep(p_seconds);
 return result;
end; $function$;
revoke all on function public.begin_shop_closing_while_holding_session_local(uuid,integer,numeric) from public,anon;
grant execute on function public.begin_shop_closing_while_holding_session_local(uuid,integer,numeric) to authenticated;

create or replace function public.begin_shop_closing_v2_while_holding_session_local(
 p_session_id uuid,p_blind_contract integer,p_seconds numeric default 1
)
returns public.shop_sessions language plpgsql security definer set search_path=''
as $function$
declare result public.shop_sessions;
begin
 if p_seconds<0 or p_seconds>10 or not exists(
  select 1 from public.shop_sessions s join public.shop_memberships m on m.shop_id=s.shop_id
   where s.id=p_session_id and m.user_id=(select auth.uid()) and m.role in ('owner','worker') and m.revoked_at is null
 ) then raise exception 'invalid local closing hold request' using errcode='42501'; end if;
 result:=public.begin_shop_closing_v2(p_session_id,p_blind_contract);
 perform pg_sleep(p_seconds);
 return result;
end; $function$;
revoke all on function public.begin_shop_closing_v2_while_holding_session_local(uuid,integer,numeric) from public,anon;
grant execute on function public.begin_shop_closing_v2_while_holding_session_local(uuid,integer,numeric) to authenticated;

create or replace function public.mutate_catalogue_while_holding_shop_local(
 p_action text,p_shop_id uuid,p_product_id uuid,p_name text,p_active boolean,p_seconds numeric default 1
)
returns jsonb language plpgsql security definer set search_path=''
as $function$
begin
 if p_action not in ('create_physical','activate','deactivate') or p_seconds<0 or p_seconds>10 or not exists(
  select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null
 ) then raise exception 'invalid local catalogue hold request' using errcode='42501'; end if;
 if p_action='create_physical' then
  perform public.create_product(p_product_id,p_shop_id,p_name,'physical','each','fixed',gen_random_uuid(),100);
 else
  perform public.set_product_active(p_product_id,p_active);
 end if;
 perform pg_sleep(p_seconds);
 return jsonb_build_object('result','mutated','action',p_action,'productId',p_product_id);
end; $function$;
revoke all on function public.mutate_catalogue_while_holding_shop_local(text,uuid,uuid,text,boolean,numeric) from public,anon;
grant execute on function public.mutate_catalogue_while_holding_shop_local(text,uuid,uuid,text,boolean,numeric) to authenticated;

create or replace function public.decide_stock_reconciliation_while_holding_shop_local(p_envelope jsonb,p_seconds numeric default 1)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare result jsonb; shop uuid:=(p_envelope->>'shopId')::uuid;
begin
 if p_seconds<0 or p_seconds>10 or not exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null) then
  raise exception 'invalid local reconciliation hold request' using errcode='42501'; end if;
 result:=public.stock_reconciliation_decide(p_envelope);
 perform pg_sleep(p_seconds);
 return result;
end; $function$;
revoke all on function public.decide_stock_reconciliation_while_holding_shop_local(jsonb,numeric) from public,anon;
grant execute on function public.decide_stock_reconciliation_while_holding_shop_local(jsonb,numeric) to authenticated;

create or replace function public.resume_shop_trading_while_holding_session_local(p_session_id uuid,p_expected_closing_attempt_seq integer,p_seconds numeric default 1)
returns public.shop_sessions language plpgsql security definer set search_path=''
as $function$
declare result public.shop_sessions;
begin
 if p_seconds<0 or p_seconds>10 or not exists(select 1 from public.shop_sessions s join public.shop_memberships m on m.shop_id=s.shop_id where s.id=p_session_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null) then
  raise exception 'invalid local resume hold request' using errcode='42501'; end if;
 result:=public.resume_shop_trading(p_session_id,p_expected_closing_attempt_seq);
 perform pg_sleep(p_seconds);
 return result;
end; $function$;
revoke all on function public.resume_shop_trading_while_holding_session_local(uuid,integer,numeric) from public,anon;
grant execute on function public.resume_shop_trading_while_holding_session_local(uuid,integer,numeric) to authenticated;

-- Transaction barriers for count-watermark race proofs. Release is controlled
-- by the test runner through a separate database connection, not a timeout.
create table if not exists public.inventory_test_barriers_local(
 barrier_id uuid primary key,
 released boolean not null default false
);
revoke all on public.inventory_test_barriers_local from public,anon,authenticated,service_role;

create or replace function public.submit_inventory_and_wait_barrier_local(
 p_envelope jsonb,p_product_ids uuid[],p_barrier_id uuid
)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare product uuid; result jsonb; op_type text:=p_envelope->>'operationType';
begin
 if not exists(select 1 from public.inventory_test_barriers_local b where b.barrier_id=p_barrier_id and not b.released)
   or not exists(select 1 from public.shop_memberships m where m.shop_id=(p_envelope->>'shopId')::uuid and m.user_id=(select auth.uid()) and m.revoked_at is null) then
  raise exception 'invalid local inventory barrier request' using errcode='42501'; end if;
 perform 1 from public.shop_sessions s where s.shop_id=(p_envelope->>'shopId')::uuid and s.id=(p_envelope->>'shopSessionId')::uuid for share;
 for product in select distinct unnest(p_product_ids) order by 1 loop
  perform 1 from public.products p where p.shop_id=(p_envelope->>'shopId')::uuid and p.id=product for share;
 end loop;
 case op_type
  when 'sale.create' then result:=public.create_sale(p_envelope);
  when 'purchase.receive' then result:=public.purchase_receive(p_envelope);
  when 'purchase.record_emergency' then result:=public.purchase_record_emergency(p_envelope);
  when 'inventory.convert' then result:=public.inventory_convert(p_envelope);
  when 'inventory.write_off' then result:=public.inventory_write_off(p_envelope);
  when 'inventory.opening_balance' then result:=public.inventory_opening_balance(p_envelope);
  else raise exception 'unsupported local inventory barrier operation' using errcode='22023';
 end case;
 while not (select b.released from public.inventory_test_barriers_local b where b.barrier_id=p_barrier_id) loop
  perform pg_sleep(0.01);
 end loop;
 return result;
end; $function$;
revoke all on function public.submit_inventory_and_wait_barrier_local(jsonb,uuid[],uuid) from public,anon;
grant execute on function public.submit_inventory_and_wait_barrier_local(jsonb,uuid[],uuid) to authenticated;

create or replace function public.submit_count_and_wait_barrier_local(p_envelope jsonb,p_barrier_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare result jsonb;
begin
 if not exists(select 1 from public.inventory_test_barriers_local b where b.barrier_id=p_barrier_id and not b.released)
   or not exists(select 1 from public.shop_memberships m where m.shop_id=(p_envelope->>'shopId')::uuid and m.user_id=(select auth.uid()) and m.revoked_at is null) then
  raise exception 'invalid local count barrier request' using errcode='42501'; end if;
 result:=public.stock_count_submit(p_envelope);
 while not (select b.released from public.inventory_test_barriers_local b where b.barrier_id=p_barrier_id) loop
  perform pg_sleep(0.01);
 end loop;
 return result;
end; $function$;
revoke all on function public.submit_count_and_wait_barrier_local(jsonb,uuid) from public,anon;
grant execute on function public.submit_count_and_wait_barrier_local(jsonb,uuid) to authenticated;

create or replace function public.begin_closing_and_wait_barrier_local(p_session_id uuid,p_blind_contract integer,p_barrier_id uuid)
returns public.shop_sessions language plpgsql security definer set search_path=''
as $function$
declare result public.shop_sessions;
begin
 if not exists(select 1 from public.inventory_test_barriers_local b where b.barrier_id=p_barrier_id and not b.released)
   or not exists(select 1 from public.shop_sessions s join public.shop_memberships m on m.shop_id=s.shop_id
      where s.id=p_session_id and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null) then
  raise exception 'invalid local closing barrier request' using errcode='42501'; end if;
 result:=public.begin_shop_closing_v2(p_session_id,p_blind_contract);
 while not (select b.released from public.inventory_test_barriers_local b where b.barrier_id=p_barrier_id) loop
  perform pg_sleep(0.01);
 end loop;
 return result;
end; $function$;
revoke all on function public.begin_closing_and_wait_barrier_local(uuid,integer,uuid) from public,anon;
grant execute on function public.begin_closing_and_wait_barrier_local(uuid,integer,uuid) to authenticated;

insert into private.credit_consumer_test_registry(consumer_signature,classification) values
  ('public.submit_inventory_with_local_fault(jsonb,text)','canonical_helper'),
  ('public.submit_inventory_while_holding_products_local(jsonb,uuid[],text,numeric)','canonical_helper'),
  ('public.submit_inventory_and_wait_barrier_local(jsonb,uuid[],uuid)','canonical_helper')
on conflict (consumer_signature) do nothing;

commit;
