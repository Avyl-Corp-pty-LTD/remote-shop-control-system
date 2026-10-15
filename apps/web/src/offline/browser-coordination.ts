export type BrowserCapabilityReason =
  | 'indexeddb_unavailable'
  | 'web_locks_unavailable'
  | 'broadcast_channel_unavailable'
  | 'unsupported_browser'
  | null;

export interface BrowserCapabilities {
  readonly indexedDbAvailable: boolean;
  readonly webLocksAvailable: boolean;
  readonly broadcastChannelAvailable: boolean;
  readonly storagePersistAvailable: boolean;
  readonly workerOperationalSupported: boolean;
  readonly reasonCode: BrowserCapabilityReason;
}

export type CoordinationEventType =
  | 'AUTH_CHANGED'
  | 'LOGGED_OUT'
  | 'OPERATION_ENQUEUED'
  | 'SYNC_COMPLETED'
  | 'PROJECTION_CHANGED'
  | 'REFRESH_REQUESTED'
  | 'CREDIT_RECOVERY_CHANGED'
  | 'APP_UPDATE_REQUIRED';

export interface CoordinationMessage {
  readonly event: CoordinationEventType;
  readonly runtimeId: string;
  readonly operationId?: string;
  readonly shopId?: string;
  readonly deviceId?: string;
  readonly authGeneration?: number;
}

const CHANNEL_NAME = 'avyl:browser-coordination:v1';
const RUNTIME_ID = globalThis.crypto?.randomUUID?.() ?? 'runtime-id-unavailable';
export const RUNTIME_REFRESH_DEBOUNCE_MS = 3_000;
export const RUNTIME_REFRESH_MAX_WAIT_MS = 10_000;
let appUpdateActivationPending = false;
let activeLocalMutations = 0;

/** Ephemeral page identity. It is intentionally never persisted. */
export function getRuntimeId(): string {
  return RUNTIME_ID;
}

export function setAppUpdateActivationPending(pending: boolean): void {
  appUpdateActivationPending = pending;
}

export function isAppUpdateActivationPending(): boolean {
  return appUpdateActivationPending;
}

export function beginLocalMutation(): () => void {
  activeLocalMutations++;
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    activeLocalMutations = Math.max(0, activeLocalMutations - 1);
  };
}

export function isLocalMutationInFlight(): boolean {
  return activeLocalMutations > 0;
}

function chromiumBehaviorAvailable(): boolean {
  if (typeof navigator === 'undefined') return false;
  const agent = navigator.userAgent;
  return /(?:Chrome|Chromium|Edg)\//u.test(agent) && !/(?:OPR|Firefox|FxiOS)\//u.test(agent);
}

export function getBrowserCapabilities(): BrowserCapabilities {
  const indexedDbAvailable = typeof indexedDB !== 'undefined';
  const webLocksAvailable =
    typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function';
  const broadcastChannelAvailable = typeof globalThis.BroadcastChannel === 'function';
  const storagePersistAvailable =
    typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function';
  let reasonCode: BrowserCapabilityReason = null;
  if (!indexedDbAvailable) reasonCode = 'indexeddb_unavailable';
  else if (!webLocksAvailable) reasonCode = 'web_locks_unavailable';
  else if (!broadcastChannelAvailable) reasonCode = 'broadcast_channel_unavailable';
  else if (!chromiumBehaviorAvailable()) reasonCode = 'unsupported_browser';
  return {
    indexedDbAvailable,
    webLocksAvailable,
    broadcastChannelAvailable,
    storagePersistAvailable,
    workerOperationalSupported: reasonCode === null,
    reasonCode,
  };
}

function isCoordinationEvent(value: unknown): value is CoordinationMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Record<string, unknown>;
  const events: readonly string[] = [
    'AUTH_CHANGED',
    'LOGGED_OUT',
    'OPERATION_ENQUEUED',
    'SYNC_COMPLETED',
    'PROJECTION_CHANGED',
    'REFRESH_REQUESTED',
    'CREDIT_RECOVERY_CHANGED',
    'APP_UPDATE_REQUIRED',
  ];
  const validOpaqueId = (candidate: unknown) =>
    typeof candidate === 'string' &&
    candidate.length <= 64 &&
    candidate === candidate.toLowerCase() &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(candidate);
  return (
    events.includes(String(message.event)) &&
    validOpaqueId(message.runtimeId) &&
    (message.operationId === undefined || validOpaqueId(message.operationId)) &&
    (message.shopId === undefined || validOpaqueId(message.shopId)) &&
    (message.deviceId === undefined || validOpaqueId(message.deviceId)) &&
    (message.authGeneration === undefined ||
      (Number.isSafeInteger(message.authGeneration) && (message.authGeneration as number) >= 0)) &&
    Object.keys(message).every((key) =>
      ['event', 'runtimeId', 'operationId', 'shopId', 'deviceId', 'authGeneration'].includes(key),
    )
  );
}

export interface CoordinationChannel {
  readonly available: boolean;
  publish(message: Omit<CoordinationMessage, 'runtimeId'>): void;
  close(): void;
}

/** BroadcastChannel carries opaque identifiers and event kinds only. */
export function createCoordinationChannel(
  onMessage: (message: CoordinationMessage) => void,
): CoordinationChannel {
  if (typeof globalThis.BroadcastChannel !== 'function')
    return { available: false, publish: () => undefined, close: () => undefined };
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (isCoordinationEvent(event.data) && event.data.runtimeId !== RUNTIME_ID)
        onMessage(event.data);
    });
    return {
      available: true,
      publish(message) {
        const safe = { ...message, runtimeId: RUNTIME_ID };
        if (isCoordinationEvent(safe)) channel.postMessage(safe);
      },
      close: () => channel.close(),
    };
  } catch {
    return { available: false, publish: () => undefined, close: () => undefined };
  }
}

let publisher: CoordinationChannel | null = null;

export function publishCoordinationEvent(message: Omit<CoordinationMessage, 'runtimeId'>): void {
  publisher ??= createCoordinationChannel(() => undefined);
  publisher.publish(message);
}

export interface CoalescedRequest {
  request(): void;
  runNow(): void;
  dispose(): void;
}

/** Coalesces lifecycle and cross-tab bursts while allowing an explicit immediate retry. */
export function createCoalescedRequest(
  run: () => void | Promise<void>,
  delayMs = RUNTIME_REFRESH_DEBOUNCE_MS,
  maxWaitMs = RUNTIME_REFRESH_MAX_WAIT_MS,
): CoalescedRequest {
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let maxWaitTimer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let rerun = false;
  let disposed = false;
  const clearWindow = () => {
    if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    if (maxWaitTimer !== undefined) clearTimeout(maxWaitTimer);
    debounceTimer = undefined;
    maxWaitTimer = undefined;
  };
  const runWindow = () => {
    clearWindow();
    void execute();
  };
  const execute = async () => {
    if (disposed) return;
    if (running) {
      rerun = true;
      return;
    }
    running = true;
    try {
      await run();
    } catch {
      // Lifecycle refresh is best-effort; the next coalesced trigger can retry.
    } finally {
      running = false;
      if (rerun && !disposed) {
        rerun = false;
        void execute();
      }
    }
  };
  return {
    request() {
      if (disposed) return;
      if (maxWaitTimer === undefined) maxWaitTimer = setTimeout(runWindow, maxWaitMs);
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(runWindow, delayMs);
    },
    runNow() {
      clearWindow();
      void execute();
    },
    dispose() {
      disposed = true;
      clearWindow();
      rerun = false;
    },
  };
}
