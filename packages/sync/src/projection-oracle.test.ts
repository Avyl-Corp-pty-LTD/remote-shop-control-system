import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  oracleBuildCashProjection,
  oracleBuildInventoryProjection,
  oracleProjectionProductReferenceIds,
  oracleSelectProjectionRelevantOperations,
  OracleUnsupportedInputError,
  ORACLE_IDS,
  PROJECTION_ORACLE_V1_SCENARIOS,
  toOracleOperation,
  type OracleOperation,
  type ProjectionOracleScenario,
} from './__fixtures__/projection-oracle-v1';
import {
  buildCashProjection,
  buildInventoryProjection,
  projectionProductReferenceIds,
  selectProjectionRelevantOperations,
  type ProjectionOperation,
} from './projection';

const ORACLE_PATH = 'packages/sync/src/__fixtures__/projection-oracle-v1.ts';
const MANIFEST_PATH = 'docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json';
const repoFile = (path: string) => new URL(`../../../${path}`, import.meta.url);
const sha256 = (path: string) =>
  createHash('sha256')
    .update(readFileSync(repoFile(path)))
    .digest('hex');

interface Builders {
  readonly select: (
    operations: readonly OracleOperation[],
    previous: Parameters<typeof oracleSelectProjectionRelevantOperations>[1],
    kinds: ReadonlyMap<string, 'physical' | 'digital_service'>,
  ) => readonly OracleOperation[];
  readonly references: (
    operations: readonly OracleOperation[],
    previous: Parameters<typeof oracleProjectionProductReferenceIds>[1],
  ) => readonly string[];
  readonly inventory: typeof oracleBuildInventoryProjection;
  readonly cash: typeof oracleBuildCashProjection;
}
const oracle: Builders = {
  select: oracleSelectProjectionRelevantOperations,
  references: oracleProjectionProductReferenceIds,
  inventory: oracleBuildInventoryProjection,
  cash: oracleBuildCashProjection,
};
// The accepted 13.3 builders, read through the same structural shape (the oracle types are copies).
const accepted: Builders = {
  select: (operations, previous, kinds) =>
    selectProjectionRelevantOperations(
      operations as readonly ProjectionOperation[],
      previous,
      kinds,
    ),
  references: (operations, previous) =>
    projectionProductReferenceIds(operations as readonly ProjectionOperation[], previous),
  inventory: (base, operations, kinds) =>
    buildInventoryProjection(base, operations as readonly ProjectionOperation[], kinds),
  cash: (base, operations) =>
    buildCashProjection(base, operations as readonly ProjectionOperation[]),
};

function deriveViews(builders: Builders, scenario: ProjectionOracleScenario) {
  const facts = scenario.canonicalFacts;
  const operations = scenario.deviceFacts.map(toOracleOperation);
  const kinds = new Map(facts.productKinds);
  const previous = {
    inventory: { movementOperationIds: facts.inventoryMovementOperationIds },
    cash: { movementOperationIds: facts.cashMovementOperationIds },
  };
  const relevant = builders
    .select(operations, previous, kinds)
    .map((operation) => operation.safeInput?.operationId);
  const references = builders.references(operations, previous);
  const { shopId: inventoryShop, ...inventory } = builders.inventory(
    {
      shopId: ORACLE_IDS.shop,
      items: facts.inventoryItems,
      movementOperationIds: facts.inventoryMovementOperationIds,
    },
    operations,
    kinds,
  );
  const { shopId: cashShop, ...cash } = builders.cash(
    {
      shopId: ORACLE_IDS.shop,
      sessionId: facts.cashSessionId,
      expectedCents: facts.cashExpectedCents,
      movementOperationIds: facts.cashMovementOperationIds,
    },
    operations,
  );
  expect([inventoryShop, cashShop]).toEqual([ORACLE_IDS.shop, ORACLE_IDS.shop]);
  return {
    relevantOperationIds: relevant,
    productReferenceIds: references,
    inventory,
    cash,
  };
}

