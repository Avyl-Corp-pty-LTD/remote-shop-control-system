import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { activateWaitingWorker, UpdatePrompt } from './UpdatePrompt';
import { localDatabase } from '../data/local/database';
import { beginLocalMutation, setAppUpdateActivationPending } from '../offline/browser-coordination';
import { isSyncPassInFlight } from '../offline/sync-coordinator';

vi.mock('../offline/sync-coordinator', () => ({ isSyncPassInFlight: vi.fn() }));

class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installed';
  readonly postMessage = vi.fn();
}

describe('PWA update safety', () => {
  const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  let worker: FakeWorker;

  beforeEach(() => {
    setAppUpdateActivationPending(false);
    vi.mocked(isSyncPassInFlight).mockReturnValue(false);
    worker = new FakeWorker();
    const registration = new EventTarget() as ServiceWorkerRegistration;
    Object.defineProperty(registration, 'waiting', { configurable: true, value: worker });
    Object.defineProperty(registration, 'installing', { configurable: true, value: null });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: vi.fn().mockResolvedValue(registration) },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    setAppUpdateActivationPending(false);
    if (originalServiceWorker)
      Object.defineProperty(navigator, 'serviceWorker', originalServiceWorker);
    else Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('holds activation while another sync pass is in flight', async () => {
    vi.mocked(isSyncPassInFlight).mockReturnValue(true);
    render(<UpdatePrompt />);
    const button = await screen.findByRole('button', { name: 'Restart to update' });
    fireEvent.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Finish the active operation before applying the update.',
    );
    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it('holds activation while a durable operation lease is active', async () => {
    vi.spyOn(localDatabase, 'isOpen').mockReturnValue(true);
    vi.spyOn(localDatabase.outbox, 'where').mockReturnValue({
      equals: () => ({
        toArray: async () => [
          { deliveryState: 'LEASED', leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() },
        ],
      }),
    } as never);
    render(<UpdatePrompt />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restart to update' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Finish the active operation before applying the update.',
    );
    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it('holds activation during a local durable mutation', async () => {
    const finishMutation = beginLocalMutation();
    try {
      render(<UpdatePrompt />);
      fireEvent.click(await screen.findByRole('button', { name: 'Restart to update' }));
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Finish the active operation before applying the update.',
      );
      expect(worker.postMessage).not.toHaveBeenCalled();
    } finally {
      finishMutation();
    }
  });

  it('activates a waiting worker and reloads once its state becomes activated', async () => {
    const reload = vi.fn();
    activateWaitingWorker(worker as unknown as ServiceWorker, reload);
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();
    worker.state = 'activated';
    worker.dispatchEvent(new Event('statechange'));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('allows queued offline work when there is no active lease or mutation', async () => {
    vi.spyOn(localDatabase, 'isOpen').mockReturnValue(true);
    vi.spyOn(localDatabase.outbox, 'where').mockReturnValue({
      equals: () => ({ toArray: async () => [] }),
    } as never);
    render(<UpdatePrompt />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restart to update' }));
    await waitFor(() => expect(worker.postMessage).toHaveBeenCalled());
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
