import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OwnerDigitalSalePolicyControls } from './OwnerPages';

const mocks = vi.hoisted(() => ({
  policy: { enabled: false, ceilingCents: null as string | null, version: 0 },
  readOwnerDigitalSalePolicy: vi.fn(),
  saveOwnerDigitalSalePolicy: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      membershipId: '40000000-0000-4000-8000-000000000001',
      role: 'owner',
      deviceId: '50000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-11T08:00:00.000Z',
      authGeneration: 1,
    },
  }),
}));

vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));

vi.mock('../../features/owner/digital-sale-policy-client', () => ({
  readOwnerDigitalSalePolicy: (...args: unknown[]) => mocks.readOwnerDigitalSalePolicy(...args),
  saveOwnerDigitalSalePolicy: (...args: unknown[]) => mocks.saveOwnerDigitalSalePolicy(...args),
}));

describe('Owner digital sale policy controls', () => {
  beforeEach(() => {
    mocks.policy = { enabled: false, ceilingCents: null, version: 0 };
    mocks.readOwnerDigitalSalePolicy.mockImplementation(async () => mocks.policy);
    mocks.saveOwnerDigitalSalePolicy.mockImplementation(async (_client, input) => {
      mocks.policy = {
        enabled: input.enabled,
        ceilingCents: input.ceilingRands === '100.00' ? '10000' : '5000',
        version: mocks.policy.version + 1,
      };
    });
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('requires an explicit Owner value before enabling and confirms consequences', async () => {
    const user = userEvent.setup();
    render(<OwnerDigitalSalePolicyControls />);
    expect(await screen.findByText('Disabled')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Maximum value per sale (R)'), '100.00');
    await user.click(screen.getByRole('button', { name: 'Set ceiling and enable' }));
    await waitFor(() =>
      expect(mocks.saveOwnerDigitalSalePolicy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ enabled: true, ceilingRands: '100.00', expectedVersion: 0 }),
      ),
    );
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining('LUNA will not fulfil airtime or electricity'),
    );
    expect(await screen.findByText('Active')).toBeInTheDocument();
    // The policy state reads as label/value rows: the saved maximum is shown beside its label.
    const maximumRow = screen.getByText('Current maximum').closest('.luna-fp-row');
    await waitFor(() => expect(maximumRow).toHaveTextContent(/Current maximum\s*R100\.00/u));
  });

  it('lets the Owner disable an enabled policy after displaying consequences', async () => {
    mocks.policy = { enabled: true, ceilingCents: '5000', version: 3 };
    const user = userEvent.setup();
    render(<OwnerDigitalSalePolicyControls />);
    expect(await screen.findByText('Active')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Disable digital sales' }));
    await waitFor(() =>
      expect(mocks.saveOwnerDigitalSalePolicy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ enabled: false, ceilingRands: '50.00', expectedVersion: 3 }),
      ),
    );
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining('New digital sale submissions will be rejected'),
    );
  });
});
