import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const taxonomy = readFileSync('docs/decisions/SPRINT_13_5_ATTENTION_TAXONOMY.md', 'utf8');
const contracts = readFileSync('packages/sync-contracts/src/owner-dashboard.ts', 'utf8');
const attentionSource = readFileSync(
  'supabase/migrations/20261102060000_sprint_13_2a_credit_helper_refactor.sql',
  'utf8',
);
const refundSource = readFileSync(
  'supabase/migrations/20261102070000_sprint_13_2b_refund_lifecycle.sql',
  'utf8',
);
const resolutionAttentionSource = readFileSync(
  'supabase/migrations/20261102160000_sprint_13_3g_capabilities.sql',
  'utf8',
);
const reportingSource = readFileSync(
  'supabase/migrations/20261106190000_phase_2_sprint_3e_reporting_corrections.sql',
  'utf8',
);
const allAttentionSql = `${attentionSource}\n${reportingSource}`;

function enumValues(exportName) {
  const start = contracts.indexOf(`export const ${exportName} = z.enum([`);
  assert.notEqual(start, -1, `${exportName} exists`);
  const end = contracts.indexOf(']);', start);
  return [...contracts.slice(start, end).matchAll(/'([a-zA-Z0-9_]+)'/gu)].map((match) => match[1]);
}

const typeValues = enumValues('attentionTypeSchema');
const reasonValues = enumValues('attentionReasonCodeSchema');
const refundReasonsStart = contracts.indexOf('export const REFUND_ATTENTION_REASON_CODES = [');
const refundReasonsEnd = contracts.indexOf('] as const;', refundReasonsStart);
reasonValues.push(
  ...[...contracts.slice(refundReasonsStart, refundReasonsEnd).matchAll(/'([a-zA-Z0-9_]+)'/gu)].map(
    (match) => match[1],
  ),
);

const table = taxonomy.split('## Reason-code vocabulary')[0];
const documentedTypes = [
  ...new Set([...table.matchAll(/^\| ([A-Z][0-9]) \|/gmu)].map((match) => match[1])),
].sort();
const emittedTypes = [
  ...new Set(
    [
      ...allAttentionSql.matchAll(/'(C1|A1|A2|A3|A4|A6|A7|A8|A9|W1|W2|W3|W4|W5|W6|W7|W8|I1)'/gu),
    ].map((match) => match[1]),
  ),
].sort();
const reasonSection = taxonomy.slice(
  taxonomy.indexOf('## Reason-code vocabulary'),
  taxonomy.indexOf('## Scope boundaries'),
);
const documentedReasons = [...reasonSection.matchAll(/`([a-z][a-z0-9_]+)`/gu)].map(
  (match) => match[1],
);
const emittedReasonSource = `${allAttentionSql}\n${refundSource}\n${resolutionAttentionSource}`;
const emittedReasons = [...new Set([...reasonValues, 'deposit_variance', 'custody_outstanding'])]
  .filter(
    (reason) =>
      emittedReasonSource.includes(`'${reason}'`) ||
      (reason.startsWith('refund_attempt_') &&
        ['refund_attempt_executed', 'refund_attempt_not_executed'].includes(reason) &&
        refundSource.includes("'refund_attempt_'")),
  )
  .sort();

assert.deepEqual(
  documentedTypes,
  [...new Set(typeValues)].sort(),
  'taxonomy documents every strict Attention type',
);
assert.deepEqual(
  emittedTypes,
  [...new Set(typeValues)].sort(),
  'SQL emitted type alphabet matches strict Attention contract',
);
assert.deepEqual(
  [...new Set(documentedReasons)].sort(),
  [...new Set(reasonValues)].sort(),
  'taxonomy documents every strict Attention reason',
);
assert.deepEqual(
  emittedReasons,
  [...new Set(reasonValues)].sort(),
  'documented reasons are present in canonical SQL sources',
);

console.log(
  `Attention taxonomy drift checks passed (${documentedTypes.length} types, ${new Set(reasonValues).size} reason codes).`,
);
