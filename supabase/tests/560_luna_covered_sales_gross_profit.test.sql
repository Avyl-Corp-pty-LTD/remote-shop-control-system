begin;
select no_plan();

-- Covered-sales gross profit (decision D6; migration 20261121130000). Rolled back; synthetic data only; run on a
-- disposable database. Proves: v1 is unchanged inside v2, whole sale groups are included or excluded, revenue and
-- COGS come from the same groups, linked refunds and corrections follow their sale, the partition and agreement
-- checks hold, and nothing is written.
--   shop 1: activated, trading, mixed known / unknown / partial sales, refunds and corrections
--   shop 2: activated, trading, only fully costed sales          shop 3: no sessions in the range
--   shop 4: not activated                                          shop 5: used for the integrity-error case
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


create function pg_temp.sale2(k integer, n integer, a integer, qa text, ta text, b integer, qb text, tb text) returns jsonb language sql as $$
  select public.create_sale(pg_temp.env(k,n,2,'sale.create',2,jsonb_build_object('saleId',pg_temp.u(k,8,n),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.u(k,8,n+100),'method','cash','amountCents',((ta::bigint)+(tb::bigint))::text)),
    'lines',jsonb_build_array(
      jsonb_build_object('lineId',pg_temp.u(k,8,n+200),'productId',pg_temp.u(k,4,a),'pricingMode','fixed','quantityThousandths',qa,'priceId',pg_temp.u(k,5,a),'expectedLineTotalCents',ta),
      jsonb_build_object('lineId',pg_temp.u(k,8,n+300),'productId',pg_temp.u(k,4,b),'pricingMode','fixed','quantityThousandths',qb,'priceId',pg_temp.u(k,5,b),'expectedLineTotalCents',tb)))))
$$;
create function pg_temp.emergency(k integer, n integer, p integer, qty integer) returns jsonb language sql as $$
  select public.purchase_record_emergency(pg_temp.env(k,n,1,'purchase.record_emergency',2,jsonb_build_object(
    'purchaseId',pg_temp.u(k,9,n),'receiptId',pg_temp.u(k,9,n+1),'supplierName','D6 emergency','reason','urgent_restock',
    'paymentSource','non_till','paymentAmountCents','1','lines',jsonb_build_array(jsonb_build_object(
      'purchaseLineId',pg_temp.u(k,9,n+2),'receiptLineId',pg_temp.u(k,9,n+3),'productId',pg_temp.u(k,4,p),
      'quantityThousandths',(qty*1000)::text,'lineCostCents','null'::jsonb)))))
$$;
create function pg_temp.refund(k integer, n integer, sale_n integer, line_n integer, qty integer, cash integer) returns text language plpgsql as $$
declare r jsonb; auth uuid; att uuid;
begin
  r:=public.sale_refund_authorize(pg_temp.env(k,n,1,'sale.refund.authorize',1,jsonb_build_object('saleId',pg_temp.u(k,8,sale_n),
    'expectedRevision',0,'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId',pg_temp.u(k,8,line_n),
      'reverseQuantityThousandths',(qty*1000)::text,'returnDisposition','returned_sellable')),
    'tenderInstruction',jsonb_build_object('cashReversalCents',cash::text,'cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','defer_to_count','reasonCode','customer_return')));
  if r->>'state'<>'accepted' then return 'authorize:'||(r->>'code'); end if;
  select (x->>'id')::uuid into auth from jsonb_array_elements(r->'metadata'->'entity_refs') x where x->>'type'='refund_authorization';
  r:=public.sale_refund_attempt_start(pg_temp.env(k,n+1,1,'sale.refund.attempt_start',1,jsonb_build_object('authorizationId',auth,'method','cash','expectedAmountCents',cash::text)));
  if r->>'state'<>'accepted' then return 'start:'||(r->>'code'); end if;
  select (x->>'id')::uuid into att from jsonb_array_elements(r->'metadata'->'entity_refs') x where x->>'type'='refund_attempt';
  r:=public.sale_refund_attempt_report(pg_temp.env(k,n+2,1,'sale.refund.attempt_report',1,jsonb_build_object('attemptId',att,'outcome','executed')));
  if r->>'state'<>'accepted' then return 'report:'||(r->>'code'); end if;
  r:=public.sale_refund_finalize(pg_temp.env(k,n+3,1,'sale.refund.finalize',1,jsonb_build_object('authorizationId',auth)));
  return r->>'code';
