begin;

insert into public.operation_types(code,min_payload_version,max_payload_version)
values('credit.repayment.record',1,1);

alter table public.cash_movements add column repayment_id uuid;
alter table public.cash_movements drop constraint cash_movements_movement_type_check;
alter table public.cash_movements drop constraint cash_movements_check;
alter table public.cash_movements drop constraint cash_movements_check1;
alter table public.cash_movements add constraint cash_movements_movement_type_check
 check(movement_type in ('cash_sale','cash_expense','bank_deposit','cash_repayment'));
alter table public.cash_movements add constraint cash_movements_check
 check(num_nonnulls(sale_payment_id,expense_id,bank_deposit_id,repayment_id)=1);
alter table public.cash_movements add constraint cash_movements_check1
 check((movement_type='cash_sale' and direction='in' and sale_payment_id is not null and repayment_id is null) or
       (movement_type='cash_repayment' and direction='in' and repayment_id is not null and sale_payment_id is null and expense_id is null and bank_deposit_id is null) or
       (movement_type in ('cash_expense','bank_deposit') and direction='out' and ((movement_type='cash_expense' and expense_id is not null) or (movement_type='bank_deposit' and bank_deposit_id is not null)) and repayment_id is null));

create table public.credit_repayments (
 id uuid not null, shop_id uuid not null, customer_id uuid not null,
 operation_id uuid not null, shop_session_id uuid not null, actor_user_id uuid not null references auth.users(id) on delete restrict,
 method text not null check(method in ('cash','card')), amount_cents bigint not null check(amount_cents>0),
 terminal_approved boolean, recorded_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,id), unique(shop_id,id,customer_id), unique(shop_id,id,customer_id,amount_cents,method), unique(shop_id,operation_id),
 foreign key(shop_id,customer_id) references public.customers(shop_id,id) on delete restrict,
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict,
 check((method='cash' and terminal_approved is null) or (method='card' and terminal_approved is true))
);
alter table public.credit_obligations add constraint credit_obligations_customer_id_unique unique(shop_id,customer_id,id);
create table public.credit_repayment_allocations (
 shop_id uuid not null, repayment_id uuid not null, customer_id uuid not null, obligation_id uuid not null,
 allocation_seq integer not null check(allocation_seq>0), amount_cents bigint not null check(amount_cents>0),
 recorded_at timestamptz not null default clock_timestamp(), primary key(shop_id,repayment_id,allocation_seq),
 unique(shop_id,repayment_id,obligation_id),
 foreign key(shop_id,repayment_id,customer_id) references public.credit_repayments(shop_id,id,customer_id) on delete restrict,
 foreign key(shop_id,customer_id,obligation_id) references public.credit_obligations(shop_id,customer_id,id) on delete restrict
);
alter table public.cash_movements add constraint cash_movements_repayment_fk foreign key(shop_id,repayment_id) references public.credit_repayments(shop_id,id) on delete restrict;
create unique index cash_movement_repayment_uidx on public.cash_movements(shop_id,repayment_id) where repayment_id is not null;
create index credit_repayment_allocations_obligation_idx on public.credit_repayment_allocations(shop_id,customer_id,obligation_id);

create function private.guard_repayment_fact() returns trigger language plpgsql security definer set search_path='' as $f$
begin
 if tg_op<>'INSERT' then raise exception 'credit repayment facts are immutable' using errcode='23514'; end if;
 if tg_table_name='credit_repayments' then
  if current_setting('avyl.repayment_write',true) is distinct from new.shop_id::text||':'||new.operation_id::text then raise exception 'repayment requires trusted operation' using errcode='42501'; end if;
 else
  if current_setting('avyl.repayment_allocation_write',true) is distinct from new.shop_id::text||':'||new.repayment_id::text then raise exception 'allocation requires trusted repayment' using errcode='42501'; end if;
 end if;
 return new;
end $f$;
create function private.reject_repayment_truncate() returns trigger language plpgsql security definer set search_path='' as $f$
begin raise exception 'credit repayment facts are immutable' using errcode='23514'; end $f$;
create trigger credit_repayments_guard before insert or update or delete on public.credit_repayments for each row execute function private.guard_repayment_fact();
create trigger credit_repayments_no_truncate before truncate on public.credit_repayments for each statement execute function private.reject_repayment_truncate();
create trigger credit_repayment_allocations_guard before insert or update or delete on public.credit_repayment_allocations for each row execute function private.guard_repayment_fact();
create trigger credit_repayment_allocations_no_truncate before truncate on public.credit_repayment_allocations for each statement execute function private.reject_repayment_truncate();
create trigger credit_repayments_cash_guard before insert or update or delete on public.credit_repayments for each row execute function private.guard_cash_fact_insert();
create trigger credit_repayment_cash_movement_guard before insert or update or delete on public.cash_movements for each row execute function private.guard_cash_fact_insert();

