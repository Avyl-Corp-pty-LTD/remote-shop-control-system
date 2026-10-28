import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerWorkerCustomer } from './worker-customer-registration-client';

const rpc = vi.fn();
const client = { rpc } as never;
const input = {
  shopId: '92000000-0000-4000-8000-000000000101',
  customerId: '94000000-0000-4000-8000-000000000101',
  name: 'Synthetic',
  surname: 'Customer',
  phone: '0820000000',
  idNumber: '8001015009087',
  identityInspected: true,
};

describe('Worker customer registration RPC client', () => {
  beforeEach(() => rpc.mockReset());

  it('calls the canonical Worker registration RPC and requires confirmation of the same customer ID', async () => {
    rpc.mockResolvedValue({
      data: { ok: true, code: 'registered', customerId: input.customerId, replayed: false },
      error: null,
    });
    await expect(registerWorkerCustomer(client, input)).resolves.toBe(input.customerId);
    expect(rpc).toHaveBeenCalledWith('worker_register_customer', {
      p_shop_id: input.shopId,
      p_customer_id: input.customerId,
      p_name: input.name,
      p_surname: input.surname,
      p_phone: input.phone,
      p_id_number: input.idNumber,
      p_identity_inspected: true,
    });
  });

  it('does not treat an unclear or mismatched result as successful registration', async () => {
    rpc.mockResolvedValue({
      data: { ok: true, code: 'registered', customerId: '94000000-0000-4000-8000-000000000102' },
      error: null,
    });
    await expect(registerWorkerCustomer(client, input)).rejects.toThrow(/server did not confirm/u);
  });

  it('maps canonical invalid identity, duplicate, permission, and uncertain outcomes safely', async () => {
    const cases = [
      [{ ok: false, code: 'invalid_identity' }, /ID number could not be verified/u],
      [{ ok: false, code: 'customer_already_registered' }, /already registered/u],
      [{ ok: false, code: 'not_authorized' }, /active Worker/u],
      [{ ok: false, code: 'customer_id_conflict' }, /different details.*Search/u],
    ] as const;
    for (const [data, message] of cases) {
      rpc.mockResolvedValueOnce({ data, error: null });
      await expect(registerWorkerCustomer(client, input)).rejects.toThrow(message);
    }
  });

  it('hides raw Postgres details on transport/RPC errors', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'XX000', message: 'private SQL detail includes a secret' },
    });
    const result = await registerWorkerCustomer(client, input).catch(
      (error: Error) => error.message,
    );
    expect(result).toMatch(/Search for this customer before retrying/u);
    expect(result).not.toContain('private SQL detail');
  });
});
