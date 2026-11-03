import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const reader = readFileSync(
  'supabase/migrations/20261103260000_sprint_13_5_activity_sale_detail_route.sql',
  'utf8',
);
const base = readFileSync(
  'supabase/migrations/20261103250000_sprint_13_5_activity_canonical_coverage.sql',
  'utf8',
);
const indexes = readFileSync(
  'supabase/migrations/20261103350000_sprint_13_5_activity_source_page_indexes.sql',
  'utf8',
);
const reporting = readFileSync(
  'supabase/migrations/20261106190000_phase_2_sprint_3e_reporting_corrections.sql',
  'utf8',
);
const contract = readFileSync('packages/sync-contracts/src/owner-reports.ts', 'utf8');
const taxonomy = readFileSync('docs/decisions/SPRINT_13_5_ACTIVITY_TAXONOMY.md', 'utf8');
const router = readFileSync('apps/web/src/app/App.tsx', 'utf8');
const allSql = `${base}\n${reader}\n${reporting}`;

const classes = [
  'BUSINESS_EVENT',
  'OWNER_DECISION',
  'LIFECYCLE_STEP',
  'EXCEPTION_SIGNAL',
  'INTEGRITY',
];
for (const eventClass of classes) {
  assert.ok(allSql.includes(`'${eventClass}'`), `SQL emits ${eventClass}`);
  assert.ok(contract.includes(`'${eventClass}'`), `strict contract accepts ${eventClass}`);
  assert.ok(taxonomy.includes(`\`${eventClass}\``), `taxonomy documents ${eventClass}`);
}

const sources = [
  'shop_session_state_history',
  'shop_session_closes',
  'sales',
  'sale_amendments',
  'sale_refund_authorization_transitions',
  'sale_refund_attempts',
  'sale_refund_attempt_reports',
  'sale_refund_completions',
  'sale_refund_payouts',
  'purchases',
  'receipts',
  'inventory_conversions',
  'inventory_openings',
  'stock_write_offs',
  'stock_counts',
  'stock_reconciliation_decisions',
  'product_prices',
  'product_stock_threshold_history',
  'customers',
  'customer_credit_limits',
  'credit_repayments',
  'expenses',
  'bank_deposits',
  'cash_counts',
  'owner_cash_variance_reviews',
  'resolution_records',
  'local_recovery_claims',
];
for (const source of sources) {
  assert.ok(allSql.includes(source), `reader exposes canonical source ${source}`);
}

const newSourceIndexes = [
  ['activity_purchase_page_idx', 'public.purchases'],
  ['activity_receipt_page_idx', 'public.receipts'],
  ['activity_conversion_page_idx', 'public.inventory_conversions'],
  ['activity_write_off_page_idx', 'public.stock_write_offs'],
  ['activity_opening_page_idx', 'public.inventory_openings'],
  ['activity_stock_count_history_page_idx', 'public.stock_counts'],
  ['activity_price_page_idx', 'public.product_prices'],
  ['activity_customer_page_idx', 'public.customers'],
  ['activity_credit_limit_page_idx', 'public.customer_credit_limits'],
  ['activity_resolution_page_idx', 'rcss_resolution.resolution_records'],
  ['activity_refund_completion_page_idx', 'private.sale_refund_completions'],
];
for (const [indexName, relation] of newSourceIndexes) {
  const indexStart = indexes.indexOf(`create index if not exists ${indexName}`);
  assert.ok(indexStart >= 0, `source index ${indexName} exists`);
  const definition = indexes.slice(indexStart, indexes.indexOf(';', indexStart));
  assert.ok(definition.includes(`on ${relation}(shop_id,`), `${indexName} scopes paging by shop`);
}

for (const field of [
  "'eventId'",
  "'eventClass'",
  "'sourceId'",
  "'source'",
  "'operationId'",
  "'sessionId'",
  "'recordedAt'",
  "'clientCreatedAt'",
  "'actorRole'",
  "'actorRef'",
  "'actorUserId'",
  "'amountCents'",
  "'definitionVersion'",
]) {
  assert.ok(allSql.includes(field), `Activity v2 response preserves ${field}`);
}
assert.match(reader, /order by x\.server_time desc,x\.event_id desc/);
assert.match(reader, /scopeKey/);
assert.match(reader, /p_from is null or e\.server_time>=p_from/);
assert.match(reader, /p_to is null or e\.server_time<p_to/);
assert.match(reader, /sale_refund_completions/);
assert.match(reader, /sale_refund_payouts/);
assert.match(reporting, /cash\.custody_handed_over/);
assert.match(reporting, /cash_custody_handed_over/);
assert.match(allSql, /p_actor_role is null or p_actor_role='unknown'.*'INTEGRITY'/s);
const stockCountBranchStart = reader.indexOf("'stock_counts',c.id::text");
const stockCountBranchEnd = reader.indexOf('union all', stockCountBranchStart);
assert.ok(stockCountBranchStart >= 0 && stockCountBranchEnd > stockCountBranchStart);
const stockCountBranch = reader.slice(stockCountBranchStart, stockCountBranchEnd);
assert.match(stockCountBranch, /from public\.stock_counts c join public\.operations/);
assert.doesNotMatch(
  stockCountBranch,
  /validity\s*=\s*'valid'/,
  'submitted stock-count Activity identity is retained when current validity changes',
);

for (const route of [
  'path="/owner"',
  'path="sales"',
  'path="reports"',
  'path="reports/sale/:saleId"',
  'path="stock"',
  'path="attention"',
  'path="cash"',
  'path="catalogue"',
  'path="credit"',
])
  assert.ok(
    router.includes(route),
    `Activity detail destinations resolve through Owner router (${route})`,
  );

console.log(
  `Activity taxonomy/source/route checks passed (${classes.length} classes, ${sources.length} canonical sources).`,
);