end $$;
create function pg_temp.correct(k integer, n integer, sale_n integer, line_n integer, qty integer, replacement integer, cash integer) returns jsonb language sql as $$
  select public.correct_sale(pg_temp.env(k,n,1,'sale.correct',1,jsonb_build_object('saleId',pg_temp.u(k,8,sale_n),
    'expectedRevision',0,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId',pg_temp.u(k,8,line_n),
      'reverseQuantityThousandths',(qty*1000)::text,'replacement',jsonb_build_object('productId',pg_temp.u(k,4,replacement),
        'quantityThousandths',(qty*1000)::text,'pricingMode','fixed','priceId',pg_temp.u(k,5,replacement)))),
    'effectiveTenderCents',jsonb_build_object('cash',cash::text,'card','0','credit','0'),'stockEffectAck','none')))
$$;
-- Reader result of shop k for the business date of its session 1 (as the Owner).
create function pg_temp.fp2(k integer) returns jsonb language sql volatile as $$
  select public.owner_financial_performance_v2(pg_temp.u(k,0,1),(select business_date from public.shop_sessions where id=pg_temp.u(k,3,1)),
    (select business_date+1 from public.shop_sessions where id=pg_temp.u(k,3,1))) $$;
create function pg_temp.fp1(k integer) returns jsonb language sql volatile as $$
  select public.owner_financial_performance_v1(pg_temp.u(k,0,1),(select business_date from public.shop_sessions where id=pg_temp.u(k,3,1)),
    (select business_date+1 from public.shop_sessions where id=pg_temp.u(k,3,1))) $$;
-- Independent oracle: exact COGS (cents) of the given sales, straight from the movements and cost entries.
create function pg_temp.oracle_cogs(k integer, sales integer[]) returns numeric language sql security definer as $$
  select coalesce(-sum(e.value_minor_numerator*1000000/e.value_minor_denominator)/1000000,0)
  from private.inventory_cost_entries e join public.inventory_movements m on m.shop_id=e.shop_id and m.id=e.movement_id
  left join public.sale_lines sl on sl.shop_id=m.shop_id and sl.id=m.sale_line_id
  left join public.sale_amendment_lines al on al.shop_id=m.shop_id and al.id=m.sale_amendment_line_id
  where e.shop_id=pg_temp.u(k,0,1) and e.entry_purpose='inventory_movement' and e.value_minor_numerator is not null
    and coalesce(sl.sale_id,al.sale_id)=any(select pg_temp.u(k,8,s) from unnest(sales) s) $$;
create function pg_temp.entry_count(k integer) returns bigint language sql security definer as $$
  select count(*) from private.inventory_cost_entries where shop_id=pg_temp.u(k,0,1) $$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;

