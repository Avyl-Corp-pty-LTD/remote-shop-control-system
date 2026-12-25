import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspectMigrationChain } from './verify-migration-chain.mjs';

test('repository migration chain is complete, unique, ordered, and at the audited baseline', async () => {
  const chain = await inspectMigrationChain(resolve('supabase/migrations'));
  assert.equal(chain.count, 246);
  assert.equal(chain.ordered, true);
  assert.equal(chain.first, '20261005000000_enable_pgtap.sql');
  assert.equal(chain.final, '20261226010000_owner_cash_report_v5_empty_period_custody.sql');
});

test('migration chain inspection rejects duplicate versions and malformed names', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'luna-migrations-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, '20260101000000_first.sql'), '-- first');
  await writeFile(join(directory, '20260101000000_duplicate.sql'), '-- duplicate');
  await assert.rejects(inspectMigrationChain(directory), /versions must be unique/u);

  await rm(join(directory, '20260101000000_duplicate.sql'));
  await writeFile(join(directory, 'not-a-version.sql'), '-- malformed');
  await assert.rejects(inspectMigrationChain(directory), /14-digit version/u);
});