create function private.guard_legacy_after_repayment() returns trigger language plpgsql security definer set search_path='' as $f$
begin
 if new.source='legacy' and exists(select 1 from public.credit_repayment_allocations a where a.shop_id=new.shop_id and a.customer_id=new.customer_id) then
  raise exception 'legacy bootstrap closed after repayment' using errcode='23514';
 end if;
 return new;
end $f$;
create trigger credit_obligations_repayment_bootstrap_guard before insert on public.credit_obligations for each row execute function private.guard_legacy_after_repayment();

create function private.check_credit_allocation_commit() returns trigger language plpgsql security definer set search_path='' as $f$
declare repayment_total numeric; repayment_amount numeric; obligation_total numeric; obligation_amount numeric;
begin
 select coalesce(sum(a.amount_cents::numeric),0),max(r.amount_cents::numeric) into repayment_total,repayment_amount
 from public.credit_repayment_allocations a join public.credit_repayments r on r.shop_id=a.shop_id and r.id=a.repayment_id
 where a.shop_id=new.shop_id and a.repayment_id=new.repayment_id;
 select coalesce(sum(a.amount_cents::numeric),0),max(o.original_cents::numeric) into obligation_total,obligation_amount
 from public.credit_repayment_allocations a join public.credit_obligations o on o.shop_id=a.shop_id and o.customer_id=a.customer_id and o.id=a.obligation_id
 where a.shop_id=new.shop_id and a.obligation_id=new.obligation_id;
 if repayment_total<>repayment_amount then raise exception 'repayment allocations must equal repayment amount' using errcode='23514'; end if;
 if obligation_total>obligation_amount then raise exception 'repayment allocations exceed obligation' using errcode='23514'; end if;
 return null;
end $f$;
create constraint trigger credit_allocation_deferred_guard after insert on public.credit_repayment_allocations deferrable initially deferred for each row execute function private.check_credit_allocation_commit();

alter table public.credit_repayments enable row level security;
alter table public.credit_repayments force row level security;
alter table public.credit_repayment_allocations enable row level security;
alter table public.credit_repayment_allocations force row level security;
revoke all on public.credit_repayments,public.credit_repayment_allocations from public,anon,authenticated,service_role;
-- Raw repayment tables remain inaccessible to API roles, including service_role.

create or replace function private.credit_position_current(target_shop uuid,target_customer uuid)
returns table(effective_limit bigint,outstanding numeric,headroom numeric)
language sql stable security definer set search_path=''
as $f$
 with debt as (select coalesce(sum(o.original_cents::numeric),0::numeric) amount from public.credit_obligations o where o.shop_id=target_shop and o.customer_id=target_customer),
 paid as (select coalesce(sum(a.amount_cents::numeric),0::numeric) amount from public.credit_repayment_allocations a where a.shop_id=target_shop and a.customer_id=target_customer)
 select private.effective_credit_limit(target_shop,target_customer),debt.amount-paid.amount,
 greatest(coalesce(private.effective_credit_limit(target_shop,target_customer)::numeric,0::numeric)-(debt.amount-paid.amount),0::numeric)
 from debt cross join paid
$f$;

drop view public.credit_obligation_view;
drop function private.read_credit_obligations(uuid);
create function private.read_credit_obligations(target_shop uuid)
returns table(shop_id uuid,customer_id uuid,obligation_id uuid,ledger_seq bigint,source text,ageing_basis text,display_kind text,original_cents text,issued_on date,due_on date,recorded_at timestamptz,allocated_cents text,remaining_cents text,payment_status text)
language sql stable security definer set search_path=''
as $f$
 select o.shop_id,o.customer_id,o.id,o.ledger_seq,o.source,o.ageing_basis,
 case when o.ageing_basis='legacy_cutover_due_date' then 'legacy_opening_balance' else o.source end,
 o.original_cents::text,o.issued_on,o.due_on,o.recorded_at,
 coalesce(sum(a.amount_cents::numeric),0)::text,(o.original_cents::numeric-coalesce(sum(a.amount_cents::numeric),0))::text,
 case when coalesce(sum(a.amount_cents::numeric),0)=o.original_cents::numeric then 'fully_paid' else 'open' end
 from public.credit_obligations o left join public.credit_repayment_allocations a on a.shop_id=o.shop_id and a.customer_id=o.customer_id and a.obligation_id=o.id
 where (target_shop is null or o.shop_id=target_shop) and exists(select 1 from public.shop_memberships m where m.shop_id=o.shop_id and m.user_id=auth.uid() and m.revoked_at is null)
 group by o.shop_id,o.customer_id,o.id
