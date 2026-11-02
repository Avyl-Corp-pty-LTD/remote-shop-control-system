begin;
select no_plan();

-- D8 reader fixtures are disposable synthetic rows in this transaction. The
-- test exercises the production classifier directly; replication role is used
-- only to build minimal canonical-shaped rows without invoking unrelated
-- session-close workflows. The transaction is rolled back at the end.
insert into public.shops(id,name) values('45810000-0000-4000-8000-000000000001','Sprint 13.3 D8 reader fixture');
insert into public.shops(id,name) values('45810000-0000-4000-8000-000000000002','Sprint 13.3 D8 other shop');
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('45800000-0000-4000-8000-000000000001','authenticated','authenticated','sprint13-3-d8@example.test','',now(),'{}','{}');

set local session_replication_role=replica;
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,closed_at,closed_by,business_date,session_ordinal,session_order_basis) values
 ('45820000-0000-4000-8000-000000000001','45810000-0000-4000-8000-000000000001','closed','2026-10-20 08:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-20 17:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-20',1,'allocated'),
 ('45820000-0000-4000-8000-000000000002','45810000-0000-4000-8000-000000000001','closed','2026-10-21 08:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-21 17:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-21',2,'allocated'),
 ('45820000-0000-4000-8000-000000000003','45810000-0000-4000-8000-000000000001','closed','2026-10-22 08:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-22 17:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-22',3,'allocated'),
 ('45820000-0000-4000-8000-000000000004','45810000-0000-4000-8000-000000000001','closed','2026-10-23 08:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-23 17:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-23',4,'allocated'),
 ('45820000-0000-4000-8000-000000000005','45810000-0000-4000-8000-000000000001','closed','2026-10-24 08:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-24 17:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-24',null,'unknown');

create function pg_temp.seed_subject(p_n integer,p_product uuid default null,p_sale_session integer default 3)
returns table(shop_id uuid,operation_id uuid,product_id uuid)
language plpgsql as $seed_subject$
declare p uuid:=coalesce(p_product,('4583'||lpad(p_n::text,28,'0'))::uuid); op uuid:=('4584'||lpad(p_n::text,28,'0'))::uuid;
begin
  insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
    actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state,result_code,processed_at)
  values('45810000-0000-4000-8000-000000000001',op,'sale.create',1,1,decode(repeat('ab',32),'hex'),1,
    '45800000-0000-4000-8000-000000000001','owner',('4585'||lpad(p_n::text,28,'0'))::uuid,p_n,
    ('45820000-0000-4000-8000-'||lpad(p_sale_session::text,12,'0'))::uuid,clock_timestamp(),'Africa/Johannesburg','needs_attention','d8_fixture',clock_timestamp());
  return query select '45810000-0000-4000-8000-000000000001'::uuid,op,p;
end
$seed_subject$;

create function pg_temp.seed_count(p_n integer,p_product uuid,p_session integer,p_ordinal integer,p_difference numeric,p_mode text,
  p_shop uuid default '45810000-0000-4000-8000-000000000001')
returns uuid language plpgsql as $seed_count$
declare cid uuid:=('4586'||lpad(p_n::text,28,'0'))::uuid;
  decision_id uuid:=('4587'||lpad(p_n::text,28,'0'))::uuid;
  decision_op uuid:=('4588'||lpad(p_n::text,28,'0'))::uuid;
  line_id uuid:=('4589'||lpad(p_n::text,28,'0'))::uuid;
begin
  insert into public.stock_counts(id,shop_id,shop_session_id,closing_attempt_seq,closing_history_id,closing_to_state,
    operation_id,shop_count_ordinal,visibility_generation,blind_context_id,actor_user_id,actor_membership_id,device_id,
    validity,local_unsynced_physical_count,inventory_watermark_basis)
  values(cid,p_shop,('45820000-0000-4000-8000-'||lpad(p_session::text,12,'0'))::uuid,
    p_ordinal,('458a'||lpad(p_n::text,28,'0'))::uuid,'closing',('458b'||lpad(p_n::text,28,'0'))::uuid,p_ordinal,1,
    ('458c'||lpad(p_n::text,28,'0'))::uuid,'45800000-0000-4000-8000-000000000001',('458d'||lpad(p_n::text,28,'0'))::uuid,
    ('458e'||lpad(p_n::text,28,'0'))::uuid,'valid',0,'legacy_unrecorded');
