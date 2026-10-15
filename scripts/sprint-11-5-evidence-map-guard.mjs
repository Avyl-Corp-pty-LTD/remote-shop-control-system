import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const mapPath = 'docs/decisions/SPRINT_11_5_TEST_INTENT_MAP.md';
const tracePath = 'docs/decisions/SPRINT_11_5_IMPLEMENTATION_TRACE.md';
const map = readFileSync(join(root, mapPath), 'utf8');
const trace = readFileSync(join(root, tracePath), 'utf8');

function tableCells(line) {
  return line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function codeFilesIn(text) {
  return [
    ...text.matchAll(
      /(?:scripts|supabase\/(?:tests|migrations)|apps\/web\/src|tests\/e2e)\/[A-Za-z0-9_./-]+\.(?:mjs|sql|tsx?|ts)/g,
    ),
  ].map(([path]) => path);
}

function withoutComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*(?:\/\/|--)/.test(line))
    .join('\n');
}

const intentRows = map
  .split('\n')
  .filter((line) => /^\|\s*\d+\s*\|/.test(line))
  .map(tableCells);
assert.equal(intentRows.length, 94, 'test-intent map has exactly 94 rows');
assert.deepEqual(
  intentRows.map((cells) => Number(cells[0])).sort((a, b) => a - b),
  Array.from({ length: 94 }, (_, index) => index + 1),
  'test-intent IDs are complete and unique',
);

