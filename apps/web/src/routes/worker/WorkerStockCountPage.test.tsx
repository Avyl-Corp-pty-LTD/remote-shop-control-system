import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SESSION_ID = '30000000-0000-4000-8000-000000000001';

const mocks = vi.hoisted(() => ({
  scope: vi.fn(),
  pending: vi.fn(),
  submit: vi.fn(),
  recover: vi.fn(),
  loadDraft: vi.fn(),
  saveDraft: vi.fn(),
  sessionStale: false,
  startupState: 'ONLINE_READY',
}));

const ACCOUNT = vi.hoisted(() => ({
  userId: '20000000-0000-4000-8000-000000000001',
  shopId: '10000000-0000-4000-8000-000000000001',
  membershipId: '40000000-0000-4000-8000-000000000001',
  role: 'worker',
  deviceId: '50000000-0000-4000-8000-000000000001',
  shopName: 'Test Shop',
  verifiedAt: '2026-10-12T08:00:00.000Z',
  authGeneration: 3,
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({ startupState: mocks.startupState, account: ACCOUNT }),
}));
const SESSION = vi.hoisted(() => ({
  id: '30000000-0000-4000-8000-000000000001',
  state: 'closing',
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({ session: SESSION, loading: false, stale: mocks.sessionStale }),
}));
vi.mock('../../features/inventory/useWorkerStockVisibility', () => ({
  useWorkerStockVisibility: () => ({ state: 'BLIND_CLOSING', sessionId: SESSION_ID }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../data/local/stock-count-drafts', () => ({
  loadStockCountDraft: (...args: unknown[]) => mocks.loadDraft(...args),
  saveStockCountDraft: (...args: unknown[]) => mocks.saveDraft(...args),
  purgeStockCountDraft: vi.fn(),
  purgeResumedSessionStockCountDrafts: vi.fn(),
}));
vi.mock('../../features/inventory/stock-count-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/inventory/stock-count-client')>()),
  loadStockCountScope: (...args: unknown[]) => mocks.scope(...args),
  countLocalUnsyncedPhysicalOperations: (...args: unknown[]) => mocks.pending(...args),
  submitStockCount: (...args: unknown[]) => mocks.submit(...args),
  recoverStockCount: (...args: unknown[]) => mocks.recover(...args),
}));

import WorkerStockCountPage from './WorkerStockCountPage';

const product = (id: string, name: string, unitMaxDecimals: number, unitCode = 'each') => ({
  productId: `a000000${id}-0000-4000-8000-000000000001`,
  name,
  unitCode,
  unitMaxDecimals,
  isActive: true,
});

function renderPage() {
  return render(
    <MemoryRouter>
      <WorkerStockCountPage />
    </MemoryRouter>,
  );
}

const quantity = () => screen.getByLabelText('Quantity') as HTMLInputElement;

