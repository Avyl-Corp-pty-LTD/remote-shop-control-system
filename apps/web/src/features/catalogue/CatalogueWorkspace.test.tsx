import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localDatabase } from '../../data/local/database';
import { CatalogueWorkspace } from './CatalogueWorkspace';

const fixtures = vi.hoisted(() => ({
  access: { kind: 'owner_ready', membership: { shopId: 'catalogue-test-shop', role: 'owner' } } as {
    kind: string;
    membership?: { shopId: string; role: string };
    shopId?: string;
    role?: string;
  },
  account: { shopId: 'catalogue-test-shop', role: 'owner' } as {
    shopId: string;
    role: string;
  } | null,
  capabilities: {
    canViewOperationalProjection: true,
    canSync: true,
    canAccessOwnerOnlineRoutes: true,
    canUseCachedWorkerShell: false,
  } as {
    canViewOperationalProjection: boolean;
    canSync: boolean;
    canAccessOwnerOnlineRoutes: boolean;
    canUseCachedWorkerShell: boolean;
  },
  data: [] as Record<string, unknown>[],
  history: [] as Record<string, unknown>[],
  rpc: vi.fn(async (name?: string, args?: unknown) => {
    void name;
    void args;
    return { error: null as null | { message: string } };
  }),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    access: fixtures.access,
    account: fixtures.account,
    capabilities: fixtures.capabilities,
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      from: (table: string) => {
        const builder: Record<string, unknown> = {};
        builder.select = () => builder;
        builder.eq = () => builder;
        builder.order = () => Promise.resolve({ data: fixtures.history, error: null });
        builder.then = (resolve: (value: unknown) => unknown) =>
          Promise.resolve(
            resolve({
              data: table === 'shop_product_price_history' ? fixtures.history : fixtures.data,
              error: null,
            }),
          );
        return builder;
      },
      rpc: fixtures.rpc,
    },
  }),
}));

const products = [
  {
    product_id: 'fixed-1',
    shop_id: 'catalogue-test-shop',
    name: 'Paraffin',
    kind: 'physical',
    unit_code: 'litre',
    unit_max_decimals: 3,
    pricing_mode: 'fixed',
    is_active: true,
    price_id: 'price-1',
    price_cents: 1450,
    price_effective_from: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
  },
  {
    product_id: 'variable-1',
    shop_id: 'catalogue-test-shop',
    name: 'Airtime',
    kind: 'digital_service',
    unit_code: 'each',
    unit_max_decimals: 0,
    pricing_mode: 'entered_at_sale',
    is_active: true,
    price_id: null,
    price_cents: null,
    price_effective_from: null,
    updated_at: '2026-10-01T10:00:00Z',
  },
  {
    product_id: 'inactive-1',
    shop_id: 'catalogue-test-shop',
    name: 'Inactive item',
    kind: 'physical',
    unit_code: 'each',
    unit_max_decimals: 0,
    pricing_mode: 'fixed',
    is_active: false,
    price_id: 'price-2',
    price_cents: 100,
    price_effective_from: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
  },
];