let checkedFiles = 0;
let checkedExactNames = 0;
for (const cells of intentRows) {
  const [, summary, fileCell, evidence, status] = cells;
  assert.ok(
    ['COVERED', 'MERGED', 'SUPERSEDED'].includes(status),
    `intent ${cells[0]} has a final status`,
  );
  assert.doesNotMatch(
    evidence,
    /top-level assertions|assertions for intent|cash API coverage|concurrency suite|browser tests|migration \d+[-–]\d+/i,
    `intent ${cells[0]} does not use generic evidence shorthand`,
  );
  if (status !== 'SUPERSEDED') {
    assert.match(
      cells[5],
      /^Discrimination:/,
      `intent ${cells[0]} explains how the named evidence discriminates the stated behavior`,
    );
    assert.doesNotMatch(
      cells[5],
      /exact case\(s\) above|exact literal pgTAP/i,
      `intent ${cells[0]} does not use generic rationale text`,
    );
  }
  if (status === 'SUPERSEDED') {
    assert.match(evidence, /CC61|SPRINT_11_WORKER_FLOW_DECISIONS\.md/);
    continue;
  }

  const files = codeFilesIn(fileCell);
  assert.ok(files.length > 0, `intent ${cells[0]} lists an executable source file`);
  for (const path of files) {
    assert.ok(existsSync(join(root, path)), `intent ${cells[0]} file exists: ${path}`);
    checkedFiles += 1;
  }
  const evidenceNames = [...evidence.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  assert.ok(evidenceNames.length > 0, `intent ${cells[0]} has exact assertion/scenario text`);
  for (const name of evidenceNames) {
    if (/^(scripts|supabase\/tests|apps\/web\/src|tests\/e2e)\//.test(name)) continue;
    assert.ok(
      files.some((path) => withoutComments(readFileSync(join(root, path), 'utf8')).includes(name)),
      `intent ${cells[0]} exact reference exists in a cited file: ${name}`,
    );
    checkedExactNames += 1;
  }
  assert.ok(summary.length > 0);
}

const intent13 = intentRows.find((cells) => cells[0] === '13');
assert.ok(intent13[2].includes('supabase/tests/350_sprint_11_5_cash_variance_integrity.test.sql'));
for (const varianceCase of [
  'correct cash-count variance equals counted minus expected and is accepted',
  'database CHECK rejects a cash-count row whose variance differs from counted minus expected',
]) {
  assert.ok(intent13[3].includes(varianceCase), `intent 13 cites variance case: ${varianceCase}`);
}

const intent16 = intentRows.find((cells) => cells[0] === '16');
assert.ok(intent16[2].includes('supabase/tests/270_sprint_11_5_attestation.test.sql'));
assert.ok(
  intent16[2].includes('supabase/tests/280_sprint_11_5_close_exception_integrity.test.sql'),
);
for (const exceptionCase of [
  'Worker cannot invoke Owner exception close',
  'Worker exception refusal creates no close row',
  'Worker exception refusal creates no exception row',
  'Worker exception refusal creates no exception items',
  'Worker exception refusal leaves the session unchanged',
  'stale incomplete acknowledgement refuses',
  'deferred integrity rejects an extra missing-prerequisite item',
  'valid cash evidence cannot be forged as missing in exception acknowledgement',
  'duplicate item is rejected by the relational primary key when the trusted guard is bypassed',
  'duplicate acknowledgement item is refused',
  'reordered canonical acknowledgement is refused',
  'exact canonical ordered missing set is accepted',
  'Owner exception path refuses when canonical prerequisites are already satisfied',
  'no_exception_needed refusal creates no close result',
  'no_exception_needed refusal creates no exception row',
  'no_exception_needed refusal creates no exception items',
]) {
  assert.ok(
    intent16[3].includes(exceptionCase),
    `intent 16 cites exception case: ${exceptionCase}`,
  );
}

const triggerIntent = intentRows.find((cells) => cells[0] === '74');
assert.ok(triggerIntent, 'intent 74 trigger capability matrix is present');
assert.match(
  triggerIntent[2],
  /supabase\/tests\/320_sprint_11_5_trigger_capability_mutations\.test\.sql/,
  'intent 74 cites the permanent trigger mutation test',
);
for (const triggerCase of [
  'database custody freeze trigger is an activation capability',
  'absent custody trigger fails both activation entry points',
  'same-name custody trigger with a different function fails both activation entry points',
  'same-name custody trigger with a different event fails both activation entry points',
  'same-name custody trigger with a different timing fails both activation entry points',
]) {
  assert.ok(triggerIntent[3].includes(triggerCase), `intent 74 cites trigger case: ${triggerCase}`);
}

const ccRows = trace
  .split('\n')
  .filter((line) => /^\|\s*CC\d+\s*\|/.test(line))
  .map(tableCells);
assert.equal(ccRows.length, 82, 'CC trace has exactly 82 primary rows');
assert.deepEqual(
  ccRows.map((cells) => Number(cells[0].slice(2))).sort((a, b) => a - b),
  Array.from({ length: 82 }, (_, index) => index + 1),
  'CC IDs are complete and unique',
);

let checkedImplementationFiles = 0;
for (const cells of ccRows) {
  const [, summary, locations, evidence, status] = cells;
  assert.match(status, /\*\*PROVEN · (STRUCTURAL|BEHAVIORAL|CONCURRENCY|SECURITY\/AUTHORITY|E2E)/);
  const linkedIntentIds = [...evidence.matchAll(/Intent (\d+) —/g)].map((match) =>
    Number(match[1]),
  );
  assert.ok(linkedIntentIds.length > 0, `CC${cells[0].slice(2)} links permanent intent evidence`);
  for (const intentId of linkedIntentIds) {
    assert.ok(
      intentRows.some((intent) => Number(intent[0]) === intentId),
      `CC${cells[0].slice(2)} references existing intent ${intentId}`,
    );
  }
  for (const path of codeFilesIn(locations)) {
    assert.ok(
      existsSync(join(root, path)),
      `CC${cells[0].slice(2)} implementation file exists: ${path}`,
    );
    checkedImplementationFiles += 1;
  }
  for (const ident of evidence.matchAll(/(?:private|public)\.[A-Za-z_][A-Za-z0-9_]*/g)) {
    const sqlFiles = codeFilesIn(locations).filter((path) => path.endsWith('.sql'));
    assert.ok(
      sqlFiles.some((path) =>
        withoutComments(readFileSync(join(root, path), 'utf8')).includes(ident[0]),
      ),
      `CC${cells[0].slice(2)} implementation identifier is source-backed: ${ident[0]}`,
    );
  }
  assert.ok(summary.length > 0);
}

console.log(
  `Sprint 11.5 evidence map guard passed: ${intentRows.length} intents, ${ccRows.length} CC rows, ${checkedFiles} cited test-file references, ${checkedExactNames} exact test strings, ${checkedImplementationFiles} implementation-file references.`,
);
