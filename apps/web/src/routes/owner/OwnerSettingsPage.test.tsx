import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';

const shopId = '10000000-0000-4000-8000-000000000001';
const mocks = vi.hoisted(() => ({
  serverName: 'Thandi Corner Shop',
  applyConfirmedShopName: vi.fn(),
  rename: vi.fn(),
  rpc: vi.fn(),
  invoke: vi.fn(),
  readFails: false,
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: { shopId, authGeneration: 2, role: 'owner', shopName: 'Thandi Corner Shop' },
    applyConfirmedShopName: mocks.applyConfirmedShopName,
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      from: (table: string) => ({
        select: () => ({
          eq: (_column: string, id: string) => ({
            single: async () =>
              mocks.readFails || table !== 'shops' || id !== shopId
                ? { data: null, error: { code: 'PGRST116' } }
                : { data: { name: mocks.serverName }, error: null },
          }),
        }),
      }),
      rpc: (name: string, args: Record<string, unknown>) =>
        name === 'luna_owner_rename_shop_v1' ? mocks.rename(args) : mocks.rpc(name, args),
      functions: { invoke: mocks.invoke },
    },
  }),
}));

import OwnerSettingsPage, { ShopNameSettings } from './OwnerSettingsPage';
import OwnerWorkersPage from './OwnerWorkersPage';
import { normaliseShopName, validateShopName } from './shop-name';

function Location() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname}</p>;
}