function assertScenario(builders: Builders, scenario: ProjectionOracleScenario) {
  const expected = scenario.expected;
  if (expected.kind === 'views') {
    expect(deriveViews(builders, scenario)).toEqual({
      relevantOperationIds: expected.relevantOperationIds,
      productReferenceIds: expected.productReferenceIds,
      inventory: expected.inventory,
      cash: expected.cash,
    });
    return;
  }
  expect(() => deriveViews(builders, scenario)).toThrow(
    expect.objectContaining({ name: expected.errorName }),
  );
  if (expected.builder === 'inventory') {
    // Only the inventory builder fails closed; scope, references and cash still derive.
    const operations = scenario.deviceFacts.map(toOracleOperation);
    const facts = scenario.canonicalFacts;
    expect(() =>
      builders.cash(
        {
          shopId: ORACLE_IDS.shop,
          sessionId: facts.cashSessionId,
          expectedCents: facts.cashExpectedCents,
          movementOperationIds: [],
        },
        operations,
      ),
    ).not.toThrow();
  }
}

describe('CLS-T9 projection oracle independence and integrity', () => {
  it('imports nothing other than type-only @avyl/sync-contracts modules', () => {
    const source = readFileSync(repoFile(ORACLE_PATH), 'utf8');
    const statements = [
      ...source.matchAll(/^\s*(import|export)\b[^;]*?\bfrom\s+['"]([^'"]+)['"]/gmu),
    ].map((match) => ({ text: match[0].trim(), module: match[2] }));
    for (const statement of statements) {
      expect(statement.module).toBe('@avyl/sync-contracts');
      expect(statement.text).toMatch(/^import\s+type\b/u);
    }
    expect(source).not.toMatch(/\bimport\s*\(/u);
    expect(source).not.toMatch(/\brequire\s*\(/u);
  });

  it('matches the SHA-256 pinned in the G3 manifest and was captured from the pinned source', () => {
    const manifest = JSON.parse(readFileSync(repoFile(MANIFEST_PATH), 'utf8')) as {
      files: { path: string; sha256: string }[];
      projectionOracle: {
        path: string;
        sha256: string;
        capturedFrom: { path: string; sha256: string }[];
      };
    };
    const pinned = manifest.projectionOracle;
    expect(pinned.path).toBe(ORACLE_PATH);
    expect(pinned.sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(sha256(ORACLE_PATH)).toBe(pinned.sha256);
    expect(pinned.capturedFrom.map((entry) => entry.path)).toContain(
      'packages/sync/src/projection.ts',
    );
    for (const source of pinned.capturedFrom) {
      const file = manifest.files.find((entry) => entry.path === source.path);
      expect(file?.sha256, source.path).toBe(source.sha256);
    }
  });
});

describe('projection oracle v1 frozen scenarios', () => {
  for (const scenario of PROJECTION_ORACLE_V1_SCENARIOS) {
    it(`${scenario.id}: oracle equals the hand-written derived views`, () => {
      assertScenario(oracle, scenario);
    });
    it(`${scenario.id}: accepted 13.3 builders equal the hand-written derived views`, () => {
      assertScenario(accepted, scenario);
    });
  }

  it('derives identical views for every input order (offline replay convergence)', () => {
    const scenario = PROJECTION_ORACLE_V1_SCENARIOS.find((item) => item.id.startsWith('PRJ-11'));
    expect(scenario).toBeDefined();
    const facts = scenario!.deviceFacts;
    const orders = [facts, [...facts].reverse(), [facts[2]!, facts[0]!, facts[3]!, facts[1]!]];
    const views = orders.map((deviceFacts) => deriveViews(oracle, { ...scenario!, deviceFacts }));
    for (const view of views) expect(view).toEqual(views[0]);
    const acceptedViews = orders.map((deviceFacts) =>
      deriveViews(accepted, { ...scenario!, deviceFacts }),
    );
    for (const view of acceptedViews) expect(view).toEqual(views[0]);
  });

  it('refuses an operation without sanitized input instead of filtering it silently', () => {
    const operation = { ...toOracleOperation(PROJECTION_ORACLE_V1_SCENARIOS[0]!.deviceFacts[0]!) };
    delete (operation as { safeInput?: unknown }).safeInput;
    expect(() => oracleProjectionProductReferenceIds([operation], null)).toThrow(
      OracleUnsupportedInputError,
    );
  });
});
