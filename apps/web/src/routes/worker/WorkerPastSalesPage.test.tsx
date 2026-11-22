import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkerSalesHistoryError } from '../../features/sales/worker-sales-history-client';

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  read: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    startupState: mocks.startupState,
    capabilities: { canCreateOfflineOperation: true, canViewOperationalProjection: true },
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      role: 'worker',
      shopName: 'Test Shop',
    },
  }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({ session: null, loading: false, stale: false }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('./useWorkerShellStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./useWorkerShellStatus')>()),
  useWorkerSyncInspection: () => ({ inspection: null, syncing: false }),
}));
vi.mock('../../features/sales/worker-sales-history-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/sales/worker-sales-history-client')>()),
  readWorkerSalesHistory: (...args: unknown[]) => mocks.read(...args),
}));

import WorkerPastSalesPage from './WorkerPastSalesPage';

const shopId = '10000000-0000-4000-8000-000000000001';

function row(id: string, overrides: Record<string, unknown> = {}) {
  return {
    saleId: `${id}0000-0000-4000-8000-000000000001`,
    reference: `${id}0000-0000-4000-8000-000000000001`,
    recordedAt: '2026-11-19T08:15:00.000000+00:00',
    totalCents: '4000',
    kind: 'physical',
    tenders: ['cash', 'credit'],
    lines: [
      { name: 'Paraffin 1L', quantity: '1.000', unitCode: 'each' },
      { name: 'White Bread Loaf', quantity: '2.000', unitCode: 'each' },
    ],
    changedAfterSale: false,
    ...overrides,
  };
}

function page(rows: unknown[], nextCursor: unknown = null) {
  return {
    contractVersion: 1,
    asOf: '2026-11-19T09:00:00.000000+00:00',
    filters: {},
    rows,
    hasMore: nextCursor !== null,
    nextCursor,
  };
}

const cursor = {
  v: 1,
  asOf: '2026-11-19T09:00:00.000000+00:00',
  recordedAt: '2026-11-19T08:15:00.000000+00:00',
  saleId: 'a1110000-0000-4000-8000-000000000001',
  fingerprint: '0123456789abcdef0123456789abcdef',
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/worker/past-sales']}>
      <WorkerPastSalesPage />
    </MemoryRouter>,
  );
}