describe('catalogue surfaces', () => {
  beforeEach(async () => {
    fixtures.access = {
      kind: 'owner_ready',
      membership: { shopId: 'catalogue-test-shop', role: 'owner' },
    };
    fixtures.account = { shopId: 'catalogue-test-shop', role: 'owner' };
    fixtures.capabilities = {
      canViewOperationalProjection: true,
      canSync: true,
      canAccessOwnerOnlineRoutes: true,
      canUseCachedWorkerShell: false,
    };
    fixtures.data = products;
    fixtures.history = [
      {
        id: 'price-1',
        price_cents: 1450,
        effective_from: '2026-10-01T10:00:00Z',
        superseded_at: null,
      },
    ];
    fixtures.rpc.mockReset();
    fixtures.rpc.mockResolvedValue({ error: null });
    await localDatabase.catalogueProducts.clear();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });
  afterEach(async () => {
    cleanup();
    await localDatabase.catalogueProducts.clear();
  });

  it('loads the owner catalogue, fixed and variable products, and price history', async () => {
    render(<CatalogueWorkspace owner />);
    expect(await screen.findByText('Paraffin')).toBeInTheDocument();
    expect(screen.getByText('R14.50')).toBeInTheDocument();
    expect(screen.getByText('Variable price')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Price history' })[0]!);
    expect(await screen.findByText(/R14.50/)).toBeInTheDocument();
  });

  it('creates fixed products with exact cents and rejects malformed price precision', async () => {
    render(<CatalogueWorkspace owner />);
    await screen.findByText('Paraffin');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tea' } });
    fireEvent.change(screen.getByLabelText('Price (rand)'), { target: { value: '2.999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('at most two decimal places');
    expect(fixtures.rpc).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Price (rand)'), { target: { value: '2.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    await waitFor(() =>
      expect(fixtures.rpc).toHaveBeenCalledWith(
        'create_product',
        expect.objectContaining({
          p_price_cents: '250',
          p_kind: 'physical',
          p_pricing_mode: 'fixed',
        }),
      ),
    );
  });

  it('supports variable digital product creation, rename, price change and activation controls', async () => {
    render(<CatalogueWorkspace owner />);
    await screen.findByText('Paraffin');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Voucher' } });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'digital_service' } });
    fireEvent.change(screen.getByLabelText('Pricing'), { target: { value: 'entered_at_sale' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    await waitFor(() =>
      expect(fixtures.rpc).toHaveBeenCalledWith(
        'create_product',
        expect.objectContaining({
          p_price_id: null,
          p_price_cents: null,
          p_kind: 'digital_service',
          p_pricing_mode: 'entered_at_sale',
        }),
      ),
    );
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Rename' })[0]).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Rename Paraffin'), { target: { value: 'Paraffin 2' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0]!);
    await waitFor(() =>
      expect(fixtures.rpc).toHaveBeenCalledWith('rename_product', {
        p_product_id: 'fixed-1',
        p_name: 'Paraffin 2',
      }),
    );
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Set price' })[0]).toBeEnabled(),
    );
    fireEvent.change(screen.getByLabelText('New price for Paraffin'), {
      target: { value: '15.25' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Set price' })[0]!);
    await waitFor(() =>
      expect(fixtures.rpc).toHaveBeenCalledWith(
        'set_product_price',
        expect.objectContaining({ p_product_id: 'fixed-1', p_price_cents: '1525' }),
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Deactivate' })[0]).toBeEnabled(),
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Deactivate' })[0]!);
    await waitFor(() =>
      expect(fixtures.rpc).toHaveBeenCalledWith('set_product_active', {
        p_product_id: 'fixed-1',
        p_is_active: false,
      }),
    );
  });

  it('renders only active cached products offline with freshness and no write controls', async () => {
    await localDatabase.catalogueProducts.bulkPut(
      products.map((item) => ({
        id: String(item.product_id),
        shopId: String(item.shop_id),
        name: String(item.name),
        kind: item.kind as 'physical' | 'digital_service',
        unitCode: String(item.unit_code),
        unitMaxDecimals: Number(item.unit_max_decimals),
        pricingMode: item.pricing_mode as 'fixed' | 'entered_at_sale',
        isActive: Boolean(item.is_active),
        priceId: item.price_id as string | null,
        priceCents: item.price_cents === null ? null : String(item.price_cents),
        priceEffectiveFrom: item.price_effective_from as string | null,
        updatedAt: String(item.updated_at),
        fetchedAt: new Date().toISOString(),
      })),
    );
    fixtures.access = { kind: 'offline_unverified', role: 'worker', shopId: 'catalogue-test-shop' };
    fixtures.account = { shopId: 'catalogue-test-shop', role: 'worker' };
    fixtures.capabilities = {
      canViewOperationalProjection: true,
      canSync: false,
      canAccessOwnerOnlineRoutes: false,
      canUseCachedWorkerShell: true,
    };
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    render(<CatalogueWorkspace owner={false} />);
    expect(await screen.findByText('Paraffin')).toBeInTheDocument();
    expect(screen.getByText('Variable price')).toBeInTheDocument();
    expect(screen.queryByText('Inactive item')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Offline · showing last known catalogue');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('surfaces server mutation failures', async () => {
    fixtures.rpc.mockResolvedValue({ error: { message: 'Server denied the change.' } });
    render(<CatalogueWorkspace owner />);
    await screen.findByText('Paraffin');
    fireEvent.click(screen.getAllByRole('button', { name: 'Deactivate' })[0]!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Server denied the change.');
  });
});
