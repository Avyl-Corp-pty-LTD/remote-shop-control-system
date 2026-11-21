import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the consolidated unknown-cost migration has one atomic transaction boundary', async () => {
  const sql = await readFile(
    new URL('../supabase/migrations/20261123100000_luna_cost_resolution.sql', import.meta.url),
    'utf8',
  );
  const transactionStatements = sql.match(/^\s*(?:begin|commit);\s*$/gimu) ?? [];
  assert.deepEqual(
    transactionStatements.map((statement) => statement.trim().toLowerCase()),
    ['begin;', 'commit;'],
  );
  assert.match(sql.slice(0, sql.indexOf('begin;')), /^\s*--/u);
  assert.match(
    sql,
    /commit;\s*-- END CONSOLIDATED SOURCE: 20261123130000_luna_cost_resolution_financial_position_manifest_repin\.sql/iu,
  );
  assert.deepEqual(
    [...sql.matchAll(/^-- BEGIN CONSOLIDATED SOURCE: (.+)$/gmu)].map((match) => match[1]),
    [
      '20261123100000_luna_cost_resolution.sql',
      '20261123110000_luna_cost_resolution_precision_and_reader_bounds.sql',
      '20261123120000_luna_cost_resolution_no_external_effect.sql',
      '20261123130000_luna_cost_resolution_financial_position_manifest_repin.sql',
    ],
  );
});