$f$;
create view public.credit_obligation_view with (security_invoker=true) as select (r).* from private.read_credit_obligations(null::uuid) r;
grant select on public.credit_obligation_view to authenticated;

create function private.read_credit_repayments(target_shop uuid)
returns table(shop_id uuid,repayment_id uuid,customer_id uuid,method text,amount_cents text,recorded_at timestamptz,allocations jsonb)
language sql stable security definer set search_path=''
as $f$
 select r.shop_id,r.id,r.customer_id,r.method,r.amount_cents::text,r.recorded_at,
 coalesce((select jsonb_agg(jsonb_build_object('obligationId',a.obligation_id,'amountCents',a.amount_cents::text) order by a.allocation_seq) from public.credit_repayment_allocations a where a.shop_id=r.shop_id and a.repayment_id=r.id),'[]'::jsonb)
 from public.credit_repayments r where (target_shop is null or r.shop_id=target_shop) and private.is_active_shop_member(r.shop_id)
$f$;
create view public.credit_repayment_view with (security_invoker=true) as select (r).* from private.read_credit_repayments(null::uuid) r;
revoke all on public.credit_repayment_view from public,anon,authenticated,service_role;
grant select on public.credit_repayment_view to authenticated;

create function private.assert_repayment_operation(target_shop uuid,target_operation uuid) returns void language plpgsql security definer set search_path='' as $f$
declare op public.operations; rep public.credit_repayments; movement_count bigint; allocation_total numeric;
begin
 select * into op from public.operations where shop_id=target_shop and operation_id=target_operation;
 if not found or op.operation_type<>'credit.repayment.record' then return; end if;
 select * into rep from public.credit_repayments where shop_id=target_shop and operation_id=target_operation;
 select count(*) into movement_count from public.cash_movements where shop_id=target_shop and operation_id=target_operation and repayment_id=rep.id;
 select coalesce(sum(a.amount_cents::numeric),0) into allocation_total from public.credit_repayment_allocations a where a.shop_id=target_shop and a.repayment_id=rep.id;
 if op.state='accepted' and op.result_code='repayment_replayed' then
  if rep.id is not null or not exists(select 1 from public.credit_repayments r where r.shop_id=target_shop and op.result_metadata->'entity_refs' @> jsonb_build_array(jsonb_build_object('type','credit_repayment','id',r.id::text))) then raise exception 'repayment replay provenance mismatch' using errcode='23514'; end if;
 elsif op.state='accepted' then
  if rep.id is null or allocation_total<>rep.amount_cents::numeric then raise exception 'accepted repayment allocation mismatch' using errcode='23514'; end if;
  if (rep.method='cash' and (movement_count<>1 or not exists(select 1 from public.cash_movements m where m.shop_id=target_shop and m.repayment_id=rep.id and m.amount_cents=rep.amount_cents and m.movement_type='cash_repayment' and m.direction='in'))) or (rep.method='card' and movement_count<>0) then raise exception 'repayment cash effect mismatch' using errcode='23514'; end if;
 elsif rep.id is not null or movement_count<>0 then raise exception 'non-accepted repayment owns facts' using errcode='23514'; end if;
end $f$;
create function private.check_repayment_operation_commit() returns trigger language plpgsql security definer set search_path='' as $f$
begin perform private.assert_repayment_operation(new.shop_id,new.operation_id); return null; end $f$;
create constraint trigger repayment_operation_deferred_guard after insert or update on public.operations deferrable initially deferred for each row execute function private.check_repayment_operation_commit();
create constraint trigger repayment_fact_deferred_guard after insert on public.credit_repayments deferrable initially deferred for each row execute function private.check_repayment_operation_commit();

create or replace function public.reveal_customer_id_number(p_shop_id uuid,p_customer_id uuid,p_context text)
returns jsonb language plpgsql security definer set search_path=''
as $f$
declare actor uuid:=auth.uid(); actor_role public.shop_role; membership_active boolean:=false; allowed boolean:=false; ident private.customer_identity_versions; revealed text;
 limits record; actor_allowed_count integer; customer_allowed_count integer; actor_denied_count integer; target_exists boolean; has_outstanding boolean:=false;
