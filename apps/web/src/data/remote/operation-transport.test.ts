import { afterEach, describe, expect, it, vi } from 'vitest';
import { isOfflineEligibleOperation, type OperationEnvelopeV1 } from '@avyl/sync-contracts';
import {
  createOnlineCreditSaleTransport,
  createOperationTransport,
  OPERATION_RPC_TIMEOUT_MS,
  type OperationRpcPort,
  type OperationTransport,
} from './operation-transport';

const actorId = '66000000-0000-4000-8000-000000000001';
const envelope = (operationType = 'sale.create'): OperationEnvelopeV1 => ({
  envelopeVersion: 1,
  operationId: '65000000-0000-4000-8000-000000000001',
  operationType,
  payloadVersion: 2,
  shopId: '67000000-0000-4000-8000-000000000001',
  actorId,
  deviceId: '68000000-0000-4000-8000-000000000001',
  localSequence: 7,
  shopSessionId: '69000000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-09T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload:
    operationType === 'sale.create'
      ? {
          saleId: '61000000-0000-4000-8000-000000000001',
          lines: [
            {
              lineId: '62000000-0000-4000-8000-000000000001',
              productId: '63000000-0000-4000-8000-000000000001',
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: '64000000-0000-4000-8000-000000000001',
              expectedLineTotalCents: '1200',
            },
          ],
          payments: [
            {
              paymentId: '6a000000-0000-4000-8000-000000000001',
              method: 'cash',
              amountCents: '1200',
            },
          ],
        }
      : {
          expenseId: '61000000-0000-4000-8000-000000000001',
          categoryCode: 'supplies',
          description: 'Cleaning supplies',
          amountCents: '500',
          paymentSource: 'till_cash',
        },
});

const accepted = (operationId = envelope().operationId) => ({
  kind: 'result',
  operationId,
  state: 'accepted',
  code: 'sale_recorded',
  metadata: {},
  payloadHash: 'a'.repeat(64),
  receivedAt: '2026-10-09T10:00:00Z',
  processedAt: '2026-10-09T10:00:01Z',
  replayed: false,
});

function port(overrides: Partial<OperationRpcPort> = {}) {
  const calls: Array<{ rpcName: string; envelope: OperationEnvelopeV1 }> = [];
  const value: OperationRpcPort = {
    resolveAuthorization: async () => ({ actorId, accessToken: 'test-access-token' }),
    invoke: async (rpcName, sent) => {
      calls.push({ rpcName, envelope: sent });
      return { data: accepted(sent.operationId), error: null };
    },
    ...overrides,
  };
  return { value, calls };
}

const authorization = { actorId, accessToken: 'test-access-token' };
const submit = (transport: OperationTransport, input = envelope()) =>
  transport.submit(input, authorization);

