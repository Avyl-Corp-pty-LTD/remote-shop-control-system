begin;

insert into public.operation_types(code,min_payload_version,max_payload_version) values
 ('expense.record',1,1),('bank_deposit.record',1,1),('cash.count',1,1);
update public.operation_types set max_payload_version=2 where code='sale.create' and max_payload_version=1;

-- The operation kernel parses names independently of the registry CHECK, so
-- widen both validators in the same forward migration.
create or replace function private.parse_operation_envelope(p_envelope jsonb)
returns jsonb language plpgsql immutable set search_path=''
as $function$
declare allowed text[]:=array['envelopeVersion','operationId','operationType','payloadVersion','shopId','actorId','deviceId','localSequence','shopSessionId','clientCreatedAt','timezone','dependencyIds','payload','clientAppVersion']; key text; ts timestamptz; deps jsonb;
begin
 if p_envelope is null or jsonb_typeof(p_envelope)<>'object' then raise exception 'invalid_envelope' using errcode='22023'; end if;
 if exists(select 1 from unnest(array['envelopeVersion','operationId','operationType','payloadVersion','shopId','actorId','deviceId','localSequence','shopSessionId','clientCreatedAt','timezone','dependencyIds','payload']) required(key) where not(p_envelope?required.key)) then raise exception 'invalid_envelope' using errcode='22023'; end if;
 if jsonb_typeof(p_envelope->'envelopeVersion') is distinct from 'number' or jsonb_typeof(p_envelope->'payloadVersion') is distinct from 'number' or jsonb_typeof(p_envelope->'localSequence') is distinct from 'number' or jsonb_typeof(p_envelope->'operationType') is distinct from 'string' or jsonb_typeof(p_envelope->'clientCreatedAt') is distinct from 'string' or jsonb_typeof(p_envelope->'timezone') is distinct from 'string' or jsonb_typeof(p_envelope->'dependencyIds') is distinct from 'array' or jsonb_typeof(p_envelope->'operationId') is distinct from 'string' or jsonb_typeof(p_envelope->'shopId') is distinct from 'string' or jsonb_typeof(p_envelope->'actorId') is distinct from 'string' or jsonb_typeof(p_envelope->'deviceId') is distinct from 'string' or jsonb_typeof(p_envelope->'shopSessionId') is distinct from 'string' then raise exception 'invalid_envelope' using errcode='22023'; end if;
 for key in select jsonb_object_keys(p_envelope) loop if not key=any(allowed) then raise exception 'invalid_envelope' using errcode='22023'; end if; end loop;
 if (p_envelope->>'envelopeVersion') is distinct from '1' or coalesce(p_envelope->>'operationType','') !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' or (p_envelope->>'payloadVersion') !~ '^[1-9][0-9]*$' or (p_envelope->>'localSequence') !~ '^[1-9][0-9]*$' or coalesce(p_envelope->>'timezone','')<>'Africa/Johannesburg' or jsonb_array_length(p_envelope->'dependencyIds')>16 or p_envelope->'payload' is null then raise exception 'invalid_envelope' using errcode='22023'; end if;
 foreach key in array array['operationId','shopId','actorId','deviceId','shopSessionId'] loop if coalesce(p_envelope->>key,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then raise exception 'invalid_envelope' using errcode='22023'; end if; end loop;
 if (p_envelope->>'localSequence')::numeric>9007199254740991 or (p_envelope->>'payloadVersion')::numeric>2147483647 then raise exception 'invalid_envelope' using errcode='22023'; end if;
 perform private.validate_canonical_keys(p_envelope->'payload'); if octet_length(private.canonical_json_text(p_envelope->'payload'))>65536 then raise exception 'payload_too_large' using errcode='22023'; end if;
 begin ts:=(p_envelope->>'clientCreatedAt')::timestamptz; exception when others then raise exception 'invalid_envelope' using errcode='22023'; end;
 if coalesce(p_envelope->>'clientCreatedAt','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then raise exception 'invalid_envelope' using errcode='22023'; end if;
 deps:=(select coalesce(jsonb_agg(to_jsonb(id::text) order by id::text collate "C"),'[]'::jsonb) from(select distinct (value#>>'{}')::uuid id from jsonb_array_elements(p_envelope->'dependencyIds') d(value)) q);
 if jsonb_array_length(deps)<>jsonb_array_length(p_envelope->'dependencyIds') or exists(select 1 from jsonb_array_elements(p_envelope->'dependencyIds') d(value) where jsonb_typeof(value)<>'string' or value#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') then raise exception 'invalid_envelope' using errcode='22023'; end if;
 if (p_envelope->>'operationId')::uuid=any(array(select (value#>>'{}')::uuid from jsonb_array_elements(p_envelope->'dependencyIds') d(value))) then raise exception 'invalid_envelope' using errcode='22023'; end if;
 if p_envelope?'clientAppVersion' and (jsonb_typeof(p_envelope->'clientAppVersion')<>'string' or length(p_envelope->>'clientAppVersion')>128) then raise exception 'invalid_envelope' using errcode='22023'; end if;
 return jsonb_build_object('operation_id',(p_envelope->>'operationId')::uuid,'operation_type',p_envelope->>'operationType','payload_version',(p_envelope->>'payloadVersion')::integer,'shop_id',(p_envelope->>'shopId')::uuid,'actor_id',(p_envelope->>'actorId')::uuid,'device_id',(p_envelope->>'deviceId')::uuid,'local_sequence',(p_envelope->>'localSequence')::bigint,'session_id',(p_envelope->>'shopSessionId')::uuid,'client_created_at',ts,'timezone',p_envelope->>'timezone','dependencies',deps,'payload',p_envelope->'payload','client_app_version',p_envelope->'clientAppVersion');
exception when sqlstate '22023' then raise; when others then raise exception 'invalid_envelope' using errcode='22023';
end $function$;

create function private.cash_control_enabled(target_shop uuid) returns boolean
language sql stable security definer set search_path='' as $function$
 select exists(select 1 from public.cash_opening_floats f where f.shop_id=target_shop)
$function$;
create function private.cash_to_bigint(amount numeric) returns bigint
language plpgsql immutable set search_path='' as $function$
begin
 if amount is null then return null; end if;
 if amount not between -9223372036854775808::numeric and 9223372036854775807::numeric then raise exception 'cash_amount_out_of_range' using errcode='22003'; end if;
 return amount::bigint;
end $function$;

create function private.cash_movement_net_in_bigint_range(current_net numeric,proposed_net numeric) returns boolean
language sql immutable set search_path='' as $function$
 select current_net between -9223372036854775808::numeric and 9223372036854775807::numeric
    and proposed_net between -9223372036854775808::numeric and 9223372036854775807::numeric
$function$;

create function private.parse_cash_cents(amount_text text) returns bigint
language plpgsql immutable set search_path='' as $function$
declare parsed numeric;
begin
 if amount_text is null or amount_text !~ '^(0|[1-9][0-9]{0,18})$' then raise exception 'amount_out_of_range' using errcode='22003'; end if;
 parsed:=amount_text::numeric;
 if parsed>9223372036854775807::numeric then raise exception 'amount_out_of_range' using errcode='22003'; end if;
 return parsed::bigint;
end $function$;

create function private.cash_session_basis(target_shop uuid,target_session uuid)
returns table(basis_cents bigint,basis_source text)
language plpgsql stable security definer set search_path='' as $function$
declare current_open timestamptz; float_open timestamptz; float_session uuid; current_id uuid; prior_session uuid; prior_attempt integer; prior_count public.cash_counts; prior_basis bigint; prior_net numeric; carried numeric;
begin
 if not exists(select 1 from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session)
   or (auth.role()<>'service_role' and not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=auth.uid() and m.revoked_at is null)) then
   return query select null::bigint,'no_basis'::text; return;
 end if;
 select f.shop_session_id into float_session from public.cash_opening_floats f where f.shop_id=target_shop;
 if not found then return query select null::bigint,'no_basis'::text; return; end if;
 select f.amount_cents into basis_cents from public.cash_opening_floats f where f.shop_id=target_shop and f.shop_session_id=target_session;
 if found then basis_source:='opening_float'; return next; return; end if;
 select s.opened_at,s.id into current_open,current_id from public.shop_sessions s where s.shop_id=target_shop and s.id=target_session;
 select s.opened_at into float_open from public.shop_sessions s where s.shop_id=target_shop and s.id=float_session;
 if (current_open,current_id)<(float_open,float_session) then return query select null::bigint,'no_basis'::text; return; end if;
 select s.id into prior_session from public.shop_sessions s where s.shop_id=target_shop and (s.opened_at,s.id)<(current_open,current_id) order by s.opened_at desc,s.id desc limit 1;
 if prior_session is null then return query select null::bigint,'no_basis'::text; return; end if;
 select h.seq into prior_attempt from public.shop_session_state_history h where h.shop_id=target_shop and h.session_id=prior_session and h.to_state='closing' order by h.seq desc limit 1;
 if prior_attempt is not null then
   select c.* into prior_count from public.cash_counts c where c.shop_id=target_shop and c.shop_session_id=prior_session and c.closing_attempt_seq=prior_attempt
    and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id);
 end if;
 if prior_count.id is not null then basis_cents:=prior_count.counted_cents; basis_source:='prior_count'; return next; return; end if;
 select c.* into prior_count from public.cash_counts c join public.shop_sessions ps on ps.shop_id=c.shop_id and ps.id=c.shop_session_id
  where c.shop_id=target_shop and ps.opened_at<current_open and ps.state='closed'
   and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.shop_id=c.shop_id and h.session_id=c.shop_session_id and h.to_state='closing')
   and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id)
  order by ps.opened_at desc,c.recorded_at desc limit 1;
 if prior_count.id is not null then
  prior_basis:=prior_count.counted_cents;
  select coalesce(sum(m.delta_cents::numeric),0) into prior_net from public.cash_movements m join public.shop_sessions ps on ps.shop_id=m.shop_id and ps.id=m.shop_session_id
   where m.shop_id=target_shop and (ps.opened_at,ps.id)>(select x.opened_at,x.id from public.shop_sessions x where x.id=prior_count.shop_session_id) and (ps.opened_at,ps.id)<(current_open,current_id);
 else
  select f.amount_cents into prior_basis from public.cash_opening_floats f where f.shop_id=target_shop;
  select coalesce(sum(m.delta_cents::numeric),0) into prior_net from public.cash_movements m join public.shop_sessions ps on ps.shop_id=m.shop_id and ps.id=m.shop_session_id
   where m.shop_id=target_shop and (ps.opened_at,ps.id)>(float_open,float_session) and (ps.opened_at,ps.id)<(current_open,current_id);
 end if;
 carried:=prior_basis::numeric+prior_net;
 if carried not between -9223372036854775808::numeric and 9223372036854775807::numeric then raise exception 'cash_amount_out_of_range' using errcode='22003'; end if;
 basis_cents:=carried::bigint; basis_source:='carried_uncounted'; return next;
end $function$;

create function private.cash_session_close_blockers(target_session_id uuid)
returns table(blocker_code text) language sql stable security definer set search_path=''
as $function$
 select 'cash_count_required'::text
 where exists(select 1 from public.shop_sessions s where s.id=target_session_id and private.cash_control_enabled(s.shop_id))
 and not exists(
   select 1 from public.shop_session_state_history h join public.cash_counts c
     on c.shop_id=h.shop_id and c.shop_session_id=h.session_id and c.closing_attempt_seq=h.seq
   where h.session_id=target_session_id and h.to_state='closing'
     and h.seq=(select max(h2.seq) from public.shop_session_state_history h2 where h2.session_id=h.session_id and h2.shop_id=h.shop_id and h2.to_state='closing')
     and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id)
 )
$function$;
create or replace function private.shop_session_close_blockers(target_session_id uuid)
returns table(blocker_code text) language sql stable security definer set search_path=''
as $function$
 select * from private.cash_session_close_blockers(target_session_id)
$function$;

create function private.require_cash_owner(target_shop uuid) returns uuid
language plpgsql security definer set search_path='' as $function$
declare actor uuid:=(select auth.uid());
begin
 if actor is null or not exists(select 1 from public.shop_memberships m where m.shop_id=target_shop and m.user_id=actor and m.role='owner' and m.revoked_at is null) then
  raise exception 'not_authorized' using errcode='42501'; end if;
 return actor;
end $function$;

create function public.set_cash_policy(p_shop_id uuid,p_policy_id uuid,p_petty_cash_target_cents text,p_banking_weekdays smallint[])
returns jsonb language plpgsql security definer set search_path='' as $function$
declare actor uuid; target_cents bigint; existing public.cash_policies; next_version integer; result public.cash_policies;
begin
 actor:=private.require_cash_owner(p_shop_id);
 target_cents:=private.parse_cash_cents(p_petty_cash_target_cents);
 if not private.valid_banking_weekdays(p_banking_weekdays) then raise exception 'invalid_cash_policy' using errcode='22023'; end if;
 perform 1 from public.shops s where s.id=p_shop_id for update;
 select * into existing from public.cash_policies p where p.shop_id=p_shop_id and p.id=p_policy_id;
 if found then
  if existing.petty_cash_target_cents=target_cents and existing.banking_weekdays=p_banking_weekdays then
   return jsonb_build_object('id',existing.id,'shop_id',existing.shop_id,'version_number',existing.version_number,
    'petty_cash_target_cents',existing.petty_cash_target_cents::text,'banking_weekdays',existing.banking_weekdays,
    'created_by',existing.created_by,'recorded_at',existing.recorded_at); end if;
  raise exception 'policy_id_conflict' using errcode='23505';
 end if;
 select coalesce(max(version_number),0)+1 into next_version from public.cash_policies p where p.shop_id=p_shop_id;
 perform set_config('avyl.cash_policy_write',p_shop_id::text||':'||p_policy_id::text,true);
 insert into public.cash_policies(id,shop_id,version_number,petty_cash_target_cents,banking_weekdays,created_by)
 values(p_policy_id,p_shop_id,next_version,target_cents,p_banking_weekdays,actor) returning * into result;
 return jsonb_build_object('id',result.id,'shop_id',result.shop_id,'version_number',result.version_number,
  'petty_cash_target_cents',result.petty_cash_target_cents::text,'banking_weekdays',result.banking_weekdays,
  'created_by',result.created_by,'recorded_at',result.recorded_at);
end $function$;

create function public.record_opening_cash_float(p_shop_id uuid,p_float_id uuid,p_shop_session_id uuid,p_amount_cents text)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare actor uuid; amount bigint; session_row public.shop_sessions; result public.cash_opening_floats; prior public.cash_opening_floats;
begin
 actor:=private.require_cash_owner(p_shop_id);
 amount:=private.parse_cash_cents(p_amount_cents);
 perform 1 from public.shops s where s.id=p_shop_id for update;
 select * into prior from public.cash_opening_floats f where f.shop_id=p_shop_id;
 if found then
   if prior.id=p_float_id and prior.shop_session_id=p_shop_session_id and prior.amount_cents=amount then
    return jsonb_build_object('id',prior.id,'shop_id',prior.shop_id,'shop_session_id',prior.shop_session_id,
     'amount_cents',prior.amount_cents::text,'actor_user_id',prior.actor_user_id,'recorded_at',prior.recorded_at); end if;
   raise exception 'opening_float_already_initialized' using errcode='23505';
 end if;
 select * into session_row from public.shop_sessions s where s.id=p_shop_session_id and s.shop_id=p_shop_id for update;
 if not found or session_row.state<>'open' then raise exception 'session_not_current' using errcode='P0001'; end if;
 if exists(select 1 from public.cash_movements m where m.shop_id=p_shop_id) then raise exception 'cash_control_already_initialized' using errcode='P0001'; end if;
 perform set_config('avyl.cash_float_write',p_shop_id::text||':'||p_float_id::text,true);
 insert into public.cash_opening_floats(id,shop_id,shop_session_id,amount_cents,actor_user_id) values(p_float_id,p_shop_id,p_shop_session_id,amount,actor) returning * into result;
 return jsonb_build_object('id',result.id,'shop_id',result.shop_id,'shop_session_id',result.shop_session_id,
  'amount_cents',result.amount_cents::text,'actor_user_id',result.actor_user_id,'recorded_at',result.recorded_at);
end $function$;

create function private.cash_payload_valid(p jsonb,kind text) returns boolean
language plpgsql immutable set search_path='' as $function$
declare amount_text text; description_value text; item jsonb;
begin
 if jsonb_typeof(p)<>'object' then return false; end if;
 if kind='expense.record' then
  if (select count(*) from jsonb_object_keys(p)) not between 5 and 6 or not(p?'expenseId' and p?'categoryCode' and p?'description' and p?'amountCents' and p?'paymentSource') then return false; end if;
  if (p-'expenseId'-'categoryCode'-'description'-'amountCents'-'paymentSource'-'purchaseId')<>'{}'::jsonb then return false; end if;
  if coalesce(p->>'expenseId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return false; end if;
  if p->>'categoryCode' not in ('purchase_payment','purchase_transport','utilities','repairs_maintenance','supplies','bank_charges','other') or p->>'paymentSource' not in ('till_cash','non_till') then return false; end if;
  if p->>'categoryCode'='purchase_payment' and (not(p?'purchaseId') or coalesce(p->>'purchaseId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') then return false; end if;
  if p?'purchaseId' and p->>'purchaseId' is distinct from 'null' and coalesce(p->>'purchaseId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return false; end if;
  amount_text:=p->>'amountCents'; if jsonb_typeof(p->'amountCents')<>'string' or amount_text !~ '^[1-9][0-9]{0,18}$' or amount_text::numeric>9223372036854775807 then return false; end if;
  if jsonb_typeof(p->'description')<>'string' then return false; end if;
  description_value:=regexp_replace(btrim(p->>'description'),'[[:space:]]+',' ','g');
  if length(description_value) not between 1 and 200 or description_value ~ '[[:cntrl:]]' or description_value ~ '[0-9]{13,}' then return false; end if;
 elsif kind='bank_deposit.record' then
  if (select count(*) from jsonb_object_keys(p))<>3 or not(p?'depositId' and p?'amountCents' and p?'bankedOn') then return false; end if;
  if coalesce(p->>'depositId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return false; end if;
  amount_text:=p->>'amountCents'; if jsonb_typeof(p->'amountCents')<>'string' or amount_text !~ '^[1-9][0-9]{0,18}$' or amount_text::numeric>9223372036854775807 then return false; end if;
  if coalesce(p->>'bankedOn','') !~ '^\d{4}-\d{2}-\d{2}$' then return false; end if; perform (p->>'bankedOn')::date;
 elsif kind='cash.count' then
  if (select count(*) from jsonb_object_keys(p)) not between 2 and 3 or not(p?'countId' and p?'countedCents') or (p-'countId'-'countedCents'-'supersedesCountId')<>'{}'::jsonb then return false; end if;
  if coalesce(p->>'countId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return false; end if;
  amount_text:=p->>'countedCents'; if jsonb_typeof(p->'countedCents')<>'string' or amount_text !~ '^(0|[1-9][0-9]{0,18})$' or amount_text::numeric>9223372036854775807 then return false; end if;
  if p?'supersedesCountId' and coalesce(p->>'supersedesCountId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return false; end if;
 else return false; end if;
 return true;
exception when others then return false;
end $function$;

create function public.expense_record(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid; sid uuid; expense_id uuid; purchase uuid; amount bigint; category text; source text; description_value text; s public.shop_sessions; cash_basis record; movement_net numeric; proposed_movement_net numeric; projected_cash numeric; conflict_name text;
begin
 started:=private.begin_operation(p_envelope,'expense.record'); if started->>'kind'<>'execute' then return started; end if;
 env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; oid:=(started->>'operationId')::uuid; actor:=auth.uid();
 select * into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
 if op.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.finish_operation(shop,oid,'rejected','not_authorized','{}'::jsonb); end if;
 p:=env->'payload'; if not private.cash_payload_valid(p,'expense.record') then return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb); end if;
 sid:=op.shop_session_id; expense_id:=(p->>'expenseId')::uuid; category:=p->>'categoryCode'; source:=p->>'paymentSource'; amount:=(p->>'amountCents')::bigint;
 description_value:=regexp_replace(btrim(p->>'description'),'[[:space:]]+',' ','g'); purchase:=nullif(p->>'purchaseId','')::uuid;
 if source='till_cash' then
  select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for update;
 else
  select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for share;
 end if;
 if not found then return private.finish_operation(shop,oid,'awaiting_dependencies','session_unresolved','{}'::jsonb); end if;
 if s.state not in ('active','closing') then return private.finish_operation(shop,oid,'needs_attention','session_not_active','{}'::jsonb); end if;
 if s.state='closing' and exists(select 1 from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.session_id=sid and h.to_state='closing')) then return private.finish_operation(shop,oid,'needs_attention','session_cash_counted','{}'::jsonb); end if;
 if source='till_cash' then
  select * into cash_basis from private.cash_session_basis(shop,sid);
  -- Separate statement after FOR UPDATE: the waiter sees the prior commit under READ COMMITTED.
  select coalesce(sum(m.delta_cents::numeric),0) into movement_net from public.cash_movements m where m.shop_id=shop and m.shop_session_id=sid;
  proposed_movement_net:=movement_net-amount::numeric;
  projected_cash:=coalesce(cash_basis.basis_cents::numeric,0)+proposed_movement_net;
  if not private.cash_movement_net_in_bigint_range(movement_net,proposed_movement_net)
    or projected_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then
   return private.finish_operation(shop,oid,'rejected','amount_out_of_range','{}'::jsonb);
  end if;
 end if;
 if purchase is not null and not exists(select 1 from public.purchases x where x.shop_id=shop and x.id=purchase) then return private.finish_operation(shop,oid,'rejected','purchase_not_found','{}'::jsonb); end if;
 if exists(select 1 from public.expenses e where e.shop_id=shop and e.id=expense_id) then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); end if;
 perform set_config('avyl.cash_write',shop::text||':'||oid::text,true);
 begin
  insert into public.expenses(id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,description,amount_cents,payment_source,purchase_id)
   values(expense_id,shop,oid,sid,actor,category,description_value,amount,source,purchase);
  if source='till_cash' then insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
   values(shop,oid,sid,actor,'cash_expense',amount,'out',expense_id); end if;
 exception when unique_violation then get stacked diagnostics conflict_name=constraint_name;
  if conflict_name='expenses_one_purchase_payment_uidx' then return private.finish_operation(shop,oid,'rejected','purchase_already_paid','{}'::jsonb);
  elsif conflict_name='expenses_pkey' then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); else raise; end if;
 end;
 return private.finish_operation(shop,oid,'accepted','expense_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','expense','id',expense_id))));
end $function$;

create function public.bank_deposit_record(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid; sid uuid; deposit_id uuid; amount bigint; banked date; s public.shop_sessions; policy public.cash_policies; basis record; movement_net numeric; proposed_movement_net numeric; available numeric; expected numeric; variance numeric; projected_cash numeric; watermark bigint; conflict_name text;
begin
 started:=private.begin_operation(p_envelope,'bank_deposit.record'); if started->>'kind'<>'execute' then return started; end if;
 env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; oid:=(started->>'operationId')::uuid; actor:=auth.uid();
 select * into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
 if op.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.finish_operation(shop,oid,'rejected','not_authorized','{}'::jsonb); end if;
 p:=env->'payload'; if not private.cash_payload_valid(p,'bank_deposit.record') then return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb); end if;
 sid:=op.shop_session_id; deposit_id:=(p->>'depositId')::uuid; amount:=(p->>'amountCents')::bigint; banked:=(p->>'bankedOn')::date;
 if banked>(clock_timestamp() at time zone 'Africa/Johannesburg')::date then return private.finish_operation(shop,oid,'rejected','banking_date_invalid','{}'::jsonb); end if;
 select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for update;
 if not found then return private.finish_operation(shop,oid,'awaiting_dependencies','session_unresolved','{}'::jsonb); end if;
 if s.state not in ('active','closing') then return private.finish_operation(shop,oid,'needs_attention','session_not_active','{}'::jsonb); end if;
 if s.state='closing' and exists(select 1 from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.session_id=sid and h.to_state='closing')) then return private.finish_operation(shop,oid,'needs_attention','session_cash_counted','{}'::jsonb); end if;
 select * into policy from public.cash_policies cp where cp.shop_id=shop order by cp.version_number desc limit 1;
 if not found then return private.finish_operation(shop,oid,'needs_attention','cash_policy_missing','{}'::jsonb); end if;
 select * into basis from private.cash_session_basis(shop,sid); if basis.basis_cents is null then return private.finish_operation(shop,oid,'needs_attention','cash_basis_missing','{}'::jsonb); end if;
 -- A separate statement after the session lock obtains a fresh READ COMMITTED view.
 select coalesce(sum(m.delta_cents::numeric),0),coalesce(max(m.ledger_seq),0) into movement_net,watermark from public.cash_movements m where m.shop_id=shop and m.shop_session_id=sid;
 available:=movement_net+basis.basis_cents::numeric; expected:=greatest(available-policy.petty_cash_target_cents::numeric,0); variance:=amount::numeric-expected;
 proposed_movement_net:=movement_net-amount::numeric;
 projected_cash:=available-amount::numeric;
 if not private.cash_movement_net_in_bigint_range(movement_net,proposed_movement_net)
   or available not between -9223372036854775808::numeric and 9223372036854775807::numeric
   or projected_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric
   or expected not between -9223372036854775808::numeric and 9223372036854775807::numeric
   or variance not between -9223372036854775808::numeric and 9223372036854775807::numeric then
  return private.finish_operation(shop,oid,'rejected','amount_out_of_range','{}'::jsonb);
 end if;
 if exists(select 1 from public.bank_deposits d where d.shop_id=shop and d.id=deposit_id) then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); end if;
 perform set_config('avyl.cash_write',shop::text||':'||oid::text,true);
 begin
  insert into public.bank_deposits(id,shop_id,operation_id,shop_session_id,actor_user_id,amount_cents,banked_on,policy_id,available_before_cents,petty_cash_target_cents,expected_deposit_cents,variance_cents)
   values(deposit_id,shop,oid,sid,actor,amount,banked,policy.id,available::bigint,policy.petty_cash_target_cents,expected::bigint,variance::bigint);
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
   values(shop,oid,sid,actor,'bank_deposit',amount,'out',deposit_id);
 exception when unique_violation then get stacked diagnostics conflict_name=constraint_name;
  if conflict_name='bank_deposits_pkey' then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); else raise; end if;
 end;
 return private.finish_operation(shop,oid,'accepted','bank_deposit_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','bank_deposit','id',deposit_id))));
