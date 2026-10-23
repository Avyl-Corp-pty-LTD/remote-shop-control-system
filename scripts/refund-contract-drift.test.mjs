import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  new URL(
    '../supabase/migrations/20261102070000_sprint_13_2b_refund_lifecycle.sql',
    import.meta.url,
  ),
  'utf8',
);
// After the F-1 merge the canonical refund allow-lists live in the shared Owner dashboard contract.
const contract = readFileSync(
  new URL('../packages/sync-contracts/src/owner-dashboard.ts', import.meta.url),
  'utf8',
);
const compat = readFileSync(
  new URL('../packages/sync-contracts/src/owner-refund-compat.ts', import.meta.url),
  'utf8',
);

function capture(source, expression, label) {
  const match = source.match(expression);
  assert.ok(match, `Could not extract ${label} from Sprint 13.2B SQL`);
  return match[1];
}

function literals(source) {
  return [...source.matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

function sqlCheckValues(column, expression) {
  return literals(capture(migration, expression, `${column} check domain`));
}

function clientArray(name) {
  const body = capture(
    contract,
    new RegExp(`export const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as const`),
    name,
  );
  return literals(body);
}

function assertExactSet(label, serverValues, clientValues) {
  const server = [...new Set(serverValues)].sort();
  const client = [...new Set(clientValues)].sort();
  assert.deepEqual(
    client,
    server,
    `${label}: supported client values must exactly match SQL emissions`,
  );
}

const authorizationStates = sqlCheckValues(
  'authorization state',
  /current_state\s+text\s+not null check\(current_state in \(([^)]+)\)\)/,
);
const attemptOutcomes = sqlCheckValues(
  'attempt outcome',
  /started_at\s+timestamptz not null, outcome text not null check\(outcome in \(([^)]+)\)\)/,
);
const reportOutcomes = sqlCheckValues(
  'attempt report outcome',
  /reported_outcome text not null check\(reported_outcome in \(([^)]+)\)\)/,
);

const attentionFunction = migration.slice(
  migration.indexOf("source:=pg_catalog.pg_get_functiondef('public.owner_attention_page"),
);
const attentionSql = capture(
  attentionFunction,
  /replacement:=\$replacement\$([\s\S]*?)\$replacement\$;/,
  'refund Attention SQL projection',
);
const activityFunction = migration.slice(
  migration.indexOf("source:=pg_catalog.pg_get_functiondef('public.owner_activity_page"),
);
const activitySql = capture(
  activityFunction,
  /replacement:=\$replacement\$([\s\S]*?)\$replacement\$;/,
  'refund Activity SQL projection',
);
const homeFunction = migration.slice(migration.indexOf("replacement:=$replacement$'attention'"));
const homeSql = capture(
  homeFunction,
  /'refundLifecycle',jsonb_build_object\(([\s\S]*?)\)\),\s*'freshness'/,
  'Home refundLifecycle projection',
);

test('SQL-emitted refund Attention, Activity and Home values exactly match independent client allow-lists', () => {
  const parentReasonExpression = capture(
    attentionSql,
    /('reasonCode',case[\s\S]*?\bend\b)/,
    'parent reason expression',
  );
  const parentReasons = [...parentReasonExpression.matchAll(/\b(?:then|else)\s+'([^']+)'/g)].map(
    (match) => match[1],
  );
  const childReasonPrefix = capture(
    attentionSql,
    /jsonb_agg\(jsonb_build_object\('reasonCode','([^']+)'\|\|x\.outcome/,
    'child reason naming prefix',
  );
  const childOutcomeFilter = literals(
    capture(attentionSql, /and x\.outcome in \(([^)]+)\)/, 'child attempt outcome filter'),
  );
  const childReasons = childOutcomeFilter.map((outcome) => `${childReasonPrefix}${outcome}`);
  assertExactSet(
    'parent reasons',
    parentReasons,
    clientArray('REFUND_ATTENTION_PARENT_REASON_CODES'),
  );
  assertExactSet('child reasons', childReasons, clientArray('REFUND_ATTENTION_CHILD_REASON_CODES'));

  const effectRisks = literals(
    capture(attentionSql, /'effectRisk',(case[\s\S]*?end),\s*'status'/, 'refund effect-risk case'),
  ).filter((value) => value.startsWith('POSSIBLE_'));
  assertExactSet('effect risks', effectRisks, clientArray('REFUND_ATTENTION_EFFECT_RISKS'));

  const canonicalKinds = [...attentionSql.matchAll(/jsonb_build_object\('kind','([^']+)'/g)].map(
    (match) => match[1],
  );
  assert.ok(
    canonicalKinds.length > 0,
    'Could not extract refund reference kinds from Attention SQL',
  );
  assertExactSet(
    'canonical reference kinds',
    canonicalKinds,
    clientArray('REFUND_ATTENTION_CANONICAL_REF_KINDS'),
  );
  assertExactSet(
    'supported action routes',
    [capture(attentionSql, /'actionRoute','([^']+)'/, 'refund action route')],
    clientArray('REFUND_ATTENTION_ACTION_ROUTES'),
  );
  assert.match(attentionSql, /'saleId',a\.sale_id/);
  assert.match(
    attentionSql,
    /'kind','refund_attempt','id',x\.id,'sessionId',x\.execution_session_id/,
  );

  assertExactSet(
    'authorization states',
    authorizationStates,
    clientArray('REFUND_AUTHORIZATION_STATES'),
  );
  assertExactSet('attempt outcomes', attemptOutcomes, clientArray('REFUND_ATTEMPT_OUTCOMES'));
  assertExactSet(
    'attempt report outcomes',
    reportOutcomes,
    clientArray('REFUND_ATTEMPT_REPORT_OUTCOMES'),
  );

  assert.match(
    activitySql,
    /'sale\.refund\.'\|\|lower\(t\.to_state::text\)/,
    'SQL state event prefix must remain explicit',
  );
  assert.match(
    activitySql,
    /'refund_attempt_'\|\|r\.reported_outcome/,
    'SQL attempt event naming expression must remain explicit',
  );
  const fixedEvents = literals(activitySql).filter(
    (value) => value.startsWith('sale.refund.') && value !== 'sale.refund.',
  );
  const emittedEvents = [
    ...authorizationStates.map((state) => `sale.refund.${state}`),
    ...fixedEvents,
  ];
  assertExactSet('Activity event kinds', emittedEvents, clientArray('REFUND_ACTIVITY_EVENT_TYPES'));
  const fixedSummaries = [...activitySql.matchAll(/'([^']+)'\s+summary/g)].map((match) => match[1]);
  const attemptEventPrefix = capture(
    activitySql,
    /'([^']+)'\|\|r\.reported_outcome summary/,
    'refund attempt event naming prefix',
  );
  const emittedSummaries = [
    ...fixedSummaries,
    ...reportOutcomes.map((outcome) => `${attemptEventPrefix}${outcome}`),
  ];
  assertExactSet(
    'Activity summary values',
    emittedSummaries,
    clientArray('REFUND_ACTIVITY_SUMMARY_CODES'),
  );

  const lifecycleKeys = [...homeSql.matchAll(/^\s*'([A-Za-z][A-Za-z0-9]*)',/gm)].map(
    (match) => match[1],
  );
  assertExactSet('refundLifecycle keys', lifecycleKeys, clientArray('REFUND_LIFECYCLE_KEYS'));
  assert.match(migration, /refund_value_cents bigint not null check\(refund_value_cents>0\)/);
  assert.match(compat, /POSTGRES_BIGINT_MAX = '9223372036854775807'/);
  assert.match(migration, /new\.from_state='none'.*op\.actor_role<>'owner'/s);
  assert.match(migration, /new\.to_state='cancelled'.*op\.actor_role<>'owner'/s);
});

