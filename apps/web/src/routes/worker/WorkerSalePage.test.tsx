import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkerSalePage from './WorkerSalePage';
import {
  clearSaleDraft,
  readSaleDraft,
  saleDraftKey,
  writePreparedSaleSubmission,
  writeSaleDraft,
  saveWorkerSaleRecovery,
} from '../../features/sales/sale-draft-store';
import { createSaleSubmission, makeSaleCartLine } from '../../features/sales/sale-domain';
import type { CreditSaleSubmission } from '../../features/sales/credit-domain';
import {
  CreditRecoveryClaimConflictError,
  type CreditRecoveryPointer,
} from '../../features/sales/credit-client';

const mocks = vi.hoisted(() => ({
  startupState: 'OFFLINE_READY',
  account: {
    userId: '20000000-0000-4000-8000-000000000001',
    shopId: '10000000-0000-4000-8000-000000000001',
    membershipId: '40000000-0000-4000-8000-000000000001',
    role: 'worker',
    deviceId: '50000000-0000-4000-8000-000000000001',
    shopName: 'Test Shop',
    verifiedAt: '2026-10-11T08:00:00.000Z',
    authGeneration: 1,
  },
  session: {
    id: '30000000-0000-4000-8000-000000000001',
    shopId: '10000000-0000-4000-8000-000000000001',
    state: 'active',
    businessDate: '2026-10-11',
  } as null | { id: string; shopId: string; state: string; businessDate: string },
  sessionStale: true,
  products: [] as Array<Record<string, unknown>>,
  readCatalogue: vi.fn(),
  loadProjection: vi.fn(),
  readWorkerSaleStatus: vi.fn(),
  recordWorkerSale: vi.fn(),
  searchWorkerCreditCustomers: vi.fn(),
  readWorkerCreditPosition: vi.fn(),
  prepareWorkerCreditSale: vi.fn(),
  recordWorkerCreditSale: vi.fn(),
  readWorkerCreditSaleStatus: vi.fn(),
  resolveWorkerCreditSale: vi.fn(),
  processPendingCreditFences: vi.fn(),
  readPendingCreditSale: vi.fn(),
  cardRecovery: new Map<string, Record<string, unknown>>(),
  outbox: new Map<string, Record<string, unknown>>(),
  getActorOperation: vi.fn(),
  readDigitalSalePolicy: vi.fn(),
  prepareDigitalSaleAttempt: vi.fn(),
  submitDigitalSale: vi.fn(),
  confirmRecordedDigitalSale: vi.fn(),
  recordedDigitalSales: [] as Array<{ operationId: string; saleId: string; method: string }>,
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    startupState: mocks.startupState,
    capabilities: { canCreateOfflineOperation: true, canViewOperationalProjection: true },
    account: mocks.account,
  }),
}));

vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({ session: mocks.session, stale: mocks.sessionStale, loading: false }),
}));
vi.mock('../../features/inventory/useWorkerStockVisibility', () => ({
  useWorkerStockVisibility: () => ({ state: 'HIDDEN_UNCONFIRMED' }),
}));

vi.mock('../../data/local/database', () => ({
  localDatabase: {
    catalogueProducts: {
      where: () => ({ equals: () => ({ toArray: () => mocks.readCatalogue() }) }),
    },
    syncMetadata: {
      put: async (row: Record<string, unknown>) => mocks.cardRecovery.set(String(row.id), row),
      get: async (id: string) => mocks.cardRecovery.get(id),
      delete: async (id: string) => mocks.cardRecovery.delete(id),
      toArray: async () => [...mocks.cardRecovery.values()],
    },
  },
}));

vi.mock('../../data/local/outbox-repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/local/outbox-repository')>();
  return {
    ...actual,
    getActorOperation: (...args: unknown[]) => mocks.getActorOperation(...args),
  };
});

vi.mock('../../offline/projection-coordinator', () => ({
  loadWorkerOperationalProjection: (...args: unknown[]) => mocks.loadProjection(...args),
  refreshAndRebase: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../features/sales/sale-client', () => ({
  readWorkerSaleStatus: (...args: unknown[]) => mocks.readWorkerSaleStatus(...args),
  readWorkerSaleRecovery: async () => ({
    kind: 'not_saved',
    message: 'Card approved on the terminal. Sale not recorded.',
    retrySameSale: true,
  }),
  recordWorkerSale: (...args: unknown[]) => mocks.recordWorkerSale(...args),
}));

vi.mock('../../features/sales/digital-sale-client', () => ({
  readDigitalSalePolicy: (...args: unknown[]) => mocks.readDigitalSalePolicy(...args),
  parseDigitalAmount: (value: string) => {
    if (!/^\d+(?:\.\d{1,2})?$/u.test(value.trim())) return null;
    const [whole = '0', fraction = ''] = value.trim().split('.');
    const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    return amount > 0n ? amount : null;
  },
  digitalAttemptDetails: () => ({
    productId: '20000000-0000-4000-8000-000000000002',
    amountCents: '1000',
  }),
  confirmRecordedDigitalSale: (...args: unknown[]) => mocks.confirmRecordedDigitalSale(...args),
  digitalCeilingLabel: () => 'R100.00',
  prepareDigitalSaleAttempt: (...args: unknown[]) => mocks.prepareDigitalSaleAttempt(...args),
  submitDigitalSale: (...args: unknown[]) => mocks.submitDigitalSale(...args),
}));

vi.mock('../../features/sales/credit-client', () => ({
  CreditPreparationResolutionError: class extends Error {
    constructor(readonly result: { kind: string }) {
      super('The credit operation already has a canonical result.');
    }
  },
  CreditPreparationConflictError: class extends Error {
    constructor(readonly result: { kind: string }) {
      super('This operation ID is not reserved to the current account.');
    }
  },
  CreditRecoveryClaimConflictError: class extends Error {
    constructor(readonly activePointer: CreditRecoveryPointer) {
      super('Another credit sale already owns recovery for this account.');
      this.name = 'CreditRecoveryClaimConflictError';
    }
  },
  searchWorkerCreditCustomers: (...args: unknown[]) => mocks.searchWorkerCreditCustomers(...args),
  readWorkerCreditPosition: (...args: unknown[]) => mocks.readWorkerCreditPosition(...args),
  prepareWorkerCreditSale: (...args: unknown[]) => mocks.prepareWorkerCreditSale(...args),
  recordWorkerCreditSale: (...args: unknown[]) => mocks.recordWorkerCreditSale(...args),
  readWorkerCreditSaleStatus: (...args: unknown[]) => mocks.readWorkerCreditSaleStatus(...args),
  resolveWorkerCreditSale: (...args: unknown[]) => mocks.resolveWorkerCreditSale(...args),
  processPendingCreditFences: (...args: unknown[]) => mocks.processPendingCreditFences(...args),
  readPendingCreditSale: (...args: unknown[]) => mocks.readPendingCreditSale(...args),
}));