describe('Worker stock count', () => {
  beforeEach(() => {
    mocks.sessionStale = false;
    mocks.startupState = 'ONLINE_READY';
    mocks.scope.mockReset().mockResolvedValue({
      products: [product('1', 'Bread', 0), product('2', 'Maize meal', 3, 'kg')],
      blindContext: {
        sessionId: SESSION_ID,
        closingAttemptSeq: 2,
        visibilityGeneration: 1,
        contextId: '70000000-0000-4000-8000-000000000001',
      },
    });
    mocks.pending.mockReset().mockResolvedValue(0);
    mocks.loadDraft.mockReset().mockResolvedValue(null);
    mocks.saveDraft.mockReset().mockResolvedValue(undefined);
    mocks.submit.mockReset();
    mocks.recover.mockReset();
  });
  afterEach(cleanup);

  it('shows the product, unit, progress and the full closing journey', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Bread' })).toBeTruthy();
    expect(screen.getByText('Product 1 of 2')).toBeTruthy();
    expect(screen.getByText('Count in each')).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: 'Counting progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('2');
    expect(screen.getByRole('link', { name: /Count stock/ }).getAttribute('aria-current')).toBe(
      'step',
    );
    expect(screen.getByRole('link', { name: /Bank deposit custody/ }).getAttribute('href')).toBe(
      '/worker/cash-deposits',
    );
    expect(screen.getByRole('link', { name: 'Back to closing' }).getAttribute('href')).toBe(
      '/worker/operations#closing',
    );
  });

  it('starts empty and never prefills an expected quantity or reveals one', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Bread' });
    expect(quantity().value).toBe('');
    const page = document.querySelector('.worker-count')!.textContent ?? '';
    expect(page.replace(/Expected stock and stock warnings stay hidden[^.]*\./, '')).not.toMatch(
      /Expected|Difference|low stock/i,
    );
  });

  it('uses a numeric keypad and steppers for whole units, and a decimal keypad without steppers otherwise', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Bread' });
    expect(quantity().getAttribute('inputmode')).toBe('numeric');
    expect(screen.getByRole('button', { name: 'Increase quantity' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('heading', { name: 'Maize meal' });
    expect(quantity().getAttribute('inputmode')).toBe('decimal');
    expect(screen.queryByRole('button', { name: 'Increase quantity' })).toBeNull();
  });

  it('steps a whole quantity up and down but never below zero', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Bread' });
    expect(
      (screen.getByRole('button', { name: 'Decrease quantity' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    await waitFor(() => expect(quantity().value).toBe('1'));
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    await waitFor(() => expect(quantity().value).toBe('2'));
    fireEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }));
    await waitFor(() => expect(quantity().value).toBe('1'));
  });

  it('does not treat an empty field as zero and needs an explicit zero confirmation', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Bread' });
    expect(screen.getByText(/An empty field is not zero/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review count' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/confirm zero for every product/);
    expect(
      (screen.getByRole('button', { name: 'Confirm and submit count' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to counting' }));
    await screen.findByRole('heading', { name: 'Bread' });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm zero' }));
    await waitFor(() => expect(quantity().value).toBe('0'));
    expect(screen.getByText('Zero confirmed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm zero' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('typing a zero by hand is not a confirmed zero', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Bread' });
    fireEvent.change(quantity(), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review count' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('moves between products with Back and Next, and Back is disabled on the first', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Bread' });
    expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Product 2 of 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Product 1 of 2')).toBeTruthy();
  });

  it('opens the review after the last product and submits once with every product counted', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mocks.submit.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderPage();
    await screen.findByRole('heading', { name: 'Bread' });
    fireEvent.change(quantity(), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('heading', { name: 'Maize meal' });
    fireEvent.change(quantity(), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('heading', { name: 'Review your count' });
    const submit = screen.getByRole('button', { name: 'Confirm and submit count' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('I have finished counting every product'));
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(mocks.submit).toHaveBeenCalledTimes(1);
    finish({ state: 'unknown' });
    expect(await screen.findByText(/The result is not confirmed yet/)).toBeTruthy();
  });

  it('keeps the recovery action secondary and checks the saved submission on request', async () => {
    mocks.recover.mockResolvedValue({ state: 'pending' });
    renderPage();
    await screen.findByRole('heading', { name: 'Bread' });
    const recover = screen.getByRole('button', { name: 'Check saved submission status' });
    expect(recover.className).toContain('worker-button-secondary');
    fireEvent.click(recover);
    await waitFor(() => expect(mocks.recover).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/server has not confirmed a result/)).toBeTruthy();
  });

  it('blocks counting while physical sales are still syncing', async () => {
    mocks.pending.mockResolvedValue(2);
    renderPage();
    expect(await screen.findByText(/2 pending physical sales need to sync/)).toBeTruthy();
    expect(screen.queryByLabelText('Quantity')).toBeNull();
  });

  it('keeps focus order logical: quantity, zero, navigation, then review', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Bread' });
    const order = Array.from(
      document.querySelectorAll('.worker-count-card input, .worker-count-card button'),
    ).map((el) => el.getAttribute('aria-label') || el.textContent || el.id);
    expect(order).toEqual([
      'Decrease quantity',
      'stock-count-quantity',
      'Increase quantity',
      'Confirm zero',
      'Back',
      'Next',
      'Review count',
    ]);
  });
});
