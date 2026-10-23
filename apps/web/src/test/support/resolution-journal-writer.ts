import type { ShopLocalDatabase } from '../../data/local/database';
import type { ResolutionCommandAttemptRecord } from '../../data/local/resolution-journal';

/**
 * TEST-ONLY writer (BLD-T1). Seeds journal rows the public API can never produce, so the startup
 * integrity union check (J-T30) and the uncertainty-counter guard (J-T70) can be exercised. It
 * lives under test/support and must never be imported by production code.
 */
export async function testOnlyWriteResolutionAttempt(
  db: ShopLocalDatabase,
  row: ResolutionCommandAttemptRecord,
): Promise<void> {
  await db.resolutionCommandAttempts.put(row);
}