insert into public.stock_count_lines(shop_id,count_id,product_id,unit_code,expected_quantity,counted_quantity,entry_marker)
  values(p_shop,cid,p_product,'each',10,10+p_difference,'entered');
  if p_mode in ('rejected','incomplete','complete') then
    insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
      actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state,result_code,processed_at)
    values(p_shop,decision_op,'stock.reconciliation_decide',1,1,decode(repeat('cd',32),'hex'),1,
      '45800000-0000-4000-8000-000000000001','owner',('458f'||lpad(p_n::text,28,'0'))::uuid,100+p_n,
      ('45820000-0000-4000-8000-'||lpad(p_session::text,12,'0'))::uuid,clock_timestamp(),'Africa/Johannesburg',
      case when p_mode='incomplete' then 'needs_attention' else 'accepted' end,
      case when p_mode='incomplete' then 'decision_pending' else 'decision_recorded' end,clock_timestamp());
    insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
    values(p_shop,decision_id,cid,decision_op,'45800000-0000-4000-8000-000000000001',('458d'||lpad(p_n::text,28,'0'))::uuid);
    insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
    values(p_shop,line_id,decision_id,cid,p_product,'each',p_difference,true,
      case when p_mode='rejected' then 'reject' else 'approve' end,
      case when p_mode='rejected' then null else p_difference end,
      case when p_mode='rejected' then 'not_adjusted' else 'count_confirmed' end);
    if p_mode='complete' then
      insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
        operation_id,shop_session_id,actor_user_id,reconciliation_line_id,ledger_seq,ledger_seq_basis)
      values(p_shop,p_product,'physical','each',p_difference,'count_adjustment',
        decision_op,('45820000-0000-4000-8000-'||lpad(p_session::text,12,'0'))::uuid,'45800000-0000-4000-8000-000000000001',
        line_id,1000+p_n,'recorded');
    end if;
  end if;
  return cid;
end
$seed_count$;
reset session_replication_role;

create temporary table d8_subjects(n integer primary key, shop_id uuid,operation_id uuid,product_id uuid);
set local session_replication_role=replica;
insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
values('45830000-0000-4000-8000-000000000009','45810000-0000-4000-8000-000000000001',
  'D8 residue product','physical','each','fixed','45800000-0000-4000-8000-000000000001','45800000-0000-4000-8000-000000000001');
insert into d8_subjects select n,s.shop_id,s.operation_id,s.product_id from generate_series(1,11) n
cross join lateral pg_temp.seed_subject(n,
  case when n=9 then '45830000-0000-4000-8000-000000000009'::uuid else null end,
  case when n=6 then 3 when n=10 then 5 else 2 end) s;
reset session_replication_role;

-- no candidate; zero difference (even with no claim it proves nothing); pending;
-- rejected; superseded-undecided; incomplete approved proof; complete proof.
set local session_replication_role=replica;
select pg_temp.seed_count(1,(select product_id from d8_subjects where n=2),3,101,0,'none');
select pg_temp.seed_count(2,(select product_id from d8_subjects where n=3),3,102,1,'none');
select pg_temp.seed_count(3,(select product_id from d8_subjects where n=4),3,103,1,'rejected');
select pg_temp.seed_count(4,(select product_id from d8_subjects where n=5),3,104,1,'none');
select pg_temp.seed_count(5,(select product_id from d8_subjects where n=6),2,105,1,'none');
select pg_temp.seed_count(6,(select product_id from d8_subjects where n=5),1,106,1,'none');
select pg_temp.seed_count(7,(select product_id from d8_subjects where n=7),3,107,1,'incomplete');
-- Pending competes with complete: precedence selects the complete adjustment.
select pg_temp.seed_count(8,(select product_id from d8_subjects where n=8),3,108,1,'none');
select pg_temp.seed_count(9,(select product_id from d8_subjects where n=8),4,109,1,'complete');
-- Two complete candidates tie by outcome; the lower shop_count_ordinal wins.
select pg_temp.seed_count(10,(select product_id from d8_subjects where n=9),3,110,1,'complete');
select pg_temp.seed_count(11,(select product_id from d8_subjects where n=9),4,111,1,'complete');
-- Unknown sale order and unknown count order are both fail-closed.
select pg_temp.seed_count(12,(select product_id from d8_subjects where n=10),3,112,1,'none');
select pg_temp.seed_count(13,(select product_id from d8_subjects where n=11),5,113,1,'none');
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,closed_at,closed_by,business_date,session_ordinal,session_order_basis)
values('45820000-0000-4000-8000-000000000006','45810000-0000-4000-8000-000000000002','closed','2026-10-24 08:00:00+00',
  '45800000-0000-4000-8000-000000000001','2026-10-24 17:00:00+00','45800000-0000-4000-8000-000000000001','2026-10-24',3,'allocated');
select pg_temp.seed_count(14,(select product_id from d8_subjects where n=7),3,114,1,'none','45810000-0000-4000-8000-000000000002');
select pg_temp.seed_count(15,(select product_id from d8_subjects where n=1),3,115,1,'none','45810000-0000-4000-8000-000000000002');
reset session_replication_role;

create temporary table d8_results as
select s.n,s.product_id,d.* from d8_subjects s
cross join lateral rcss_resolution.resolution_goods_count_disposition(s.shop_id,s.operation_id,s.product_id) d;
select is((select code from d8_results where n=1),'no_later_count','no eligible later count produces no_later_count');
select is((select code from d8_results where n=2),'zero_difference_no_inference','zero-difference counts never infer that a late sale occurred');
select ok((select proof_count_id is null and proof_decision_line_id is null and proof_movement_id is null from d8_results where n=2),
  'zero-difference evidence never manufactures physical proof');
