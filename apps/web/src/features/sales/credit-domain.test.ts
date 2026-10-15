import { describe, expect, it } from 'vitest';
import { classifyCreditOperationResult } from './credit-domain';

describe('credit operation result classification', () => {
  it('recognizes accepted and rejected canonical outcomes', () => {
    expect(classifyCreditOperationResult('accepted', 'sale_recorded')).toBe('accepted');
    expect(classifyCreditOperationResult('rejected', 'credit_limit_exceeded')).toBe('not_recorded');
    expect(classifyCreditOperationResult('rejected', 'client_abandoned')).toBe('not_recorded');
  });

  it.each(['session_not_active', 'product_inactive', 'price_superseded', 'line_total_mismatch'])(
    'classifies %s as a proven zero-effect outcome',
    (code) => {
      expect(classifyCreditOperationResult('needs_attention', code)).toBe('not_recorded');
    },
  );

  it('keeps other needs-attention outcomes in Owner review and pending outcomes unconfirmed', () => {
    expect(classifyCreditOperationResult('needs_attention', 'inventory_invariant_failed')).toBe(
      'owner_review',
    );
    expect(classifyCreditOperationResult('awaiting_dependencies', 'session_unresolved')).toBe(
      'unconfirmed',
    );
  });
});
