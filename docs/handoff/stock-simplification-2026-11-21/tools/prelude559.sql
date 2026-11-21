create function pg_temp.u(k integer, kind integer, n integer) returns uuid language sql immutable as $$
  select format('559%s%s000-0000-4000-8000-%s',k,kind,lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.fixture(k integer) returns void language sql security definer as $$
  insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
   (pg_temp.u(k,1,1),'authenticated','authenticated','no-attest-'||k||'-o@example.test','',now(),'{}','{}'),
   (pg_temp.u(k,1,2),'authenticated','authenticated','no-attest-'||k||'-w@example.test','',now(),'{}','{}');
  insert into public.shops(id,name) values (pg_temp.u(k,0,1),'No attestation shop '||k);
  insert into public.shop_memberships(shop_id,user_id,role) values
   (pg_temp.u(k,0,1),pg_temp.u(k,1,1),'owner'),(pg_temp.u(k,0,1),pg_temp.u(k,1,2),'worker');
  insert into public.devices(shop_id,id,first_seen_by) values
   (pg_temp.u(k,0,1),pg_temp.u(k,2,1),pg_temp.u(k,1,1)),(pg_temp.u(k,0,1),pg_temp.u(k,2,2),pg_temp.u(k,1,2));
$$;
-- who: 1 = Owner, 2 = Worker
create function pg_temp.env(k integer, n integer, who integer, op_type text, version integer, payload jsonb, session_n integer default 1)
returns jsonb language sql stable security definer as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',format('559c%s000-0000-4000-8000-%s',k,lpad(n::text,12,'0'))::uuid,
    'operationType',op_type,'payloadVersion',version,'shopId',pg_temp.u(k,0,1),'actorId',pg_temp.u(k,1,who),
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id=pg_temp.u(k,0,1) and m.user_id=pg_temp.u(k,1,who)),
    'deviceId',pg_temp.u(k,2,who),'localSequence',n,'shopSessionId',pg_temp.u(k,3,session_n),
    'clientCreatedAt','2026-11-20T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
-- Owner setup in an open (not trading) session: two products, opening stock, and costs (p1 known, p2 unknown).
create function pg_temp.prep(k integer, with_costs boolean default true) returns void language plpgsql as $$
begin
  perform public.open_shop_session(pg_temp.u(k,3,1),pg_temp.u(k,0,1));
  perform public.create_product(pg_temp.u(k,4,1),pg_temp.u(k,0,1),'Paraffin '||k,'physical','each','fixed',pg_temp.u(k,5,1),1500);
  perform public.create_product(pg_temp.u(k,4,2),pg_temp.u(k,0,1),'Bread '||k,'physical','each','fixed',pg_temp.u(k,5,2),1500);
  perform public.inventory_opening_balance(pg_temp.env(k,1,1,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u(k,6,1),'lines',jsonb_build_array(
    jsonb_build_object('lineId',pg_temp.u(k,6,2),'productId',pg_temp.u(k,4,1),'quantityThousandths','5000'),
    jsonb_build_object('lineId',pg_temp.u(k,6,3),'productId',pg_temp.u(k,4,2),'quantityThousandths','3000')))));
  if with_costs then perform pg_temp.costs(k); end if;
end $$;
create function pg_temp.costs(k integer) returns void language plpgsql as $$
begin
    perform public.inventory_costing_declaration_save_v1(pg_temp.env(k,2,1,'inventory.costing.declaration_save',1,
      jsonb_build_object('productId',pg_temp.u(k,4,1),'expectedQuantityThousandths','5000','basis','known','valueMinor','5000','evidence','Supplier invoice','expectedRevisionId',null)));
    perform public.inventory_costing_declaration_save_v1(pg_temp.env(k,3,1,'inventory.costing.declaration_save',1,
      jsonb_build_object('productId',pg_temp.u(k,4,2),'expectedQuantityThousandths','3000','basis','unknown','evidence','Old stock, no receipt','expectedRevisionId',null)));