describe('Worker Past Sales', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.read.mockReset().mockResolvedValue(page([row('a111')]));
  });
  afterEach(cleanup);

  it('reads the server history for this shop and shows server-recorded values', async () => {
    renderPage();
    expect(await screen.findByText(/1 × Paraffin 1L, 2 × White Bread Loaf/)).toBeVisible();
    expect(mocks.read).toHaveBeenCalledWith(expect.anything(), {
      shopId,
      filters: {},
      cursor: null,
    });
    const list = screen.getByRole('list', { name: 'Sales, newest first' });
    expect(within(list).getByText('R40.00')).toBeVisible();
    expect(within(list).getByText('Cash + Credit')).toBeVisible();
    expect(within(list).getByText(/A1110000/)).toBeVisible();
    expect(
      within(screen.getByRole('navigation', { name: 'Worker navigation' })).getByRole('link', {
        name: 'Past Sales',
      }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('says it is separate from saved work and never offers Owner controls', async () => {
    renderPage();
    await screen.findByRole('list');
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Saved work & sync' }),
    ).toHaveAttribute('href', '/worker/saved');
    for (const link of screen.getAllByRole('link'))
      expect(link.getAttribute('href') ?? '').not.toMatch(/^\/owner/);
  });

  it('expands a sale to its lines and offers Refund sale without declaring it refundable', async () => {
    const user = userEvent.setup();
    mocks.read.mockResolvedValue(page([row('a111', { changedAfterSale: true })]));
    renderPage();
    await user.click(await screen.findByRole('button', { name: /Show details for sale A1110000/ }));
    expect(screen.getByRole('table', { name: /Items in sale A1110000/ })).toBeVisible();
    expect(screen.getByText('2 White Bread Loaf'.replace('2 ', ''))).toBeVisible();
    expect(screen.getByRole('note')).toHaveTextContent('changed after it was recorded');
    const refund = screen.getByRole('link', { name: /Refund sale A1110000/ });
    expect(refund).toHaveAttribute(
      'href',
      '/worker/refunds?saleId=a1110000-0000-4000-8000-000000000001',
    );
    expect(document.body.textContent).not.toMatch(/refundable|eligible/i);
  });

  it('copies the exact full reference from its own button, repeatedly, without expanding the row', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mocks.read.mockResolvedValue(page([row('a111')]));
    renderPage();
    const copy = await screen.findByRole('button', { name: /Copy reference for sale A1110000/ });
    await user.click(copy);
    expect(writeText).toHaveBeenLastCalledWith('a1110000-0000-4000-8000-000000000001');
    expect(copy).toHaveTextContent('Copied');
    expect(screen.getByRole('button', { name: /Show details for sale/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await user.click(copy);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(
      screen.getAllByRole('status').some((node) => /copied/i.test(node.textContent ?? '')),
    ).toBe(true);
  });

  it('says so, without throwing, when the clipboard cannot be used', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => false),
      configurable: true,
    });
    mocks.read.mockResolvedValue(page([row('a111')]));
    renderPage();
    const copy = await screen.findByRole('button', { name: /Copy reference for sale A1110000/ });
    await user.click(copy);
    expect(copy).toHaveTextContent('Not copied');
    expect(document.body.textContent).toMatch(/Could not copy/);
  });

  it('puts the copy column between Items and Payment', async () => {
    mocks.read.mockResolvedValue(page([row('a111')]));
    const { container } = renderPage();
    await screen.findByRole('list', { name: 'Sales, newest first' });
    const headings = [...container.querySelectorAll('.worker-luna-sale-columns > span')].map(
      (node) => node.textContent,
    );
    expect(headings.slice(2, 5)).toEqual(['Items', 'Copy', 'Payment']);
    const css = readFileSync(
      [
        resolve(process.cwd(), 'apps/web/src/styles/luna-worker.css'),
        resolve(process.cwd(), 'src/styles/luna-worker.css'),
      ].find((file) => existsSync(file))!,
      'utf8',
    );
    expect(css).toMatch(/worker-luna-sale-cell-copy \{\s*grid-column: 4;/u);
    expect(css).toMatch(/worker-luna-sale-cell-pay \{\s*grid-column: 5;/u);
  });

  it('sends filters to the server rather than filtering the loaded rows', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('list');
    await user.type(screen.getByLabelText('Item'), ' bread ');
    await user.selectOptions(screen.getByLabelText('Payment'), 'credit');
    await user.click(screen.getByRole('button', { name: 'Search sales' }));
    await waitFor(() =>
      expect(mocks.read).toHaveBeenLastCalledWith(expect.anything(), {
        shopId,
        filters: { item: 'bread', method: 'credit' },
        cursor: null,
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Matching sales' })).toBeVisible();
  });

  it('explains an empty result honestly for a search and for no sales at all', async () => {
    const user = userEvent.setup();
    mocks.read.mockResolvedValue(page([]));
    renderPage();
    expect(await screen.findByText('No sales have been recorded yet.')).toBeVisible();
    await user.type(screen.getByLabelText('Item'), 'zzz');
    await user.click(screen.getByRole('button', { name: 'Search sales' }));
    expect(await screen.findByText('No sales match these filters.')).toBeVisible();
  });

  it('validates filters before any request', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('list');
    mocks.read.mockClear();
    await user.type(screen.getByLabelText('Reference'), 'a1%');
    await user.click(screen.getByRole('button', { name: 'Search sales' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('needs at least four characters');
    fireEvent.change(screen.getByLabelText('Reference'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('From day'), { target: { value: '2026-11-20' } });
    fireEvent.change(screen.getByLabelText('To day'), { target: { value: '2026-11-19' } });
    await user.click(screen.getByRole('button', { name: 'Search sales' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('on or before');
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('pages with the server cursor, never duplicates a row and ends honestly', async () => {
    const user = userEvent.setup();
    mocks.read
      .mockResolvedValueOnce(page([row('a111')], cursor))
      .mockResolvedValueOnce(page([row('a111'), row('b222')]));
    renderPage();
    await screen.findByText(/A1110000/);
    expect(screen.getByText(/1 sale shown so far/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Load more sales' }));
    const sales = () => within(screen.getByRole('list', { name: 'Sales, newest first' }));
    await waitFor(() => expect(sales().getAllByRole('listitem')).toHaveLength(2));
    expect(mocks.read).toHaveBeenLastCalledWith(expect.anything(), {
      shopId,
      filters: {},
      cursor,
    });
    expect(screen.getByText('End of the list.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Load more sales' })).toBeNull();
  });

  it('keeps loaded sales and offers a retry when a later page fails', async () => {
    const user = userEvent.setup();
    mocks.read
      .mockResolvedValueOnce(page([row('a111')], cursor))
      .mockRejectedValueOnce(new WorkerSalesHistoryError('unavailable'));
    renderPage();
    await screen.findByText(/A1110000/);
    await user.click(screen.getByRole('button', { name: 'Load more sales' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sales could not be loaded');
    expect(
      within(screen.getByRole('list', { name: 'Sales, newest first' })).getAllByRole('listitem'),
    ).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  it('shows a first-load failure as an error, never as an empty history', async () => {
    mocks.read.mockRejectedValue(new WorkerSalesHistoryError('unavailable'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Sales could not be loaded');
    expect(screen.queryByText('No sales have been recorded yet.')).toBeNull();
  });

  it('reports revoked access without offering a retry', async () => {
    mocks.read.mockRejectedValue(new WorkerSalesHistoryError('not_authorized'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'access to this shop’s sales history',
    );
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('labels loaded rows as a last-loaded snapshot when the connection drops', async () => {
    const view = renderPage();
    await screen.findByRole('list', { name: 'Sales, newest first' });
    mocks.startupState = 'OFFLINE_READY';
    view.rerender(
      <MemoryRouter initialEntries={['/worker/past-sales']}>
        <WorkerPastSalesPage />
      </MemoryRouter>,
    );
    expect(
      await screen.findByText(/Last loaded from the server at .* It may be out of date\./),
    ).toBeVisible();
    expect(screen.getByText(/Past Sales needs an internet connection/)).toBeVisible();
  });

  it('offline: makes no request and does not claim history is available', async () => {
    mocks.startupState = 'OFFLINE_READY';
    renderPage();
    expect(await screen.findByText(/Past Sales needs an internet connection/)).toBeVisible();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Search sales' })).toBeDisabled();
    expect(screen.queryByRole('list', { name: 'Sales, newest first' })).toBeNull();
  });
});
