import { effectiveOfflineAuthorityTime, OFFLINE_CLOCK_ROLLBACK_TOLERANCE_MS } from '@avyl/sync';
import type { DeviceClockValue } from '@avyl/sync';

interface RuntimeClockAnchor {
  readonly wallAtAnchor: number;
  readonly monotonicAtAnchor: number;
}

let anchor: RuntimeClockAnchor | null = null;

function monotonicNow(): number {
  return typeof performance !== 'undefined' && Number.isFinite(performance.now())
    ? performance.now()
    : Date.now();
}

/**
 * Checks both persisted high-water and elapsed time within this page runtime.
 * The anchor is process-local and can never restore authority after restart.
 */
export function effectiveRuntimeOfflineAuthorityTime(
  record: DeviceClockValue | null,
  wallClock: number,
  monotonicClock = monotonicNow(),
): number | null {
  if (!Number.isFinite(wallClock) || !Number.isFinite(monotonicClock)) return null;
  if (!anchor) anchor = { wallAtAnchor: wallClock, monotonicAtAnchor: monotonicClock };
  const expectedWall = anchor.wallAtAnchor + (monotonicClock - anchor.monotonicAtAnchor);
  if (wallClock < expectedWall - OFFLINE_CLOCK_ROLLBACK_TOLERANCE_MS) return null;
  return effectiveOfflineAuthorityTime(record, wallClock);
}

/** Reset the continuous-runtime clock evidence only after successful online verification. */
export function rebaseRuntimeClock(wallClock: number, monotonicClock = monotonicNow()): void {
  if (!Number.isFinite(wallClock) || !Number.isFinite(monotonicClock))
    throw new TypeError('Runtime clock anchor is invalid.');
  anchor = { wallAtAnchor: wallClock, monotonicAtAnchor: monotonicClock };
}

/** Test seam for modeling a fresh page runtime. */
export function resetRuntimeClockForTests(): void {
  anchor = null;
}