describe('operation transport adapter', () => {
  afterEach(() => vi.useRealTimers());
  it('dispatches only eligible v2 RPCs and preserves the exact immutable envelope', async () => {
    for (const [type, rpcName] of [
      ['sale.create', 'create_sale'],
      ['expense.record', 'expense_record'],
    ] as const) {
      const fake = port();
      const transport = createOperationTransport(fake.value);
      const input = envelope(type);
      expect(await submit(transport, input)).toMatchObject({ kind: 'outcome' });
      expect(fake.calls[0]?.rpcName).toBe(rpcName);
      expect(fake.calls[0]?.envelope).toEqual(input);
    }
    const unsupported = {
      ...envelope(),
      operationType: 'sale.create',
      payloadVersion: 3,
    } as OperationEnvelopeV1;
    const fake = port();
    expect(await submit(createOperationTransport(fake.value), unsupported)).toEqual({
      kind: 'unsupported',
    });
    expect(fake.calls).toHaveLength(0);
  });

  it('sends credit v3 only through the online credit route and keeps it out of offline sync', async () => {
    const base = envelope();
    const credit = {
      ...base,
      payloadVersion: 3,
      payload: {
        saleId: '61000000-0000-4000-8000-000000000002',
        customerId: '6b000000-0000-4000-8000-000000000001',
        lines: [
          {
            lineId: '62000000-0000-4000-8000-000000000002',
            productId: '63000000-0000-4000-8000-000000000001',
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId: '64000000-0000-4000-8000-000000000001',
            expectedLineTotalCents: '1200',
          },
        ],
        payments: [
          {
            paymentId: '6a000000-0000-4000-8000-000000000002',
            method: 'credit',
            amountCents: '1200',
          },
        ],
      },
    } as OperationEnvelopeV1;
    expect(isOfflineEligibleOperation(credit)).toBe(false);

    const blocked = port();
    expect(await submit(createOperationTransport(blocked.value), credit)).toEqual({
      kind: 'unsupported',
    });
    expect(blocked.calls).toHaveLength(0);

    const direct = port();
    expect(await submit(createOnlineCreditSaleTransport(direct.value), credit)).toMatchObject({
      kind: 'outcome',
      outcome: { state: 'accepted' },
    });
    expect(direct.calls).toEqual([{ rpcName: 'create_sale', envelope: credit }]);
  });

  it('classifies a real-shaped PostgREST 401 without refreshing under the operation lease', async () => {
    const resolveAuthorization = vi.fn(async () => authorization);
    let invocations = 0;
    const fake = port({
      resolveAuthorization,
      invoke: async () => {
        invocations++;
        return {
          data: null,
          error: {
            code: 'PGRST301',
            message: 'JWT expired',
            details: 'The JWT is expired.',
            hint: '',
          },
          status: 401,
        };
      },
    });
    const result = await submit(createOperationTransport(fake.value));
    expect(result).toMatchObject({
      kind: 'failure',
      failureClass: 'auth',
      retryable: true,
      messageCode: 'auth_reverification_required',
    });
    expect(invocations).toBe(1);
    expect(resolveAuthorization).not.toHaveBeenCalled();
  });

  it('does not refresh on an unstructured 403 and classifies authorization denial as nonretryable', async () => {
    const fake = port({
      invoke: async () => ({ data: null, error: { status: 403, code: '42501' } }),
    });
    expect(await submit(createOperationTransport(fake.value))).toMatchObject({
      kind: 'failure',
      failureClass: 'authorization',
      retryable: false,
    });
  });

  it('does not retry deterministic costing integrity refusals as protocol failures', async () => {
    for (const [code, messageCode] of [
      ['CS001', 'insufficient_stock'],
      ['CV001', 'unsupported_conversion_allocation'],
      ['CR001', 'invalid_cumulative_restoration'],
      ['22003', 'amount_out_of_range'],
    ] as const) {
      const fake = port({ invoke: async () => ({ data: null, error: { status: 400, code } }) });
      expect(await submit(createOperationTransport(fake.value))).toMatchObject({
        kind: 'failure',
        retryable: false,
        messageCode,
      });
    }
  });

  it('keeps a lock conflict transient and retryable', async () => {
    const fake = port({
      invoke: async () => ({ data: null, error: { status: 400, code: '55P03' } }),
    });
    expect(await submit(createOperationTransport(fake.value))).toMatchObject({
      kind: 'failure',
      retryable: true,
      messageCode: 'transient_lock_conflict',
    });
  });

  it('uses the local timeout flag when abort resolves as a PostgREST error result', async () => {
    vi.useFakeTimers();
    let receivedSignal: AbortSignal | undefined;
    const fake = port({
      invoke: (_rpc, _envelope, _authorization, signal) => {
        receivedSignal = signal;
        return new Promise((resolve) => {
          signal?.addEventListener('abort', () =>
            resolve({
              data: null,
              error: {
                code: '',
                message: 'FetchError: The user aborted a request.',
                details: 'FetchError: The user aborted a request.',
                hint: '',
              },
              status: 0,
            }),
          );
        });
      },
    });
    const pending = submit(createOperationTransport(fake.value));
    await vi.advanceTimersByTimeAsync(OPERATION_RPC_TIMEOUT_MS);
    await expect(pending).resolves.toMatchObject({
      kind: 'failure',
      retryable: true,
      messageCode: 'request_timeout',
    });
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('returns one retryable 401 so the coordinator can reverify after releasing the lease', async () => {
    let invocations = 0;
    const fake = port({
      invoke: async () => {
        invocations++;
        return { data: null, error: { status: 401 } };
      },
    });
    expect(await submit(createOperationTransport(fake.value))).toMatchObject({
      kind: 'failure',
      failureClass: 'auth',
      retryable: true,
      messageCode: 'auth_reverification_required',
    });
    expect(invocations).toBe(1);
  });

  it('keeps a 401 retryable without attempting an auth refresh in the operation transport', async () => {
    let calls = 0;
    const fake = port({
      invoke: async () => {
        calls++;
        return { data: null, error: { status: 401 } };
      },
    });
    expect(await submit(createOperationTransport(fake.value))).toEqual({
      kind: 'failure',
      failureClass: 'auth',
      retryable: true,
      messageCode: 'auth_reverification_required',
    });
    expect(calls).toBe(1);
  });

  it('preserves the privacy-safe operation ID conflict as a terminal outcome', async () => {
    const conflict = {
      kind: 'conflict',
      operationId: envelope().operationId,
      code: 'operation_id_conflict',
    };
    const fake = port({ invoke: async () => ({ data: conflict, error: null, status: 200 }) });

    expect(await submit(createOperationTransport(fake.value))).toEqual({
      kind: 'outcome',
      outcome: conflict,
    });
  });

  it('classifies the server shared-sequence collision as non-retryable', async () => {
    const fake = port({
      invoke: async () => ({
        data: null,
        status: 409,
        error: { status: 409, code: '23505', message: 'local_sequence_conflict' },
      }),
    });

    expect(await submit(createOperationTransport(fake.value))).toEqual({
      kind: 'failure',
      failureClass: 'local_conflict',
      retryable: false,
      messageCode: 'local_sequence_conflict',
    });
  });

  it('fails closed on malformed outcomes and response identity mismatch', async () => {
    for (const data of [
      { ...accepted(), operationId: '6b000000-0000-4000-8000-000000000001' },
      { ...accepted(), state: 'mystery' },
      { ...accepted(), processedAt: 'yesterday' },
      { ...accepted(), metadata: { entity_refs: [{ type: 'sale', id: 'not-a-uuid' }] } },
    ]) {
      const fake = port({ invoke: async () => ({ data, error: null }) });
      expect(await submit(createOperationTransport(fake.value))).toMatchObject({
        kind: 'failure',
        failureClass: 'protocol',
        retryable: true,
      });
    }
  });

  it('classifies server and rate-limit failures without storing raw response bodies', async () => {
    const fake = port({
      invoke: async () => ({
        data: null,
        error: { status: 429, message: '<html>secret body</html>', retryAfter: '20' },
      }),
    });
    expect(await submit(createOperationTransport(fake.value, () => 0))).toMatchObject({
      kind: 'failure',
      failureClass: 'rate_limited',
      retryable: true,
      retryAfterMs: 20_000,
    });
  });

  it('terminates deterministic unsupported/refused SQLSTATEs and sends transaction-state errors to review', async () => {
    for (const [code, messageCode, failureClass] of [
      ['CA003', 'activation_refused', 'protocol'],
      ['0A000', 'unsupported_operation', 'protocol'],
      ['25000', 'database_outcome_requires_review', 'server'],
    ] as const) {
      const fake = port({ invoke: async () => ({ data: null, error: { code, status: 400 } }) });
      expect(await submit(createOperationTransport(fake.value))).toMatchObject({
        kind: 'failure',
        failureClass,
        retryable: false,
        messageCode,
      });
    }
  });
});