end $function$;

create function public.cash_count(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid; sid uuid; count_id uuid; supersedes uuid; counted bigint; s public.shop_sessions; attempt integer; basis record; movement_net numeric; watermark bigint; tip public.cash_counts; expected numeric; variance numeric; conflict_name text;
begin
 started:=private.begin_operation(p_envelope,'cash.count'); if started->>'kind'<>'execute' then return started; end if;
 env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; oid:=(started->>'operationId')::uuid; actor:=auth.uid();
 select * into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
 if op.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.finish_operation(shop,oid,'rejected','not_authorized','{}'::jsonb); end if;
 p:=env->'payload'; if not private.cash_payload_valid(p,'cash.count') then return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb); end if;
 sid:=op.shop_session_id; count_id:=(p->>'countId')::uuid; counted:=(p->>'countedCents')::bigint; supersedes:=nullif(p->>'supersedesCountId','')::uuid;
 select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for update;
 if not found or s.state<>'closing' then return private.finish_operation(shop,oid,'needs_attention','session_not_closing','{}'::jsonb); end if;
 if exists(select 1 from public.cash_counts c where c.shop_id=shop and c.id=count_id) then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); end if;
 select h.seq into attempt from public.shop_session_state_history h where h.session_id=sid and h.shop_id=shop and h.to_state='closing' order by h.seq desc limit 1;
 select c.* into tip from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid and c.closing_attempt_seq=attempt and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id);
 if (tip.id is null and supersedes is not null) or (tip.id is not null and supersedes is null) or (tip.id is not null and supersedes is distinct from tip.id) then return private.finish_operation(shop,oid,'rejected','count_supersession_invalid','{}'::jsonb); end if;
 if supersedes is not null and not exists(select 1 from public.cash_counts c where c.shop_id=shop and c.id=supersedes and c.shop_session_id=sid and c.closing_attempt_seq=attempt) then return private.finish_operation(shop,oid,'rejected','count_supersession_invalid','{}'::jsonb); end if;
 select * into basis from private.cash_session_basis(shop,sid); if basis.basis_cents is null then return private.finish_operation(shop,oid,'needs_attention','cash_basis_missing','{}'::jsonb); end if;
 -- Separate statement after lock: the snapshot includes every prior committed writer.
 select coalesce(sum(m.delta_cents::numeric),0),coalesce(max(m.ledger_seq),0) into movement_net,watermark from public.cash_movements m where m.shop_id=shop and m.shop_session_id=sid;
 expected:=basis.basis_cents::numeric+movement_net; variance:=counted::numeric-expected;
 if movement_net not between -9223372036854775808::numeric and 9223372036854775807::numeric
   or expected not between -9223372036854775808::numeric and 9223372036854775807::numeric
   or variance not between -9223372036854775808::numeric and 9223372036854775807::numeric then return private.finish_operation(shop,oid,'rejected','amount_out_of_range','{}'::jsonb); end if;
 begin
  insert into public.cash_counts(id,shop_id,operation_id,shop_session_id,actor_user_id,closing_attempt_seq,basis_cents,basis_source,movement_watermark,movement_net_cents,expected_cents,counted_cents,variance_cents,supersedes_count_id)
   values(count_id,shop,oid,sid,actor,attempt,basis.basis_cents,basis.basis_source,watermark,movement_net::bigint,expected::bigint,counted,variance::bigint,supersedes);
 exception when unique_violation then get stacked diagnostics conflict_name=constraint_name;
  if conflict_name='cash_counts_pkey' then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb);
  elsif conflict_name='cash_counts_one_successor_uidx' then return private.finish_operation(shop,oid,'rejected','count_already_superseded','{}'::jsonb);
  elsif conflict_name='cash_counts_one_root_uidx' then return private.finish_operation(shop,oid,'rejected','count_supersession_invalid','{}'::jsonb); else raise; end if;
 end;
 return private.finish_operation(shop,oid,'accepted','cash_counted',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','cash_count','id',count_id))));
end $function$;

create function private.parse_sale_payload_v2(value jsonb) returns jsonb language plpgsql immutable set search_path='' as $function$
declare payment jsonb; method_seen text[]:='{}'; id_seen uuid[]:='{}'; amount_text text;
begin
 if jsonb_typeof(value)<>'object' or (select count(*) from jsonb_object_keys(value))<>3 or not(value?'saleId' and value?'lines' and value?'payments') then return null; end if;
 if private.parse_sale_payload_v1(value-'payments') is null or jsonb_typeof(value->'payments')<>'array' or jsonb_array_length(value->'payments') not between 1 and 2 then return null; end if;
 for payment in select x.value from jsonb_array_elements(value->'payments') x(value) loop
  if jsonb_typeof(payment)<>'object' or payment->>'method' not in ('cash','card') or coalesce(payment->>'paymentId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return null; end if;
  if payment->>'method'='cash' and ((select count(*) from jsonb_object_keys(payment))<>3 or not(payment?'amountCents') or payment?'terminalApproved') then return null; end if;
  if payment->>'method'='card' and ((select count(*) from jsonb_object_keys(payment))<>4 or not(payment?'amountCents' and payment->'terminalApproved'='true'::jsonb)) then return null; end if;
  amount_text:=payment->>'amountCents'; if jsonb_typeof(payment->'amountCents')<>'string' or amount_text !~ '^[1-9][0-9]{0,18}$' or amount_text::numeric>9223372036854775807 then return null; end if;
  if (payment->>'paymentId')::uuid=any(id_seen) or payment->>'method'=any(method_seen) then return null; end if;
  id_seen:=array_append(id_seen,(payment->>'paymentId')::uuid); method_seen:=array_append(method_seen,payment->>'method');
 end loop;
 return value;
exception when others then return null;
end $function$;

create or replace function public.create_sale(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
#variable_conflict use_variable
declare started jsonb; parsed jsonb; payload jsonb; line jsonb; payment jsonb; product_row public.products; price_row public.product_prices;
 operation_row public.operations; session_row public.shop_sessions; shop uuid; op_id uuid; actor uuid; sale_id uuid; line_id uuid; product_id uuid; price_id uuid;
 mode_text text; qty_thousandths numeric; qty numeric; unit_price numeric; line_total numeric; total_value numeric:=0; payment_total numeric:=0;
 expected numeric; cash_basis record; current_cash numeric; proposed_movement_net numeric; cash_amount numeric; projected_cash numeric;
 line_no integer:=0; lines jsonb:='[]'::jsonb; line_data jsonb; constraint_name text;
begin
 started:=private.begin_operation(p_envelope,'sale.create'); if started->>'kind'<>'execute' then return started; end if;
 op_id:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope); shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid();
 select * into operation_row from public.operations o where o.shop_id=shop and o.operation_id=op_id;
 if operation_row.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.sale_result(shop,op_id,'rejected','not_authorized'); end if;
 if operation_row.payload_version=1 then return private.sale_result(shop,op_id,'needs_attention','payment_allocation_required'); end if;
 payload:=private.parse_sale_payload_v2(parsed->'payload'); if payload is null then return private.sale_result(shop,op_id,'rejected','invalid_payload'); end if;
 sale_id:=(payload->>'saleId')::uuid;
 if exists(select 1 from jsonb_array_elements(payload->'payments') x(value) where x.value->>'method'='cash') then
  select * into session_row from public.shop_sessions s where s.id=operation_row.shop_session_id and s.shop_id=shop for update;
 else
  select * into session_row from public.shop_sessions s where s.id=operation_row.shop_session_id and s.shop_id=shop for share;
 end if;
 if not found then return private.sale_result(shop,op_id,'awaiting_dependencies','session_unresolved'); end if;
 if session_row.state<>'active' then return private.sale_result(shop,op_id,'needs_attention','session_not_active'); end if;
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
  insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents) values(sale_id,shop,op_id,operation_row.shop_session_id,actor,total_value::bigint);
  insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
   select (x->>'id')::uuid,shop,sale_id,(x->>'line_number')::smallint,(x->>'product_id')::uuid,x->>'product_name',(x->>'product_kind')::public.product_kind,x->>'unit_code',(x->>'pricing_mode')::public.pricing_mode,(x->>'quantity')::numeric,(x->>'unit_price_cents')::bigint,(x->>'line_total_cents')::bigint,nullif(x->>'product_price_id','')::uuid from jsonb_array_elements(lines) x;
  insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id)
   select sl.shop_id,sl.product_id,sl.product_kind,sl.unit_code,-sl.quantity,'sale',sl.id,op_id,operation_row.shop_session_id,actor from public.sale_lines sl where sl.shop_id=shop and sl.sale_id=sale_id and sl.product_kind='physical';
  insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id)
   select (x.value->>'paymentId')::uuid,shop,sale_id,x.value->>'method',(x.value->>'amountCents')::bigint,case when x.value->>'method'='card' then true else null end,op_id,operation_row.shop_session_id,actor from jsonb_array_elements(payload->'payments') x(value);
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
   select p.shop_id,p.operation_id,p.shop_session_id,p.actor_user_id,'cash_sale',p.amount_cents,'in',p.id from public.sale_payments p where p.shop_id=shop and p.sale_id=sale_id and p.method='cash';
 exception when unique_violation then get stacked diagnostics constraint_name=constraint_name;
  if constraint_name='sales_pkey' then return private.sale_result(shop,op_id,'rejected','sale_id_conflict');
  elsif constraint_name='sale_lines_pkey' then return private.sale_result(shop,op_id,'rejected','line_id_conflict');
  elsif constraint_name='sale_payments_pkey' then return private.sale_result(shop,op_id,'rejected','payment_id_conflict'); else raise; end if;
 end;
 return private.sale_result(shop,op_id,'accepted','sale_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','sale','id',sale_id))));
