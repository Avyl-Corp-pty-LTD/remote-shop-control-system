import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import { loadStockCountDraft, saveStockCountDraft } from './stock-count-drafts';

const scope = {
  shopId: 'A7000000-0000-4000-8000-000000000001',
  actorId: 'B7000000-0000-4000-8000-000000000001',
  sessionId: 'C7000000-0000-4000-8000-000000000001',
  closingAttemptSeq: 2,
} as const;

describe('stock count drafts', () => {
  const databases: ShopLocalDatabase[] = [];
  const create = () => {
    const db = new ShopLocalDatabase(`stock-count-draft-${Math.random().toString(36).slice(2)}`);
    databases.push(db);
    return db;
  };

  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        await db.delete();
      }),
    );
  });

  it('persists safe entry data for the same actor and attempt across database reopen', async () => {
    const db = create();
    await db.open();
    await saveStockCountDraft(
      db,
      scope,
      [
        {
          productId: 'D7000000-0000-4000-8000-000000000001',
          unitCode: 'each',
          quantityText: '',
          explicitlyConfirmedZero: false,
        },
      ],
      '2026-10-13T08:00:00.000Z',
    );
    db.close();
    const reopened = new ShopLocalDatabase(db.name);
    databases.push(reopened);
    await reopened.open();
    const draft = await loadStockCountDraft(reopened, scope, true);
    expect(draft?.lines[0]).toEqual({
      productId: 'd7000000-0000-4000-8000-000000000001',
      unitCode: 'each',
      quantityText: '',
      explicitlyConfirmedZero: false,
    });
    expect(JSON.stringify(draft)).not.toMatch(/expected|difference|threshold|supplier|cost/iu);
  });

  it('isolates actor, session, and closing attempt and purges only after confirmed invalidation', async () => {
    const db = create();
    await db.open();
    await saveStockCountDraft(db, scope, []);
    expect(
      await loadStockCountDraft(
        db,
        { ...scope, actorId: 'B7000000-0000-4000-8000-000000000002' },
        true,
      ),
    ).toBeUndefined();
    expect(await loadStockCountDraft(db, { ...scope, closingAttemptSeq: 3 }, true)).toBeUndefined();
    expect(await loadStockCountDraft(db, scope, false)).toBeUndefined();
    expect(await db.stockCountDrafts.count()).toBe(0);
  });
});
