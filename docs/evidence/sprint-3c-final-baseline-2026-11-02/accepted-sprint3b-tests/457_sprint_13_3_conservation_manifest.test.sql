begin;
select no_plan();

-- Load the reviewed source fixture. It is generated from
-- scripts/fixtures/sprint-13-3-conservation-manifest.json and checked by the
-- Node differential runner; no catalog cardinality is duplicated here.
\ir fixtures/sprint-13-3-conservation-manifest.inc

create temporary table sprint133_actual_relations on commit drop as
select n.nspname schema_name,c.relname name,
  case when n.nspname='rcss_resolution' then 'R'
    when n.nspname='public' and c.relname in ('operations','operation_payloads','operation_conflicts','operation_dependencies','devices','device_actors') then 'K'
    when (n.nspname='private' and c.relname in ('credit_consumer_registry','credit_consumer_test_registry','refund_consumer_registry','evidence_kind_registry','inventory_costing_activations','inventory_cost_registered_writers','inventory_costing_release_approvals','inventory_costing_shop_release_authorizations'))
      or (n.nspname='public' and c.relname in ('cash_policies','credit_policies','digital_sale_policies','expense_categories','operation_types','units','closing_regime_activation_gate','closing_regime_activations','closing_regime_cutover_classification','stock_count_regime_activations')) then 'C'
    else 'F' end class,
  coalesce((select jsonb_agg(a.attname order by k.ordinality) from pg_constraint p
    cross join lateral unnest(p.conkey) with ordinality k(attnum,ordinality)
    join pg_attribute a on a.attrelid=p.conrelid and a.attnum=k.attnum
    where p.conrelid=c.oid and p.contype='p'),'[]'::jsonb) primary_key
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','private','storage','rcss_resolution') and c.relkind in ('r','p');
create temporary table sprint133_actual_sequences on commit drop as
select n.nspname schema_name,c.relname name from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','private','rcss_resolution') and c.relkind='S';

select is((select count(*) from sprint133_actual_relations),(select count(*) from sprint133_fixture_relations),
  'CM-FC1: catalog table count is derived from the conservation fixture');
select is((select count(*) from sprint133_actual_sequences),(select count(*) from sprint133_fixture_sequences),
  'CM-FC1: catalog sequence count is derived from the conservation fixture');
select ok(not exists((select schema_name,name,class,primary_key from sprint133_actual_relations
    except all select schema_name,name,class,primary_key from sprint133_fixture_relations)
  union all (select schema_name,name,class,primary_key from sprint133_fixture_relations
    except all select schema_name,name,class,primary_key from sprint133_actual_relations)),
  'CM-FC1/CM-FC3: every actual table, class and primary-key order matches the fixture exactly');
select ok(not exists((select schema_name,name from sprint133_actual_sequences
    except all select schema_name,name from sprint133_fixture_sequences)
  union all (select schema_name,name from sprint133_fixture_sequences
    except all select schema_name,name from sprint133_actual_sequences)),
  'CM-FC1: every sequence matches the fixture exactly');
select ok(not exists(select 1 from pg_namespace n where n.nspname not like 'pg_%'
  and n.nspname<>'information_schema'
  and n.nspname not in (select distinct schema_name from sprint133_fixture_relations)
  and n.nspname not in (select schema_name from sprint133_fixture_exclusions)),
  'CM-FC2: every non-system schema is explicitly included or excluded with a reason');
select ok(not exists(select 1 from sprint133_actual_relations a where jsonb_array_length(a.primary_key)=0),
  'CM-D1: every conserved table has a deterministic primary-key ordering');
select ok(not exists(select 1 from sprint133_actual_relations a
  where exists(select 1 from pg_constraint p cross join lateral unnest(p.conkey) k(attnum)
    join pg_attribute x on x.attrelid=p.conrelid and x.attnum=k.attnum
    where p.conrelid=to_regclass(format('%I.%I',a.schema_name,a.name)) and p.contype='p' and not x.attnotnull)),
  'CM-D1: every primary-key ordering component is non-null');
select is((select count(*) from sprint133_fixture_relations where class='R'),5::bigint,
  '§12.10: exactly five dedicated resolution relations are class R');
select is((select count(*) from sprint133_fixture_relations where class='K'),6::bigint,
  '§12.10: operation and device kernel relations are class K');
select is((select class from sprint133_fixture_relations where schema_name='private' and name='inventory_cost_entries'),'F',
  '§12.10: immutable inventory cost entries are factual records (F)');
select is((select class from sprint133_fixture_relations where schema_name='private' and name='inventory_costing_activations'),'C',
  '§12.10: per-shop costing activation is configuration (C)');
select ok(not exists(select 1 from sprint133_fixture_relations where schema_name='storage' and class<>'F'),
  'platform-managed Storage tables are explicitly covered as zero-delta F rows, not treated as RCSS write targets');
select is((select array_agg(name order by name)::text from sprint133_fixture_platform_storage),
  '{buckets_analytics,buckets_vectors,iceberg_namespaces,iceberg_tables,migrations,s3_multipart_uploads,s3_multipart_uploads_parts,vector_indexes}',
  'M-06: exact supplemental platform-managed Storage relation inventory is documented');
select ok(not exists((select name from sprint133_actual_relations where schema_name='storage'
      and name not in ('objects','buckets') except select name from sprint133_fixture_platform_storage)
    union all (select name from sprint133_fixture_platform_storage except
      select name from sprint133_actual_relations where schema_name='storage' and name not in ('objects','buckets')))
  and not exists(select 1 from sprint133_fixture_relations where schema_name='storage'
    and name in (select name from sprint133_fixture_platform_storage) and class<>'F'),
  'M-06: supplemental platform metadata is complete and frozen at zero delta, without being described as canonical RCSS business facts');

create temporary table cm_h1_a(id text collate "C" not null, tie_id uuid not null, payload jsonb, nullable_text text,
  primary key(id,tie_id));
create temporary table cm_h1_b(like cm_h1_a including all);
insert into cm_h1_a values
  ('z','90000000-0000-4000-8000-000000000001','{"b":2,"a":1}'::jsonb,null),
  ('a','90000000-0000-4000-8000-000000000002','{"a":1,"b":2}'::jsonb,'present');
insert into cm_h1_b values
  ('a','90000000-0000-4000-8000-000000000002','{"b":2,"a":1}'::jsonb,'present'),
  ('z','90000000-0000-4000-8000-000000000001','{"a":1,"b":2}'::jsonb,null);
select is((select encode(extensions.digest(convert_to(string_agg(to_jsonb(t)::text,E'\n'
    order by t.id collate "C",t.tie_id), 'UTF8'),'sha256'),'hex') from cm_h1_a t),
  (select encode(extensions.digest(convert_to(string_agg(to_jsonb(t)::text,E'\n'
    order by t.id collate "C",t.tie_id), 'UTF8'),'sha256'),'hex') from cm_h1_b t),
  'CM-D2: insertion order, nulls and jsonb key order do not change H1');
update cm_h1_b set nullable_text='changed' where id='z';
select isnt((select encode(extensions.digest(convert_to(string_agg(to_jsonb(t)::text,E'\n'
    order by t.id collate "C",t.tie_id), 'UTF8'),'sha256'),'hex') from cm_h1_a t),
  (select encode(extensions.digest(convert_to(string_agg(to_jsonb(t)::text,E'\n'
    order by t.id collate "C",t.tie_id), 'UTF8'),'sha256'),'hex') from cm_h1_b t),
  'CM-D3: changing null to a value changes H1');

select * from finish();
rollback;
