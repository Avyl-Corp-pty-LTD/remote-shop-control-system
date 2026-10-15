import { afterEach, describe, expect, it } from 'vitest';
import {
  grantRuntimeOfflineCreation,
  resetRuntimeOfflineCreationForTests,
  runtimeOfflineCreationGrantMatches,
} from './runtime-authority';

const grant = {
  userId: 'a1000000-0000-4000-8000-000000000001',
  membershipId: 'a2000000-0000-4000-8000-000000000001',
  shopId: 'a3000000-0000-4000-8000-000000000001',
  deviceId: 'a4000000-0000-4000-8000-000000000001',
  role: 'worker' as const,
  generation: 7,
  verifiedAt: '2026-10-10T08:00:00.000Z',
};

describe('runtime offline creation grant', () => {
  afterEach(resetRuntimeOfflineCreationForTests);

  it('is actor, membership, shop, device, role, generation and verification bound', () => {
    grantRuntimeOfflineCreation(grant);
    expect(runtimeOfflineCreationGrantMatches(grant)).toBe(true);
    expect(
      runtimeOfflineCreationGrantMatches({
        ...grant,
        userId: 'a1000000-0000-4000-8000-000000000002',
      }),
    ).toBe(false);
    expect(runtimeOfflineCreationGrantMatches({ ...grant, role: 'owner' })).toBe(false);
    expect(runtimeOfflineCreationGrantMatches({ ...grant, generation: 8 })).toBe(false);
  });

  it('does not restore from persisted lease metadata after a runtime restart', () => {
    grantRuntimeOfflineCreation(grant);
    resetRuntimeOfflineCreationForTests();
    expect(runtimeOfflineCreationGrantMatches(grant)).toBe(false);
  });
});