test('shared Owner dashboard schemas accept every emitted refund value (F-1)', () => {
  // Shared contract: parent reasons plus the child prefix expanded over the attempt-outcome CHECK
  // domain (design §12.1); the strict child allow-list stays exactly the filtered emission.
  const childPrefix = capture(
    attentionSql,
    /jsonb_agg\(jsonb_build_object\('reasonCode','([^']+)'\|\|x\.outcome/,
    'child prefix',
  );
  const union = [
    ...new Set([
      ...clientArray('REFUND_ATTENTION_PARENT_REASON_CODES'),
      ...attemptOutcomes.map((outcome) => `${childPrefix}${outcome}`),
    ]),
  ];
  assertExactSet('shared refund reason union', union, clientArray('REFUND_ATTENTION_REASON_CODES'));
  const schemaBody = (name) =>
    capture(
      contract,
      new RegExp(
        `(?:export )?const ${name} = ([\\s\\S]*?)\\n(?:export|const|type|function|/\\*\\*)`,
      ),
      name,
    );
  assert.match(schemaBody('attentionReasonCodeSchema'), /\.\.\.REFUND_ATTENTION_REASON_CODES/);
  const envelope = schemaBody('attentionEnvelopeSchema');
  assert.match(envelope, /\.\.\.REFUND_ATTENTION_ACTION_ROUTES/);
  const reference = schemaBody('attentionCanonicalRefSchema');
  assert.match(reference, /\.\.\.REFUND_ATTENTION_CANONICAL_REF_KINDS/);
  assert.match(reference, /saleId: z\.string\(\)\.uuid\(\)\.optional\(\)/);
  assert.match(schemaBody('ownerActivityPageSchema'), /\.\.\.REFUND_ACTIVITY_CANONICAL_REF_KINDS/);
  assert.deepEqual(clientArray('REFUND_ACTIVITY_CANONICAL_REF_KINDS'), ['refund_authorization']);
  assert.match(schemaBody('ownerHomeSummaryObject'), /refundLifecycle: refundLifecycleSchema/);
  assert.match(
    contract,
    /export const ownerHomeSummarySchema = ownerHomeSummaryObject\.superRefine/,
  );
  assert.doesNotMatch(
    compat,
    /export const REFUND_[A-Z_]+\s*=\s*\[/,
    'compatibility module must not redefine allow-lists',
  );
});

test('exact-set drift guard rejects a removed emitted value and an unsupported client addition', () => {
  const emittedParentReasons = [
    ...new Set(
      sqlCheckValues(
        'parent reason mutation fixture',
        /('reasonCode',case[\s\S]*?\bend\b)/,
      ).flatMap((value) => (value.startsWith('refund_') ? [value] : [])),
    ),
  ];
  assert.ok(
    emittedParentReasons.length > 0,
    'Mutation fixture must come from current SQL emissions',
  );
  const supportedParentReasons = clientArray('REFUND_ATTENTION_PARENT_REASON_CODES');

  assert.throws(() =>
    assertExactSet(
      'mutation: removed emitted parent reason',
      emittedParentReasons,
      supportedParentReasons.filter((value) => value !== emittedParentReasons[0]),
    ),
  );
  assert.throws(() =>
    assertExactSet('mutation: unsupported client parent reason', emittedParentReasons, [
      ...supportedParentReasons,
      'refund_future_reason',
    ]),
  );
  assert.doesNotThrow(() =>
    assertExactSet('unchanged server/client source', emittedParentReasons, supportedParentReasons),
  );
});
