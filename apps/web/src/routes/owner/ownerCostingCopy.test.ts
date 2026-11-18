import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { costingBannerCopy, costingPhase, readerDiagnostic } from './ownerCostingCopy';
import type { CostingStatus } from './ownerCostingSetupState';

const status = (patch: Partial<CostingStatus>): CostingStatus => ({
  state: 'BLOCKED',
  globalRelease: true,
  shopAuthorizationAvailable: true,
  positionCount: 3,
  missingDeclarations: 0,
  negativePositions: 0,
  unresolvedOperations: 0,
  checkpointReady: false,
  reconciliationPending: false,
  sessionConflict: false,
  lastRefusalCode: null,
  offlineCompleteness: 'OWNER_ATTESTATION_REQUIRED',
  ...patch,
});

describe('costing phase and banner', () => {
  it('a shop whose only unmet requirement is the unrecorded device check is pending, not blocked', () => {
    const s = status({});
    expect(costingPhase(s, true)).toBe('pending_attestation');
    const copy = costingBannerCopy(s, true);
    expect(copy.title).toBe('Ready for your device check');
    expect(copy.tone).toBe('ready');
    expect(copy.title + copy.body).not.toMatch(/needs attention/iu);
  });

  it('without a confirmed active session the missing device check is a real blocker, not a pending confirmation', () => {
    const s = status({});
    expect(costingPhase(s, false)).toBe('blocked');
    expect(costingPhase(s)).toBe('blocked');
    expect(costingBannerCopy(s, false).title).toBe('Costing setup needs attention');
  });

  it.each([
    ['negative stock', { negativePositions: 1 }],
    ['unresolved operations', { unresolvedOperations: 2 }],
    ['a pending reconciliation', { reconciliationPending: true }],
    ['a conflicting session', { sessionConflict: true }],
  ] as const)('%s is a real blocker even when the device check is also missing', (_name, patch) => {
    const s = status(patch);
    expect(costingPhase(s)).toBe('blocked');
    expect(costingBannerCopy(s).title).toBe('Costing setup needs attention');
  });

  it('keeps preparing, ready, active, not-released and awaiting-release distinct', () => {
    expect(costingPhase(status({ state: 'PREPARING', missingDeclarations: 1 }))).toBe('preparing');
    expect(costingPhase(status({ state: 'READY', checkpointReady: true }))).toBe('ready');
    expect(costingBannerCopy(status({ state: 'READY', checkpointReady: true })).title).toBe(
      'Ready for final Owner review',
    );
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
