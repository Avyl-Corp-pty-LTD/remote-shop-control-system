begin;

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
 if (method='card' and payload->'terminalApproved' is distinct from 'true'::jsonb) or (method='cash' and payload ? 'terminalApproved') then return private.finish_operation(shop,opid,'rejected','terminal_approval_required','{}'); end if;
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

revoke all on function public.record_credit_repayment(jsonb) from public, anon, service_role;
grant execute on function public.record_credit_repayment(jsonb) to authenticated;

commit;