end $$;
create function pg_temp.pay(k integer, qty1 text default '5000') returns jsonb language sql stable as $$
  select jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    jsonb_build_object('productId',pg_temp.u(k,4,1),'expectedQuantityThousandths',qty1,'basis','known','valueMinor','5000','evidence','Supplier invoice'),
    jsonb_build_object('productId',pg_temp.u(k,4,2),'expectedQuantityThousandths','3000','basis','unknown','evidence','Old stock, no receipt')))
$$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values('luna.wac.bounded.v1','TEST ONLY suite 559','pgTAP suite 559') on conflict do nothing;

-- ---------- helpers (created as the owner so they can read the private cost tables) ----------
select pg_temp.fixture(1); select pg_temp.fixture(2); select pg_temp.fixture(3); select pg_temp.fixture(4); select pg_temp.fixture(5);
create function pg_temp.pos(k integer, p uuid) returns text language sql security definer as $$
  select (x.costed_milli/1000)::bigint||' known / '||(x.uncosted_milli/1000)::bigint||' unknown / valueMinor '||round(x.value_subminor/1000000,2)
  from private.cost_position(pg_temp.u(k,0,1),p) x $$;
create function pg_temp.entry_states(k integer, p uuid) returns text language sql security definer as $$
  select coalesce(string_agg(e.entry_purpose||':'||e.cost_state,',' order by e.recorded_at,e.entry_purpose),'(none)')
  from private.inventory_cost_entries e where e.shop_id=pg_temp.u(k,0,1) and e.product_id=p $$;
create function pg_temp.entries_md5(k integer) returns text language sql security definer as $$
  select md5(coalesce(string_agg(e.entry_id::text||e.cost_state||e.quantity_numerator::text||coalesce(e.value_minor_numerator::text,'-'),'|' order by e.entry_id),''))
  from private.inventory_cost_entries e where e.shop_id=pg_temp.u(k,0,1) $$;
create function pg_temp.newprod(k integer, n integer, nm text) returns void language sql as $$
  select public.create_product(pg_temp.u(k,4,n),pg_temp.u(k,0,1),nm,'physical','each','fixed',pg_temp.u(k,5,n),2500)
$$;
-- v2 and v1 opening payload builders. who 1 = Owner, 2 = Worker.
create function pg_temp.op2(k integer, n integer, who integer, lines jsonb, session_n integer default 1) returns jsonb language sql stable as $$
  select pg_temp.env(k,n,who,'inventory.opening_balance',2,jsonb_build_object('openingId',pg_temp.u(k,6,n),'lines',lines),session_n)
$$;
create function pg_temp.op1(k integer, n integer, lines jsonb) returns jsonb language sql stable as $$
  select pg_temp.env(k,n,1,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u(k,6,n),'lines',lines))
$$;
create function pg_temp.line(k integer, n integer, p integer, qty text, cost jsonb default null) returns jsonb language sql stable as $$
  select jsonb_build_object('lineId',pg_temp.u(k,6,n+500),'productId',pg_temp.u(k,4,p),'quantityThousandths',qty)||case when cost is null then '{}'::jsonb else jsonb_build_object('cost',cost) end
$$;
create function pg_temp.sale(k integer, n integer, p integer, qty text, total text) returns jsonb language sql as $$
  select public.create_sale(pg_temp.env(k,n,2,'sale.create',2,jsonb_build_object('saleId',pg_temp.u(k,8,n),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.u(k,8,n+100),'method','cash','amountCents',total)),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(k,8,n+200),'productId',pg_temp.u(k,4,p),'pricingMode','fixed',
      'quantityThousandths',qty,'priceId',pg_temp.u(k,5,p),'expectedLineTotalCents',total)))))
$$;
create function pg_temp.k(total text, ev text default 'Supplier invoice 1042') returns jsonb language sql immutable as $$
  select jsonb_build_object('basis','known','totalCostCents',total,'evidence',ev) $$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;

