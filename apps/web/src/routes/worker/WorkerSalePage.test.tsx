import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkerSalePage from './WorkerSalePage';
import {
  clearSaleDraft,
  readSaleDraft,
  saleDraftKey,
  writePreparedSaleSubmission,
  writeSaleDraft,
} from '../../features/sales/sale-draft-store';
import { createSaleSubmission } from '../../features/sales/sale-domain';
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
      where: () => ({ equals: () => ({ toArray: async () => mocks.products }) }),
    },
  },
}));

vi.mock('../../offline/projection-coordinator', () => ({
  loadWorkerOperationalProjection: async () => ({
    inventory: { quantitiesThousandths: { '20000000-0000-4000-8000-000000000001': '1000' } },
  }),
}));

vi.mock('../../features/sales/sale-client', () => ({
  readWorkerSaleStatus: (...args: unknown[]) => mocks.readWorkerSaleStatus(...args),
  recordWorkerSale: (...args: unknown[]) => mocks.recordWorkerSale(...args),
}));

vi.mock('../../features/sales/credit-client', () => ({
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

describe('Worker cash/card sale flow', () => {
  beforeEach(() => {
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
    mocks.products = [catalogueProduct()];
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
    expect(await screen.findByRole('button', { name: /Add Paraffin/ })).toBeEnabled();
    expect(screen.queryByText('Inactive')).not.toBeInTheDocument();
    expect(screen.queryByText('Airtime')).not.toBeInTheDocument();
    expect(screen.queryByText('Other shop')).not.toBeInTheDocument();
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
    expect(
      screen.queryByRole('button', { name: 'Try saving this same sale' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New sale' })).not.toBeInTheDocument();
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
    await user.click(await screen.findByRole('button', { name: 'Try saving this same sale' }));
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
    await user.click(await screen.findByRole('button', { name: 'Try saving this same sale' }));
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
    expect(await screen.findByRole('heading', { name: 'Needs Owner review' })).toBeInTheDocument();
    expect(
      screen.getByText(
        /The card machine showed Approved, but AVYL could not safely save this sale/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record card sale' })).not.toBeInTheDocument();
    expect(mocks.recordWorkerSale).not.toHaveBeenCalled();
  });
});
