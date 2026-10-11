import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCoalescedRequest,
  createCoordinationChannel,
  getBrowserCapabilities,
  getRuntimeId,
} from './browser-coordination';

const originalLockDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgent');

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (originalLockDescriptor) Object.defineProperty(navigator, 'locks', originalLockDescriptor);
  if (originalUserAgentDescriptor)
    Object.defineProperty(navigator, 'userAgent', originalUserAgentDescriptor);
});

describe('browser coordination capability', () => {
  it('requires IndexedDB, Web Locks, BroadcastChannel, and Chromium behavior', () => {
    expect(getBrowserCapabilities()).toMatchObject({
      indexedDbAvailable: true,
      webLocksAvailable: true,
      broadcastChannelAvailable: true,
      workerOperationalSupported: true,
      reasonCode: null,
    });

    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    expect(getBrowserCapabilities()).toMatchObject({
      workerOperationalSupported: false,
      reasonCode: 'web_locks_unavailable',
    });
    Object.defineProperty(navigator, 'locks', originalLockDescriptor!);

    vi.stubGlobal('BroadcastChannel', undefined);
    expect(getBrowserCapabilities()).toMatchObject({
      workerOperationalSupported: false,
      reasonCode: 'broadcast_channel_unavailable',
    });
    vi.unstubAllGlobals();

    vi.stubGlobal('indexedDB', undefined);
    expect(getBrowserCapabilities()).toMatchObject({
      workerOperationalSupported: false,
      reasonCode: 'indexeddb_unavailable',
    });
    vi.unstubAllGlobals();

    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 Firefox/130.0',
    });
    expect(getBrowserCapabilities()).toMatchObject({
      workerOperationalSupported: false,
      reasonCode: 'unsupported_browser',
    });
  });

  it('broadcasts only allowed event metadata and uses an ephemeral runtime ID', async () => {
    const received: unknown[] = [];
    const tabB = createCoordinationChannel((message) => received.push(message));
    // Two coordination instances in one page have the same runtime ID and are
    // intentionally ignored as self messages. Simulate a second page directly.
    const otherRuntime = new BroadcastChannel('avyl:browser-coordination:v1');
    otherRuntime.postMessage({
      event: 'AUTH_CHANGED',
      runtimeId: '9a000000-0000-4000-8000-000000000001',
      authGeneration: 9,
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({ event: 'AUTH_CHANGED', authGeneration: 9 });
    expect(getRuntimeId()).toMatch(/^[0-9a-f-]{36}$/u);
    otherRuntime.postMessage({
      event: 'AUTH_CHANGED',
      runtimeId: '9a000000-0000-4000-8000-000000000001',
      payload: 'private',
    });
    await Promise.resolve();
    expect(received).toHaveLength(1);
    otherRuntime.close();
    tabB.close();
  });

  it('ignores invalid event names, UUIDs, and oversized channel identifiers', async () => {
    const received: unknown[] = [];
    const receiver = createCoordinationChannel((message) => received.push(message));
    const sender = new BroadcastChannel('avyl:browser-coordination:v1');
    const base = {
      runtimeId: '9a000000-0000-4000-8000-000000000001',
      event: 'AUTH_CHANGED',
    };
    expect(() => {
      sender.postMessage({ ...base, event: 'NOT_AN_EVENT' });
      sender.postMessage({ ...base, runtimeId: 'not-a-uuid' });
      sender.postMessage({ ...base, shopId: 'x'.repeat(65) });
    }).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(received).toEqual([]);
    sender.close();
    receiver.close();
  });

  it('coalesces a focus, visibility, online, and message burst into one refresh', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const coalescer = createCoalescedRequest(refresh, 3_000);
    coalescer.request();
    coalescer.request();
    coalescer.request();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    coalescer.runNow();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    coalescer.dispose();
  });

  it('uses a trailing three-second debounce and starts a new window after each run', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const coalescer = createCoalescedRequest(refresh, 3_000, 10_000);
    coalescer.request();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(refresh).not.toHaveBeenCalled();
    coalescer.request();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledOnce();
    coalescer.dispose();
  });

  it('forces a run by ten seconds under continuous events and allows an immediate retry', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const coalescer = createCoalescedRequest(refresh, 3_000, 10_000);
    coalescer.request();
    for (let second = 0; second < 9; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      coalescer.request();
    }
    await vi.advanceTimersByTimeAsync(999);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledOnce();

    coalescer.request();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(refresh).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    coalescer.request();
    coalescer.runNow();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(3);
    coalescer.dispose();
  });
});
