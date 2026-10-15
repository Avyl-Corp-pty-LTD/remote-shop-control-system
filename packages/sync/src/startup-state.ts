export const STARTUP_STATES = [
  'BOOTING',
  'AUTH_UNKNOWN',
  'SIGNED_OUT',
  'AUTHENTICATED',
  'ACCOUNT_CHANGED',
  'MEMBERSHIP_LOADING',
  'ONLINE_READY',
  'OFFLINE_READY',
  'NEEDS_VERIFICATION',
  'AUTH_EXPIRED',
  'MEMBERSHIP_REVOKED',
  'LOCAL_STATE_INCOMPATIBLE',
  'FATAL_STARTUP_ERROR',
] as const;
export type StartupState = (typeof STARTUP_STATES)[number];

export const OFFLINE_AUTHORIZATION_LEASE_MS = 72 * 60 * 60 * 1000;
export const OFFLINE_CLOCK_ROLLBACK_TOLERANCE_MS = 120_000;

const transitions: Readonly<Record<StartupState, readonly StartupState[]>> = {
  BOOTING: ['AUTH_UNKNOWN', 'LOCAL_STATE_INCOMPATIBLE', 'FATAL_STARTUP_ERROR'],
  AUTH_UNKNOWN: [
    'SIGNED_OUT',
    'OFFLINE_READY',
    'AUTHENTICATED',
    'ACCOUNT_CHANGED',
    'AUTH_EXPIRED',
    'NEEDS_VERIFICATION',
    'LOCAL_STATE_INCOMPATIBLE',
    'FATAL_STARTUP_ERROR',
  ],
  SIGNED_OUT: ['AUTH_UNKNOWN', 'AUTHENTICATED', 'ACCOUNT_CHANGED'],
  AUTHENTICATED: [
    'ACCOUNT_CHANGED',
    'MEMBERSHIP_LOADING',
    'NEEDS_VERIFICATION',
    'AUTH_EXPIRED',
    'LOCAL_STATE_INCOMPATIBLE',
    'FATAL_STARTUP_ERROR',
  ],
  ACCOUNT_CHANGED: [
    'AUTHENTICATED',
    'MEMBERSHIP_LOADING',
    'SIGNED_OUT',
    'NEEDS_VERIFICATION',
    'AUTH_EXPIRED',
    'LOCAL_STATE_INCOMPATIBLE',
    'FATAL_STARTUP_ERROR',
  ],
  MEMBERSHIP_LOADING: [
    'ONLINE_READY',
    'OFFLINE_READY',
    'NEEDS_VERIFICATION',
    'AUTH_EXPIRED',
    'MEMBERSHIP_REVOKED',
    'ACCOUNT_CHANGED',
    'LOCAL_STATE_INCOMPATIBLE',
    'FATAL_STARTUP_ERROR',
  ],
  ONLINE_READY: [
    'MEMBERSHIP_LOADING',
    'ACCOUNT_CHANGED',
    'SIGNED_OUT',
    'AUTH_EXPIRED',
    'MEMBERSHIP_REVOKED',
    'NEEDS_VERIFICATION',
    'LOCAL_STATE_INCOMPATIBLE',
    'FATAL_STARTUP_ERROR',
  ],
  OFFLINE_READY: [
    'MEMBERSHIP_LOADING',
    'ACCOUNT_CHANGED',
    'SIGNED_OUT',
    'AUTH_EXPIRED',
    'NEEDS_VERIFICATION',
    'LOCAL_STATE_INCOMPATIBLE',
    'FATAL_STARTUP_ERROR',
  ],
  NEEDS_VERIFICATION: [
    'AUTH_UNKNOWN',
    'MEMBERSHIP_LOADING',
    'ACCOUNT_CHANGED',
    'SIGNED_OUT',
    'AUTH_EXPIRED',
    'MEMBERSHIP_REVOKED',
    'LOCAL_STATE_INCOMPATIBLE',
    'FATAL_STARTUP_ERROR',
  ],
  AUTH_EXPIRED: ['AUTH_UNKNOWN', 'SIGNED_OUT', 'AUTHENTICATED'],
  MEMBERSHIP_REVOKED: [
    'AUTH_UNKNOWN',
    'MEMBERSHIP_LOADING',
    'ACCOUNT_CHANGED',
    'SIGNED_OUT',
    'NEEDS_VERIFICATION',
    'LOCAL_STATE_INCOMPATIBLE',
    'FATAL_STARTUP_ERROR',
  ],
  LOCAL_STATE_INCOMPATIBLE: ['AUTH_UNKNOWN', 'FATAL_STARTUP_ERROR'],
  FATAL_STARTUP_ERROR: ['BOOTING'],
};

