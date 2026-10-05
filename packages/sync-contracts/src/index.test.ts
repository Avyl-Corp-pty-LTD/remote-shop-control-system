import { describe, expect, it } from 'vitest';
import { operationEnvelopeV1Schema } from './index';

describe('operation envelope v1', () => {
  const valid = {
    schemaVersion: 1,
    operationId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93bc',
    operationKind: 'example.placeholder',
    createdAt: '2026-01-01T12:00:00Z',
    payload: { note: 'synthetic test fixture' },
  };

  it('accepts a minimal versioned envelope', () => {
    expect(operationEnvelopeV1Schema.safeParse(valid).success).toBe(true);
  });

  it('rejects unsupported versions and malformed identifiers', () => {
    expect(operationEnvelopeV1Schema.safeParse({ ...valid, schemaVersion: 2 }).success).toBe(false);
    expect(operationEnvelopeV1Schema.safeParse({ ...valid, operationId: 'nope' }).success).toBe(
      false,
    );
  });

  it('runs without browser globals', () => {
    for (const globalName of ['window', 'document', 'localStorage']) {
      expect(globalName in globalThis).toBe(false);
    }
  });
});