end $function$;

create function private.assert_cash_operation(target_shop uuid,target_operation uuid) returns void
language plpgsql security definer set search_path='' as $function$
declare op public.operations; payment_count bigint; cash_count bigint; expense_count bigint; deposit_count bigint; count_count bigint; movement_count bigint; total_payments numeric; sale_total bigint;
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
 if payment_count>0 and (op.operation_type<>'sale.create' or op.payload_version<>2) then raise exception 'sale payment requires accepted v2 sale operation' using errcode='23514'; end if;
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
 elsif op.operation_type='sale.create' and op.state<>'accepted' then
  if exists(select 1 from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation) then raise exception 'non-accepted sale owns business facts' using errcode='23514'; end if;
 end if;
 if movement_count>0 and op.state<>'accepted' then raise exception 'cash movement requires accepted operation' using errcode='23514'; end if;
end $function$;
create function private.check_cash_operation_commit() returns trigger language plpgsql security definer set search_path='' as $function$
begin
 if tg_table_name='operations' then perform private.assert_cash_operation(new.shop_id,new.operation_id);
 else perform private.assert_cash_operation(new.shop_id,new.operation_id); end if;
 return null;
end $function$;
create constraint trigger cash_operation_guard_from_operation after insert or update on public.operations deferrable initially deferred for each row execute function private.check_cash_operation_commit();
create constraint trigger cash_operation_guard_from_payment after insert on public.sale_payments deferrable initially deferred for each row execute function private.check_cash_operation_commit();
create constraint trigger cash_operation_guard_from_expense after insert on public.expenses deferrable initially deferred for each row execute function private.check_cash_operation_commit();
create constraint trigger cash_operation_guard_from_deposit after insert on public.bank_deposits deferrable initially deferred for each row execute function private.check_cash_operation_commit();
create constraint trigger cash_operation_guard_from_count after insert on public.cash_counts deferrable initially deferred for each row execute function private.check_cash_operation_commit();
create constraint trigger cash_operation_guard_from_movement after insert on public.cash_movements deferrable initially deferred for each row execute function private.check_cash_operation_commit();