-- ====================== shop 1: mixed scenario ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select pg_temp.prep(1);
select is(public.inventory_costing_activate(pg_temp.env(1,10,1,'inventory.costing.activate',1,pg_temp.pay(1)))->>'code','costing_activated','1: costing is activated');
select is(public.record_opening_cash_float(pg_temp.u(1,0,1),pg_temp.u(1,7,1),pg_temp.u(1,3,1),'100000')->>'amount_cents','100000','1: opening cash is recorded so cash refunds have a basis');
select lives_ok($$select public.activate_shop_session('55913000-0000-4000-8000-000000000001')$$,'1: trading starts');
select pg_temp.newprod(1,3,'P3 known'); select pg_temp.newprod(1,4,'P4 unknown'); select pg_temp.newprod(1,5,'P5 mixed pool'); select pg_temp.newprod(1,6,'P6 known');
select is(public.inventory_opening_balance(pg_temp.op2(1,20,1,jsonb_build_array(pg_temp.line(1,20,3,'50000',pg_temp.k('25000')))))->>'code','opening_recorded','1: P3 opened, 50 units, R250.00 known');
select is(public.inventory_opening_balance(pg_temp.op2(1,21,1,jsonb_build_array(pg_temp.line(1,21,4,'50000',jsonb_build_object('basis','unknown')))))->>'code','opening_recorded','1: P4 opened, 50 units, cost unknown');
select is(public.inventory_opening_balance(pg_temp.op2(1,22,1,jsonb_build_array(pg_temp.line(1,22,5,'20000',pg_temp.k('10000')))))->>'code','opening_recorded','1: P5 opened, 20 units, R100.00 known');
select is(public.inventory_opening_balance(pg_temp.op2(1,23,1,jsonb_build_array(pg_temp.line(1,23,6,'50000',pg_temp.k('10000')))))->>'code','opening_recorded','1: P6 opened, 50 units, R100.00 known');
select is(pg_temp.emergency(1,24,5,20)->>'code','emergency_purchase_recorded','1: 20 more P5 units arrive from an emergency purchase with no cost (the pool is now 20 known and 20 unknown)');
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.sale(1,30,3,'10000','25000')->>'state','accepted','A: 10 x P3 (known)');
select is(pg_temp.sale(1,31,4,'10000','25000')->>'state','accepted','B: 10 x P4 (unknown)');
select is(pg_temp.sale(1,32,5,'10000','25000')->>'state','accepted','C: 10 x P5 (mixed pool: partial cost)');
select is(pg_temp.sale2(1,33,6,'4000','10000',4,'2000','5000')->>'state','accepted','D: one sale with a known line (4 x P6) and an unknown line (2 x P4)');
select is(pg_temp.sale(1,34,6,'6000','15000')->>'state','accepted','E: 6 x P6 (known), refunded below');
select is(pg_temp.sale(1,35,4,'2000','5000')->>'state','accepted','F: 2 x P4 (unknown), refunded below');
select is(pg_temp.sale(1,36,6,'2000','5000')->>'state','accepted','G: 2 x P6 (known), corrected to P3 (known) below');
select is(pg_temp.sale(1,37,6,'2000','5000')->>'state','accepted','H: 2 x P6 (known), corrected to P4 (unknown) below');
select pg_temp.act(pg_temp.u(1,1,1));
select is(pg_temp.refund(1,40,34,234,2,5000),'refund_completed','E: Owner refunds 2 of 6 (known cost restored)');
select is(pg_temp.refund(1,50,35,235,1,2500),'refund_completed','F: Owner refunds 1 of 2 (the original cost was unknown)');
select is(pg_temp.correct(1,60,36,236,2,3,5000)->>'state','accepted','G: Owner corrects 2 x P6 into 2 x P3 (both known)');
select is(pg_temp.correct(1,61,37,237,2,4,5000)->>'state','accepted','H: Owner corrects 2 x P6 into 2 x P4 (the replacement is unknown)');
reset role;
create temporary table before_state(entries bigint) on commit drop;
insert into before_state select pg_temp.entry_count(1);
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));

-- v1 is unchanged inside v2
select is((pg_temp.fp2(1) - 'coveredGrossProfit' - 'contractVersion' - 'report' - 'provenance' - 'asOf' - 'cutoff'),
          (pg_temp.fp1(1) - 'contractVersion' - 'report' - 'provenance' - 'asOf' - 'cutoff'),
  'v2 carries every v1 figure unchanged (v1 is called as is)');
select is(pg_temp.fp2(1)->>'contractVersion','2','v2 declares contract version 2');
select is(pg_temp.fp1(1)->>'contractVersion','1','v1 still declares contract version 1');
select ok(pg_temp.fp1(1)->'physicalCogs'->>'availability' in ('UNKNOWN','PARTIAL'),'overall gross profit stays unavailable: the period has uncovered events');
select is(pg_temp.fp1(1)->'physicalCogs'->>'grossProfitCents',null,'overall gross profit is null, never estimated');

-- the covered measure
select is(pg_temp.fp2(1)->'coveredGrossProfit'->>'availability','AVAILABLE','covered gross profit is available');
select is(pg_temp.fp2(1)->'coveredGrossProfit'->>'scope','fully_costed_sales_only','it declares its scope');
select is((pg_temp.fp2(1)->'coveredGrossProfit'->>'includedSaleCount')||'/'||(pg_temp.fp2(1)->'coveredGrossProfit'->>'excludedSaleCount'),'3/5',
  'whole sales: A, E and G are covered; B, C, D, F and H are excluded entirely');