vi.mock('./WorkerShell', () => ({
  WorkerShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

const shopId = '10000000-0000-4000-8000-000000000001';
const productId = '20000000-0000-4000-8000-000000000001';
const priceId = '60000000-0000-4000-8000-000000000001';
const customer = {
  customerId: '80000000-0000-4000-8000-000000000001',
  name: 'Thandi',
  surname: 'Mokoena',
  phone: '+27123456789',
};

function creditPosition(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    shopId,
    customerId: customer.customerId,
    policyConfigured: true,
    effectiveLimitCents: '20000',
    outstandingCents: '10000',
    availableHeadroomCents: '10000',
    overdueOutstandingCents: '0',
    hasUnpaidOverdue: false,
    openObligationCount: 1,
    oldestOpenDueOn: null,
    banActive: false,
    banStartedOn: null,
    banUntilExclusive: null,
    asOfDate: '2026-10-11',
    eligible: true,
    eligibilityReason: 'eligible',
    ...overrides,
  };
}

function catalogueProduct(overrides: Record<string, unknown> = {}) {
  return {
    id: productId,
    shopId,
    name: 'Paraffin',
    kind: 'physical',
    unitCode: 'litre',
    unitMaxDecimals: 3,
    pricingMode: 'fixed',
    isActive: true,
    priceId,
    priceCents: '5840',
    priceEffectiveFrom: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    fetchedAt: '2026-10-11T08:00:00.000Z',
    ...overrides,
  };
}

function renderSale() {
  return render(
    <MemoryRouter>
      <WorkerSalePage />
    </MemoryRouter>,
  );
}

function renderSaleWithNavigation() {
  return render(
    <MemoryRouter initialEntries={['/worker/sale']}>
      <nav>
        <Routes>
          <Route
            path="/worker"
            element={
              <>
                <p>Worker Home</p>
                <Link to="/worker/sale">Sales</Link>
              </>
            }
          />
          <Route path="/worker/sale" element={<WorkerSalePage />} />
        </Routes>
      </nav>
    </MemoryRouter>,
  );
}

describe('Worker cash/card sale flow', () => {
  beforeEach(() => {
    mocks.cardRecovery.clear();
    mocks.outbox.clear();
    mocks.getActorOperation
      .mockReset()
      .mockImplementation(async (_db, _shopId, _actorId, operationId) => {
        return mocks.outbox.get(String(operationId));
      });
    clearSaleDraft(saleDraftKey(shopId, '20000000-0000-4000-8000-000000000001'));
    mocks.account = {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId,
      membershipId: '40000000-0000-4000-8000-000000000001',
      role: 'worker',
      deviceId: '50000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-11T08:00:00.000Z',
      authGeneration: 1,
    };
    mocks.startupState = 'OFFLINE_READY';
    mocks.session = {
      id: '30000000-0000-4000-8000-000000000001',
      shopId,
      state: 'active',
      businessDate: '2026-10-11',
    };
    mocks.sessionStale = true;
    sessionStorage.removeItem(
      'luna-digital-sale-draft:10000000-0000-4000-8000-000000000001:20000000-0000-4000-8000-000000000001',
    );
    mocks.readDigitalSalePolicy.mockReset().mockResolvedValue({
      enabled: true,
      ceilingCents: 10_000n,
      version: 1,
    });
    mocks.prepareDigitalSaleAttempt.mockReset();
    mocks.submitDigitalSale.mockReset();
    mocks.confirmRecordedDigitalSale.mockReset().mockResolvedValue(null);
    mocks.recordedDigitalSales.length = 0;
    mocks.cardRecovery.clear();
    mocks.products = [catalogueProduct()];
    mocks.readCatalogue.mockReset().mockImplementation(async () => mocks.products);
    mocks.loadProjection.mockReset().mockResolvedValue({
      inventory: { quantitiesThousandths: { [productId]: '1000' } },
    });
    mocks.readWorkerSaleStatus.mockReset().mockResolvedValue({ kind: 'saved_locally' });
    mocks.recordWorkerSale.mockReset().mockResolvedValue({ kind: 'accepted' });
    mocks.searchWorkerCreditCustomers.mockReset().mockResolvedValue([customer]);
    mocks.readWorkerCreditPosition.mockReset().mockResolvedValue(creditPosition());
    mocks.prepareWorkerCreditSale.mockReset().mockImplementation(async (...args: unknown[]) => {
      const { submission } = args[0] as { submission: CreditSaleSubmission };
      const operationId = '90000000-0000-4000-8000-000000000901';
      return {
        ...submission,
        operationId,
        envelope: {
          envelopeVersion: 1,
          operationId,
          operationType: 'sale.create',
          payloadVersion: 3,
          shopId,
          actorId: '20000000-0000-4000-8000-000000000001',
          actorMembershipId: '40000000-0000-4000-8000-000000000001',
          deviceId: '50000000-0000-4000-8000-000000000001',
          localSequence: 1,
          shopSessionId: '30000000-0000-4000-8000-000000000001',
          clientCreatedAt: submission.clientCreatedAt,
          timezone: 'Africa/Johannesburg',
          dependencyIds: [],
          payload: submission.payload,
        },
      };
    });
    mocks.recordWorkerCreditSale.mockReset().mockResolvedValue({ kind: 'accepted' });
    mocks.readWorkerCreditSaleStatus.mockReset().mockResolvedValue(null);
    mocks.resolveWorkerCreditSale.mockReset().mockResolvedValue(null);
    mocks.processPendingCreditFences.mockReset().mockResolvedValue({ cleared: 0, retained: 0 });
    mocks.readPendingCreditSale.mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState({}, '', '/');
  });

  it('filters the cached catalogue to active physical products for this shop', async () => {
    mocks.products = [
      catalogueProduct(),
      catalogueProduct({
        id: '20000000-0000-4000-8000-000000000002',
        name: 'Inactive',
        isActive: false,
      }),
      catalogueProduct({
        id: '20000000-0000-4000-8000-000000000003',
        name: 'Airtime',
        kind: 'digital_service',
      }),
      catalogueProduct({
        id: '90000000-0000-4000-8000-000000000001',
        name: 'Other shop',
        shopId: '90000000-0000-4000-8000-000000000009',
      }),
    ];
    renderSale();
    await waitFor(() => expect(screen.getByRole('button', { name: /Add Paraffin/ })).toBeEnabled());
    expect(screen.queryByText('Inactive')).not.toBeInTheDocument();
    expect(screen.queryByText('Airtime')).not.toBeInTheDocument();
    expect(screen.queryByText('Other shop')).not.toBeInTheDocument();
  });

  it('starts another digital sale from the Worker page after confirmed cash and card sales', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    const digitalProduct = catalogueProduct({
      id: '20000000-0000-4000-8000-000000000002',
      name: 'Airtime',
      kind: 'digital_service',
      unitCode: 'each',
      pricingMode: 'entered_at_sale',
      priceId: null,
      priceCents: null,
      priceEffectiveFrom: null,
    });
    mocks.products = [catalogueProduct(), digitalProduct];
    const firstAttempt = { operationId: 'd0000000-0000-4000-8000-000000000001', envelope: {} };
    const secondAttempt = { operationId: 'd0000000-0000-4000-8000-000000000002', envelope: {} };
    mocks.prepareDigitalSaleAttempt
      .mockResolvedValueOnce(firstAttempt)
      .mockResolvedValueOnce(secondAttempt);
    mocks.submitDigitalSale.mockImplementation(async (attempt: { operationId: string }) => {
      const saleId = `e0000000-0000-4000-8000-${attempt.operationId.slice(-12)}`;
      mocks.recordedDigitalSales.push({
        operationId: attempt.operationId,
        saleId,
        method: mocks.prepareDigitalSaleAttempt.mock.calls.length === 1 ? 'cash' : 'card',
      });
      return { kind: 'accepted', operationId: attempt.operationId, saleId };
    });

    renderSale();
    await user.click(await screen.findByRole('button', { name: 'Digital services' }));
    await user.selectOptions(
      await screen.findByLabelText('Digital service'),
      digitalProduct.id as string,
    );
    await user.type(screen.getByLabelText('Transaction value (R)'), '10.00');
    await user.click(screen.getByRole('button', { name: 'Record cash sale' }));
    expect(await screen.findByRole('heading', { name: 'Sale recorded' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'New sale' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'New sale' }));

    expect(screen.getByRole('heading', { name: 'New sale' })).toBeVisible();
    expect(screen.getByLabelText('Digital service')).toHaveValue('');
    expect(screen.getByLabelText('Transaction value (R)')).toHaveValue('');
    expect(screen.getByLabelText('Digital service')).toHaveFocus();
    expect(mocks.recordedDigitalSales).toHaveLength(1);

    await user.selectOptions(screen.getByLabelText('Digital service'), digitalProduct.id as string);
    await user.type(screen.getByLabelText('Transaction value (R)'), '15.00');
    await user.click(screen.getByRole('radio', { name: 'Card' }));
    await user.click(screen.getByRole('checkbox', { name: /external card terminal approved/u }));
    await user.click(screen.getByRole('button', { name: 'Record card sale' }));
    expect(await screen.findByRole('heading', { name: 'Sale recorded' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'New sale' })).toBeVisible();
    expect(mocks.submitDigitalSale).toHaveBeenNthCalledWith(1, firstAttempt);
    expect(mocks.submitDigitalSale).toHaveBeenNthCalledWith(2, secondAttempt);
    expect(firstAttempt.operationId).not.toBe(secondAttempt.operationId);
    expect(mocks.recordedDigitalSales).toHaveLength(2);
    expect(mocks.recordedDigitalSales[0]?.saleId).not.toBe(mocks.recordedDigitalSales[1]?.saleId);
  });

  it('increments repeated product taps, decreases quantity, and removes a line explicitly', async () => {
    const user = userEvent.setup();
    renderSale();
    const add = await screen.findByRole('button', { name: /Add Paraffin/ });
    await user.click(add);
    await user.click(add);
    const quantity = screen.getByRole('textbox', { name: 'Quantity of Paraffin in litre' });
    expect(quantity).toHaveValue('2');
    await user.click(screen.getByRole('button', { name: 'Decrease Paraffin quantity' }));
    expect(quantity).toHaveValue('1');
    await user.click(screen.getByRole('button', { name: 'Remove Paraffin from cart' }));
    expect(await screen.findByText('Choose a product to start.')).toBeInTheDocument();
  });

  it('hides the offline shortage warning while preserving the eligible Sale flow', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale.mockImplementationOnce(
      async ({ sale: submitted }: { sale: { operationId: string; payload: unknown } }) => {
        mocks.outbox.set(submitted.operationId, {
          operationId: submitted.operationId,
          shopId,
          actorId: mocks.account.userId,
          operationType: 'sale.create',
          payloadVersion: 2,
          payload: submitted.payload,
          deliveryState: 'DELIVERED',
          businessOutcome: 'ACCEPTED',
        });
        return { kind: 'accepted' };
      },
    );
    renderSale();
    expect(screen.getByRole('heading', { name: 'New sale' })).toHaveFocus();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    expect(
      screen.queryByText('Expected stock is low. You can still continue.'),
    ).not.toBeInTheDocument();
    const quantity = screen.getByRole('textbox', { name: 'Quantity of Paraffin in litre' });
    await user.clear(quantity);
    await user.type(quantity, '1.25');
    expect(screen.getAllByText('R73.00').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Cash' }));
    expect(screen.getByText('Amount due')).toBeInTheDocument();
    expect(screen.getByLabelText('Sale summary')).toHaveTextContent('Paraffin · 1.25 litre');
    expect(screen.getByLabelText('Sale summary')).toHaveTextContent('TotalR73.00');
    expect(screen.getByRole('heading', { name: 'Cash' })).toHaveFocus();
    const tender = screen.getByRole('textbox', { name: 'Customer gives (optional)' });
    await user.type(tender, '100.00');
    expect(screen.getByText('R27.00')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record cash sale' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Record cash sale' }));
    expect(await screen.findByRole('heading', { name: 'Sale recorded' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sale recorded' })).toHaveFocus();
    expect(mocks.recordWorkerSale).toHaveBeenCalledTimes(1);
    expect(mocks.recordWorkerSale.mock.calls[0]![0].sale.payload.payments[0]).toMatchObject({
      method: 'cash',
      amountCents: '7300',
    });
    await user.click(screen.getByRole('button', { name: 'New sale' }));
    expect(await screen.findByText('Choose a product to start.')).toBeInTheDocument();
  });

  it('blocks insufficient cash tender while preserving the exact amount path', async () => {
    const user = userEvent.setup();
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Cash' }));
    const tender = screen.getByRole('textbox', { name: 'Customer gives (optional)' });
    await user.type(tender, '58.39');
    expect(screen.getByText('The amount given is less than the total.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record cash sale' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Exact amount' }));
    expect(screen.getByRole('button', { name: 'Record cash sale' })).toBeEnabled();
  });

  it('does not create an AVYL sale for a declined or cancelled card payment', async () => {
    const user = userEvent.setup();
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Card' }));
    expect(screen.getByText(/AVYL does not contact the card machine/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Payment declined' }));
    expect(await screen.findByText(/The card machine declined the payment/)).toBeInTheDocument();
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Card' }));
    await user.click(screen.getByRole('button', { name: 'Cancel sale' }));
    expect(
      screen.getByText('Only cancel if the card machine did not show Approved.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm cancel sale' }));
    expect(
      await screen.findByText(/Card payment cancelled. No sale was recorded/),
    ).toBeInTheDocument();
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
  });

  it('requires explicit terminal approval before creating a card sale', async () => {
    const user = userEvent.setup();
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Card' }));
    await user.click(screen.getByRole('button', { name: 'Payment approved' }));
    expect(
      screen.getByRole('heading', { name: 'Confirm the card machine showed Approved' }),
    ).toBeInTheDocument();
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
    const acknowledge = screen.getByRole('checkbox', {
      name: /I saw Approved on the card machine/,
    });
    await user.click(acknowledge);
    const confirm = screen.getByRole('button', { name: 'Record card sale' });
    expect(confirm).toBeEnabled();
    await user.dblClick(confirm);
    expect(mocks.recordWorkerSale).toHaveBeenCalledTimes(1);
    expect(mocks.recordWorkerSale.mock.calls[0]![0].sale.payload.payments[0]).toMatchObject({
      method: 'card',
      amountCents: '5840',
      terminalApproved: true,
    });
  });

  it('shows local save first and upgrades only after canonical server acceptance is observed', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale.mockResolvedValueOnce({ kind: 'saved_locally' });
    mocks.readWorkerSaleStatus.mockResolvedValue({ kind: 'saved_locally' });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Cash' }));
    await user.click(screen.getByRole('button', { name: 'Record cash sale' }));
    expect(
      await screen.findByRole('heading', { name: 'Sale saved on this tablet' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('AVYL will sync automatically when the connection is ready.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Sale recorded' })).not.toBeInTheDocument();

    mocks.readWorkerSaleStatus.mockResolvedValueOnce({ kind: 'accepted' });
    window.dispatchEvent(new Event('avyl:sync-activity-changed'));
    expect(await screen.findByRole('heading', { name: 'Sale recorded' })).toBeInTheDocument();
  });

  it('starts a new sale after durable local save and leaves the original outbox operation intact after reload', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale.mockImplementationOnce(
      async ({ sale: submitted }: { sale: { operationId: string; payload: unknown } }) => {
        mocks.outbox.set(submitted.operationId, {
          operationId: submitted.operationId,
          shopId,
          actorId: mocks.account.userId,
          operationType: 'sale.create',
          payloadVersion: 2,
          payload: submitted.payload,
          deliveryState: 'QUEUED',
          businessOutcome: 'NONE',
        });
        return { kind: 'saved_locally' };
      },
    );
    const view = renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Cash' }));
    await user.click(screen.getByRole('button', { name: 'Record cash sale' }));
    expect(
      await screen.findByRole('heading', { name: 'Sale saved on this tablet' }),
    ).toBeInTheDocument();
    const operationId = mocks.recordWorkerSale.mock.calls[0]![0].sale.operationId;
    await user.click(screen.getByRole('button', { name: 'New sale' }));
    expect(await screen.findByText('Choose a product to start.')).toBeInTheDocument();
    expect(mocks.outbox.get(operationId)).toMatchObject({ operationId, deliveryState: 'QUEUED' });
    expect(mocks.cardRecovery.size).toBe(0);

    view.unmount();
    renderSale();
    expect(await screen.findByRole('button', { name: /Add Paraffin/ })).toBeEnabled();
    expect(screen.queryByRole('heading', { name: 'Sale saved on this tablet' })).toBeNull();
    expect(mocks.outbox.get(operationId)).toMatchObject({ operationId, deliveryState: 'QUEUED' });
    expect(mocks.recordWorkerSale).toHaveBeenCalledOnce();
  });

  it('reconciles a locally saved sale after genuine Home navigation and remounts with a fresh cart', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale.mockImplementation(
      async ({ sale }: { sale: { operationId: string; payload: unknown } }) => {
        mocks.outbox.set(sale.operationId, {
          operationId: sale.operationId,
          shopId,
          actorId: mocks.account.userId,
          operationType: 'sale.create',
          payloadVersion: 2,
          payload: sale.payload,
          deliveryState: 'QUEUED',
          businessOutcome: 'NONE',
        });
        return { kind: 'saved_locally' };
      },
    );
    mocks.recordWorkerSale.mockImplementationOnce(
      async ({ sale: submitted }: { sale: { operationId: string; payload: unknown } }) => {
        mocks.outbox.set(submitted.operationId, {
          operationId: submitted.operationId,
          shopId,
          actorId: mocks.account.userId,
          operationType: 'sale.create',
          payloadVersion: 2,
          payload: submitted.payload,
          deliveryState: 'QUEUED',
          businessOutcome: 'NONE',
        });
        return { kind: 'saved_locally' };
      },
    );
    renderSaleWithNavigation();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Cash' }));
    await user.click(screen.getByRole('button', { name: 'Record cash sale' }));
    expect(
      await screen.findByRole('heading', { name: 'Sale saved on this tablet' }),
    ).toBeInTheDocument();
    const operationId = mocks.recordWorkerSale.mock.calls[0]![0].sale.operationId;

    await user.click(screen.getAllByRole('link', { name: 'Home' })[0]!);
    expect(await screen.findByText('Worker Home')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Sales' }));

    expect(await screen.findByRole('button', { name: /Add Paraffin/ })).toBeEnabled();
    expect(await screen.findByText('Choose a product to start.')).toBeInTheDocument();
    expect(await screen.findByText(/preserved in Saved work/)).toBeInTheDocument();
    expect(mocks.outbox.get(operationId)).toMatchObject({ operationId, deliveryState: 'QUEUED' });
    expect(mocks.recordWorkerSale).toHaveBeenCalledOnce();
    expect(readSaleDraft(saleDraftKey(shopId, mocks.account.userId)).submission).toBeNull();

    await user.click(screen.getByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Cash' }));
    await user.click(screen.getByRole('button', { name: 'Record cash sale' }));
    expect(
      await screen.findByRole('heading', { name: 'Sale saved on this tablet' }),
    ).toBeInTheDocument();
    expect(mocks.recordWorkerSale).toHaveBeenCalledTimes(2);
    const nextOperationId = mocks.recordWorkerSale.mock.calls[1]![0].sale.operationId;
    expect(nextOperationId).not.toBe(operationId);
    expect(mocks.outbox.get(operationId)).toMatchObject({ operationId, deliveryState: 'QUEUED' });
    expect(mocks.outbox.get(nextOperationId)).toMatchObject({
      operationId: nextOperationId,
      deliveryState: 'QUEUED',
    });
  });

  it.each(['ONLINE_READY', 'OFFLINE_READY'] as const)(
    'can record sale B after sale A when cached sale data refresh fails (%s)',
    async (startupState) => {
      const user = userEvent.setup();
      mocks.startupState = startupState;
      mocks.sessionStale = startupState === 'OFFLINE_READY';
      mocks.recordWorkerSale.mockImplementation(
        async ({ sale }: { sale: { operationId: string; payload: unknown } }) => {
          const queued = mocks.startupState === 'OFFLINE_READY';
          mocks.outbox.set(sale.operationId, {
            operationId: sale.operationId,
            shopId,
            actorId: mocks.account.userId,
            operationType: 'sale.create',
            payloadVersion: 2,
            payload: sale.payload,
            deliveryState: queued ? 'QUEUED' : 'DELIVERED',
            businessOutcome: queued ? 'NONE' : 'ACCEPTED',
          });
          window.dispatchEvent(new Event('avyl:operation-enqueued'));
          return { kind: queued ? 'saved_locally' : 'accepted' };
        },
      );

      renderSale();
      await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
      await user.click(screen.getByRole('button', { name: 'Cash' }));
      mocks.readCatalogue
        .mockRejectedValueOnce(new Error('cached catalogue read temporarily failed'))
        .mockRejectedValueOnce(new Error('cached catalogue read still unavailable'));
      mocks.loadProjection
        .mockRejectedValueOnce(new Error('cached projection read temporarily failed'))
        .mockRejectedValueOnce(new Error('cached projection read still unavailable'));
      await user.click(screen.getByRole('button', { name: 'Record cash sale' }));
      expect(
        await screen.findByRole('heading', {
          name: startupState === 'OFFLINE_READY' ? 'Sale saved on this tablet' : 'Sale recorded',
        }),
      ).toBeInTheDocument();
      const firstOperationId = mocks.recordWorkerSale.mock.calls[0]![0].sale.operationId;

      await user.click(screen.getByRole('button', { name: 'New sale' }));
      const secondAdd = await screen.findByRole('button', { name: /Add Paraffin/ });
      expect(secondAdd).toBeEnabled();
      expect(screen.queryByText('Getting products ready…')).not.toBeInTheDocument();
      expect(
        screen.queryByText('Saved products are not available right now.'),
      ).not.toBeInTheDocument();
      await user.click(secondAdd);
      await user.click(screen.getByRole('button', { name: 'Cash' }));
      await user.click(screen.getByRole('button', { name: 'Record cash sale' }));

      await waitFor(() => expect(mocks.recordWorkerSale).toHaveBeenCalledTimes(2));
      const secondOperationId = mocks.recordWorkerSale.mock.calls[1]![0].sale.operationId;
      expect(secondOperationId).not.toBe(firstOperationId);
      expect(mocks.outbox.get(firstOperationId)).toMatchObject({
        operationId: firstOperationId,
        deliveryState: startupState === 'OFFLINE_READY' ? 'QUEUED' : 'DELIVERED',
      });
      expect(mocks.outbox.get(secondOperationId)).toMatchObject({
        operationId: secondOperationId,
        deliveryState: startupState === 'OFFLINE_READY' ? 'QUEUED' : 'DELIVERED',
      });
    },
  );

  it.each([
    ['needs_owner_review', 'QUEUED', 'NONE'],
    ['needs_owner_review', 'LOCAL_RECOVERY', 'NONE'],
    ['needs_owner_review', 'DELIVERED', 'REJECTED'],
  ])(
    'leaves %s outbox work available after offline navigation and remount (%s/%s)',
    async (resultKind, deliveryState, businessOutcome) => {
      const user = userEvent.setup();
      const product = catalogueProduct();
      const cart = [makeSaleCartLine(product as never)];
      const submission = createSaleSubmission(cart, 'cash');
      await saveWorkerSaleRecovery({
        shopId,
        actorId: mocks.account.userId,
        cart,
        sessionId: mocks.session!.id,
        submission,
      });
      writeSaleDraft(saleDraftKey(shopId, mocks.account.userId), {
        cart,
        sessionId: mocks.session!.id,
        step: resultKind === 'needs_owner_review' ? 'review' : 'result',
        submission,
        recordResult: { kind: resultKind } as never,
        paymentMethod: 'cash',
      });
      mocks.outbox.set(submission.operationId, {
        operationId: submission.operationId,
        shopId,
        actorId: mocks.account.userId,
        operationType: 'sale.create',
        payloadVersion: 2,
        payload: submission.payload,
        deliveryState,
        businessOutcome,
      });
      renderSaleWithNavigation();
      expect(await screen.findByRole('button', { name: /Add Paraffin/ })).toBeEnabled();
      await user.click(screen.getByRole('link', { name: 'Home' }));
      expect(await screen.findByText('Worker Home')).toBeInTheDocument();
      await user.click(screen.getByRole('link', { name: 'Sales' }));
      expect(await screen.findByRole('button', { name: /Add Paraffin/ })).toBeEnabled();
      expect(mocks.outbox.get(submission.operationId)).toBeDefined();
      expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
    },
  );

  it('keeps another actor’s sale draft and outbox isolated when the tablet account changes', async () => {
    const originalActor = mocks.account.userId;
    const cart = [makeSaleCartLine(catalogueProduct() as never)];
    const submission = createSaleSubmission(cart, 'cash');
    writeSaleDraft(saleDraftKey(shopId, originalActor), {
      cart,
      sessionId: mocks.session!.id,
      step: 'review',
      submission,
      recordResult: { kind: 'needs_owner_review' },
      paymentMethod: 'cash',
    });
    mocks.outbox.set(submission.operationId, {
      operationId: submission.operationId,
      shopId,
      actorId: originalActor,
      operationType: 'sale.create',
      payloadVersion: 2,
      payload: { ...submission.payload, totalCents: '1' },
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
    });
    const view = renderSale();
    expect(await screen.findByRole('heading', { name: 'Needs Owner review' })).toBeInTheDocument();
    mocks.account = {
      ...mocks.account,
      userId: '20000000-0000-4000-8000-000000000099',
    };
    view.rerender(
      <MemoryRouter>
        <WorkerSalePage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: /Add Paraffin/ })).toBeEnabled());
    expect(readSaleDraft(saleDraftKey(shopId, originalActor)).submission?.operationId).toBe(
      submission.operationId,
    );
    expect(mocks.outbox.get(submission.operationId)).toMatchObject({
      actorId: originalActor,
      deliveryState: 'LOCAL_RECOVERY',
    });
  });

  it('preserves recovery and blocks draft reconciliation when the stored payload mismatches', async () => {
    const cart = [makeSaleCartLine(catalogueProduct() as never)];
    const submission = createSaleSubmission(cart, 'cash');
    await saveWorkerSaleRecovery({
      shopId,
      actorId: mocks.account.userId,
      cart,
      sessionId: mocks.session!.id,
      submission,
    });
    writeSaleDraft(saleDraftKey(shopId, mocks.account.userId), {
      cart,
      sessionId: mocks.session!.id,
      step: 'review',
      submission,
      recordResult: { kind: 'needs_owner_review' },
      paymentMethod: 'cash',
    });
    mocks.outbox.set(submission.operationId, {
      operationId: submission.operationId,
      shopId,
      actorId: mocks.account.userId,
      operationType: 'sale.create',
      payloadVersion: 2,
      payload: { ...submission.payload, totalCents: '1' },
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });

    renderSale();

    expect(
      await screen.findByText(/Card approved on the terminal\. Sale not recorded/),
    ).toBeInTheDocument();
    expect(readSaleDraft(saleDraftKey(shopId, mocks.account.userId)).submission?.operationId).toBe(
      submission.operationId,
    );
    expect(mocks.cardRecovery.size).toBe(1);
    expect(mocks.outbox.get(submission.operationId)?.payload).not.toEqual(submission.payload);
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
  });

  it.each([
    ['LOCAL_RECOVERY', 'NONE'],
    ['DELIVERED', 'REJECTED'],
    ['DELIVERED', 'NEEDS_ATTENTION'],
  ])(
    'restores stored %s/%s sale to Saved work without locking the next sale',
    async (deliveryState, businessOutcome) => {
      const product = catalogueProduct();
      const cart = [makeSaleCartLine(product as never)];
      const submission = createSaleSubmission(cart, 'cash');
      await saveWorkerSaleRecovery({
        shopId,
        actorId: mocks.account.userId,
        cart,
        sessionId: mocks.session!.id,
        submission,
      });
      mocks.outbox.set(submission.operationId, {
        operationId: submission.operationId,
        shopId,
        actorId: mocks.account.userId,
        operationType: 'sale.create',
        payloadVersion: 2,
        payload: submission.payload,
        deliveryState,
        businessOutcome,
      });
      renderSale();
      expect(await screen.findByText(/This sale is preserved in Saved work/)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open Saved work' })).toHaveAttribute(
        'href',
        '/worker/saved',
      );
      expect(await screen.findByRole('button', { name: /Add Paraffin/ })).toBeEnabled();
      expect(mocks.outbox.get(submission.operationId)).toBeDefined();
      expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
    },
  );

  it('warns against repeating an externally approved card payment when AVYL cannot save it', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale.mockResolvedValueOnce({
      kind: 'needs_owner_review',
      message:
        'AVYL could not safely save this card sale. Do not process the card payment again. Ask the Owner for help.',
    });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Card' }));
    await user.click(screen.getByRole('button', { name: 'Payment approved' }));
    await user.click(screen.getByRole('checkbox', { name: /I saw Approved on the card machine/ }));
    await user.click(screen.getByRole('button', { name: 'Record card sale' }));
    expect(await screen.findByRole('heading', { name: 'Needs Owner review' })).toBeInTheDocument();
    expect(screen.getByText(/Do not process the card payment again/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry this same sale' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New sale' })).not.toBeInTheDocument();
  });

  it('allows a new sale only after explicit external-terminal cancellation and retains its audit record', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale.mockResolvedValueOnce({
      kind: 'not_saved',
      reason: 'stock_not_initialized',
      cardApproved: true,
      retrySameSale: true,
      message: 'Card approved on the terminal. Sale not recorded.',
    });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Card' }));
    await user.click(screen.getByRole('button', { name: 'Payment approved' }));
    await user.click(screen.getByRole('checkbox', { name: /I saw Approved on the card machine/ }));
    await user.click(screen.getByRole('button', { name: 'Record card sale' }));
    expect(
      await screen.findByRole('heading', { name: 'Card approved, sale not recorded' }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Card was cancelled or reversed at the terminal' }),
    );
    expect(
      await screen.findByText(/RCSS cannot reverse or refund this card payment/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Confirm terminal cancellation or refund' }),
    ).toBeDisabled();
    await user.click(
      screen.getByRole('checkbox', {
        name: 'I confirmed the cancellation or refund on the external terminal.',
      }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Confirm terminal cancellation or refund' }),
    );
    expect(
      await screen.findByText(/You confirmed that the terminal showed cancellation or reversal/),
    ).toBeInTheDocument();
    expect(await screen.findByText('Choose a product to start.')).toBeInTheDocument();
    expect(
      [...mocks.cardRecovery.values()].some((row) => {
        const value = row.value as { externalTerminalResolutionAt?: string };
        return Boolean(value.externalTerminalResolutionAt);
      }),
    ).toBe(true);
    expect(mocks.outbox.size).toBe(0);
  });

  it('denies external cancellation when a matching sale operation is already stored', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale.mockResolvedValueOnce({
      kind: 'not_saved',
      cardApproved: true,
      retrySameSale: true,
      message: 'Card approved on the terminal. Sale not recorded.',
    });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Card' }));
    await user.click(screen.getByRole('button', { name: 'Payment approved' }));
    await user.click(screen.getByRole('checkbox', { name: /I saw Approved on the card machine/ }));
    await user.click(screen.getByRole('button', { name: 'Record card sale' }));
    const recoveryRow = [...mocks.cardRecovery.values()][0]!;
    const submission = (
      recoveryRow.value as { submission: { operationId: string; payload: unknown } }
    ).submission;
    mocks.outbox.set(submission.operationId, {
      operationId: submission.operationId,
      shopId,
      actorId: mocks.account.userId,
      operationType: 'sale.create',
      payloadVersion: 2,
      payload: submission.payload,
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
    });
    await user.click(
      await screen.findByRole('button', { name: 'Card was cancelled or reversed at the terminal' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/already stored/);
    expect(screen.queryByRole('checkbox', { name: /I confirmed the cancellation/ })).toBeNull();
    expect(mocks.cardRecovery.size).toBe(1);
  });

  it('does not offer terminal cancellation when outbox status is ambiguous', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale.mockResolvedValueOnce({
      kind: 'not_saved',
      cardApproved: true,
      retrySameSale: true,
      message: 'Card approved on the terminal. Sale not recorded.',
    });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Card' }));
    await user.click(screen.getByRole('button', { name: 'Payment approved' }));
    await user.click(screen.getByRole('checkbox', { name: /I saw Approved on the card machine/ }));
    await user.click(screen.getByRole('button', { name: 'Record card sale' }));
    mocks.getActorOperation.mockRejectedValueOnce(new Error('local journal unavailable'));
    await user.click(
      await screen.findByRole('button', { name: 'Card was cancelled or reversed at the terminal' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/status could not be checked/);
    expect(screen.queryByRole('checkbox', { name: /I confirmed the cancellation/ })).toBeNull();
  });

  it('retries the same prepared sale with its full immutable identity and payload', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale
      .mockResolvedValueOnce({
        kind: 'not_saved',
        message: 'AVYL could not save this sale on the tablet.',
        retrySameSale: true,
      })
      .mockResolvedValueOnce({ kind: 'accepted' });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Cash' }));
    await user.click(screen.getByRole('button', { name: 'Record cash sale' }));
    await user.click(await screen.findByRole('button', { name: 'Retry this same sale' }));
    expect(mocks.recordWorkerSale).toHaveBeenCalledTimes(2);
    expect(mocks.recordWorkerSale.mock.calls[1]![0].sale.operationId).toBe(
      mocks.recordWorkerSale.mock.calls[0]![0].sale.operationId,
    );
    expect(mocks.recordWorkerSale.mock.calls[1]![0].sale.clientCreatedAt).toBe(
      mocks.recordWorkerSale.mock.calls[0]![0].sale.clientCreatedAt,
    );
    expect(mocks.recordWorkerSale.mock.calls[1]![0].sale.paymentMethod).toBe(
      mocks.recordWorkerSale.mock.calls[0]![0].sale.paymentMethod,
    );
    expect(mocks.recordWorkerSale.mock.calls[1]![0].session.id).toBe(
      mocks.recordWorkerSale.mock.calls[0]![0].session.id,
    );
    expect(mocks.recordWorkerSale.mock.calls[1]![0].sale.payload).toEqual(
      mocks.recordWorkerSale.mock.calls[0]![0].sale.payload,
    );
    expect(
      mocks.recordWorkerSale.mock.calls[1]![0].sale.payload.lines.map(
        (line: { lineId: string }) => line.lineId,
      ),
    ).toEqual(
      mocks.recordWorkerSale.mock.calls[0]![0].sale.payload.lines.map(
        (line: { lineId: string }) => line.lineId,
      ),
    );
    expect(
      mocks.recordWorkerSale.mock.calls[1]![0].sale.payload.payments.map(
        (payment: { paymentId: string }) => payment.paymentId,
      ),
    ).toEqual(
      mocks.recordWorkerSale.mock.calls[0]![0].sale.payload.payments.map(
        (payment: { paymentId: string }) => payment.paymentId,
      ),
    );
  });

  it('fails closed instead of rebuilding a missing prepared card retry', async () => {
    const key = saleDraftKey(shopId, '20000000-0000-4000-8000-000000000001');
    writeSaleDraft(key, {
      cart: [],
      sessionId: '30000000-0000-4000-8000-000000000001',
      step: 'not_saved',
      submission: null,
      recordResult: {
        kind: 'not_saved',
        message: 'The tablet could not save this sale.',
        retrySameSale: true,
      },
      paymentMethod: 'card',
    });
    const user = userEvent.setup();
    renderSale();
    await user.click(await screen.findByRole('button', { name: 'Retry this same sale' }));
    expect(await screen.findByRole('heading', { name: 'Needs Owner review' })).toBeInTheDocument();
    expect(screen.getByText(/Do not process the card payment again/)).toBeInTheDocument();
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
  });

  it('blocks a cart from a different bound session before creating an operation', async () => {
    const user = userEvent.setup();
    const view = renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    mocks.session = {
      id: '30000000-0000-4000-8000-000000000002',
      shopId,
      state: 'active',
      businessDate: '2026-10-11',
    };
    view.rerender(
      <MemoryRouter>
        <WorkerSalePage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/This sale has not been recorded/)).toBeInTheDocument();
    const cash = screen.getByRole('button', { name: 'Cash' });
    const card = screen.getByRole('button', { name: 'Card' });
    expect(cash).toBeDisabled();
    expect(card).toBeDisabled();
    await user.click(cash);
    await user.click(card);
    expect(screen.getByRole('heading', { name: 'New sale' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Cash' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Card' })).not.toBeInTheDocument();
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
  });

  it('records an online full-credit sale only after current eligibility is checked', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    const search = screen.getByRole('searchbox', { name: 'Search customers by name or phone' });
    await user.type(search, 'Thandi');
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    expect(await screen.findByText('Available credit')).toBeInTheDocument();
    expect(screen.getAllByText('R100.00')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Review credit sale' }));
    await user.click(screen.getByRole('button', { name: "Record R58.40 on Thandi's credit" }));
    expect(
      await screen.findByRole('heading', { name: 'Credit sale recorded' }),
    ).toBeInTheDocument();
    expect(mocks.readWorkerCreditPosition).toHaveBeenCalledTimes(2);
    expect(mocks.prepareWorkerCreditSale).toHaveBeenCalledTimes(1);
    expect(mocks.recordWorkerCreditSale).toHaveBeenCalledTimes(1);
    const submission = (
      mocks.recordWorkerCreditSale.mock.calls[0]![0] as { submission: CreditSaleSubmission }
    ).submission;
    expect(submission.payload.payments).toEqual([
      { paymentId: expect.any(String), method: 'credit', amountCents: '5840' },
    ]);
    expect(screen.queryByText(/national|identity|ID number/i)).not.toBeInTheDocument();
  });

  it('shows Resolve immediately after a post-reservation send gate failure', async () => {
    const user = userEvent.setup();
    const pointer: CreditRecoveryPointer = {
      kind: 'operation',
      id: '90000000-0000-4000-8000-000000000901',
    };
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.recordWorkerCreditSale.mockResolvedValueOnce({
      kind: 'not_saved',
      message: 'Shop access changed. This credit sale was not sent. Resolve it before continuing.',
      retrySameSale: false,
    });
    mocks.resolveWorkerCreditSale.mockResolvedValueOnce({
      kind: 'credit_not_recorded',
      message: 'This credit sale was not recorded. You can start a new sale.',
    });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    await user.click(screen.getByRole('button', { name: 'Review credit sale' }));
    await user.click(screen.getByRole('button', { name: "Record R58.40 on Thandi's credit" }));

    expect(
      await screen.findByText(
        'Shop access changed. This credit sale was not sent. Resolve it before continuing.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolve sale' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Cash' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Card' })).not.toBeInTheDocument();
    expect(mocks.recordWorkerCreditSale).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Resolve sale' }));
    expect(mocks.resolveWorkerCreditSale).toHaveBeenCalledWith(mocks.account, pointer);
    expect(
      await screen.findByRole('heading', { name: 'Credit sale not recorded' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New sale' })).toBeEnabled();
    expect(mocks.recordWorkerCreditSale).toHaveBeenCalledTimes(1);
    expect(mocks.resolveWorkerCreditSale).toHaveBeenCalledWith(mocks.account, pointer);
  });

  it('keeps Resolve available when account authority changes after reservation', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.recordWorkerCreditSale.mockResolvedValueOnce({
      kind: 'account_changed',
      message:
        'Account changed before this credit sale could be confirmed. Return to the original account to check this sale.',
    });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    await user.click(screen.getByRole('button', { name: 'Review credit sale' }));
    await user.click(screen.getByRole('button', { name: "Record R58.40 on Thandi's credit" }));

    expect(await screen.findByRole('button', { name: 'Resolve sale' })).toBeEnabled();
    expect(
      screen.getByText(/Return to the original account to check this sale/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/saved|recorded|completed/iu)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cash' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Card' })).not.toBeInTheDocument();
  });

  it('shows same-page recovery when another tab wins the credit claim race', async () => {
    const user = userEvent.setup();
    const pointer: CreditRecoveryPointer = {
      kind: 'reservation_request',
      id: '90000000-0000-4000-8000-000000000096',
    };
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.prepareWorkerCreditSale.mockRejectedValueOnce(
      new CreditRecoveryClaimConflictError(pointer),
    );
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    await user.click(screen.getByRole('button', { name: 'Review credit sale' }));
    await user.click(screen.getByRole('button', { name: "Record R58.40 on Thandi's credit" }));

    expect(await screen.findByRole('button', { name: 'Resolve sale' })).toBeEnabled();
    expect(
      screen.getByText('Another credit sale is already being checked on this account.'),
    ).toBeInTheDocument();
    expect(mocks.recordWorkerCreditSale).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Cash' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Card' })).not.toBeInTheDocument();
  });

  it('checks durable recovery before opening cash or card when tab notifications are absent', async () => {
    const user = userEvent.setup();
    const pointer: CreditRecoveryPointer = {
      kind: 'operation',
      id: '90000000-0000-4000-8000-000000000097',
    };
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));

    // Simulates a durable claim created in another tab without a BroadcastChannel event.
    mocks.readPendingCreditSale.mockResolvedValue(pointer);
    await user.click(screen.getByRole('button', { name: 'Cash' }));

    expect(mocks.processPendingCreditFences).toHaveBeenCalledWith(mocks.account);
    expect(await screen.findByRole('button', { name: 'Resolve sale' })).toBeEnabled();
    expect(screen.queryByRole('heading', { name: 'Cash' })).not.toBeInTheDocument();
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
  });

  it('supports an exact cash-plus-credit split and calculates change on the cash portion', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.readWorkerCreditPosition.mockResolvedValue(
      creditPosition({ availableHeadroomCents: '3000' }),
    );
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    const creditAmount = await screen.findByRole('textbox', { name: 'Use credit' });
    expect(creditAmount).toHaveValue('30.00');
    await user.clear(creditAmount);
    await user.type(creditAmount, '20.00');
    expect(screen.getByText('Cash due')).toBeInTheDocument();
    expect(screen.getByText('R38.40')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Customer gives for cash' }), '50.00');
    expect(screen.getByText('R11.60')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Review credit sale' }));
    await user.click(screen.getByRole('button', { name: "Record R20.00 on Thandi's credit" }));
    expect(
      await screen.findByRole('heading', { name: 'Credit sale recorded' }),
    ).toBeInTheDocument();
    const submission = (
      mocks.recordWorkerCreditSale.mock.calls[0]![0] as { submission: CreditSaleSubmission }
    ).submission;
    expect(submission.payload.payments).toEqual([
      { paymentId: expect.any(String), method: 'cash', amountCents: '3840' },
      { paymentId: expect.any(String), method: 'credit', amountCents: '2000' },
    ]);
    expect(
      submission.payload.payments.reduce((sum, payment) => sum + BigInt(payment.amountCents), 0n),
    ).toBe(5840n);
  });

  it('ignores and clears hidden tender state after changing a split to full credit', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.readWorkerCreditPosition.mockResolvedValue(
      creditPosition({ availableHeadroomCents: '5840' }),
    );
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));

    const creditAmount = await screen.findByRole('textbox', { name: 'Use credit' });
    await user.clear(creditAmount);
    await user.type(creditAmount, '20.00');
    const tender = await screen.findByRole('textbox', { name: 'Customer gives for cash' });
    await user.type(tender, 'bad amount');
    expect(screen.getByRole('button', { name: 'Review credit sale' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a rand amount with up to two decimal places.',
    );

    await user.clear(creditAmount);
    await user.type(creditAmount, '58.40');
    expect(
      screen.queryByRole('textbox', { name: 'Customer gives for cash' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Enter a rand amount with up to two decimal places.'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review credit sale' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Review credit sale' }));
    expect(screen.getByRole('heading', { name: 'Review credit sale' })).toBeInTheDocument();
  });

  it('shows malformed credit position data as unavailable before money is rendered', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.readWorkerCreditPosition.mockRejectedValue(new Error('Credit could not be checked.'));
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));

    expect(
      await screen.findByText(
        'Credit could not be checked. Try again when the connection is stable.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Available credit')).not.toBeInTheDocument();
    expect(screen.queryByText('NaN')).not.toBeInTheDocument();
  });

  it('releases terminal Owner review and allows an unrelated new sale', async () => {
    const user = userEvent.setup();
    const operationId = '90000000-0000-4000-8000-000000000097';
    const pointer: CreditRecoveryPointer = { kind: 'operation', id: operationId };
    let activePointer: CreditRecoveryPointer | null = pointer;
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.readPendingCreditSale.mockImplementation(async () => activePointer);
    mocks.readWorkerCreditSaleStatus.mockImplementationOnce(async () => {
      activePointer = null;
      return {
        kind: 'needs_owner_review',
        message: 'This credit sale needs Owner review. Do not enter it again.',
      };
    });
    renderSale();

    expect(await screen.findByRole('heading', { name: 'Needs Owner review' })).toBeInTheDocument();
    expect(
      screen.getByText('This credit sale needs Owner review. Do not enter it again.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Retry this same credit sale' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New sale' }));
    expect(await screen.findByText('Choose a product to start.')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    expect(screen.getByRole('button', { name: 'Cash' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Card' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Credit' })).toBeEnabled();
  });

  it('restores accepted credit copy after reload with an empty draft', async () => {
    const operationId = '90000000-0000-4000-8000-000000000092';
    const pointer: CreditRecoveryPointer = { kind: 'operation', id: operationId };
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    let activePointer: CreditRecoveryPointer | null = pointer;
    mocks.readPendingCreditSale.mockImplementation(async () => activePointer);
    mocks.readWorkerCreditSaleStatus.mockImplementationOnce(async () => {
      activePointer = null;
      return { kind: 'accepted' };
    });

    renderSale();

    expect(
      await screen.findByRole('heading', { name: 'Credit sale recorded' }),
    ).toBeInTheDocument();
    expect(mocks.readWorkerCreditSaleStatus).toHaveBeenCalledWith(mocks.account, pointer);
    expect(screen.getByRole('button', { name: 'New sale' })).toBeEnabled();
  });

  it('keeps a reloaded null-status pointer blocked until safe resolution succeeds', async () => {
    const user = userEvent.setup();
    const operationId = '90000000-0000-4000-8000-000000000096';
    const pointer: CreditRecoveryPointer = { kind: 'operation', id: operationId };
    let activePointer: CreditRecoveryPointer | null = pointer;
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.readPendingCreditSale.mockImplementation(async () => activePointer);
    mocks.readWorkerCreditSaleStatus.mockResolvedValue(null);
    mocks.resolveWorkerCreditSale.mockImplementationOnce(async () => {
      activePointer = null;
      return {
        kind: 'credit_not_recorded',
        message: 'This credit sale was not recorded. You can start a new sale.',
      };
    });
    renderSale();

    expect(
      await screen.findByRole('heading', { name: 'Checking credit sale status' }),
    ).toBeInTheDocument();
    expect(mocks.readWorkerCreditSaleStatus).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText(
        "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolve sale' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Cash' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Card' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Resolve sale' }));
    expect(
      await screen.findByRole('heading', { name: 'Credit sale not recorded' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New sale' })).toBeEnabled();
    expect(mocks.resolveWorkerCreditSale).toHaveBeenCalledWith(mocks.account, pointer);
  });

  it('shows neutral missing-claim guidance without offering Resolve or pending-sale copy', async () => {
    const pointer: CreditRecoveryPointer = {
      kind: 'operation',
      id: '90000000-0000-4000-8000-000000000098',
    };
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.readPendingCreditSale.mockResolvedValue(pointer);
    mocks.readWorkerCreditSaleStatus.mockResolvedValue({
      kind: 'credit_recovery_unavailable',
      message:
        'This credit sale can no longer be recovered from this screen. Return to the active credit sale or ask the Owner to check it.',
    });
    renderSale();

    expect(
      await screen.findByRole('heading', { name: 'Credit sale needs checking' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'This credit sale can no longer be recovered from this screen. Return to the active credit sale or ask the Owner to check it.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve sale' })).not.toBeInTheDocument();
    expect(
      screen.queryByText('Another credit sale is already being checked on this account.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New sale' })).not.toBeInTheDocument();
  });

  it('isolates unresolved recovery across a shared-tablet account switch and resumes Actor A', async () => {
    const user = userEvent.setup();
    const actorA = '20000000-0000-4000-8000-000000000001';
    const requestId = '90000000-0000-4000-8000-000000000095';
    const pointer: CreditRecoveryPointer = { kind: 'reservation_request', id: requestId };
    let activePointer: CreditRecoveryPointer | null = pointer;
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.readPendingCreditSale.mockImplementation(async (_shop, actor) =>
      actor === actorA ? activePointer : null,
    );
    mocks.readWorkerCreditSaleStatus
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async () => {
        activePointer = null;
        return {
          kind: 'needs_owner_review',
          message: 'This credit sale needs Owner review. Do not enter it again.',
        };
      });
    const view = renderSale();
    expect(await screen.findByRole('button', { name: 'Resolve sale' })).toBeEnabled();

    mocks.account = {
      ...mocks.account,
      userId: '20000000-0000-4000-8000-000000000002',
      membershipId: '40000000-0000-4000-8000-000000000002',
      authGeneration: 2,
    };
    view.rerender(
      <MemoryRouter>
        <WorkerSalePage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Choose a product to start.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve sale' })).not.toBeInTheDocument();
    expect(
      screen.queryByText('This credit sale needs Owner review. Do not enter it again.'),
    ).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    expect(screen.getByRole('button', { name: 'Cash' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Card' })).toBeEnabled();
    expect(mocks.resolveWorkerCreditSale).not.toHaveBeenCalled();

    mocks.account = {
      ...mocks.account,
      userId: actorA,
      membershipId: '40000000-0000-4000-8000-000000000001',
      authGeneration: 1,
    };
    view.rerender(
      <MemoryRouter>
        <WorkerSalePage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Needs Owner review' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New sale' })).toBeEnabled();
    expect(mocks.readWorkerCreditSaleStatus).toHaveBeenCalledWith(mocks.account, pointer);
  });

  it('retries an uncertain credit result with the same operation and payload', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.recordWorkerCreditSale
      .mockResolvedValueOnce({
        kind: 'credit_status_unknown',
        message:
          'AVYL could not confirm whether this credit sale was recorded. Do not enter it again.',
        retrySameSale: true,
      })
      .mockResolvedValueOnce({ kind: 'accepted' });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    await user.click(screen.getByRole('button', { name: 'Review credit sale' }));
    await user.click(screen.getByRole('button', { name: "Record R58.40 on Thandi's credit" }));
    const firstCall = mocks.recordWorkerCreditSale.mock.calls[0]![0] as {
      submission: CreditSaleSubmission & { envelope: { operationId: string } };
    };
    expect(
      await screen.findByRole('heading', { name: 'Checking credit sale status' }),
    ).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Retry this same credit sale' });
    expect(retry).toBeEnabled();
    await user.click(retry);
    expect(mocks.recordWorkerCreditSale).toHaveBeenCalledTimes(2);
    const retried = mocks.recordWorkerCreditSale.mock.calls[1]![0] as {
      submission: CreditSaleSubmission & { envelope: { operationId: string } };
    };
    expect(retried.submission).toEqual(firstCall.submission);
    expect(
      await screen.findByRole('heading', { name: 'Credit sale recorded' }),
    ).toBeInTheDocument();
  });

  it('creates exactly one credit operation after a rapid double confirmation', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    await user.click(screen.getByRole('button', { name: 'Review credit sale' }));
    const confirm = screen.getByRole('button', { name: "Record R58.40 on Thandi's credit" });
    await user.dblClick(confirm);
    expect(mocks.prepareWorkerCreditSale).toHaveBeenCalledTimes(1);
    expect(mocks.recordWorkerCreditSale).toHaveBeenCalledTimes(1);
  });

  it('rechecks the available limit immediately before preparing a credit sale', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.readWorkerCreditPosition
      .mockResolvedValueOnce(creditPosition())
      .mockResolvedValueOnce(creditPosition({ availableHeadroomCents: '5000' }));
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    await user.click(screen.getByRole('button', { name: 'Review credit sale' }));
    await user.click(screen.getByRole('button', { name: "Record R58.40 on Thandi's credit" }));
    expect(
      await screen.findByText('Available credit changed. Review the amount before continuing.'),
    ).toBeInTheDocument();
    expect(mocks.prepareWorkerCreditSale).not.toHaveBeenCalled();
    expect(mocks.recordWorkerCreditSale).not.toHaveBeenCalled();
  }, 15_000);

  it('blocks credit while offline and does not search, check, or submit a customer sale', async () => {
    const user = userEvent.setup();
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    expect(screen.getByRole('button', { name: 'Credit' })).toBeDisabled();
    expect(
      screen.getByText('Credit needs an internet connection. Cash and card are still available.'),
    ).toBeInTheDocument();
    expect(mocks.searchWorkerCreditCustomers).not.toHaveBeenCalled();
    expect(mocks.readWorkerCreditPosition).not.toHaveBeenCalled();
    expect(mocks.recordWorkerCreditSale).not.toHaveBeenCalled();
  }, 15_000);

  it('keeps a banned customer unavailable for credit and never submits', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.readWorkerCreditPosition.mockResolvedValue(
      creditPosition({
        eligible: false,
        eligibilityReason: 'credit_ban_active',
        banActive: true,
        banUntilExclusive: '2026-11-02',
        availableHeadroomCents: '0',
      }),
    );
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    expect(
      await screen.findByText(/Credit is temporarily unavailable for this customer\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review credit sale' })).not.toBeInTheDocument();
    expect(mocks.recordWorkerCreditSale).not.toHaveBeenCalled();
  }, 15_000);

  it('hides Actor A credit context immediately and ignores a late eligibility response after account switch', async () => {
    const user = userEvent.setup();
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    let resolvePosition!: (value: ReturnType<typeof creditPosition>) => void;
    mocks.readWorkerCreditPosition.mockImplementationOnce(
      () => new Promise((resolve) => (resolvePosition = resolve)),
    );
    const view = renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Credit' }));
    await user.type(
      screen.getByRole('searchbox', { name: 'Search customers by name or phone' }),
      'Thandi',
    );
    await user.click(await screen.findByRole('button', { name: /Select Thandi Mokoena/ }));
    expect(mocks.readWorkerCreditPosition).toHaveBeenCalledTimes(1);

    mocks.account = {
      ...mocks.account,
      userId: '20000000-0000-4000-8000-000000000002',
      membershipId: '40000000-0000-4000-8000-000000000002',
      authGeneration: 2,
    };
    view.rerender(
      <MemoryRouter>
        <WorkerSalePage />
      </MemoryRouter>,
    );
    resolvePosition(creditPosition());
    await Promise.resolve();
    expect(screen.queryByText('Thandi Mokoena')).not.toBeInTheDocument();
    expect(screen.queryByText('Available credit')).not.toBeInTheDocument();
  }, 15_000);

  it('recovers a prepared submission from the module draft store if React state is replaced', () => {
    const key = saleDraftKey(shopId, '20000000-0000-4000-8000-000000000001');
    const cart = [
      {
        productId,
        name: 'Paraffin',
        unitCode: 'litre' as const,
        unitMaxDecimals: 3,
        priceId,
        unitPriceCents: '5840',
        quantityThousandths: '1000',
      },
    ];
    const originalDraft = {
      cart,
      sessionId: '30000000-0000-4000-8000-000000000001',
      step: 'card_approval' as const,
      submission: null,
      recordResult: null,
      paymentMethod: 'card' as const,
    };
    let nextId = 0;
    const submission = createSaleSubmission(cart, 'card', {
      cardTerminalApproved: true,
      createId: () => `70000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`,
    });

    // React still holds the pre-submit state when the prepared identity is written.
    const prepared = writePreparedSaleSubmission(key, originalDraft, submission);
    const staleReactState = originalDraft;
    const recoveredAfterNavigation = readSaleDraft(key);

    expect(staleReactState.submission).toBeNull();
    expect(recoveredAfterNavigation).toBe(prepared);
    expect(recoveredAfterNavigation.sessionId).toBe(originalDraft.sessionId);
    expect(recoveredAfterNavigation.submission).toBe(submission);
    expect(recoveredAfterNavigation.submission).toEqual(submission);
    expect(recoveredAfterNavigation.submission?.operationId).toBe(submission.operationId);
    expect(recoveredAfterNavigation.submission?.clientCreatedAt).toBe(submission.clientCreatedAt);
    expect(recoveredAfterNavigation.submission?.payload).toEqual(submission.payload);
    expect(recoveredAfterNavigation.paymentMethod).toBe('card');
    expect(recoveredAfterNavigation.submission?.payload.payments[0]).toMatchObject({
      method: 'card',
      terminalApproved: true,
    });
  });

  it('keeps a 100-line cart renderable and refuses an additional line', async () => {
    const lineIds = Array.from(
      { length: 100 },
      (_, index) => `70000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    );
    const cart = lineIds.map((id, index) => ({
      productId: id,
      name: `Cart item ${index + 1}`,
      unitCode: 'litre' as const,
      unitMaxDecimals: 3,
      priceId,
      unitPriceCents: '5840',
      quantityThousandths: '1000',
    }));
    writeSaleDraft(saleDraftKey(shopId, '20000000-0000-4000-8000-000000000001'), {
      cart,
      sessionId: '30000000-0000-4000-8000-000000000001',
      step: 'cart',
      submission: null,
      recordResult: null,
      paymentMethod: null,
    });
    const user = userEvent.setup();
    renderSale();
    await user.click(
      await screen.findByRole('button', { name: /Add Paraffin/ }, { timeout: 15000 }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Cart is full.');
    expect(screen.getByText('100 items')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cash' })).toBeDisabled();
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
  }, 30_000);

  it('shows a terminal Owner-review result without offering another sale attempt', async () => {
    const user = userEvent.setup();
    mocks.recordWorkerSale.mockResolvedValueOnce({ kind: 'needs_owner_review' });
    renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Cash' }));
    await user.click(screen.getByRole('button', { name: 'Record cash sale' }));
    expect(await screen.findByRole('heading', { name: 'Needs Owner review' })).toBeInTheDocument();
    expect(
      screen.getByText('Do not enter this sale again. Ask the Owner to review it.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Try saving/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New sale' })).not.toBeInTheDocument();
  });

  it('does not allow sale entry when the session is CLOSING or online authority is stale', async () => {
    mocks.session = {
      id: '30000000-0000-4000-8000-000000000001',
      shopId,
      state: 'closing',
      businessDate: '2026-10-11',
    };
    const { unmount } = renderSale();
    expect(
      await screen.findByText('Sales are paused while the shop is closing.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add Paraffin/ })).toBeDisabled();
    unmount();

    mocks.session = {
      id: '30000000-0000-4000-8000-000000000001',
      shopId,
      state: 'active',
      businessDate: '2026-10-11',
    };
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = true;
    renderSale();
    expect(await screen.findByText(/Shop status could not be confirmed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add Paraffin/ })).toBeDisabled();
  });

  it('blocks card recording if the session closes after terminal approval', async () => {
    const user = userEvent.setup();
    const view = renderSale();
    await user.click(await screen.findByRole('button', { name: /Add Paraffin/ }));
    await user.click(screen.getByRole('button', { name: 'Card' }));
    await user.click(screen.getByRole('button', { name: 'Payment approved' }));
    mocks.session = {
      id: '30000000-0000-4000-8000-000000000001',
      shopId,
      state: 'closing',
      businessDate: '2026-10-11',
    };
    view.rerender(
      <MemoryRouter>
        <WorkerSalePage />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole('heading', { name: 'Card approved, sale not recorded' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/The card machine showed Approved, but the shop is not open for sales/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record card sale' })).not.toBeInTheDocument();
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
  });
});