create function private.guard_cash_fact_insert() returns trigger language plpgsql security definer set search_path='' as $function$
declare expected text; op public.operations;
begin
 if tg_op<>'INSERT' then raise exception 'cash facts are immutable' using errcode='23514'; end if;
 expected:=new.shop_id::text||':'||new.operation_id::text;
 if current_setting('avyl.operation_claim',true) is distinct from expected or current_setting('avyl.operation_execute',true) is distinct from expected then raise exception 'cash fact requires trusted operation execution' using errcode='42501'; end if;
 select * into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
 if op.actor_user_id is distinct from new.actor_user_id or op.shop_session_id is distinct from new.shop_session_id then raise exception 'cash fact provenance mismatch' using errcode='23514'; end if;
 if tg_table_name='cash_movements' and current_setting('avyl.cash_write',true) is distinct from expected then raise exception 'cash movement requires trusted cash writer' using errcode='42501'; end if;
 return new;
end $function$;
create function private.guard_cash_configuration_insert() returns trigger language plpgsql security definer set search_path='' as $function$
begin
 if tg_op<>'INSERT' then raise exception 'cash configuration history is immutable' using errcode='23514'; end if;
 if tg_table_name='cash_policies' and current_setting('avyl.cash_policy_write',true) is distinct from new.shop_id::text||':'||new.id::text then raise exception 'cash policy insert requires trusted configuration RPC' using errcode='42501'; end if;
 if tg_table_name='cash_opening_floats' and current_setting('avyl.cash_float_write',true) is distinct from new.shop_id::text||':'||new.id::text then raise exception 'opening float insert requires trusted configuration RPC' using errcode='42501'; end if;
 return new;
