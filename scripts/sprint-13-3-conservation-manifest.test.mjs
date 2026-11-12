import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const { dbUrl: localUrl } = requireDisposableSupabase(disposableConfigFromEnvironment());
const manifest = JSON.parse(
  readFileSync(resolve('scripts/fixtures/sprint-13-3-conservation-manifest.json'), 'utf8'),
);
const query = String.raw`
select jsonb_build_object(
  'version',1,
  'databaseEngine','PostgreSQL 17',
  'includedSchemas',jsonb_build_array('public','private','storage','rcss_resolution'),
  'platformManagedStorage',jsonb_build_object(
    'relations',(select jsonb_agg(c.relname order by c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='storage' and c.relkind in ('r','p') and c.relname not in ('objects','buckets')),
    'differentialClass','F','allowedDelta',0,
    'rationale','These eight relations are platform-managed storage metadata introduced by the installed Storage schema. They are not RCSS canonical business facts. §12.6 requires complete storage-schema coverage, so the differential includes them as a strict zero-delta guard.'),
  'excludedSchemas',jsonb_build_object(
    'auth','platform identity and session state mutated by test logins',
    'realtime','platform broadcast','_realtime','platform broadcast internals',
    'net','pg_net queue; PUBLIC baseline pinned under F-NET','vault','platform secrets',
    'supabase_functions','platform function metadata','supabase_migrations','platform migration metadata',
    'graphql','platform extension schema','graphql_public','platform extension schema','extensions','platform or extension objects'),
  'relations',(select jsonb_agg(jsonb_build_object(
      'schema',n.nspname,'name',c.relname,
      'class',case
        when n.nspname='rcss_resolution' then 'R'
        when n.nspname='public' and c.relname in ('operations','operation_payloads','operation_conflicts','operation_dependencies','devices','device_actors') then 'K'
        when (n.nspname='private' and c.relname in ('credit_consumer_registry','credit_consumer_test_registry','refund_consumer_registry','evidence_kind_registry','inventory_costing_activations','inventory_cost_registered_writers','inventory_costing_release_approvals','inventory_costing_shop_release_authorizations'))
          or (n.nspname='public' and c.relname in ('cash_policies','credit_policies','digital_sale_policies','expense_categories','operation_types','units','closing_regime_activation_gate','closing_regime_activations','closing_regime_cutover_classification','stock_count_regime_activations')) then 'C'
        else 'F' end,
      'primaryKey',coalesce((select jsonb_agg(a.attname order by k.ordinality) from pg_constraint con cross join lateral unnest(con.conkey) with ordinality k(attnum,ordinality) join pg_attribute a on a.attrelid=con.conrelid and a.attnum=k.attnum where con.conrelid=c.oid and con.contype='p'),'[]'::jsonb)) order by n.nspname,c.relname)
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','private','storage','rcss_resolution') and c.relkind in ('r','p')),
  'sequences',(select jsonb_agg(jsonb_build_object('schema',n.nspname,'name',c.relname,'class','F') order by n.nspname,c.relname)
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','private','rcss_resolution') and c.relkind='S'))::text`;
const actual = JSON.parse(
  execFileSync('psql', [localUrl, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', query], {
    encoding: 'utf8',
  }),
);
assert.deepEqual(
  actual,
  manifest,
  'catalog relations, PK ordering, schemas, classes, and sequences match the frozen local manifest',
);
assert.equal(
  actual.relations.length,
  manifest.relations.length,
  'every actual RCSS table is manifest-covered by the loaded fixture',
);
assert.equal(
  actual.sequences.length,
  manifest.sequences.length,
  'every actual RCSS sequence is manifest-covered by the loaded fixture',
);
assert.equal(
  manifest.relations.filter((item) => item.class === 'R').length,
  5,
  'all five resolution tables are classified R',
);
assert.equal(
  manifest.relations.filter((item) => item.class === 'K').length,
  6,
  'all six kernel/device tables are classified K',
);
assert.equal(
  manifest.relations.find(
    (item) => item.schema === 'private' && item.name === 'inventory_cost_entries',
  )?.class,
  'F',
  'immutable inventory cost entries are factual records',
);
assert.deepEqual(
  manifest.relations
    .filter(
      (item) =>
        item.schema === 'private' &&
        [
          'inventory_costing_activations',
          'inventory_cost_registered_writers',
          'inventory_costing_release_approvals',
          'inventory_costing_shop_release_authorizations',
        ].includes(item.name),
    )
    .filter((item) => item.class === 'C')
    .map((item) => item.name)
    .sort(),
  [
    'inventory_cost_registered_writers',
    'inventory_costing_activations',
    'inventory_costing_release_approvals',
    'inventory_costing_shop_release_authorizations',
  ].sort(),
  'costing activation and release-control records are configuration',
);
assert.equal(
  manifest.relations.find(
    (item) => item.schema === 'private' && item.name === 'customer_credit_access_decisions',
  )?.class,
  'F',
  'append-only customer credit decisions are factual records',
);
assert.equal(
  manifest.relations.find(
    (item) => item.schema === 'private' && item.name === 'digital_sale_policy_events',
  )?.class,
  'F',
  'append-only digital sale policy history is factual',
);
assert.equal(
  manifest.relations.find(
    (item) => item.schema === 'public' && item.name === 'digital_sale_policies',
  )?.class,
  'C',
  'the current digital sale policy is configuration',
);
assert.deepEqual(
  manifest.platformManagedStorage.relations,
  manifest.relations
    .filter((item) => item.schema === 'storage' && !['objects', 'buckets'].includes(item.name))
    .map((item) => item.name)
    .sort(),
  'all supplemental platform-managed Storage relations are explicitly named in the zero-delta scope',
);
assert.equal(manifest.platformManagedStorage.differentialClass, 'F');
assert.equal(manifest.platformManagedStorage.allowedDelta, 0);
assert.ok(
  manifest.relations.every((item) => item.primaryKey.length > 0),
  'no table is missing its deterministic H1 primary key',
);
assert.ok(
  manifest.relations.every((item) => ['F', 'C', 'K', 'R'].includes(item.class)),
  'every table has a fail-closed conservation class',
);
console.log(
  `Sprint 13.3 conservation manifest passed (12 assertions; ${manifest.relations.length} tables, ${manifest.sequences.length} sequences).`,
);
