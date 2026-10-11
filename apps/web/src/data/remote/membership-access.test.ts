import { describe, expect, it, vi } from 'vitest';
import { verifyCurrentMembership } from './membership-access';

const actorId = 'a1000000-0000-4000-8000-000000000001';
const shopId = 'a2000000-0000-4000-8000-000000000001';
const membershipM1 = 'a3000000-0000-4000-8000-000000000001';
const membershipM2 = 'a3000000-0000-4000-8000-000000000002';

function clientWithRows(rows: unknown[]) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
  };
  query.select.mockReturnValue(query);
  query.eq.mockResolvedValue({ data: rows, error: null });
  return { from: vi.fn(() => query) };
}

describe('current membership verification', () => {
  it('retains all revoked membership rows in deterministic order for row-specific drains', async () => {
    const client = clientWithRows([
      {
        id: membershipM1,
        user_id: actorId,
        shop_id: shopId,
        role: 'worker',
        revoked_at: '2026-10-01T08:00:00.000Z',
      },
      {
        id: membershipM2,
        user_id: actorId,
        shop_id: shopId,
        role: 'worker',
        revoked_at: '2026-10-05T08:00:00.000Z',
      },
    ]);
    const result = await verifyCurrentMembership(client as never, actorId);
    expect(result.kind).toBe('revoked');
    if (result.kind !== 'revoked') throw new Error('expected revoked membership set');
    expect(result.membership.id).toBe(membershipM2);
    expect(result.memberships.map((row) => row.id)).toEqual([membershipM2, membershipM1]);
  });

  it('uses the active re-added membership as the current membership', async () => {
    const client = clientWithRows([
      {
        id: membershipM1,
        user_id: actorId,
        shop_id: shopId,
        role: 'worker',
        revoked_at: '2026-10-01T08:00:00.000Z',
      },
      {
        id: membershipM2,
        user_id: actorId,
        shop_id: shopId,
        role: 'worker',
        revoked_at: null,
      },
    ]);
    expect(await verifyCurrentMembership(client as never, actorId)).toMatchObject({
      kind: 'active',
      membership: { id: membershipM2 },
    });
  });
});
