import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readOwnerCustomers,
  registerOwnerCustomer,
  setOwnerCustomerCreditAccess,
} from './customer-management-client';

const rpc = vi.fn();
const client = { rpc } as never;
const customer = {
  customerId: '84000000-0000-4000-8000-000000000001',
  name: 'Ada',
  surname: 'Example',
  phone: '+27821234567',
  identityVerified: true,
  registeredAt: '2026-10-27T10:00:00Z',
  creditEnabled: false,
  legacyDefault: false,
  creditDecisionVersion: 1,
  eligible: false,
  eligibilityReason: 'no_credit_limit',
  banActive: false,
  banUntilExclusive: null,
  creditLimitCents: null,
  outstandingCents: '1250',
  availableCreditCents: '0',
  creditHistory: [],
};

describe('Owner customer management client', () => {
  beforeEach(() => rpc.mockReset());

  it('reads the Owner-scoped management RPC and validates its response', async () => {
    rpc.mockResolvedValue({
      data: { ok: true, asOf: '2026-10-27T10:00:00Z', customers: [customer] },
      error: null,
    });
    const result = await readOwnerCustomers(client, '82000000-0000-4000-8000-000000000001');
    expect(rpc).toHaveBeenCalledWith('owner_customer_management', {
      p_shop_id: '82000000-0000-4000-8000-000000000001',
    });
    expect(result.customers[0]).toMatchObject({ creditEnabled: false, outstandingCents: '1250' });
  });

  it('registers through the Owner-only RPC and attests only the explicit inspection input', async () => {
    rpc.mockResolvedValue({ data: { ok: true, code: 'registered' }, error: null });
    await registerOwnerCustomer(client, {
      shopId: '82000000-0000-4000-8000-000000000001',
      name: 'Ada',
      surname: 'Example',
      phone: '0821234567',
      idNumber: '8001015009087',
      identityInspected: true,
    });
    expect(rpc).toHaveBeenCalledWith(
      'owner_register_customer',
      expect.objectContaining({
        p_shop_id: '82000000-0000-4000-8000-000000000001',
        p_name: 'Ada',
        p_identity_inspected: true,
      }),
    );
  });

  it('records a credit decision as one idempotent Owner command', async () => {
    rpc.mockResolvedValue({ data: { ok: true, code: 'credit_access_recorded' }, error: null });
    await setOwnerCustomerCreditAccess(client, {
      shopId: '82000000-0000-4000-8000-000000000001',
      customerId: customer.customerId,
      enabled: true,
      limitCents: '25000',
      expectedVersion: 0,
      requestId: '85000000-0000-4000-8000-000000000001',
    });
    expect(rpc).toHaveBeenCalledWith('set_customer_credit_access', {
      p_shop_id: '82000000-0000-4000-8000-000000000001',
      p_customer_id: customer.customerId,
      p_request_id: '85000000-0000-4000-8000-000000000001',
      p_credit_enabled: true,
      p_limit_cents: '25000',
      p_expected_version: 0,
    });
  });

  it('reuses an uncertain credit command identity for the same expected state', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection reset' } });
    rpc.mockResolvedValueOnce({ data: { ok: true, code: 'credit_access_recorded' }, error: null });
    rpc.mockResolvedValue({ data: { ok: true, code: 'credit_access_recorded' }, error: null });
    const input = {
      shopId: '82000000-0000-4000-8000-000000000001',
      customerId: customer.customerId,
      enabled: false,
      limitCents: null,
      expectedVersion: 1,
    };
    await expect(setOwnerCustomerCreditAccess(client, input)).rejects.toThrow();
    await setOwnerCustomerCreditAccess(client, input);
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({
      p_request_id: rpc.mock.calls[1]?.[1].p_request_id,
      p_expected_version: 1,
    });
    await setOwnerCustomerCreditAccess(client, { ...input, expectedVersion: 2 });
    expect(rpc.mock.calls[2]?.[1]).not.toMatchObject({
      p_request_id: rpc.mock.calls[0]?.[1].p_request_id,
    });
  });

  it('fails visibly on reader contract drift instead of silently returning no customers', async () => {
    rpc.mockResolvedValue({
      data: { ok: true, customers: [{ ...customer, creditEnabled: 'yes' }] },
      error: null,
    });
    await expect(
      readOwnerCustomers(client, '82000000-0000-4000-8000-000000000001'),
    ).rejects.toThrow('Customer information is unavailable. Try again.');
  });
});