select is(pg_temp.fp2(1)->'coveredGrossProfit'->>'coveredRevenueCents','40000','covered revenue: A 25000 + E (15000 - 5000 refunded) + G 5000');
select is(pg_temp.fp2(1)->'coveredGrossProfit'->>'excludedPhysicalRevenueCents','72500','excluded revenue: B 25000 + C 25000 + D 15000 + F (5000 - 2500) + H 5000');
select is(((pg_temp.fp2(1)->'coveredGrossProfit'->>'coveredRevenueCents')::numeric+(pg_temp.fp2(1)->'coveredGrossProfit'->>'excludedPhysicalRevenueCents')::numeric)::text,
  pg_temp.fp1(1)->'revenue'->>'physicalNetRecognizedSalesCents','R-P8: covered + excluded revenue equals the physical net sales of the period');
reset role;
select is(round(pg_temp.oracle_cogs(1,array[30,34,36]))::bigint::text,(pg_temp.fp2(1)->'coveredGrossProfit'->>'coveredCogsCents'),
  'covered COGS equals the independently summed ledger cost of exactly the covered sales (A, E, G), including refund and correction effects');
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(((pg_temp.fp2(1)->'coveredGrossProfit'->>'coveredRevenueCents')::numeric-(pg_temp.fp2(1)->'coveredGrossProfit'->>'coveredCogsCents')::numeric)::text,
  pg_temp.fp2(1)->'coveredGrossProfit'->>'coveredGrossProfitCents','covered gross profit is covered revenue minus covered COGS, from the same sales');
select is(pg_temp.fp2(1)->'coveredGrossProfit'->'excludedReasons','[{"reason": "UNKNOWN_COST", "saleCount": 4}, {"reason": "PARTIAL_COST", "saleCount": 1}]'::jsonb,
  'exclusion reasons use the fixed priority and sum to the excluded sale count');
select is(pg_temp.fp2(1)->'coveredGrossProfit'->'checks',jsonb_build_object('R-P8','PASS','R-P9','PASS','R-P10','PASS'),'R-P8, R-P9 and R-P10 pass');
select ok(pg_temp.fp2(1)->'coveredGrossProfit'->>'coverageBasisPoints' is not null and (pg_temp.fp2(1)->'coveredGrossProfit'->>'coverageBasisPoints')::numeric between 0 and 10000,
  'coverage (basis points of net revenue) is defined and within 0 to 10000');
select is(pg_temp.fp2(1)->'coveredGrossProfit'->>'disclosure','Gross profit on fully costed physical sales only. Excludes digital services. This is not total shop profit.','it carries the fixed disclosure and is never labelled total profit');
select ok(not (pg_temp.fp2(1)->'coveredGrossProfit' ? 'estimatedTotalProfit'),'no estimated total profit exists');
-- Mixed sale D: its known line is not counted at all
select ok((pg_temp.fp2(1)->'coveredGrossProfit'->>'coveredRevenueCents')::numeric = 40000
  and (pg_temp.fp2(1)->'coveredGrossProfit'->>'coveredRevenueCents')::numeric < 40000+10000,
  'the known line of mixed sale D (R100.00) is not in covered revenue: the sale is excluded as a whole');
-- Nothing is written
reset role;
select is(pg_temp.entry_count(1),(select entries from before_state),'the covered reader wrote no cost entry');
set local role authenticated;

-- ====================== authorization ======================
select pg_temp.act(pg_temp.u(1,1,2));
select throws_ok($$select pg_temp.fp2(1)$$,null,null,'a Worker cannot read the covered measure');
select pg_temp.act(pg_temp.u(2,1,1));
select throws_ok($$select pg_temp.fp2(1)$$,null,null,'the Owner of another shop cannot read this shop');
reset role;
set local role anon;
select throws_ok($$select public.owner_financial_performance_v2('55910000-0000-4000-8000-000000000001','2026-11-20','2026-11-21')$$,'42501',null,'an anonymous caller is refused');
reset role;
select ok(not has_function_privilege('authenticated','private.fp_covered_sales_v1(uuid,date,date,jsonb)','EXECUTE'),'the internal helper is not callable by application roles');

-- ====================== integrity: a broken ledger never gets a covered figure ======================
set local session_replication_role=replica;
update private.inventory_cost_entries set shop_session_id=pg_temp.u(1,3,9)
  where shop_id=pg_temp.u(1,0,1) and entry_id=(select e.entry_id from private.inventory_cost_entries e where e.shop_id=pg_temp.u(1,0,1) and e.entry_purpose='inventory_movement' and e.movement_id=
    (select m.id from public.inventory_movements m where m.shop_id=pg_temp.u(1,0,1) and m.sale_line_id=pg_temp.u(1,8,230)));
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(pg_temp.fp2(1)->'coveredGrossProfit'->>'availability','INTEGRITY_ERROR','when the profitability reconciliation fails, the covered measure is INTEGRITY_ERROR');
select is(pg_temp.fp2(1)->'coveredGrossProfit'->>'coveredGrossProfitCents',null,'and it shows no covered profit figure');
reset role;