select is((select code from d8_results where n=3),'count_decision_pending','an undecided approved-candidate count remains pending');
select is((select code||':'||detail from d8_results where n=4),'no_valid_approved_count_decision:rejected','a rejected count decision is explicitly unresolved');
select is((select code||':'||detail from d8_results where n=5),'no_valid_approved_count_decision:superseded_undecided','an older candidate superseded by a later count is not treated as approved');
select is((select code from d8_results where n=6),'no_later_count','a count earlier than the sale is not a later count');
select is((select code from d8_results where n=7),'count_evidence_incomplete','another shop count does not upgrade an incomplete local approved line');
select is((select code from d8_results where n=8),'represented_by_count_adjustment','a complete approved count adjustment outranks a competing pending count');
select ok((select proof_count_id=(select id from public.stock_counts where shop_id='45810000-0000-4000-8000-000000000001' and shop_count_ordinal=109)
  from d8_results where n=8),
  'the selected outcome keeps proof refs from the complete candidate, not the pending candidate');
select is((select proof_decision_operation_id from d8_results where n=8),
  (select d.operation_id from public.stock_reconciliation_decision_lines dl
    join public.stock_reconciliation_decisions d on d.shop_id=dl.shop_id and d.id=dl.decision_id
    where dl.id=(select proof_decision_line_id from d8_results where n=8)),
  'D8 records the canonical decision operation ID, not the decision header ID');
select is((select code from d8_results where n=9),'represented_by_count_adjustment','multiple approved complete counts remain represented');
select ok((select proof_count_id=(select id from public.stock_counts where shop_id='45810000-0000-4000-8000-000000000001' and shop_count_ordinal=110)
  from d8_results where n=9),
  'equal-precedence candidates select the lowest shop_count_ordinal');
select is((select code from d8_results where n=10),'session_order_unknown','unknown operation session order fails closed');
select is((select code from d8_results where n=11),'session_order_unknown','unknown count session order fails closed');
select is((select code from rcss_resolution.resolution_goods_count_disposition('45810000-0000-4000-8000-000000000001',
  (select operation_id from d8_subjects where n=1),(select product_id from d8_subjects where n=1))),'no_later_count',
  'a count from another shop cannot be proof');
select is((select code from rcss_resolution.resolution_goods_count_disposition('45810000-0000-4000-8000-000000000001',
  (select operation_id from d8_subjects where n=7),'4583ffffffffffffffffffffffffffff'::uuid)),'no_later_count',
  'a count for another product cannot be proof');

-- Pair a complete canonical count adjustment with a canonical residue on the
-- same late-sale operation. D8 may identify the represented count, but the
-- operation snapshot must remain unresolved because the sale already has a
-- canonical fact; the count is not authority to bless that fact.
set local session_replication_role=replica;
insert into public.operation_payloads(shop_id,operation_id,payload)
select s.shop_id,s.operation_id,jsonb_build_object('saleId','45830000-0000-4000-8000-000000000009',
  'lines',jsonb_build_array(jsonb_build_object('lineId','45890000-0000-4000-8000-000000000009',
    'productId',s.product_id,'pricingMode','fixed','quantityThousandths','1000',
    'priceId','458d0000-0000-4000-8000-000000000009','expectedLineTotalCents','100')))
from d8_subjects s where s.n=9;
insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents)
select '45830000-0000-4000-8000-000000000009',s.shop_id,s.operation_id,
  '45820000-0000-4000-8000-000000000002','45800000-0000-4000-8000-000000000001',100
from d8_subjects s where s.n=9;
reset session_replication_role;
create temporary table d8_residue_rows as
select row_value from d8_subjects s
cross join lateral jsonb_array_elements(rcss_resolution.resolution_snapshot(
  s.shop_id,'operation',s.operation_id)->'rows') row_value
where s.n=9;
select is((select code from d8_results where n=9),'represented_by_count_adjustment',
  'the canonical count proof itself remains represented for the matching product');
select is((select (row_value::jsonb->>'tier')||'/'||(row_value::jsonb->>'code') from d8_residue_rows where row_value::jsonb->>'domain'='goods'),
  'unresolved/canonical_residue_present','canonical residue prevents a represented count from producing verified goods');
select is((select (row_value::jsonb->>'tier')||'/'||(row_value::jsonb->>'code') from d8_residue_rows where row_value::jsonb->>'domain'='integrity'),
  'unresolved/canonical_residue_present','the integrity residue is explicit and unresolved');
select ok(not exists(select 1 from d8_residue_rows where row_value::jsonb->>'tier'='verified'),
  'canonical residue plus a complete count cannot yield any verified snapshot row');

select * from finish();
rollback;
