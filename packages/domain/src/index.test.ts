import { describe, expect, it } from 'vitest';
import { isNonEmptyText, resolveAccess, type MembershipRecord } from './index';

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

describe('membership access resolution', () => {
  const owner: MembershipRecord = {
    id: 'm1',
    shopId: 's1',
    shopName: 'Example Shop',
    role: 'owner',
    revokedAt: null,
  };

  it('resolves owner, worker, no membership and revoked history', () => {
    expect(resolveAccess([owner]).kind).toBe('owner_ready');
    expect(resolveAccess([{ ...owner, role: 'worker' }]).kind).toBe('worker_ready');
    expect(resolveAccess([]).kind).toBe('no_membership');
    expect(resolveAccess([{ ...owner, revokedAt: '2026-01-01T00:00:00Z' }]).kind).toBe('revoked');
  });

  it('fails closed for multiple active memberships', () => {
    expect(resolveAccess([owner, { ...owner, id: 'm2' }]).kind).toBe('ambiguous');
    expect(
      resolveAccess([
        { ...owner, revokedAt: '2026-01-01T00:00:00Z' },
        { ...owner, id: 'm2', revokedAt: '2026-01-02T00:00:00Z' },
      ]).kind,
    ).toBe('revoked');
  });
});
