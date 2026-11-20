import { describe, expect, it } from 'vitest';
import { activationReadiness, parseDeviceCount } from './activation-readiness';
import type { CostingRevision, CostingStatus } from './ownerCostingSetupState';

const PRODUCT = '10000000-0000-4000-8000-000000000001';
const status = (over: Partial<CostingStatus> = {}): CostingStatus => ({
  state: 'BLOCKED',
  globalRelease: true,
  shopAuthorizationAvailable: true,
  positionCount: 1,
  missingDeclarations: 0,
  negativePositions: 0,
  unresolvedOperations: 0,
  checkpointReady: false,
  reconciliationPending: false,
  sessionConflict: false,
  lastRefusalCode: null,
  offlineCompleteness: 'OWNER_ATTESTATION_REQUIRED',
  ...over,
});
const revision = (over: Partial<CostingRevision> = {}): CostingRevision => ({
  productId: PRODUCT,
  revisionId: '30000000-0000-4000-8000-000000000001',
  revisionNumber: 1,
  previousRevisionId: null,
  declaredQuantityThousandths: '5000',
  basis: 'known',
  valueMinor: '1250',
  evidence: 'Invoice',
  stale: false,
  actorId: '20000000-0000-4000-8000-000000000001',
  recordedAt: '2026-11-10T08:00:00Z',
  ...over,
});
const stocked = [{ productId: PRODUCT, expectedQuantityThousandths: '5000' }];

function run(over: {
  status?: Partial<CostingStatus>;
  revisions?: CostingRevision[];
  stockedRows?: typeof stocked;
  declarationsState?: 'loading' | 'loaded' | 'failed';
  canSync?: boolean;
  session?: 'current' | 'none' | 'unavailable';
}) {
  return activationReadiness({
    status: status(over.status),
    stockedRows: over.stockedRows ?? stocked,
    revisions: over.revisions ?? [revision()],
    declarationsState: over.declarationsState ?? 'loaded',
    canSync: over.canSync ?? true,
    session: over.session ?? 'current',
  });
}
const row = (r: ReturnType<typeof run>, id: string) => r.rows.find((item) => item.id === id)!;

describe('activationReadiness', () => {
  it('lists the five checks in the approved order', () => {
    expect(run({}).rows.map((r) => r.label)).toEqual([
      'Product costs',
      'Shop session',
      'Pending operations',
      'Stock reconciliation',
      'Activation authorization',
    ]);
  });

  it('is ready only when every check is satisfied', () => {
    const r = run({});
    expect(r.allReady).toBe(true);
    expect(r.badge).toEqual({ text: 'Ready to activate', tone: 'ready' });
  });

  it('blocks on a missing cost and links to the product table', () => {
    const r = run({ revisions: [], status: { missingDeclarations: 1 } });
    expect(row(r, 'costs')).toMatchObject({ state: 'blocked' });
    expect(row(r, 'costs').link).toEqual({
      label: 'Open the product table',
      anchor: 'costing-products-title',
    });
    expect(r.allReady).toBe(false);
  });

  it('treats a quantity change as an outdated cost, not a ready one', () => {
    const r = run({
      stockedRows: [{ productId: PRODUCT, expectedQuantityThousandths: '8000' }],
    });
    expect(row(r, 'costs').state).toBe('blocked');
  });

  it('accepts an explicitly unknown cost as a current declaration', () => {
    const r = run({ revisions: [revision({ basis: 'unknown', valueMinor: null })] });
    expect(row(r, 'costs').state).toBe('ready');
  });

  it('respects the server count even when local declarations look complete', () => {
    expect(row(run({ status: { missingDeclarations: 2 } }), 'costs').state).toBe('blocked');
  });

  it('says no costs are needed when nothing is in stock', () => {
    const r = run({ stockedRows: [], revisions: [] });
    expect(row(r, 'costs')).toMatchObject({ state: 'ready' });
  });

  it.each(['failed', 'loading'] as const)(
    'never calls costs ready or missing while declarations are %s',
    (declarationsState) => {
      const r = run({ declarationsState, revisions: [] });
      expect(row(r, 'costs').state).toBe('unknown');
      expect(r.allReady).toBe(false);
    },
  );

  it('never needs trading: ready with an open session or with none (opened on Activate)', () => {
    expect(row(run({ session: 'current' }), 'session')).toMatchObject({
      state: 'ready',
      text: expect.stringMatching(/Trading does not need to start/),
    });
    expect(row(run({ session: 'none' }), 'session')).toMatchObject({
      state: 'ready',
      text: expect.stringMatching(/opens the shop for setup.*Trading does not start/),
    });
  });

  it('blocks offline, with an unconfirmed or closing session, and with a conflicting session', () => {
    expect(row(run({ canSync: false }), 'session')).toMatchObject({ state: 'blocked' });
    expect(row(run({ session: 'unavailable' }), 'session')).toMatchObject({
      state: 'blocked',
      text: expect.stringMatching(/closing/),
    });
    expect(row(run({ status: { sessionConflict: true } }), 'session').text).toMatch(/closing/);
  });

  it('blocks on unresolved operations and links to Shop Attention', () => {
    const r = run({ status: { unresolvedOperations: 2 } });
    expect(row(r, 'pending').text).toMatch(/2 operations are still unresolved/);
    expect(row(r, 'pending').link).toEqual({
      label: 'Open Shop Attention',
      to: '/owner/attention',
    });
  });

  it('blocks on a pending reconciliation or negative stock and links to reconciliation', () => {
    for (const over of [{ reconciliationPending: true }, { negativePositions: 1 }]) {
      const r = run({ status: over });
      expect(row(r, 'reconciliation').state).toBe('blocked');
      expect(row(r, 'reconciliation').link).toEqual({
        label: 'Open stock reconciliation',
        to: '/owner/stock?view=reconciliation',
      });
    }
  });

  it('shows a lone missing release as waiting, with nothing for the Owner to do', () => {
    const r = run({ status: { shopAuthorizationAvailable: false } });
    expect(row(r, 'authorization')).toMatchObject({ state: 'blocked' });
    expect(row(r, 'authorization').text).toMatch(/nothing for you to do/);
    expect(row(r, 'authorization').link).toBeUndefined();
    expect(r.badge).toEqual({ text: 'On hold', tone: 'waiting' });
    expect(r.allReady).toBe(false);
  });

  it('counts every blocked check in the badge', () => {
    const r = run({
      status: { unresolvedOperations: 1, shopAuthorizationAvailable: false },
      canSync: false,
    });
    expect(r.badge).toEqual({ text: '3 checks need attention', tone: 'attention' });
  });
});

describe('parseDeviceCount', () => {
  it.each([
    ['1', 1],
    [' 12 ', 12],
    ['1000', 1000],
  ])('accepts %s', (text, expected) => expect(parseDeviceCount(text)).toBe(expected));
  it.each(['', '0', '-1', '1.5', 'two', '1001', '10000', '01'])('rejects %s', (text) =>
    expect(parseDeviceCount(text)).toBeNull(),
  );
});
