import { describe, expect, it, vi } from 'vitest';
import { ownerFinancialPositionExample } from '@avyl/sync-contracts';
import { ownerDashboardReads, OwnerFinancialPositionReadError } from './owner-dashboard';

describe('Owner financial position reader', () => {
  it('calls the as-of RPC and validates its typed result', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: ownerFinancialPositionExample, error: null });
    const result = await ownerDashboardReads.financialPositionV1(
      { rpc } as never,
      ownerFinancialPositionExample.shopId,
      '2026-11-05',
    );
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith('owner_financial_position_v1', {
      p_shop_id: ownerFinancialPositionExample.shopId,
      p_as_of_business_date: '2026-11-05',
    });
    expect(result.report).toBe('owner_financial_position_v1');
  });

  it('refuses malformed and future dates before making an RPC request', async () => {
    const rpc = vi.fn();
    for (const date of ['2026-02-30', 'tomorrow', '2999-01-01'])
      await expect(
        ownerDashboardReads.financialPositionV1(
          { rpc } as never,
          ownerFinancialPositionExample.shopId,
          date,
        ),
      ).rejects.toBeInstanceOf(OwnerFinancialPositionReadError);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('maps owner authorization failure without returning report data', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '42501' } });
    await expect(
      ownerDashboardReads.financialPositionV1(
        { rpc } as never,
        ownerFinancialPositionExample.shopId,
        '2026-11-05',
      ),
    ).rejects.toMatchObject({ code: 'NOT_AUTHORIZED' });
  });
});