end $function$;
create trigger cash_policies_guard before insert or update or delete on public.cash_policies for each row execute function private.guard_cash_configuration_insert();
create trigger cash_opening_floats_guard before insert or update or delete on public.cash_opening_floats for each row execute function private.guard_cash_configuration_insert();
create trigger cash_movements_guard before insert or update or delete on public.cash_movements for each row execute function private.guard_cash_fact_insert();
create trigger expenses_guard before insert or update or delete on public.expenses for each row execute function private.guard_cash_fact_insert();
create trigger bank_deposits_guard before insert or update or delete on public.bank_deposits for each row execute function private.guard_cash_fact_insert();
create trigger cash_counts_guard before insert or update or delete on public.cash_counts for each row execute function private.guard_cash_fact_insert();
create trigger sale_payments_guard before insert or update or delete on public.sale_payments for each row execute function private.guard_cash_fact_insert();

revoke all on function private.cash_control_enabled(uuid),private.cash_session_basis(uuid,uuid),private.cash_session_close_blockers(uuid),private.require_cash_owner(uuid),private.guard_cash_fact_insert(),private.valid_banking_weekdays(smallint[]),private.parse_cash_cents(text) from public,anon,authenticated;
revoke all on function private.cash_movement_net_in_bigint_range(numeric,numeric) from public,anon,authenticated,service_role;
revoke all on function private.guard_cash_configuration_insert() from public,anon,authenticated;
revoke all on function private.cash_to_bigint(numeric) from public,anon,authenticated;
revoke all on function private.cash_payload_valid(jsonb,text) from public,anon,authenticated;
revoke all on function private.parse_sale_payload_v2(jsonb) from public,anon,authenticated;
revoke all on function private.assert_cash_operation(uuid,uuid),private.check_cash_operation_commit() from public,anon,authenticated;
revoke all on function public.expense_record(jsonb),public.bank_deposit_record(jsonb),public.cash_count(jsonb) from public,anon;
grant execute on function public.expense_record(jsonb),public.bank_deposit_record(jsonb),public.cash_count(jsonb) to authenticated;
revoke all on function public.set_cash_policy(uuid,uuid,text,smallint[]),public.record_opening_cash_float(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.set_cash_policy(uuid,uuid,text,smallint[]),public.record_opening_cash_float(uuid,uuid,uuid,text) to authenticated;
grant execute on function private.cash_session_basis(uuid,uuid) to authenticated,service_role;
grant execute on function private.cash_to_bigint(numeric) to authenticated,service_role;

commit;