begin
 if actor is null or p_shop_id is null or p_customer_id is null or p_context is null or p_context not in ('repayment','identity_confirmation','owner_review') then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null); end if;
 perform pg_advisory_xact_lock(hashtextextended('customer-reveal:'||actor::text,2));
 select m.role,(m.revoked_at is null) into actor_role,membership_active from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor order by (m.revoked_at is null) desc limit 1 for share;
 if not coalesce(membership_active,false) then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null); end if;
 select exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) into target_exists;
 if actor_role='worker' and p_context='repayment' and target_exists then
  select p.outstanding>0 into has_outstanding from private.credit_position_current(p_shop_id,p_customer_id) p;
 end if;
 select * into limits from private.customer_reveal_limits();
 select count(*) filter(where a.outcome='allowed'),count(*) filter(where a.outcome='denied') into actor_allowed_count,actor_denied_count from private.customer_identity_reveal_audit a where a.actor_user_id=actor and a.revealed_at>clock_timestamp()-interval '1 hour';
 select count(*) into customer_allowed_count from private.customer_identity_reveal_audit a where a.shop_id=p_shop_id and a.actor_user_id=actor and a.customer_id=p_customer_id and a.revealed_at>clock_timestamp()-interval '1 hour' and a.outcome='allowed';
 if actor_denied_count>=limits.actor_denied_per_hour then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null); end if;
 if actor_role='owner' then allowed:=p_context in ('repayment','identity_confirmation','owner_review');
 elsif actor_role='worker' then allowed:=p_context in ('repayment','identity_confirmation') and exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.state='active') and (p_context<>'repayment' or has_outstanding); end if;
 allowed:=allowed and target_exists and actor_allowed_count<limits.actor_allowed_per_hour and customer_allowed_count<limits.customer_allowed_per_hour and actor_denied_count<limits.actor_denied_per_hour;
 if allowed then select * into ident from private.customer_identity_versions i where i.shop_id=p_shop_id and i.customer_id=p_customer_id order by i.version_no desc limit 1; if not found then allowed:=false; end if; end if;
 insert into private.customer_identity_reveal_audit(shop_id,customer_id,actor_user_id,actor_role,reveal_context,outcome) values(p_shop_id,case when target_exists then p_customer_id else null end,actor,actor_role,p_context,case when allowed then 'allowed' else 'denied' end);
 if not allowed then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null); end if;
 revealed:=private.identity_decrypt(p_shop_id,p_customer_id,ident.id_ciphertext,ident.encryption_key_version);
 return jsonb_build_object('allowed',true,'code','revealed','idNumber',revealed);
end $f$;

