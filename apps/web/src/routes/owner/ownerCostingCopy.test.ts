import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  costingBannerCopy,
  costingBlockers,
  costingPhase,
  readerDiagnostic,
} from './ownerCostingCopy';
import type { CostingStatus } from './ownerCostingSetupState';

const status = (patch: Partial<CostingStatus>): CostingStatus => ({
  state: 'BLOCKED',
  globalRelease: true,
  shopAuthorizationAvailable: true,
  positionCount: 3,
  missingDeclarations: 0,
  negativePositions: 0,
  unresolvedOperations: 0,
  reconciliationPending: false,
  sessionConflict: false,
  lastRefusalCode: null,
  ...patch,
});

describe('costing phase and banner', () => {
  it('after activation, new products without a declaration are not a blocker and the banner points to opening stock', () => {
    const active = status({ state: 'ACTIVE', missingDeclarations: 2 });
    expect(costingBlockers(active)).toEqual([]);
    expect(costingBannerCopy(active).body).toMatch(/opening stock/u);
    expect(costingBannerCopy(active).body).toMatch(/Receive stock/u);
    // Before activation a missing declaration still blocks.
    expect(costingBlockers(status({ state: 'BLOCKED', missingDeclarations: 2 })).length).toBe(1);
  });

  it('a BLOCKED shop is blocked: the server only reports it for a real prerequisite', () => {
    expect(costingPhase(status({ unresolvedOperations: 1 }))).toBe('blocked');
    expect(costingBannerCopy(status({ unresolvedOperations: 1 })).title).toBe(
      'Costing setup needs attention',
    );
  });

  it('no banner, blocker or phase mentions a device check, attestation or 30-minute checkpoint', () => {
    const everything = [
      status({ state: 'READY' }),
      status({
        state: 'BLOCKED',
        unresolvedOperations: 1,
        sessionConflict: true,
        missingDeclarations: 1,
        negativePositions: 1,
        reconciliationPending: true,
      }),
      status({ state: 'PREPARING', missingDeclarations: 1 }),
    ];
    for (const s of everything) {
      const text = JSON.stringify([costingBannerCopy(s), costingBlockers(s)]);
      expect(text).not.toMatch(/device check|attest|checkpoint|30 minutes/iu);
    }
  });

  it.each([
    ['negative stock', { negativePositions: 1 }],
    ['unresolved operations', { unresolvedOperations: 2 }],
    ['a pending reconciliation', { reconciliationPending: true }],
    ['a conflicting session', { sessionConflict: true }],
  ] as const)('%s is a real blocker', (_name, patch) => {
    const s = status(patch);
    expect(costingPhase(s)).toBe('blocked');
    expect(costingBannerCopy(s).title).toBe('Costing setup needs attention');
  });

  it('keeps preparing, ready, active, not-released and awaiting-release distinct', () => {
    expect(costingPhase(status({ state: 'PREPARING', missingDeclarations: 1 }))).toBe('preparing');
    expect(costingPhase(status({ state: 'READY' }))).toBe('ready');
    expect(costingBannerCopy(status({ state: 'READY' })).title).toBe('Ready to activate');
    expect(costingPhase(status({ state: 'ACTIVE' }))).toBe('active');
    expect(costingPhase(status({ state: 'NOT_RELEASED' }))).toBe('not_released');
    expect(costingPhase(status({ state: 'AWAITING_AUTHORIZATION' }))).toBe(
      'awaiting_authorization',
    );
  });
});

describe('readerDiagnostic', () => {
  it('returns the PostgREST code of a direct RPC error (function missing from the backend)', () => {
    expect(readerDiagnostic({ code: 'PGRST202', message: 'Could not find the function' })).toBe(
      'PGRST202',
    );
  });

  it('returns the PostgreSQL code of a read-only transaction refusal', () => {
    expect(readerDiagnostic({ code: '25006', message: 'cannot execute SELECT FOR SHARE' })).toBe(
      '25006',
    );
  });

  it('follows the cause attached by the owner reader wrapper', () => {
    const wrapped = new Error('Owner information is unavailable.', {
      cause: { code: '42501', message: 'not_authorized' },
    });
    expect(readerDiagnostic(wrapped)).toBe('42501');
  });

  it('reports a response that does not match the contract', () => {
    const result = z.object({ state: z.string() }).safeParse({});
    expect(result.success).toBe(false);
    expect(readerDiagnostic(result.error)).toBe('RESPONSE_SHAPE');
  });

  it('never echoes free text and falls back to UNKNOWN', () => {
    expect(readerDiagnostic(new Error('network down for shop 123'))).toBe('UNKNOWN');
    expect(readerDiagnostic({ code: 'has spaces and shop data' })).toBe('UNKNOWN');
    expect(readerDiagnostic(null)).toBe('UNKNOWN');
  });

  it('stops on a cyclic cause chain', () => {
    const a: { cause?: unknown } = {};
    a.cause = a;
    expect(readerDiagnostic(a)).toBe('UNKNOWN');
  });
});