-- ====================== shop 2: everything fully costed ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(2,1,1));
select pg_temp.prep(2);
select is(public.inventory_costing_activate(pg_temp.env(2,10,1,'inventory.costing.activate',1,pg_temp.pay(2)))->>'code','costing_activated','2: costing is activated');
select lives_ok($$select public.activate_shop_session('55923000-0000-4000-8000-000000000001')$$,'2: trading starts');
select pg_temp.newprod(2,3,'Known A'); select pg_temp.newprod(2,4,'Known B');
select is(public.inventory_opening_balance(pg_temp.op2(2,20,1,jsonb_build_array(pg_temp.line(2,20,3,'50000',pg_temp.k('25000')),pg_temp.line(2,21,4,'30000',jsonb_build_object('basis','known_zero','totalCostCents','0','evidence','Free samples')))))->>'code','opening_recorded','2: a known product and a known R0.00 product');
select pg_temp.act(pg_temp.u(2,1,2));
select is(pg_temp.sale(2,30,3,'10000','25000')->>'state','accepted','2: sale of 10 known units');
select is(pg_temp.sale(2,31,4,'4000','10000')->>'state','accepted','2: sale of 4 known R0.00 units (COGS exactly zero)');
select pg_temp.act(pg_temp.u(2,1,1));
select is(pg_temp.fp2(2)->'physicalCogs'->>'availability','AVAILABLE','2: overall gross profit is available');
select is(pg_temp.fp2(2)->'coveredGrossProfit'->>'excludedSaleCount','0','2: no sale is excluded');
select is(pg_temp.fp2(2)->'coveredGrossProfit'->>'coveredCogsCents',pg_temp.fp2(2)->'physicalCogs'->>'amountCents','2: R-P9: covered COGS equals overall COGS exactly');
select is(pg_temp.fp2(2)->'coveredGrossProfit'->>'coveredGrossProfitCents',
  (((pg_temp.fp2(2)->'revenue'->>'physicalNetRecognizedSalesCents')::numeric)-((pg_temp.fp2(2)->'physicalCogs'->>'amountCents')::numeric))::text,
  '2: R-P9: covered gross profit equals overall physical revenue minus overall COGS exactly');
select is(pg_temp.fp2(2)->'coveredGrossProfit'->>'salesDataStatus',pg_temp.fp2(2)->'completeness'->>'physicalSales','2: the covered block discloses the period''s sales-data status (an in-progress day is not final)');
select is(pg_temp.fp2(2)->'coveredGrossProfit'->>'coveredRevenueCents',pg_temp.fp2(2)->'revenue'->>'physicalNetRecognizedSalesCents','2: covered revenue is all physical revenue');
select is(pg_temp.fp2(2)->'coveredGrossProfit'->>'coverageBasisPoints','10000','2: coverage is 100%');
select is(pg_temp.fp2(2)->'coveredGrossProfit'->>'coveredCogsCents','5000','2: COGS is R50.00: the R0.00 units add nothing, a genuine known zero is covered');

-- ====================== no sessions in the range, and a shop that is not activated ======================
select pg_temp.act(pg_temp.u(2,1,1));
select is(public.owner_financial_performance_v2(pg_temp.u(2,0,1),'2026-01-01','2026-01-02')->'coveredGrossProfit'->>'availability','NO_SESSIONS_IN_PERIOD','no sessions in the range');
select is(public.owner_financial_performance_v2(pg_temp.u(2,0,1),'2026-01-01','2026-01-02')->'coveredGrossProfit'->'checks'->>'R-P8','NOT_APPLICABLE','checks are not applicable without sessions');
select pg_temp.act(pg_temp.u(4,1,1));
select pg_temp.prep(4,false);
select is(pg_temp.fp2(4)->'coveredGrossProfit'->>'availability','NOT_ACTIVATED','a shop whose costing is not activated gets NOT_ACTIVATED');
select is(pg_temp.fp2(4)->'coveredGrossProfit'->>'coveredGrossProfitCents',null,'and no covered figure');

select * from finish();
rollback;