create or replace function public.record_credit_repayment(p_envelope jsonb) returns jsonb
language plpgsql security definer set search_path='' as $f$
#variable_conflict use_variable
declare started jsonb; parsed jsonb; payload jsonb; op public.operations; existing public.credit_repayments; shop uuid; opid uuid; actor uuid; customer uuid; rid uuid; method text; amount bigint; approved boolean; member uuid; session public.shop_sessions; total numeric; remaining numeric; allocated numeric; seq integer:=0; row_ob public.credit_obligations; left_cents numeric; each_cents bigint; current_cash numeric; basis record; next_cash numeric;
begin
 started:=private.begin_operation(p_envelope,'credit.repayment.record'); if started->>'kind'<>'execute' then return started; end if;
 opid:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope); shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid(); payload:=parsed->'payload';
 select * into op from public.operations r where r.shop_id=shop and r.operation_id=opid;
 if jsonb_typeof(payload)<>'object' or not (payload ?& array['repaymentId','customerId','method','amountCents']) or exists(select 1 from jsonb_object_keys(payload) k where k not in ('repaymentId','customerId','method','amountCents','terminalApproved')) then return private.finish_operation(shop,opid,'rejected','invalid_payload','{}'); end if;
 if coalesce(payload->>'repaymentId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or coalesce(payload->>'customerId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or payload->>'method' not in ('cash','card') then return private.finish_operation(shop,opid,'rejected','invalid_payload','{}'); end if;
 rid:=(payload->>'repaymentId')::uuid; customer:=(payload->>'customerId')::uuid; method:=payload->>'method';
 begin amount:=private.parse_credit_cents(payload->>'amountCents'); exception when others then return private.finish_operation(shop,opid,'rejected','amount_out_of_range','{}'); end;
 if amount<=0 then return private.finish_operation(shop,opid,'rejected','invalid_amount','{}'); end if;
 if (method='card' and payload->>'terminalApproved' is distinct from 'true') or (method='cash' and payload ? 'terminalApproved') then return private.finish_operation(shop,opid,'rejected','terminal_approval_required','{}'); end if;
 approved:=case when method='card' then true else null end;
 perform 1 from public.shops s where s.id=shop for share;
 select * into session from public.shop_sessions s where s.id=op.shop_session_id and s.shop_id=shop for update;
 if not found or session.state<>'active' then return private.finish_operation(shop,opid,'needs_attention','session_not_active','{}'); end if;
 select m.id into member from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null for share;
 if member is null then return private.finish_operation(shop,opid,'rejected','not_authorized','{}'); end if;
 perform private.customer_credit_lock(shop,customer);
 if not exists(select 1 from public.customers c where c.shop_id=shop and c.id=customer) then return private.finish_operation(shop,opid,'rejected','customer_unavailable','{}'); end if;
 select * into existing from public.credit_repayments x where x.shop_id=shop and x.id=rid;
 if found then
  if existing.customer_id=customer and existing.method=method and existing.amount_cents=amount and existing.terminal_approved is not distinct from approved then
   return private.finish_operation(shop,opid,'accepted','repayment_replayed',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','credit_repayment','id',rid))));
  end if;
  return private.finish_operation(shop,opid,'rejected','repayment_id_conflict','{}');
 end if;
 select coalesce(sum(o.original_cents::numeric),0) into total from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer;
 select coalesce(sum(a.amount_cents::numeric),0) into allocated from public.credit_repayment_allocations a where a.shop_id=shop and a.customer_id=customer;
 remaining:=total-allocated;
 if amount::numeric>remaining then return private.finish_operation(shop,opid,'rejected','repayment_exceeds_outstanding','{}'); end if;
 if method='cash' then
  select * into basis from private.cash_session_basis(shop,op.shop_session_id);
  select coalesce(sum(m.delta_cents::numeric),0) into current_cash from public.cash_movements m where m.shop_id=shop and m.shop_session_id=op.shop_session_id;
  next_cash:=current_cash+amount::numeric;
  if not private.cash_movement_net_in_bigint_range(current_cash,next_cash) or coalesce(basis.basis_cents::numeric,0)+next_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then return private.finish_operation(shop,opid,'rejected','amount_out_of_range','{}'); end if;
 end if;
 perform set_config('avyl.repayment_write',shop::text||':'||opid::text,true);
 insert into public.credit_repayments(id,shop_id,customer_id,operation_id,shop_session_id,actor_user_id,method,amount_cents,terminal_approved)
 values(rid,shop,customer,opid,op.shop_session_id,actor,method,amount,approved);
 perform set_config('avyl.repayment_allocation_write',shop::text||':'||rid::text,true);
 left_cents:=amount;
 for row_ob in select o.* from public.credit_obligations o where o.shop_id=shop and o.customer_id=customer order by o.ledger_seq,o.id for update loop
  exit when left_cents=0;
  select row_ob.original_cents::numeric-coalesce(sum(a.amount_cents::numeric),0) into allocated from public.credit_repayment_allocations a where a.shop_id=shop and a.obligation_id=row_ob.id;
  if allocated<=0 then continue; end if;
  each_cents:=least(left_cents,allocated)::bigint; seq:=seq+1;
  insert into public.credit_repayment_allocations(shop_id,repayment_id,customer_id,obligation_id,allocation_seq,amount_cents) values(shop,rid,customer,row_ob.id,seq,each_cents);
  left_cents:=left_cents-each_cents::numeric;
 end loop;
 if left_cents<>0 then raise exception 'repayment allocation invariant' using errcode='23514'; end if;
 if method='cash' then
  perform set_config('avyl.cash_write',shop::text||':'||opid::text,true);
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,repayment_id)
  values(shop,opid,op.shop_session_id,actor,'cash_repayment',amount,'in',rid);
 end if;
 return private.finish_operation(shop,opid,'accepted','repayment_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','credit_repayment','id',rid))));
end $f$;

revoke all on function public.record_credit_repayment(jsonb) from public,anon;
grant execute on function public.record_credit_repayment(jsonb) to authenticated;
revoke all on function private.guard_repayment_fact(),private.reject_repayment_truncate(),private.guard_legacy_after_repayment(),private.check_credit_allocation_commit(),private.read_credit_repayments(uuid) from public,anon,authenticated,service_role;
grant execute on function private.read_credit_repayments(uuid) to authenticated;
revoke all on function private.assert_repayment_operation(uuid,uuid),private.check_repayment_operation_commit() from public,anon,authenticated,service_role;
revoke all on function private.credit_position_current(uuid,uuid),private.read_credit_obligations(uuid) from public,anon,authenticated,service_role;
grant execute on function private.read_credit_obligations(uuid) to authenticated;

commit;
