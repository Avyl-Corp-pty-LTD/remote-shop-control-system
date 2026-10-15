import { describe, expect, it } from 'vitest';
import {
  effectiveRuntimeOfflineAuthorityTime,
  rebaseRuntimeClock,
  resetRuntimeClockForTests,
} from './runtime-clock';

describe('continuous-runtime authority clock', () => {
  it('uses the monotonic anchor to reject rollback beyond 120 seconds when high-water writes fail', () => {
    resetRuntimeClockForTests();
    const start = Date.parse('2026-10-10T08:00:00.000Z');
    expect(effectiveRuntimeOfflineAuthorityTime(null, start, 100)).toBe(start);
    expect(effectiveRuntimeOfflineAuthorityTime(null, start + 60_000, 60_100)).toBe(start + 60_000);
    expect(effectiveRuntimeOfflineAuthorityTime(null, start - 59_000, 60_100)).toBe(start - 59_000);
    expect(effectiveRuntimeOfflineAuthorityTime(null, start - 61_000, 60_100)).toBeNull();
  });

  it('restarts the anchor only after explicit online rebase or a new page runtime', () => {
    resetRuntimeClockForTests();
    const start = Date.parse('2026-10-10T08:00:00.000Z');
    effectiveRuntimeOfflineAuthorityTime(null, start, 10);
    rebaseRuntimeClock(start + 5_000_000, 20);
    expect(effectiveRuntimeOfflineAuthorityTime(null, start + 5_000_000, 21)).toBe(
      start + 5_000_000,
    );
  });
});
