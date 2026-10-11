import { describe, expect, it, vi } from 'vitest';
import { authorizeRevokedLocalRecovery } from './revoked-local-recovery';

const shopId = 'a2000000-0000-4000-8000-000000000001';
const deviceId = 'a4000000-0000-4000-8000-000000000001';
const actorId = 'a1000000-0000-4000-8000-000000000001';
const membershipId = 'a3000000-0000-4000-8000-000000000001';

describe('revoked local recovery authorization adapter', () => {
  it('sends only the scoped provenance tuple and accepts a minimal server proof', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { authorized: true, shopId, deviceId, actorId, membershipId },
      error: null,
    });
    const result = await authorizeRevokedLocalRecovery({ rpc } as never, {
      shopId,
      deviceId,
      actorId,
      membershipId,
    });
    expect(result).toEqual({ kind: 'authorized' });
    expect(rpc).toHaveBeenCalledWith('authorize_revoked_local_recovery', {
      p_shop_id: shopId,
      p_device_id: deviceId,
      p_revoked_actor_user_id: actorId,
      p_actor_membership_id: membershipId,
    });
    expect(JSON.stringify(rpc.mock.calls)).not.toMatch(/payload|note|evidence|token|email/iu);
  });

  it('can request unique server-proven legacy membership without inventing local provenance', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { authorized: true, shopId, deviceId, actorId, membershipId },
      error: null,
    });
    expect(
      await authorizeRevokedLocalRecovery({ rpc } as never, {
        shopId,
        deviceId,
        actorId,
      }),
    ).toEqual({ kind: 'authorized' });
    expect(rpc).toHaveBeenCalledWith('authorize_revoked_local_recovery', {
      p_shop_id: shopId,
      p_device_id: deviceId,
      p_revoked_actor_user_id: actorId,
    });
  });
});
