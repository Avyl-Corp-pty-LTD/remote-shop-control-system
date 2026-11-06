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

describe('Owner financial position reader failure classification (Sprint 4E preparation)', () => {
  const shopId = ownerFinancialPositionExample.shopId;
  const date = ownerFinancialPositionExample.asOfBusinessDate;
  const read = (rpc: ReturnType<typeof vi.fn>, asOf = date) =>
    ownerDashboardReads.financialPositionV1({ rpc } as never, shopId, asOf);

  it('classifies a resolved postgrest-js network failure and gateway errors as transient', async () => {
    for (const status of [0, 502, 503, 504])
      await expect(
        read(vi.fn().mockResolvedValue({ data: null, error: { code: '' }, status })),
      ).rejects.toMatchObject({ code: 'TRANSIENT_READ_FAILURE', diagnostic: `rpc:none:${status}` });
  });

  it('classifies an expired or rejected access token as an authentication problem', async () => {
    for (const failure of [
      { error: { code: 'PGRST301' }, status: 401 },
      { error: { code: 'PGRST303' }, status: 401 },
      { error: { code: '' }, status: 401 },
    ])
      await expect(
        read(vi.fn().mockResolvedValue({ data: null, ...failure })),
      ).rejects.toMatchObject({ code: 'AUTHENTICATION_EXPIRED' });
  });

  it('keeps authorization denial and other server errors distinct', async () => {
    await expect(
      read(vi.fn().mockResolvedValue({ data: null, error: { code: '42501' }, status: 403 })),
    ).rejects.toMatchObject({ code: 'NOT_AUTHORIZED', diagnostic: 'rpc:42501:403' });
    await expect(
      read(vi.fn().mockResolvedValue({ data: null, error: { code: 'XX000' }, status: 500 })),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE', diagnostic: 'rpc:XX000:500' });
  });

  it('records schema issue paths, never values, for a response that fails validation', async () => {
    const failure = await read(
      vi.fn().mockResolvedValue({
        data: { ...ownerFinancialPositionExample, currency: 'USD' },
        error: null,
      }),
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'UNAVAILABLE', diagnostic: 'response_schema:currency' });
  });

  it('rejects a valid response for a different shop or business date than requested', async () => {
    const otherShop = vi.fn().mockResolvedValue({
      data: { ...ownerFinancialPositionExample, shopId: '90000000-0000-4000-8000-000000000009' },
      error: null,
    });
    await expect(read(otherShop)).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      diagnostic: 'response_request_mismatch',
    });
    const otherDate = vi
      .fn()
      .mockResolvedValue({ data: ownerFinancialPositionExample, error: null });
    await expect(read(otherDate, '2026-11-01')).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      diagnostic: 'response_request_mismatch',
    });
  });
});