export function isLegalStartupTransition(from: StartupState, to: StartupState): boolean {
  return transitions[from].includes(to);
}

export function transitionStartupState(from: StartupState, to: StartupState): StartupState {
  if (!isLegalStartupTransition(from, to))
    throw new TypeError(`Illegal startup transition: ${from} → ${to}.`);
  return to;
}

export type StartupRole = 'owner' | 'worker' | null;
export interface StartupCapabilities {
  readonly canViewOperationalProjection: boolean;
  readonly canCreateOfflineOperation: boolean;
  readonly canSync: boolean;
  readonly canAccessOwnerOnlineRoutes: boolean;
  readonly canUseCachedWorkerShell: boolean;
  readonly requiresVerification: boolean;
}

export function startupCapabilities(state: StartupState, role: StartupRole): StartupCapabilities {
  const ready = state === 'ONLINE_READY' || state === 'OFFLINE_READY';
  const online = state === 'ONLINE_READY';
  return {
    canViewOperationalProjection: ready,
    canCreateOfflineOperation: ready,
    canSync: online,
    canAccessOwnerOnlineRoutes: online && role === 'owner',
    canUseCachedWorkerShell: state === 'OFFLINE_READY',
    requiresVerification: state === 'NEEDS_VERIFICATION',
  };
}

export function isOfflineLeaseValid(verifiedAt: string, currentTime: number): boolean {
  const verifiedMs = Date.parse(verifiedAt);
  return (
    Number.isFinite(verifiedMs) &&
    Number.isFinite(currentTime) &&
    currentTime >= verifiedMs &&
    currentTime < verifiedMs + OFFLINE_AUTHORIZATION_LEASE_MS
  );
}

export interface DeviceClockValue {
  readonly schemaVersion: 1;
  readonly deviceId: string;
  readonly lastObservedAt: string;
}

export function hasClockRollback(record: DeviceClockValue | null, currentTime: number): boolean {
  if (!record) return false;
  const highWater = Date.parse(record.lastObservedAt);
  return (
    !Number.isFinite(currentTime) ||
    !Number.isFinite(highWater) ||
    currentTime < highWater - OFFLINE_CLOCK_ROLLBACK_TOLERANCE_MS
  );
}

/** Continuous-runtime authority time. A tolerated rollback never moves time backwards. */
export function effectiveOfflineAuthorityTime(
  record: DeviceClockValue | null,
  wallClock: number,
): number | null {
  if (!Number.isFinite(wallClock)) return null;
  if (hasClockRollback(record, wallClock)) return null;
  if (!record) return wallClock;
  const highWater = Date.parse(record.lastObservedAt);
  return Number.isFinite(highWater) ? Math.max(wallClock, highWater) : null;
}

/** Returns a monotonic next value; a lower wall clock leaves the old value unchanged. */
export function advanceDeviceClock(
  record: DeviceClockValue | null,
  deviceId: string,
  currentTime: number,
): DeviceClockValue {
  if (!Number.isFinite(currentTime)) throw new TypeError('Current wall clock is invalid.');
  if (record && currentTime < Date.parse(record.lastObservedAt)) return record;
  return {
    schemaVersion: 1,
    deviceId,
    lastObservedAt: new Date(currentTime).toISOString(),
  };
}
