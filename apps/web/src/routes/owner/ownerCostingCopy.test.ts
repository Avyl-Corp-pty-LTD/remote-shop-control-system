import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readerDiagnostic } from './ownerCostingCopy';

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
