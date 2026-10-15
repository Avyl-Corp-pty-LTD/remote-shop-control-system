import { describe, expect, it } from 'vitest';
import {
  advanceDeviceClock,
  effectiveOfflineAuthorityTime,
  hasClockRollback,
  isOfflineLeaseValid,
  isLegalStartupTransition,
  OFFLINE_AUTHORIZATION_LEASE_MS,
  STARTUP_STATES,
  startupCapabilities,
  transitionStartupState,
} from './startup-state';

describe('startup state and authorization lease', () => {
  it('defines all canonical startup states and permits the normal online path', () => {
    expect(STARTUP_STATES).toEqual([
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
    ]);
    expect(transitionStartupState('BOOTING', 'AUTH_UNKNOWN')).toBe('AUTH_UNKNOWN');
    expect(transitionStartupState('AUTH_UNKNOWN', 'AUTHENTICATED')).toBe('AUTHENTICATED');
    expect(transitionStartupState('AUTHENTICATED', 'MEMBERSHIP_LOADING')).toBe(
      'MEMBERSHIP_LOADING',
    );
    expect(transitionStartupState('MEMBERSHIP_LOADING', 'ONLINE_READY')).toBe('ONLINE_READY');
  });

  it('rejects illegal state jumps and gates every non-ready state', () => {
    expect(isLegalStartupTransition('SIGNED_OUT', 'ONLINE_READY')).toBe(false);
    expect(() => transitionStartupState('SIGNED_OUT', 'ONLINE_READY')).toThrow(
      'Illegal startup transition',
    );
    for (const state of STARTUP_STATES) {
      if (state === 'ONLINE_READY' || state === 'OFFLINE_READY') continue;
      expect(startupCapabilities(state, 'owner')).toMatchObject({
        canViewOperationalProjection: false,
        canCreateOfflineOperation: false,
        canSync: false,
        canAccessOwnerOnlineRoutes: false,
      });
    }
  });

  it('exposes only state-based capabilities for the two READY states', () => {
    expect(startupCapabilities('ONLINE_READY', 'owner')).toEqual({
      canViewOperationalProjection: true,
      canCreateOfflineOperation: true,
      canSync: true,
      canAccessOwnerOnlineRoutes: true,
      canUseCachedWorkerShell: false,
      requiresVerification: false,
    });
    expect(startupCapabilities('OFFLINE_READY', 'owner')).toEqual({
      canViewOperationalProjection: true,
      canCreateOfflineOperation: true,
      canSync: false,
      canAccessOwnerOnlineRoutes: false,
      canUseCachedWorkerShell: true,
      requiresVerification: false,
    });
  });

  it('uses a strict 72-hour lease boundary and renews from a successful verification time', () => {
    const t0 = Date.parse('2026-01-01T00:00:00.000Z');
    expect(OFFLINE_AUTHORIZATION_LEASE_MS).toBe(72 * 60 * 60 * 1000);
    expect(
      isOfflineLeaseValid(
        new Date(t0).toISOString(),
        t0 + 71 * 60 * 60 * 1000 + 59 * 60 * 1000 + 59_000,
      ),
    ).toBe(true);
    expect(
      isOfflineLeaseValid(new Date(t0).toISOString(), t0 + OFFLINE_AUTHORIZATION_LEASE_MS),
    ).toBe(false);
    expect(
      isOfflineLeaseValid(new Date(t0).toISOString(), t0 + OFFLINE_AUTHORIZATION_LEASE_MS + 1),
    ).toBe(false);
    const renewedAt = t0 + 12 * 60 * 60 * 1000;
    expect(isOfflineLeaseValid(new Date(renewedAt).toISOString(), renewedAt)).toBe(true);
  });

  it('detects zero-tolerance rollback and advances the device clock monotonically', () => {
    const record = {
      schemaVersion: 1 as const,
      deviceId: '25000000-0000-4000-8000-000000000001',
      lastObservedAt: '2026-01-01T00:00:00.000Z',
    };
    const highWater = Date.parse(record.lastObservedAt);
    expect(hasClockRollback(record, highWater - 1)).toBe(false);
    expect(effectiveOfflineAuthorityTime(record, highWater - 119_000)).toBe(highWater);
    expect(hasClockRollback(record, highWater - 120_001)).toBe(true);
    expect(effectiveOfflineAuthorityTime(record, highWater - 121_000)).toBeNull();
    expect(hasClockRollback(record, highWater)).toBe(false);
    expect(advanceDeviceClock(record, record.deviceId, highWater - 1)).toEqual(record);
    expect(advanceDeviceClock(record, record.deviceId, highWater + 5)).toEqual({
      ...record,
      lastObservedAt: '2026-01-01T00:00:00.005Z',
    });
  });
});
