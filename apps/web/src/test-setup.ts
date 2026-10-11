import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';

Object.defineProperty(navigator, 'userAgent', {
  configurable: true,
  value: 'Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36',
});

const heldLocks = new Set<string>();
Object.defineProperty(navigator, 'locks', {
  configurable: true,
  value: {
    async request(
      name: string,
      options: { readonly ifAvailable?: boolean },
      callback: (lock: { readonly name: string } | null) => unknown,
    ) {
      if (heldLocks.has(name)) return callback(options.ifAvailable ? null : { name });
      heldLocks.add(name);
      try {
        return await callback({ name });
      } finally {
        heldLocks.delete(name);
      }
    },
  },
});

class TestBroadcastChannel extends EventTarget {
  static readonly channels = new Map<string, Set<TestBroadcastChannel>>();
  readonly name: string;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  private closed = false;

  constructor(name: string) {
    super();
    this.name = name;
    const peers = TestBroadcastChannel.channels.get(name) ?? new Set();
    peers.add(this);
    TestBroadcastChannel.channels.set(name, peers);
  }

  postMessage(data: unknown) {
    for (const peer of TestBroadcastChannel.channels.get(this.name) ?? []) {
      if (peer === this || peer.closed) continue;
      queueMicrotask(() => {
        const event = new MessageEvent('message', { data });
        peer.dispatchEvent(event);
        peer.onmessage?.(event);
      });
    }
  }

  close() {
    this.closed = true;
    TestBroadcastChannel.channels.get(this.name)?.delete(this);
  }
}

Object.defineProperty(globalThis, 'BroadcastChannel', {
  configurable: true,
  value: TestBroadcastChannel,
});