function renderSettings(path = '/owner/settings') {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/owner/settings" element={<OwnerSettingsPage />}>
            <Route index element={<Navigate to="shop" replace />} />
            <Route path="shop" element={<ShopNameSettings />} />
            <Route path="workers" element={<OwnerWorkersPage />} />
          </Route>
          <Route
            path="/owner/workers"
            element={<Navigate to="/owner/settings/workers" replace />}
          />
        </Routes>
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.serverName = 'Thandi Corner Shop';
  mocks.readFails = false;
  mocks.rename.mockImplementation(async (args: { p_name: string; p_expected_name: string }) => {
    if (args.p_expected_name !== mocks.serverName)
      return {
        data: { ok: false, reason: 'stale', shopId, shopName: mocks.serverName },
        error: null,
      };
    mocks.serverName = args.p_name;
    return { data: { ok: true, shopId, shopName: args.p_name, changed: true }, error: null };
  });
  mocks.rpc.mockImplementation(async (name: string) =>
    name === 'luna_owner_worker_directory_v1'
      ? {
          data: {
            workers: [
              {
                membershipId: 'm1',
                email: 'sipho@example.test',
                displayName: 'Sipho',
                status: 'active',
                createdAt: '2026-11-12T08:00:00Z',
              },
            ],
            invitations: [
              {
                invitationId: 'i1',
                email: 'lerato@example.test',
                status: 'pending',
                deliveryStatus: 'sent',
                expiresAt: '2026-11-20T08:00:00Z',
              },
            ],
          },
          error: null,
        }
      : { data: { ok: true }, error: null },
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Owner Settings', () => {
  it('opens on Shop name with section navigation for Shop name and Workers', async () => {
    renderSettings();
    expect(await screen.findByText('Thandi Corner Shop')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/owner/settings/shop');
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(
      screen.getByText('Manage your shop and the people who have access to LUNA.'),
    ).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    const links = within(nav).getAllByRole('link');
    expect(
      links.map((link) => [link.getAttribute('aria-label'), link.getAttribute('href')]),
    ).toEqual([
      ['Shop name', '/owner/settings/shop'],
      ['Workers', '/owner/settings/workers'],
    ]);
    expect(links[0]).toHaveAttribute('aria-current', 'page');
    expect(links[0]).toHaveAccessibleDescription(
      'The name shown on LUNA screens for you and your Workers.',
    );
  });

  it('shows the shop name read from the server, not the cached account copy', async () => {
    mocks.serverName = 'Name On Server';
    renderSettings();
    expect(await screen.findByText('Name On Server')).toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.applyConfirmedShopName).toHaveBeenCalledWith(shopId, 'Name On Server'),
    );
  });

  it('renames the shop through the Owner operation and shows the saved name everywhere', async () => {
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit shop name' }));
    const field = screen.getByRole('textbox', { name: 'Shop name' });
    expect(field).toHaveValue('Thandi Corner Shop');
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: '  Thandi   Spaza  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Shop name saved.')).toBeInTheDocument();
    expect(mocks.rename).toHaveBeenCalledOnce();
    expect(mocks.rename).toHaveBeenCalledWith({
      p_shop_id: shopId,
      p_name: 'Thandi Spaza',
      p_expected_name: 'Thandi Corner Shop',
    });
    expect(screen.getByText('Thandi Spaza')).toBeInTheDocument();
    expect(mocks.applyConfirmedShopName).toHaveBeenLastCalledWith(shopId, 'Thandi Spaza');
    expect(screen.getByRole('button', { name: 'Edit shop name' })).toHaveFocus();
  });

  it('cancels without saving and keeps the confirmed name', async () => {
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit shop name' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Shop name' }), {
      target: { value: 'Discarded' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.rename).not.toHaveBeenCalled();
    expect(screen.getByText('Thandi Corner Shop')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit shop name' })).toHaveFocus();
  });

  it('validates before saving and does not call the server for an unchanged name', async () => {
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit shop name' }));
    const field = screen.getByRole('textbox', { name: 'Shop name' });
    fireEvent.change(field, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByText('Enter your shop name.')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(field, { target: { value: 'x'.repeat(121) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByText('Use 120 characters or fewer.')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: ' Thandi Corner Shop ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(mocks.rename).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Edit shop name' })).toBeInTheDocument();
  });

  it('reports a rename made elsewhere and saves only after the Owner tries again', async () => {
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit shop name' }));
    mocks.serverName = 'Changed Elsewhere';
    fireEvent.change(screen.getByRole('textbox', { name: 'Shop name' }), {
      target: { value: 'My Name' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The shop name was changed to “Changed Elsewhere” while you were editing.',
    );
    expect(screen.getByRole('textbox', { name: 'Shop name' })).toHaveValue('My Name');
    expect(mocks.serverName).toBe('Changed Elsewhere');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Shop name saved.')).toBeInTheDocument();
    expect(mocks.serverName).toBe('My Name');
  });

  it.each([
    [{ code: '42501', message: 'not_authorized' }, 'Only the shop Owner can change the shop name.'],
    [{ code: '22023', message: 'invalid_shop_name' }, 'LUNA couldn’t accept that name.'],
    [{ code: 'PGRST000', message: 'Failed to fetch' }, 'Your shop name hasn’t changed.'],
  ])('keeps the confirmed name when the server refuses (%o)', async (error, copy) => {
    mocks.rename.mockResolvedValueOnce({ data: null, error });
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit shop name' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Shop name' }), {
      target: { value: 'Refused Name' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(copy);
    expect(mocks.applyConfirmedShopName).not.toHaveBeenCalledWith(shopId, 'Refused Name');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Thandi Corner Shop')).toBeInTheDocument();
  });

  it('sends one rename for a double submit', async () => {
    let release: () => void = () => undefined;
    mocks.rename.mockImplementationOnce(
      (args: { p_name: string }) =>
        new Promise((resolve) => {
          release = () => {
            mocks.serverName = args.p_name;
            resolve({
              data: { ok: true, shopId, shopName: args.p_name, changed: true },
              error: null,
            });
          };
        }),
    );
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit shop name' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Shop name' }), {
      target: { value: 'Once Only' },
    });
    const form = screen.getByRole('textbox', { name: 'Shop name' }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    release();
    expect(await screen.findByText('Shop name saved.')).toBeInTheDocument();
    expect(mocks.rename).toHaveBeenCalledOnce();
  });

  it('offers a retry when the shop name cannot be loaded', async () => {
    mocks.readFails = true;
    renderSettings();
    expect(await screen.findByRole('alert', {}, { timeout: 5000 })).toHaveTextContent(
      'Your shop name couldn’t be loaded.',
    );
    expect(screen.queryByRole('button', { name: 'Edit shop name' })).not.toBeInTheDocument();
    mocks.readFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Thandi Corner Shop')).toBeInTheDocument();
  });

  it('shows the existing Worker management under Settings → Workers', async () => {
    renderSettings();
    await screen.findByText('Thandi Corner Shop');
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('link', {
        name: 'Workers',
      }),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('/owner/settings/workers');
    expect(await screen.findByText('Sipho')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Workers' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Invite a Worker' })).toBeInTheDocument();
    expect(screen.getByText('lerato@example.test')).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('luna_owner_worker_directory_v1', { p_shop_id: shopId });

    fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith('luna_owner_revoke_worker_v1', {
        p_shop_id: shopId,
        p_membership_id: 'm1',
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel invite' }));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith('luna_owner_cancel_worker_invitation_v1', {
        p_invitation_id: 'i1',
      }),
    );
  });

  it('invites a Worker from Settings using the existing invitation operation', async () => {
    mocks.rpc.mockImplementation(async (name: string) =>
      name === 'luna_owner_create_worker_invitation_v1'
        ? { data: { invitationId: 'i2', deliveryStatus: 'not_sent', replayed: false }, error: null }
        : { data: { workers: [], invitations: [] }, error: null },
    );
    mocks.invoke.mockResolvedValue({ data: { deliveryStatus: 'sent' }, error: null });
    renderSettings('/owner/settings/workers');
    fireEvent.change(await screen.findByLabelText('Email address'), {
      target: { value: 'new.worker@example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Invite Worker' }));
    expect(
      await screen.findByText('A secure invitation was sent to new.worker@example.test.'),
    ).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('luna_owner_create_worker_invitation_v1', {
      p_shop_id: shopId,
      p_email: 'new.worker@example.test',
    });
    expect(mocks.invoke).toHaveBeenCalledWith('deliver-worker-invitation', {
      body: { invitationId: 'i2', resend: false },
    });
  });

  it('sends the old Workers address to Settings → Workers', async () => {
    renderSettings('/owner/workers');
    expect(screen.getByTestId('location')).toHaveTextContent('/owner/settings/workers');
    expect(await screen.findByText('Sipho')).toBeInTheDocument();
  });
});

describe('shop name rules', () => {
  it('normalises like the server', () => {
    expect(normaliseShopName('  A \t  B\n C ')).toBe('A B C');
  });

  it('counts characters, not UTF-16 units', () => {
    expect(validateShopName('🛒'.repeat(120))).toBeNull();
    expect(validateShopName('🛒'.repeat(121))).toBe('Use 120 characters or fewer.');
  });

  it('rejects blank names and control characters', () => {
    expect(validateShopName('  ')).toBe('Enter your shop name.');
    expect(validateShopName('Bad\u0007Name')).toBe('Remove unsupported characters.');
    expect(validateShopName('Mama Joy’s Spaza & Café')).toBeNull();
  });
});
