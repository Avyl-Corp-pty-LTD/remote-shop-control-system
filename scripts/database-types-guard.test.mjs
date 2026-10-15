import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertNoFixtureFunctionsInGeneratedTypes,
  databaseTypesMatch,
  extractPublicFunctionDeclarations,
  findFixtureFunctionsInGeneratedTypes,
  readLocalFixtureFunctions,
} from './database-types-guard.mjs';
import { resolve } from 'node:path';

const fixtureFunctions = readLocalFixtureFunctions(resolve('supabase/local'));

test('extracts public functions from local setup fixtures, including CREATE FUNCTION forms', () => {
  assert.deepEqual(
    extractPublicFunctionDeclarations(`
      -- CREATE FUNCTION public.comment_only() RETURNS void;
      CREATE FUNCTION public.actual_fixture() RETURNS void;
      create or replace function public."QuotedFixture"(p_value text) returns text;
    `),
    ['actual_fixture', 'QuotedFixture'],
  );

  const fixtureNames = new Set(fixtureFunctions.map(({ name }) => name));
  for (const name of [
    'submit_system_probe',
    'cash_with_local_fault',
    'cash_set_policy_with_local_fault',
    'credit_local_fault_sale',
    'submit_inventory_with_local_fault',
    'create_sale_with_local_fault',
  ]) {
    assert.ok(fixtureNames.has(name), `${name} should be derived from a local setup fixture`);
  }
});

test('rejects every local fixture function found as a generated public type entry', () => {
  const generated = `Functions: {\n${fixtureFunctions
    .map(({ name }) => `    ${name}: { Args: Record<string, unknown>; Returns: Json };`)
    .join('\n')}\n}`;
  const expectedNames = [...new Set(fixtureFunctions.map(({ name }) => name))].sort();

  assert.deepEqual(
    findFixtureFunctionsInGeneratedTypes(generated, fixtureFunctions),
    expectedNames,
  );
  assert.throws(
    () => assertNoFixtureFunctionsInGeneratedTypes(generated, fixtureFunctions),
    (error) => {
      assert.ok(error instanceof Error);
      for (const name of expectedNames) assert.ok(error.message.includes(name));
      for (const source of [
        'operation-probe.setup.sql',
        'cash-faults.setup.sql',
        'credit-faults.setup.sql',
        'inventory-faults.setup.sql',
        'sales-faults.setup.sql',
      ]) {
        assert.ok(error.message.includes(source), `${source} should be identified in the error`);
      }
      return true;
    },
  );
});

test('allows canonical generated types when no local fixture function is present', () => {
  assert.doesNotThrow(() =>
    assertNoFixtureFunctionsInGeneratedTypes(
      'Functions: { canonical_rpc: { Args: {}; Returns: string } }',
      fixtureFunctions,
    ),
  );
});

test('keeps ordinary generated type drift detection intact', () => {
  assert.equal(databaseTypesMatch('type Database = string;\n', 'type Database = string;'), true);
  assert.equal(databaseTypesMatch('type Database = string;\n', 'type Database = number;'), false);
});
