import { describe, expect, it } from 'vitest';
import { isNonEmptyText } from './index';

describe('domain package boundary', () => {
  it('provides a deterministic pure primitive', () => {
    expect(isNonEmptyText(' shop ')).toBe(true);
    expect(isNonEmptyText('  ')).toBe(false);
  });

  it('runs without browser globals', () => {
    for (const globalName of ['window', 'document', 'localStorage']) {
      expect(globalName in globalThis).toBe(false);
    }
  });
});
